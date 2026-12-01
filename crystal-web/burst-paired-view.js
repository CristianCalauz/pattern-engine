import {
  burstPairMetrics,
  compareBurstRequest,
} from './burst-paired-metrics.js';
import { playbackSlicePlan } from './playback-capture.js';
import { p95SlicePhases } from './slice-frame-metrics.js';

const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('en', {
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});
const gates = ['combined', 'ordinary'];
const outcomeLabels = {
  completed: 'Completed',
  superseded: 'Superseded',
  'awaiting submission': 'Awaiting submission',
  'awaiting completion': 'Awaiting completion',
};
const requestTimings = [
  ['Schedule to input', 'scheduleDelay'],
  ['Input to submission', 'beforeSubmission'],
  ['Submission to completion', 'afterSubmission'],
  ['Total response', 'response'],
];

export function formatBurstDelta(value) {
  return Number.isFinite(value) ? signed.format(value) : '—';
}

function metricRow(label, values) {
  const row = document.createElement('tr');
  const heading = document.createElement('th');
  heading.textContent = label;
  heading.scope = 'row';
  row.append(heading);
  for (const value of values) row.insertCell().append(value);
  return row;
}

function renderBurstMetricRows(target, valuesFor) {
  target.replaceChildren(
    ...burstPairMetrics.map((metric) =>
      metricRow(metric.label, valuesFor(metric))
    ),
  );
}

function timelineButton(text, label, inspect) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'playback-timeline-link';
  button.textContent = text;
  button.setAttribute('aria-label', label);
  button.addEventListener('click', inspect);
  return button;
}

export function renderBurstPairRows(target, pair, inspectP95) {
  renderBurstMetricRows(target, ({ id, read }) => {
    const cells = gates.map((policy) => {
      const report = pair[policy];
      const value = read(report);
      const text = Number.isFinite(value) ? number.format(value) : '—';
      const input = id === 'p95' && inspectP95 && p95SlicePhases(report);
      if (!input) return text;
      return timelineButton(
        text,
        `Inspect ${policy} gate p95 response of ${text} ms in the timeline`,
        () => inspectP95(report, input.index),
      );
    });
    return [...cells, formatBurstDelta(pair.delta[id])];
  });
}

export function createBurstRequestComparison(panel, inspectInput) {
  const request = panel.querySelector('select');
  const rows = panel.querySelector('tbody');
  const change = panel.querySelector('output');
  let pair;

  function render() {
    const index = request.selectedIndex;
    const result = compareBurstRequest(pair, index);
    const outcomes = gates.map((gate) => {
      const outcome = outcomeLabels[result[gate].outcome];
      return timelineButton(
        outcome,
        `${outcome}. Inspect request ${
          index + 1
        } for the ${gate} gate in the timeline`,
        () => inspectInput(pair[gate], index),
      );
    });
    rows.replaceChildren(
      metricRow('Outcome', outcomes),
      ...requestTimings.map(([label, key]) =>
        metricRow(
          label,
          gates.map((gate) => {
            const value = result[gate][key];
            return value === null ? '—' : `${value.toFixed(1)} ms`;
          }),
        )
      ),
    );
    change.hidden = result.responseDelta === null;
    change.textContent = change.hidden
      ? ''
      : `Response change ${
        formatBurstDelta(result.responseDelta)
      } ms (ordinary minus combined)`;
  }

  request.addEventListener('change', render);
  return {
    show(nextPair) {
      pair = nextPair;
      if (!request.options.length) {
        request.replaceChildren(
          ...playbackSlicePlan('burst').map(
            ({ scheduled_ms, slice_percent }, index) => {
              const height = slice_percent > 0
                ? '+' + slice_percent
                : slice_percent;
              return new Option(
                `${index + 1} · ${height}% · ${scheduled_ms} ms`,
                index,
              );
            },
          ),
        );
      }
      render();
    },
  };
}

export function renderBurstOrderRows(target, { combinedFirst, ordinaryFirst }) {
  renderBurstMetricRows(target, ({ id }) => [
    formatBurstDelta(combinedFirst.delta[id]),
    formatBurstDelta(ordinaryFirst.delta[id]),
  ]);
}
