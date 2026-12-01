import {
  fixedXSlabEdge,
  fixedXSlabStartSteps,
  fixedXSlabSweepWidths,
  growthBoundaryEdges,
  growthDispatch,
  splitGrowthDispatch,
  splitGrowthSlice,
  tiledShape,
  tiledWorkgroupSlice,
} from './growth-workgroups.js';

const el = (id) => document.getElementById(id);
const grid = el('workgroup-grid');
const group = el('workgroup-position');
const layer = el('workgroup-layer');
const plate = el('workgroup-plate');
const counts = el('workgroup-counts');
const tileView = el('workgroup-view-tile');
const splitView = el('workgroup-view-split');
const splitAxis = el('workgroup-split-axis');
const splitLayer = el('workgroup-split-layer');
const splitEdge = el('workgroup-split-edge');
const splitPlane = el('workgroup-split-plane');
const splitKey = el('workgroup-split-key');
const splitStudy = el('workgroup-split-study');
const splitWidth = el('workgroup-split-width');
const splitWidthControl = el('workgroup-split-width-control');
const fixedXStudy = el('workgroup-fixed-x-study');
const widthSweepStudy = el('workgroup-width-sweep');
const splitStudyEdges = new Set([...growthBoundaryEdges, 96, 97, 100, 104]);
const whole = new Intl.NumberFormat('en');
const ratio = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
const percent = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const shapeLabel = (axes) => axes.join('×');
const coordinate = (axes) => '(' + axes.join(', ') + ')';
const axes = ['X', 'Y', 'Z'];
const splitNames = {
  interior: 'Tiled interior',
  z: 'Z slab',
  y: 'Y slab',
  x: 'X slab',
};
let isSplit;
let splitGrid;
let splitReservedXTiles;
let splitPlan;
const names = {
  update: ['update', 'updates'],
  overhang: ['staged-only lane', 'staged-only lanes'],
  face: ['face load', 'face loads'],
  unused: ['unused slot', 'unused slots'],
};

function renderDispatch() {
  const { direct, tiled, updates } = growthDispatch(Number(grid.value));
  fillCounts(counts, [
    [direct, tiled].map(({ shape }) => shapeLabel(shape)),
    [direct, tiled].map(({ total }) => whole.format(total)),
    [whole.format(updates), whole.format(updates)],
    [direct, tiled].map(({ lanes }) => whole.format(lanes - updates)),
    [direct, tiled].map(({ loads }) => whole.format(loads)),
    [direct, tiled].map(({ loads }) => ratio.format(loads / updates)),
  ]);
}

function fillCounts(table, rows) {
  for (const [index, values] of rows.entries()) {
    const cells = table.rows[index].cells;
    for (const [column, value] of values.entries()) {
      cells[column + 1].textContent = value;
    }
  }
}

function renderTile() {
  const { origin, updates, lanes, faceLoads, columns, cells } =
    tiledWorkgroupSlice(
      Number(grid.value),
      group.value === 'last',
      Number(layer.value),
    );
  const tally = { update: 0, overhang: 0, face: 0, unused: 0 };
  const marks = cells.map(({ kind, voxel, sample }) => {
    tally[kind]++;
    const mark = document.createElement('span');
    mark.dataset.kind = kind;
    mark.title = names[kind][0];
    if (sample) {
      const target = coordinate(sample);
      mark.title += ' at ' + coordinate(voxel);
      if (voxel.some((value, axis) => value !== sample[axis])) {
        mark.title += ' · reads ' + target;
      }
    }
    return mark;
  });
  plate.style.setProperty('--tile-columns', String(columns));
  const summary = Object.entries(tally).filter(([, count]) => count > 0)
    .map(([kind, count]) => {
      const [singular, plural] = names[kind];
      return count + ' ' + (count === 1 ? singular : plural);
    }).join(', ');
  plate.setAttribute(
    'aria-label',
    layer.selectedOptions[0].text + ' with ' + summary,
  );
  plate.replaceChildren(...marks);
  el('workgroup-tile-summary').textContent = `Origin ${
    coordinate(origin)
  } · Writes from ${updates} of ${lanes} lanes`;
  el('workgroup-layer-summary').textContent = summary;
  el('workgroup-load-summary').textContent =
    `The group stages ${lanes} interior and ${faceLoads} face samples before its barrier.`;
}

function lastTiledLayer() {
  return Math.max(0, splitPlan.regions[0].size[Number(splitAxis.value)] - 1);
}

function resetSplitLayer() {
  splitLayer.max = String(splitGrid - 1);
  splitLayer.value = String(lastTiledLayer());
}

function renderSplitSlice() {
  const axis = Number(splitAxis.value);
  const index = Number(splitLayer.value);
  const { horizontal, vertical, regions } = splitGrowthSlice(
    splitPlan.regions,
    axis,
    index,
  );
  const label = `${axes[axis]} = ${index}`;
  el('workgroup-split-layer-value').textContent = label;
  splitLayer.setAttribute('aria-valuetext', `${axes[axis]} layer ${index}`);
  el('workgroup-split-horizontal').textContent = `${axes[horizontal]} →`;
  el('workgroup-split-vertical').textContent = `↑ ${axes[vertical]}`;

  const scale = (value) => `${100 * value / splitGrid}%`;
  const areas = regions.map(({ id, x, y, width, height }) => {
    const area = document.createElement('span');
    area.dataset.region = id;
    area.style.left = scale(x);
    area.style.bottom = scale(y);
    area.style.width = scale(width);
    area.style.height = scale(height);
    area.title = `${splitNames[id]} · ${
      whole.format(width * height)
    } voxels in this layer`;
    if (id === 'interior') {
      area.style.setProperty(
        '--tile-width',
        `${100 * tiledShape[horizontal] / width}%`,
      );
      area.style.setProperty(
        '--tile-height',
        `${100 * tiledShape[vertical] / height}%`,
      );
    }
    return area;
  });
  splitPlane.replaceChildren(...areas);
  const sliceCounts = regions.map(({ id, width, height }) =>
    `${splitNames[id]} ${whole.format(width * height)} voxels`
  );
  splitPlane.setAttribute(
    'aria-label',
    `${label} cross-section. ${sliceCounts.join(', ')}.`,
  );
  splitEdge.hidden = lastTiledLayer() === splitGrid - 1;
  splitEdge.textContent = index === splitGrid - 1
    ? 'Show last tiled layer'
    : 'Show outer layer';
}

