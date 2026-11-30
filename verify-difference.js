import { referenceAttachment } from './attachment-reference.js';

const size = 33;
const bytesPerRow = 256;
const distance = 2.58;
const probeBytes = 8 * Float32Array.BYTES_PER_ELEMENT;
const profileSamples = 64;
const profileBytes = profileSamples * 4 * Float32Array.BYTES_PER_ELEMENT;
const endpoints = new Float32Array([-.38, -.17, .42, .28]);
const sliceHeight = .23;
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

function fields({ count, mineral, shared, alone, offsetX }) {
  const chamber = new Float32Array(8 * count * 2);
  const control = new Float32Array(chamber.length);
  for (let voxel = 0; voxel < 8; voxel++) {
    const x = voxel % 2;
    const layer = offsetX ? .06 * ((voxel >> 1) & 1) : 0;
    const chamberSolid = .20 + .30 * x;
    const controlSolid = .08 + .20 * x;
    for (let phase = 0; phase < count; phase++) {
      const index = 2 * (voxel * count + phase);
      const level = phase === mineral ? shared[x] + layer : .12 + .21 * phase;
      chamber[index] = level * (1 - .92 * chamberSolid);
      chamber[index + 1] = chamberSolid / count;
    }
    const index = 2 * (voxel * count + mineral);
    control[index] = (alone[x] - layer) * (1 - .92 * controlSolid);
    control[index + 1] = controlSolid;
  }
  return [chamber, control];
}

