import { referenceAttachment } from './attachment-reference.js';

// These functions run in a disposable Chrome session against the local lab.
function enableSubgroupDevice() {
  const requestDevice = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = function (options = {}) {
    globalThis.attachmentAdapter = {
      vendor: this.info.vendor,
      architecture: this.info.architecture,
      description: this.info.description,
      backend: this.info.backend,
      subgroupMinSize: this.info.subgroupMinSize,
      subgroupMaxSize: this.info.subgroupMaxSize,
      subgroups: this.features.has('subgroups'),
    };
    if (!globalThis.attachmentAdapter.subgroups) {
      return requestDevice.call(this, options);
    }
    const requiredFeatures = new Set(options.requiredFeatures);
    requiredFeatures.add('subgroups');
    return requestDevice.call(this, { ...options, requiredFeatures });
  };
}

function captureAttachmentPipeline() {
  const createPipeline = GPUDevice.prototype.createComputePipeline;
  GPUDevice.prototype.createComputePipeline = function (descriptor) {
    const pipeline = createPipeline.call(this, descriptor);
    if (descriptor.label === 'profile_attachment_rect') {
      globalThis.attachmentPipeline = { descriptor, pipeline, device: this };
    }
    return pipeline;
  };
}

async function runInPage(
  referenceAttachment,
  subgroupSource,
  detailedTimestamps,
) {
  const el = (id) => document.getElementById(id);
  const ready = async (check, description) => {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      if (el('view-error')?.hidden === false) {
        throw new Error(el('view-error').textContent);
      }
      if (check()) return;
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
    throw new Error('Timed out waiting for ' + description);
  };
  await ready(() => el('scene')?.hidden === false, 'the initial render');
  const adapter = globalThis.attachmentAdapter;
  if (!globalThis.attachmentPipeline) {
    throw new Error('Attachment pipeline was not captured. Adapter: ' + JSON.stringify(adapter));
  }
  const { descriptor, pipeline: tree, device } = globalThis.attachmentPipeline;
  const pipelines = { tree };
  if (device.features.has('subgroups')) {
    pipelines.subgroup = await device.createComputePipelineAsync({
      ...descriptor,
      label: 'Subgroup benchmark',
      compute: {
        ...descriptor.compute,
        module: device.createShaderModule({ code: subgroupSource }),
        entryPoint: 'profile_attachment_subgroup_direct',
      },
    });
  }
  const timestamp = detailedTimestamps &&
    device.features.has('timestamp-query');

  const setPipeline = GPUComputePassEncoder.prototype.setPipeline;
  const setGroup = GPUComputePassEncoder.prototype.setBindGroup;
  const trackedPasses = new WeakSet();
  let path = 'tree';
  let fieldGroup;
  GPUComputePassEncoder.prototype.setPipeline = function (pipeline) {
    if (pipeline === tree) {
      trackedPasses.add(this);
      return setPipeline.call(this, pipelines[path]);
    }
    return setPipeline.call(this, pipeline);
  };
  GPUComputePassEncoder.prototype.setBindGroup = function (
    index,
    group,
    ...args
  ) {
    if (index === 0 && trackedPasses.has(this)) fieldGroup = group;
    return setGroup.call(this, index, group, ...args);
  };
  // Lab creates its static field groups during startup, so capture the GPUBuffer on a CDP preload.
  const volumes = globalThis.attachmentVolumes;
  const { Lab, benchmark_protocol, benchmark_seed_levels, shared_trial_grid_edge } = await import(
    '/pkg/pattern_engine.js'
  );
  const protocol = benchmark_protocol();
  const grownSteps = protocol.grown_steps;
  el('rotation').value = String(protocol.rotation_degrees);
  el('salt').value = String(benchmark_seed_levels('halite')[0]);
  protocol.free();
  const frame = Lab.prototype.frame;
  const read = Lab.prototype.read_attachment_profile;
  let activeSample;
  Lab.prototype.frame = function (...args) {
    if (args[9] && activeSample) activeSample.start = performance.now();
    return frame.apply(this, args);
  };
  Lab.prototype.read_attachment_profile = async function () {
    const sample = activeSample;
    const counts = await read.call(this);
    if (sample) {
      sample.counts = counts;
      sample.readbackMs = performance.now() - sample.start;
    }
    return counts;
  };
  const chart = el('attachment-count-step');
  const observeChart = new MutationObserver(() => {
    if (
      activeSample?.counts &&
      chart.textContent.endsWith('Step ' + activeSample.step)
    ) {
      activeSample.chartMs = performance.now() - activeSample.start;
    }
  });
  observeChart.observe(chart, {
    childList: true,
    subtree: true,
    characterData: true,
  });

  const edge = shared_trial_grid_edge();
  const tileX = descriptor.compute.constants.ATTACHMENT_TILE_X;
  const tileZ = descriptor.compute.constants.ATTACHMENT_TILE_Z;
  const bytes = edge * Uint32Array.BYTES_PER_ELEMENT;
  const stagingUsage = GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ;
  const output = device.createBuffer({
    size: bytes,
    usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST |
      GPUBufferUsage.STORAGE,
  });
  const outputGroup = device.createBindGroup({
    layout: tree.getBindGroupLayout(1),
    entries: [{ binding: 0, resource: { buffer: output } }],
  });
  const readback = device.createBuffer({ size: bytes, usage: stagingUsage });
  const volumeStaging = device.createBuffer({
    size: edge ** 3 * 8,
    usage: stagingUsage,
  });
  const querySet = timestamp ? device.createQuerySet({ type: 'timestamp', count: 2 }) : null;
  const resolve = timestamp
    ? device.createBuffer({
      size: 16,
      usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
    })
    : null;
  const queryStaging = timestamp ? device.createBuffer({ size: 16, usage: stagingUsage }) : null;

  async function mapped(buffer, ArrayType) {
    await buffer.mapAsync(GPUMapMode.READ);
    try {
      return new ArrayType(buffer.getMappedRange().slice(0));
    } finally {
      buffer.unmap();
    }
  }

  async function scalarCounts() {
    const volume = volumes.get(fieldGroup);
    if (!volume || volume.size !== volumeStaging.size) {
      throw new Error('Halite field not captured');
    }
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(volume, 0, volumeStaging, 0, volume.size);
    device.queue.submit([encoder.finish()]);
    const voxels = await mapped(volumeStaging, Float32Array);
    const counts = new Uint32Array(edge);
    for (let layer = 0; layer < edge; layer++) {
      for (let z = 0; z < edge; z++) {
        for (let x = 0; x < edge; x++) {
          const [supply, support, room] = referenceAttachment(voxels, [
            x,
            layer,
            z,
          ], edge);
          counts[layer] += Number(
            Math.fround(supply) > Math.fround(0.13) &&
              support > Math.fround(0.08) && room > 0,
          );
        }
      }
    }
    return counts;
  }

  async function isolated(pipeline) {
    const encoder = device.createCommandEncoder();
    encoder.clearBuffer(output);
    const pass = encoder.beginComputePass(
      querySet
        ? {
          timestampWrites: {
            querySet,
            beginningOfPassWriteIndex: 0,
            endOfPassWriteIndex: 1,
          },
        }
        : {},
    );
    setPipeline.call(pass, pipeline);
    setGroup.call(pass, 0, fieldGroup);
    setGroup.call(pass, 1, outputGroup);
    pass.dispatchWorkgroups(Math.ceil(edge / tileX), edge, Math.ceil(edge / tileZ));
    pass.end();
    encoder.copyBufferToBuffer(output, 0, readback, 0, bytes);
    if (querySet) {
      encoder.resolveQuerySet(querySet, 0, 2, resolve, 0);
      encoder.copyBufferToBuffer(resolve, 0, queryStaging, 0, 16);
    }
    device.queue.submit([encoder.finish()]);
    const counts = await mapped(readback, Uint32Array);
    if (!querySet) return { counts };
    const [begin, end] = await mapped(queryStaging, BigUint64Array);
    return { counts, gpuUs: Number(end - begin) / 1000 };
  }

  async function live(name, step) {
    path = name;
    el('surface').click();
    const sample = { step };
    activeSample = sample;
    el('attachment').click();
    await ready(
      () => sample.chartMs !== undefined,
      'profile chart at step ' + step,
    );
    activeSample = undefined;
    return sample;
  }

  function verify(expected, actual, label) {
    const mismatch = expected.findIndex((count, layer) => count !== actual[layer]);
    if (actual.length !== expected.length || mismatch >= 0) {
      throw new Error(
        label + ' layer ' + mismatch + ' expected ' + expected[mismatch] +
          ', got ' + actual[mismatch],
      );
    }
  }

  function summary(samples, key) {
    const values = samples.map((sample) => sample[key]).filter(Number.isFinite)
      .sort((a, b) => a - b);
    if (!values.length) return null;
    return {
      min: values[0],
      median: values[Math.floor(values.length / 2)],
      max: values.at(-1),
    };
  }

  async function growTo(target) {
    const step = el('step');
    const play = el('play');
    const stop = new MutationObserver(() => {
      if (
        Number(step.value) >= target &&
        play.getAttribute('aria-pressed') === 'true'
      ) play.click();
    });
    stop.observe(step, { childList: true, subtree: true, characterData: true });
    try {
      play.click();
      await ready(
        () =>
          Number(step.value) === target &&
          play.getAttribute('aria-pressed') === 'false',
        'growth to step ' + target,
      );
    } finally {
      stop.disconnect();
    }
  }

  const warmups = 3;
  const sampleCount = 21;
  const rows = [];
  for (const layout of ['near', 'single']) {
    el('surface').click();
    el('layout').value = layout;
    el('layout').dispatchEvent(new Event('change'));
    await ready(
      () => el('step').value === '0',
      'the fresh ' + layout + ' field',
    );
    for (const step of [0, grownSteps]) {
      if (step) {
        el('surface').click();
        await growTo(step);
      }
      const first = await live('tree', step);
      const expected = await scalarCounts();
      verify(expected, first.counts, layout + ' snapshot');
      const paths = Object.keys(pipelines);
      const samples = Object.fromEntries(paths.map((name) => [name, []]));
      for (let round = 0; round < warmups + sampleCount; round++) {
        for (let i = 0; i < paths.length; i++) {
          const name = paths[(round + i) % paths.length];
          const label = layout + ' step ' + step + ' ' + name;
          const offscreen = await isolated(pipelines[name]);
          verify(expected, offscreen.counts, label + ' isolated');
          const profile = await live(name, step);
          verify(expected, profile.counts, label + ' chart');
          if (round >= warmups) {
            samples[name].push({ ...profile, gpuUs: offscreen.gpuUs });
          }
        }
      }
      rows.push({
        layout,
        step,
        exactLayers: expected.length,
        eligible: expected.reduce((total, count) => total + count, 0),
        paths: Object.fromEntries(paths.map((name) => [name, {
          gpuUs: summary(samples[name], 'gpuUs'),
          readbackMs: summary(samples[name], 'readbackMs'),
          chartMs: summary(samples[name], 'chartMs'),
        }])),
      });
    }
  }
  return {
    adapter,
    deviceSubgroups: device.features.has('subgroups'),
    timestamp,
    gridEdge: edge,
    initialDissolved: Number(el('salt').value),
    rotationDegrees: Number(el('rotation').value),
    warmups,
    sampleCount,
    rows,
  };
}

