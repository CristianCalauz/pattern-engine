import { benchmark, STEPS, TOLERANCE } from './benchmark.js';
import { presets, seedField } from './model.js';
import { connectGpu, createRenderer, GpuField } from './webgpu.js';

const byId = id => document.getElementById(id);
const viewport = byId('viewport');
const snapshot = byId('snapshot');
const gpuCanvas = byId('gpu-canvas');
const cpuCanvas = byId('cpu-canvas');
const brushMark = byId('brush');
const settings = byId('sim-settings');
const play = byId('play');
const select = byId('preset');
const feed = byId('feed');
const kill = byId('kill');
const run = byId('run');
const benchSize = byId('bench-size');
const benchStatus = byId('bench-status');
const brush = [];

let gpu;
let field;
let renderer;
let worker;
let cpuImage;
let size;
let reset = true;
let dirty = true;
let inView = true;
let waiting = false;
let benchActive = false;
let running = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let warm = 0;
let pointer;
let lastPoint;

function updateStatus() {
  if (!gpu && !worker) return;
  const mode = gpu ? 'WebGPU' : 'CPU fallback';
  byId('engine').textContent = benchActive ? 'Benchmark running' : reset || warm ? 'Preparing field' : `${mode} · ${running ? 'live' : 'paused'}`;
  byId('dot').classList.toggle('live', !benchActive && !reset && !warm && running);
  play.textContent = running ? 'Pause' : 'Play';
}

function setPreset() {
  const preset = presets[select.value];
  feed.value = preset.feed;
  kill.value = preset.kill;
  updateParameters();
  brush.length = 0;
  lastPoint = null;
  reset = true;
  updateStatus();
}

function updateParameters() {
  byId('feed-value').value = Number(feed.value).toFixed(4);
  byId('kill-value').value = Number(kill.value).toFixed(4);
}

feed.addEventListener('input', updateParameters);
kill.addEventListener('input', updateParameters);
select.addEventListener('change', setPreset);
byId('reset').addEventListener('click', setPreset);
play.addEventListener('click', () => {
  running = !running;
  updateStatus();
});

function viewCrop(width, height) {
  return [0.74 * Math.min(width / height, 1), 0.74 * Math.min(height / width, 1)];
}

function addPoint(point) {
  if (brush.length >= 128) brush.shift();
  brush.push(point);
}

function positionBrush(event) {
  const rect = viewport.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  brushMark.style.transform = `translate(${x}px, ${y}px) translate(-50%, -50%)`;
  brushMark.hidden = benchActive || x < 0 || y < 0 || x >= rect.width || y >= rect.height;
  if (pointer !== event.pointerId || benchActive || brushMark.hidden) return;
  const [cx, cy] = viewCrop(rect.width, rect.height);
  const px = size * (0.5 + (x / rect.width - 0.5) * cx);
  const py = size * (0.5 + (y / rect.height - 0.5) * cy);
  const radius = 8;
  const distance = lastPoint ? Math.hypot(px - lastPoint.x, py - lastPoint.y) : radius;
  const count = Math.ceil(distance / (radius * 0.8));
  const start = lastPoint ?? { x: px, y: py };
  for (let i = 1; i <= count; i++) {
    addPoint({ x: Math.round(start.x + (px - start.x) * i / count),
      y: Math.round(start.y + (py - start.y) * i / count), radius });
  }
  lastPoint = { x: px, y: py };
}

viewport.addEventListener('pointerdown', event => {
  if (!size || benchActive || event.button !== 0 || pointer !== undefined) return;
  viewport.setPointerCapture(event.pointerId);
  pointer = event.pointerId;
  positionBrush(event);
});
viewport.addEventListener('pointermove', positionBrush);
viewport.addEventListener('pointerleave', () => { brushMark.hidden = true; lastPoint = null; });
viewport.addEventListener('lostpointercapture', event => {
  if (pointer === event.pointerId) { pointer = undefined; lastPoint = null; }
});
viewport.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !size || benchActive) return;
  event.preventDefault();
  addPoint({ x: Math.floor(size / 2), y: Math.floor(size / 2), radius: 10 });
});

function showCanvas(canvas) {
  snapshot.hidden = true;
  canvas.hidden = false;
}

