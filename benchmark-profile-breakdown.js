import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  pairedProfilePaths,
  parsePairedProfileFile,
} from './crystal-web/paired-profile-file.js';
import { profilePage } from './transport-copy-benchmark.js';

// These functions are serialized into a disposable Chrome tab.
function captureAdapter() {
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = function (options) {
    const {
      vendor,
      architecture,
      device,
      description,
      backend,
      isFallbackAdapter,
    } = this.info;
    globalThis.profileBreakdownAdapter = {
      vendor,
      architecture,
      device,
      description,
      backend,
      isFallbackAdapter,
    };
    return requestDevice.call(this, options);
  };
}

function captureReadback() {
  const encoders = new WeakMap();
  const commands = new WeakMap();
  const create = GPUDevice.prototype.createCommandEncoder;
  const copy = GPUCommandEncoder.prototype.copyBufferToBuffer;
  const finish = GPUCommandEncoder.prototype.finish;
  const submit = GPUQueue.prototype.submit;
  const map = GPUBuffer.prototype.mapAsync;
  const get = GPUBuffer.prototype.getMappedRange;
  let active;
  let current;

  GPUDevice.prototype.createCommandEncoder = function (descriptor) {
    const encoder = create.call(this, descriptor);
    if (active && descriptor?.label === 'Benchmark paired profiles') {
      encoders.set(encoder, { copies: 0 });
    }
    return encoder;
  };
  GPUCommandEncoder.prototype.copyBufferToBuffer = function (...args) {
    const batch = encoders.get(this);
    if (batch && args[2].label === 'Paired benchmark readback') {
      if (batch.buffer && batch.buffer !== args[2]) {
        throw new Error('Multiple staging buffers');
      }
      batch.buffer = args[2];
      batch.copies++;
    }
    return copy.apply(this, args);
  };
  GPUCommandEncoder.prototype.finish = function (descriptor) {
    const command = finish.call(this, descriptor);
    const batch = encoders.get(this);
    if (batch) commands.set(command, batch);
    return command;
  };
  GPUQueue.prototype.submit = function (batch) {
    const tracked = active && batch.length === 1 && commands.get(batch[0]);
    if (tracked) {
      if (current || !tracked.buffer || ![1, 2].includes(tracked.copies)) {
        throw new Error('Unexpected paired profile submission');
      }
      current = { ...tracked, queue: this, submittedAt: performance.now() };
    }
    return submit.call(this, batch);
  };
  GPUBuffer.prototype.mapAsync = function (...args) {
    if (current?.buffer !== this) return map.apply(this, args);
    const sample = current;
    if (sample.mapRequested) {
      throw new Error('Multiple maps in a profile sample');
    }
    sample.mapRequested = true;
    if (active.mode === 'immediate') return map.apply(this, args);
    return sample.queue.onSubmittedWorkDone().then(() => {
      sample.queueDoneAt = performance.now();
      return map.apply(this, args);
    });
  };
  GPUBuffer.prototype.getMappedRange = function (...args) {
    const range = get.apply(this, args);
    if (current?.buffer === this) {
      const mappedAt = performance.now();
      const { copies, submittedAt, queueDoneAt, mapRequested } = current;
      if (!mapRequested || range.byteLength !== this.size) {
        throw new Error('Unexpected mapped range');
      }
      const total = mappedAt - submittedAt;
      const times = active.mode === 'immediate' ? [total] : [
        queueDoneAt - submittedAt,
        mappedAt - queueDoneAt,
        total,
      ];
      if (!times.every((value) => Number.isFinite(value) && value >= 0)) {
        throw new Error('Invalid profile readback timing');
      }
      active.samples.push({ copies, bytes: this.size, times });
      current = undefined;
    }
    return range;
  };

  return {
    start: (mode) => {
      active = { mode, samples: [] };
    },
    stop: () => {
      if (current) throw new Error('Incomplete paired profile sample');
      const samples = active.samples;
      active = undefined;
      return samples;
    },
  };
}

