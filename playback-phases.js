// Serialized into the disposable browser tab by the playback runner.
export function capturePlaybackPhases() {
  const frameLabel = 'Simulate and present minerals';
  const phaseNames = {
    'Grow crystal': 'growth',
    'Draw the crystal and solution': 'cutaway',
    'Count eligible voxels by height': 'attachment',
    'Sum dissolved material across layer interfaces': 'transport',
    'Reduce profile chart peaks': 'chart_scale',
    'Draw paired height profiles': 'chart_draw',
  };
  const capacity = 4096;
  const frameEncoders = new WeakSet();
  let device;
  let recording;
  let frame;

  const create = GPUDevice.prototype.createCommandEncoder;
  GPUDevice.prototype.createCommandEncoder = function (descriptor) {
    const encoder = create.call(this, descriptor);
    if (descriptor?.label === frameLabel) {
      device = this;
      if (frame) frameEncoders.add(encoder);
    }
    return encoder;
  };

  for (const method of ['beginComputePass', 'beginRenderPass']) {
    const begin = GPUCommandEncoder.prototype[method];
    GPUCommandEncoder.prototype[method] = function (descriptor) {
      if (!frame || !frameEncoders.has(this)) {
        return begin.call(this, descriptor);
      }
      const phase = phaseNames[descriptor?.label];
      if (
        !phase || descriptor.timestampWrites || recording.count + 2 > capacity
      ) {
        throw new Error(
          'Unexpected playback pass or query limit: ' + descriptor?.label,
        );
      }
      const index = recording.count;
      recording.count += 2;
      frame.push({ phase, index });
      return begin.call(this, {
        ...descriptor,
        timestampWrites: {
          querySet: recording.querySet,
          beginningOfPassWriteIndex: index,
          endOfPassWriteIndex: index + 1,
        },
      });
    };
  }

  globalThis.playbackPhases = {
    startWindow() {
      if (!device?.features.has('timestamp-query')) {
        throw new Error(
          'Playback phase timing requires WebGPU timestamp-query support.',
        );
      }
      device.pushErrorScope('validation');
      recording = {
        querySet: device.createQuerySet({ type: 'timestamp', count: capacity }),
        count: 0,
      };
    },
    beginFrame() {
      frame = [];
    },
    endFrame() {
      const passes = frame;
      frame = undefined;
      return passes;
    },
    async finishWindow(frames) {
      const { querySet, count } = recording;
      recording = undefined;
      const bytes = count * 8;
      const resolved = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
      });
      const readback = device.createBuffer({
        size: bytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      try {
        const encoder = device.createCommandEncoder({
          label: 'Resolve playback pass timestamps',
        });
        encoder.resolveQuerySet(querySet, 0, count, resolved, 0);
        encoder.copyBufferToBuffer(resolved, 0, readback, 0, bytes);
        device.queue.submit([encoder.finish()]);
        const error = await device.popErrorScope();
        if (error) {
          throw new Error('Playback timestamp validation: ' + error.message);
        }
        await readback.mapAsync(GPUMapMode.READ);
        const timestamps = new BigUint64Array(readback.getMappedRange());
        for (const row of frames) {
          row.gpu_pass_ms = Object.fromEntries(
            row.passes.map(({ phase, index }) => {
              const start = timestamps[index];
              const end = timestamps[index + 1];
              if (start === 0n || end < start) {
                throw new Error('Invalid GPU timestamps for ' + phase);
              }
              return [phase, Number(end - start) / 1e6];
            }),
          );
          delete row.passes;
        }
      } finally {
        readback.destroy();
        resolved.destroy();
        querySet.destroy();
      }
    },
  };
}
