const size = 33;
const bytesPerRow = 256;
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

function centerConcentration(data, { count, mineral }) {
  // The center pixel maps to the center of the 2³ field, with equal voxel weights.
  let dissolved = 0;
  let solid = 0;
  for (let voxel = 0; voxel < 8; voxel++) {
    dissolved += data[2 * (voxel * count + mineral)];
    for (let phase = 0; phase < count; phase++) {
      solid += data[2 * (voxel * count + phase) + 1];
    }
  }
  return (dissolved / 8) / (1 - .92 * solid / 8);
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
  for (const test of cases) {
    const input = fields(test);
    const delta = centerConcentration(input[0], test) -
      centerConcentration(input[1], test);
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
        2.58,
        .10,
        .56,
        test.mineral + 1,
        2,
        0,
        test.count + 1,
        test.scale,
        0,
        0,
      ]),
      GPUBufferUsage.UNIFORM,
    );
    const shared = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniforms } },
        { binding: 1, resource: { buffer: chamber } },
      ],
    });
    const isolated = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(1),
      entries: [
        { binding: 0, resource: { buffer: control } },
      ],
    });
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
    device.queue.submit([encoder.finish()]);
    await readback.mapAsync(GPUMapMode.READ);
    const center = (size - 1) / 2;
    const offset = center * bytesPerRow + center * 4;
    const pixel = new Uint8Array(readback.getMappedRange()).slice(
      offset,
      offset + 4,
    );
    readback.unmap();
    uniforms.destroy();
    chamber.destroy();
    control.destroy();
    if (
      pixel[3] !== 255 ||
      expected.some((value, i) => Math.abs(value - pixel[i]) > 1)
    ) {
      throw new Error(
        `${test.name} got RGB ${pixel.slice(0, 3)} · expected ${expected}`,
      );
    }
    console.log(
      `${test.name} · difference ${delta.toFixed(5)} · RGB ${
        pixel.slice(0, 3)
      }`,
    );
  }
} finally {
  device.destroy();
}
