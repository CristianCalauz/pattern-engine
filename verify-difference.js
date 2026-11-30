const size = 33;
const bytesPerRow = 256;
const distance = 2.58;
const probeBytes = 8 * Float32Array.BYTES_PER_ELEMENT;
const neutral = [37, 53, 48];
const less = [116, 191, 255];
const more = [255, 185, 113];

const cases = [
  {
    name: 'Equal concentration, unequal pore volumes',
    count: 2,
    mineral: 0,
    shared: [.40, .40],
    alone: [.40, .40],
    scale: .10,
  },
  {
    name: 'Positive half scale',
    count: 2,
    mineral: 1,
    shared: [.45, .45],
    alone: [.40, .40],
    scale: .10,
  },
  {
    name: 'Negative half scale',
    count: 3,
    mineral: 2,
    shared: [.35, .35],
    alone: [.40, .40],
    scale: .10,
  },
  {
    name: 'Positive clipping',
    count: 3,
    mineral: 0,
    shared: [.75, .75],
    alone: [.40, .40],
    scale: .10,
  },
  {
    name: 'Negative clipping',
    count: 2,
    mineral: 0,
    shared: [.10, .10],
    alone: [.40, .40],
    scale: .03,
  },
  {
    name: 'Unequal occupancy across the interpolation footprint',
    count: 3,
    mineral: 1,
    shared: [.29, .54],
    alone: [.44, .42],
    scale: .30,
  },
  {
    name: 'Off-center probe on the same slice',
    count: 3,
    mineral: 1,
    shared: [.29, .54],
    alone: [.44, .42],
    scale: .30,
    offsetX: 4,
  },
];

function fields({ count, mineral, shared, alone }) {
  const chamber = new Float32Array(8 * count * 2);
  const control = new Float32Array(chamber.length);
  for (let voxel = 0; voxel < 8; voxel++) {
    const x = voxel % 2;
    const chamberSolid = .20 + .30 * x;
    const controlSolid = .08 + .20 * x;
    for (let phase = 0; phase < count; phase++) {
      const index = 2 * (voxel * count + phase);
      const level = phase === mineral ? shared[x] : .12 + .21 * phase;
      chamber[index] = level * (1 - .92 * chamberSolid);
      chamber[index + 1] = chamberSolid / count;
    }
    const index = 2 * (voxel * count + mineral);
    control[index] = alone[x] * (1 - .92 * controlSolid);
    control[index + 1] = controlSolid;
  }
  return [chamber, control];
}

function referenceSample(data, { count, mineral }, x) {
  // At yaw zero on the middle row, pixel X maps to world X = distance * offset / size.
  // The 2³ field uses X + 0.5 for the x interpolation weight and 0.5 for y and z.
  let dissolved = 0;
  let solid = 0;
  for (let voxel = 0; voxel < 8; voxel++) {
    const weight = (voxel % 2 === 0 ? 0.5 - x : 0.5 + x) / 4;
    dissolved += weight * data[2 * (voxel * count + mineral)];
    for (let phase = 0; phase < count; phase++) {
      solid += weight * data[2 * (voxel * count + phase) + 1];
    }
  }
  const liquid = 1 - .92 * solid;
  return [dissolved / liquid, liquid];
}

const adapter = await navigator.gpu?.requestAdapter();
if (!adapter) {
  throw new Error('A WebGPU adapter is required for the difference check.');
}
const device = await adapter.requestDevice();
function upload(data, usage) {
  const buffer = device.createBuffer({
    size: data.byteLength,
    usage: usage | GPUBufferUsage.COPY_DST,
  });
  device.queue.writeBuffer(buffer, 0, data);
  return buffer;
}

function trialGroups(pipeline, uniforms, chamber, control) {
  const shared = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniforms } },
      { binding: 1, resource: { buffer: chamber } },
    ],
  });
  const isolated = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(1),
    entries: [{ binding: 0, resource: { buffer: control } }],
  });
  return [shared, isolated];
}

