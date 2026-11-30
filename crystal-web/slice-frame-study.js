import { adaptiveBurstPolicy } from './adaptive-growth.js';
import { downloadJson } from './download-json.js';
import { playbackGateDecisions } from './playback-frame-trace.js';
import { createPlaybackTimeline } from './playback-timeline.js';
import { medianP95Phases, p95SlicePhases } from './slice-frame-metrics.js';

const el = (id) => document.getElementById(id);
const batches = [
  { id: 2, label: '2 steps' },
  { id: 4, label: '4 steps' },
  { id: 8, label: '8 steps' },
  { id: 'adaptive', label: 'Adaptive' },
];
const ms = (value) => Number.isFinite(value) ? value.toFixed(1) + ' ms' : '—';

function element(tag, name, text) {
  const node = document.createElement(tag);
  if (name) node.className = name;
  if (text) node.textContent = text;
  return node;
}

function renderBars(conditions, axisMax) {
  const chart = el('slice-frame-bars');
  chart.replaceChildren();
  for (const { id, label, phases } of conditions) {
    const row = element('div', 'slice-frame-row');
    row.dataset.batch = id;
    const track = element('div', 'slice-frame-stack');
    track.setAttribute('aria-hidden', 'true');
    if (phases) {
      for (
        const [phase, length] of [
          ['before', phases.beforeSubmission],
          ['after', phases.afterSubmission],
        ]
      ) {
        const segment = element('span', 'slice-frame-' + phase);
        segment.style.width = (length / axisMax) * 100 + '%';
        track.append(segment);
      }
    }
    const total = element('span', 'slice-frame-total');
    total.append(element('span', 'sr-only', 'Total '), ms(phases?.total));
    const split = phases
      ? ms(phases.beforeSubmission) + ' before · ' +
        ms(phases.afterSubmission) + ' after'
      : 'No timed response';
    row.append(
      element('span', 'slice-frame-batch', label),
      track,
      total,
      element('span', 'slice-frame-split', split),
    );
    chart.append(row);
  }
}

function renderCapture(report, phases) {
  const details = el('slice-frame-values');
  details.replaceChildren();
  for (
    const [label, value] of [
      ['P95 response', ms(phases?.total)],
      ['Input to submission', ms(phases?.beforeSubmission)],
      ['Submission to completion', ms(phases?.afterSubmission)],
      [
        'Growth throughput',
        report.rates.growth_steps_per_second.toFixed(1) + ' steps/s',
      ],
      [
        'Completed inputs',
        report.slice_response.completed + '/' + report.slice_response.requested,
      ],
    ]
  ) {
    const row = element('div');
    row.append(element('dt', '', label), element('dd', '', value));
    details.append(row);
  }
}

function showTimingStudy(adapters) {
  const adapter = el('slice-frame-adapter');
  const batch = el('slice-frame-batch');
  const repeat = el('slice-frame-repeat');
  const timelinePanel = el('slice-frame-timeline');
  let timeline;
  const results = new Map(adapters.map(({ id, captures }) => [
    id,
    batches.map((batch) => {
      const runs = captures.filter(({ report }) =>
        report.growth_batch === batch.id
      );
      return {
        ...batch,
        runs,
        phases: medianP95Phases(runs.map(({ report }) => report)),
      };
    }),
  ]));
  const largestTotal = Math.max(
    ...[...results.values()].flat().map(({ phases }) => phases?.total ?? 0),
  );
  const axisMax = Math.max(40, Math.ceil(largestTotal / 40) * 40);
  const ticks = element('div');
  for (let index = 0; index <= 4; index++) {
    ticks.append(element('span', '', String(index * axisMax / 4)));
  }
  el('slice-frame-axis').append(ticks, element('span', '', 'ms'));

  adapter.replaceChildren(
    ...adapters.map(({ label, id }) => new Option(label, id)),
  );
  adapter.value = results.has('radeon') ? 'radeon' : adapters[0].id;
  batch.replaceChildren(
    ...batches.map(({ label, id }) => new Option(label, id)),
  );
  batch.value = '8';

  const selectedRuns = () =>
    results.get(adapter.value)
      .find(({ id }) => String(id) === batch.value).runs;
  const selectedReport = () =>
    selectedRuns()
      .find((run) => run.repeat === Number(repeat.value)).report;

  function updateCapture() {
    const report = selectedReport();
    const phases = p95SlicePhases(report);
    renderCapture(report, phases);
    if (timelinePanel.open) {
      timeline ??= createPlaybackTimeline(el('slice-frame-timeline-view'));
      timeline.show(report, phases?.index);
    }
  }

  function updateBatch() {
    const previous = repeat.value;
    const runs = selectedRuns();
    repeat.replaceChildren(
      ...runs.map(({ repeat }) => new Option(String(repeat), repeat)),
    );
    if (runs.some(({ repeat }) => String(repeat) === previous)) {
      repeat.value = previous;
    }
    for (const row of el('slice-frame-bars').children) {
      row.toggleAttribute('data-selected', row.dataset.batch === batch.value);
    }
    updateCapture();
  }

  function updateAdapter() {
    renderBars(results.get(adapter.value), axisMax);
    updateBatch();
  }

  adapter.addEventListener('change', updateAdapter);
  batch.addEventListener('change', updateBatch);
  repeat.addEventListener('change', updateCapture);
  timelinePanel.addEventListener('toggle', () => {
    if (timelinePanel.open) updateCapture();
  });
  el('slice-frame-download').addEventListener('click', () => {
    downloadJson(
      'pattern-engine-slice-timing-' + adapter.value + '-' + batch.value +
        '-repeat-' + repeat.value + '.json',
      selectedReport(),
    );
  });
  updateAdapter();
  el('slice-frame-controls').hidden =
    el('slice-frame-results').hidden =
    timelinePanel.hidden =
      false;
}

