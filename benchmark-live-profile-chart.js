import { withBenchmarkChrome } from './benchmark-chrome.js';
import { parsePairedProfileFile } from './crystal-web/paired-profile-file.js';
import {
  summarizePlaybackPhases,
  summarizePlaybackRuns,
} from './live-profile-metrics.js';
import { capturePlaybackPhases } from './playback-phases.js';
import { profilePage } from './transport-copy-benchmark.js';

const durationMs = 6000;
const [chrome, recipe, ...options] = Deno.args;
const adapters = options.filter((value) =>
  /^--adapter-luid=-?\d+,\d+$/.test(value)
);
const repeats = options.filter((value) => /^--repeats=[1-9]\d*$/.test(value));
const selectedIntervals = options.filter((value) =>
  /^--interval=(125|250|500)$/.test(value)
);
const selectedBatches = options.filter((value) =>
  /^--batch=(2|4|8|adaptive)$/.test(value)
);
const sweepIntervals = options.includes('--sweep-intervals');
const sweepBatches = options.includes('--sweep-batches');
const compareAdaptive = options.includes('--compare-adaptive');
const frameTimings = options.includes('--frame-timings');
if (
  !chrome || !recipe || adapters.length > 1 || repeats.length > 1 ||
  selectedIntervals.length > 1 ||
  (sweepIntervals && selectedIntervals.length) ||
  selectedBatches.length + Number(sweepBatches) + Number(compareAdaptive) > 1 ||
  adapters.length + repeats.length + selectedIntervals.length +
        selectedBatches.length + Number(sweepIntervals) +
        Number(sweepBatches) + Number(compareAdaptive) +
        Number(frameTimings) !== options.length
) {
  throw new Error(
    'Usage: benchmark-live-profile-chart.js CHROME SAVED_RUN_JSON [--adapter-luid=HIGH,LOW] [--repeats=3] [--interval=125|250|500 or --sweep-intervals] [--batch=2|4|8|adaptive or --sweep-batches or --compare-adaptive] [--frame-timings]',
  );
}
const path = await Deno.realPath(recipe);
const saved = parsePairedProfileFile(await Deno.readTextFile(path));
const intervals = sweepIntervals
  ? [125, 250, 500]
  : [Number(selectedIntervals[0]?.split('=')[1] ?? 250)];
const selectedBatch = selectedBatches[0]?.split('=')[1] ?? '2';
const batches = compareAdaptive
  ? [2, 4, 8, 'adaptive']
  : sweepBatches
  ? [2, 4, 8]
  : [selectedBatch === 'adaptive' ? selectedBatch : Number(selectedBatch)];
const playbackSettings = batches.flatMap((batch) =>
  intervals.map((interval) => ({ batch, interval }))
);
const count = repeats.length ? Number(repeats[0].split('=')[1]) : 3;
if (!Number.isSafeInteger(count)) {
  throw new Error('Pass a safe integer to --repeats.');
}
const flags = adapters.length
  ? [
    '--use-angle=d3d11',
    adapters[0].replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];
if (frameTimings) flags.push('--enable-webgpu-developer-features');

function captureAdapter() {
  const request = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (options) {
    const adapter = await request.call(this, options);
    if (adapter) {
      const { vendor, architecture, isFallbackAdapter } = adapter.info;
      globalThis.playbackAdapter = { vendor, architecture, isFallbackAdapter };
    }
    return adapter;
  };
}