try {
  const code = await Deno.readTextFile(
    new URL('./src/shaders/view.wgsl', import.meta.url),
  );
  const module = device.createShaderModule({ code });
  const pipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'triangle' },
    fragment: {
      module,
      entryPoint: 'difference',
      targets: [{ format: 'rgba8unorm' }],
    },
  });
  const probePipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'probe_difference' },
  });
  const texture = device.createTexture({
    size: [size, size],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });
  const view = texture.createView();
  const readback = device.createBuffer({
    size: bytesPerRow * size,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const sample = device.createBuffer({
    size: probeBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const sampleReadback = device.createBuffer({
    size: probeBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const resultGroup = device.createBindGroup({
    layout: probePipeline.getBindGroupLayout(2),
    entries: [{ binding: 0, resource: { buffer: sample } }],
  });
  function recordProbe(encoder, [shared, alone]) {
    const pass = encoder.beginComputePass();
    pass.setPipeline(probePipeline);
    pass.setBindGroup(0, shared);
    pass.setBindGroup(1, alone);
    pass.setBindGroup(2, resultGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(sample, 0, sampleReadback, 0, probeBytes);
  }

  for (const test of cases) {
    const input = fields(test);
    const offsetX = test.offsetX ?? 0;
    const worldX = distance * offsetX / size;
    const [sharedValue, sharedLiquid] = referenceSample(input[0], test, worldX);
    const [aloneValue, aloneLiquid] = referenceSample(input[1], test, worldX);
    const delta = sharedValue - aloneValue;
    const expectedProbe = [
      sharedValue,
      aloneValue,
      delta,
      1,
      sharedLiquid,
      aloneLiquid,
      worldX,
      0,
    ];
    const end = delta < 0 ? less : more;
    const fraction = Math.min(1, Math.abs(delta) / test.scale);
    const expected = neutral.map((channel, i) =>
      Math.round(channel + (end[i] - channel) * fraction)
    );
    const [chamber, control] = input.map((data) =>
      upload(data, GPUBufferUsage.STORAGE)
    );
    const uniforms = upload(
      new Float32Array([
        size,
        size,
        distance,
        0,
        .56,
        test.mineral + 1,
        2,
        0,
        test.count + 1,
        test.scale,
        size / 2 + offsetX,
        size / 2,
      ]),
      GPUBufferUsage.UNIFORM,
    );
    const [shared, isolated] = trialGroups(
      pipeline,
      uniforms,
      chamber,
      control,
    );
    const probeGroups = trialGroups(probePipeline, uniforms, chamber, control);
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view,
        loadOp: 'clear',
        storeOp: 'store',
        clearValue: [0, 0, 0, 1],
      }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, shared);
    pass.setBindGroup(1, isolated);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer(
      { texture },
      { buffer: readback, bytesPerRow },
      [size, size],
    );
    recordProbe(encoder, probeGroups);
    device.queue.submit([encoder.finish()]);
    await Promise.all([
      readback.mapAsync(GPUMapMode.READ),
      sampleReadback.mapAsync(GPUMapMode.READ),
    ]);
    const center = (size - 1) / 2;
    const offset = center * bytesPerRow + (center + offsetX) * 4;
    const pixel = new Uint8Array(readback.getMappedRange()).slice(
      offset,
      offset + 4,
    );
    readback.unmap();
    const point = new Float32Array(sampleReadback.getMappedRange()).slice();
    sampleReadback.unmap();
    if (
      pixel[3] !== 255 ||
      expected.some((value, i) => Math.abs(value - pixel[i]) > 1)
    ) {
      throw new Error(
        `${test.name} got RGB ${pixel.slice(0, 3)} · expected ${expected}`,
      );
    }
    const probeError = Math.max(
      ...expectedProbe.map((value, i) => Math.abs(value - point[i])),
    );
    if (!(probeError <= 1e-6)) {
      throw new Error(
        `${test.name} got probe ${point} · expected ${expectedProbe}`,
      );
    }
    if (test === cases[0]) {
      // Reuse the result buffer after a hit. A miss must clear the hit flag and values.
      device.queue.writeBuffer(uniforms, 40, new Float32Array([0.5, 0.5]));
      const miss = device.createCommandEncoder();
      recordProbe(miss, probeGroups);
      device.queue.submit([miss.finish()]);
      await sampleReadback.mapAsync(GPUMapMode.READ);
      const empty = new Float32Array(sampleReadback.getMappedRange()).every(
        (value) => value === 0,
      );
      sampleReadback.unmap();
      if (!empty) {
        throw new Error('A point outside the slice returned probe data.');
      }
    }
    uniforms.destroy();
    chamber.destroy();
    control.destroy();
    console.log(
      `${test.name} · difference ${delta.toFixed(5)} · RGB ${
        pixel.slice(0, 3)
      } · probe error ${probeError.toExponential(2)}`,
    );
  }
} finally {
  device.destroy();
}
