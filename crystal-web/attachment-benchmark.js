// Ranges of run medians from the Chrome attachment benchmark in the development log.
// Each metric holds [minimum, maximum] for the workgroup tree, then the direct subgroup.
const fields = {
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

const metrics = {
  gpuPass: { unit: 'µs', limit: 7 },
  chart: { unit: 'ms', limit: 3.5 },
};

export function mountAttachmentBenchmark(panel, link) {
  const select = panel.querySelector('select');
  const eligible = panel.querySelector('#attachment-benchmark-count');
  const summary = panel.querySelector('summary');
  const countFormat = new Intl.NumberFormat('en');

  function render() {
    const field = fields[select.value];
    eligible.textContent = countFormat.format(field.eligible);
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

  select.addEventListener('change', render);
  link.addEventListener('click', () => {
    panel.open = true;
    summary.focus({ preventScroll: true });
  });
  if (location.hash === link.hash) panel.open = true;
  render();
}