function resizeCanvas(canvas) {
  const dpr = Math.min(devicePixelRatio || 1, 1.75);
  const width = Math.max(1, Math.round(viewport.clientWidth * dpr));
  const height = Math.max(1, Math.round(viewport.clientHeight * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
}

function drawCpu() {
  if (!cpuImage) return;
  resizeCanvas(cpuCanvas);
  const [cropX, cropY] = viewCrop(cpuCanvas.width, cpuCanvas.height);
  cpuCanvas.getContext('2d', { alpha: false }).drawImage(cpuImage, size * (1 - cropX) / 2, size * (1 - cropY) / 2,
    size * cropX, size * cropY, 0, 0, cpuCanvas.width, cpuCanvas.height);
  showCanvas(cpuCanvas);
}

function startCpu(reason) {
  try {
    const activeGpu = gpu;
    gpu = undefined;
    renderer?.destroy();
    field?.destroy();
    renderer = field = undefined;
    activeGpu?.device.destroy();
    gpuCanvas.hidden = true;
    snapshot.hidden = false;
    size = 192;
    cpuImage = document.createElement('canvas');
    cpuImage.width = cpuImage.height = size;
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onerror = event => simulationError(event.message || 'The simulation worker could not start.');
    worker.onmessage = ({ data }) => {
      waiting = false;
      if (data.type === 'error') { simulationError(data.message); return; }
      cpuImage.getContext('2d', { alpha: false }).putImageData(new ImageData(data.pixels, size, size), 0, 0);
      if (data.type === 'reset') warm = 0;
      drawCpu();
      updateStatus();
    };
    waiting = false;
    reset = true;
    byId('benchmark-device').textContent = `${reason} CPU timings are available.`;
    byId('field-size').textContent = `${size} × ${size}`;
    updateStatus();
  } catch (error) {
    simulationError(error.message);
  }
}

function simulationError(message) {
  worker?.terminate();
  worker = undefined;
  running = false;
  settings.disabled = true;
  byId('engine').textContent = 'Simulation unavailable';
  byId('dot').classList.remove('live');
  byId('sim-error').textContent = message;
  byId('sim-error').hidden = false;
}

function tickGpu(preset, f, k, points) {
  const activeGpu = gpu;
  const { device } = activeGpu;
  if (reset) {
    field.reset(seedField(size, size, preset.seed, preset.spacing));
    warm = preset.maturity;
    reset = false;
  }
  const steps = warm ? Math.min(warm, 40) : running ? 8 : Number(points.length > 0);
  const encoder = device.createCommandEncoder();
  if (steps) {
    field.configure(f, k, points);
    field.encode(encoder, 'tiled', steps, points.length > 0);
    warm = Math.max(0, warm - steps);
  }
  const ready = warm === 0;
  if (ready) {
    resizeCanvas(gpuCanvas);
    renderer.draw(encoder, field);
    dirty = false;
  }
  device.queue.submit([encoder.finish()]);
  waiting = true;
  device.queue.onSubmittedWorkDone().then(() => {
    if (gpu !== activeGpu) return;
    waiting = false;
    if (ready) showCanvas(gpuCanvas);
    updateStatus();
  }, () => { if (gpu === activeGpu) startCpu('The WebGPU device disconnected.'); });
}

function frame() {
  requestAnimationFrame(frame);
  if (waiting || benchActive || !inView || !size || (!gpu && !worker)) return;
  if (!(reset || warm || running || brush.length || dirty)) return;
  const preset = presets[select.value];
  const f = Number(feed.value);
  const k = Number(kill.value);
  const points = brush.splice(0, 32);
  if (gpu) {
    try { tickGpu(preset, f, k, points); }
    catch { startCpu('The WebGPU renderer stopped.'); }
  } else {
    const steps = reset ? Math.min(preset.maturity, 380) : running ? 4 : Number(points.length > 0);
    if (steps) {
      const type = reset ? 'reset' : 'step';
      if (reset) warm = steps;
      worker.postMessage({ type, width: size, height: size, preset, feed: f, kill: k, steps, brush: points });
      waiting = true;
      reset = false;
    } else {
      drawCpu();
    }
    dirty = false;
  }
}

new ResizeObserver(() => { dirty = true; }).observe(viewport);
new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; }).observe(viewport);

function fieldDiagram(element, columns, rows, mark) {
  element.style.setProperty('--columns', columns);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const cell = document.createElement('span');
      cell.className = mark(x, y);
      element.append(cell);
    }
  }
}

fieldDiagram(byId('direct-diagram'), 9, 5, (x, y) => {
  if (x === 4 && y === 2) return 'center-cell';
  return Math.abs(x - 4) <= 1 && Math.abs(y - 2) <= 1 ? 'neighbor-cell' : '';
});
fieldDiagram(byId('tiled-diagram'), 9, 5, (x, y) => x === 0 || x === 8 || y === 0 || y === 4 ? 'halo-cell' : 'tile-cell');