function captureVolumeGroups() {
  const create = GPUDevice.prototype.createBindGroup;
  const volumes = globalThis.attachmentVolumes = new WeakMap();
  GPUDevice.prototype.createBindGroup = function (descriptor) {
    const group = create.call(this, descriptor);
    const field = descriptor.entries.find(({ binding, resource }) =>
      binding === 1 && /^Volume [AB]$/.test(resource.buffer?.label)
    );
    if (field) volumes.set(group, field.resource.buffer);
    return group;
  };
}

async function connect(profile) {
  const deadline = Date.now() + 10000;
  let port;
  while (!port && Date.now() < deadline) {
    try {
      port = (await Deno.readTextFile(profile + '/DevToolsActivePort')).split(
        /\r?\n/,
      )[0];
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!port) throw new Error('Chrome DevTools did not start');
  const [tab] = await (await fetch('http://127.0.0.1:' + port + '/json/list'))
    .json();
  const socket = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  const pending = new Map();
  let next = 0;
  socket.onmessage = ({ data }) => {
    const { id, result, error } = JSON.parse(data);
    const command = pending.get(id);
    if (command) {
      pending.delete(id);
      if (error) command.reject(new Error(error.message));
      else command.resolve(result);
    }
  };
  socket.onclose = () => {
    for (const { reject } of pending.values()) {
      reject(new Error('Chrome DevTools closed'));
    }
  };
  return {
    close: () => socket.close(),
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++next;
        pending.set(id, { resolve, reject });
        socket.send(JSON.stringify({ id, method, params }));
      }),
  };
}