function referenceSample(data, { count, mineral }, [x, y, z]) {
  // At yaw zero on the middle row, pixel X maps to world X = distance * offset / size.
  // Within the inner 2³ footprint, each coordinate plus 0.5 is its interpolation weight.
  let dissolved = 0;
  let solid = 0;
  for (let voxel = 0; voxel < 8; voxel++) {
    const weight = (voxel & 1 ? 0.5 + x : 0.5 - x) *
      (voxel & 2 ? 0.5 + y : 0.5 - y) * (voxel & 4 ? 0.5 + z : 0.5 - z);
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

async function checkAttachmentProfiles(viewSources) {
  const reduction = await Deno.readTextFile(
    new URL('./src/shaders/attachment_profile.wgsl', import.meta.url),
  );
  const module = device.createShaderModule({
    code: [...viewSources, reduction].join('\n'),
  });
  const reducers = await Promise.all([
    ...[32, 64, 128, 256].map((
      lanes,
    ) => [`Tiled (${lanes})`, 'profile_attachment', lanes, 0, 0]),
    ...[[32, 2], [16, 4], [8, 8]].map((
      [x, z],
    ) => [`Rect (${x}x${z})`, 'profile_attachment_rect', x * z, 0, 0, [x, z]]),
    ...[[32, 2], [16, 4]].map((
      [x, z],
    ) => [`Cached (${x}x${z})`, 'profile_attachment_rect_cached', x * z, 0, 0, [
      x,
      z,
    ]]),
    ['Tiled gated', 'profile_attachment', 64, 0, 1],
    ['Tiled staged', 'profile_attachment', 64, 0, 2],
    ['One layer', 'profile_attachment_by_layer', 256, 1, 0],
  ].map(async ([name, entryPoint, lanes, binding, diffusion, rect]) => ({
    name,
    lanes,
    binding,
    rect,
    pipeline: await device.createComputePipelineAsync({
      layout: 'auto',
      compute: {
        module,
        entryPoint,
        constants: {
          ATTACHMENT_COUNT_LANES: lanes,
          ATTACHMENT_TILE_X: rect?.[0] ?? lanes,
          ATTACHMENT_TILE_Z: rect?.[1] ?? 1,
          PROFILE_DIFFUSION: diffusion,
        },
      },
    }),
  })));
  const growthSources = await Promise.all(
    ['growth.wgsl', 'growth_dispatch.wgsl'].map((file) =>
      Deno.readTextFile(new URL(`./src/shaders/${file}`, import.meta.url))
    ),
  );
  const growth = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: {
      module: device.createShaderModule({
        code: [...viewSources.slice(0, 2), ...growthSources].join('\n'),
      }),
      entryPoint: 'direct',
    },
  });
  const uniforms = upload(
    new Float32Array([1, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0.15, 0.13]),
    GPUBufferUsage.UNIFORM,
  );
  for (const edge of [64, 33]) {
    const profileBytes = edge * Uint32Array.BYTES_PER_ELEMENT;
    const readback = device.createBuffer({
      size: profileBytes,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(uniforms, 24, new Float32Array([edge]));
    const voxels = new Float32Array(edge ** 3 * 2);
    const fields = Array.from(
      { length: 2 },
      () => upload(voxels, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC),
    );
    const fieldReadback = device.createBuffer({
      size: voxels.byteLength,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const model = new ArrayBuffer(96);
    new Uint32Array(model)[0] = edge;
    new Float32Array(model).set([0.15, 0.13, 0.30, 2.7, 1], 4);
    const modelBuffer = upload(new Uint8Array(model), GPUBufferUsage.UNIFORM);
    const growGroups = fields.map((field, i) =>
      device.createBindGroup({
        layout: growth.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: modelBuffer } },
          { binding: 1, resource: { buffer: field } },
          { binding: 2, resource: { buffer: fields[1 - i] } },
        ],
      })
    );
    const variants = reducers.map(
      ({ name, lanes, binding, rect, pipeline }) => {
        const output = device.createBuffer({
          size: profileBytes,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC |
            GPUBufferUsage.COPY_DST,
        });
        const outputGroup = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(1),
          entries: [{ binding, resource: { buffer: output } }],
        });
        const fieldGroups = fields.map((field) =>
          device.createBindGroup({
            layout: pipeline.getBindGroupLayout(0),
            entries: [
              { binding: 0, resource: { buffer: uniforms } },
              { binding: 1, resource: { buffer: field } },
            ],
          })
        );
        return {
          name,
          output,
          outputGroup,
          fieldGroups,
          pipeline,
          groups: rect
            ? [Math.ceil(edge / rect[0]), edge, Math.ceil(edge / rect[1])]
            : [binding === 0 ? Math.ceil(edge ** 2 / lanes) : 1, edge, 1],
          clear: binding === 0,
        };
      },
    );
    let current = 0;
    const verify = async (stage) => {
      const expected = new Uint32Array(edge);
      for (let layer = 0; layer < edge; layer++) {
        for (let z = 0; z < edge; z++) {
          for (let x = 0; x < edge; x++) {
            const [supply, support, room] = referenceAttachment(voxels, [
              x,
              layer,
              z,
            ], edge);
            expected[layer] += Number(
              Math.fround(supply) > Math.fround(0.13) &&
                support > Math.fround(0.08) && room > 0,
            );
          }
        }
      }
      for (
        const {
          name,
          output,
          outputGroup,
          fieldGroups,
          pipeline,
          groups,
          clear,
        } of variants
      ) {
        const encoder = device.createCommandEncoder();
        if (clear) encoder.clearBuffer(output);
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, fieldGroups[current]);
        pass.setBindGroup(1, outputGroup);
        pass.dispatchWorkgroups(...groups);
        pass.end();
        encoder.copyBufferToBuffer(output, 0, readback, 0, profileBytes);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(GPUMapMode.READ);
        const actual = new Uint32Array(readback.getMappedRange()).slice();
        readback.unmap();
        const layer = actual.findIndex((count, index) =>
          count !== expected[index]
        );
        if (layer >= 0) {
          throw new Error(
            `${edge}³ ${stage}, ${name}, layer ${layer} counted ${
              actual[layer]
            } · expected ${expected[layer]}`,
          );
        }
      }
      return expected;
    };
    const uniformCases = [
      ['All eligible', 0.64, 0.5, edge ** 2],
      ['Undersaturated', 0.06, 0.5, 0],
      ['At saturation', 0.13, 0.5, 0],
      ['Unsupported liquid', 0.64, 0, 0],
      ['Support at threshold', 0.64, 0.08, 0],
      ['Full solid', 0.64, 1, 0],
    ];
    for (const [stage, dissolved, solid, expected] of uniformCases) {
      for (let i = 0; i < voxels.length; i += 2) {
        voxels.set([dissolved, solid], i);
      }
      device.queue.writeBuffer(fields[current], 0, voxels);
      const counts = await verify(stage);
      if (!counts.every((count) => count === expected)) {
        throw new Error(
          `${edge}³ ${stage} counted ${counts} · expected ${expected}`,
        );
      }
    }
    for (let i = 0; i < voxels.length; i += 2) voxels.set([0.4, 0.5], i);
    // Five feeding faces at a wall reach 0.15. Four at an X–Z corner reach 0.12.
    const mid = Math.floor(edge / 2);
    const wall = mid * (edge ** 2 + edge);
    const cornerLayer = mid + 1;
    const corner = ((edge - 1) * edge + cornerLayer) * edge + edge - 1;
    voxels.set([0, 0], 2 * wall);
    voxels.set([0, 0], 2 * corner);
    device.queue.writeBuffer(fields[current], 0, voxels);
    const inflow = await verify('Wall and corner inflow');
    if (
      !inflow.every((count, layer) =>
        count === edge ** 2 - Number(layer === cornerLayer)
      )
    ) {
      throw new Error(
        `${edge}³ diffused supply case should activate every voxel except the corner`,
      );
    }
    console.log(
      `${edge}³ · all reducers matched every layer on six uniform fields and the wall and corner inflow case`,
    );

    for (let i = 0; i < voxels.length; i += 2) voxels.set([0.4, 0], i);
    // The support source crosses the X seam of a 32-wide tile and the Z seam of a 2-row tile.
    const supportCell = (2 * edge + mid) * edge + 32;
    voxels.set([0.2, 0.5], 2 * supportCell);
    device.queue.writeBuffer(fields[current], 0, voxels);
    const seams = await verify('Support across tile seams');
    if (
      !seams.every((count, layer) =>
        count ===
          (layer === mid
            ? (edge === 33 ? 4 : 5)
            : Number(Math.abs(layer - mid) === 1))
      )
    ) {
      throw new Error(
        `${edge}³ seam fixture should count the support voxel and each valid face neighbor`,
      );
    }
    console.log(`${edge}³ · all reducers matched support across tile seams`);

    const center = (edge - 1) / 2;
    for (let i = 0; i < edge ** 3; i++) {
      const x = i % edge - center;
      const y = Math.floor(i / edge) % edge - center - 0.7;
      const z = Math.floor(i / edge ** 2) - center;
      const solid = Math.max(
        0,
        Math.min(
          1,
          edge / 6 + 0.5 - Math.max(Math.abs(x), Math.abs(y), Math.abs(z)),
        ),
      );
      voxels.set([0.64 * (1 - solid), solid], 2 * i);
    }
    device.queue.writeBuffer(fields[current], 0, voxels);
    let previous = 0;
    for (const step of [0, 24, 65]) {
      if (step > previous) {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(growth);
        for (let tick = previous; tick < step; tick++) {
          pass.setBindGroup(0, growGroups[current]);
          pass.dispatchWorkgroups(
            Math.ceil(edge / 8),
            Math.ceil(edge / 4),
            Math.ceil(edge / 4),
          );
          current = 1 - current;
        }
        pass.end();
        encoder.copyBufferToBuffer(
          fields[current],
          0,
          fieldReadback,
          0,
          voxels.byteLength,
        );
        device.queue.submit([encoder.finish()]);
        await fieldReadback.mapAsync(GPUMapMode.READ);
        voxels.set(new Float32Array(fieldReadback.getMappedRange()));
        fieldReadback.unmap();
      }
      previous = step;
      const counts = await verify(`step ${step}`);
      console.log(
        `${edge}³ · step ${step} · all reducers matched ${counts.length} layers · midplane ${
          counts[Math.floor(edge / 2)]
        } · peak ${Math.max(...counts)}`,
      );
    }
  }
}

