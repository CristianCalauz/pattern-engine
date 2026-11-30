import { benchmark, TOLERANCE } from './dist/benchmark.js';
import { compareFields, createScalarStepper, presets, runScalar, seedField } from './dist/model.js';
import { connectGpu, GpuField } from './dist/webgpu.js';

const gpu = await connectGpu();
const { device } = gpu;
const { feed, kill, seed } = presets.labyrinth;
console.log(gpu.name);
try {
  for (const [width, height, steps] of [[16, 16, 2], [39, 29, 17], [7, 5, 3]]) {
    const initial = seedField(width, height, seed, 15);
    const brush = [{ x: 0, y: height - 1, radius: 2 }];
    const ref = runScalar([initial.slice(), new Float32Array(initial.length)], createScalarStepper(width, height), steps, feed, kill, brush);
    const field = new GpuField(gpu, width, height);
    try {
      for (const kernel of ['direct', 'tiled']) {
        field.reset(initial);
        field.configure(feed, kill, brush);
        const encoder = device.createCommandEncoder();
        field.encode(encoder, kernel, steps, true);
        device.queue.submit([encoder.finish()]);
        const { max } = compareFields(ref, await field.read());
        if (!(max <= TOLERANCE)) throw new Error(`${kernel} ${width}×${height} max error ${max}`);
        console.log(`${kernel} ${width}×${height} after ${steps} steps · max error ${max.toExponential(2)}`);
      }
    } finally {
      field.destroy();
    }
  }
  if (Deno.args.includes('--benchmark')) {
    const results = await benchmark(512, gpu, console.log);
    console.table(results.map(({ label, ms, gpuMs, diff }) => ({ label, wallMs: ms.toFixed(2),
      gpuMs: gpuMs?.toFixed(2), maxError: diff?.max.toExponential(2) })));
    if (results.some(result => result.diff && !(result.diff.max <= TOLERANCE))) throw new Error('Benchmark validation failed.');
  }
} finally {
  device.destroy();
}
