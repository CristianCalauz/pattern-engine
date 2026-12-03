import { frameGatedBurstBatch, ordinaryFrameBurstBatch, tunedBurstBatch } from './adaptive-growth.js';
import { benchmarkPaths, validTiming } from './benchmark-file.js';
import { summarizeCalibrationFixtures } from './calibration-fixture.js';
import { chamberPlaybackModes } from './chamber-playback.js';
import { summarizeProbeOrder } from './calibration-order.js';
import { summarizeSampleBudgets } from './calibration-samples.js';
import { summarizeConfirmations } from './calibration-confirmation.js';
import { summarizeTargetCalibration, targetTransferMethods } from './calibration-target.js';
import { summarizeSnapshots } from './calibration-snapshot.js';
import { summarizePlaybackCalibration } from './calibration-playback.js';
import { endToEndPolicies, summarizeEndToEndPlayback } from './calibration-end-to-end.js';
import { reuseCycleCount, summarizeCalibrationReuse, summarizeRecipeReuse } from './calibration-reuse.js';
import { calibrationSetupCases, calibrationSetupPhases, calibrationSetupTimes } from './calibration-setup.js';
import { summarizeDispatchCalibration } from './dispatch-calibration.js';
import { summarizeEmptySpaceStudy } from './empty-space-benchmark.js';
import { earlyEmptySpaceWorkload, summarizeEarlyEmptySpace } from './empty-space-early.js';
import { summarizeEmptySpaceFixed } from './empty-space-fixed.js';
import { fixedShadingModes, indexedViewReadModes, refinementCacheModes, summarizeViewReads, viewReadModes, viewReadSteps, viewReadWorkload } from './view-reads-study.js';
import { summarizeMatureRefinementReplay, summarizeOriginalOrderReplay, summarizeViewReadReplay } from './view-reads-live.js';
import { summarizeIsolatedRefinementCampaign, summarizeRefinementCampaign, summarizeRefinementProcesses } from './refinement-campaign.js';
import { summarizeEmptySpaceLive } from './empty-space-live.js';
import { emptySpaceReuseCount, emptySpaceReuseInputs, summarizeEmptySpaceReuse } from './empty-space-reuse.js';
import { emptySpaceStages, stageDrawTimings, summarizeEmptySpaceStages } from './empty-space-stages.js';
import {
  fixedXSlabEdge, fixedXSlabSweepWidths, fixedXSlabWidths, growthBoundaryEdges, growthDispatch, splitGrowthDispatch,
} from './growth-workgroups.js';
import {
  summarizeHaliteBerylBrowser, summarizeHaliteBerylBrowserPadding, summarizeHaliteBerylFixedXSlab,
  summarizeHaliteBerylPerformance, summarizeHaliteBerylSplit,
} from './halite-beryl-study.js';
import { drawSplitField } from './split-field-diagram.js';
import { chamberFastModes, chamberPlaybackSizes, liveDispatchPaths, summarizeChamberPasses, summarizeChamberPlayback, summarizeChamberPlaybackSizes, summarizeLiveDispatch, summarizeLiveDispatchSweep } from './live-dispatch.js';
import { pairedProfilePaths } from './paired-profile-file.js';
import { decodeRayMarchBreakdown, rayMarchMetrics, summarizeRayMarchCounts, trilinearEncoding, validateRayMarchRun } from './ray-march-study.js';
import { downloadJson } from './download-json.js';
import { compareSplitSweep } from './split-sweep.js';
import { compareXSlabTimings, parseXSlabReport, xSlabFileLimit } from './x-slab-benchmark.js';
import {
  summarizeXSlabGpuReuse, summarizeXSlabGrowthStages, summarizeXSlabReuse, summarizeXSlabSnapshot, summarizeXSlabSnapshotBudget,
  summarizeXSlabPreparation, xSlabRestoresPerProbe,
  summarizeXSlabStageReuse, xSlabStageReuseSchedule,
  summarizeXSlabSnapshotLimit, summarizeXSlabRenderOverlap, summarizeXSlabSubmissionSize,
  summarizeXSlabSubmissionSweep, summarizeXSlabSliceResponse, summarizeXSlabSliceCadence,
} from './x-slab-calibration.js';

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

function timingRange(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const lower = sorted[Math.floor((sorted.length - 1) / 2)];
  const upper = sorted[Math.floor(sorted.length / 2)];
  return { median: (lower + upper) / 2, min: sorted[0], max: sorted.at(-1) };
}

function timings(grid, mode, metric) {
  return pairedProfilePaths.map(({ id, label }) => {
    const values = grid[mode].map(run =>
      run.measurements.find(row => row.implementation === id)[metric].median
    );
    return { label, ...timingRange(values) };
  });
}

const savedRun = grid => grid.saved_run ?? grid.detailed[0];

function chartAxis({ axisMax, unit }) {
  const axis = element('div', '', 'study-axis');
  axis.setAttribute('aria-hidden', 'true');
  const ticks = element('div', '', 'study-ticks');
  for (let i = 0; i <= 4; i++) ticks.append(element('span', String(i * axisMax / 4)));
  axis.append(ticks, element('span', unit, 'study-unit'));
  return axis;
}

function chartSeries({ label, median, min, max }, series, { axisMax, unit, digits }) {
  const track = element('div', '', 'study-track ' + series);
  track.setAttribute('aria-hidden', 'true');
  track.style.setProperty('--median', median / axisMax * 100 + '%');
  track.style.setProperty('--min', min / axisMax * 100 + '%');
  track.style.setProperty('--max', max / axisMax * 100 + '%');
  track.append(element('span', '', 'study-fill'), element('span', '', 'study-range'));
  const value = element('span', '', 'study-value ' + series);
  value.title = `${label} · range ${min.toFixed(digits)}–${max.toFixed(digits)} ${unit}`;
  value.append(element('span', label + ' ', 'sr-only'), median.toFixed(digits) + ' ' + unit,
    element('span', `, range ${min.toFixed(digits)} to ${max.toFixed(digits)} ${unit}`, 'sr-only'));
  return [track, value];
}

function chart(target, grids, options) {
  const { mode, metric } = options;
  const rows = grids.map(grid => {
    const edge = savedRun(grid).workload.grid_edge;
    return { label: edge + '³', boundary: edge === 65, measurements: timings(grid, mode, metric) };
  });
  chartRows(target, rows, options);
}

function chartRows(target, rows, options) {
  target.replaceChildren(chartAxis(options));
  for (const { label, boundary, measurements } of rows) {
    const row = element('div', '', 'study-chart-row');
    row.style.setProperty('--series-count', measurements.length);
    row.append(element('span', label, boundary ? 'study-chart-boundary' : ''));
    for (const [i, measurement] of measurements.entries()) {
      const series = measurement.series ?? (i === 0 ? 'study-separate' : 'study-fused');
      row.append(...chartSeries(measurement, series, options));
    }
    target.append(row);
  }
}

function timingBars(target, rows, axis) {
  target.replaceChildren(chartAxis(axis));
  for (const { label, series, timing } of rows) {
    const row = element('div', '', 'study-chart-row study-completion-row');
    const title = element('span', label);
    title.setAttribute('aria-hidden', 'true');
    row.append(title, ...chartSeries({ label, ...timing }, series, axis));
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

async function loadReports(file) {
  const response = await fetch('./' + file);
  if (!response.ok) throw new Error('Recorded reports could not be loaded.');
  return await response.json();
}

function haliteBerylTimeCell(time, max, digits, label = time.toFixed(digits)) {
  const cell = element('td', label);
  const bar = element('meter');
  bar.min = 0;
  bar.max = max;
  bar.value = time;
  bar.setAttribute('aria-hidden', 'true');
  cell.append(bar);
  return cell;
}

function haliteBerylKernelRow(kernel, times, max, digits) {
  const row = element('tr');
  row.dataset.kernel = kernel.id;
  const title = element('th', kernel.label);
  title.scope = 'row';
  if (kernel.shape) title.append(element('small', ' ' + kernel.shape));
  row.append(title, ...times.map(ms => haliteBerylTimeCell(ms, max, digits)));
  return row;
}

function haliteBerylChange(change) {
  const sign = change >= 0 ? '+' : '−';
  return sign + Math.abs(change).toFixed(1) + '%';
}

let haliteBerylNativeReport;
function haliteBerylNative() {
  return haliteBerylNativeReport ??= loadReports('halite-beryl-performance-data.json').then(summarizeHaliteBerylPerformance);
}

async function showHaliteBerylPerformance() {
  const platforms = await haliteBerylNative();
  const select = el('halite-beryl-device');
  select.replaceChildren(...platforms.map(({ id, label }) => new Option(label, id)));

  function update() {
    const { id, rows } = platforms.find(platform => platform.id === select.value) ?? platforms[0];
    const max = Math.max(...rows.flatMap(row => [...row.boundaryMs, ...(row.padding?.ms ?? [])]));
    const digits = id === 'geforce-vulkan' ? 3 : 2;
    const striped = rows.find(row => row.id === 'striped');
    el('halite-beryl-sweep-rows').replaceChildren(...rows.map(row =>
      haliteBerylKernelRow(row, row.boundaryMs, max, digits)
    ));
    el('halite-beryl-padding-rows').replaceChildren(...rows.filter(row => row.padding).map(row => {
      const { ms, change } = row.padding;
      const result = haliteBerylKernelRow(row, ms, max, digits);
      result.append(element('td', haliteBerylChange(change)));
      return result;
    }));
    el('halite-beryl-padding-table').hidden = !striped.padding;
    el('halite-beryl-padding-detail').textContent = striped.padding
      ? 'All padded outputs matched their normal dispatch byte for byte. Change uses paired runs.'
      : 'Select a Radeon backend to see its fixed-field measurements.';
    el('halite-beryl-performance-status').textContent = striped.padding
      ? `From 64³ to 65³, the striped pass took ${striped.boundaryChange.toFixed(1)}% longer. Extra groups on the fixed 64³ field added ${striped.padding.change.toFixed(1)}%.`
      : `From 64³ to 65³, the striped pass took ${striped.boundaryChange.toFixed(1)}% longer on GeForce Vulkan.`;
  }

  select.addEventListener('change', update);
  update();
  el('halite-beryl-controls').hidden = el('halite-beryl-results').hidden = false;
  el('halite-beryl-measurement-note').hidden = false;
}

async function showHaliteBerylBrowser() {
  const [browser, native] = await Promise.all([
    loadReports('halite-beryl-browser-data.json'),
    haliteBerylNative(),
  ]);
  const devices = summarizeHaliteBerylBrowser(browser, native);
  const adapter = el('halite-beryl-browser-adapter');
  const metric = el('halite-beryl-browser-metric');
  adapter.replaceChildren(...devices.map(({ id, label }) => new Option(label, id)));
  function update() {
    const { rows } = devices.find(device => device.id === adapter.value) ?? devices[0];
    const timing = metric.value === 'wall' ? 'wall' : 'gpu';
    const digits = timing === 'gpu' && adapter.value === 'geforce' ? 3 : 2;
    const max = Math.max(...rows.flatMap(row => row[timing]));
    el('halite-beryl-browser-rows').replaceChildren(...rows.map(result => {
      const row = element('tr');
      const edge = element('th', `${result.edge}³`);
      edge.scope = 'row';
      row.append(edge, element('td', result.label), ...result[timing].map(ms =>
        haliteBerylTimeCell(ms, max, digits)
      ));
      return row;
    }));
    const [vulkan, chrome] = rows.find(row => row.edge === 64 && row.label === 'Tiled')[timing];
    const scope = timing === 'gpu' ? 'GPU pass' : 'wall-clock time';
    el('halite-beryl-browser-status').textContent =
      `At 64³, tiled ${scope} was ${chrome.toFixed(digits)} ms in Chrome and ${vulkan.toFixed(digits)} ms on native Vulkan.`;
  }
  adapter.addEventListener('change', update);
  metric.addEventListener('change', update);
  update();
  el('halite-beryl-browser-controls').hidden = el('halite-beryl-browser-table').hidden = false;
}

async function showHaliteBerylBrowserPadding() {
  const [browser, native] = await Promise.all([
    loadReports('halite-beryl-browser-padding-data.json'),
    haliteBerylNative(),
  ]);
  const runtimes = summarizeHaliteBerylBrowserPadding(browser, native);
  const kernel = el('halite-beryl-browser-padding-kernel');
  function update() {
    const path = kernel.value;
    const max = Math.max(...runtimes.flatMap(runtime => runtime.paths[path].ms));
    el('halite-beryl-browser-padding-rows').replaceChildren(...runtimes.map(({ label, paths }) => {
      const { ms, change } = paths[path];
      const digits = label.startsWith('RTX') ? 3 : 2;
      const row = haliteBerylKernelRow({ label }, ms, max, digits);
      row.append(element('td', haliteBerylChange(change)));
      return row;
    }));
    const [chrome, vulkan, dx12] = runtimes.map(runtime => haliteBerylChange(runtime.paths[path].change));
    el('halite-beryl-browser-padding-status').textContent =
      `On Radeon, the median paired change in GPU time was ${chrome} in Chrome, ${vulkan} in Vulkan, and ${dx12} in Direct3D 12.`;
  }
  kernel.addEventListener('change', update);
  update();
  el('halite-beryl-browser-padding-controls').hidden = el('halite-beryl-browser-padding-table').hidden = false;
}

function renderHaliteBerylSplitRows(rows, labels, timings, digits) {
  const max = Math.max(...timings.flatMap(timing => timing.ms));
  rows.replaceChildren(...labels.map((label, index) => {
    const row = haliteBerylKernelRow({ label }, timings.map(timing => timing.ms[index]), max, digits);
    for (const [column, { ms }] of timings.entries()) {
      if (ms[index] === Math.min(...ms)) {
        const cell = row.cells[column + 1];
        cell.dataset.fastest = '';
        cell.append(element('span', ' fastest median', 'sr-only'));
      }
    }
    return row;
  }));
}

function mountHaliteBerylSplitDiagram(grid) {
  const canvas = el('halite-beryl-split-diagram');
  const buttons = Array.from(canvas.parentElement.querySelectorAll('button[data-region]'));
  const axes = ['X', 'Y', 'Z'];
  let selected;
  const label = id => id === 'interior' ? 'Tiled interior' : id.toUpperCase() + ' slab';
  function update() {
    const edge = Number(grid.value);
    const { interiorGroups, boundaryGroups, regions } = splitGrowthDispatch(edge);
    const region = regions.find(region => region.id === selected && region.voxels > 0);
    if (!region) selected = undefined;
    drawSplitField(canvas, regions, selected);
    canvas.setAttribute('aria-label', `Exploded view of the ${edge}³ dispatch partition${region ? '. Highlighted region ' + label(region.id) : ''}`);
    for (const button of buttons) {
      const { id, voxels } = regions.find(region => region.id === button.dataset.region);
      const count = voxels.toLocaleString('en') + ' voxels';
      button.disabled = voxels === 0;
      button.setAttribute('aria-pressed', String(id === selected));
      button.querySelector('small').textContent = count;
    }
    const tiledGroups = interiorGroups.reduce((total, count) => total * count, 1).toLocaleString('en');
    el('halite-beryl-split-groups').textContent = boundaryGroups
      ? `${tiledGroups} tiled workgroups · ${boundaryGroups.toLocaleString('en')} direct boundary workgroups`
      : `${tiledGroups} tiled workgroups in one dispatch`;
    const bounds = region?.origin.map((start, axis) => {
      const end = start + region.size[axis] - 1;
      return axes[axis] + ' ' + (start === end ? start : `${start}–${end}`);
    });
    el('halite-beryl-split-region').textContent = region
      ? `${label(region.id)} covers ${bounds.join(' · ')}.`
      : boundaryGroups
        ? 'Select a region to inspect its voxel bounds.'
        : `The entire ${edge}³ field is the tiled interior.`;
    el('halite-beryl-split-explorer').href = `./?workgroups=split&workgroup-grid=${edge}#workgroups`;
  }
  for (const button of buttons) {
    button.addEventListener('click', () => {
      selected = selected === button.dataset.region ? undefined : button.dataset.region;
      update();
    });
  }
  grid.addEventListener('change', update);
  update();
  el('halite-beryl-split-grid-control').hidden = false;
}

async function showHaliteBerylSplit() {
  const grid = el('halite-beryl-split-grid');
  const requested = new URLSearchParams(location.search).get('split-grid');
  if (Array.from(grid.options).some(option => option.value === requested)) grid.value = requested;
  mountHaliteBerylSplitDiagram(grid);
  const groups = Array.from(grid.querySelectorAll('optgroup'));
  const reports = await Promise.allSettled(groups.map(async group => {
    const archive = await loadReports(group.dataset.archive);
    const devices = summarizeHaliteBerylSplit(archive);
    const gridEdges = devices[0].runtimes[0].map(data => data.edge);
    if (gridEdges.join() !== Array.from(group.querySelectorAll('option'), option => option.value).join()) {
      throw new Error('The split archive describes different grid edges.');
    }
    return {
      devices,
      repeats: archive.campaign?.repeats_per_condition ?? 3,
      fields: archive.runs.length * gridEdges.length,
    };
  }));
  const campaigns = new Map(groups.map((group, index) => [group, reports[index].value]));
  const available = reports.find(report => report.status === 'fulfilled');
  if (!available) throw new Error('The split archives could not be loaded.');
  const adapter = el('halite-beryl-split-adapter');
  const metric = el('halite-beryl-split-metric');
  const status = el('halite-beryl-split-status');
  const table = el('halite-beryl-split-table');
  const controls = el('halite-beryl-split-timing-controls');
  const method = el('halite-beryl-split-method');
  adapter.replaceChildren(...available.value.devices.map(({ id, label }) => new Option(label, id)));
  function update() {
    const edge = Number(grid.value);
    const campaign = campaigns.get(grid.selectedOptions[0].parentElement);
    table.hidden = controls.hidden = method.hidden = !campaign;
    if (!campaign) {
      status.textContent = `Could not load the ${edge}³ split timings.`;
      return;
    }
    const { devices, repeats, fields } = campaign;
    const { id, runtimes } = devices.find(device => device.id === adapter.value) ?? devices[0];
    const measure = metric.value === 'wall' ? 'wall' : 'gpu';
    const timings = runtimes.map(grids => grids.find(grid => grid.edge === edge)[measure]);
    const digits = id === 'geforce' && measure === 'gpu' ? 3 : 2;
    renderHaliteBerylSplitRows(el('halite-beryl-split-rows'), ['Direct', 'Tiled', 'Split'], timings, digits);
    const [vulkan, chrome] = timings.map(timing => haliteBerylChange(timing.change));
    status.textContent = splitGrowthDispatch(edge).boundaryVoxels === 0
      ? `At ${edge}³, the tiled and split paths use the same tiled dispatch.`
      : `The split’s median paired change in ${measure === 'gpu' ? 'GPU time' : 'wall-clock time'} was ${vulkan} on Vulkan and ${chrome} in Chrome relative to full tiling.`;
    method.textContent = `Times are medians of ${repeats} repeats in milliseconds per 24 steps from step 96. Bold marks the fastest path in each runtime. All ${fields} split fields in this sweep matched full tiling byte for byte.`;
  }
  for (const select of [grid, adapter, metric]) select.addEventListener('change', update);
  update();
}

function drawHaliteBerylXSlabs(section) {
  for (const figure of section.querySelectorAll('figure[data-x-slab]')) {
    const width = Number(figure.dataset.xSlab);
    const plan = splitGrowthDispatch(fixedXSlabEdge, fixedXSlabSweepWidths.indexOf(width));
    const slab = plan.regions.find(region => region.id === 'x');
    const start = slab.origin[0];
    drawSplitField(figure.querySelector('canvas'), plan.regions);
    figure.querySelector('figcaption p').textContent =
      `X ${start}–${fixedXSlabEdge - 1} · ${slab.voxels.toLocaleString('en')} direct voxels`;
    figure.querySelector('.study-x-slab-loads').textContent =
      `${plan.loads.toLocaleString('en')} modeled voxel loads per step`;
  }
}

function renderHaliteBerylXSlabTimings(id, report) {
  const { devices, repeats, fields, startingStep, widths } = report;
  const adapter = el(`${id}-adapter`);
  const metric = el(`${id}-metric`);
  if (!adapter.options.length) {
    adapter.replaceChildren(...devices.map(({ id, label }) => new Option(label, id)));
  }
  const device = devices.find(device => device.id === adapter.value) ?? devices[0];
  const measure = metric.value === 'wall' ? 'wall' : 'gpu';
  const timings = device.runtimes.map(runtime => runtime[measure]);
  const digits = device.id === 'geforce' && measure === 'gpu' ? 3 : 2;
  renderHaliteBerylSplitRows(
    el(`${id}-rows`),
    ['Direct', 'Full tiled', ...widths.map(width => `${width}-layer split`)],
    timings,
    digits,
  );

  const [vulkan, chrome] = timings;
  const pairs = [[8, 24, vulkan, chrome]];
  const include40 = widths.length === fixedXSlabSweepWidths.length;
  if (include40) pairs.push([24, 40, vulkan.widestAgainstWider, chrome.widestAgainstWider]);
  const timeLabel = measure === 'gpu' ? 'GPU time' : 'wall-clock time';
  el(`${id}-status`).replaceChildren(...pairs.map(([from, to, native, web]) =>
    element('span', `Moving from ${from} to ${to} direct layers changed median paired ${timeLabel} by ${haliteBerylChange(native.change)} on Vulkan and ${haliteBerylChange(web.change)} in Chrome. Sample ranges overlapped in ${native.overlap} of ${repeats} Vulkan repeats and ${web.overlap} of ${repeats} Chrome repeats.`)
  ));

  for (const [index, runtime] of ['vulkan', 'chrome'].entries()) {
    const body = el(`${id}-${runtime}-ranges`);
    body.replaceChildren(...timings[index].ranges.map(({ repeat, standard, wider, widest }) => {
      const row = element('tr');
      const label = element('th', String(repeat));
      label.scope = 'row';
      row.append(label);
      for (const { min, max } of include40 ? [standard, wider, widest] : [standard, wider]) {
        const cell = element('td');
        cell.append(`${min.toFixed(digits)}–`, element('wbr'), max.toFixed(digits));
        row.append(cell);
      }
      return row;
    }));
  }
  const campaignNote = startingStep === 96 ? ' Step 96 was measured in an earlier campaign.' : '';
  el(`${id}-method`).textContent =
    `Times are medians of ${repeats} repeats in milliseconds per 24 steps from step ${startingStep}. Bold marks the fastest path in each runtime. All ${fields} split fields matched full tiling byte for byte.${campaignNote}`;
}

async function showHaliteBerylFixedXSlab() {
  const section = el('halite-beryl-fixed-x-slab');
  drawHaliteBerylXSlabs(section);
  const stage = el('halite-beryl-fixed-x-slab-stage');
  const adapter = el('halite-beryl-fixed-x-slab-adapter');
  const metric = el('halite-beryl-fixed-x-slab-metric');
  const status = el('halite-beryl-fixed-x-slab-status');
  const table = el('halite-beryl-fixed-x-slab-table');
  const method = el('halite-beryl-fixed-x-slab-method');
  const ranges = el('halite-beryl-fixed-x-slab-ranges');
  const sliceLinks = section.querySelectorAll('figure[data-x-slab] a');
  const reports = new Map();
  const selectedStage = new URLSearchParams(location.search).get('x-slab-step');
  if (Array.from(stage.options).some(option => option.value === selectedStage)) stage.value = selectedStage;

  function update() {
    const stageReport = reports.get(stage.value);
    table.hidden = method.hidden = ranges.hidden = adapter.disabled = metric.disabled = !stageReport;
    if (!stageReport) {
      const label = stage.selectedOptions[0].textContent.toLowerCase();
      status.textContent = stageReport === null
        ? `Could not load the ${label} timings.`
        : `Loading validated ${label} timings…`;
      return;
    }
    renderHaliteBerylXSlabTimings(section.id, stageReport);
  }

  function updateSliceLinks() {
    for (const link of sliceLinks) {
      const target = new URL(link.href);
      target.searchParams.set('x-slab-step', stage.value);
      link.href = target.href;
    }
  }
  for (const select of [adapter, metric]) select.addEventListener('change', update);
  stage.addEventListener('change', () => {
    const target = new URL(location.href);
    target.searchParams.set('x-slab-step', stage.value);
    history.replaceState(history.state, '', target);
    updateSliceLinks();
    update();
  });
  el('halite-beryl-fixed-x-slab-controls').hidden = false;
  updateSliceLinks();
  update();
  await Promise.all(Array.from(section.querySelectorAll('a[data-x-slab-step]'), async link => {
    const step = link.dataset.xSlabStep;
    try {
      const report = summarizeHaliteBerylFixedXSlab(await loadReports(link.getAttribute('href').slice(2)));
      if (String(report.startingStep) !== step || report.widths.length !== fixedXSlabWidths.length) {
        throw new Error('The archive has a different starting stage or set of widths.');
      }
      reports.set(step, report);
    } catch {
      reports.set(step, null);
    }
    if (step === stage.value) update();
  }));
}

async function showHaliteBerylXSlabWidths() {
  const id = 'halite-beryl-x-slab-widths';
  drawHaliteBerylXSlabs(el(id));
  let report;
  try {
    report = summarizeHaliteBerylFixedXSlab(await loadReports('halite-beryl-fixed-x-slab-widths-data.json'));
    if (report.startingStep !== 120 || report.widths.length !== fixedXSlabSweepWidths.length) {
      throw new Error('Expected all three widths on the step-120 field.');
    }
  } catch (error) {
    el('x-slab-comparison-status').textContent = 'Could not load the recorded baselines for comparison.';
    throw error;
  }
  const update = () => renderHaliteBerylXSlabTimings(id, report);
  for (const suffix of ['adapter', 'metric']) el(`${id}-${suffix}`).addEventListener('change', update);
  update();
  for (const suffix of ['controls', 'table', 'method', 'ranges']) el(`${id}-${suffix}`).hidden = false;
  mountXSlabComparison(report);
}

async function showXSlabOptimization() {
  const [reuseArchive, snapshotArchive] = await Promise.all([
    loadReports('halite-beryl-x-slab-reuse-data.json'),
    loadReports('halite-beryl-x-slab-snapshot-data.json'),
  ]);
  const [geforce, radeon] = summarizeXSlabReuse(reuseArchive);
  const snapshots = summarizeXSlabSnapshot(snapshotArchive);
  el('x-slab-reuse-summary').textContent =
    `Keeping the scalar field and reference in CPU memory cut repeat probe time by ${geforce.reductionPercent.toFixed(1)}% on RTX 5070 Ti and ${radeon.reductionPercent.toFixed(1)}% on Radeon.`;
  const table = el('x-slab-optimization-table');
  table.tBodies[0].replaceChildren(...snapshots.map(({ id, snapshotSetupMs, hostMs, snapshotMs }) => {
    const row = element('tr');
    const heading = element('th', id === 'geforce' ? 'RTX 5070 Ti' : 'Radeon');
    heading.scope = 'row';
    row.append(heading, ...[snapshotSetupMs, hostMs, snapshotMs].map(ms => element('td', ms.toFixed(1))));
    return row;
  }));
  table.hidden = false;
  const { snapshotBytes, hostUploadBytesPerProbe } = snapshots[0];
  const mib = bytes => (bytes / 2 ** 20).toFixed(1);
  el('x-slab-optimization-status').textContent = 'Median wall time in ms across four paired Chrome sessions per GPU. Setup is the one-time snapshot upload.';
  el('x-slab-optimization-method').textContent =
    `The snapshot uses ${mib(snapshotBytes)} MiB of GPU memory and replaces ${xSlabRestoresPerProbe} starting-field uploads per probe (${mib(hostUploadBytesPerProbe)} MiB). The starting field and all five outputs matched byte for byte in every session.`;
}

function maxXSlabBudgetTime(results) {
  return Math.max(...results.flatMap(({ probes, referenceMs }) => [
    referenceMs, ...Object.values(probes).map(probe => probe.requestMs),
  ]));
}

function renderXSlabBudgetTables(sectionId, results, max) {
  for (const { id, runs, probes, referenceMs } of results) {
    const entries = [
      ['3 host samples', probes.host.requestMs, `${probes.host.gpu.matched}/${runs.length}`],
      ['3 snapshot samples', probes.snapshot.requestMs, `${probes.snapshot.gpu.matched}/${runs.length}`],
      ['5 snapshot samples', probes.longer.requestMs, `${probes.longer.gpu.matched}/${runs.length}`],
      ['11 host samples (reference)', referenceMs, '—'],
    ];
    el(`${sectionId}-${id}`).replaceChildren(...entries.map(([label, ms, matches]) => {
      const row = element('tr');
      const heading = element('th', label);
      heading.scope = 'row';
      row.append(heading, haliteBerylTimeCell(ms, max, 0), element('td', matches));
      return row;
    }));
  }
}

async function showXSlabSampleBudget() {
  const results = summarizeXSlabSnapshotBudget(await loadReports('halite-beryl-x-slab-snapshot-storage-data.json'));
  if (results.length !== 2) throw new Error('Expected both GPUs in the calibration comparison.');
  renderXSlabBudgetTables('x-slab-sample-budget', results, maxXSlabBudgetTime(results));
  el('x-slab-sample-budget-results').hidden = false;
  el('x-slab-sample-budget-status').textContent =
    'Median request times across four Chrome sessions per GPU. GPU matches count how often a probe picked the fastest GPU dispatch in its separate 11-sample reference run.';
  const [geforce, radeon] = results;
  el('x-slab-sample-budget-method').textContent =
    `One-time snapshot setup is separate (RTX ${Math.round(geforce.snapshotSetupMs)} ms, Radeon ${Math.round(radeon.snapshotSetupMs)} ms). All 40 host-to-snapshot final outputs matched byte for byte.`;
}

function xSlabReferenceWinners(runs) {
  const labels = {
    direct: 'Direct', tiled: 'Tiled', split: '8-layer split',
    split_wider_x: '24-layer split', split_40_x: '40-layer split',
  };
  const counts = new Map();
  for (const { probes } of runs) {
    for (const path of probes.host.gpu.winners) counts.set(path, (counts.get(path) ?? 0) + 1);
  }
  return [...counts].map(([path, count]) => `${labels[path]} ${count}/${runs.length}`).join(' · ');
}

async function showXSlabGrowthStages() {
  const stages = summarizeXSlabGrowthStages(await loadReports('halite-beryl-x-slab-growth-stages-data.json'));
  const max = maxXSlabBudgetTime(stages.flatMap(stage => stage.devices));
  const select = el('x-slab-growth-stage');
  const update = () => {
    const { devices } = stages.find(stage => stage.startingStep === Number(select.value));
    renderXSlabBudgetTables('x-slab-growth-stages', devices, max);
    for (const { id, runs } of devices) {
      el(`x-slab-growth-stages-${id}-reference`).textContent = `11-sample winners · ${xSlabReferenceWinners(runs)}`;
    }
  };
  update();
  select.addEventListener('change', update);
  el('x-slab-growth-stages-results').hidden = false;
  el('x-slab-growth-stages-status').textContent =
    'Four Chrome sessions per GPU at each stage. GPU matches count how often a probe picked the fastest GPU dispatch in its separate 11-sample reference.';
}

async function showXSlabFieldPreparation() {
  const sectionId = 'x-slab-field-preparation';
  const archive = await loadReports('halite-beryl-x-slab-field-preparation-data.json');
  const devices = summarizeXSlabPreparation(archive);
  const seconds = ms => ms / 1000;
  const max = Math.max(...devices.flatMap(({ preparations }) =>
    Object.values(preparations).map(preparation => seconds(preparation.setupMs))));
  for (const { id, preparations: { scalar, gpu }, reductionPercent } of devices) {
    const rows = [['Rust', scalar], ['GPU', gpu]].map(([label, preparation]) => {
      const row = element('tr');
      const heading = element('th', label);
      heading.scope = 'row';
      row.append(heading, haliteBerylTimeCell(seconds(preparation.setupMs), max, 2));
      return row;
    });
    el(`${sectionId}-${id}`).replaceChildren(...rows);
    el(`${sectionId}-${id}-reduction`).textContent = `${reductionPercent.toFixed(1)}% shorter setup`;
    el(`${sectionId}-${id}-timing`).textContent =
      `For GPU-grown fields, median readback was ${gpu.readbackMs.toFixed(1)} ms and the Rust reference took ${seconds(gpu.referenceMs).toFixed(2)} s.`;
  }
  const runs = archive.adapters.flatMap(adapter => adapter.repeats);
  const fieldError = Math.max(...runs.map(run => run.comparison.starting_field_error));
  const matched = runs.reduce((sum, { preparations: { scalar, gpu } }) =>
    sum + scalar.byte_comparison.final_paths_matched + gpu.byte_comparison.final_paths_matched, 0);
  el(`${sectionId}-validation`).textContent =
    `The starting fields differed by at most ${fieldError.toExponential(2)} per value, within the ${runs[0].validation_limits.field_error.toExponential(0)} tolerance. All ${matched} snapshot outputs matched their host-upload controls byte for byte.`;
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).textContent =
    'Four Chrome sessions per GPU with warmed pipelines. The bars share one scale. Reductions are medians of the paired runs.';
}

async function showXSlabGpuReuse() {
  const sectionId = 'x-slab-gpu-reuse';
  const archive = await loadReports('halite-beryl-x-slab-gpu-fixture-reuse-data.json');
  const devices = summarizeXSlabGpuReuse(archive);
  const seconds = ms => ms / 1000;
  const max = Math.max(...devices.flatMap(({ cumulative }) =>
    cumulative.flatMap(point => [seconds(point.cachedTotalMs), seconds(point.rebuiltTotalMs)])));
  for (const { id, cumulative } of devices) {
    const rows = cumulative.map(({ request, cachedTotalMs, rebuiltTotalMs }) => {
      const row = element('tr');
      const heading = element('th', String(request));
      heading.scope = 'row';
      row.append(heading, haliteBerylTimeCell(seconds(cachedTotalMs), max, 2),
        haliteBerylTimeCell(seconds(rebuiltTotalMs), max, 2));
      return row;
    });
    el(`${sectionId}-${id}`).replaceChildren(...rows);
    const { request, savedMs, reductionPercent } = cumulative.at(-1);
    el(`${sectionId}-${id}-saving`).textContent =
      `${seconds(savedMs).toFixed(2)} s saved across ${request} requests (${reductionPercent.toFixed(1)}%)`;
  }
  const { retainedCpuBytes, retainedGpuBytes } = devices[0];
  const mib = bytes => (bytes / 1024 ** 2).toFixed(1);
  const runs = archive.adapters.flatMap(adapter => adapter.repeats);
  const matched = runs.flatMap(run => run.requests).reduce((sum, { cached, rebuilt }) =>
    sum + cached.byte_comparison.final_paths_matched + rebuilt.byte_comparison.final_paths_matched, 0);
  const faster = devices.reduce((sum, device) => sum + device.cumulative[1].faster, 0);
  el(`${sectionId}-memory`).textContent =
    `Reuse was faster by request two in ${faster} of ${runs.length} sessions. The starting field and Rust reference retained ${mib(retainedCpuBytes)} MiB on the CPU, and the snapshot retained ${mib(retainedGpuBytes)} MiB on the GPU.`;
  el(`${sectionId}-validation`).textContent =
    `All ${matched} final output comparisons across preparations matched byte for byte.`;
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).textContent =
    'Cumulative median times for four Chrome sessions per GPU, with one scale for all bars. Savings are medians of the paired differences.';
}

