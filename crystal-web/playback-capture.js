import { downloadJson } from './download-json.js';

export const captureWindowMs = 6000;
export const captureStartStep = 96;

const chartLabels = {
  off: 'Off',
  interactive: 'Interactive',
  readback: 'Packed readback',
  resident: 'GPU-resident',
};

export function createPlaybackCapture(settings, startedAt) {
  const endsAt = startedAt + captureWindowMs;
  const growth = [];
  const charts = [];
  const inside = (at) => at >= startedAt && at < endsAt;
  return {
    startedAt,
    endsAt,
    growth(at, steps) {
      if (steps > 0 && inside(at)) {
        growth.push({ ready_ms: at - startedAt, steps });
      }
    },
    chart(at, step) {
      if (inside(at)) charts.push({ ready_ms: at - startedAt, step });
    },
    report() {
      const steps = growth.reduce((sum, batch) => sum + batch.steps, 0);
      const seconds = captureWindowMs / 1000;
      return {
        format: 'pattern-engine-playback-capture',
        schema_version: 1,
        ...settings,
        window_ms: captureWindowMs,
        completed: {
          growth_steps: steps,
          growth_batches: growth.length,
          last_growth_step: settings.workload.start_step + steps,
          chart_updates: charts.length,
        },
        rates: {
          growth_steps_per_second: steps / seconds,
          growth_batches_per_second: growth.length / seconds,
          chart_updates_per_second: settings.chart.sample_interval_ms === null
            ? null
            : charts.length / seconds,
        },
        growth_batches: growth.slice(),
        chart_updates: charts.slice(),
      };
    },
  };
}

export function playbackCapturesMatch(previous, latest) {
  const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  return equal(previous.workload, latest.workload) &&
    equal(previous.view, latest.view) &&
    (!previous.chart.viewport_px || !latest.chart.viewport_px ||
      equal(previous.chart.viewport_px, latest.chart.viewport_px));
}

const rate = (value) => value === null ? '—' : value.toFixed(1);

export function renderPlaybackCaptures(target, reports) {
  const table = document.createElement('table');
  table.createCaption().append('Recorded playback');
  table.caption.className = 'sr-only';
  const heading = table.createTHead().insertRow();
  const labels = reports.length === 2 ? ['Previous', 'Latest'] : ['Latest'];
  for (const label of ['Setting or rate', ...labels]) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    heading.append(cell);
  }
  const body = table.createTBody();
  const metrics = [
    ['Grid', (report) => report.workload.grid_edge + '³'],
    [
      'Batch',
      (report) =>
        report.growth_batch === 'adaptive'
          ? 'Adaptive'
          : report.growth_batch + ' steps',
    ],
    ['Chart', ({ chart }) =>
      chartLabels[chart.renderer] +
      (chart.sample_interval_ms === null
        ? (chart.transport ? ' + flow' : '')
        : ' · ' + chart.sample_interval_ms + ' ms')],
    ['Steps/s', (report) => rate(report.rates.growth_steps_per_second)],
    ['Batches/s', (report) => rate(report.rates.growth_batches_per_second)],
    [
      'Chart updates/s',
      (report) => rate(report.rates.chart_updates_per_second),
    ],
  ];
  for (const [label, value] of metrics) {
    const row = body.insertRow();
    const cell = document.createElement('th');
    cell.scope = 'row';
    cell.textContent = label;
    row.append(cell);
    for (const report of reports) row.insertCell().textContent = value(report);
  }
  const downloads = document.createElement('div');
  downloads.className = 'playback-capture-actions';
  for (const [index, report] of reports.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Download ' + labels[index].toLowerCase() + ' JSON';
    button.addEventListener('click', () => {
      const time = report.measured_at.replaceAll(':', '-');
      downloadJson(
        'pattern-engine-playback-' + report.workload.grid_edge + '-' + time +
          '.json',
        report,
      );
    });
    downloads.append(button);
  }
  target.replaceChildren(table);
  if (reports.length === 2) {
    const [previous, latest] = reports;
    const note = document.createElement('p');
    if (playbackCapturesMatch(previous, latest)) {
      const delta = latest.rates.growth_steps_per_second -
        previous.rates.growth_steps_per_second;
      note.textContent = 'Change in growth throughput ' +
        (delta > 0 ? '+' : '') + rate(delta) + ' steps/s';
    } else {
      note.textContent =
        'The starting field, camera, or viewport differs between these runs.';
    }
    target.append(note);
  }
  target.append(downloads);
}