// The lab still owns scheduling, rendering, and reading its chart samples.
async function observePlayback(page, startStep, repeats, duration, settings) {
  const { el, ready } = page();
  const { Lab } = await import('/pkg/pattern_engine.js');
  const frame = Lab.prototype.frame;
  const wait = Lab.prototype.wait_for_frame;
  const phases = globalThis.playbackPhases;
  const chartStep = el('live-paired-step');
  const slice = el('slice');
  const renderer = el('live-paired-renderer');
  const intervalControl = el('live-paired-interval');
  const batchControl = el('growth-batch');
  const play = el('play');
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextFrame = () =>
    new Promise((resolve) => requestAnimationFrame(resolve));
  const stepOf = (text) => Number(text.replaceAll(',', ''));
  const playOn = () => play.getAttribute('aria-pressed') === 'true';
  let active;
  let submitted;
  let packedSample;

  Lab.prototype.frame = function (...args) {
    const started = phases && active ? performance.now() : undefined;
    let drawn;
    let passes;
    if (started !== undefined) phases.beginFrame();
    try {
      drawn = frame.apply(this, args);
    } finally {
      if (started !== undefined) passes = phases.endFrame();
    }
    if (drawn && active) {
      // The optional width argument identifies a chart rendered in this frame.
      const [steps, , , , , height, , , , measure, transport, packed, width] =
        args;
      const input = active.pendingInput?.slice === Math.round(height * 100)
        ? active.pendingInput
        : undefined;
      const chartPath = measure && transport
        ? (packed ? 'readback' : width ? 'resident' : 'other')
        : null;
      const telemetry = started === undefined ? undefined : {
        started_ms: started - active.started,
        wasm_call_ms: performance.now() - started,
        packed_map_ms: null,
        passes,
      };
      submitted = { run: active, steps, input, chartPath, telemetry };
      if (telemetry && chartPath === 'readback') packedSample = submitted;
    }
    return drawn;
  };
  Lab.prototype.wait_for_frame = function () {
    const result = wait.call(this);
    if (submitted) {
      const shot = submitted;
      submitted = undefined;
      result.then(() => {
        if (shot.run !== active) return;
        const time = performance.now() - active.started;
        active.frames.push({
          ready_ms: time,
          steps: shot.steps,
          chart: shot.chartPath,
          ...shot.telemetry,
        });
        if (shot.telemetry) shot.completed = active.frames.at(-1);
        if (shot.input && shot.input.frame_ready_ms === null) {
          shot.input.frame_ready_ms = time;
          shot.input.chart_update = Boolean(shot.chartPath);
          if (active.pendingInput === shot.input) {
            active.pendingInput = undefined;
          }
        }
      }, () => {});
    }
    return result;
  };
  if (phases) {
    const read = Lab.prototype.read_paired_profiles;
    Lab.prototype.read_paired_profiles = function () {
      const shot = packedSample;
      packedSample = undefined;
      const started = performance.now();
      const result = read.call(this);
      if (shot) {
        result.then(() => {
          if (active !== shot.run) return;
          const ms = performance.now() - started;
          shot.telemetry.packed_map_ms = ms;
          if (shot.completed) shot.completed.packed_map_ms = ms;
        }, () => {});
      }
      return result;
    };
  }

  const chartObserver = new MutationObserver(() => {
    if (!active) return;
    const match = chartStep.textContent.match(/^Step ([\d,]+)$/);
    if (match) {
      active.updates.push({
        ready_ms: performance.now() - active.started,
        step: stepOf(match[1]),
      });
    }
  });
  chartObserver.observe(chartStep, { childList: true });
  const reports = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    const paths = repeat % 2
      ? ['resident', 'readback']
      : ['readback', 'resident'];
    const first = repeat % settings.length;
    const ordered = [...settings.slice(first), ...settings.slice(0, first)];
    const conditions = ordered.flatMap((setting) =>
      paths.map((path) => ({ ...setting, path }))
    );
    for (const { interval, batch, path } of conditions) {
      await ready(
        () => !el('restore-paired-profile').disabled,
        'the saved workload',
      );
      el('restore-paired-profile').click();
      await ready(() =>
        !el('restore-paired-profile').disabled &&
        el('paired-restore-status').textContent.startsWith(
          'Restored halite at step ',
        ), 'the restored field');
      if (stepOf(el('step').value) !== startStep || playOn()) {
        throw new Error('Unexpected restored playback state');
      }

      if (el('attachment').getAttribute('aria-pressed') !== 'true') {
        el('attachment').click();
      }
      intervalControl.value = String(interval);
      intervalControl.dispatchEvent(new Event('change', { bubbles: true }));
      batchControl.value = String(batch);
      batchControl.dispatchEvent(new Event('change', { bubbles: true }));
      renderer.value = path;
      renderer.dispatchEvent(new Event('change', { bubbles: true }));
      slice.value = '0';
      slice.dispatchEvent(new Event('input', { bubbles: true }));
      el('view').scrollIntoView({ block: 'start', behavior: 'instant' });
      await ready(
        () =>
          !renderer.disabled && renderer.value === path &&
          stepOf(chartStep.textContent.replace('Step ', '')) === startStep,
        'the live ' + path + ' chart',
      );
      await nextFrame();
      await nextFrame();

      const box = el('live-paired-preview');
      const viewport = [box.clientWidth, box.clientHeight];
      const elapsed = () => performance.now() - active.started;
      const inputs = [];
      const frames = [];
      const updates = [];
      phases?.startWindow();
      active = { started: performance.now(), inputs, frames, updates };
      play.click();
      const heights = [-59, 18, -12, 49, 6];
      const gaps = [166, 237, 191, 213, 159];
      let target = 130;
      let inputIndex = 0;
      while (target < duration - 210) {
        await pause(Math.max(0, target - elapsed()));
        const value = heights[inputIndex % heights.length];
        slice.value = String(value);
        const input = {
          slice: value,
          input_ms: elapsed(),
          frame_ready_ms: null,
          chart_update: null,
        };
        active.pendingInput = input;
        inputs.push(input);
        slice.dispatchEvent(new Event('input', { bubbles: true }));
        target += gaps[inputIndex++ % gaps.length];
      }
      await pause(Math.max(0, duration - elapsed()));
      const windowMs = elapsed();
      play.click();
      active = undefined;
      packedSample = undefined;
      if (
        renderer.value !== path || Number(intervalControl.value) !== interval ||
        batchControl.value !== String(batch) ||
        frames.some((shot) =>
          (shot.chart && shot.chart !== path) ||
          (shot.steps && (batch === 'adaptive'
            ? ![2, 4, 8].includes(shot.steps)
            : shot.steps !== batch))
        ) ||
        !frames.length || !updates.length || el('view-error').hidden === false
      ) {
        throw new Error('Playback did not complete on the selected path');
      }
      if (phases) await phases.finishWindow(frames);
      reports.push({
        repeat: repeat + 1,
        renderer: path,
        sample_interval_ms: interval,
        growth_batch_steps: batch === 'adaptive' ? null : batch,
        ...(batch === 'adaptive' && { growth_batch_mode: batch }),
        viewport,
        window_ms: windowMs,
        frames,
        chart_updates: updates,
        cutaway_inputs: inputs,
      });
    }
  }
  chartObserver.disconnect();
  return reports;
}

