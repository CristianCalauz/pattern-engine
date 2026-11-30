const el = id => document.getElementById(id);
const view = el('view');
const canvas = el('scene');
const poster = el('poster');
const controls = el('controls');
const run = el('run');
const compare = el('compare');
const play = el('play');
const salt = el('salt');
const rotation = el('rotation');
const layout = el('layout');
const slice = el('slice');
const grid = el('bench-size');
const format = new Intl.NumberFormat('en');

const camera = { yaw: 0.42, pitch: 0.44, distance: 2.48 };
const warmSteps = 64;
let lab;
let growing = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let cut = false;
let stepCount = 0;
let lastAdvance = -Infinity;
let dirty = true;
let visible = true;
let activity;
let reset = false;
let frameWork;
let pointer;

function status() {
  if (!lab) return;
  el('state').textContent = activity ?? (growing ? 'Growing' : 'Paused');
  el('dot').classList.toggle('live', growing && !activity);
  play.textContent = growing ? 'Pause' : 'Play';
  play.setAttribute('aria-pressed', String(growing));
  el('step').value = format.format(stepCount);
  el('seed-count').textContent = layout.value === 'single' ? '1 seed' : '2 seeds';
}

function updateControls() {
  const disabled = !lab || Boolean(activity);
  controls.disabled = run.disabled = grid.disabled = disabled;
  compare.disabled = disabled || layout.value === 'single';
}

function unavailable(error, message = 'Live WebGPU is unavailable on this device.') {
  lab = undefined;
  el('state').textContent = 'Simulation preview';
  el('dot').classList.remove('live');
  canvas.hidden = true;
  poster.hidden = false;
  updateControls();
  el('legend').hidden = true;
  el('view-error').textContent = message;
  el('view-error').hidden = false;
  el('adapter').textContent = 'A WebGPU adapter is required for the live benchmark.';
  el('competition-status').textContent = 'A WebGPU adapter is required for the growth comparison.';
  if (error) console.info('Pattern Engine', error);
}

function sizeCanvas() {
  const ratio = Math.min(devicePixelRatio || 1, 1.4, 1050 / Math.max(1, view.clientWidth));
  const width = Math.max(1, Math.round(view.clientWidth * ratio));
  const height = Math.max(1, Math.round(view.clientHeight * ratio));
  if (width !== canvas.width || height !== canvas.height) {
    canvas.width = width;
    canvas.height = height;
    lab?.resize(width, height);
  }
}

function updateFrame(now) {
  requestAnimationFrame(updateFrame);
  if (!lab || frameWork || activity || !visible) return;
  const active = lab;
  try {
    let steps = growing && now - lastAdvance >= 40 ? 2 : 0;
    if (reset) {
      active.reset(Number(salt.value), Number(rotation.value), layout.value);
      stepCount = 0;
      dirty = true;
      reset = false;
      steps = 0;
    } else if (canvas.hidden) {
      steps = warmSteps;
    }
    if (!dirty && !steps) return;
    sizeCanvas();
    if (!active.frame(steps, camera.yaw, camera.pitch, camera.distance, cut, Number(slice.value) / 100)) return;
    if (steps) lastAdvance = now;
    stepCount += steps;
    dirty = false;
    frameWork = active.wait_for_frame().then(() => {
      canvas.hidden = false;
      poster.hidden = true;
      status();
    }).catch(error => unavailable(error, 'The graphics device disconnected. Reload to retry.'))
      .finally(() => { frameWork = undefined; });
  } catch (error) {
    unavailable(error, 'The graphics device stopped responding. Reload to retry.');
  }
}

function updateLabels() {
  el('salt-value').value = Number(salt.value).toFixed(2);
  el('rotation-value').value = `${rotation.value}°`;
  el('slice-value').value = `${slice.value}%`;
}

function resetSettings() {
  reset = true;
  el('competition-results').hidden = true;
  el('competition-status').textContent = layout.value === 'single'
    ? 'Choose a pair layout to compare its growth.'
    : 'Both trials start fresh with the current salt amount and rotation.';
  updateControls();
}

for (const slider of [salt, rotation]) {
  slider.addEventListener('input', updateLabels);
  slider.addEventListener('change', resetSettings);
}
layout.addEventListener('change', resetSettings);
slice.addEventListener('input', () => { updateLabels(); dirty = true; });
el('reset').addEventListener('click', () => { reset = true; });
play.addEventListener('click', () => { growing = !growing; status(); });

function setCut(value) {
  cut = value;
  el('cut').setAttribute('aria-pressed', String(cut));
  el('surface').setAttribute('aria-pressed', String(!cut));
  el('slice-control').hidden = el('legend').hidden = !cut;
  dirty = true;
}
el('surface').addEventListener('click', () => setCut(false));
el('cut').addEventListener('click', () => setCut(true));