async function runOnPage(page, capture, expected, iterations, paths) {
  const { el, ready } = page();
  const { Lab } = await import('/pkg/pattern_engine.js');
  const measure = Lab.prototype.benchmark_paired_profiles;
  const timing = capture();
  let measured;
  Lab.prototype.benchmark_paired_profiles = async function (rotation) {
    const reports = await measure.call(this, rotation);
    measured = Array.from(reports, (report) => ({
      field_sha256: report.field_sha256,
      samples: report.sample_count,
      warmups: report.warmup_count,
      wasm_median_ms: report.median_ms,
      max_flow_error: report.max_flow_error,
    }));
    return reports;
  };

  function clickUntil(control, watched, complete) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(check);
      const timeout = setTimeout(() => {
        observer.disconnect();
        reject(
          new Error(
            watched.map((id) => el(id).textContent).join(' ') ||
              'Profile action timed out',
          ),
        );
      }, 30000);
      function check() {
        if (!complete()) return;
        observer.disconnect();
        clearTimeout(timeout);
        resolve();
      }
      for (const id of watched) {
        observer.observe(el(id), {
          attributes: true,
          childList: true,
          subtree: true,
          characterData: true,
        });
      }
      el(control).click();
      check();
    });
  }

  const runs = [];
  for (let repeat = 0; repeat < iterations; repeat++) {
    const modes = repeat % 2
      ? ['after-queue', 'immediate']
      : ['immediate', 'after-queue'];
    for (const mode of modes) {
      await ready(
        () => !el('restore-paired-profile').disabled,
        'restoring the saved field',
      );
      await clickUntil(
        'restore-paired-profile',
        ['paired-restore-status'],
        () =>
          el('paired-restore-status').textContent.startsWith(
            'Restored halite at step ',
          ),
      );
      if (Number(el('step').value) !== expected.workload.step) {
        throw new Error('Unexpected restored step');
      }
      await ready(
        () => !el('run-profile-benchmark').disabled,
        'running the restored field',
      );
      timing.start(mode);
      measured = undefined;
      await clickUntil('run-profile-benchmark', [
        'live-profile-status',
        'download-live-profile-benchmark',
      ], () =>
        !el('download-live-profile-benchmark').disabled ||
        el('live-profile-status').textContent.startsWith(
          'Profile benchmark stopped',
        ));
      if (el('download-live-profile-benchmark').disabled) {
        throw new Error(el('live-profile-status').textContent);
      }
      const samples = timing.stop();
      const {
        warmup_samples_per_path: warmups,
        measured_samples_per_path: count,
        packed_readback_bytes: bytes,
      } = expected.timing;
      if (
        samples.length !== 2 * (warmups + count) ||
        measured?.length !== 2 ||
        measured.some((row) =>
          row.field_sha256 !== expected.field_sha256 ||
          row.warmups !== warmups || row.samples !== count
        ) ||
        el('paired-comparison-fingerprint').textContent !==
          'Sampled voxel bytes match.'
      ) {
        throw new Error(
          'The benchmark samples did not match the saved field and timing protocol',
        );
      }
      for (const [i, sample] of samples.entries()) {
        const kernel = (Math.floor(i / 2) + i % 2) % 2;
        if (sample.bytes !== bytes || sample.copies !== 2 - kernel) {
          throw new Error(
            'Unexpected packed copy or path order in the live benchmark',
          );
        }
      }
      const timed = samples.slice(warmups * 2);
      runs.push({
        repeat: repeat + 1,
        map_schedule: mode,
        paths: paths.map((implementation, i) => ({
          implementation,
          wasm_median_ms: measured[i].wasm_median_ms,
          max_flow_error: measured[i].max_flow_error,
          samples_ms: timed.filter((sample) => sample.copies === 2 - i).map(
            (sample) => sample.times,
          ),
        })),
      });
    }
  }
  return { adapter: globalThis.profileBreakdownAdapter, runs };
}

const [chrome, path, selection, ...extra] = Deno.args;
if (
  !chrome || !path || extra.length ||
  (selection && !/^--adapter-luid=-?\d+,\d+$/.test(selection))
) {
  throw new Error(
    'Usage: benchmark-profile-breakdown.js CHROME SAVED_RUN_JSON [--adapter-luid=HIGH,LOW]',
  );
}
const absolutePath = await Deno.realPath(path);
const saved = parsePairedProfileFile(await Deno.readTextFile(absolutePath));
if (!saved.field_sha256) {
  throw new Error('The saved run must include a field fingerprint.');
}
const repeats = 5;
const flags = selection
  ? [
    '--use-angle=d3d11',
    selection.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];
await withBenchmarkChrome(chrome, flags, async (send) => {
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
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
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'globalThis.profileBenchmarkGridEdge = ' +
      saved.workload.grid_edge +
      '; if (navigator.gpu) (' + captureAdapter.toString() + ')();',
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });
  const locationDeadline = Date.now() + 10000;
  while (await evaluate('location.origin') !== 'http://127.0.0.1:8080') {
    if (Date.now() > locationDeadline) {
      throw new Error('The local lab did not load');
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await evaluate(
    '(' + profilePage.toString() + ')().ready(() => ' +
      'Boolean(document.getElementById("scene")?.hidden === false), "the live halite chamber")',
  );
  await evaluate(
    'document.getElementById("paired-profile-benchmark").open = true',
  );
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '#paired-profile-file',
  });
  await send('DOM.setFileInputFiles', { nodeId, files: [absolutePath] });
  const argumentsForPage = [
    profilePage.toString(),
    captureReadback.toString(),
    JSON.stringify(saved),
    repeats,
    JSON.stringify(pairedProfilePaths.map((row) => row.id)),
  ];
  const result = await evaluate(
    '(' + runOnPage.toString() + ')(' + argumentsForPage.join(', ') + ')',
  );
  const { product } = await send('Browser.getVersion');
  console.log(JSON.stringify(
    {
      browser: product,
      adapter: result.adapter,
      chrome_flags: flags,
      measured_at: new Date().toISOString(),
      workload: saved.workload,
      field_sha256: saved.field_sha256,
      timing: saved.timing,
      sample_columns: {
        immediate: ['submit_to_mapped_range_ms'],
        'after-queue': [
          'submit_to_queue_done_ms',
          'queue_done_to_mapped_range_ms',
          'submit_to_mapped_range_ms',
        ],
      },
      runs: result.runs,
    },
    null,
    2,
  ));
});
