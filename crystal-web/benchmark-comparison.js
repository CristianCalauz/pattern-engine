import { benchmarkMode } from './benchmark-file.js';

function time(value) {
  return value > 0 && value < 0.005 ? value.toPrecision(2) : value.toFixed(2);
}

function timingRow(label, timing, unit = 'ms') {
  const row = document.createElement('div');
  const name = document.createElement('dt');
  name.textContent = label;
  const values = document.createElement('dd');
  row.append(name, values);
  if (!timing) {
    values.className = 'comparison-unavailable';
    values.textContent = 'No paired timestamps';
    return row;
  }

  values.textContent = `${time(timing.saved)} → ${time(timing.local)} ${unit}`;
  const change = document.createElement('dd');
  change.className = 'comparison-delta';
  const value = timing.change;
  if (value) change.dataset.direction = value > 0 ? 'slower' : 'faster';
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  change.textContent = `${sign}${time(Math.abs(value))} ${unit}`;
  row.append(change);
  return row;
}

function gridCard({ size, problem, rows }) {
  const card = document.createElement('section');
  card.className = 'scaling-grid comparison-grid';
  const heading = document.createElement('h4');
  heading.textContent = `${size}³ grid`;
  card.append(heading);
  if (problem) {
    const message = document.createElement('p');
    message.className = 'scaling-empty';
    message.textContent = problem;
    card.append(message);
    return card;
  }

  for (const solver of rows) {
    const title = document.createElement('h5');
    title.textContent = solver.label;
    card.append(title);
    if (solver.problem) {
      const message = document.createElement('p');
      message.className = 'comparison-unavailable';
      message.textContent = solver.problem;
      card.append(message);
    } else {
      const timings = document.createElement('dl');
      timings.className = 'comparison-timings';
      timings.append(timingRow('Wall time', solver.wall));
      if (solver.gpu) timings.append(timingRow('GPU pass', solver.pass));
      card.append(timings);
    }
  }
  return card;
}

export function renderBenchmarkComparison(
  section,
  benchmark,
  workload,
  { problem, grids = [] },
) {
  section.querySelector('#comparison-workload').textContent = workload;
  section.querySelector('#comparison-adapter').textContent =
    `Saved on ${benchmark.runtime.adapter}`;
  const compared =
    grids.filter((grid) => grid.rows?.some((row) => row.wall)).length;
  const awaiting = grids.some((grid) =>
    grid.problem === 'Awaiting local benchmark.'
  );
  const prompt = awaiting
    ? benchmarkMode(benchmark) === 'split'
      ? ' Choose the three-mineral chamber, Split dispatch, and the saved grid set to measure more grids.'
      : ' Select the saved experiment, starting field, and grid set to measure more grids.'
    : '';
  section.querySelector('#comparison-coverage').textContent = problem ??
    `${compared} of ${grids.length} saved grids compared.${prompt}`;
  section.querySelector('#comparison-legend').hidden = compared === 0;
  section.querySelector('#comparison-grids').replaceChildren(
    ...grids.map(gridCard),
  );
  section.hidden = false;
}

const seedNames = { single: 'Single seed', near: 'Nearby pair', wide: 'Wide pair' };
const stepFormat = new Intl.NumberFormat('en');

function pairedPathCard({ label, wall, gpu }) {
  const card = document.createElement('section');
  card.className = 'attachment-timing';
  const heading = document.createElement('h5');
  heading.textContent = label;
  const timings = document.createElement('dl');
  timings.className = 'comparison-timings';
  timings.append(timingRow('Submit to readback', wall), timingRow('GPU span', gpu, 'µs'));
  card.append(heading, timings);
  return card;
}

function adapterLabel({ name, backend }) {
  return `${name ?? 'GPU adapter'} · ${backend}`;
}

export function renderPairedProfileComparison(section, saved, local, { problem, fieldMatch, rows = [] }) {
  const { workload, runtime } = saved;
  section.querySelector('#paired-comparison-workload').textContent =
    `${workload.grid_edge}³ halite · ${seedNames[workload.seed_layout]} · Step ${stepFormat.format(workload.step)} · Dissolved ${workload.initial_dissolved_level} · ${workload.rotation_degrees}°`;
  section.querySelector('#paired-comparison-saved').textContent =
    `Saved adapter · ${adapterLabel(runtime.adapter)}`;
  const localAdapter = section.querySelector('#paired-comparison-local');
  localAdapter.textContent = local
    ? `Last local run · Step ${stepFormat.format(local.workload.step)} · ${adapterLabel(local.runtime.adapter)}`
    : '';
  localAdapter.hidden = !local;
  section.querySelector('#paired-comparison-status').textContent =
    problem ?? 'Saved → local medians. Changes are local minus saved.';
  const fingerprint = section.querySelector('#paired-comparison-fingerprint');
  fingerprint.hidden = fieldMatch === undefined;
  fingerprint.dataset.match = fieldMatch === null ? 'unknown' : String(fieldMatch);
  fingerprint.textContent = fieldMatch === null
    ? 'Field identity unavailable. A fingerprint from each run is needed.'
    : fieldMatch ? 'Sampled voxel bytes match.' : 'Sampled voxel bytes differ.';
  section.querySelector('#paired-comparison-paths').replaceChildren(...rows.map(pairedPathCard));
  section.hidden = false;
}
