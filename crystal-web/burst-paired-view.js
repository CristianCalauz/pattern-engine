import {
  burstPairMetrics,
  burstResponsePhases,
  compareBurstRequest,
  summarizeBurstCompletions,
  summarizeMatchedBurstResponses,
} from './burst-paired-metrics.js';
import {
  hasPlaybackGpuTimestamps,
  playbackSlicePlan,
} from './playback-capture.js';
import { playbackSliceFrame } from './playback-frame-trace.js';
import { p95SlicePhases } from './slice-frame-metrics.js';
import { burstInputsPerGroup } from './slice-playback.js';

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
const completionLegend = {
  both: ['Both', '●'],
  combined: ['Combined only', 'C'],
  ordinary: ['Ordinary only', 'O'],
  neither: ['Neither', '–'],
};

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

export function renderBurstPhaseRows(target, stats, format = formatBurstDelta) {
  target.replaceChildren(
    ...burstResponsePhases.map(({ id, label }) => {
      const phase = stats?.[id];
      return metricRow(
        label,
        phase
          ? [
            `${format(phase.median)} ms`,
            `${format(phase.min)} to ${format(phase.max)} ms`,
          ]
          : ['—', '—'],
      );
    }),
  );
}

export function renderBurstRequestRows(
  target,
  pair,
  result,
  index,
  inspectGate,
) {
  const outcomes = gates.map((gate) => {
    const outcome = outcomeLabels[result[gate].outcome];
    return timelineButton(
      outcome,
      `${outcome}. Inspect request ${
        index + 1
      } for the ${gate} gate in the timeline`,
      () => inspectGate(gate),
    );
  });
  const rows = [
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
  ];
  if (gates.some((gate) => hasPlaybackGpuTimestamps(pair[gate]))) {
    rows.push(metricRow(
      'GPU pass span',
      gates.map((gate) => {
        const report = pair[gate];
        const ms = playbackSliceFrame(report, report.slice_inputs[index])?.frame
          .gpu_ms;
        return Number.isFinite(ms) ? `${ms.toFixed(3)} ms` : '—';
      }),
    ));
  }
  target.replaceChildren(...rows);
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
        `Inspect ${policy} gate p95 response of ${text} ms`,
        () => inspectP95(report, input.index),
      );
    });
    return [...cells, formatBurstDelta(pair.delta[id])];
  });
}

function completionMark() {
  const mark = document.createElement('span');
  mark.className = 'playback-completion-mark';
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}

function createBurstCompletionMap(panel, length, selectRequest) {
  const legend = panel.querySelector('.playback-request-counts');
  const grid = panel.querySelector('.playback-request-grid');
  const totals = {};
  for (const [outcome, [text, symbol]] of Object.entries(completionLegend)) {
    const entry = document.createElement('div');
    const term = document.createElement('dt');
    const count = document.createElement('dd');
    const mark = completionMark();
    mark.dataset.completion = outcome;
    mark.textContent = symbol;
    term.append(mark, text);
    entry.append(term, count);
    legend.append(entry);
    totals[outcome] = count;
  }
  grid.style.setProperty('--requests-per-burst', burstInputsPerGroup);
  const cells = Array.from({ length }, (_, index) => {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'playback-completion-request';
    radio.value = String(index);
    const mark = completionMark();
    label.append(radio, mark);
    grid.append(label);
    return { label, radio, mark };
  });
  grid.addEventListener('change', ({ target }) => selectRequest(target.value));
  return {
    show(pair) {
      const { counts, outcomes } = summarizeBurstCompletions(pair);
      for (const [outcome, count] of Object.entries(counts)) {
        totals[outcome].textContent = count;
      }
      outcomes.forEach((outcome, index) => {
        const { label, radio, mark } = cells[index];
        const [text, symbol] = completionLegend[outcome];
        const description = `Request ${index + 1} · ${text}`;
        mark.dataset.completion = outcome;
        mark.textContent = symbol;
        label.title = description;
        radio.setAttribute('aria-label', description);
      });
    },
    select(index) {
      cells[index].radio.checked = true;
    },
  };
}

