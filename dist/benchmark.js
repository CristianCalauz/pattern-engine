import { compareFields, median, presets, seedField } from './model.js';
import { createTimer, GpuField } from './webgpu.js';

export const STEPS = 48;
export const ROUNDS = 5;
export const TOLERANCE = 0.0001;

async function benchmarkCpu(size, preset) {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  try {
    return await new Promise((resolve, reject) => {
      worker.onmessage = ({ data }) => data.type === 'error' ? reject(new Error(data.message)) : resolve(data);
      worker.onerror = event => reject(new Error(event.message || 'The CPU benchmark worker failed.'));
      worker.postMessage({ type: 'benchmark', width: size, height: size, preset, steps: STEPS, rounds: ROUNDS });
    });
  } finally {
    worker.terminate();
  }
}

export async function benchmark(size, gpu, progress) {
  const preset = presets.labyrinth;
  progress('Measuring the CPU baseline…');
  const cpu = await benchmarkCpu(size, preset);
  const results = [{ label: 'CPU scalar', ms: cpu.ms, samples: cpu.samples }];
  if (!gpu) return results;

  const { device } = gpu;
  const initial = seedField(size, size, preset.seed, preset.spacing);
  const field = new GpuField(gpu, size, size);
  let timer;
  try {
    timer = createTimer(gpu);
    const samples = { direct: [], tiled: [] };
    const timestamps = { direct: [], tiled: [] };
    const diffs = {};
    field.configure(preset.feed, preset.kill);
    progress('Measuring and checking both GPU kernels…');
    for (let run = 0; run <= ROUNDS; run++) {
      // Interleave kernels and alternate order to reduce warm-up and clock bias.
      const kernels = run % 2 === 0 ? ['direct', 'tiled'] : ['tiled', 'direct'];
      for (const kernel of kernels) {
        field.reset(initial);
        await device.queue.onSubmittedWorkDone();
        const encoder = device.createCommandEncoder();
        field.encode(encoder, kernel, STEPS, false, timer?.writes);
        const commands = encoder.finish();
        const start = performance.now();
        device.queue.submit([commands]);
        await device.queue.onSubmittedWorkDone();
        const elapsed = performance.now() - start;
        if (run > 0) samples[kernel].push(elapsed);
        if (timer && run > 0) {
          const resolve = device.createCommandEncoder();
          timer.encode(resolve);
          device.queue.submit([resolve.finish()]);
          const ms = await timer.read();
          if (ms !== null) timestamps[kernel].push(ms);
        }
        if (run === ROUNDS) diffs[kernel] = compareFields(cpu.field, await field.read());
      }
    }
    for (const [kernel, label] of [['direct', 'GPU direct'], ['tiled', 'GPU tiled']]) {
      results.push({ label, ms: median(samples[kernel]), samples: samples[kernel],
        gpuMs: timestamps[kernel].length === ROUNDS ? median(timestamps[kernel]) : null, diff: diffs[kernel] });
    }
    return results;
  } finally {
    timer?.destroy();
    field.destroy();
  }
}
