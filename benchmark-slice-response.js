import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  adaptiveBurstBatch,
  adaptiveBurstBatches,
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
  tunedBurstBatch,
} from './crystal-web/adaptive-growth.js';
import {
  hasPlaybackFrameTrace,
  hasPlaybackGpuTimestamps,
  isScriptedPlaybackCapture,
  parsePlaybackCaptureFile,
  playbackCapturesMatch,
  playbackSlicePlan,
  playbackSliceProtocol,
} from './crystal-web/playback-capture.js';
import { profilePage } from './transport-copy-benchmark.js';

const [chrome, file, ...options] = Deno.args;
const repeats = options.find((value) => /^--repeats=[1-9]\d*$/.test(value));
const adapter = options.find((value) =>
  /^--adapter-luid=-?\d+,\d+$/.test(value)
);
const compareBurst = options.includes('--compare-burst-adaptive');
const sweepBurstCap = options.includes('--sweep-burst-cap');
const compareBurstGate = options.includes('--compare-burst-gate');
const compareGateEvidence = options.includes('--compare-gate-evidence');
const compareTimestampOverhead = options.includes(
  '--compare-timestamp-overhead',
);
const replayBatch = options.includes('--replay-batch');
const traceRequested = options.includes('--trace-frames');
const gpuTimestamps = options.includes('--gpu-timestamps');
const comparisons = Number(compareBurst) + Number(sweepBurstCap) +
  Number(compareBurstGate) + Number(compareGateEvidence) + Number(replayBatch) +
  Number(compareTimestampOverhead);
const count = repeats
  ? Number(repeats.split('=')[1])
  : sweepBurstCap
  ? 5
  : compareBurstGate
  ? 3
  : 4;
if (
  !chrome || !file || !Number.isSafeInteger(count) ||
  comparisons > 1 || (compareTimestampOverhead && gpuTimestamps) ||
  options.length !==
    Number(Boolean(repeats)) + Number(Boolean(adapter)) + comparisons +
      Number(traceRequested) + Number(gpuTimestamps)
) {
  throw new Error(
    'Usage: benchmark-slice-response.js CHROME CAPTURE_JSON [--adapter-luid=HIGH,LOW] [--repeats=N] [--trace-frames] [--gpu-timestamps] [--replay-batch | --compare-burst-adaptive | --sweep-burst-cap | --compare-burst-gate | --compare-gate-evidence | --compare-timestamp-overhead]',
  );
}

const path = await Deno.realPath(file);
const reference = parsePlaybackCaptureFile(await Deno.readTextFile(path));
if (!isScriptedPlaybackCapture(reference)) {
  throw new Error('Choose a capture from Measure slice response.');
}
const protocol = playbackSliceProtocol(reference);
const growthFrames = protocol === 'growth';
if (
  growthFrames &&
  (compareBurst || sweepBurstCap || compareBurstGate || compareGateEvidence)
) {
  throw new Error('Growth-frame captures require a fixed growth batch.');
}
const traceFrames = traceRequested || gpuTimestamps ||
  compareTimestampOverhead ||
  growthFrames;
const expectedInputs = playbackSlicePlan(protocol).length;
const flags = adapter
  ? [
    '--use-angle=d3d11',
    adapter.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];
const viewport = {
  width: 1024,
  height: 950,
  deviceScaleFactor: 1.25,
  mobile: false,
};
const batches = replayBatch || growthFrames
  ? [reference.growth_batch]
  : compareGateEvidence
  ? [frameGatedBurstBatch, ordinaryFrameBurstBatch]
  : compareBurstGate
  ? ['adaptive', tunedBurstBatch, frameGatedBurstBatch]
  : sweepBurstCap
  ? ['adaptive', ...adaptiveBurstBatches]
  : compareBurst
  ? ['adaptive', adaptiveBurstBatch]
  : [2, 4, 8, 'adaptive'];
const runs = compareTimestampOverhead
  ? [false, true].map((timed) => ({ batch: reference.growth_batch, timed }))
  : batches.map((batch) => ({ batch, timed: gpuTimestamps }));

function observeAdapter() {
  const request = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await request.apply(this, args);
    if (adapter) {
      const { vendor, architecture, isFallbackAdapter } = adapter.info;
      globalThis.sliceResponseAdapter = {
        vendor,
        architecture,
        isFallbackAdapter,
      };
    }
    return adapter;
  };
}