async function showXSlabStageReuse() {
  const sectionId = 'x-slab-stage-reuse';
  const archive = await loadReports('halite-beryl-x-slab-stage-reuse-data.json');
  const devices = summarizeXSlabStageReuse(archive);
  const schedule = xSlabStageReuseSchedule(1);
  const seconds = ms => ms / 1000;
  const signed = (value, digits) => value.toFixed(digits).replace('-', '−');
  const max = Math.max(...devices.flatMap(({ patterns }) => Object.values(patterns).flatMap(({ one, two }) =>
    [seconds(one.wallMs), seconds(two.wallMs)])));
  const select = el(`${sectionId}-pattern`);
  const sessionCount = archive.adapters[0].repeats.length;
  function render() {
    const { stages } = schedule.find(({ pattern }) => pattern === select.value);
    el(`${sectionId}-sequence`).textContent = `Example request order is ${stages.join(' · ')}.`;
    for (const { id, patterns } of devices) {
      const { one, two, savedMs, reductionPercent, savingsRangeMs, faster } = patterns[select.value];
      const rows = [one, two].map(({ wallMs, hits }, index) => {
        const row = element('tr');
        const heading = element('th', String(index + 1));
        heading.scope = 'row';
        row.append(heading, haliteBerylTimeCell(seconds(wallMs), max, 2), element('td', String(stages.length - hits)));
        return row;
      });
      el(`${sectionId}-${id}`).replaceChildren(...rows);
      el(`${sectionId}-${id}-saving`).textContent =
        `${signed(seconds(savedMs), 2)} s saved (${signed(reductionPercent, 1)}%)`;
      const [low, high] = savingsRangeMs.map(ms => signed(seconds(ms), 2));
      el(`${sectionId}-${id}-range`).textContent =
        `Two fixtures were faster in ${faster} of ${sessionCount} sessions. Savings ranged from ${low} to ${high} s.`;
    }
  }
  const { one, two } = devices[0].patterns.alternating;
  const mib = bytes => (bytes / 1024 ** 2).toFixed(1);
  el(`${sectionId}-memory`).textContent =
    `Keeping both raises retained fields and references from ${mib(one.peakCpuBytes)} to ${mib(two.peakCpuBytes)} MiB on the CPU, and snapshots from ${mib(one.peakGpuBytes)} to ${mib(two.peakGpuBytes)} MiB on the GPU.`;
  const requests = archive.adapters.flatMap(adapter => adapter.repeats)
    .flatMap(run => run.patterns.flatMap(pattern => pattern.traces.flatMap(trace => trace.requests)));
  const matched = requests.reduce((sum, request) => sum + request.byte_comparison.final_paths_matched, 0);
  el(`${sectionId}-validation`).textContent =
    `All ${matched} final output comparisons matched fresh preparation byte for byte.`;
  select.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).textContent =
    'Median time for all six requests across four Chrome sessions per GPU, with one scale for both request patterns. Savings are medians of the paired differences.';
}

async function showXSlabSnapshotLimit() {
  const sectionId = 'x-slab-snapshot-limit';
  const archive = await loadReports('halite-beryl-x-slab-snapshot-limit-data.json');
  const devices = summarizeXSlabSnapshotLimit(archive);
  const seconds = ms => ms / 1000;
  const mib = bytes => (bytes / 1024 ** 2).toFixed(1);
  const max = Math.max(...devices.flatMap(({ patterns }) => Object.values(patterns).flatMap(({ policies }) =>
    Object.values(policies).map(({ wallMs }) => seconds(wallMs)))));
  const policyLabels = { one: 'Latest fixture', shared: 'Shared snapshot', two: 'Two snapshots' };
  const select = el(`${sectionId}-pattern`);
  function render() {
    for (const { id, patterns } of devices) {
      const { policies, savedVsOneMs, addedVsTwoMs, revisitUploadMs } = patterns[select.value];
      const rows = Object.entries(policyLabels).map(([policy, label]) => {
        const { wallMs, peakGpuBytes } = policies[policy];
        const row = element('tr');
        const heading = element('th', label);
        heading.scope = 'row';
        row.append(heading, haliteBerylTimeCell(seconds(wallMs), max, 2), element('td', mib(peakGpuBytes)));
        return row;
      });
      el(`${sectionId}-${id}`).replaceChildren(...rows);
      const change = savedVsOneMs >= 0 ? 'saved' : 'added';
      el(`${sectionId}-${id}-saving`).textContent =
        `${seconds(Math.abs(savedVsOneMs)).toFixed(2)} s ${change} vs latest fixture`;
      const direction = addedVsTwoMs <= 0 ? 'faster' : 'slower';
      el(`${sectionId}-${id}-revisit`).textContent =
        `Shared was ${seconds(Math.abs(addedVsTwoMs)).toFixed(2)} s ${direction} than two snapshots. Median revisit upload took ${revisitUploadMs.toFixed(1)} ms.`;
    }
  }
  const { one, shared } = devices[0].patterns.alternating.policies;
  el(`${sectionId}-memory`).textContent =
    `GPU memory counts retained snapshot data. Keeping both CPU fixtures uses ${mib(shared.peakCpuBytes)} MiB of fields and references. Keeping the latest fixture uses ${mib(one.peakCpuBytes)} MiB on the CPU.`;
  const requests = archive.adapters.flatMap(adapter => adapter.repeats)
    .flatMap(run => run.patterns.flatMap(pattern => pattern.traces.flatMap(trace => trace.requests)));
  const matched = requests.reduce((sum, request) => sum + (request.byte_comparison?.final_paths_matched ?? 0), 0);
  el(`${sectionId}-validation`).textContent =
    `All ${matched} final output comparisons matched fresh preparation byte for byte.`;
  select.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).textContent =
    'Bars show median times for six requests across four sessions per GPU. Savings and differences are calculated within each session, then summarized by the median.';
}

async function showXSlabRenderOverlap() {
  const sectionId = 'x-slab-render-overlap';
  const archive = await loadReports('halite-beryl-x-slab-render-overlap-data.json');
  const devices = summarizeXSlabRenderOverlap(archive);
  const conditions = [['shared', 'Shared snapshot'], ['two', 'Two snapshots']];
  const seconds = ms => ms / 1000;
  const allPolicies = devices.flatMap(({ patterns }) => Object.values(patterns).flatMap(({ policies }) => Object.values(policies)));
  const frameMax = Math.max(...devices.map(device => device.renderOnlyP95Ms), ...allPolicies.map(policy => policy.frameP95Ms));
  const calibrationMax = Math.max(...allPolicies.flatMap(({ controlMs, concurrentMs }) => [seconds(controlMs), seconds(concurrentMs)]));
  const pattern = el(`${sectionId}-pattern`);
  const metric = el(`${sectionId}-metric`);
  const tables = el(`${sectionId}-tables`);

  function render() {
    const frames = metric.value === 'frames';
    tables.dataset.metric = metric.value;
    const columnNames = frames ? ['Condition', 'p95 (ms)', 'Frames/s'] : ['Policy', 'Alone (s)', 'With render (s)'];
    for (const device of devices) {
      const { policies } = device.patterns[pattern.value];
      const table = el(`${sectionId}-${device.id}`);
      const heading = element('tr');
      for (const label of columnNames) {
        const cell = element('th', label);
        cell.scope = 'col';
        heading.append(cell);
      }
      table.tHead.replaceChildren(heading);

      const entries = frames
        ? [['Render only', { frameP95Ms: device.renderOnlyP95Ms, fps: device.renderOnlyFps }],
          ...conditions.map(([key, label]) => [label, policies[key]])]
        : conditions.map(([key, label]) => [label, policies[key]]);
      const rows = entries.map(([label, timing]) => {
        const row = element('tr');
        const name = element('th', label);
        name.scope = 'row';
        const cells = frames
          ? [haliteBerylTimeCell(timing.frameP95Ms, frameMax, 1), element('td', timing.fps.toFixed(1))]
          : [haliteBerylTimeCell(seconds(timing.controlMs), calibrationMax, 2),
            haliteBerylTimeCell(seconds(timing.concurrentMs), calibrationMax, 2)];
        row.append(name, ...cells);
        return row;
      });
      table.tBodies[0].replaceChildren(...rows);

      const note = el(`${sectionId}-${device.id}-change`);
      note.hidden = frames;
      if (!frames) {
        const changes = conditions.map(([key, label]) => {
          const change = policies[key].addedMs;
          const sign = change < 0 ? '−' : '+';
          return `${sign}${seconds(Math.abs(change)).toFixed(2)} s for ${label.toLowerCase()}`;
        });
        note.textContent = `Paired change with rendering was ${changes.join(' and ')}.`;
      }
    }
    el(`${sectionId}-metric-note`).textContent = frames
      ? 'Frame p95 includes drawing and waiting for the render queue. Rates count frames that completed inside the timed window. Values are medians across four sessions per GPU.'
      : 'Median total time for six requests across four sessions per GPU. Paired changes use the difference within each session before taking the median.';
  }

  const requests = archive.adapters.flatMap(adapter => adapter.repeats).flatMap(run =>
    run.patterns.flatMap(pattern => pattern.traces.flatMap(trace => trace.requests)));
  const matched = requests.reduce((sum, request) => sum + (request.byte_comparison?.final_paths_matched ?? 0), 0);
  el(`${sectionId}-validation`).textContent =
    `All ${matched.toLocaleString('en-US')} final output comparisons matched fresh preparation byte for byte.`;
  pattern.addEventListener('change', render);
  metric.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).hidden = true;
}