const counts = new Intl.NumberFormat('en');

function renderResults(results, grid) {
  const [cpu, direct, tiled] = results;
  const work = grid ** 2 * STEPS;
  const maximum = Math.max(...results.map(result => result.ms));
  const rows = byId('bench-rows');
  rows.replaceChildren();
  for (const [index, result] of results.entries()) {
    const row = document.createElement('div');
    row.className = `bench-row series-${index}`;
    const name = document.createElement('span');
    name.className = 'series-label';
    name.textContent = result.label;
    const track = document.createElement('div');
    track.className = 'bar-track';
    track.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('span');
    bar.style.width = `${maximum ? 100 * result.ms / maximum : 0}%`;
    track.append(bar);
    const timing = document.createElement('span');
    timing.className = 'series-time mono';
    timing.textContent = `${result.ms.toFixed(2)} ms`;
    const detail = document.createElement('small');
    detail.textContent = [result.ms ? `${(work / result.ms / 1000).toFixed(1)} M cell updates/s` : 'Below timer resolution',
      result.gpuMs != null ? `${result.gpuMs.toFixed(2)} ms GPU pass` : ''].filter(Boolean).join(' · ');
    row.append(name, track, timing, detail);
    rows.append(row);
  }
  const passed = direct && tiled && Math.max(direct.diff.max, tiled.diff.max) <= TOLERANCE;
  const fastest = results.reduce((a, b) => a.ms <= b.ms ? a : b);
  const speed = fastest.ms > 0 ? cpu.ms / fastest.ms : null;
  byId('bench-headline').textContent = passed && fastest !== cpu && speed ? `${speed.toFixed(2)}× CPU throughput · ${fastest.label}`
    : direct ? `${fastest.label} had the lowest wall time` : 'CPU baseline';
  byId('bench-workload').textContent = `${counts.format(work)} cell updates`;
  const delta = passed && direct.ms ? (tiled.ms / direct.ms - 1) * 100 : null;
  byId('bench-tiling').textContent = delta === null ? '' : Math.abs(delta) < 0.05
    ? 'Direct and tiled wall times differed by less than 0.05%.'
    : `Tiled wall time was ${Math.abs(delta).toFixed(1)}% ${delta > 0 ? 'higher' : 'lower'} than direct.`;
  byId('bench-check').textContent = direct
    ? `${passed ? 'Validation passed' : 'Validation failed'} · Maximum CPU difference: direct ${direct.diff.max.toExponential(2)}, tiled ${tiled.diff.max.toExponential(2)} · Tolerance ${TOLERANCE.toExponential(0)}`
    : 'GPU timings and numerical comparison require WebGPU.';
  byId('bench-results').hidden = false;
}

run.addEventListener('click', async () => {
  const size = Number(benchSize.value);
  benchActive = true;
  brushMark.hidden = true;
  settings.disabled = run.disabled = benchSize.disabled = true;
  byId('bench-results').hidden = true;
  updateStatus();
  try {
    const activeGpu = gpu;
    await activeGpu?.device.queue.onSubmittedWorkDone();
    const results = await benchmark(size, activeGpu, message => { benchStatus.textContent = message; });
    renderResults(results, size);
    benchStatus.textContent = `Median wall time · ${counts.format(size)} × ${counts.format(size)} grid`;
  } catch (error) {
    benchStatus.textContent = `Benchmark stopped. ${error.message}`;
  } finally {
    benchActive = false;
    settings.disabled = !gpu && !worker;
    run.disabled = benchSize.disabled = false;
    updateStatus();
  }
});

async function init() {
  try {
    gpu = await connectGpu();
    renderer = await createRenderer(gpu, gpuCanvas);
    size = 512;
    field = new GpuField(gpu, size, size);
    const activeGpu = gpu;
    activeGpu.device.lost.then(() => { if (gpu === activeGpu) startCpu('The WebGPU device disconnected.'); });
    byId('benchmark-device').textContent = `${gpu.name} · timing runs in this browser`;
  } catch (error) {
    const reason = error.message.startsWith('WebGPU is unavailable') || error.message.startsWith('No hardware')
      ? error.message : 'WebGPU could not initialize.';
    startCpu(reason);
  }
  settings.disabled = !gpu && !worker;
  run.disabled = false;
  if (gpu || worker) updateStatus();
  requestAnimationFrame(frame);
}

init();