try {
  const sources = await Promise.all(
    ['attachment.wgsl', 'single_transport.wgsl', 'view_field.wgsl', 'view.wgsl']
      .map((file) =>
        Deno.readTextFile(new URL(`./src/shaders/${file}`, import.meta.url))
      ),
  );
  const module = device.createShaderModule({ code: sources.join('\n') });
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
  const profilePipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'profile_difference' },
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
  const lineOutput = device.createBuffer({
    size: profileBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const lineReadback = device.createBuffer({
    size: profileBytes,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });
  const lineInput = upload(endpoints, GPUBufferUsage.UNIFORM);
  const lineGroup = device.createBindGroup({
    layout: profilePipeline.getBindGroupLayout(2),
    entries: [
      { binding: 0, resource: { buffer: lineOutput } },
      { binding: 1, resource: { buffer: lineInput } },
    ],
  });
  const recordProbe = (encoder, [shared, alone]) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(probePipeline);
    pass.setBindGroup(0, shared);
    pass.setBindGroup(1, alone);
    pass.setBindGroup(2, resultGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(sample, 0, sampleReadback, 0, probeBytes);
  };

  const checkProfile = async (test, input, uniforms, chamber, control) => {
    device.queue.writeBuffer(uniforms, 28, new Float32Array([sliceHeight]));
    const [shared, alone] = trialGroups(
      profilePipeline,
      uniforms,
      chamber,
      control,
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(profilePipeline);
    pass.setBindGroup(0, shared);
    pass.setBindGroup(1, alone);
    pass.setBindGroup(2, lineGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(lineOutput, 0, lineReadback, 0, profileBytes);
    device.queue.submit([encoder.finish()]);
    await lineReadback.mapAsync(GPUMapMode.READ);
    const actual = new Float32Array(lineReadback.getMappedRange()).slice();
    lineReadback.unmap();

    const [x0, z0, x1, z1] = endpoints;
    const length = Math.hypot(x1 - x0, z1 - z0);
    let error = 0;
    for (let i = 0; i < profileSamples; i++) {
      const step = i / (profileSamples - 1);
      const p = [x0 + (x1 - x0) * step, sliceHeight, z0 + (z1 - z0) * step];
      const [cShared] = referenceSample(input[0], test, p);
      const [cAlone] = referenceSample(input[1], test, p);
      const expected = [step * length, cShared, cAlone, cShared - cAlone];
      error = Math.max(
        error,
        ...expected.map((value, j) => Math.abs(value - actual[4 * i + j])),
      );
    }
    if (!(error <= 1e-6)) {
      throw new Error(`${test.name} line profile error ${error}`);
    }
    return error;
  };

  for (const test of cases) {
    const input = fields(test);
    const offsetX = test.offsetX ?? 0;
    const worldX = distance * offsetX / size;
    const [sharedValue, sharedLiquid] = referenceSample(input[0], test, [
      worldX,
      0,
      0,
    ]);
    const [aloneValue, aloneLiquid] = referenceSample(input[1], test, [
      worldX,
      0,
      0,
    ]);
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
    const profileError = await checkProfile(
      test,
      input,
      uniforms,
      chamber,
      control,
    );
    uniforms.destroy();
    chamber.destroy();
    control.destroy();
    console.log(
      `${test.name} · difference ${delta.toFixed(5)} · RGB ${
        pixel.slice(0, 3)
      } · probe error ${probeError.toExponential(2)} · 64-point error ${
        profileError.toExponential(2)
      }`,
    );
  }

  const attachmentPipeline = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'triangle' },
    fragment: {
      module,
      entryPoint: 'crystal',
      targets: [{ format: 'rgba8unorm' }],
    },
  });
  const eligible = [87, 222, 168];
  const inactive = [13, 28, 26];
  const occupied = [179, 110, 61];
  // All six faces have distinct signed contributions. The +Z value sets the sign of the net exchange.
  const mixedExchange = (plusZ) => [
    [0, 1, 1, 0.171, 0.25],
    [2, 1, 1, 0.101, 0.25],
    [1, 0, 1, 0.181, 0.25],
    [1, 2, 1, 0.059, 0.25],
    [1, 1, 0, 0.192, 0.25],
    [1, 1, 2, plusZ, 0.25],
  ];
  const attachmentCases = [
    ['Unsupported liquid', [0.64, 0], 0, [], inactive],
    ['Support at threshold', [0.64, 0.08], 0, [], inactive],
    ['At saturation', [0.13, 0.25], 0, [], inactive],
    [
      'Mixed exchange ends above saturation',
      [0.13, 0.25],
      0,
      mixedExchange(0.07601),
      eligible,
    ],
    [
      'Mixed exchange ends below saturation',
      [0.13, 0.25],
      0,
      mixedExchange(0.07599),
      inactive,
    ],
    ['Full solid', [0.64, 1], 0, [], occupied],
    [
      'Diffusion supplies an empty voxel',
      [0.64, 0.5],
      0,
      [[1, 1, 1, 0, 0]],
      eligible,
    ],
    [
      'Diffusion depletes a supported voxel',
      [0, 0],
      0,
      [[1, 1, 1, 0.14, 0.25]],
      inactive,
    ],
    [
      'Interior voxel loses supply',
      [0, 0],
      0,
      [[1, 1, 1, 0.21, 0.5]],
      occupied,
    ],
    [
      'Upper reflecting wall preserves supply',
      [0, 0],
      0.68,
      [[1, 2, 1, 0.21, 0.5]],
      eligible,
    ],
    ['Lower reflecting wall preserves supply', [0, 0], -0.68, [[
      1,
      0,
      1,
      0.21,
      0.5,
    ]], eligible],
    ['Adjacent slice samples the inactive voxel', [0, 0], 0.30, [[
      1,
      2,
      1,
      0.21,
      0.5,
    ]], inactive],
  ];
  const halite = upload(new Float32Array(3 ** 3 * 2), GPUBufferUsage.STORAGE);
  const attachmentUniforms = upload(
    new Float32Array([size, size, distance, 0, 1.2, 4, 3, 0, 0, 0, 0.15, 0.13]),
    GPUBufferUsage.UNIFORM,
  );
  const attachmentGroup = device.createBindGroup({
    layout: attachmentPipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: attachmentUniforms } },
      { binding: 1, resource: { buffer: halite } },
    ],
  });
  const attachmentProbe = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module, entryPoint: 'probe_attachment' },
  });
  const attachmentProbeUniforms = upload(
    new Float32Array([
      size,
      size,
      distance,
      0,
      1.2,
      4,
      3,
      0,
      0.15,
      0.13,
      size / 2,
      size / 2,
    ]),
    GPUBufferUsage.UNIFORM,
  );
  const attachmentProbeGroup = device.createBindGroup({
    layout: attachmentProbe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: attachmentProbeUniforms } },
      { binding: 1, resource: { buffer: halite } },
    ],
  });
  const attachmentBytes = 20 * Float32Array.BYTES_PER_ELEMENT;
  const attachmentOutput = device.createBuffer({
    size: attachmentBytes,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const attachmentReadback = device.createBuffer({
    size: attachmentBytes,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const attachmentOutputGroup = device.createBindGroup({
    layout: attachmentProbe.getBindGroupLayout(1),
    entries: [{ binding: 1, resource: { buffer: attachmentOutput } }],
  });
  const recordAttachment = (encoder) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(attachmentProbe);
    pass.setBindGroup(0, attachmentProbeGroup);
    pass.setBindGroup(1, attachmentOutputGroup);
    pass.dispatchWorkgroups(1);
    pass.end();
    encoder.copyBufferToBuffer(
      attachmentOutput,
      0,
      attachmentReadback,
      0,
      attachmentBytes,
    );
  };
  for (const [name, base, slice, overrides, expected] of attachmentCases) {
    const voxels = Float32Array.from(
      { length: 3 ** 3 * 2 },
      (_, i) => base[i % 2],
    );
    for (const [x, y, z, dissolved, solid] of overrides) {
      voxels.set([dissolved, solid], 2 * ((z * 3 + y) * 3 + x));
    }
    device.queue.writeBuffer(halite, 0, voxels);
    device.queue.writeBuffer(attachmentUniforms, 28, new Float32Array([slice]));
    device.queue.writeBuffer(
      attachmentProbeUniforms,
      28,
      new Float32Array([slice]),
    );
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(attachmentPipeline);
    pass.setBindGroup(0, attachmentGroup);
    pass.draw(3);
    pass.end();
    encoder.copyTextureToBuffer(
      { texture },
      { buffer: readback, bytesPerRow },
      [size, size],
    );
    recordAttachment(encoder);
    device.queue.submit([encoder.finish()]);
    await Promise.all([
      readback.mapAsync(GPUMapMode.READ),
      attachmentReadback.mapAsync(GPUMapMode.READ),
    ]);
    const offset = ((size - 1) / 2) * (bytesPerRow + 4);
    const pixel = new Uint8Array(readback.getMappedRange()).slice(
      offset,
      offset + 4,
    );
    readback.unmap();
    const result = new Float32Array(attachmentReadback.getMappedRange())
      .slice();
    attachmentReadback.unmap();
    const index = [1, Math.floor((slice * 0.5 + 0.5) * 3), 1];
    const [x, y, z] = index;
    const before = voxels[2 * ((z * 3 + y) * 3 + x)];
    const faces = [];
    const wallMask = index.reduce(
      (mask, coord, axis) =>
        mask | (Number(coord === 0) << (2 * axis)) |
        (Number(coord === 2) << (2 * axis + 1)),
      0,
    );
    const values = [
      ...referenceAttachment(voxels, index, 3, faces),
      1,
      ...index,
      expected === eligible ? 1 : 0,
      0.13,
      0.08,
      before,
      0,
      ...faces,
      wallMask,
      0,
    ];
    const error = Math.max(
      ...values.map((value, i) => Math.abs(result[i] - value)),
    );
    if (
      pixel[3] !== 255 ||
      expected.some((value, i) => Math.abs(value - pixel[i]) > 1)
    ) {
      throw new Error(
        `${name} got attachment RGB ${
          pixel.slice(0, 3)
        } · expected ${expected}`,
      );
    }
    if (!(error <= 1e-6)) {
      throw new Error(
        `${name} got attachment probe ${result} · expected ${values}`,
      );
    }
    const measuredFaces = result.subarray(12, 18);
    const net = measuredFaces.reduce((total, value) => total + value, 0);
    const reconstructionError = Math.abs(result[10] + net - result[0]);
    if (
      !(reconstructionError <= 1e-6) ||
      measuredFaces.some((value, face) =>
        (wallMask & (1 << face)) && value !== 0
      )
    ) {
      throw new Error(
        `${name} did not reconstruct supply with zero exchange at the wall · ${result}`,
      );
    }
    console.log(
      `${name} · attachment RGB ${pixel.slice(0, 3)} · probe error ${
        error.toExponential(2)
      } · net ${net.toExponential(2)} · reconstruction error ${
        reconstructionError.toExponential(2)
      }`,
    );
  }
  device.queue.writeBuffer(
    attachmentProbeUniforms,
    40,
    new Float32Array([-100, -100]),
  );
  const miss = device.createCommandEncoder();
  recordAttachment(miss);
  device.queue.submit([miss.finish()]);
  await attachmentReadback.mapAsync(GPUMapMode.READ);
  const missed = new Float32Array(attachmentReadback.getMappedRange()).every((
    value,
  ) => value === 0);
  attachmentReadback.unmap();
  if (!missed) {
    throw new Error('An attachment miss retained data from its previous hit.');
  }
  await checkAttachmentProfiles(sources.slice(0, -1));
} finally {
  device.destroy();
}
