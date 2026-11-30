import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  pairedProfilePaths,
  parsePairedProfileFile,
} from './crystal-web/paired-profile-file.js';
import { profilePage } from './transport-copy-benchmark.js';

// These functions are serialized into a disposable Chrome tab.
function captureAdapter(withControls) {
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
    const pending = requestDevice.call(this, options);
    if (withControls) {
      pending.then((value) => {
        globalThis.profileBreakdownDevice = value;
      }, () => {});
    }
    return pending;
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

  function requestMap(sample, mode, request) {
    if (mode === 'immediate') return request();
    return sample.queue.onSubmittedWorkDone().then(() => {
      sample.queueDoneAt = performance.now();
      return request();
    });
  }

  function intervals(sample, mode) {
    const mappedAt = performance.now();
    const { submittedAt, queueDoneAt } = sample;
    const total = mappedAt - submittedAt;
    const times = mode === 'immediate' ? [total] : [
      queueDoneAt - submittedAt,
      mappedAt - queueDoneAt,
      total,
    ];
    if (!times.every((value) => Number.isFinite(value) && value >= 0)) {
      throw new Error('Invalid profile readback timing');
    }
    return times;
  }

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
      if (active.controlQueue && this !== active.controlQueue) {
        throw new Error(
          'The controls and profile benchmark used different queues',
        );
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
    return requestMap(sample, active.mode, () => map.apply(this, args));
  };
  GPUBuffer.prototype.getMappedRange = function (...args) {
    const range = get.apply(this, args);
    if (current?.buffer === this) {
      const times = intervals(current, active.mode);
      const { copies, mapRequested } = current;
      if (!mapRequested || range.byteLength !== this.size) {
        throw new Error('Unexpected mapped range');
      }
      active.samples.push({ copies, bytes: this.size, times });
      current = undefined;
    }
    return range;
  };

  return {
    start: (mode, controlQueue) => {
      active = { mode, controlQueue, samples: [] };
    },
    stop: () => {
      if (current) throw new Error('Incomplete paired profile sample');
      const samples = active.samples;
      active = undefined;
      return samples;
    },
    async measureControl(mode, queue, command, buffer, verify) {
      const batch = [command];
      const sample = { queue, submittedAt: performance.now() };
      submit.call(queue, batch);
      await requestMap(
        sample,
        mode,
        () => map.call(buffer, GPUMapMode.READ, 0, buffer.size),
      );
      try {
        const range = get.call(buffer, 0, buffer.size);
        const times = intervals(sample, mode);
        verify(new Uint8Array(range));
        return times;
      } finally {
        buffer.unmap();
      }
    },
  };
}

async function measureControls(device, capture, workload, timing, mode) {
  const bytes = timing.packed_readback_bytes;
  const countBytes = workload.grid_edge * 4;
  const flowBytes = bytes - countBytes;
  const warmups = timing.warmup_samples_per_path;
  const rounds = warmups + timing.measured_samples_per_path;
  const initialByte = 139;
  const resources = [];
  function buffer(size, usage, value) {
    const result = device.createBuffer({ size, usage, mappedAtCreation: true });
    resources.push(result);
    new Uint8Array(result.getMappedRange()).fill(value);
    result.unmap();
    return result;
  }
  const kinds = ['empty', 'one-copy', 'two-copies'];
  try {
    const staging = kinds.map(() =>
      buffer(
        bytes,
        GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        initialByte,
      )
    );
    const sources = [0, 1].map((phase) => {
      // Alternate patterns, and distinguish the two halves of the split copy.
      const packed = 17 + phase;
      const count = 31 + phase;
      const flow = 73 + phase;
      return {
        packed,
        count,
        flow,
        whole: buffer(bytes, GPUBufferUsage.COPY_SRC, packed),
        counts: buffer(countBytes, GPUBufferUsage.COPY_SRC, count),
        flows: buffer(flowBytes, GPUBufferUsage.COPY_SRC, flow),
      };
    });
    await device.queue.onSubmittedWorkDone();
    const reports = kinds.map((implementation) => ({
      implementation,
      samples_ms: [],
    }));
    for (let round = 0; round < rounds; round++) {
      const { packed, count, flow, whole, counts, flows } = sources[round % 2];
      const patterns = [[initialByte, initialByte], [packed, packed], [
        count,
        flow,
      ]];
      for (let offset = 0; offset < kinds.length; offset++) {
        const index = (round + offset) % kinds.length;
        const target = staging[index];
        const encoder = device.createCommandEncoder();
        if (index === 1) encoder.copyBufferToBuffer(whole, 0, target, 0, bytes);
        if (index === 2) {
          encoder.copyBufferToBuffer(counts, 0, target, 0, countBytes);
          encoder.copyBufferToBuffer(flows, 0, target, countBytes, flowBytes);
        }
        const [countPattern, flowPattern] = patterns[index];
        const verify = (data) => {
          if (
            data.length !== bytes ||
            data.some((value, i) =>
              value !== (i < countBytes ? countPattern : flowPattern)
            )
          ) {
            throw new Error(
              'Unexpected staging bytes in the ' + kinds[index] + ' control',
            );
          }
        };
        const sample = await capture.measureControl(
          mode,
          device.queue,
          encoder.finish(),
          target,
          verify,
        );
        if (round >= warmups) reports[index].samples_ms.push(sample);
      }
    }
    return reports;
  } finally {
    for (const resource of resources) resource.destroy();
  }
}

async function runOnPage(
  page,
  capture,
  measureControls,
  expected,
  iterations,
  paths,
  withControls,
) {
  const { el, ready } = page();
  const { Lab } = await import('/pkg/pattern_engine.js');
  const measure = Lab.prototype.benchmark_paired_profiles;
  const timing = capture();
  const device = globalThis.profileBreakdownDevice;
  if (withControls && !device) {
    throw new Error('No live device for the controls');
  }
  let measured;
  let controls;
  let mode;
  let controlOrder;
  const runControls = () =>
    measureControls(device, timing, expected.workload, expected.timing, mode);
  Lab.prototype.benchmark_paired_profiles = async function (rotation) {
    if (controlOrder === 'before-profiles') controls = await runControls();
    const reports = await measure.call(this, rotation);
    if (controlOrder === 'after-profiles') {
      try {
        controls = await runControls();
      } catch (error) {
        for (const report of reports) report.free();
        throw error;
      }
    }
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
    for (const schedule of modes) {
      mode = schedule;
      controlOrder = withControls
        ? (repeat % 2 ? 'after-profiles' : 'before-profiles')
        : undefined;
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
      timing.start(mode, device?.queue);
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
        ...(withControls ? { control_order: controlOrder, controls } : {}),
      });
    }
  }
  return { adapter: globalThis.profileBreakdownAdapter, runs };
}

const [chrome, path, ...options] = Deno.args;
const adapterSelections = options.filter((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const [selection] = adapterSelections;
const withControls = options.includes('--controls');
if (
  !chrome || !path || adapterSelections.length > 1 ||
  options.length !== Number(withControls) + Number(Boolean(selection))
) {
  throw new Error(
    'Usage: benchmark-profile-breakdown.js CHROME SAVED_RUN_JSON [--adapter-luid=HIGH,LOW] [--controls]',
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
      '; if (navigator.gpu) (' + captureAdapter.toString() + ')(' +
      withControls + ');',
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
    measureControls.toString(),
    JSON.stringify(saved),
    repeats,
    JSON.stringify(pairedProfilePaths.map((row) => row.id)),
    withControls,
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
