import {
  growthDispatch,
  tiledShape,
  tiledWorkgroupSlice,
} from './growth-workgroups.js';

const el = (id) => document.getElementById(id);
const grid = el('workgroup-grid');
const group = el('workgroup-position');
const layer = el('workgroup-layer');
const plate = el('workgroup-plate');
const counts = el('workgroup-counts');
const whole = new Intl.NumberFormat('en');
const ratio = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });
const shapeLabel = (axes) => axes.join('×');
const coordinate = (axes) => '(' + axes.join(', ') + ')';
const names = {
  update: ['update', 'updates'],
  overhang: ['staged-only lane', 'staged-only lanes'],
  face: ['face load', 'face loads'],
  unused: ['unused slot', 'unused slots'],
};

function renderDispatch() {
  const { direct, tiled, updates } = growthDispatch(Number(grid.value));
  const rows = [
    [direct, tiled].map(({ shape }) => shapeLabel(shape)),
    [direct, tiled].map(({ total }) => whole.format(total)),
    [whole.format(updates), whole.format(updates)],
    [direct, tiled].map(({ lanes }) => whole.format(lanes - updates)),
    [direct, tiled].map(({ loads }) => whole.format(loads)),
    [direct, tiled].map(({ loads }) => ratio.format(loads / updates)),
  ];
  for (const [index, values] of rows.entries()) {
    const cells = counts.rows[index].cells;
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

const depth = tiledShape[2];
layer.add(new Option('−Z face', -1));
for (let z = 0; z < depth; z++) layer.add(new Option('Z = ' + z, z));
layer.add(new Option('+Z face', depth));
layer.value = '0';
grid.addEventListener('change', () => {
  renderDispatch();
  renderTile();
});
group.addEventListener('change', renderTile);
layer.addEventListener('change', renderTile);
renderDispatch();
renderTile();
el('workgroup-explorer').hidden = false;
