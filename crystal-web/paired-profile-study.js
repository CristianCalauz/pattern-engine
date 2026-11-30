import { pairedProfilePaths } from './paired-profile-file.js';
import { downloadJson } from './download-json.js';

const el = (id) => document.getElementById(id);

const adapters = [
  {
    id: 'geforce', label: 'GeForce RTX 5070 Ti', file: 'paired-profile-study-data.json',
    computeMax: 32, readbackMax: 4, gpuDigits: 2,
  },
  {
    id: 'radeon', label: 'Radeon integrated graphics', file: 'paired-profile-study-radeon.json',
    computeMax: 2400, readbackMax: 6, gpuDigits: 0,
  },
];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function timings(grid, mode, metric) {
  return pairedProfilePaths.map(({ id, label }) => {
    const values = grid[mode].map(run =>
      run.measurements.find(row => row.implementation === id)[metric].median
    ).sort((a, b) => a - b);
    return { label, median: values[Math.floor(values.length / 2)], min: values[0], max: values.at(-1) };
  });
}

const savedRun = grid => grid.saved_run ?? grid.detailed[0];

function chart(target, grids, { mode, metric, axisMax, unit, digits }) {
  const axis = element('div', '', 'study-axis');
  axis.setAttribute('aria-hidden', 'true');
  const ticks = element('div', '', 'study-ticks');
  for (let i = 0; i <= 4; i++) ticks.append(element('span', String(i * axisMax / 4)));
  axis.append(ticks, element('span', unit, 'study-unit'));
  target.replaceChildren(axis);
  for (const grid of grids) {
    const edge = savedRun(grid).workload.grid_edge;
    const row = element('div', '', 'study-chart-row');
    row.append(element('span', edge + '³', edge === 65 ? 'study-chart-boundary' : ''));
    for (const [i, { label, median, min, max }] of timings(grid, mode, metric).entries()) {
      const series = i === 0 ? 'study-separate' : 'study-fused';
      const track = element('div', '', 'study-track ' + series);
      track.setAttribute('aria-hidden', 'true');
      track.style.setProperty('--median', median / axisMax * 100 + '%');
      track.style.setProperty('--min', min / axisMax * 100 + '%');
      track.style.setProperty('--max', max / axisMax * 100 + '%');
      track.append(element('span', '', 'study-fill'), element('span', '', 'study-range'));
      const value = element('span', '', 'study-value ' + series);
      value.title = `${label} · run medians ${min.toFixed(digits)}–${max.toFixed(digits)} ${unit}`;
      value.append(element('span', label + ' ', 'sr-only'), median.toFixed(digits) + ' ' + unit,
        element('span', `, range ${min.toFixed(digits)} to ${max.toFixed(digits)} ${unit}`, 'sr-only'));
      row.append(track, value);
    }
    target.append(row);
  }
}

function showRecipes(grids, adapter) {
  const list = el('study-exports');
  list.replaceChildren();
  for (const grid of grids) {
    const saved = savedRun(grid);
    const { grid_edge: edge, step, seed_layout: layout } = saved.workload;
    const item = document.createElement('li');
    const button = element('button', `Download ${edge}³ saved run`, 'study-link');
    button.type = 'button';
    button.addEventListener('click', () =>
      downloadJson(`pattern-engine-paired-profiles-${edge}-${layout}-step-${step}-${adapter.id}.json`, saved)
    );
    item.append(button, element('code', saved.field_sha256));
    list.append(item);
  }
  el('study-recipes-title').textContent = `Saved runs and fingerprints · ${adapter.label}`;
}

function showFields(grids) {
  const rows = el('study-field-rows');
  for (const grid of grids) {
    const { dissolved, solid } = grid.voxel_comparison;
    const row = document.createElement('tr');
    const header = element('th', savedRun(grid).workload.grid_edge + '³');
    header.scope = 'row';
    row.append(header, element('td', dissolved.max_absolute_difference.toExponential(2)),
      element('td', solid.max_absolute_difference.toExponential(2)));
    rows.append(row);
  }
  el('study-field').hidden = false;
}

async function loadReports(adapter) {
  const response = await fetch('./' + adapter.file);
  if (!response.ok) throw new Error('Recorded reports could not be loaded.');
  return await response.json();
}

function showAdapter(adapter, { grids }) {
  chart(el('study-compute'), grids, {
    mode: 'detailed', metric: 'gpu_compute_span_us', axisMax: adapter.computeMax,
    unit: 'µs', digits: adapter.gpuDigits,
  });
  chart(el('study-readback'), grids, {
    mode: 'standard', metric: 'submit_to_readback_ms', axisMax: adapter.readbackMax,
    unit: 'ms', digits: 1,
  });
  showRecipes(grids, adapter);
}

async function showStudy() {
  const [geforce, radeon] = await Promise.all(adapters.map(loadReports));
  const selector = el('study-adapter');
  for (const adapter of adapters) selector.add(new Option(adapter.label, adapter.id));
  const reports = { geforce, radeon };
  const update = () => {
    const adapter = adapters[selector.selectedIndex];
    showAdapter(adapter, reports[adapter.id]);
  };
  selector.addEventListener('change', update);
  update();
  el('study-finding').textContent =
    'At 64³, fusion cut the median GPU span from 13.12 to 9.12 µs on the GeForce and from 783 to 585 µs on the Radeon. Both adapters showed smaller changes in submit-to-readback time.';
  const { environment } = geforce;
  el('study-environment').textContent =
    `WebGPU · ${environment.browser} · ${environment.platform}`;
  showFields(radeon.grids);
  el('study-recipes').hidden = false;
  el('study-loading').hidden = true;
  el('study-results').hidden = false;
}

showStudy().catch(() => {
  el('study-loading').textContent = 'Recorded measurements could not be loaded. Try reloading this page.';
});