function xSlabSubmissionChange(device, frames) {
  const signed = (value, digits) => `${value < 0 ? '−' : '+'}${Math.abs(value).toFixed(digits)}`;
  if (device.comparisons) {
    const { '12-vs-24': baseline, '12-vs-6': shorter } = device.comparisons;
    const improved = baseline.differences.filter(({ frameP95Ms }) => frameP95Ms < 0).length;
    return frames
      ? `Twelve-step submissions changed p95 by ${signed(baseline.paired.frameP95Ms, 2)} ms against 24 steps and ${signed(shorter.paired.frameP95Ms, 2)} ms against six steps. P95 fell in ${improved} of ${baseline.differences.length} sessions against 24 steps.`
      : `Twelve-step submissions changed total calibration time by ${signed(baseline.paired.wallMs / 1000, 2)} s against 24 steps and ${signed(shorter.paired.wallMs / 1000, 2)} s against six steps.`;
  }
  const improved = device.differences.filter(({ frameP95Ms }) => frameP95Ms < 0).length;
  return frames
    ? `Six-step submissions changed p95 by ${signed(device.paired.frameP95Ms, 2)} ms and completions by ${signed(device.paired.fps, 1)} frames/s. P95 fell in ${improved} of ${device.differences.length} sessions.`
    : `Six-step submissions changed total calibration time by ${signed(device.paired.wallMs / 1000, 2)} s.`;
}

async function showXSlabSubmissionSize(sweep = false) {
  const sectionId = sweep ? 'x-slab-submission-sweep' : 'x-slab-submission-size';
  const archive = await loadReports(`halite-beryl-${sectionId}-data.json`);
  const devices = (sweep ? summarizeXSlabSubmissionSweep : summarizeXSlabSubmissionSize)(archive);
  const schedules = sweep ? [24, 12, 6] : [24, 6];
  const frameDigits = sweep ? 2 : 1;
  const frameMax = Math.max(...devices.flatMap(({ renderOnlyP95Ms, submissions }) =>
    [renderOnlyP95Ms, ...Object.values(submissions).map(({ frameP95Ms }) => frameP95Ms)]));
  const traceMax = Math.max(...devices.flatMap(({ submissions }) =>
    Object.values(submissions).map(({ wallMs }) => wallMs / 1000)));
  const metric = el(`${sectionId}-metric`);

  function render() {
    const frames = metric.value === 'frames';
    for (const device of devices) {
      const table = el(`${sectionId}-${device.id}`);
      const heading = element('tr');
      const columns = frames ? ['Submission', 'p95 (ms)', 'Frames/s'] : ['Submission', 'Six requests (s)'];
      for (const label of columns) {
        const cell = element('th', label);
        cell.scope = 'col';
        heading.append(cell);
      }
      table.tHead.replaceChildren(heading);

      const entries = schedules.map(steps => [String(steps), `${steps} steps`, device.submissions[steps]]);
      if (frames) entries.unshift(['render-only', 'Render only', {
        frameP95Ms: device.renderOnlyP95Ms,
        fps: device.renderOnlyFps,
      }]);
      table.tBodies[0].replaceChildren(...entries.map(([key, label, timing]) => {
        const row = element('tr');
        row.dataset.schedule = key;
        const name = element('th', label);
        name.scope = 'row';
        const cells = frames
          ? [haliteBerylTimeCell(timing.frameP95Ms, frameMax, frameDigits), element('td', timing.fps.toFixed(1))]
          : [haliteBerylTimeCell(timing.wallMs / 1000, traceMax, 2)];
        row.append(name, ...cells);
        return row;
      }));

      el(`${sectionId}-${device.id}-change`).textContent = xSlabSubmissionChange(device, frames);
    }
    el(`${sectionId}-metric-note`).textContent = frames
      ? 'Frame p95 is the 95th percentile of render completion time. Rates count frames completed per second in each timed window. Render-only rows give the same chamber’s baseline.'
      : 'Total time includes field preparation, snapshot uploads, sampling, and within-probe validation.';
  }

  const requests = archive.adapters.flatMap(adapter => adapter.repeats).flatMap(run =>
    run.patterns.flatMap(pattern => pattern.traces.flatMap(trace => trace.requests)));
  const matched = requests.reduce((sum, request) => sum + request.byte_comparison.final_paths_matched, 0);
  el(`${sectionId}-validation`).textContent =
    `All ${matched.toLocaleString('en-US')} final output comparisons matched the original 24-step schedule byte for byte.`;
  metric.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).hidden = true;
}

async function showXSlabSliceResponse() {
  const sectionId = 'x-slab-slice-response';
  const archive = await loadReports('halite-beryl-x-slab-slice-response-data.json');
  const devices = summarizeXSlabSliceResponse(archive);
  const steps = [24, 12, 6];
  const metric = el(`${sectionId}-metric`);
  const descriptions = {
    inputP95Ms: 'Latency starts when the browser delivers the input and ends at GPU completion of its first matching frame.',
    scheduledP95Ms: 'Latency starts at the scheduled input time and includes any delay before the browser delivers it.',
    wallMs: 'Total time covers the six calibration requests, including fixture preparation, snapshot uploads, and the probes.',
  };

  function render() {
    const key = metric.value;
    const latency = key !== 'wallMs';
    const units = latency ? 'ms' : 's';
    const digits = latency ? 1 : 2;
    const scale = latency ? 1 : 1000;
    const value = submission => latency ? submission.matchedCached[key] : submission.wallMs / scale;
    const max = Math.max(1, ...devices.flatMap(({ submissions }) => steps.map(size => value(submissions[size]) ?? 0)));
    const signed = change => {
      const number = change[key];
      if (number === null) return '—';
      return `${number < 0 ? '−' : number > 0 ? '+' : ''}${(Math.abs(number) / scale).toFixed(digits)}`;
    };
    for (const { id, submissions, renderOnly, comparisons } of devices) {
      const table = el(`${sectionId}-${id}`);
      table.tHead.rows[0].cells[1].textContent = latency ? 'p95 (ms)' : 'Six requests (s)';
      table.tBodies[0].replaceChildren(...steps.map(size => {
        const row = element('tr');
        row.dataset.schedule = size;
        const label = element('th', `${size} steps`);
        label.scope = 'row';
        const { cached } = submissions[size];
        const time = value(submissions[size]);
        row.append(label, time === null ? element('td', '—') : haliteBerylTimeCell(time, max, digits),
          element('td', `${cached.completed} / ${cached.planned}`));
        return row;
      }));
      const { '12-vs-24': twelve, '6-vs-24': six } = comparisons;
      el(`${sectionId}-${id}-change`).textContent =
        `Paired change against 24 steps was ${signed(twelve.paired)} ${units} with 12 steps and ${signed(six.paired)} ${units} with six steps.`;
      const control = el(`${sectionId}-${id}-control`);
      control.hidden = !latency;
      if (latency) {
        const controlP95 = renderOnly[key]?.toFixed(1) ?? '—';
        control.textContent = `Render-only p95 was ${controlP95} ms. ${renderOnly.completed} of ${renderOnly.planned} inputs completed.`;
      }
      el(`${sectionId}-${id}-sessions`).tBodies[0].replaceChildren(...twelve.differences.map((difference, index) => {
        const row = element('tr');
        const label = element('th', index + 1);
        label.scope = 'row';
        row.append(label, element('td', difference.matchedInputs), element('td', signed(difference)),
          element('td', signed(six.differences[index])));
        return row;
      }));
    }
    el(`${sectionId}-metric-note`).textContent =
      `${descriptions[key]} Times and paired changes are medians across six sessions per GPU.`;
    el(`${sectionId}-session-note`).textContent =
      `Changes from 24 steps are shown in ${units === 'ms' ? 'milliseconds' : 'seconds'}. Matched counts are shared input positions in the cached requests.`;
  }

  const requests = archive.adapters.flatMap(adapter => adapter.repeats).flatMap(run =>
    run.patterns.flatMap(pattern => pattern.traces.flatMap(trace => trace.requests)));
  const checks = requests.reduce((sum, request) => sum + request.byte_comparison.final_paths_matched, 0);
  el(`${sectionId}-validation`).textContent =
    `All ${checks.toLocaleString('en-US')} calibration output comparisons matched the 24-step reference byte for byte.`;
  metric.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).hidden = true;
}

async function showXSlabSliceCadence() {
  const sectionId = 'x-slab-slice-cadence';
  const archive = await loadReports('halite-beryl-x-slab-slice-cadence-data.json');
  const devices = summarizeXSlabSliceCadence(archive);
  const phase = el(`${sectionId}-phase`);
  const metric = el(`${sectionId}-metric`);
  const steps = [24, 12, 6];
  const intervals = [12, 32];
  const count = ({ completed, planned }) => `${completed} / ${planned}`;
  const formatP95 = value => value?.toFixed(1) ?? '—';
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1 });

  function render() {
    const latency = metric.value === 'latency';
    const cached = phase.value === 'cached';
    const series = latency && cached ? 'matchedCached' : phase.value;
    const timings = devices.flatMap(({ cadences }) => intervals.flatMap(interval =>
      steps.map(size => cadences[interval].submissions[size][series])));
    const scale = Math.max(1, ...timings.map(stats => latency ? stats.inputP95Ms ?? 0 : stats.planned));

    for (const { id, cadences } of devices) {
      const table = el(`${sectionId}-${id}`);
      table.tBodies[0].replaceChildren(...steps.map(size => {
        const row = element('tr');
        const label = element('th', `${size} steps`);
        label.scope = 'row';
        row.append(label, ...intervals.map(interval => {
          const stats = cadences[interval].submissions[size][series];
          if (!latency) return haliteBerylTimeCell(stats.completed, scale, 0, count(stats));
          return stats.inputP95Ms === null ? element('td', '—') : haliteBerylTimeCell(stats.inputP95Ms, scale, 1);
        }));
        return row;
      }));
      const burst = cadences[12].renderOnly;
      const paced = cadences[32].renderOnly;
      el(`${sectionId}-${id}-control`).textContent = latency
        ? `Render-only p95 was ${formatP95(burst.inputP95Ms)} ms at 12 ms spacing and ${formatP95(paced.inputP95Ms)} ms at 32 ms spacing.`
        : `Render only completed ${burst.completed} of ${burst.planned} inputs at 12 ms and ${paced.completed} of ${paced.planned} at 32 ms.`;
      const matches = el(`${sectionId}-${id}-matches`);
      matches.hidden = !latency || !cached;
      if (latency && cached) {
        const [burstMatches, pacedMatches] = intervals.map(interval =>
          cadences[interval].submissions[24].matchedCached.completed);
        const change = cadences[32].comparisons['6-vs-24'].paired.inputP95Ms;
        const comparison = Number.isFinite(change)
          ? ` At 32 ms spacing, six-step submissions changed p95 by ${signed.format(change).replace('-', '−')} ms against 24 steps.`
          : '';
        matches.textContent = `Matched ${burstMatches} positions at 12 ms and ${pacedMatches} at 32 ms.${comparison}`;
      }
    }
    el(`${sectionId}-metric-note`).textContent = !latency
      ? 'Counts show how many planned inputs reached a completed GPU frame by the deadline across six sessions per GPU.'
      : cached
        ? 'Response runs from browser delivery to GPU completion. Each p95 uses positions completed by all three schedules within its cadence and session, then takes the median across sessions.'
        : 'Response runs from browser delivery to GPU completion. Each p95 uses all completed inputs in the fixture-building requests for its schedule and cadence, then takes the median across sessions.';
  }

  const checks = archive.adapters.flatMap(adapter => adapter.repeats)
    .flatMap(run => run.patterns[0].traces.flatMap(trace => trace.requests))
    .reduce((sum, request) => sum + request.byte_comparison.final_paths_matched, 0);
  el(`${sectionId}-validation`).textContent =
    `All ${checks.toLocaleString('en-US')} calibration output comparisons matched the 24-step reference byte for byte.`;
  phase.addEventListener('change', render);
  metric.addEventListener('change', render);
  render();
  el(`${sectionId}-results`).hidden = false;
  el(`${sectionId}-status`).hidden = true;
}

function mountXSlabComparison({ devices, repeats }) {
  const load = el('load-x-slab-result');
  const clear = el('clear-x-slab-result');
  const input = el('x-slab-result-file');
  const status = el('x-slab-comparison-status');
  const baseline = el('x-slab-comparison-baseline');
  const metric = el('x-slab-comparison-metric');
  const results = el('x-slab-comparison-results');
  const body = results.querySelector('tbody');
  const chooseFile = 'Choose a result JSON downloaded from the live X slab benchmark.';
  let local;
  const baselines = devices.flatMap(({ label, runtimes: [vulkan, chrome] }) => [
    { label: `${label} · Chrome`, run: chrome },
    { label: `${label} · Vulkan`, run: vulkan },
  ]);
  baseline.replaceChildren(...baselines.map(({ label }) => new Option(label)));

  function render() {
    const selected = baselines[baseline.selectedIndex];
    const timingLabel = metric.selectedOptions[0].textContent;
    const rows = compareXSlabTimings(local, selected.run, metric.value);
    body.replaceChildren(...rows.map(({ id, label, local, recorded, change }) => {
      const row = element('tr');
      row.dataset.path = id;
      const heading = element('th', label);
      heading.scope = 'row';
      const live = element('td', local ? local.median.toFixed(3) : 'Unavailable');
      if (local) live.append(element('small', `${local.min.toFixed(3)}–${local.max.toFixed(3)}`));
      const delta = element('td', change === null ? '—' : haliteBerylChange(change));
      if (change) delta.dataset.direction = change < 0 ? 'faster' : 'slower';
      row.append(heading, element('td', recorded.toFixed(3)), live, delta);
      return row;
    }));
    el('x-slab-comparison-adapter').textContent = `Your adapter · ${local.runtime.adapter}`;
    el('x-slab-comparison-caption').textContent = `${timingLabel} in milliseconds per 24 steps against ${selected.label}`;
    el('x-slab-comparison-method').textContent = `${timingLabel} in ms per 24 steps. Your run shows its median and range. The recorded baseline is the median of ${repeats} run medians. Negative change means your run took less time.` +
      (rows.some(row => !row.local) ? ' Missing GPU timestamps have no comparison.' : '');
  }

  for (const select of [baseline, metric]) select.addEventListener('change', render);
  load.addEventListener('click', () => input.click());
  clear.addEventListener('click', () => {
    local = undefined;
    clear.hidden = results.hidden = true;
    body.replaceChildren();
    status.textContent = chooseFile;
    load.focus();
  });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    input.value = '';
    load.disabled = clear.disabled = true;
    try {
      if (file.size > xSlabFileLimit) throw new Error('Choose a result JSON of 64 KiB or smaller.');
      local = parseXSlabReport(await file.text());
      const gpuAvailable = local.measurements.some(row => row.gpu_pass_time_ms !== null);
      metric.options[0].disabled = !gpuAvailable;
      if (!gpuAvailable) metric.value = 'wall';
      render();
      clear.hidden = results.hidden = false;
      status.textContent = gpuAvailable ? 'Loaded five validated paths.' : 'Loaded five validated paths with wall-clock timings.';
    } catch (error) {
      status.textContent = error.message + (local ? ' The previous run is still displayed.' : '');
    } finally {
      load.disabled = clear.disabled = false;
    }
  });
  status.textContent = chooseFile;
  load.disabled = false;
}

async function showGrowthBoundary() {
  const archive = await loadReports('growth-boundary-data.json');
  if (archive.format !== 'pattern-engine-growth-boundary' || archive.schema_version !== 1 || !archive.adapters.length) {
    throw new Error('Invalid growth benchmark archive.');
  }
  const paths = benchmarkPaths.slice(1);
  const runs = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats.length !== 3) throw new Error('Expected three growth repeats.');
    const rows = growthBoundaryEdges.map(edge => ({
      label: `${edge}³`,
      boundary: edge === 65,
      measurements: paths.map(path => {
        const values = repeats.map(({ benchmark }) => {
          const grid = benchmark.grids.find(grid => grid.grid_edge === edge);
          const result = grid?.measurements.find(result => result.implementation === path.id);
          if (!grid?.validation_passed || !result?.validation.passed ||
              !validTiming(result.gpu_pass_time_ms) || result.gpu_pass_time_ms.median <= 0) {
            throw new Error('Expected validated GPU pass times.');
          }
          return result.gpu_pass_time_ms.median;
        });
        return { label: path.label, ...timingRange(values) };
      }),
    }));
    const max = Math.max(...rows.flatMap(row => row.measurements.map(path => path.max)));
    const scaleStep = max < 1 ? 0.5 : max < 10 ? 2 : 10;
    const axisMax = Math.ceil(max / scaleStep) * scaleStep;
    return { id, label, rows, axisMax };
  });
  const selector = el('growth-boundary-adapter');
  for (const run of runs) selector.add(new Option(run.label, run.id));
  const update = () => {
    const run = runs[selector.selectedIndex];
    chartRows(el('growth-boundary-chart'), run.rows, { axisMax: run.axisMax, unit: 'ms', digits: 3 });
  };
  selector.addEventListener('change', update);
  update();

  const count = new Intl.NumberFormat('en-US');
  for (const edge of growthBoundaryEdges) {
    const { tiled, updates } = growthDispatch(edge);
    const row = element('tr');
    const header = element('th', `${edge}³`);
    header.scope = 'row';
    row.append(header, element('td', count.format(tiled.total)), element('td', (tiled.loads / updates).toFixed(3)));
    el('growth-boundary-loads').append(row);
  }
  el('growth-boundary-results').hidden = false;
  el('growth-boundary-status').hidden = true;
}

async function showDirectBoundary() {
  const backends = [['vulkan', 'Vulkan'], ['dx12', 'Direct3D 12']];
  const paths = ['direct', 'tiled', 'split'];
  const datasets = await Promise.all(adapters.map(async ({ id, label }) => {
    const file = id === 'geforce' ? 'direct-boundary-data.json' : 'direct-boundary-radeon-data.json';
    const adapterName = id === 'geforce' ? 'NVIDIA GeForce RTX 5070 Ti' : 'AMD Radeon(TM) Graphics';
    const archive = await loadReports(file);
    if (archive.format !== 'pattern-engine-direct-boundary' || archive.schema_version !== 1 ||
        archive.runs.some(run => run.adapter !== adapterName)) {
      throw new Error('Invalid split-dispatch archive.');
    }
    const rows = backends.map(([backend, backendLabel]) => {
      const runs = archive.runs.filter(run => run.backend === backend);
      if (runs.length !== 3) throw new Error('Expected three repeats per backend.');
      const grids = growthBoundaryEdges.map(edge => {
        const measured = runs.map(run => run.grids.find(grid => grid.grid_edge === edge));
        const times = paths.map(path => {
          const values = measured.map(grid => {
            const row = grid?.rows.find(result => result.path === path);
            if (!grid?.coverage_validated || !validTiming(row?.gpu_pass_ms) || row.gpu_pass_ms.median <= 0) {
              throw new Error('Expected validated split-dispatch timings.');
            }
            return row.gpu_pass_ms.median;
          });
          return timingRange(values).median;
        });
        return { edge, times, byteMatch: measured.every(grid => grid.split_matches_tiled_bytes) };
      });
      return { backend, backendLabel, grids };
    });
    return { id, label, file, rows };
  }));

  const select = el('direct-boundary-adapter');
  for (const { id, label } of datasets) select.add(new Option(label, id));
  const requested = new URLSearchParams(location.search).get('boundary-adapter');
  if (datasets.some(({ id }) => id === requested)) select.value = requested;
  const section = el('direct-boundary');
  const download = el('direct-boundary-download');
  const update = () => {
    const { id, label, file, rows } = datasets[select.selectedIndex];
    for (const { backend, grids } of rows) {
      for (const { edge, times } of grids) {
        const cells = section.querySelectorAll(`[data-backend="${backend}"] [data-grid="${edge}"] td`);
        times.forEach((time, i) => cells[i].textContent = time.toFixed(3));
      }
    }
    const shortName = id === 'geforce' ? 'GeForce' : 'Radeon';
    const changes = rows.map(({ backendLabel, grids }) => {
      const [, tiled, split] = grids.find(grid => grid.edge === 65).times;
      const change = 100 * (split / tiled - 1);
      return `${Math.abs(change).toFixed(1)}% ${change < 0 ? 'less' : 'more'} GPU time on ${backendLabel}`;
    });
    const directLeads = rows.every(({ grids }) => grids.every(({ times: [direct, tiled, split] }) =>
      direct < Math.min(tiled, split)));
    el('direct-boundary-finding').textContent = `On ${shortName} at 65³, splitting took ${changes.join(' and ')} compared with full tiling.` +
      (directLeads ? ' Full direct reads led at all three sizes.' : '');
    const byteMatch = rows.every(({ grids }) => grids.every(grid => grid.byteMatch));
    el('direct-boundary-validation').textContent = byteMatch
      ? 'Every split output matched the fully tiled field byte for byte.'
      : 'Every split output passed the CPU, inventory, and coverage checks.';
    el('direct-boundary-caption').textContent = `GPU pass times in milliseconds on ${label}`;
    download.href = './' + file;
    el('direct-boundary-download-label').textContent = `Download ${shortName} reports`;
  };
  select.addEventListener('change', update);
  update();
  el('direct-boundary-controls').hidden = false;
}

