// These functions are serialized into the disposable benchmark tab.
export function profilePage() {
  const el = (id) => document.getElementById(id);
  async function ready(check, description) {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      if (el('view-error')?.hidden === false) throw new Error(el('view-error').textContent);
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    throw new Error('Timed out waiting for ' + description);
  }

  async function setup() {
    const { Lab, benchmark_protocol, benchmark_seed_levels, shared_trial_grid_edge } = await import(
      '/pkg/pattern_engine.js'
    );
    const protocol = benchmark_protocol();
    const grownSteps = protocol.grown_steps;
    el('rotation').value = String(protocol.rotation_degrees);
    el('salt').value = String(benchmark_seed_levels('halite')[0]);
    protocol.free();
    return { Lab, grownSteps, edge: shared_trial_grid_edge() };
  }

  async function seed(layout) {
    el('surface').click();
    el('layout').value = layout;
    el('layout').dispatchEvent(new Event('change'));
    await ready(() => el('step').value === '0', 'the fresh ' + layout + ' field');
  }

  async function growTo(target) {
    const step = el('step');
    const play = el('play');
    const stop = new MutationObserver(() => {
      if (Number(step.value) >= target && play.getAttribute('aria-pressed') === 'true') {
        play.click();
      }
    });
    stop.observe(step, { childList: true, subtree: true, characterData: true });
    try {
      play.click();
      await ready(
        () => Number(step.value) === target && play.getAttribute('aria-pressed') === 'false',
        'growth to step ' + target,
      );
    } finally {
      stop.disconnect();
    }
  }

  function summary(samples, key) {
    const values = samples.map((sample) => sample[key]).filter(Number.isFinite).sort((a, b) =>
      a - b
    );
    if (!values.length) return null;
    return { min: values[0], median: values[Math.floor(values.length / 2)], max: values.at(-1) };
  }

  return { el, ready, setup, seed, growTo, summary };
}

export function captureProfileBuffers() {
  const labels = [
    'Attachment counts',
    'Attachment profile readback',
    'Layer transport totals',
    'Transport profile readback',
    'Paired profile readback',
  ];
  const devices = globalThis.profileBuffers = new WeakMap();
  const create = GPUDevice.prototype.createBuffer;
  GPUDevice.prototype.createBuffer = function (descriptor) {
    const buffer = create.call(this, descriptor);
    if (labels.includes(descriptor.label)) {
      if (!devices.has(this)) devices.set(this, new Map());
      devices.get(this).set(descriptor.label, buffer);
    }
    return buffer;
  };
}

