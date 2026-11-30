import { pairedProfileResults } from './paired-profile-results.js';

// Ranges of run medians from the Chrome attachment benchmark in the development log.
// Each metric holds [minimum, maximum] for the workgroup tree, then the direct subgroup.
const attachmentFields = {
  'single-fresh': {
    eligible: 4232,
    gpuPass: [[5.98, 5.98], [5.06, 5.09]],
    chart: [[2.10, 2.40], [2.30, 2.40]],
  },
  'single-grown': {
    eligible: 87144,
    gpuPass: [[5.95, 5.98], [5.92, 5.92]],
    chart: [[1.60, 2.40], [1.60, 2.30]],
  },
  'pair-fresh': {
    eligible: 2688,
    gpuPass: [[5.92, 5.98], [5.41, 5.47]],
    chart: [[2.60, 3.10], [2.00, 2.90]],
  },
  'pair-grown': {
    eligible: 84188,
    gpuPass: [[5.95, 5.98], [5.63, 5.70]],
    chart: [[2.00, 2.20], [1.70, 2.70]],
  },
};

export function mountAttachmentBenchmark(panel, link) {
  const select = panel.querySelector('#attachment-benchmark-field');
  const eligible = panel.querySelector('#attachment-benchmark-count');
  const countFormat = new Intl.NumberFormat('en');
  mountRecordedBenchmark(panel, link, {
    gpuPass: { unit: 'µs', limit: 7 },
    chart: { unit: 'ms', limit: 3.5 },
  }, () => {
    const field = attachmentFields[select.value];
    eligible.textContent = countFormat.format(field.eligible);
    return field;
  });
}

export function mountPairedProfileBenchmark(panel, link) {
  const select = panel.querySelector('#paired-profile-field');
  const grid = panel.querySelector('#paired-profile-grid');
  const tileCount = panel.querySelector('#paired-profile-tiles');
  const dispatch = panel.querySelector('#paired-profile-dispatch');
  const staging = panel.querySelector('#paired-profile-bytes');
  const corner = panel.querySelector('.profile-corner-grid');
  const cornerLanes = panel.querySelector('#paired-profile-corner-lanes');
  const layers = panel.querySelector('#paired-profile-layers');
  const interfaces = panel.querySelector('#paired-profile-interfaces');
  const error = panel.querySelector('#paired-profile-error');
  const tileWidth = 32;
  const tileDepth = 2;
  mountRecordedBenchmark(panel, link, {
    gpuSpan: { unit: 'µs', limit: 40 },
    chart: { unit: 'ms', limit: 5 },
  }, () => {
    const edge = Number(grid.querySelector('input:checked').value);
    const field = pairedProfileResults[edge][select.value];
    const xTiles = Math.ceil(edge / tileWidth);
    const zTiles = Math.ceil(edge / tileDepth);
    const cornerWidth = edge - (xTiles - 1) * tileWidth;
    const cornerDepth = edge - (zTiles - 1) * tileDepth;
    const filledWidth = 100 * cornerWidth / tileWidth + '%';
    tileCount.textContent = xTiles * zTiles;
    dispatch.textContent = xTiles + ' across X × ' + zTiles + ' across Z';
    staging.textContent = 4 * (edge + edge + 1);
    cornerLanes.textContent = cornerWidth * cornerDepth;
    corner.style.setProperty('--corner-first-row', filledWidth);
    corner.style.setProperty('--corner-second-row', cornerDepth === tileDepth ? filledWidth : '0%');
    layers.textContent = edge;
    interfaces.textContent = edge + 1;
    error.textContent = field.maxError.toExponential(3);
    return field;
  });
}

function mountRecordedBenchmark(panel, link, metrics, renderField) {
  const summary = panel.querySelector('summary');

  function render() {
    const field = renderField();
    for (const section of panel.querySelectorAll('[data-metric]')) {
      const key = section.dataset.metric;
      const { unit, limit } = metrics[key];
      for (
        const [index, row] of section.querySelectorAll('[data-kernel]')
          .entries()
      ) {
        const [min, max] = field[key][index];
        const low = min.toFixed(2);
        const range = min === max ? low : low + '–' + max.toFixed(2);
        row.querySelector('strong').textContent = range + ' ' + unit;
        const track = row.querySelector('.attachment-timing-track');
        track.style.setProperty('--lower', 100 * min / limit + '%');
        track.style.setProperty('--upper', 100 * max / limit + '%');
      }
    }
  }

  for (const control of panel.querySelectorAll('select, input[type="radio"]')) {
    control.addEventListener('change', render);
  }
  link.addEventListener('click', () => {
    panel.open = true;
    summary.focus({ preventScroll: true });
  });
  if (location.hash === link.hash) panel.open = true;
  render();
}