async function showBrowserSplit() {
  const archive = await loadReports('browser-split-data.json');
  if (archive.format !== 'pattern-engine-browser-split-growth' || archive.schema_version !== 1 ||
      archive.adapters?.length !== 2) {
    throw new Error('Invalid WebGPU split archive.');
  }
  const edges = [12, ...growthBoundaryEdges, 68];
  const datasets = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats.length !== 3 || new Set(repeats.map(run => run.repeat)).size !== 3) {
      throw new Error('Expected three Chrome repeats per adapter.');
    }
    const grids = edges.map(edge => {
      const expected = splitGrowthDispatch(edge);
      const runs = repeats.map(({ grids }) => grids.find(grid => grid.grid_edge === edge));
      if (runs.some(run => !run?.coverage_validated || run.boundary_voxels !== expected.boundaryVoxels ||
          run.boundary_groups !== expected.boundaryGroups || run.interior_groups.join() !== expected.interiorGroups.join() ||
          typeof run.split_matches_tiled_bytes !== 'boolean' ||
          !Number.isFinite(run.split_to_tiled_error) ||
          run.split_to_tiled_error > archive.validation_limits.field_error ||
          (expected.boundaryVoxels === 0 && !run.split_matches_tiled_bytes))) {
        throw new Error('Expected validated split fields.');
      }
      const times = ['direct', 'tiled', 'split'].map(path => timingRange(runs.map(run => {
        const row = run.rows.find(result => result.path === path);
        if (!validTiming(row?.gpu_pass_ms) || row.gpu_pass_ms.median <= 0 ||
            !Number.isFinite(row.max_cpu_error) || row.max_cpu_error > archive.validation_limits.field_error ||
            !Number.isFinite(row.max_relative_inventory_drift) ||
            row.max_relative_inventory_drift > archive.validation_limits.inventory_drift) {
          throw new Error('Expected validated WebGPU pass timings.');
        }
        return row.gpu_pass_ms.median;
      })).median);
      return { edge, times, byteMatch: runs.every(run => run.split_matches_tiled_bytes) };
    });
    return { id, label, grids };
  });
  const select = el('browser-split-adapter');
  for (const { id, label } of datasets) select.add(new Option(label, id));
  const body = el('browser-split-rows');
  const update = () => {
    const { grids } = datasets[select.selectedIndex];
    body.replaceChildren();
    for (const { edge, times } of grids) {
      const title = element('th', `${edge}³`);
      title.scope = 'row';
      body.insertRow().append(title, ...times.map(ms => element('td', ms.toFixed(3))));
    }
    el('browser-split-validation').textContent = grids.every(grid => grid.byteMatch)
      ? 'Every split field matched full tiling byte for byte.'
      : 'Every split run passed coverage, CPU field, and inventory validation.';
  };
  select.addEventListener('change', update);
  update();
  el('browser-split-status').hidden = true;
  el('browser-split-results').hidden = false;
}

async function showSplitSweep() {
  const datasets = compareSplitSweep(await loadReports('browser-split-sweep-data.json'));
  const adapter = el('split-sweep-adapter');
  const edge = el('split-sweep-edge');
  const body = el('split-sweep-rows');
  const delta = new Intl.NumberFormat('en', {
    style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 1, maximumFractionDigits: 1,
  });
  const count = new Intl.NumberFormat('en');
  const labels = { direct: 'Direct leads', tiled: 'Tiled leads', split: 'Split leads' };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const { tileEdge } of datasets[0].families) edge.add(new Option(`${tileEdge}³`, tileEdge));
  edge.value = '64';
  const update = () => {
    const { families } = datasets[adapter.selectedIndex];
    const partial = families.flatMap(family => family.rows).filter(row => !row.aligned);
    const faster = partial.filter(row => row.timeChange.max < 0).length;
    const best = partial.filter(row => row.fastest === 'split').length;
    el('split-sweep-finding').textContent =
      `Split beat full tiling in every repeat on ${faster} of ${partial.length} partial grids and was the fastest path on ${best}.`;
    body.replaceChildren();
    for (const row of families[edge.selectedIndex].rows) {
      const title = element('th', `${row.edge}³`);
      title.scope = 'row';
      const loads = element('td');
      loads.append(element('strong', delta.format(row.loadChange)), element('small',
        row.aligned ? 'Same dispatch' : `${count.format(row.tiledGroups)} → ${count.format(row.splitGroups)} groups`));
      const { min, median, max } = row.timeChange;
      const time = element('td');
      if (!row.aligned) {
        if (max < 0) time.dataset.direction = 'faster';
        if (min > 0) time.dataset.direction = 'slower';
      }
      time.append(element('strong', delta.format(median)),
        element('small', `${delta.format(min)} to ${delta.format(max)}`));
      if (!row.aligned) time.append(element('small', labels[row.fastest] ?? 'No consistent leader'));
      body.insertRow().append(title, loads, time);
    }
  };
  adapter.addEventListener('change', update);
  edge.addEventListener('change', update);
  update();
  el('split-sweep-status').hidden = true;
  el('split-sweep-results').hidden = false;
}