async function loadTimingStudy() {
  const status = el('slice-frame-status');
  status.hidden = false;
  try {
    const response = await fetch(
      new URL('./slice-frame-study-data.json', import.meta.url),
    );
    if (!response.ok) throw new Error('Capture archive unavailable.');
    const { adapters } = await response.json();
    showTimingStudy(adapters);
    status.hidden = true;
  } catch {
    status.textContent = 'Could not load the frame timing captures.';
  }
}

const observer = new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  loadTimingStudy();
}, { rootMargin: '350px' });
observer.observe(el('slice-frame-timing'));

function showBurstFrameTrace({ captures }) {
  if (!captures.length) throw new Error('Archive contains no captures');
  const runs = captures.map(({ repeat, report }) => {
    let longestWait = -1;
    let inputIndex;
    report.slice_inputs.forEach((input, index) => {
      if (input.frame_ready_ms === null) return;
      const wait = input.frame_submitted_ms - input.input_ms;
      if (wait <= longestWait) return;
      longestWait = wait;
      inputIndex = index;
    });
    return { repeat, report, longestWait, inputIndex };
  });
  const picker = el('burst-frame-trace-run');
  const timeline = createPlaybackTimeline(el('burst-frame-trace-view'));
  picker.replaceChildren(...runs.map(({ repeat, report }, index) => {
    const label = adaptiveBurstPolicy(report.growth_batch)?.label ??
      'Adaptive';
    return new Option(`${label} · Repeat ${repeat}`, index);
  }));
  picker.selectedIndex = runs.reduce(
    (worst, { longestWait }, index) =>
      longestWait > runs[worst].longestWait ? index : worst,
    0,
  );
  const showRun = () => {
    const { report, inputIndex } = runs[picker.selectedIndex];
    timeline.show(report, inputIndex, { inspect: true, focus: false });
  };
  picker.addEventListener('change', showRun);
  el('burst-frame-trace-download').addEventListener('click', () => {
    const { report, repeat } = runs[picker.selectedIndex];
    downloadJson(
      `pattern-engine-frame-trace-${report.growth_batch}-${repeat}.json`,
      report,
    );
  });
  showRun();
}

function showGateEvidence({ adapters }) {
  const rows = el('burst-gate-evidence-rows');
  const runs = [];
  for (const { id, intervals } of adapters) {
    const label = id === 'geforce' ? 'GeForce' : 'Radeon';
    for (const { interval, captures } of intervals) {
      let ordinary = 0;
      let chart = 0;
      for (const { repeat, report } of captures) {
        const decisions = playbackGateDecisions(report.frame_trace);
        const chartCaps = decisions.filter(({ source }) =>
          source.sampled_chart
        );
        chart += chartCaps.length;
        ordinary += decisions.length - chartCaps.length;
        const submitted = (chartCaps[0] ?? decisions[0])?.frame.submitted_ms;
        const inputIndex = Number.isFinite(submitted)
          ? report.slice_inputs.findIndex((input) =>
            input.frame_submitted_ms === submitted
          )
          : -1;
        runs.push({
          id,
          label,
          interval,
          repeat,
          report,
          inputIndex,
          hasChartEvidence: chartCaps.length > 0,
        });
      }
      const row = rows.insertRow();
      const heading = element('th', '', `${label} · ${interval} ms`);
      heading.scope = 'row';
      row.append(heading);
      row.insertCell().textContent = ordinary;
      row.insertCell().textContent = chart;
    }
  }
  const picker = el('burst-gate-evidence-run');
  const timeline = createPlaybackTimeline(el('burst-gate-evidence-view'));
  picker.replaceChildren(
    ...runs.map(({ label, interval, repeat }, i) =>
      new Option(`${label} · ${interval} ms · Repeat ${repeat}`, i)
    ),
  );
  picker.selectedIndex = Math.max(
    0,
    runs.findIndex((run) => run.hasChartEvidence),
  );
  const showRun = () => {
    const { report, inputIndex } = runs[picker.selectedIndex];
    timeline.show(report, inputIndex, {
      inspect: inputIndex >= 0,
      focus: false,
    });
  };
  picker.addEventListener('change', showRun);
  el('burst-gate-evidence-download').addEventListener('click', () => {
    const { id, interval, repeat, report } = runs[picker.selectedIndex];
    downloadJson(
      `pattern-engine-gate-evidence-${id}-${interval}-${repeat}.json`,
      report,
    );
  });
  showRun();
}

function mountTracePanel(id, render) {
  const panel = el(id);
  const status = el(`${id}-status`);
  const results = el(`${id}-results`);
  let loading = false;
  async function loadOpenPanel() {
    if (!panel.open || loading || !results.hidden) return;
    loading = true;
    status.textContent = 'Loading frame traces…';
    status.hidden = false;
    try {
      const response = await fetch(
        new URL(`./${id}-study-data.json`, import.meta.url),
      );
      if (!response.ok) throw new Error('Archive unavailable');
      render(await response.json());
      results.hidden = false;
      status.hidden = true;
    } catch {
      status.textContent =
        'The frame traces could not be loaded. Reopen this panel to retry.';
    } finally {
      loading = false;
    }
  }
  panel.addEventListener('toggle', loadOpenPanel);
  loadOpenPanel();
}

mountTracePanel('burst-frame-trace', showBurstFrameTrace);
mountTracePanel('burst-gate-evidence', showGateEvidence);