function orbit(deltaYaw, deltaPitch) {
  camera.yaw = (camera.yaw + deltaYaw) % (2 * Math.PI);
  camera.pitch = Math.max(-1.23, Math.min(1.23, camera.pitch + deltaPitch));
  dirty = true;
}

function zoom(factor) {
  camera.distance = Math.max(1.78, Math.min(5.0, camera.distance * factor));
  dirty = true;
}

canvas.addEventListener('pointerdown', event => {
  if (pointer || event.button !== 0) return;
  pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  if (pointer?.id !== event.pointerId) return;
  orbit((pointer.x - event.clientX) * 0.009, (event.clientY - pointer.y) * 0.009);
  pointer.x = event.clientX;
  pointer.y = event.clientY;
});
canvas.addEventListener('lostpointercapture', event => { if (pointer?.id === event.pointerId) pointer = undefined; });
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  zoom(Math.exp(Math.max(-100, Math.min(100, event.deltaY)) * 0.0025));
}, { passive: false });
canvas.addEventListener('keydown', event => {
  switch (event.key) {
    case 'ArrowLeft': orbit(-0.12, 0); break;
    case 'ArrowRight': orbit(0.12, 0); break;
    case 'ArrowUp': orbit(0, 0.12); break;
    case 'ArrowDown': orbit(0, -0.12); break;
    case '+': case '=': zoom(0.91); break;
    case '-': zoom(1.10); break;
    default: return;
  }
  event.preventDefault();
});

new ResizeObserver(() => { dirty = true; }).observe(view);
new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; }).observe(view);

function drawLattice() {
  const ctx = el('lattice').getContext('2d');
  const points = [];
  const map = new Map();
  for (let z = -1; z <= 1; z++) {
    for (let y = -1; y <= 1; y++) {
      for (let x = -1; x <= 1; x++) {
        const bx = x * 0.78 - z * 0.625;
        const bz = x * 0.625 + z * 0.78;
        const p = { x: 235 + 65 * bx, y: 125 - 55 * (y * 0.84 - bz * 0.54), depth: y * 0.54 + bz * 0.84,
          sodium: (x + y + z) % 2 === 0 };
        points.push(p);
        map.set(`${x},${y},${z}`, p);
      }
    }
  }
  ctx.lineWidth = 1;
  for (const a of [-1, 1]) {
    for (const b of [-1, 1]) {
      for (const axis of [0, 1, 2]) {
        const start = [a, b];
        const end = [a, b];
        start.splice(axis, 0, -1);
        end.splice(axis, 0, 1);
        const p = map.get(start.join(','));
        const q = map.get(end.join(','));
        ctx.strokeStyle = '#607868';
        ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
      }
    }
  }
  const center = map.get('0,0,0');
  for (const key of ['1,0,0', '-1,0,0', '0,1,0', '0,-1,0', '0,0,1', '0,0,-1']) {
    const p = map.get(key);
    ctx.strokeStyle = '#ba9866';
    ctx.beginPath(); ctx.moveTo(center.x, center.y); ctx.lineTo(p.x, p.y); ctx.stroke();
  }
  points.sort((a, b) => a.depth - b.depth).forEach(p => {
    const r = (p.sodium ? 8 : 11) + p.depth * 0.7;
    const paint = ctx.createRadialGradient(p.x - r * 0.33, p.y - r * 0.33, 0, p.x, p.y, r);
    paint.addColorStop(0, p.sodium ? '#ffe0a2' : '#c6f9d7');
    paint.addColorStop(1, p.sodium ? '#a1683a' : '#35765e');
    ctx.fillStyle = paint;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, Math.PI * 2); ctx.fill();
  });
}

const labels = ['CPU scalar', 'GPU direct', 'GPU tiled'];
const STEPS = 24;