export async function compareProfileReadback(
  referenceAttachment,
  detailedTimestamps,
  page,
  compareMaps,
) {
  const { el, ready, setup, seed, growTo, summary } = page();
  await ready(() => el('scene')?.hidden === false, 'the initial render');
  const { Lab, grownSteps, edge } = await setup();
  const { device } = globalThis.attachmentPipeline;
  const buffers = globalThis.profileBuffers.get(device);
  if (!buffers) throw new Error('The paired profile buffers were unavailable');
  const counts = buffers.get('Attachment counts');
  const flow = buffers.get('Layer transport totals');
  const countReadback = buffers.get('Attachment profile readback');
  const flowReadback = buffers.get('Transport profile readback');
  const pairedReadback = buffers.get('Paired profile readback');
  if (!counts || !flow || !countReadback || !flowReadback || (compareMaps && !pairedReadback)) {
    throw new Error('The paired profile buffers were unavailable');
  }
  const timestamp = detailedTimestamps && device.features.has('timestamp-query');
  const mapUsage = GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ;
  const volumeStaging = device.createBuffer({ size: edge ** 3 * 8, usage: mapUsage });
  const querySet = timestamp ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const resolve = timestamp
    ? device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    })
    : null;
  const queryStaging = timestamp ? device.createBuffer({ size: 16, usage: mapUsage }) : null;
  const passKind = {
    'Count eligible voxels by height': 'count',
    'Sum dissolved material across layer interfaces': 'flow',
  };
  const sequences = {
    interleaved: 'count pass, count copy, flow pass, flow copy',
    'copies-last': 'count pass, flow pass, count copy, flow copy',
  };
  const begin = GPUCommandEncoder.prototype.beginComputePass;
  const finish = GPUCommandEncoder.prototype.finish;
  const copy = GPUCommandEncoder.prototype.copyBufferToBuffer;
  const bindGroup = GPUComputePassEncoder.prototype.setBindGroup;
  const measuredPasses = new WeakMap();
  let sample;
  let liveOrder;

  function stage(encoder, kind) {
    const [source, target] = kind === 'count' ? [counts, countReadback] : [flow, flowReadback];
    copy.call(encoder, source, 0, target, 0, source.size);
    sample.actual.push(kind + ' copy');
  }

  GPUCommandEncoder.prototype.beginComputePass = function (descriptor) {
    const kind = passKind[descriptor?.label];
    if (!sample || !kind) return begin.call(this, descriptor);
    if (kind === 'count') sample.encoder = this;
    if (sample.encoder !== this) throw new Error('The paired passes used different encoders');
    if (kind === 'flow' && sample.order === 'interleaved') stage(this, 'count');
    const name = kind + ' pass';
    sample.original.push(name);
    sample.actual.push(name);
    const pass = begin.call(
      this,
      querySet
        ? {
          ...descriptor,
          timestampWrites: kind === 'count'
            ? { querySet, beginningOfPassWriteIndex: 0 }
            : { querySet, endOfPassWriteIndex: 1 },
        }
        : descriptor,
    );
    measuredPasses.set(pass, kind);
    return pass;
  };

  GPUComputePassEncoder.prototype.setBindGroup = function (index, group, ...args) {
    const kind = measuredPasses.get(this);
    if (sample && index === 0 && kind) {
      if (kind === 'count') sample.field = group;
      else if (sample.field !== group) throw new Error('The paired passes used different fields');
    }
    return bindGroup.call(this, index, group, ...args);
  };

  GPUCommandEncoder.prototype.copyBufferToBuffer = function (...args) {
    const kind = args[0] === counts ? 'count' : args[0] === flow ? 'flow' : null;
    if (sample?.encoder === this && kind) {
      const source = kind === 'count' ? counts : flow;
      const packed = sample.order === 'one-map';
      const target = packed ? pairedReadback : kind === 'count' ? countReadback : flowReadback;
      const offset = packed && kind === 'flow' ? counts.size : 0;
      if (
        target !== args[2] || args[1] !== 0 || args[3] !== offset ||
        (args[4] ?? source.size) !== source.size
      ) {
        throw new Error('Unexpected ' + kind + ' staging range');
      }
      sample.original.push(kind + ' copy');
      if (!compareMaps) return;
      sample.actual.push(kind + ' copy');
    }
    copy.apply(this, args);
  };

  GPUCommandEncoder.prototype.finish = function (...args) {
    if (sample?.encoder === this) {
      const original = sample.original.join(', ');
      if (!liveOrder) liveOrder = original;
      if (original !== liveOrder || !Object.values(sequences).includes(original)) {
        throw new Error('Unexpected live staging sequence: ' + original);
      }
      if (!compareMaps) {
        if (sample.order === 'copies-last') stage(this, 'count');
        stage(this, 'flow');
      }
      const expected = sequences[compareMaps ? 'copies-last' : sample.order];
      if (sample.actual.join(', ') !== expected) {
        throw new Error('Unexpected measured staging sequence');
      }
      if (querySet) {
        this.resolveQuerySet(querySet, 0, 2, resolve, 0);
        copy.call(this, resolve, 0, queryStaging, 0, 16);
      }
    }
    return finish.apply(this, args);
  };

  const frame = Lab.prototype.frame;
  Lab.prototype.frame = function (...args) {
    if (sample && args[9] && args[10]) {
      args[11] = sample.order === 'one-map';
      sample.start = performance.now();
    }
    return frame.apply(this, args);
  };
  const readPaired = Lab.prototype.read_paired_profiles;
  Lab.prototype.read_paired_profiles = function () {
    const current = sample;
    if (!current) return readPaired.call(this);
    const read = current.order === 'one-map'
      ? readPaired.call(this)
      : Promise.all([this.read_attachment_profile(), this.read_transport_profile()]);
    return read.then(([counts, flow]) => {
      current.counts = counts;
      current.flow = flow;
      current.readbackMs = performance.now() - current.start;
      return [counts, flow];
    });
  };
  if (compareMaps) {
    const map = GPUBuffer.prototype.mapAsync;
    const targets = new Set([countReadback, flowReadback, pairedReadback]);
    GPUBuffer.prototype.mapAsync = function (...args) {
      const current = sample;
      if (!current || !targets.has(this)) return map.apply(this, args);
      if (
        args[0] !== GPUMapMode.READ || (args[1] ?? 0) !== 0 || (args[2] ?? this.size) !== this.size
      ) {
        throw new Error('Unexpected profile map range');
      }
      current.firstMap ??= performance.now();
      current.maps.push(this);
      const pending = map.apply(this, args);
      // Observe completion without replacing the promise used by Wasm.
      pending.then(() => {
        current.mapMs = performance.now() - current.firstMap;
      }, () => {});
      return pending;
    };
  }
  const stepLabel = el('attachment-count-step');
  const observer = new MutationObserver(() => {
    if (
      sample?.counts && sample.flow && stepLabel.textContent.endsWith('Step ' + sample.step) &&
      !el('transport-chart').hidden
    ) sample.chartMs = performance.now() - sample.start;
  });
  observer.observe(stepLabel, { childList: true, subtree: true, characterData: true });

  async function mapped(buffer, ArrayType) {
    await buffer.mapAsync(GPUMapMode.READ);
    try {
      return new ArrayType(buffer.getMappedRange().slice(0));
    } finally {
      buffer.unmap();
    }
  }

  async function reference(field) {
    const volume = globalThis.attachmentVolumes.get(field);
    if (volume?.size !== volumeStaging.size) throw new Error('The halite snapshot was unavailable');
    const encoder = device.createCommandEncoder();
    copy.call(encoder, volume, 0, volumeStaging, 0, volume.size);
    device.queue.submit([encoder.finish()]);
    const cells = await mapped(volumeStaging, Float32Array);
    const expectedCounts = new Uint32Array(edge);
    const expectedFlow = new Float64Array(edge + 1);
    const absolute = new Float64Array(edge + 1);
    const diffusion = Math.fround(0.15);
    for (let z = 0; z < edge; z++) {
      for (let y = 0; y < edge; y++) {
        for (let x = 0; x < edge; x++) {
          const [amount, support, room] = referenceAttachment(cells, [x, y, z], edge);
          expectedCounts[y] += Number(
            Math.fround(amount) > Math.fround(0.13) &&
              support > Math.fround(0.08) && room > 0,
          );
          if (y === 0) continue;
          const upper = 2 * ((z * edge + y) * edge + x);
          const lower = upper - 2 * edge;
          const face = diffusion * (1 - Math.max(cells[lower + 1], cells[upper + 1])) *
            (cells[lower] - cells[upper]);
          expectedFlow[y] += face;
          absolute[y] += Math.abs(face);
        }
      }
    }
    return { expectedCounts, expectedFlow, absolute };
  }

  function verify(current, { expectedCounts, expectedFlow, absolute }) {
    if (current.counts.length !== edge || current.flow.length !== edge + 1) {
      throw new Error('Wrong profile sizes for ' + current.order);
    }
    let maxError = 0;
    for (let i = 0; i <= edge; i++) {
      if (i < edge && current.counts[i] !== expectedCounts[i]) {
        throw new Error('Attachment count differs at layer ' + i);
      }
      const error = Math.abs(current.flow[i] - expectedFlow[i]);
      const tolerance = absolute[i] === 0 ? 0 : Math.max(1e-7, 2e-6 * absolute[i]);
      if (!(error <= tolerance)) throw new Error('Transport differs at interface ' + i);
      maxError = Math.max(error, maxError);
    }
    const layer = Number(el('attachment-chart').getAttribute('aria-valuenow'));
    const displayedCount = Number(
      el('attachment-count').textContent.split('/')[0].replaceAll(',', ''),
    );
    const displayedFlow = (id) => Number(el(id).textContent.replace('−', '-'));
    if (
      displayedCount !== current.counts[layer] ||
      !(Math.abs(displayedFlow('transport-lower') - current.flow[layer]) <= 5.01e-7) ||
      !(Math.abs(displayedFlow('transport-upper') - current.flow[layer + 1]) <= 5.01e-7)
    ) {
      throw new Error('The chart labels differ from the paired sample');
    }
    return maxError;
  }

  async function measure(order, step) {
    const current = sample = { order, step, original: [], actual: [], maps: [] };
    el('surface').click();
    el('attachment').click();
    await ready(() => Number.isFinite(current.chartMs), order + ' chart at step ' + step);
    sample = undefined;
    if (compareMaps) {
      const expected = order === 'one-map' ? [pairedReadback] : [countReadback, flowReadback];
      if (
        current.maps.length !== expected.length ||
        !expected.every((target) => current.maps.includes(target)) ||
        !Number.isFinite(current.mapMs)
      ) throw new Error('Wrong staging maps for ' + order);
    }
    if (querySet) {
      const [start, end] = await mapped(queryStaging, BigUint64Array);
      if (end > start) current.gpuUs = Number(end - start) / 1000;
    }
    return current;
  }

  const warmups = 3;
  const sampleCount = 21;
  const orders = compareMaps ? ['two-maps', 'one-map'] : ['interleaved', 'copies-last'];
  const rows = [];
  el('show-transport').checked = true;
  for (const layout of ['near', 'single']) {
    await seed(layout);
    for (const step of [0, grownSteps]) {
      if (step) {
        el('surface').click();
        await growTo(step);
      }
      const first = await measure(orders[0], step);
      const expected = await reference(first.field);
      let maxError = verify(first, expected);
      const samples = Object.fromEntries(orders.map((order) => [order, []]));
      for (let round = 0; round < warmups + sampleCount; round++) {
        for (let i = 0; i < orders.length; i++) {
          const order = orders[(round + i) % orders.length];
          const result = await measure(order, step);
          maxError = Math.max(maxError, verify(result, expected));
          if (compareMaps && result.flow.some((value, i) => !Object.is(value, first.flow[i]))) {
            throw new Error('The staging paths returned different flow values');
          }
          if (round >= warmups) samples[order].push(result);
        }
      }
      rows.push({
        layout,
        step,
        exactLayers: edge,
        interfaces: edge + 1,
        maxError,
        paths: Object.fromEntries(orders.map((order) => {
          const values = samples[order];
          const measured = compareMaps
            ? { maps: values[0].maps.length, mapMs: summary(values, 'mapMs') }
            : { gpuUs: summary(values, 'gpuUs') };
          return [order, {
            ...measured,
            readbackMs: summary(values, 'readbackMs'),
            chartMs: summary(values, 'chartMs'),
          }];
        })),
      });
    }
  }
  observer.disconnect();
  return {
    adapter: globalThis.attachmentAdapter,
    timestamp,
    gridEdge: edge,
    initialDissolved: Number(el('salt').value),
    rotationDegrees: Number(el('rotation').value),
    copiedBytes: counts.size + flow.size,
    liveOrder,
    warmups,
    sampleCount,
    rows,
  };
}
