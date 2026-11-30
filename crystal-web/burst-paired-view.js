import { burstPairMetrics } from './burst-paired-metrics.js';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('en', {
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});

export function formatBurstDelta(value) {
  return Number.isFinite(value) ? signed.format(value) : '—';
}

export function renderBurstPairRows(target, pair) {
  target.replaceChildren(...burstPairMetrics.map(({ id, label, read }) => {
    const row = document.createElement('tr');
    const heading = document.createElement('th');
    heading.textContent = label;
    heading.scope = 'row';
    row.append(heading);
    for (const report of [pair.combined, pair.ordinary]) {
      const value = read(report);
      row.insertCell().textContent = Number.isFinite(value)
        ? number.format(value)
        : '—';
    }
    row.insertCell().textContent = formatBurstDelta(pair.delta[id]);
    return row;
  }));
}