function createPairedResponsePlot(panel) {
  const sample = panel.querySelector('.playback-latency-sample');
  const results = panel.querySelector('.playback-latency-results');
  const statsRows = panel.querySelector('.playback-latency-stats tbody');
  const phasePicker = panel.querySelector('#playback-latency-phase');
  const directions = panel.querySelector('.playback-latency-directions');
  const plot = panel.querySelector('.playback-latency-plot');
  const [leftTick, , rightTick] = panel.querySelectorAll(
    '.playback-latency-ticks span',
  );
  const points = new Map();
  let summary;
  let selectedIndex;
  let selectedPoint;
  const deltaText = (value) => `${formatBurstDelta(value)} ms`;

  function showSelection() {
    selectedPoint?.removeAttribute('data-selected');
    selectedPoint = points.get(selectedIndex);
    selectedPoint?.setAttribute('data-selected', '');
  }

  function drawPlot() {
    const { requested, samples, stats } = summary;
    const phase = phasePicker.value;
    const { negative, equal, positive } = stats[phase];
    directions.textContent =
      `Ordinary faster ${negative} · Tied ${equal} · Combined faster ${positive}`;
    const limit = Math.ceil(Math.max(
      1,
      ...Object.values(stats).map(({ min, max }) => Math.max(-min, max)),
    ));
    leftTick.textContent = deltaText(-limit);
    rightTick.textContent = deltaText(limit);

    const lanes = Array.from(
      { length: Math.ceil(requested / burstInputsPerGroup) },
      () => {
        const lane = document.createElement('div');
        lane.className = 'playback-latency-lane';
        return lane;
      },
    );
    points.clear();
    for (const entry of samples) {
      const { index } = entry;
      const delta = entry[phase];
      const point = document.createElement('span');
      point.className = 'playback-latency-point';
      point.style.left = `${(delta / limit + 1) * 50}%`;
      point.dataset.direction = Math.sign(delta);
      point.title = `Request ${index + 1} · ${deltaText(delta)}`;
      lanes[Math.floor(index / burstInputsPerGroup)].append(point);
      points.set(index, point);
    }
    plot.replaceChildren(...lanes);
    showSelection();
  }

  phasePicker.addEventListener('change', drawPlot);
  return {
    show(pair) {
      summary = summarizeMatchedBurstResponses(pair);
      const { requested, samples, stats } = summary;
      sample.textContent =
        `${samples.length} of ${requested} requests completed under both gates.`;
      results.hidden = !stats;
      if (!stats) {
        points.clear();
        statsRows.replaceChildren();
        plot.replaceChildren();
        showSelection();
        return;
      }
      renderBurstPhaseRows(statsRows, stats);
      drawPlot();
    },
    select(index) {
      selectedIndex = index;
      showSelection();
    },
  };
}

export function createBurstRequestComparison(panel, inspectInput) {
  const request = panel.querySelector('#playback-request-choice');
  const rows = panel.querySelector('#playback-request-rows');
  const change = panel.querySelector('output');
  const responsePlot = createPairedResponsePlot(
    panel.querySelector('.playback-paired-latency'),
  );
  let pair;
  let completionMap;

  function render() {
    const index = request.selectedIndex;
    completionMap.select(index);
    responsePlot.select(index);
    const result = compareBurstRequest(pair, index);
    renderBurstRequestRows(
      rows,
      pair,
      result,
      index,
      (gate) => inspectInput(pair[gate], index),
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
      if (!completionMap) {
        const plan = playbackSlicePlan('burst');
        request.replaceChildren(
          ...plan.map(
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
        completionMap = createBurstCompletionMap(
          panel.querySelector('.playback-request-map'),
          plan.length,
          (index) => {
            request.value = index;
            render();
          },
        );
      }
      completionMap.show(pair);
      responsePlot.show(pair);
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