function renderReport(results, edge, workgroups) {
  const workload = edge ** 3 * STEPS;
  const longest = Math.max(...results.map(r => r.median_ms));
  const list = el('rows');
  list.replaceChildren();
  for (const [i, result] of results.entries()) {
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('span');
    label.textContent = labels[i];
    const track = document.createElement('div');
    track.className = 'track';
    track.setAttribute('aria-hidden', 'true');
    const bar = document.createElement('span');
    bar.style.width = `${longest ? 100 * result.median_ms / longest : 0}%`;
    track.append(bar);
    const time = document.createElement('output');
    time.value = `${result.median_ms.toFixed(2)} ms`;
    const details = document.createElement('small');
    const speed = result.median_ms ? `${(workload / result.median_ms / 1000).toFixed(1)} M voxels/s` : 'Below timer resolution';
    const workgroup = workgroups[i] ? `${workgroups[i]} group · ` : '';
    details.textContent = `${workgroup}${speed} · range ${result.min_ms.toFixed(2)}–${result.max_ms.toFixed(2)} ms` +
      (result.pass_ms == null ? '' : ` · GPU pass ${result.pass_ms.toFixed(2)} ms`);
    row.append(label, track, time, details);
    list.append(row);
  }
  const fastest = results.reduce((best, next) => next.median_ms < best.median_ms ? next : best);
  const passed = results.every(result => result.valid);
  const leaders = labels.filter((_, i) => results[i].median_ms.toFixed(2) === fastest.median_ms.toFixed(2));
  const title = el('result-title');
  title.textContent = passed
    ? `${leaders.join(' and ')} ${leaders.length === 1 ? 'had the lowest wall time' : 'tied at the displayed precision'}`
    : 'Results failed validation';
  el('workload').textContent = `${format.format(workload)} voxel updates`;
  const error = Math.max(...results.map(result => result.max_error));
  const drift = Math.max(...results.map(result => Math.abs(result.salt_drift)));
  const validation = el('validation');
  validation.textContent = `${passed ? 'Validation passed' : 'Validation failed'} · max CPU–GPU difference ${error.toExponential(2)} · relative salt drift ${drift.toExponential(2)}`;
  validation.classList.toggle('failed', !passed);
  el('results').hidden = false;
}

async function analyze(label, work) {
  const active = lab;
  activity = label;
  updateControls();
  status();
  try {
    await frameWork;
    if (lab !== active) throw new Error('The graphics device disconnected.');
    await new Promise(resolve => setTimeout(resolve, 45));
    await work(active);
  } finally {
    activity = undefined;
    updateControls();
    status();
  }
}

run.addEventListener('click', async () => {
  if (run.disabled) return;
  const size = Number(grid.value);
  const message = el('bench-status');
  el('results').hidden = true;
  message.textContent = `Measuring three solver paths on ${size}³ voxels…`;
  try {
    await analyze('Measuring solver', async active => {
      const results = await active.benchmark(size);
      try {
        renderReport(results, size, [null, active.direct_workgroup(), active.tiled_workgroup()]);
        message.textContent = `Median wall time · ${size}³ grid`;
      } finally {
        results.forEach(result => result.free());
      }
    });
  } catch (error) {
    message.textContent = `The benchmark stopped. ${error}`;
  }
});

function renderComparison(result, name) {
  const { alone, paired, salt_drift: drift } = result;
  let summary = 'Neither trial added solid salt';
  if (alone > 1e-6) {
    const change = 100 * (paired / alone - 1);
    summary = Math.abs(change) < 0.005
      ? 'Both trials gained about the same amount'
      : `${Math.abs(change).toFixed(2)}% ${change < 0 ? 'less' : 'more'} gained with a neighbor`;
  } else if (paired > 1e-6) {
    summary = 'Only the paired trial gained solid salt';
  }
  el('comparison-title').textContent = summary;
  el('comparison-layout').textContent = name;
  el('alone-gain').textContent = format.format(Number(alone.toFixed(2)));
  el('paired-gain').textContent = format.format(Number(paired.toFixed(2)));
  el('competition-drift').textContent = `Salt balance passed · max relative drift ${drift.toExponential(2)}`;
  el('competition-results').hidden = false;
}

compare.addEventListener('click', async () => {
  if (compare.disabled) return;
  const name = layout.selectedOptions[0].text;
  const params = [Number(salt.value), Number(rotation.value), layout.value];
  const message = el('competition-status');
  el('competition-results').hidden = true;
  message.textContent = 'Running isolated and paired trials…';
  try {
    await analyze('Comparing growth', async active => {
      const result = await active.compare_growth(...params);
      try {
        renderComparison(result, name);
        message.textContent = 'Both trials used the same starting salt level, rotation, and left seed position.';
      } finally {
        result.free();
      }
    });
  } catch (error) {
    message.textContent = `The comparison stopped. ${error}`;
  }
});

drawLattice();
updateLabels();

async function start() {
  if (!navigator.gpu) { unavailable(); return; }
  try {
    sizeCanvas();
    const engine = await import('./pkg/pattern_engine.js');
    await engine.default();
    lab = await engine.create_lab(canvas, Number(salt.value), Number(rotation.value), layout.value);
    el('adapter').textContent = `${lab.adapter()} · Rust/WebAssembly`;
    updateControls();
    requestAnimationFrame(updateFrame);
  } catch (error) {
    unavailable(error, 'The live solver could not start. Check that the WebAssembly build and WebGPU are available.');
  }
}

start();