function renderSplitDispatch() {
  const { tiled, updates } = growthDispatch(splitGrid);
  const {
    boundaryGroups,
    boundaryVoxels,
    dispatches,
    lanes,
    loads,
    regions,
    total,
  } = splitPlan;
  fillCounts(el('workgroup-split-counts'), [
    [1, dispatches].map(whole.format),
    [tiled.total, total].map(whole.format),
    [tiled.lanes - updates, lanes - updates].map(whole.format),
    [tiled.loads, loads].map(whole.format),
    [tiled.loads / updates, loads / updates].map(ratio.format),
  ]);
  const tiles = total - boundaryGroups;
  el('workgroup-split-groups').textContent = boundaryGroups
    ? `${whole.format(tiles)} tiled groups · ${
      whole.format(boundaryGroups)
    } direct groups for ${whole.format(boundaryVoxels)} boundary voxels`
    : `${whole.format(tiles)} tiled groups cover the grid.`;
  const difference = loads - tiled.loads;
  el('workgroup-split-summary').textContent = difference
    ? `${percent.format(100 * Math.abs(difference) / tiled.loads)}% ${
      difference < 0 ? 'fewer' : 'more'
    } modeled loads with the split.`
    : 'Both paths have the same modeled loads.';
  splitStudy.hidden = !splitStudyEdges.has(splitGrid) || splitReservedXTiles > 0;
  splitStudy.href = `./paired-profile-study.html?split-grid=${splitGrid}#halite-beryl-split`;
  fixedXStudy.hidden = splitGrid !== fixedXSlabEdge || splitWidth.value === '40';
  widthSweepStudy.hidden = splitGrid !== fixedXSlabEdge;
  splitKey.replaceChildren(...regions.map(({ id, voxels }) => {
    const item = document.createElement('li');
    item.dataset.region = id;
    const count = document.createElement('strong');
    count.textContent = whole.format(voxels);
    item.append(splitNames[id] + ' ', count);
    return item;
  }));
}

function renderGrid() {
  const size = Number(grid.value);
  const fixedX = size === fixedXSlabEdge;
  splitWidthControl.hidden = !(isSplit && fixedX);
  if (isSplit) {
    const reservedXTiles = fixedX ? fixedXSlabSweepWidths.indexOf(Number(splitWidth.value)) : 0;
    const gridChanged = splitGrid !== size;
    if (gridChanged || splitReservedXTiles !== reservedXTiles) {
      splitGrid = size;
      splitReservedXTiles = reservedXTiles;
      splitPlan = splitGrowthDispatch(size, reservedXTiles);
      if (gridChanged) resetSplitLayer();
      renderSplitDispatch();
    }
    renderSplitSlice();
  } else {
    renderDispatch();
    renderTile();
  }
}

function showView(split) {
  isSplit = split;
  tileView.setAttribute('aria-pressed', String(!split));
  splitView.setAttribute('aria-pressed', String(split));
  el('workgroup-tile-view').hidden = split;
  el('workgroup-split-view').hidden = !split;
  el('workgroup-position-control').hidden = split;
  el('workgroup-layer-control').hidden = split;
  renderGrid();
}

const depth = tiledShape[2];
layer.add(new Option('−Z face', -1));
for (let z = 0; z < depth; z++) layer.add(new Option('Z = ' + z, z));
layer.add(new Option('+Z face', depth));
layer.value = '0';
grid.addEventListener('change', renderGrid);
splitWidth.addEventListener('change', renderGrid);
tileView.addEventListener('click', () => showView(false));
splitView.addEventListener('click', () => showView(true));
group.addEventListener('change', renderTile);
layer.addEventListener('change', renderTile);
splitAxis.addEventListener('change', () => {
  resetSplitLayer();
  renderSplitSlice();
});
splitLayer.addEventListener('input', renderSplitSlice);
splitEdge.addEventListener('click', () => {
  splitLayer.value = Number(splitLayer.value) === splitGrid - 1
    ? lastTiledLayer()
    : splitGrid - 1;
  renderSplitSlice();
});
const options = new URLSearchParams(location.search);
const requestedStage = options.get('x-slab-step');
if (fixedXSlabStartSteps.some(step => String(step) === requestedStage)) {
  const target = new URL(fixedXStudy.href);
  target.searchParams.set('x-slab-step', requestedStage);
  fixedXStudy.href = target.href;
}
const requestedGrid = options.get('workgroup-grid');
if ([...grid.options].some((option) => option.value === requestedGrid)) {
  grid.value = requestedGrid;
}
const startSplit = options.get('workgroups') === 'split';
const requestedWidth = options.get('workgroup-x-slab');
const openXSlab = startSplit && Number(grid.value) === fixedXSlabEdge &&
  [...splitWidth.options].some(option => option.value === requestedWidth);
if (openXSlab) {
  splitWidth.value = requestedWidth;
  splitAxis.value = '0';
}
showView(startSplit);
if (openXSlab) {
  splitLayer.value = String(splitPlan.regions[0].size[0]);
  renderSplitSlice();
}
el('workgroup-explorer').hidden = false;