async function readCapture(directory) {
  const deadline = performance.now() + 10000;
  while (performance.now() < deadline) {
    for await (const entry of Deno.readDir(directory)) {
      if (
        !entry.isFile ||
        !/^pattern-engine-playback-[\w.-]+\.json$/.test(entry.name)
      ) continue;
      const filename = directory + '/' + entry.name;
      let text;
      try {
        text = await Deno.readTextFile(filename);
        // Chrome can expose the final filename before it finishes writing.
        JSON.parse(text);
      } catch (error) {
        if (
          error instanceof SyntaxError || error instanceof Deno.errors.NotFound
        ) continue;
        throw error;
      }
      const report = parsePlaybackCaptureFile(text);
      await Deno.remove(filename);
      return report;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(
    'Timed out waiting for the lab to download its completed capture.',
  );
}

let downloadDirectory;
const archive = await withBenchmarkChrome(chrome, flags, async (send) => {
  const target = await Deno.realPath(new URL('./target/', import.meta.url));
  const downloads = await Deno.makeTempDir({
    dir: target,
    prefix: 'slice-response-',
  });
  downloadDirectory = downloads;
  const page = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    return result.value;
  };
  const inLab = (action, ...args) =>
    page(
      '(' + action.toString() + ')((' + profilePage.toString() + ')()' +
        args.map((value) => ', ' + JSON.stringify(value)).join('') + ')',
    );

  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', viewport);
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Browser.setDownloadBehavior', {
    behavior: 'allow',
    downloadPath: downloads,
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: '(' + observeAdapter.toString() + ')();',
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });
  await inLab(async ({ el, ready }) => {
    await ready(
      () =>
        el('scene')?.hidden === false &&
        !el('load-playback-capture').disabled,
      'the Halite lab',
    );
    el('playback-capture').open = true;
  });
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '#playback-capture-file',
  });
  await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  await inLab(async ({ el, ready }) => {
    await ready(
      () => !el('apply-playback-capture').disabled,
      'the loaded capture',
    );
    el('apply-playback-capture').click();
    await ready(
      () =>
        el('playback-capture-status').textContent.startsWith(
          'Applied saved settings',
        ),
      'the restored workload',
    );
    el('match-playback-sizes').click();
    if (!el('match-playback-sizes').checked) {
      throw new Error('Could not apply the saved render sizes.');
    }
    el('view').scrollIntoView({ block: 'start', behavior: 'instant' });
  });

  const captures = [];
  for (let repeat = 0; repeat < count; repeat++) {
    for (let index = 0; index < runs.length; index++) {
      const { batch, timed } = runs[(index + repeat) % runs.length];
      await inLab(
        async ({ el, ready }, batch, traceFrames, gpuTimestamps) => {
          const growthBatch = el('growth-batch');
          growthBatch.value = String(batch);
          growthBatch.dispatchEvent(new Event('change', { bubbles: true }));
          el('trace-playback-frames').checked = traceFrames;
          const timestamps = el('measure-playback-gpu');
          if (gpuTimestamps && timestamps.disabled) {
            throw new Error(
              'This WebGPU adapter does not expose timestamp queries.',
            );
          }
          timestamps.checked = gpuTimestamps;
          el('record-slice-playback').click();
          await ready(() => {
            const status = el('playback-capture-status').textContent;
            if (status.startsWith('Recording stopped')) throw new Error(status);
            return status.startsWith('Measured slice response');
          }, 'the completed slice capture');
          const download = [
            ...el('playback-capture-results').querySelectorAll('button'),
          ]
            .find((button) =>
              button.textContent === 'Download latest local JSON'
            );
          if (!download) {
            throw new Error('Could not find the latest capture download.');
          }
          download.click();
        },
        batch,
        traceFrames,
        timed,
      );
      const report = await readCapture(downloads);
      if (
        !playbackCapturesMatch(reference, report) ||
        report.growth_batch !== batch ||
        hasPlaybackFrameTrace(report) !== traceFrames ||
        hasPlaybackGpuTimestamps(report) !== timed ||
        !['renderer', 'sample_interval_ms', 'transport'].every(
          (key) => report.chart[key] === reference.chart[key],
        ) ||
        report.slice_response.requested !== expectedInputs
      ) {
        throw new Error(
          'The playback capture did not reproduce the saved workload.',
        );
      }
      if (
        timed &&
        !report.frame_trace.frames.some(({ gpu_ms }) => gpu_ms > 0)
      ) {
        throw new Error(
          'No GPU timestamps were recorded for the slice frames.',
        );
      }
      captures.push({ repeat: repeat + 1, report });
      console.error(
        'Repeat %d · %s · %d of %d inputs',
        repeat + 1,
        compareTimestampOverhead
          ? (timed ? 'Timestamped' : 'Trace only')
          : batch,
        report.slice_response.completed,
        report.slice_response.requested,
      );
    }
  }
  const { product } = await send('Browser.getVersion');
  return {
    format: 'pattern-engine-slice-response',
    schema_version: 1,
    environment: {
      chrome: product,
      adapter: await page('globalThis.sliceResponseAdapter ?? null'),
      chrome_flags: flags,
      viewport,
    },
    captures,
  };
}).finally(async () => {
  if (!downloadDirectory) return;
  try {
    // Chrome may leave empty placeholders until its session closes.
    for await (const entry of Deno.readDir(downloadDirectory)) {
      if (entry.isFile) await Deno.remove(downloadDirectory + '/' + entry.name);
    }
    await Deno.remove(downloadDirectory);
  } catch (error) {
    console.warn('Temporary capture downloads remain:', error.message);
  }
});

console.log(JSON.stringify(archive));
