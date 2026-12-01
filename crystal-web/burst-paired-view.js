import { burstPairMetrics } from './burst-paired-metrics.js';
import { p95SlicePhases } from './slice-frame-metrics.js';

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
    for (const value of valuesFor(metric)) row.insertCell().append(value);
    return row;
  }));
}

export function renderBurstPairRows(target, pair, inspectP95) {
  renderBurstMetricRows(target, ({ id, read }) => {
    const cells = ['combined', 'ordinary'].map((policy) => {
      const report = pair[policy];
      const value = read(report);
      const text = Number.isFinite(value) ? number.format(value) : '—';
      const input = id === 'p95' && inspectP95 && p95SlicePhases(report);
      if (!input) return text;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'playback-p95';
      button.textContent = text;
      button.setAttribute(
        'aria-label',
        `Inspect ${policy} gate p95 response of ${text} ms in the timeline`,
      );
      button.addEventListener('click', () => inspectP95(report, input.index));
      return button;
    });
    return [...cells, formatBurstDelta(pair.delta[id])];
  });
}

export function renderBurstOrderRows(target, { combinedFirst, ordinaryFirst }) {
  renderBurstMetricRows(target, ({ id }) => [
    formatBurstDelta(combinedFirst.delta[id]),
    formatBurstDelta(ordinaryFirst.delta[id]),
  ]);
}
