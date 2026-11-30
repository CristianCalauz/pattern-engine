import { renderCode, stencilCode } from './shaders.js';

const BRUSH_LIMIT = 32;
const WORKGROUP_SIZE = 16;

function makeBuffer(device, size, usage, label) {
  return device.createBuffer({ size, usage, label });
}

export async function connectGpu() {
  if (!globalThis.navigator?.gpu) throw new Error('WebGPU is unavailable in this browser.');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.info?.isFallbackAdapter) throw new Error('No hardware WebGPU adapter is available.');
  const timestamps = adapter.features.has('timestamp-query');
  const device = await adapter.requestDevice({ requiredFeatures: timestamps ? ['timestamp-query'] : [] });
  try {
    const stencil = device.createShaderModule({ code: stencilCode, label: 'Gray–Scott stencil' });
    const layout = device.createBindGroupLayout({ entries: [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
    ] });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const [direct, tiled] = await Promise.all(['direct', 'tiled'].map(entryPoint =>
      device.createComputePipelineAsync({ layout: pipelineLayout, compute: { module: stencil, entryPoint }, label: entryPoint })));
    return { device, layout, pipelines: { direct, tiled }, timestamps,
      name: adapter.info?.description || (adapter.info?.vendor ? `${adapter.info.vendor.toUpperCase()} WebGPU adapter` : 'WebGPU adapter') };
  } catch (error) {
    device.destroy();
    throw error;
  }
}

export class GpuField {
  constructor(gpu, width, height) {
    this.gpu = gpu;
    this.device = gpu.device;
    this.width = width;
    this.height = height;
    this.size = width * height * 8;
    this.index = 0;
    const { device } = this;
    this.fields = [0, 1].map(i => makeBuffer(device, this.size,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC, `Field ${i}`));
    this.params = [0, 1].map(i => makeBuffer(device, 32, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, `Params ${i}`));
    this.points = makeBuffer(device, BRUSH_LIMIT * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST, 'Brush points');
    this.groups = this.params.map(params => this.fields.map((source, index) => device.createBindGroup({ layout: gpu.layout, entries: [
      { binding: 0, resource: { buffer: source } }, { binding: 1, resource: { buffer: this.fields[1 - index] } },
      { binding: 2, resource: { buffer: params } }, { binding: 3, resource: { buffer: this.points } },
    ] })));
    this.parameterData = new ArrayBuffer(32);
    this.brushData = new Float32Array(BRUSH_LIMIT * 4);
  }

  reset(field) {
    this.index = 0;
    this.device.queue.writeBuffer(this.fields[0], 0, field);
  }

  configure(feed, kill, brush = []) {
    const words = new Uint32Array(this.parameterData);
    const floats = new Float32Array(this.parameterData);
    words[0] = this.width;
    words[1] = this.height;
    floats[2] = feed;
    floats[3] = kill;
    words[4] = 0;
    this.device.queue.writeBuffer(this.params[0], 0, this.parameterData);
    const count = Math.min(brush.length, BRUSH_LIMIT);
    if (count) {
      words[4] = count;
      for (let i = 0; i < count; i++) {
        const { x, y, radius } = brush[i];
        this.brushData.set([x, y, radius, 0], i * 4);
      }
      this.device.queue.writeBuffer(this.params[1], 0, this.parameterData);
      this.device.queue.writeBuffer(this.points, 0, this.brushData, 0, count * 4);
    }
  }

  encode(encoder, kernel, steps, hasBrush = false, timestampWrites) {
    const pass = encoder.beginComputePass({ timestampWrites });
    pass.setPipeline(this.gpu.pipelines[kernel]);
    const groupsX = Math.ceil(this.width / WORKGROUP_SIZE);
    const groupsY = Math.ceil(this.height / WORKGROUP_SIZE);
    for (let i = 0; i < steps; i++) {
      pass.setBindGroup(0, this.groups[Number(hasBrush && i === 0)][this.index]);
      pass.dispatchWorkgroups(groupsX, groupsY);
      this.index = 1 - this.index;
    }
    pass.end();
  }

  async read() {
    const buffer = makeBuffer(this.device, this.size, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, 'Field validation');
    try {
      const encoder = this.device.createCommandEncoder();
      encoder.copyBufferToBuffer(this.fields[this.index], 0, buffer, 0, this.size);
      this.device.queue.submit([encoder.finish()]);
      await buffer.mapAsync(GPUMapMode.READ);
      return new Float32Array(buffer.getMappedRange().slice(0));
    } finally {
      buffer.destroy();
    }
  }

  destroy() {
    for (const buffer of [...this.fields, ...this.params, this.points]) buffer.destroy();
  }
}

export async function createRenderer(gpu, canvas) {
  const { device } = gpu;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const module = device.createShaderModule({ code: renderCode, label: 'Concentration relief' });
  const pipeline = await device.createRenderPipelineAsync({ layout: 'auto', vertex: { module, entryPoint: 'vertex' },
    fragment: { module, entryPoint: 'fragment', targets: [{ format }] } });
  const context = canvas.getContext('webgpu');
  if (!context) throw new Error('This canvas cannot use WebGPU.');
  context.configure({ device, format, alphaMode: 'opaque' });
  const uniform = makeBuffer(device, 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST, 'View');
  const data = new ArrayBuffer(16);
  let field;
  let groups;

  return {
    draw(encoder, current) {
      if (current !== field) {
        field = current;
        groups = field.fields.map(buffer => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer } }, { binding: 1, resource: { buffer: uniform } },
        ] }));
      }
      const words = new Uint32Array(data);
      const floats = new Float32Array(data);
      words[0] = field.width;
      words[1] = field.height;
      floats[2] = canvas.width;
      floats[3] = canvas.height;
      device.queue.writeBuffer(uniform, 0, data);
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }] });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, groups[field.index]);
      pass.draw(3);
      pass.end();
    },
    destroy() {
      context.unconfigure();
      uniform.destroy();
    },
  };
}

export function createTimer(gpu) {
  if (!gpu.timestamps) return null;
  const { device } = gpu;
  const querySet = device.createQuerySet({ type: 'timestamp', count: 2 });
  const resolved = makeBuffer(device, 16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC, 'Timestamp resolve');
  const readback = makeBuffer(device, 16, GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ, 'Timestamp readback');
  return {
    writes: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 },
    encode(encoder) {
      encoder.resolveQuerySet(querySet, 0, 2, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, readback, 0, 16);
    },
    async read() {
      await readback.mapAsync(GPUMapMode.READ);
      const [start, end] = new BigUint64Array(readback.getMappedRange());
      readback.unmap();
      return end > start ? Number(end - start) / 1e6 : null;
    },
    destroy() {
      querySet.destroy();
      resolved.destroy();
      readback.destroy();
    },
  };
}
