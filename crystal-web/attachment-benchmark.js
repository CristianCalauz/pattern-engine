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

// The fused-profile runs use separate passes first, then the fused tile and merge passes.
const pairedFields = {
  'single-fresh': {
    gpuSpan: [[11.744, 12.544], [9.152, 9.216]],
    chart: [[2.20, 3.00], [2.40, 2.90]],
    maxError: 6.045e-7,
  },
  'single-grown': {
    gpuSpan: [[11.872, 13.664], [8.864, 10.048]],
    chart: [[2.80, 3.90], [3.00, 3.70]],
    maxError: 8.502e-7,
  },
  'pair-fresh': {
    gpuSpan: [[11.680, 11.936], [9.056, 9.216]],
    chart: [[2.50, 3.40], [2.60, 3.40]],
    maxError: 5.239e-7,
  },
  'pair-grown': {
    gpuSpan: [[11.520, 12.128], [8.992, 9.152]],
    chart: [[2.50, 4.00], [2.60, 3.80]],
    maxError: 2.478e-6,
  },
};

export function mountAttachmentBenchmark(panel, link) {
  const eligible = panel.querySelector('#attachment-benchmark-count');
  const countFormat = new Intl.NumberFormat('en');
  mountRecordedBenchmark(panel, link, attachmentFields, {
    gpuPass: { unit: 'µs', limit: 7 },
    chart: { unit: 'ms', limit: 3.5 },
  }, (field) => {
    eligible.textContent = countFormat.format(field.eligible);
  });
}

export function mountPairedProfileBenchmark(panel, link) {
  const error = panel.querySelector('#paired-profile-error');
  mountRecordedBenchmark(panel, link, pairedFields, {
    gpuSpan: { unit: 'µs', limit: 15 },
    chart: { unit: 'ms', limit: 5 },
  }, (field) => {
    error.textContent = field.maxError.toExponential(3);
  });
}

function mountRecordedBenchmark(panel, link, fields, metrics, renderValidation) {
  const select = panel.querySelector('select');
  const summary = panel.querySelector('summary');

  function render() {
    const field = fields[select.value];
    renderValidation(field);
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