async function cleanChrome(browser, scratch, profile) {
  if (browser) {
    try {
      browser.kill();
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
    }
    await browser.status;
  }
  const separator = Deno.build.os === 'windows' ? '\\' : '/';
  const resolved = await Deno.realPath(profile);
  if (!resolved.startsWith(scratch + separator + 'pattern-attachment-chrome-')) {
    throw new Error('Unexpected Chrome profile path: ' + resolved);
  }
  await Deno.remove(resolved, { recursive: true });
}

const [chrome, option] = Deno.args;
if (!chrome || (option !== undefined && option !== '--latency-only')) {
  throw new Error(
    'Pass the Chrome executable path and optionally --latency-only',
  );
}
const detailedTimestamps = option === undefined;
const shaders = await Promise.all([
  'attachment',
  'single_transport',
  'view_field',
  'attachment_profile',
  'attachment_subgroups',
].map((name) => Deno.readTextFile(new URL('./src/shaders/' + name + '.wgsl', import.meta.url))));
const source = ['enable subgroups;', ...shaders].join('\n');
const target = new URL('./target/', import.meta.url);
await Deno.mkdir(target, { recursive: true });
const scratch = await Deno.realPath(target);
const profile = await Deno.makeTempDir({
  dir: scratch,
  prefix: 'pattern-attachment-chrome-',
});
let browser;
let session;
try {
  browser = new Deno.Command(chrome, {
    args: [
      '--headless=new',
      '--remote-debugging-port=0',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-background-networking',
      '--user-data-dir=' + profile,
      ...(detailedTimestamps ? ['--enable-webgpu-developer-features'] : []),
      'about:blank',
    ],
    stdout: 'null',
    stderr: 'null',
  }).spawn();
  session = await connect(profile);
  const { send } = session;
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 960,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: [
      enableSubgroupDevice,
      captureAttachmentPipeline,
      captureVolumeGroups,
    ]
      .map((fn) => '(' + fn.toString() + ')();').join('\n'),
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });
  const { product } = await send('Browser.getVersion');
  const deadline = Date.now() + 10000;
  while (true) {
    const { result } = await send('Runtime.evaluate', {
      expression: 'location.origin',
    });
    if (result.value === 'http://127.0.0.1:8080') break;
    if (Date.now() > deadline) throw new Error('The local lab did not load');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: '(' + runInPage.toString() + ')(' +
      referenceAttachment.toString() +
      ', ' + JSON.stringify(source) + ', ' + detailedTimestamps + ')',
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new Error(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    );
  }
  console.log(JSON.stringify({ browser: product, ...result.value }, null, 2));
} finally {
  session?.close();
  try {
    await cleanChrome(browser, scratch, profile);
  } catch (error) {
    console.warn('Could not clean up temporary Chrome profile:', error.message);
  }
}
