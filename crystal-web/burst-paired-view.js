import { burstPairMetrics } from './burst-paired-metrics.js';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('en', {
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});

export function formatBurstDelta(value) {
  return Number.isFinite(value) ? signed.format(value) : '—';
}

function renderBurstMetricRows(target, valuesFor) {
  target.replaceChildren(...burstPairMetrics.map((metric) => {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.textContent = metric.label;
    heading.scope = 'row';
    row.append(heading);
    for (const value of valuesFor(metric)) row.insertCell().textContent = value;
    return row;
  }));
}

export function renderBurstPairRows(target, pair) {
  renderBurstMetricRows(target, ({ id, read }) => {
    const values = [read(pair.combined), read(pair.ordinary)];
    return [
      ...values.map((value) =>
        Number.isFinite(value) ? number.format(value) : '—'
      ),
      formatBurstDelta(pair.delta[id]),
    ];
  });
}

export function renderBurstOrderRows(target, { combinedFirst, ordinaryFirst }) {
  renderBurstMetricRows(target, ({ id }) => [
    formatBurstDelta(combinedFirst.delta[id]),
    formatBurstDelta(ordinaryFirst.delta[id]),
  ]);
}