await withBenchmarkChrome(chrome, flags, async (send) => {
  const evaluate = async (expression) => {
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
  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'globalThis.profileBenchmarkGridEdge = ' +
      saved.workload.grid_edge +
      '; if (navigator.gpu) (' + captureAdapter.toString() + ')();' +
      (frameTimings
        ? 'if (navigator.gpu) (' + capturePlaybackPhases.toString() + ')();'
        : ''),
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });
  const deadline = Date.now() + 10000;
  while (await evaluate('location.origin') !== 'http://127.0.0.1:8080') {
    if (Date.now() > deadline) throw new Error('The local lab did not load');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await evaluate(
    '(' + profilePage.toString() + ')().ready(() => ' +
      'document.getElementById("scene")?.hidden === false, "the live halite chamber")',
  );
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '#paired-profile-file',
  });
  await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  const runs = await evaluate(
    '(' + observePlayback.toString() + ')(' + [
      profilePage.toString(),
      saved.workload.step,
      count,
      durationMs,
      JSON.stringify(playbackSettings),
    ].join(', ') + ')',
  );
  const { product } = await send('Browser.getVersion');
  console.log(JSON.stringify(
    {
      format: 'pattern-engine-live-profile-chart-benchmark',
      schema_version: 1,
      browser: product,
      adapter: await evaluate('globalThis.playbackAdapter'),
      chrome_flags: flags,
      starting_workload: saved.workload,
      summary: summarizePlaybackRuns(runs),
      ...(frameTimings && { phase_summary: summarizePlaybackPhases(runs) }),
      runs,
    },
    null,
    2,
  ));
});
