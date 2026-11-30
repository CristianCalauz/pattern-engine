import { pairedProfilePaths } from './paired-profile-file.js';
import { downloadJson } from './download-json.js';

const el = (id) => document.getElementById(id);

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

function chart(target, grids, { mode, metric, axisMax, unit, digits }) {
  const axis = element('div', '', 'study-axis');
  axis.setAttribute('aria-hidden', 'true');
  const ticks = element('div', '', 'study-ticks');
  for (let i = 0; i <= 4; i++) ticks.append(element('span', String(i * axisMax / 4)));
  axis.append(ticks, element('span', unit, 'study-unit'));
  target.append(axis);
  for (const grid of grids) {
    const edge = grid.saved_run.workload.grid_edge;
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

function showRecipes(grids) {
  const list = el('study-exports');
  for (const { saved_run: saved } of grids) {
    const { grid_edge: edge, step, seed_layout: layout } = saved.workload;
    const item = document.createElement('li');
    const button = element('button', `Download ${edge}³ saved run`, 'study-link');
    button.type = 'button';
    button.addEventListener('click', () =>
      downloadJson(`pattern-engine-paired-profiles-${edge}-${layout}-step-${step}.json`, saved)
    );
    item.append(button, element('code', saved.field_sha256));
    list.append(item);
  }
  el('study-recipes').hidden = false;
}

async function showStudy() {
  const response = await fetch('./paired-profile-study-data.json');
  if (!response.ok) throw new Error('Recorded reports could not be loaded.');
  const { grids, environment } = await response.json();
  chart(el('study-compute'), grids, {
    mode: 'detailed', metric: 'gpu_compute_span_us', axisMax: 32, unit: 'µs', digits: 2,
  });
  chart(el('study-readback'), grids, {
    mode: 'standard', metric: 'submit_to_readback_ms', axisMax: 4, unit: 'ms', digits: 1,
  });
  el('study-finding').textContent =
    'At 64³, fusion cut the median GPU span from 13.12 to 9.12 µs. Both paths had a 3.0 ms median from submission to readback at every grid size.';
  el('study-environment').textContent =
    `${environment.adapter} · ${environment.browser} · ${environment.platform}`;
  showRecipes(grids);
  el('study-loading').hidden = true;
  el('study-results').hidden = false;
}

showStudy().catch(() => {
  el('study-loading').textContent = 'Recorded measurements could not be loaded. Try reloading this page.';
});