async function showDispatchCalibration(study) {
  const datasets = summarizeDispatchCalibration(await loadReports(`${study}-data.json`));
  const field = name => el(`${study}-${name}`);
  const adapter = field('adapter');
  const method = field('method');
  const rows = field('rows');
  const comparison = field('comparison');
  const names = { direct: 'Direct', tiled: 'Tiled', split: 'Split' };
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const describe = (paths) => {
    const distinct = [...new Set(paths)];
    return distinct.length === 1 ? names[distinct[0]] : distinct.map(path =>
      `${names[path]}\u00a0×${paths.filter(selected => selected === path).length}`).join(' · ');
  };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const update = () => {
    const { summary, secondProbeMs, secondaryLead, passedMargin } = datasets[adapter.selectedIndex];
    const { hits, total, wallMs, worst, grids } = summary[method.value];
    if (comparison) {
      comparison.textContent = secondaryLead
        ? `The 33³ winner led by ${percent.format(secondaryLead.min)} to ${percent.format(secondaryLead.max)}. The probe met the 5% threshold in ${passedMargin} of 3 sessions and took a median of ${startupTime(secondProbeMs.median)}.`
        : `Adding the 33³ probe took a median of ${startupTime(secondProbeMs.median)}. Fastest picks changed from ${summary.one_probe.hits} to ${summary.two_probe.hits} of ${total}.`;
    }
    field('hits').textContent = `${hits} / ${total}`;
    field('wall').textContent = startupTime(wallMs.median);
    field('worst').textContent =
      `Probe range ${startupTime(wallMs.min)} to ${startupTime(wallMs.max)} · Worst extra GPU time ${percent.format(worst)}`;
    rows.replaceChildren();
    for (const { edge, predictions, winners } of grids) {
      const title = element('th', `${edge}³`);
      title.scope = 'row';
      rows.insertRow().append(title, element('td', describe(predictions)), element('td', describe(winners)));
    }
  };
  adapter.addEventListener('change', update);
  method.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showCalibrationSetup() {
  const archive = await loadReports('calibration-setup-data.json');
  if (archive.format !== 'pattern-engine-calibration-setup' || archive.schema_version !== 1 || !archive.adapters.length) {
    throw new Error('Invalid calibration phase archive.');
  }
  const field = name => el(`calibration-setup-${name}`);
  const adapter = field('adapter');
  const probe = field('probe');
  const datasets = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats.length !== 3 || repeats.some(run => run.probes.length !== calibrationSetupCases.length)) {
      throw new Error('Expected three complete calibration sessions.');
    }
    adapter.add(new Option(label, id));
    return calibrationSetupCases.map((condition, i) => {
      const times = repeats.map(run => calibrationSetupTimes(run.probes[i], condition));
      const wall = timingRange(times.map(row => row.wall));
      const phases = calibrationSetupPhases.map(([id, label]) => ({
        id, label, ...timingRange(times.map(row => row[id])),
      }));
      const fieldShare = timingRange(times.map(row => row.field_preparation / row.wall));
      return { wall, phases, fieldShare };
    });
  });
  calibrationSetupCases.forEach(({ label }, i) => probe.add(new Option(label, i)));
  const max = Math.max(...datasets.flat().flatMap(run => run.phases.map(phase => phase.max)));
  const axisMax = Math.ceil(max / 400) * 400;
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
  const update = () => {
    const { wall, phases, fieldShare } = datasets[adapter.selectedIndex][probe.selectedIndex];
    field('summary').textContent = `Median request time ${startupTime(wall.median)} · Starting field took ${percent.format(fieldShare.median)} of request time (median).`;
    timingBars(field('chart'), phases.map(({ id, label, ...timing }) => ({
      label, timing, series: id === 'field_preparation' ? 'study-fused' : 'study-separate',
    })), { axisMax, unit: 'ms', digits: 1 });
  };
  adapter.addEventListener('change', update);
  probe.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showCalibrationFixtures() {
  const datasets = summarizeCalibrationFixtures(await loadReports('calibration-fixture-data.json'));
  const field = name => el(`calibration-fixture-${name}`);
  const adapter = field('adapter');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const max = Math.max(...datasets.flatMap(data => data.probes.map(probe => Math.max(probe.scalar.max, probe.gpu.max))));
  const axisMax = Math.ceil(max / 400) * 400;
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const update = () => {
    const { probes, choices, agreement, total } = datasets[adapter.selectedIndex];
    chartRows(field('chart'), probes.map(({ edge, scalar, gpu }) => ({
      label: `${edge}³`, measurements: [{ label: 'Scalar start', ...scalar }, { label: 'GPU start', ...gpu }],
    })), { axisMax, unit: 'ms', digits: 0 });
    const speedups = probes.map(({ edge, speedup }) => `${speedup.toFixed(2)}× at ${edge}³`);
    field('speedup').textContent = `Median paired speedup ${speedups.join(' · ')}.`;
    const start = Math.max(...probes.map(probe => probe.startingError));
    const bound = Math.max(...probes.map(probe => probe.outputBound));
    field('fields').textContent = `Largest absolute starting-field difference ${start.toExponential(2)}. The final GPU fields stayed within ${bound.toExponential(2)} of the scalar reference.`;
    field('agreement').textContent = `Both starts picked the same dispatch in ${agreement} of ${total} runs.`;
    const rows = [
      ['Fastest picks', method => `${choices[method].hits} / ${total}`],
      ['Worst extra GPU time', method => percent.format(choices[method].worst)],
    ];
    field('rows').replaceChildren(...rows.map(([label, value]) => {
      const row = element('tr');
      const title = element('th', label);
      title.scope = 'row';
      row.append(title, element('td', value('scalar')), element('td', value('gpu')));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showProbeOrder() {
  const { adapters: datasets } = summarizeProbeOrder(await loadReports('calibration-order-data.json'));
  const field = name => el(`calibration-order-${name}`);
  const adapter = field('adapter');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const update = () => {
    const { conditions, sessions } = datasets[adapter.selectedIndex];
    const disagreements = conditions.reduce((total, condition) => total + condition.disagreement, 0);
    field('summary').textContent = `The first and second probes chose different paths in ${disagreements} of ${conditions.length * sessions} pairs.`;
    field('rows').replaceChildren(...conditions.map(({ label, warmup, positions }) => {
      const row = element('tr');
      const condition = element('th', label);
      condition.scope = 'row';
      condition.append(element('small', `${warmup} warm-up ${warmup === 1 ? 'round' : 'rounds'}`));
      row.append(condition, ...positions.map(({ min, median, max, switches }) => {
        const cell = element('td');
        if (switches === sessions) cell.dataset.direction = 'faster';
        cell.append(element('strong', percent.format(median)),
          element('small', `${switches} / ${sessions} switches`),
          element('small', `${percent.format(min)} to ${percent.format(max)}`));
        return cell;
      }));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showSampleBudgets() {
  const datasets = summarizeSampleBudgets(await loadReports('calibration-samples-data.json'));
  const field = name => el(`calibration-samples-${name}`);
  const adapter = field('adapter');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const change = ms => `${ms < 0 ? '−' : '+'}${startupTime(Math.abs(ms))}`;
  const update = () => {
    const { summary, sessions, total, addedWall, addedSampling } = datasets[adapter.selectedIndex];
    field('wall').textContent = change(addedWall);
    field('sampling').textContent = change(addedSampling);
    const rows = [
      ['Sessions with matching choices', ({ agreed }) => `${agreed} / ${sessions}`],
      ['Fastest-path picks', ({ hits }) => `${hits} / ${total}`],
      ['Worst extra GPU time', ({ worst }) => percent.format(worst)],
      ['Median probe wall time', ({ wall }) => `${Math.round(wall)}\u00a0ms`],
    ];
    field('rows').replaceChildren(...rows.map(([label, value]) => {
      const row = element('tr');
      const title = element('th', label);
      title.scope = 'row';
      row.append(title, ...summary.map(budget => element('td', value(budget))));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showConfirmations() {
  const datasets = summarizeConfirmations(await loadReports('calibration-confirmation-data.json'));
  const field = name => el(`calibration-confirmation-${name}`);
  const adapter = field('adapter');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const update = () => {
    const { summary, sessions, total, probes, attempted, accepted, extra, saved } = datasets[adapter.selectedIndex];
    field('attempts').textContent = `${attempted} / ${probes}`;
    field('accepted').textContent = `${accepted} / ${probes}`;
    const secondPass = extra === null ? '' : `A second pass cost a median of ${startupTime(extra)} when run. `;
    const comparison = saved >= 0 ? 'less than' : 'more than';
    field('cost').textContent = `${secondPass}The confirmation rule took a median of ${startupTime(Math.abs(saved))} ${comparison} eleven samples in paired requests.`;
    const rows = [
      ['Fastest picks', ({ hits }) => `${hits} / ${total}`],
      ['Worst extra GPU time', ({ worst }) => percent.format(worst)],
      ['Matching sessions', ({ agreed }) => `${agreed} / ${sessions}`],
      ['Median wall time', ({ wall }) => `${Math.round(wall)}\u00a0ms`],
    ];
    field('rows').replaceChildren(...rows.map(([label, value]) => {
      const row = element('tr');
      const title = element('th', label);
      title.scope = 'row';
      row.append(title, ...summary.map(method => element('td', value(method))));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showTargetCalibration() {
  const datasets = summarizeTargetCalibration(await loadReports('calibration-target-data.json'));
  const field = name => el(`calibration-target-${name}`);
  const adapter = field('adapter');
  const method = field('method');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const [id, label] of targetTransferMethods) method.add(new Option(label, id));
  method.value = 'confirmed';
  const compactSteps = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });
  const fullSteps = new Intl.NumberFormat('en');
  const update = () => {
    const { grids, comparisons, localHits, total } = datasets[adapter.selectedIndex];
    const { hits, faster, slower, separated, minSteps } = comparisons[method.value];
    field('transfer').textContent = `${hits} / ${total}`;
    field('hits').textContent = `${localHits} / ${total}`;
    const payback = minSteps === null ? '' : ` Shortest estimated payback ${fullSteps.format(minSteps)} steps.`;
    field('savings').textContent = `The target choice was faster in ${faster} cases and slower in ${slower}. Of the faster cases, ${separated} had non-overlapping reference timing ranges.${payback}`;
    field('rows').replaceChildren(...grids.map(grid => {
      const { hits, faster, medianSteps } = grid.comparisons[method.value];
      const row = element('tr');
      const title = element('th', `${grid.edge}³`);
      title.scope = 'row';
      const probe = element('td');
      probe.append(element('strong', startupTime(grid.wall)), element('small', `${grid.localHits}/${grid.total} fastest · transfer ${hits}/${grid.total}`));
      const steps = element('td');
      const estimate = element('strong', medianSteps === null ? '—' : compactSteps.format(medianSteps));
      if (medianSteps !== null) estimate.title = `${fullSteps.format(medianSteps)} steps`;
      steps.append(estimate, element('small', `${faster}/${grid.total} faster`));
      row.append(title, probe, steps);
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  method.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showSnapshots() {
  const datasets = summarizeSnapshots(await loadReports('calibration-snapshot-data.json'));
  const field = name => el(`calibration-snapshot-${name}`);
  const adapter = field('adapter');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 });
  const full = new Intl.NumberFormat('en');
  const update = () => {
    const { grids, results, total, agreement, transferHits, savedMs } = datasets[adapter.selectedIndex];
    for (const method of ['scalar', 'resident']) field(method).textContent = `${results[method].hits} / ${total}`;
    const relation = savedMs >= 0 ? 'less' : 'more';
    field('savings').textContent = `The snapshot took a median of ${startupTime(Math.abs(savedMs))} ${relation} in paired requests. The two probes chose the same path in ${agreement} of ${total} cases. Confirmed transfer found the fastest path in ${transferHits} of ${total}.`;
    field('rows').replaceChildren(...grids.map(grid => {
      const row = element('tr');
      const title = element('th', `${grid.edge}³`);
      title.scope = 'row';
      row.append(title, ...['scalar', 'resident'].map(method => {
        const { wall, hits, medianSteps, faster } = grid.results[method];
        const cell = element('td');
        cell.append(element('strong', startupTime(wall)), element('small', `${hits}/${grid.total} fastest`));
        if (medianSteps !== null) {
          const estimate = element('small', `${compact.format(medianSteps)} steps · ${faster}/${grid.total} faster`);
          estimate.title = `${full.format(medianSteps)} steps`;
          cell.append(estimate);
        }
        return cell;
      }));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showPlaybackCalibration() {
  const datasets = summarizePlaybackCalibration(await loadReports('calibration-playback-data.json'));
  const field = name => el(`calibration-playback-${name}`);
  const adapter = field('adapter');
  const grid = field('grid');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const { edge } of datasets[0].grids) grid.add(new Option(`${edge}³`, edge));
  grid.value = '48';
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 2 });
  const update = () => {
    const { later, checkpoints } = datasets[adapter.selectedIndex].grids[grid.selectedIndex];
    for (const method of ['early', 'local']) field(method).textContent = `${later.methods[method].hits} / ${later.total}`;
    field('summary').textContent = `The reference winner differed from step 0 in ${later.changed} of ${later.total} later cases. Direct was fastest in ${later.methods.direct.hits} of ${later.total}.`;
    field('rows').replaceChildren(...checkpoints.map(({ step, solid, wall, total, methods }) => {
      const row = element('tr');
      const title = element('th', String(step));
      title.scope = 'row';
      title.append(element('small', `${percent.format(solid)} solid`));
      row.append(title, ...['early', 'local'].map(method => {
        const { hits, worst } = methods[method];
        const cell = element('td');
        cell.append(element('strong', `${hits}/${total} fastest`));
        if (worst > 0) cell.append(element('small', `Worst extra GPU time ${percent.format(worst)}`));
        if (method === 'local') cell.append(element('small', `${startupTime(wall)} median probe`));
        return cell;
      }));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  grid.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEndToEndPlayback() {
  const datasets = summarizeEndToEndPlayback(await loadReports('calibration-end-to-end-data.json'));
  const field = name => el(`calibration-end-to-end-${name}`);
  const adapter = field('adapter');
  const phase = field('phase');
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const duration = ms => ms === 0 ? '0 ms' : startupTime(ms);
  const update = () => {
    const { grids, comparison, total } = datasets[adapter.selectedIndex];
    for (const policy of ['seed', 'retune']) {
      const { extra } = comparison[policy];
      field(policy).textContent = `${extra < 0 ? '−' : '+'}${duration(Math.abs(extra))}`;
    }
    const identical = comparison.seed.identical + comparison.retune.identical;
    const maxError = Math.max(comparison.seed.maxError, comparison.retune.maxError);
    const error = maxError > 0 ? ` Largest field difference ${maxError.toExponential(2)}.` : '';
    field('fields').textContent = `The final field matched direct playback byte for byte in ${identical} of ${2 * total} calibrated runs.${error}`;
    field('rows').replaceChildren(...grids.map(({ edge, timings }) => {
      const row = element('tr');
      const title = element('th', `${edge}³`);
      title.scope = 'row';
      row.append(title, ...endToEndPolicies.map(([policy]) => {
        const { min, median, max } = timings[policy][phase.value];
        const cell = element('td');
        cell.append(element('strong', duration(median)));
        if (min !== max) cell.append(element('small', `${duration(min)} to ${duration(max)}`));
        return cell;
      }));
      return row;
    }));
  };
  adapter.addEventListener('change', update);
  phase.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showCalibrationReuse() {
  const datasets = summarizeCalibrationReuse(await loadReports('calibration-reuse-data.json'));
  const field = name => el(`calibration-reuse-${name}`);
  const adapter = field('adapter');
  const grid = field('grid');
  const slider = field('cycle');
  const duration = ms => ms === 0 ? '0 ms' : startupTime(ms);
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const { edge } of datasets[0].grids) grid.add(new Option(`${edge}³`, edge));
  slider.max = reuseCycleCount;
  slider.value = reuseCycleCount;
  const selected = () => datasets[adapter.selectedIndex].grids[grid.selectedIndex];
  const updateTotals = () => {
    const { totals } = selected();
    const { cycle, direct, cached, extra } = totals[slider.valueAsNumber];
    const final = totals.at(-1);
    field('count').textContent = `${cycle} / ${reuseCycleCount}`;
    for (const [policy, wall] of [['direct', direct], ['cached', cached]]) {
      field(policy).textContent = duration(wall);
      const meter = field(`${policy}-meter`);
      meter.max = Math.max(final.direct, final.cached);
      meter.value = wall;
    }
    const difference = extra === 0 ? 'equal to direct' : `${duration(Math.abs(extra))} ${extra < 0 ? 'ahead of' : 'behind'} direct`;
    field('difference').textContent = `Cached playback is ${difference} by median paired wall time.`;
  };
  const update = () => {
    const { calibration, paths, sustainedPayback, identical, comparisons, maxError } = selected();
    const picks = [...new Set(paths)].map(path => `${path} × ${paths.filter(pick => pick === path).length}`);
    field('payback').textContent = `The seed probe took a median of ${duration(calibration)} and picked ${picks.join(', ')}. ${reusePaybackNote(sustainedPayback)}`;
    const error = maxError > 0 ? ` Largest field difference ${maxError.toExponential(2)}.` : '';
    field('fields').textContent = `${identical} of ${comparisons} final fields matched direct byte for byte.${error}`;
    updateTotals();
  };
  adapter.addEventListener('change', update);
  grid.addEventListener('change', update);
  slider.addEventListener('input', updateTotals);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

function reusePaybackNote(sustainedPayback) {
  const paid = sustainedPayback.filter(cycle => cycle !== null);
  if (!paid.length) return `No observed payback by reset ${reuseCycleCount}.`;
  const first = Math.min(...paid);
  const last = Math.max(...paid);
  const when = first === last ? `reset ${first}` : `resets ${first}–${last}`;
  return `Sustained payback at ${when} in ${paid.length} of ${sustainedPayback.length} sessions.`;
}

async function showRecipeReuse() {
  const datasets = summarizeRecipeReuse(await loadReports('calibration-recipe-reuse-data.json'));
  const field = name => el(`calibration-recipe-reuse-${name}`);
  const adapter = field('adapter');
  const change = ms => ms === 0 ? '0 ms' : `${ms < 0 ? '−' : '+'}${startupTime(Math.abs(ms))}`;
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const update = () => {
    const { totals, calibration, paths, sustainedPayback, recipes, identical, comparisons, maxError } = datasets[adapter.selectedIndex];
    const { direct, cached, extra } = totals.at(-1);
    field('direct').textContent = startupTime(direct);
    field('cached').textContent = startupTime(cached);
    const dispatch = paths.every(path => path === paths[0]) ? ` picked ${paths[0]} in every session and` : '';
    field('payback').textContent = `The probe${dispatch} took a median of ${startupTime(calibration)}. The median paired change across 40 resets was ${change(extra)}. ${reusePaybackNote(sustainedPayback)}`;
    field('rows').replaceChildren(...recipes.map(recipe => {
      const row = element('tr');
      const label = element('th');
      label.scope = 'row';
      const supply = recipe.id.endsWith('-low') ? 'Lower supply' : 'Higher supply';
      label.append(element('strong', `${recipe.rotation_degrees}° · ${supply}`),
        element('small', recipe.initial_dissolved_levels.map(level => level.toFixed(2)).join(' / ')));
      const timing = element('td');
      if (recipe.extra !== 0) timing.dataset.direction = recipe.extra < 0 ? 'faster' : 'slower';
      timing.append(element('strong', change(recipe.extra)));
      row.append(label, timing, element('td', `${recipe.faster} of ${recipe.comparisons}`));
      return row;
    }));
    const error = maxError > 0 ? ` Largest field difference ${maxError.toExponential(2)}.` : '';
    field('fields').textContent = `${identical} of ${comparisons} final fields matched direct byte for byte.${error}`;
  };
  adapter.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showLiveDispatch() {
  const datasets = summarizeLiveDispatch(await loadReports('live-dispatch-data.json'));
  const field = name => el(`live-dispatch-${name}`);
  const adapter = field('adapter');
  const metric = field('metric');
  const labels = { direct: 'Direct', tiled: 'Tiled' };
  const units = { throughput: 'steps/s', frameP95: 'ms', growthFrameP95: 'ms', sliceP95: 'ms', inputs: 'inputs' };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const update = () => {
    const { cases, metrics } = datasets[adapter.selectedIndex];
    const key = metric.value;
    const unit = units[key];
    const digits = 1;
    const maximum = Math.max(...datasets.flatMap(({ cases }) => cases.flatMap(run => liveDispatchPaths.map(path => run[path][key]))));
    const axisMax = key === 'inputs' ? 72 : Math.max(4, Math.ceil(maximum / 4) * 4);
    timingBars(field('chart'), liveDispatchPaths.map((path, index) => ({
      label: labels[path], series: index ? 'study-fused' : 'study-separate',
      timing: timingRange(cases.map(run => run[path][key])),
    })), { axisMax, unit, digits });
    const delta = metrics[key].delta;
    const sign = delta === 0 ? '' : delta < 0 ? '−' : '+';
    field('delta').textContent = `The median paired change with tiling was ${sign}${Math.abs(delta).toFixed(digits)} ${unit}.`;
    field('fields').textContent = `All ${cases.length * liveDispatchPaths.length} final fields matched a direct reference at the same ending step.`;
  };
  adapter.addEventListener('change', update);
  metric.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showLiveDispatchSweep() {
  const datasets = summarizeLiveDispatchSweep(await loadReports('live-dispatch-sweep-data.json'));
  const field = name => el(`live-dispatch-sweep-${name}`);
  const adapter = field('adapter');
  const metric = field('metric');
  const conditions = { paced: '40 ms gap', faster: '24 ms gap', 'every-frame': '0 ms gap', larger: 'Larger canvas' };
  const paths = { direct: 'Direct', tiled: 'Tiled' };
  const units = { throughput: 'steps/s', growthFrameP95: 'ms', sliceP95: 'ms', inputs: 'inputs', busyPercent: '%', missedPercent: '%' };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const update = () => {
    const { conditions: selected } = datasets[adapter.selectedIndex];
    const key = metric.value;
    const unit = units[key];
    const maximum = Math.max(...datasets.flatMap(({ conditions }) =>
      conditions.flatMap(({ cases }) => cases.flatMap(run => liveDispatchPaths.map(path => run[path][key])))
    ));
    const axisMax = key === 'inputs' ? 72 : key === 'busyPercent' ? 100 : Math.max(4, Math.ceil(maximum / 4) * 4);
    chartRows(field('chart'), selected.map(({ id, cases }) => ({
      label: conditions[id],
      measurements: liveDispatchPaths.map(path => ({ label: paths[path], ...timingRange(cases.map(run => run[path][key])) })),
    })), { axisMax, unit, digits: 1 });
    const changeAt = id => {
      const delta = selected.find(condition => condition.id === id).metrics[key].delta;
      const sign = delta === 0 ? '' : delta < 0 ? '−' : '+';
      const deltaUnit = unit === '%' ? 'percentage points' : unit;
      return `${sign}${Math.abs(delta).toFixed(1)} ${deltaUnit}`;
    };
    field('delta').textContent = `At the fastest cadence, the median paired change with tiling was ${changeAt('every-frame')} at 720 × 504 and ${changeAt('larger')} at 1080 × 756.`;
  };
  adapter.addEventListener('change', update);
  metric.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showChamberPlayback() {
  const datasets = summarizeChamberPlayback(await loadReports('chamber-playback-data.json'));
  const field = name => el(`chamber-playback-study-${name}`);
  const adapter = field('adapter');
  const metric = field('metric');
  const modes = Object.entries(chamberPlaybackModes);
  const series = ['study-control', 'study-separate', 'study-fused'];
  const units = { throughput: 'steps/s', sliceP95: 'ms', inputs: 'inputs', growthFrameP95: 'ms', animationHz: 'Hz', growthCallbackPercent: '%' };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  const update = () => {
    const key = metric.value;
    const { cases } = datasets[adapter.selectedIndex];
    const maximum = Math.max(...datasets.flatMap(dataset => dataset.cases.flatMap(run => modes.map(([mode]) => run[mode][key]))));
    const axisMax = key === 'inputs' ? 72 : key === 'growthCallbackPercent' ? 100 : Math.max(4, Math.ceil(maximum / 4) * 4);
    timingBars(field('chart'), modes.map(([mode, { label }], index) => ({
      label, series: series[index], timing: timingRange(cases.map(run => run[mode][key])),
    })), { axisMax, unit: units[key], digits: 1 });
  };
  adapter.addEventListener('change', update);
  metric.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showChamberPlaybackSizes() {
  const datasets = summarizeChamberPlaybackSizes(await loadReports('chamber-playback-sizes-data.json'));
  const field = name => el(`chamber-playback-sizes-${name}`);
  const adapter = field('adapter');
  const path = field('path');
  const metric = field('metric');
  const sizes = chamberPlaybackSizes.map(({ id, viewport_px }) => ({ id, label: viewport_px.join(' × ') }));
  const units = { throughput: 'steps/s', inputs: 'inputs', matchedP95: 'ms', growthFrameP95: 'ms', animationHz: 'Hz', growthCallbackPercent: '%' };
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const id of chamberFastModes) path.add(new Option(chamberPlaybackModes[id].label, id));
  const update = () => {
    const { sessions } = datasets[adapter.selectedIndex].paths[path.selectedIndex];
    const key = metric.value;
    const matched = sessions.filter(run => run.small[key] !== null);
    const unit = units[key];
    const chart = field('chart');
    if (matched.length) {
      const maximum = Math.max(...datasets.flatMap(dataset => dataset.paths.flatMap(({ sessions }) =>
        sessions.flatMap(run => sizes.map(({ id }) => run[id][key] ?? 0))
      )));
      const axisMax = key === 'inputs' ? 72 : unit === '%' ? 100 : Math.max(4, Math.ceil(maximum / 4) * 4);
      timingBars(chart, sizes.map(({ id, label }, index) => ({
        label, series: index ? 'study-fused' : 'study-separate',
        timing: timingRange(matched.map(run => run[id][key])),
      })), { axisMax, unit, digits: 1 });
      const { median } = timingRange(matched.map(({ small, large }) => large[key] - small[key]));
      const value = Math.abs(median).toFixed(1);
      const sign = Number(value) === 0 ? '' : median < 0 ? '−' : '+';
      field('change').textContent = `The median paired change from 720 × 504 to 960 × 672 was ${sign}${value} ${unit === '%' ? 'percentage points' : unit}.`;
    } else {
      chart.replaceChildren();
      field('change').textContent = 'No slice requests finished at both sizes.';
    }
    for (const key of ['both', 'smallOnly', 'largeOnly', 'neither']) {
      field(key).textContent = sessions.reduce((total, { matched }) => total + matched.counts[key], 0);
    }
  };
  for (const select of [adapter, path, metric]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showChamberPassTiming() {
  const datasets = summarizeChamberPasses(await loadReports('chamber-pass-timing-data.json'));
  const field = name => el(`chamber-pass-timing-${name}`);
  const adapter = field('adapter');
  const path = field('path');
  const sizes = chamberPlaybackSizes.map(({ id, viewport_px }) => ({ id, label: viewport_px.join(' × ') }));
  const metrics = [['growth_ms', 'Growth pass'], ['render_ms', 'Cutaway render']];
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  path.add(new Option('Direct', chamberFastModes[0]));
  path.add(new Option('Tiled', chamberFastModes[1]));
  const update = () => {
    const { sessions } = datasets[adapter.selectedIndex];
    const rows = metrics.map(([key, label]) => ({
      label,
      measurements: sizes.map(({ id, label: size }) => ({
        label: `${label} at ${size}`,
        ...timingRange(sessions.map(run => run[path.value][key][id])),
      })),
    }));
    const maximum = Math.max(...sessions.flatMap(run => chamberFastModes.flatMap(mode =>
      metrics.flatMap(([key]) => sizes.map(({ id }) => run[mode][key][id]))
    )));
    const axisMax = maximum <= 0.25 ? 0.25 : Math.ceil(maximum);
    chartRows(field('chart'), rows, { axisMax, unit: 'ms', digits: axisMax < 1 ? 3 : 2 });
    const [growth, render] = metrics.map(([key]) =>
      signed.format(timingRange(sessions.map(run => run[path.value][key].paired)).median)
    );
    field('change').textContent = `From 720 × 504 to 960 × 672, the median paired change was ${growth} ms for growth and ${render} ms for rendering.`;
  };
  for (const select of [adapter, path]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEmptySpaceComparison() {
  const datasets = summarizeEmptySpaceStudy(await loadReports('empty-space-benchmark-data.json'));
  const field = name => el(`empty-space-comparison-${name}`);
  const adapter = field('adapter');
  const size = field('size');
  const passes = [
    ['baseline_ms', 'Original draw', 'study-control'],
    ['skip_render_ms', 'Draw with skipping', 'study-separate'],
    ['skip_total_ms', 'Build map and draw', 'study-fused'],
  ];
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const { id, label } of datasets) adapter.add(new Option(label, id));
  for (const { id, viewport_px } of chamberPlaybackSizes) size.add(new Option(viewport_px.join(' × '), id));
  size.value = 'large';
  const update = () => {
    const { sessions } = datasets[adapter.selectedIndex];
    const rows = sessions.map(run => run[size.value]);
    const maximum = Math.max(...sessions.flatMap(run => chamberPlaybackSizes.flatMap(({ id }) =>
      passes.map(([key]) => run[id][key])
    )));
    const axisMax = maximum <= 0.25 ? 0.25 : Math.ceil(maximum);
    timingBars(field('chart'), passes.map(([key, label, series]) => ({
      label, series, timing: timingRange(rows.map(row => row[key])),
    })), { axisMax, unit: 'ms', digits: axisMax < 1 ? 3 : 2 });
    const { median: build } = timingRange(rows.map(row => row.blocks_ms));
    const { median: delta } = timingRange(rows.map(row => row.paired_ms));
    field('change').textContent = `Building the map took ${build.toFixed(3)} ms. The median paired change for the full path was ${signed.format(delta)} ms.`;
    const count = key => rows.reduce((sum, row) => sum + row[key], 0);
    const changed = count('changed_pixels');
    const checked = count('compared_pixels').toLocaleString('en');
    field('pixels').textContent = changed === 0
      ? `All ${checked} checked RGBA pixels matched byte for byte.`
      : `${changed.toLocaleString('en')} of ${checked} checked pixels changed. The largest byte difference was ${Math.max(...rows.map(row => row.max_byte_error))}.`;
  };
  for (const select of [adapter, size]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEmptySpaceReuse() {
  const sessions = summarizeEmptySpaceReuse(await loadReports('empty-space-reuse-data.json'));
  const field = name => el(`empty-space-reuse-${name}`);
  const condition = field('condition');
  const count = field('count');
  const labels = { slice: 'Slice changes', orbit: 'Camera orbit' };
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const { id, viewport_px } of chamberPlaybackSizes) {
    for (const input of emptySpaceReuseInputs) {
      condition.add(new Option(`${viewport_px.join(' × ')} · ${labels[input]}`, `${id}/${input}`));
    }
  }
  condition.value = 'large/slice';
  count.max = emptySpaceReuseCount;
  const update = () => {
    const redraw = count.valueAsNumber;
    const rows = sessions.map(run => run[condition.value]);
    const at = rows.map(({ totals }) => totals[redraw]);
    const axisMax = Math.max(4, Math.ceil(Math.max(...at.flatMap(({ direct, cached }) => [direct, cached])) / 4) * 4);
    timingBars(field('chart'), [
      { label: 'Original', series: 'study-control', timing: timingRange(at.map(row => row.direct)) },
      { label: 'Cached map', series: 'study-fused', timing: timingRange(at.map(row => row.cached)) },
    ], { axisMax, unit: 'ms', digits: 2 });
    field('count-label').textContent = redraw;
    const change = signed.format(timingRange(at.map(row => row.extra)).median);
    field('change').textContent = `At redraw ${redraw}, the median paired change was ${change} ms.`;
    const paid = rows.map(row => row.sustainedPayback).filter(value => value !== null);
    if (paid.length) {
      const [min, max] = [Math.min(...paid), Math.max(...paid)];
      const when = min === max ? `redraw ${min}` : `redraws ${min}–${max}`;
      field('payback').textContent = `Sustained payback at ${when} in ${paid.length} of ${rows.length} sessions.`;
    } else {
      field('payback').textContent = `The original path finished ahead in all ${rows.length} sessions.`;
    }
  };
  condition.addEventListener('change', update);
  count.addEventListener('input', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEmptySpaceStages() {
  const sessions = summarizeEmptySpaceStages(await loadReports('empty-space-stages-data.json'));
  const field = name => el(`empty-space-stages-${name}`);
  const step = field('step');
  const order = field('order');
  const passes = [
    ['original_ms', 'Original draw', 'study-control'],
    ['fresh_ms', 'Fresh map draw', 'study-separate'],
    ['reused_ms', 'Reused map draw', 'study-fused'],
    ['build_draw_ms', 'Build map and draw', 'study-control'],
  ];
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const value of emptySpaceStages) step.add(new Option(value === 0 ? 'Seeds' : `Step ${value}`, value));
  step.value = '240';
  const update = () => {
    const rows = sessions.map(run => stageDrawTimings(run[step.value], order.value));
    const axisMax = Math.max(1, Math.ceil(Math.max(...rows.flatMap(row => passes.map(([key]) => row[key])))));
    timingBars(field('chart'), passes.map(([key, label, series]) => ({
      label, series, timing: timingRange(rows.map(row => row[key])),
    })), { axisMax, unit: 'ms', digits: 3 });
    const change = key => signed.format(timingRange(rows.map(row => row[key])).median);
    field('change').textContent = `The median paired change from the original was ${change('fresh_change_ms')} ms for the fresh draw and ${change('reuse_change_ms')} ms for the reused draw. Building the map and drawing changed the time by ${change('build_draw_change_ms')} ms.`;
    field('control').textContent = `Fresh minus reused draw time was ${change('fresh_minus_reuse_ms')} ms. The corresponding difference between their original draws was ${change('original_pair_change_ms')} ms.`;
  };
  for (const select of [step, order]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEarlyEmptySpace() {
  const rows = summarizeEarlyEmptySpace(await loadReports('empty-space-early-data.json'));
  const field = name => el(`empty-space-early-${name}`);
  const view = field('view');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const { slice, camera } of earlyEmptySpaceWorkload.views) {
    const angle = camera === earlyEmptySpaceWorkload.camera
      ? 'Fixed camera'
      : `${Math.round(camera.yaw * 180 / Math.PI)}° yaw`;
    view.add(new Option(`${slice}% slice · ${angle}`));
  }
  view.selectedIndex = 3;
  const update = () => {
    field('table').replaceChildren(...rows.map(({ step, views }) => {
      const { median, min, max } = views[view.selectedIndex];
      const row = element('tr');
      const title = element('th', String(step));
      title.scope = 'row';
      const value = element('td');
      value.dataset.direction = median < 0 ? 'faster' : 'slower';
      value.append(element('strong', signed.format(median)));
      row.append(title, value, element('td', `${signed.format(min)} to ${signed.format(max)}`));
      return row;
    }));
  };
  view.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEmptySpaceLive() {
  const cohorts = summarizeEmptySpaceLive(await loadReports('empty-space-live-data.json'));
  const field = name => el(`empty-space-live-${name}`);
  const metric = field('metric');
  const warmup = field('warmup');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  const update = () => {
    const { sessions } = cohorts[warmup.selectedIndex];
    const key = metric.value;
    const rows = sessions.map(({ timings }) => [timings.original[key], timings['skip-early'][key]])
      .filter(pair => pair.every(Number.isFinite));
    const unit = key === 'throughput' ? 'steps/s' : 'ms';
    if (rows.length) {
      const axisMax = Math.max(4, Math.ceil(Math.max(...rows.flat()) / 4) * 4);
      timingBars(field('chart'), ['Original draw', 'Early skipping'].map((label, index) => ({
        label, series: index ? 'study-fused' : 'study-control',
        timing: timingRange(rows.map(pair => pair[index])),
      })), { axisMax, unit, digits: 2 });
      const change = signed.format(timingRange(rows.map(([before, after]) => after - before)).median);
      field('change').textContent = `The median paired change with early skipping was ${change} ${unit}.`;
    } else {
      field('chart').replaceChildren();
      field('change').textContent = 'Both runs must complete the same request to compare slice response.';
    }
    const wins = first => sessions.filter(({ timings, skippingFirst }) =>
      first === skippingFirst && timings['skip-early'].throughMs < timings.original.throughMs
    ).length;
    field('order').textContent = `Skipping reached step 72 sooner in ${wins(true)} sessions when it ran first and ${wins(false)} when it ran second, out of three sessions in each order.`;
    const matched = sessions.reduce((count, run) => count + run.jointInputs, 0);
    field('matches').textContent = `${matched} slice requests completed in both runs across ${sessions.length} sessions.`;
    const preparation = timingRange(sessions.map(run => run.preparationMs)).median;
    field('preparation').textContent = `Preparing the skipping pipeline took a median of ${preparation.toFixed(0)} ms before measured playback.`;
  };
  for (const select of [metric, warmup]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showEmptySpaceFixed() {
  const sessions = summarizeEmptySpaceFixed(await loadReports('empty-space-fixed-data.json'));
  const field = name => el(`empty-space-fixed-${name}`);
  const metric = field('metric');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  const pairs = key => sessions.map(({ timings }) => [timings.original[key], timings['skip-early'][key]])
    .filter(row => row.every(Number.isFinite));
  const pairedChange = rows => signed.format(timingRange(rows.map(([before, after]) => after - before)).median);
  const update = () => {
    const key = metric.value;
    const rows = pairs(key);
    const unit = key === 'throughput' ? 'steps/s' : key === 'earlyUnfilledSlots' ? 'slots' : 'ms';
    if (rows.length) {
      const axisMax = Math.max(4, Math.ceil(Math.max(...rows.flat()) / 4) * 4);
      timingBars(field('chart'), ['Original draw', 'Early skipping'].map((label, index) => ({
        label, series: index ? 'study-fused' : 'study-control',
        timing: timingRange(rows.map(row => row[index])),
      })), { axisMax, unit, digits: unit === 'slots' ? 1 : 2 });
      field('change').textContent = `The median paired change with early skipping was ${pairedChange(rows)} ${unit}.`;
    } else {
      field('chart').replaceChildren();
      field('change').textContent = 'Slice response uses requests completed in both runs.';
    }
  };
  metric.addEventListener('change', update);
  update();
  field('context').textContent = `The first cutaway changed by ${pairedChange(pairs('startupMs'))} ms. Warmed replay time to step 72 changed by ${pairedChange(pairs('throughMs'))} ms.`;
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showViewReads() {
  const [adapters, indexedAdapters] = (await Promise.all(
    ['view-reads-data.json', 'view-reads-indexed-data.json'].map(loadReports),
  )).map(summarizeViewReads);
  const field = name => el(`view-reads-${name}`);
  const adapter = field('adapter');
  const step = field('step');
  const modes = [...viewReadModes, ...indexedViewReadModes];
  const labels = { nearest: 'Nearest cache', trilinear: 'Clamped corners', indexed: 'Shared offsets' };
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 3 });
  for (const { id, label } of adapters) adapter.add(new Option(label, id));
  for (const value of viewReadSteps) step.add(new Option(value === 0 ? 'Seeds' : `Step ${value}`, value));
  step.value = '96';
  const update = () => {
    const { sessions } = adapters[adapter.selectedIndex];
    const indexed = indexedAdapters.find(({ id }) => id === adapter.value).sessions;
    const paired = mode => (mode === 'indexed' ? indexed : sessions).map(run => run[mode + '/' + step.value]);
    const rows = modes.map(mode => ({
      label: labels[mode],
      measurements: ['original_ms', 'candidate_ms'].map((key, index) => ({
        label: `${index === 0 ? 'Original' : 'Changed reads'} in the ${labels[mode]} comparison`,
        ...timingRange(paired(mode).map(row => row[key])),
      })),
    }));
    const max = Math.max(...rows.flatMap(row => row.measurements.map(timing => timing.max)));
    chartRows(field('chart'), rows, { axisMax: max <= 0.25 ? 0.25 : Math.ceil(max), unit: 'ms', digits: 3 });
    const delta = mode => signed.format(timingRange(paired(mode).map(row => row.paired_ms)).median);
    field('change').textContent = `The paired draw changes were ${delta('nearest')} ms for the nearest cache, ${delta('trilinear')} ms for clamped corners, and ${delta('indexed')} ms for shared offsets.`;
    const checks = modes.flatMap(paired);
    const checked = checks.reduce((sum, row) => sum + row.compared_pixels, 0).toLocaleString('en');
    const changed = checks.reduce((sum, row) => sum + row.changed_pixels, 0);
    field('pixels').textContent = changed === 0
      ? `All ${checked} checked RGBA pixels matched byte for byte.`
      : `${changed.toLocaleString('en')} of ${checked} checked pixels changed.`;
  };
  for (const select of [adapter, step]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showViewReadsLive(id, labels, summarize = summarizeViewReadReplay) {
  const adapters = summarize(await loadReports(`${id}-data.json`));
  const field = name => el(`${id}-${name}`);
  const adapter = field('adapter');
  const metric = field('metric');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  for (const { id, label } of adapters) adapter?.add(new Option(label, id));
  const update = () => {
    const { sessions, mode } = adapters[adapter?.selectedIndex ?? 0];
    const key = metric.value;
    const pairs = sessions.map(({ timings }) => [timings.original[key], timings[mode][key]])
      .filter(row => row.every(Number.isFinite));
    const unit = { throughput: 'steps/s', inputs: 'requests' }[key] ?? 'ms';
    if (pairs.length) {
      const axisMax = Math.max(4, Math.ceil(Math.max(...pairs.flat()) / 4) * 4);
      timingBars(field('chart'), labels.map((label, index) => ({
        label, series: index ? 'study-fused' : 'study-control',
        timing: timingRange(pairs.map(pair => pair[index])),
      })), { axisMax, unit, digits: 2 });
      field('change').textContent = `The median paired change was ${signed.format(timingRange(pairs.map(([before, after]) => after - before)).median)} ${unit}.`;
    } else {
      field('chart').replaceChildren();
      field('change').textContent = 'Slice response uses requests completed in both runs.';
    }
    const matched = sessions.reduce((sum, row) => sum + row.jointInputs, 0);
    field('matches').textContent = `${matched} slice requests completed in both runs across ${sessions.length} sessions.`;
  };
  for (const select of [adapter, metric]) select?.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showOriginalOrderControl() {
  const id = 'refinement-order-control';
  const prior = await loadReports('refinement-cache-mature-data.json');
  const { sessions } = summarizeMatureRefinementReplay(prior).find(adapter => adapter.id === 'radeon');
  const { repeats } = prior.adapters.find(adapter => adapter.id === 'radeon');
  await showViewReadsLive(id, ['First run', 'Second run'], summarizeOriginalOrderReplay);
  const metric = el(`${id}-metric`);
  const output = el(`${id}-prior`);
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  const update = () => {
    const key = metric.value;
    const paired = sessions.flatMap(({ timings }, index) => {
      const [first, second] = repeats[index].measurements.map(row => timings[row.path][key]);
      return Number.isFinite(first) && Number.isFinite(second) ? [second - first] : [];
    });
    const unit = { throughput: 'steps/s', inputs: 'requests' }[key] ?? 'ms';
    output.textContent = paired.length
      ? `In the earlier cache comparison, the median change from first to second was ${signed.format(timingRange(paired).median)} ${unit}.`
      : '';
  };
  metric.addEventListener('change', update);
  update();
}

async function showRefinementCampaign(id, summarize) {
  const field = name => el(`${id}-${name}`);
  const blocks = summarize(await loadReports(`${id}-data.json`));
  const metric = field('metric');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  const update = () => {
    const key = metric.value;
    const rows = blocks.map(block => {
      const row = element('tr');
      const heading = element('th', String(block.repeat));
      heading.scope = 'row';
      heading.append(element('small', block.controlFirst ? 'Control first' : 'Comparison first'));
      const { control, cache } = block.differences[key];
      row.append(heading, element('td', block.cacheFirst ? 'First' : 'Second'),
        ...[control, cache].map(value => element('td', value === null ? '—' : signed.format(value))));
      return row;
    });
    field('rows').replaceChildren(...rows);
    const median = (side) => {
      const values = blocks.map(block => block.differences[key][side]).filter(Number.isFinite);
      return values.length ? signed.format(timingRange(values).median) : '—';
    };
    const unit = { throughput: 'steps/s', inputs: 'requests' }[key] ?? 'ms';
    field('control').textContent = median('control');
    field('cache').textContent = median('cache');
    field('unit').textContent = unit;
    field('matches').textContent = `${blocks.reduce((sum, row) => sum + row.sharedInputs, 0)} slice requests completed in all four runs of their block.`;
  };
  metric.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showRefinementProcesses() {
  const field = name => el(`refinement-processes-${name}`);
  const blocks = summarizeRefinementProcesses(await loadReports('refinement-processes-data.json'));
  const metric = field('metric');
  const comparison = field('comparison');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 2 });
  const format = value => value === null ? '—' : signed.format(value);
  const descriptions = {
    order: 'The second run minus the first with the original shader in both runs.',
    cache: 'The refinement cache minus the original renderer.',
    adjusted: 'The cache change minus the same-shader change measured in the same run positions.',
  };
  const update = () => {
    const key = metric.value;
    const series = blocks.map(({ results }) => {
      const shared = results.shared[key][comparison.value];
      const separate = results.separate[key][comparison.value];
      return [shared, separate, shared === null || separate === null ? null : separate - shared];
    });
    field('rows').replaceChildren(...blocks.map((block, index) => {
      const row = element('tr');
      const heading = element('th', String(block.repeat));
      heading.scope = 'row';
      heading.append(element('small', block.separateFirst ? 'Separate first' : 'Shared first'));
      row.append(heading, ...series[index].map(value => element('td', format(value))));
      return row;
    }));
    for (const [index, name] of ['shared', 'separate', 'difference'].entries()) {
      const values = series.map(row => row[index]).filter(Number.isFinite);
      field(name).textContent = format(values.length ? timingRange(values).median : null);
    }
    field('unit').textContent = { throughput: 'steps/s', inputs: 'requests' }[key] ?? 'ms';
    field('description').textContent = descriptions[comparison.value];
  };
  for (const select of [metric, comparison]) select.addEventListener('change', update);
  field('matches').textContent = `Slice response p95 uses ${blocks.reduce((sum, row) => sum + row.sharedInputs, 0)} requests completed by all eight runs in their respective repeats.`;
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showCameraBasis() {
  const variants = [
    { mode: 'camera-basis', label: 'Rust camera basis' },
    { mode: 'vertex-camera', label: 'Vertex camera basis' },
  ];
  const studies = await Promise.all(variants.map(async ({ mode }) =>
    summarizeViewReads(await loadReports(`${mode}-data.json`))
  ));
  const field = name => el(`camera-basis-${name}`);
  const adapter = field('adapter');
  const step = field('step');
  const variant = field('variant');
  const signed = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 4 });
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 3 });
  for (const { id, label } of studies[0]) adapter.add(new Option(label, id));
  for (const { mode, label } of variants) variant.add(new Option(label, mode));
  for (const value of viewReadSteps) step.add(new Option(value === 0 ? 'Seeds' : `Step ${value}`, value));
  step.value = '240';
  variant.value = 'vertex-camera';
  const update = () => {
    const { mode, label } = variants[variant.selectedIndex];
    const { sessions } = studies[variant.selectedIndex].find(({ id }) => id === adapter.value);
    const pairs = sessions.map(run => run[mode + '/' + step.value]);
    const rows = [
      { label: 'Original', series: 'study-control', timing: timingRange(pairs.map(row => row.original_ms)) },
      { label, series: 'study-fused', timing: timingRange(pairs.map(row => row.candidate_ms)) },
    ];
    const max = Math.max(...rows.map(({ timing }) => timing.max));
    timingBars(field('chart'), rows, { axisMax: Math.ceil(max * 4) / 4, unit: 'ms', digits: 4 });
    const delta = signed.format(timingRange(pairs.map(row => row.paired_ms)).median);
    field('change').textContent = `The median paired GPU draw time changed by ${delta} ms.`;
    const checked = pairs.reduce((sum, row) => sum + row.compared_pixels, 0);
    const changed = pairs.reduce((sum, row) => sum + row.changed_pixels, 0);
    const maxError = Math.max(...pairs.map(row => row.max_byte_error));
    field('pixels').textContent = changed === 0
      ? `All ${checked.toLocaleString('en')} pixel comparisons matched byte for byte.`
      : `${changed.toLocaleString('en')} of ${checked.toLocaleString('en')} pixel comparisons differed (${percent.format(changed / checked)}). The largest channel difference was ${maxError} of 255.`;
  };
  for (const select of [adapter, step, variant]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

function chamberViewLabel({ channel, slice, camera }, fixedCamera) {
  const yaw = Math.round(camera.yaw * 180 / Math.PI);
  const orbit = yaw === Math.round(fixedCamera.yaw * 180 / Math.PI) ? '' : ` · ${yaw}° yaw`;
  return channel === 0 ? 'Surface' : `${['', 'Halite', 'Calcite', 'Fluorite'][channel]} · ${slice}% slice${orbit}`;
}

async function showRayMarch() {
  const [archive, timings] = await Promise.all(
    ['trilinear-samples-data.json', 'vertex-camera-data.json'].map(loadReports)
  );
  const { format, schema_version, encoding, workload, scales, adapters } = archive;
  if (format !== 'pattern-engine-trilinear-samples' || schema_version !== 1 ||
      encoding !== trilinearEncoding || !adapters?.length ||
      rayMarchMetrics.some(({ id }) => !Number.isInteger(scales?.[id]) || scales[id] < 1 || scales[id] > 340)) {
    throw new Error('Invalid sample count archive.');
  }
  summarizeViewReads(timings);
  const matchedTimings = adapters.map(run => {
    validateRayMarchRun(run, workload);
    const timed = timings.adapters.find(row => row.id === run.id);
    if (!timed || run.measurements.some(row => row.start_sha256 !== timed.fields[row.step])) {
      throw new Error('The sample counts and draw times use different fields.');
    }
    return timed.repeats;
  });
  const [width, height] = workload.viewport_px;
  const field = name => el(`ray-march-${name}`);
  const adapter = field('adapter');
  const view = field('view');
  const step = field('step');
  const metric = field('metric');
  const stops = [[16, 21, 35], [56, 53, 124], [167, 55, 116], [237, 120, 68], [255, 229, 133]];
  const colors = scale => Array.from({ length: scale + 1 }, (_, count) => {
    const position = count / scale * (stops.length - 1);
    const low = Math.min(stops.length - 2, Math.floor(position));
    const mix = position - low;
    return [...stops[low].map((value, channel) => Math.round(value + mix * (stops[low + 1][channel] - value))), 255];
  });
  field('ramp').style.background = `linear-gradient(90deg, ${stops.map(rgb => `rgb(${rgb.join(',')})`).join(',')})`;
  const changePercent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
  const number = new Intl.NumberFormat('en');
  for (const { id, label } of rayMarchMetrics) metric.add(new Option(label, id));
  for (const { id, label } of adapters) adapter.add(new Option(label, id));
  for (const value of viewReadSteps.slice(1)) step.add(new Option(`Step ${value}`, value));
  for (const [index, settings] of workload.views.entries()) view.add(new Option(chamberViewLabel(settings, workload.camera), index));
  adapter.value = 'radeon';
  metric.value = 'trilinear';
  step.value = String(viewReadSteps.at(-1));
  view.selectedIndex = workload.views.findIndex(({ channel }) => channel === 0);
  const panels = ['seed', 'grown'].map(name => {
    const canvas = field(name);
    const probe = field(`${name}-probe`);
    const context = canvas.getContext('2d');
    canvas.width = width;
    canvas.height = height;
    const image = context.createImageData(width, height);
    let counts;
    canvas.addEventListener('pointermove', event => {
      if (!counts) return;
      const rect = canvas.getBoundingClientRect();
      const x = Math.max(0, Math.min(width - 1, Math.floor((event.clientX - rect.left) * width / rect.width)));
      const y = Math.max(0, Math.min(height - 1, Math.floor((event.clientY - rect.top) * height / rect.height)));
      probe.textContent = `Pixel (${x}, ${y}) · ${counts[y * width + x]} samples`;
    });
    canvas.addEventListener('pointerleave', () => { probe.textContent = ''; });
    return (samples, title, label, scale, palette) => {
      const stats = summarizeRayMarchCounts(samples, scale);
      counts = samples;
      for (let pixel = 0; pixel < counts.length; pixel++) image.data.set(palette[counts[pixel]], pixel * 4);
      context.putImageData(image, 0, 0);
      canvas.setAttribute('aria-label', `${title} ${label.toLowerCase()} heatmap for ${view.selectedOptions[0].textContent}`);
      field(`${name}-title`).textContent = title;
      field(`${name}-stats`).textContent = `${number.format(stats.total)} samples · p95 ${stats.p95} · max ${stats.max}`;
      probe.textContent = '';
    };
  });
  let requested = 0;
  const update = async () => {
    const token = ++requested;
    const { measurements } = adapters[adapter.selectedIndex];
    const selected = rayMarchMetrics[metric.selectedIndex];
    const scale = scales[selected.id];
    const viewIndex = view.selectedIndex;
    const stages = [measurements[0], measurements.find(row => row.step === Number(step.value))];
    const maps = await Promise.all(stages.map(stage =>
      decodeRayMarchBreakdown(stage.maps[viewIndex].counts, width * height, selected)
    ));
    if (token !== requested) return;
    const palette = colors(scale);
    maps.forEach(({ counts }, index) =>
      panels[index](counts, index === 0 ? 'Seeds' : `Step ${stages[index].step}`, selected.label, scale, palette)
    );
    field('ticks').replaceChildren(...(scale % 4 === 0 ? [0, scale / 4, scale / 2, scale * 3 / 4, scale] : [0, scale])
      .map(value => element('span', String(value))));
    const [seed, grown] = maps.map(({ totals }) => totals[selected.id]);
    const difference = grown - seed;
    field('change').textContent = seed > 0 && difference !== 0
      ? `Step ${stages[1].step} used ${changePercent.format(Math.abs(difference) / seed)} ${difference < 0 ? 'fewer' : 'more'} samples in this category.`
      : `Step ${stages[1].step} used ${number.format(grown)} samples in this category.`;
    field('table-step').textContent = `Step ${stages[1].step}`;
    const rows = rayMarchMetrics.map(({ id, label }) => {
      const row = element('tr');
      if (id === selected.id) row.dataset.selected = '';
      const head = element('th', label);
      head.scope = 'row';
      row.append(head, ...maps.map(({ totals }) => element('td', number.format(totals[id]))));
      return row;
    });
    const draw = stages.map(({ step }) => {
      const sessions = matchedTimings[adapter.selectedIndex].map(run => {
        const { frames } = run.measurements.find(row => row.step === step);
        return timingRange(frames.filter(frame => frame.view === viewIndex).map(frame => frame.original_ms)).median;
      });
      return timingRange(sessions).median;
    });
    const timingRow = element('tr');
    const timingLabel = element('th', 'Original draw');
    timingLabel.scope = 'row';
    timingRow.append(timingLabel, ...draw.map(ms => element('td', `${ms.toFixed(3)} ms`)));
    field('table').replaceChildren(...rows, timingRow);
    field('status').hidden = true;
  };
  await update();
  for (const select of [adapter, view, step, metric]) select.addEventListener('change', () => {
    update().catch(() => {
      field('status').textContent = 'Could not load these ray-march maps.';
      field('status').hidden = false;
    });
  });
  field('results').hidden = false;
}

async function showShadingCorners() {
  const [prior, archive] = await Promise.all(
    ['shading-corners-data.json', 'shading-corners-fixed-data.json'].map(loadReports)
  );
  summarizeViewReads(archive);
  const { adapters } = archive;
  const { viewport_px: [width, height], views, camera } = viewReadWorkload;
  if (archive.modes?.join() !== fixedShadingModes.join()) throw new Error('Invalid fixed-index timing archive.');
  const footprints = adapters.map(({ id, fields }) => {
    const original = prior.adapters.find(adapter => adapter.id === id);
    const footprint = original?.footprint;
    if (viewReadSteps.some(step => fields[step] !== original?.fields[step]) ||
        footprint?.length !== viewReadSteps.length ||
        footprint.some((stage, index) => stage.step !== viewReadSteps[index] || stage.views?.length !== views.length ||
          stage.views.some((row, view) => row.view !== view ||
            [row.hits, row.distinct, row.requests].some(value => !Number.isInteger(value) || value < 0) ||
            row.hits > width * height || row.distinct < row.hits || row.distinct > row.requests ||
            row.requests < row.hits * 8 || row.requests > row.hits * 32))) {
      throw new Error('Invalid or unmatched shading footprint archive.');
    }
    return footprint;
  });
  const field = name => el(`shading-corners-${name}`);
  const adapter = field('adapter');
  const step = field('step');
  const view = field('view');
  const number = new Intl.NumberFormat('en');
  const delta = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 4 });
  for (const { id, label } of adapters) adapter.add(new Option(label, id));
  for (const value of viewReadSteps) step.add(new Option(value === 0 ? 'Seeds' : `Step ${value}`, value));
  for (const [index, settings] of views.entries()) view.add(new Option(chamberViewLabel(settings, camera), index));
  step.value = '240';
  view.value = String(views.findIndex(({ channel }) => channel === 0));
  const update = () => {
    const { repeats } = adapters[adapter.selectedIndex];
    const stage = Number(step.value);
    const selected = row => view.value === 'all' || row.view === Number(view.value);
    const { views } = footprints[adapter.selectedIndex].find(row => row.step === stage);
    const rays = views.filter(selected);
    const sum = key => rays.reduce((total, row) => total + row[key], 0);
    const hits = sum('hits');
    field('reads').textContent = hits
      ? `${number.format(hits)} shaded rays used an average of ${(sum('distinct') / hits).toFixed(2)} distinct corners. The original requests 56 corners per hit. Shared planes request ${(sum('requests') / hits).toFixed(2)} on average.`
      : 'The selected views have no shaded hits at this stage.';
    const modes = fixedShadingModes.map((mode, index) => ({
      label: index === 0 ? 'Loop-based' : 'Fixed-index',
      frames: repeats.map(run => run.measurements.find(row => row.mode === mode && row.step === stage).frames.filter(selected)),
    }));
    const rows = modes.map(({ label, frames }) => ({
      label,
      measurements: [
        { label: `Original draw paired with ${label}`, series: 'study-control', key: 'original_ms' },
        { label: `${label} shared planes`, series: 'study-fused', key: 'candidate_ms' },
      ].map(({ label, series, key }) => ({
        label, series, ...timingRange(frames.map(session => timingRange(session.map(frame => frame[key])).median)),
      })),
    }));
    const max = Math.max(...rows.flatMap(row => row.measurements.map(timing => timing.max)));
    chartRows(field('chart'), rows, { axisMax: Math.ceil(max * 4) / 4, unit: 'ms', digits: 4 });
    const changes = modes.map(({ frames }) => timingRange(frames.map(session =>
      timingRange(session.map(frame => frame.candidate_ms - frame.original_ms)).median
    )).median);
    field('change').textContent = `The paired draw changes were ${delta.format(changes[0])} ms for loop-based sharing and ${delta.format(changes[1])} ms for fixed indices.`;
    const comparisons = modes.flatMap(({ frames }) => frames.flat());
    const checked = comparisons.length * width * height;
    const changed = comparisons.reduce((total, frame) => total + frame.changed_pixels, 0);
    field('pixels').textContent = changed
      ? `${number.format(changed)} of ${number.format(checked)} pixel comparisons differed.`
      : `All ${number.format(checked)} pixel comparisons matched byte for byte.`;
  };
  for (const select of [adapter, step, view]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showRefinementCache() {
  const archive = await loadReports('refinement-cache-data.json');
  summarizeViewReads(archive);
  const { adapters } = archive;
  const { viewport_px: [width, height], views, camera } = viewReadWorkload;
  if (archive.modes?.join() !== refinementCacheModes.join() ||
      adapters.some(({ footprint }) => footprint?.length !== viewReadSteps.length ||
        footprint.some((stage, index) => stage.step !== viewReadSteps[index] || stage.views?.length !== views.length ||
          stage.views.some((row, view) => {
            const bins = row.reuse_histogram;
            if (row.view !== view || bins?.length !== 7 ||
                bins.some(count => !Number.isInteger(count) || count < 0)) return true;
            const hits = bins.reduce((sum, count) => sum + count, 0);
            return hits > width * height || !Number.isInteger(row.changed_hits) ||
              row.changed_hits < 0 || row.changed_hits > hits;
          })))) {
    throw new Error('Invalid hit-refinement archive.');
  }
  const field = name => el(`refinement-cache-${name}`);
  const adapter = field('adapter');
  const step = field('step');
  const view = field('view');
  const number = new Intl.NumberFormat('en');
  const percent = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
  const delta = new Intl.NumberFormat('en', { signDisplay: 'exceptZero', maximumFractionDigits: 4 });
  for (const { id, label } of adapters) adapter.add(new Option(label, id));
  for (const value of viewReadSteps) step.add(new Option(value === 0 ? 'Seeds' : `Step ${value}`, value));
  for (const [index, settings] of views.entries()) view.add(new Option(chamberViewLabel(settings, camera), index));
  step.value = '240';
  view.value = String(views.findIndex(({ channel }) => channel === 0));
  const update = () => {
    const { repeats, footprint } = adapters[adapter.selectedIndex];
    const stage = Number(step.value);
    const selected = row => view.value === 'all' || row.view === Number(view.value);
    const frames = repeats.map(run => run.measurements.find(row => row.step === stage).frames.filter(selected));
    const hitsByView = footprint.find(row => row.step === stage).views.filter(selected);
    const histogram = Array.from({ length: 7 }, (_, bin) =>
      hitsByView.reduce((total, row) => total + row.reuse_histogram[bin], 0)
    );
    const hits = histogram.reduce((total, count) => total + count, 0);
    const transitions = hits * 6;
    const reused = histogram.reduce((total, count, bin) => total + count * bin, 0);
    field('reads').textContent = hits
      ? `${number.format(reused)} of ${number.format(transitions)} sample transitions stayed in the same cell (${percent.format(reused / transitions)}). The cache models ${(8 * (7 - reused / hits)).toFixed(2)} corner requests per refined hit, down from 56.`
      : 'The selected views have no refined hits at this stage.';
    const rows = [
      { label: 'Original', series: 'study-control', key: 'original_ms' },
      { label: 'Cached corners', series: 'study-fused', key: 'candidate_ms' },
    ].map(({ label, series, key }) => ({
      label, series, timing: timingRange(frames.map(session => timingRange(session.map(frame => frame[key])).median)),
    }));
    const max = Math.max(...rows.map(row => row.timing.max));
    timingBars(field('chart'), rows, { axisMax: Math.ceil(max * 4) / 4, unit: 'ms', digits: 4 });
    const paired = timingRange(frames.map(session =>
      timingRange(session.map(frame => frame.candidate_ms - frame.original_ms)).median
    )).median;
    field('change').textContent = `The median paired draw time changed by ${delta.format(paired)} ms.`;
    const changedHits = hitsByView.reduce((total, row) => total + row.changed_hits, 0);
    field('hits').textContent = hits === 0 ? '' : changedHits
      ? `${number.format(changedHits)} of ${number.format(hits)} refined hit distances or positions differed.`
      : `All ${number.format(hits)} refined hit distances and positions matched bit for bit.`;
    const comparisons = frames.flat();
    const checked = comparisons.length * width * height;
    const changed = comparisons.reduce((total, frame) => total + frame.changed_pixels, 0);
    field('pixels').textContent = changed
      ? `${number.format(changed)} of ${number.format(checked)} pixel comparisons differed.`
      : `All ${number.format(checked)} pixel comparisons matched byte for byte.`;
  };
  for (const select of [adapter, step, view]) select.addEventListener('change', update);
  update();
  field('status').hidden = true;
  field('results').hidden = false;
}

async function showRadeonCompilerStudy() {
  const archive = await loadReports('radeon-compiler-data.json');
  if (archive.format !== 'pattern-engine-radeon-compiler-study' || archive.schema_version !== 1 ||
      archive.runtime.adapter !== 'AMD Radeon(TM) Graphics' || archive.runtime.backend !== 'dx12') {
    throw new Error('Invalid Radeon compiler archive.');
  }
  const compilers = ['fxc', 'dxc'].map(id => {
    const runs = archive.runs.filter(run => run.compiler === id);
    if (runs.length !== 3) throw new Error('Expected three repeats per compiler.');
    return { label: id.toUpperCase(), runs };
  });
  const paths = [['direct', 'Direct'], ['tiled', 'Tiled'], ['split', 'Split']];
  const grids = new Map(growthBoundaryEdges.map(edge => [edge, paths.map(([path, label]) => ({
    label,
    measurements: compilers.map(({ label: compiler, runs }) => {
      const values = runs.map(run => {
        const grid = run.grids.find(grid => grid.grid_edge === edge);
        const row = grid?.rows.find(row => row.path === path);
        if (!grid?.coverage_validated || !validTiming(row?.gpu_pass_ms) || row.gpu_pass_ms.median <= 0) {
          throw new Error('Expected validated GPU pass timings.');
        }
        return row.gpu_pass_ms.median;
      });
      return { label: `${label} with ${compiler}`, ...timingRange(values) };
    }),
  }))]));
  const max = Math.max(...[...grids.values()].flatMap(rows =>
    rows.flatMap(row => row.measurements.map(path => path.max))));
  const step = max < 10 ? 1 : max < 100 ? 10 : 50;
  const axisMax = Math.ceil(max / step) * step;
  const delta = new Intl.NumberFormat('en', { style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 1 });
  const select = el('radeon-compiler-grid');
  const update = () => {
    const rows = grids.get(Number(select.value));
    chartRows(el('radeon-compiler-chart'), rows, { axisMax, unit: 'ms', digits: 2 });
    const changes = rows.map(({ label, measurements: [fxc, dxc] }) =>
      `${label} ${delta.format(dxc.median / fxc.median - 1)}`);
    el('radeon-compiler-change').textContent = `GPU time change from FXC to DXC at ${select.value}³ · ${changes.join(' · ')}`;
  };
  select.addEventListener('change', update);
  update();
  el('radeon-compiler-results').hidden = false;
  el('radeon-compiler-status').hidden = true;
}

function startupTime(ms) {
  if (ms >= 60_000) {
    const seconds = Math.round(ms / 1000);
    return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  }
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${ms.toFixed(ms < 1 ? 3 : 2)} ms`;
}

async function showRadeonStartup() {
  const archive = await loadReports('radeon-startup-data.json');
  if (archive.format !== 'pattern-engine-radeon-pipeline-startup' || archive.schema_version !== 1 ||
      archive.runtime.adapter !== 'AMD Radeon(TM) Graphics' || archive.runtime.backend !== 'dx12' ||
      !archive.protocol.fresh_process_per_run || archive.runs.length !== 4) {
    throw new Error('Invalid Radeon startup archive.');
  }
  const compilers = ['fxc', 'dxc'].map(id => {
    const runs = archive.runs.filter(run => run.compiler === id);
    if (runs.length !== 2 || runs.some(run => !run.validation_passed)) {
      throw new Error('Expected two validated startup runs per compiler.');
    }
    return { id, runs };
  });
  const phases = [
    ['Instance setup', ['instance']],
    ['Adapter selection', ['adapter']],
    ['Device and queue', ['device']],
    ['Halite direct', ['halite-direct']],
    ['Halite tiled', ['halite-tiled']],
    ['Chamber direct', ['chamber-direct']],
    ['Chamber tiled', ['chamber-tiled']],
    ['Chamber boundary', ['chamber-boundary']],
    ['Modules, layout, and validation', [
      'halite-setup', 'halite-validation', 'chamber-module', 'chamber-validation',
      'boundary-module', 'boundary-validation',
    ]],
  ];
  const measure = (keys, runs) => timingRange(runs.map(run => keys.reduce((sum, key) => {
    const ms = run.host_wall_ms[key];
    if (!Number.isFinite(ms) || ms < 0) throw new Error('Expected recorded host wall times.');
    return sum + ms;
  }, 0)));
  const rows = phases.map(([label, keys]) => ({
    label,
    times: compilers.map(({ runs }) => measure(keys, runs)),
  }));
  const totals = compilers.map(({ runs }) => measure(['total'], runs));
  if (totals.some(({ min }) => min <= 0)) throw new Error('Expected positive startup totals.');
  const body = el('radeon-startup-rows');
  for (const { label, times } of rows) {
    const row = body.insertRow();
    const header = element('th', label);
    header.scope = 'row';
    row.append(header);
    for (const { median, min, max } of times) {
      const cell = row.insertCell();
      cell.textContent = startupTime(median);
      cell.title = `Range ${startupTime(min)} to ${startupTime(max)}`;
    }
  }
  compilers.forEach(({ id }, i) => {
    el(`radeon-startup-${id}`).textContent = startupTime(totals[i].median);
  });
  const longest = rows.reduce((a, b) => a.times[0].median >= b.times[0].median ? a : b);
  const share = 100 * longest.times[0].median / totals[0].median;
  el('radeon-startup-finding').textContent = `${longest.label} used ${share.toFixed(1)}% of total FXC startup time.`;
  el('radeon-startup-status').hidden = true;
  el('radeon-startup-results').hidden = false;
}

async function showRadeonDirectStartup() {
  const [eager, direct] = await Promise.all([
    loadReports('radeon-startup-data.json'),
    loadReports('radeon-direct-startup-data.json'),
  ]);
  if (eager.format !== 'pattern-engine-radeon-pipeline-startup' || eager.schema_version !== 1 ||
      direct.format !== 'pattern-engine-radeon-direct-startup' || direct.schema_version !== 1 ||
      direct.runtime.backend !== 'dx12' || direct.runtime.adapter !== 'AMD Radeon(TM) Graphics' ||
      !['adapter', 'driver', 'backend', 'wgpu_version'].every(key => eager.runtime[key] === direct.runtime[key]) ||
      !['fxc', 'dxc'].every(mode => ['library', 'version'].every(key =>
        eager.runtime.compiler_versions[mode][key] === direct.runtime.compiler_versions[mode][key]))) {
    throw new Error('Expected comparable Radeon startup reports.');
  }
  const startupMedian = (runs, compiler) => {
    const selected = runs.filter(run => run.compiler === compiler);
    if (selected.length !== 2 || selected.some(run => !run.validation_passed ||
        !Number.isFinite(run.host_wall_ms.total) || run.host_wall_ms.total <= 0)) {
      throw new Error('Expected two validated startup totals.');
    }
    return timingRange(selected.map(run => run.host_wall_ms.total)).median;
  };
  const measures = ['fxc', 'dxc'].map(compiler => {
    const runs = direct.first_benchmarks.filter(run => run.compiler === compiler);
    const first = runs[0];
    const deferred = first?.deferred_host_wall_ms.total;
    if (runs.length !== 1 || !first.coverage_validated || first.grid_edge !== 65 ||
        !Number.isFinite(deferred) || deferred <= 0) {
      throw new Error('Expected a validated first benchmark at 65³.');
    }
    return [startupMedian(eager.runs, compiler), startupMedian(direct.startup_runs, compiler), deferred];
  });
  for (const [i, row] of [...el('radeon-direct-startup-rows').rows].entries()) {
    measures.forEach((times, mode) => row.cells[mode + 1].textContent = startupTime(times[i]));
  }
  el('radeon-direct-startup-status').hidden = true;
  el('radeon-direct-startup-results').hidden = false;
}

async function showBrowserPipelinePreparation() {
  const archive = await loadReports('browser-pipeline-preparation-data.json');
  if (archive.format !== 'pattern-engine-browser-pipeline-preparation' || archive.schema_version !== 1 ||
      archive.adapters?.length !== 2) {
    throw new Error('Invalid browser pipeline preparation archive.');
  }
  const models = [['halite', 'Halite'], ['mixed', 'Two minerals'], ['chamber', 'Three minerals']];
  const runs = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats.length !== 3 || new Set(repeats.map(run => run.repeat)).size !== 3) {
      throw new Error('Expected three browser sessions per adapter.');
    }
    const rows = models.map(([model, title]) => {
      const pairs = repeats.map(({ cases }) => {
        const pair = cases.find(row => row.workload.experiment === model);
        for (const [i, request] of [pair?.first, pair?.reused].entries()) {
          if (request?.pipeline.reused !== Boolean(i) || !Number.isFinite(request.pipeline.host_time_ms) ||
              request.pipeline.host_time_ms < 0 || request.grid.grid_edge !== 65 || !request.grid.validation_passed) {
            throw new Error('Expected validated first and repeated requests on a 65³ grid.');
          }
        }
        return pair;
      });
      const host = ['first', 'reused'].map(state =>
        timingRange(pairs.map(pair => pair[state].pipeline.host_time_ms)));
      const gpu = benchmarkPaths.slice(1).map(path => timingRange(pairs.map(({ reused }) => {
        const result = reused.grid.measurements.find(row => row.implementation === path.id);
        if (!result?.validation.passed || !validTiming(result.gpu_pass_time_ms) ||
            result.gpu_pass_time_ms.median <= 0) {
          throw new Error('Expected validated repeat GPU pass timestamps.');
        }
        return result.gpu_pass_time_ms.median;
      })));
      return { title, host, gpu };
    });
    return { id, label, rows };
  });
  const selector = el('browser-pipeline-adapter');
  for (const { id, label } of runs) selector.add(new Option(label, id));
  const hostTime = ms => ms === 0 ? 'Below clock tick' : startupTime(ms);
  const render = (body, rows, metric, format) => {
    body.replaceChildren();
    for (const { title, [metric]: times } of rows) {
      const row = body.insertRow();
      const header = element('th', title);
      header.scope = 'row';
      row.append(header);
      for (const { median, min, max } of times) {
        const cell = row.insertCell();
        cell.textContent = format(median);
        cell.title = `Range ${format(min)} to ${format(max)}`;
      }
    }
  };
  const update = () => {
    const { rows } = runs[selector.selectedIndex];
    render(el('browser-pipeline-host'), rows, 'host', hostTime);
    render(el('browser-pipeline-gpu'), rows, 'gpu', startupTime);
  };
  selector.addEventListener('change', update);
  update();
  el('browser-pipeline-status').hidden = true;
  el('browser-pipeline-results').hidden = false;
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
  const [geforce, radeon] = await Promise.all(adapters.map(adapter => loadReports(adapter.file)));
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

const readbackColumns = [
  { label: 'Direct', schedule: 'immediate', index: 0 },
  { label: 'Queue', schedule: 'after-queue', index: 0 },
  { label: 'Map', schedule: 'after-queue', index: 1 },
  { label: 'Deferred', schedule: 'after-queue', index: 2 },
];

function readbackIntervals(runs, id) {
  return readbackColumns.map(({ schedule, index }) => {
    const medians = runs.filter(run => run.map_schedule === schedule).map(run => {
      const path = run.paths.find(path => path.implementation === id) ??
        run.controls?.find(control => control.implementation === id);
      return timingRange(path.samples_ms.map(sample => sample[index])).median;
    });
    return timingRange(medians);
  });
}

function readbackPhaseTable(caption, rowName, rows) {
  const table = element('table', '', 'study-table study-breakdown-table');
  table.createCaption().append(element('span', caption + ' in milliseconds', 'sr-only'));
  const heading = table.createTHead().insertRow();
  for (const name of [rowName, ...readbackColumns.map(column => column.label)]) {
    const cell = element('th', name);
    cell.scope = 'col';
    heading.append(cell);
  }
  const body = table.createTBody();
  for (const { label, intervals } of rows) {
    const row = body.insertRow();
    const title = element('th', label);
    title.scope = 'row';
    row.append(title);
    for (const { min, median, max } of intervals) {
      const cell = row.insertCell();
      cell.textContent = median.toFixed(1);
      cell.title = `Run medians ${min.toFixed(1)}–${max.toFixed(1)} ms`;
      cell.append(element('span', ` ms, range ${min.toFixed(1)} to ${max.toFixed(1)} ms`, 'sr-only'));
    }
  }
  return table;
}

function readbackTable(grids, { id, label }) {
  const panel = element('section', '', 'study-chart');
  const rows = grids.map(({ workload, runs }) => ({
    label: workload.grid_edge + '³', intervals: readbackIntervals(runs, id),
  }));
  const table = readbackPhaseTable(label + ' readback timing', 'Grid', rows);
  panel.append(element('h3', label), table);
  return panel;
}

async function showReadbackBreakdown() {
  const { grids_by_adapter: reports } = await loadReports('paired-profile-breakdown-data.json');
  const selector = el('study-readback-adapter');
  for (const adapter of adapters) selector.add(new Option(adapter.label, adapter.id));
  const update = () => el('study-readback-tables').replaceChildren(
    ...pairedProfilePaths.map(path => readbackTable(reports[selector.value], path)),
  );
  selector.addEventListener('change', update);
  update();
  el('study-readback-loading').hidden = true;
  el('study-readback-detail').hidden = false;
}

const completionPaths = [
  { id: 'empty', label: 'Empty submit', series: 'study-control' },
  { id: 'one-copy', label: 'One staging copy', series: 'study-control' },
  { id: 'two-copies', label: 'Two staging copies', series: 'study-control' },
  ...pairedProfilePaths.map((path, index) => ({
    ...path, series: index === 0 ? 'study-separate' : 'study-fused',
  })),
];

async function showCompletionControls() {
  const { grids_by_adapter: reports } = await loadReports('paired-profile-completion-data.json');
  const adapterSelect = el('study-completion-adapter');
  const gridSelect = el('study-completion-grid');
  for (const adapter of adapters) adapterSelect.add(new Option(adapter.label, adapter.id));
  for (const { workload } of reports.geforce) {
    const edge = String(workload.grid_edge);
    gridSelect.add(new Option(edge + '³', edge));
  }
  gridSelect.value = '64';
  const compare = Object.fromEntries(Object.entries(reports).map(([id, grids]) => [
    id, Object.fromEntries(grids.map(({ workload, runs }) => [
      workload.grid_edge, completionPaths.map(({ id, label, series }) => ({
        label, series, intervals: readbackIntervals(runs, id),
      })),
    ])),
  ]));
  const longest = Math.max(...Object.values(compare).flatMap(grids =>
    Object.values(grids).flatMap(rows => rows.map(({ intervals }) => intervals[0].max))
  ));
  const scale = { axisMax: Math.max(4, Math.ceil(longest / 2) * 2), unit: 'ms', digits: 1 };
  const update = () => {
    const rows = compare[adapterSelect.value][gridSelect.value];
    timingBars(el('study-completion-chart'),
      rows.map(({ label, series, intervals }) => ({ label, series, timing: intervals[0] })), scale);
    el('study-completion-table').replaceChildren(readbackPhaseTable(
      'Completion control and profiling timings', 'Submission', rows,
    ));
  };
  adapterSelect.addEventListener('change', update);
  gridSelect.addEventListener('change', update);
  update();
  el('study-completion-finding').textContent =
    'Empty submissions reached mapped access in 0.2 ms on both GPUs. Copy-only medians were 2.8–3.0 ms, close to the full profiling times on most grids.';
  el('study-completion-loading').hidden = true;
  el('study-completion-detail').hidden = false;
}

async function showResidentTimings() {
  const { cases } = await loadReports('profile-chart-study-data.json');
  const rows = el('study-resident-rows');
  for (const { adapter, workload, runs } of cases) {
    const row = rows.insertRow();
    const header = element('th', `${adapter} · ${workload.grid_edge}³`);
    header.scope = 'row';
    row.append(header);
    for (const metric of ['chart_ready_ms', 'next_frame_ms']) {
      const values = ['readback', 'resident'].map(path => {
        const medians = runs.map(report => timingRange(report.runs[path].map(sample => sample[metric])).median);
        return timingRange(medians).median.toFixed(1);
      });
      row.insertCell().textContent = values.join(' / ');
    }
  }
  el('study-resident-loading').hidden = true;
  el('study-resident-detail').hidden = false;
}

function showPlaybackSweep({ name, setting, levels, unitLabel, defaultLevel, metrics }) {
  const cases = JSON.parse(el(`study-${name}-data`).textContent);
  if (!cases.length) return;
  const selector = el(`study-${name}-adapter`);
  const batch = el(`study-${name}-batch`);
  for (const adapter of adapters) selector.add(new Option(adapter.label, adapter.id));
  const axes = metrics.map(metric => {
    const maximum = Math.max(...cases.flatMap(row => row.conditions.map(condition => condition[metric.key].max)));
    const span = 4 * metric.tick;
    return { ...metric, axisMax: Math.ceil(maximum / span) * span };
  });
  function update() {
    const conditions = cases.find(row => row.id === selector.value).conditions.filter(
      condition => !batch || condition.growth_batch_steps === Number(batch.value),
    );
    for (const { id, key, ...axis } of axes) {
      const rows = levels.map(level => ({
        label: `${level}${unitLabel}`,
        boundary: level === defaultLevel,
        measurements: ['readback', 'resident'].map((path, i) => ({
          label: i === 0 ? 'Packed readback' : 'GPU-resident',
          ...conditions.find(condition => condition[setting] === level && condition.renderer === path)[key],
        })),
      }));
      chartRows(el(id), rows, axis);
    }
  }
  selector.addEventListener('change', update);
  batch?.addEventListener('change', update);
  update();
}

function showPlaybackPhases() {
  const conditions = JSON.parse(el('study-phase-data').textContent);
  if (!conditions.length) return;
  const renderer = el('study-phase-renderer');
  const batch = el('study-phase-batch');
  const gpuRows = row => [
    { label: 'Growth', series: 'study-separate', timing: row.chart_update.growth_ms },
    { label: 'Cutaway', series: 'study-fused', timing: row.chart_update.cutaway_ms },
    { label: 'Profile compute', series: 'study-control', timing: row.chart_update.profile_ms },
    { label: 'GPU chart', series: 'study-control', timing: row.chart_update.chart_draw_ms },
  ].filter(({ timing }) => timing);
  const wallRows = row => [
    { label: 'Slice only', series: 'study-fused', timing: row.slice_only.completion_ms },
    { label: 'Growth', series: 'study-separate', timing: row.growth.completion_ms },
    { label: 'Growth + chart', series: 'study-separate', timing: row.chart_update.completion_ms },
  ].filter(({ timing }) => timing);
  const scale = (rows, digits) => {
    const max = Math.max(...conditions.flatMap(row => rows(row).map(({ timing }) => timing.max)));
    return { axisMax: Math.ceil(max / 20) * 20, unit: 'ms', digits };
  };
  const gpuAxis = scale(gpuRows, 2);
  const wallAxis = scale(wallRows, 1);
  function update() {
    const row = conditions.find(row => row.renderer === renderer.value &&
      row.growth_batch_steps === Number(batch.value));
    timingBars(el('study-phase-gpu'), gpuRows(row), gpuAxis);
    timingBars(el('study-phase-wall'), wallRows(row), wallAxis);
    el('study-phase-missing-slices').hidden = row.slice_only.frames > 0;
  }
  renderer.addEventListener('change', update);
  batch.addEventListener('change', update);
  update();
}

function largerGridRecipes() {
  const buttons = [...el('study-grid-recipes').querySelectorAll('button')];
  const status = el('study-grid-recipe-status');
  let reports;
  for (const button of buttons) {
    button.addEventListener('click', async () => {
      const adapter = el('study-grid-adapter').value;
      const edge = Number(button.value);
      status.hidden = true;
      for (const item of buttons) item.disabled = true;
      try {
        reports ??= await loadReports('live-profile-grid-data.json');
        const { saved_run: saved } = reports.cases.find(row => row.id === adapter &&
          row.starting_workload.grid_edge === edge);
        const { seed_layout: layout, step } = saved.workload;
        downloadJson(`pattern-engine-paired-profiles-${edge}-${layout}-step-${step}-${adapter}.json`, saved);
      } catch {
        status.textContent = 'The selected recipe could not be loaded. Try downloading it again.';
        status.hidden = false;
      } finally {
        for (const item of buttons) item.disabled = false;
      }
    });
  }
}

const burstStudyPolicies = [
  { id: 'adaptive', label: 'Adaptive', series: 'study-separate' },
  { id: tunedBurstBatch, label: '1 step, 40 ms', series: 'study-cap' },
  { id: frameGatedBurstBatch, label: 'Frame-time gate', series: 'study-fused' },
];

function showBurstStudy(adapters, {
  prefix, groups, key, labelSuffix, defaultLevel, downloadName, showChartRate, policies = burstStudyPolicies,
}) {
  const field = suffix => el(`${prefix}-${suffix}`);
  const adapter = field('adapter');
  const levelPicker = field(key);
  const policy = field('policy');
  const repeat = field('repeat');
  const results = new Map(adapters.map(({ id, [groups]: levels }) => [id, levels.map(({ [key]: level, captures }) => ({
    level,
    conditions: policies.map(({ id, label, series }) => {
      const runs = captures.filter(({ report }) => report.growth_batch === id);
      const reports = runs.map(({ report }) => report);
      return {
        id, label, series,
        runs,
        latency: timingRange(reports.map(report => report.slice_response.p95_ms)),
        throughput: timingRange(reports.map(report => report.rates.growth_steps_per_second)),
        completion: timingRange(reports.map(({ slice_response: { completed, requested } }) =>
          completed / requested * 100
        )),
        oneStep: timingRange(reports.map(report =>
          report.growth_batches.filter(batch => batch.steps === 1).length
        )),
        ...(showChartRate && { chartRate: timingRange(reports.map(report => report.rates.chart_updates_per_second)) }),
      };
    }),
  }))]));
  const conditions = [...results.values()].flat().flatMap(level => level.conditions);
  const metrics = [
    { id: 'latency', unit: 'ms', tick: 20 },
    { id: 'throughput', unit: 'steps/s', tick: 40 },
  ].map(metric => ({
    ...metric,
    digits: 1,
    axisMax: Math.ceil(Math.max(metric.tick, ...conditions.map(row => row[metric.id].max)) / metric.tick) * metric.tick,
  }));

  adapter.replaceChildren(...adapters.map(({ label, id }) => new Option(label, id)));
  if (results.has('radeon')) adapter.value = 'radeon';
  policy.replaceChildren(...policies.map(({ label, id }) => new Option(label, id)));
  policy.value = frameGatedBurstBatch;
  const selectedLevel = () => results.get(adapter.value).find(({ level }) => String(level) === levelPicker.value);
  const selectedCondition = () => selectedLevel().conditions.find(row => row.id === policy.value);

  function updatePolicy() {
    const previous = repeat.value;
    repeat.replaceChildren(...selectedCondition().runs.map(run => new Option(String(run.repeat), run.repeat)));
    if ([...repeat.options].some(option => option.value === previous)) repeat.value = previous;
  }

  function updateLevel() {
    field('rows').replaceChildren(...selectedLevel().conditions.map(row => {
      const item = element('tr');
      const label = element('th', row.label);
      label.scope = 'row';
      item.append(label, element('td', row.completion.median.toFixed(1) + '%'), element('td', String(row.oneStep.median)));
      if (showChartRate) item.append(element('td', row.chartRate.median.toFixed(1)));
      return item;
    }));
    updatePolicy();
  }

  function updateAdapter() {
    const levels = results.get(adapter.value);
    const previous = levelPicker.value;
    levelPicker.replaceChildren(...levels.map(({ level }) => new Option(level + labelSuffix, level)));
    levelPicker.value = levels.some(({ level }) => String(level) === previous) ? previous : String(defaultLevel);
    for (const metric of metrics) {
      chartRows(field(metric.id), levels.map(({ level, conditions }) => ({
        label: level + labelSuffix,
        measurements: conditions.map(({ label, series, [metric.id]: range }) => ({
          ...range, label: `${level}${labelSuffix} · ${label}`, series,
        })),
      })), metric);
    }
    updateLevel();
  }

  updateAdapter();
  adapter.addEventListener('change', updateAdapter);
  levelPicker.addEventListener('change', updateLevel);
  policy.addEventListener('change', updatePolicy);
  field('download').addEventListener('click', () => {
    const run = selectedCondition().runs.find(run => String(run.repeat) === repeat.value);
    downloadJson(
      `pattern-engine-${downloadName}-${adapter.value}-${levelPicker.value}-${policy.value}-${repeat.value}.json`,
      run.report,
    );
  });
}

function mountBurstStudy(study) {
  const { prefix } = study;
  const panel = el(`${prefix}-experiment`);
  const results = el(`${prefix}-results`);
  const status = el(`${prefix}-status`);
  let loading = false;
  async function loadOpenPanel() {
    if (!panel.open || loading || !results.hidden) return;
    loading = true;
    status.textContent = 'Loading captures…';
    status.hidden = false;
    try {
      const { adapters } = await loadReports(`${prefix}-study-data.json`);
      showBurstStudy(adapters, study);
      results.hidden = false;
      status.hidden = true;
    } catch {
      status.textContent = 'The captures could not be loaded. Reopen this panel to retry.';
    } finally {
      loading = false;
    }
  }
  panel.addEventListener('toggle', loadOpenPanel);
  loadOpenPanel();
}

mountBurstStudy({
  prefix: 'burst-grid', groups: 'grids', key: 'edge', labelSuffix: '³', defaultLevel: 160, downloadName: 'grid-burst',
});
mountBurstStudy({
  prefix: 'burst-cadence', groups: 'intervals', key: 'interval', labelSuffix: ' ms', defaultLevel: 250,
  downloadName: 'cadence-burst', showChartRate: true,
});
mountBurstStudy({
  prefix: 'burst-ordinary-evidence', groups: 'intervals', key: 'interval', labelSuffix: ' ms', defaultLevel: 125,
  downloadName: 'ordinary-evidence-burst', showChartRate: true,
  policies: [
    { id: frameGatedBurstBatch, label: 'Combined evidence', series: 'study-fused' },
    { id: ordinaryFrameBurstBatch, label: 'Ordinary evidence', series: 'study-separate' },
  ],
});

showStudy().catch(() => {
  el('study-loading').textContent = 'Recorded measurements could not be loaded. Try reloading this page.';
});
showGrowthBoundary().catch(() => {
  el('growth-boundary-status').textContent = 'The growth timings could not be loaded. Try reloading this page.';
});
showDirectBoundary().catch(() => {
  const status = el('direct-boundary-status');
  status.textContent = 'Could not load the adapter comparison. GeForce results are shown below.';
  status.hidden = false;
});
showBrowserSplit().catch(() => {
  el('browser-split-status').textContent = 'Could not load the WebGPU split measurements.';
});
showSplitSweep().catch(() => {
  el('split-sweep-status').textContent = 'Could not load the split sweep.';
});
for (const study of ['dispatch-calibration', 'size-calibration', 'margin-calibration']) {
  showDispatchCalibration(study).catch(() => {
    el(`${study}-status`).textContent = 'Could not load the calibration results.';
  });
}
showCalibrationSetup().catch(() => {
  el('calibration-setup-status').textContent = 'Could not load the calibration phase timings.';
});
showCalibrationFixtures().catch(() => {
  el('calibration-fixture-status').textContent = 'Could not load the paired field preparation timings.';
});
showProbeOrder().catch(() => {
  el('calibration-order-status').textContent = 'Could not load the probe-order measurements.';
});
showSampleBudgets().catch(() => {
  el('calibration-samples-status').textContent = 'Could not load the sample-count measurements.';
});
showConfirmations().catch(() => {
  el('calibration-confirmation-status').textContent = 'Could not load the conditional confirmation measurements.';
});
showTargetCalibration().catch(() => {
  el('calibration-target-status').textContent = 'Could not load the target-grid measurements.';
});
showSnapshots().catch(() => {
  el('calibration-snapshot-status').textContent = 'Could not load the snapshot measurements.';
});
showPlaybackCalibration().catch(() => {
  el('calibration-playback-status').textContent = 'Could not load chamber checkpoint timings.';
});
showEndToEndPlayback().catch(() => {
  el('calibration-end-to-end-status').textContent = 'Could not load the matched playback timings.';
});
showCalibrationReuse().catch(() => {
  el('calibration-reuse-status').textContent = 'Could not load the chamber reset timings.';
});
showRecipeReuse().catch(() => {
  el('calibration-recipe-reuse-status').textContent = 'Could not load the varied-recipe timings.';
});
showLiveDispatch().catch(() => {
  el('live-dispatch-status').textContent = 'Could not load the rendered dispatch measurements.';
});

function loadLinkedStudy(id, load, message, linkedId) {
  const article = el(id);
  const fragments = new Map([id, ...(linkedId ? [linkedId] : [])].map(id => [`#${id}`, el(id)]));
  const userEvents = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
  let opened = false;
  const observer = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) open();
  }, { rootMargin: '200px' });
  const layoutObserver = new ResizeObserver(() => {
    const target = fragments.get(location.hash);
    if (target && Math.abs(target.getBoundingClientRect().top) > 16) {
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }
  });
  function releaseFragment() {
    layoutObserver.disconnect();
    for (const event of userEvents) globalThis.removeEventListener(event, releaseFragment);
  }
  function followFragment() {
    releaseFragment();
    if (!fragments.has(location.hash)) return;
    open();
    // Earlier archives can expand after the browser has followed the fragment.
    layoutObserver.observe(document.body);
    for (const event of userEvents) globalThis.addEventListener(event, releaseFragment, { passive: true });
  }
  function open() {
    if (opened) return;
    opened = true;
    observer.disconnect();
    load().catch(() => { el(`${id}-status`).textContent = message; });
  }
  observer.observe(article);
  globalThis.addEventListener('hashchange', followFragment);
  followFragment();
}

loadLinkedStudy('live-dispatch-sweep', showLiveDispatchSweep, 'Could not load the cadence and framebuffer measurements.');
loadLinkedStudy('halite-beryl-performance', showHaliteBerylPerformance, 'Could not load the halite–beryl benchmark reports.');
loadLinkedStudy('halite-beryl-browser', showHaliteBerylBrowser, 'Could not load the browser and native comparison.');
loadLinkedStudy('halite-beryl-browser-padding', showHaliteBerylBrowserPadding, 'Could not load the browser padding results.');
loadLinkedStudy('halite-beryl-split', showHaliteBerylSplit, 'Could not load the halite–beryl split reports.');
loadLinkedStudy('halite-beryl-fixed-x-slab', showHaliteBerylFixedXSlab, 'Could not load the fixed-field X-slab reports.');
loadLinkedStudy('halite-beryl-x-slab-widths', showHaliteBerylXSlabWidths, 'Could not load the X slab width sweep.', 'x-slab-comparison');
loadLinkedStudy('x-slab-optimization', showXSlabOptimization, 'Could not load the field reuse and snapshot timings.');
loadLinkedStudy('x-slab-sample-budget', showXSlabSampleBudget, 'Could not load the sample-count comparison.');
loadLinkedStudy('x-slab-growth-stages', showXSlabGrowthStages, 'Could not load the growth-stage comparison.');
loadLinkedStudy('x-slab-field-preparation', showXSlabFieldPreparation, 'Could not load the field-preparation comparison.');
loadLinkedStudy('x-slab-gpu-reuse', showXSlabGpuReuse, 'Could not load the fixture-reuse comparison.');
loadLinkedStudy('x-slab-stage-reuse', showXSlabStageReuse, 'Could not load the stage-switching comparison.');
loadLinkedStudy('x-slab-snapshot-limit', showXSlabSnapshotLimit, 'Could not load the shared-snapshot comparison.');
loadLinkedStudy('x-slab-render-overlap', showXSlabRenderOverlap, 'Could not load the rendering and calibration comparison.');
loadLinkedStudy('x-slab-submission-size', showXSlabSubmissionSize, 'Could not load the GPU submission-size comparison.');
loadLinkedStudy('x-slab-submission-sweep', () => showXSlabSubmissionSize(true), 'Could not load the three submission sizes.');
loadLinkedStudy('x-slab-slice-response', showXSlabSliceResponse, 'Could not load the calibration slice replay.');
loadLinkedStudy('x-slab-slice-cadence', showXSlabSliceCadence, 'Could not load the slice input spacing comparison.');
loadLinkedStudy('chamber-playback-study', showChamberPlayback, 'Could not load live chamber playback measurements.');
loadLinkedStudy('chamber-playback-sizes', showChamberPlaybackSizes, 'Could not load the cutaway size comparisons.');
loadLinkedStudy('chamber-pass-timing', showChamberPassTiming, 'Could not load the chamber pass timings.');
loadLinkedStudy('empty-space-comparison', showEmptySpaceComparison, 'Could not load the empty-space comparison.');
loadLinkedStudy('empty-space-reuse', showEmptySpaceReuse, 'Could not load the paused redraw comparison.');
loadLinkedStudy('empty-space-stages', showEmptySpaceStages, 'Could not load the fixed-field timings.');
loadLinkedStudy('empty-space-early', showEarlyEmptySpace, 'Could not load the early growth sweep.');
loadLinkedStudy('empty-space-live', showEmptySpaceLive, 'Could not load the playback comparison.');
loadLinkedStudy('empty-space-fixed', showEmptySpaceFixed, 'Could not load the startup and 120 Hz comparison.');
loadLinkedStudy('view-reads', showViewReads, 'Could not load the field-read comparison.');
loadLinkedStudy('view-reads-live', () => showViewReadsLive('view-reads-live', ['Original', 'Nearest cache']), 'Could not load the field-read startup and playback results.');
loadLinkedStudy('camera-basis', showCameraBasis, 'Could not load the camera-basis comparison.');
loadLinkedStudy('ray-march', showRayMarch, 'Could not load the ray-march diagnostic.');
loadLinkedStudy('shading-corners', showShadingCorners, 'Could not load the shading corner comparison.');
loadLinkedStudy('refinement-cache', showRefinementCache, 'Could not load the hit-refinement comparison.');
loadLinkedStudy('refinement-cache-live', () => showViewReadsLive('refinement-cache-live', ['Original', 'Refinement cache']), 'Could not load the refinement startup and playback results.');
loadLinkedStudy('refinement-cache-mature', () => showViewReadsLive('refinement-cache-mature', ['Original', 'Refinement cache'], summarizeMatureRefinementReplay), 'Could not load the step-240 replay results.');
loadLinkedStudy('refinement-order-control', showOriginalOrderControl, 'Could not load the run-order control.');
loadLinkedStudy('refinement-campaign', () => showRefinementCampaign('refinement-campaign', summarizeRefinementCampaign), 'Could not load the interleaved refinement replay.');
loadLinkedStudy('refinement-isolated', () => showRefinementCampaign('refinement-isolated', summarizeIsolatedRefinementCampaign), 'Could not load the separate-process refinement replay.');
loadLinkedStudy('refinement-processes', showRefinementProcesses, 'Could not load the Chrome process comparison.');
showRadeonCompilerStudy().catch(() => {
  el('radeon-compiler-status').textContent = 'Could not load the Radeon compiler measurements.';
});
showRadeonStartup().catch(() => {
  el('radeon-startup-status').textContent = 'Could not load the Radeon startup measurements.';
});
showRadeonDirectStartup().catch(() => {
  el('radeon-direct-startup-status').textContent = 'Could not load the direct-first startup measurements.';
});
showBrowserPipelinePreparation().catch(() => {
  el('browser-pipeline-status').textContent = 'Could not load the browser pipeline measurements.';
});
showReadbackBreakdown().catch(() => {
  el('study-readback-loading').textContent = 'The readback samples could not be loaded. Try reloading this page.';
});
showCompletionControls().catch(() => {
  el('study-completion-loading').textContent = 'The completion control samples could not be loaded. Try reloading this page.';
});
showResidentTimings().catch(() => {
  el('study-resident-loading').textContent = 'The chart renderer samples could not be loaded. Try reloading this page.';
});
showPlaybackSweep({
  name: 'interval', setting: 'sample_interval_ms', levels: [125, 250, 500], unitLabel: ' ms', defaultLevel: 250,
  metrics: [
    { id: 'study-interval-updates', key: 'chart_updates_per_second', unit: 'Hz', digits: 2, tick: 2 },
    { id: 'study-interval-cutaway', key: 'slice_p95_ms', unit: 'ms', digits: 1, tick: 10 },
  ],
});
showPlaybackSweep({
  name: 'batch', setting: 'growth_batch_steps', levels: [2, 4, 8], unitLabel: ' steps', defaultLevel: 2,
  metrics: [
    { id: 'study-batch-throughput', key: 'growth_steps_per_second', unit: 'steps/s', digits: 0, tick: 50 },
    { id: 'study-batch-cutaway', key: 'slice_p95_ms', unit: 'ms', digits: 1, tick: 10 },
  ],
});
showPlaybackSweep({
  name: 'grid', setting: 'grid_edge', levels: [96, 128, 160], unitLabel: '³', defaultLevel: 96,
  metrics: [
    { id: 'study-grid-submissions', key: 'growth_submissions_per_second', unit: 'Hz', digits: 1, tick: 6 },
    { id: 'study-grid-cutaway', key: 'slice_p95_ms', unit: 'ms', digits: 1, tick: 10 },
  ],
});
showPlaybackPhases();
largerGridRecipes();
showPlaybackSweep({
  name: 'adaptive', setting: 'batch_label', levels: ['2 steps', '4 steps', '8 steps', 'Adaptive'],
  unitLabel: '', defaultLevel: 'Adaptive',
  metrics: [
    { id: 'study-adaptive-throughput', key: 'growth_steps_per_second', unit: 'steps/s', digits: 0, tick: 50 },
    { id: 'study-adaptive-cutaway', key: 'slice_p95_ms', unit: 'ms', digits: 1, tick: 40 },
  ],
});
