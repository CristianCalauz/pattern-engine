import { downloadJson } from './download-json.js';
import { createPlaybackTimeline } from './playback-timeline.js';

const el = (id) => document.getElementById(id);
const archiveFile = new URL(
  './slice-response-study-data.json',
  import.meta.url,
);
const batches = [
  { id: 2, label: '2 steps', mark: '2' },
  { id: 4, label: '4 steps', mark: '4' },
  { id: 8, label: '8 steps', mark: '8' },
  { id: 'adaptive', label: 'Adaptive', mark: 'A' },
];

function timingRange(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const lower = Math.floor((sorted.length - 1) / 2);
  const upper = Math.ceil((sorted.length - 1) / 2);
  return {
    min: sorted[0],
    median: (sorted[lower] + sorted[upper]) / 2,
    max: sorted.at(-1),
  };
}

function summarize(captures) {
  return batches.map((batch) => {
    const runs = captures.filter(({ report }) =>
      report.growth_batch === batch.id
    );
    return {
      ...batch,
      runs,
      throughput: timingRange(
        runs.map(({ report }) => report.rates.growth_steps_per_second),
      ),
      latency: timingRange(
        runs.map(({ report }) => report.slice_response.p95_ms),
      ),
      completed: runs.reduce(
        (sum, { report }) => sum + report.slice_response.completed,
        0,
      ),
      requested: runs.reduce(
        (sum, { report }) => sum + report.slice_response.requested,
        0,
      ),
    };
  });
}

const metric = (value, unit) =>
  Number.isFinite(value) ? value.toFixed(1) + ' ' + unit : '—';

function renderPlot(conditions, { xMax, yMax }) {
  const plot = el('slice-study-plot');
  plot.replaceChildren();
  for (const { id, label, mark, throughput, latency } of conditions) {
    if (!throughput || !latency) continue;
    const point = document.createElement('div');
    point.className = 'slice-study-point';
    point.dataset.batch = id;
    point.toggleAttribute('data-adaptive', id === 'adaptive');
    point.title = [
      label,
      metric(throughput.median, 'steps/s'),
      metric(latency.median, 'ms p95'),
    ].join(' · ');
    const variables = {
      '--x': throughput.median / xMax,
      '--y': 1 - latency.median / yMax,
      '--x-min': throughput.min / xMax,
      '--x-span': (throughput.max - throughput.min) / xMax,
      '--y-top': 1 - latency.max / yMax,
      '--y-span': (latency.max - latency.min) / yMax,
    };
    for (const [name, position] of Object.entries(variables)) {
      point.style.setProperty(name, position * 100 + '%');
    }
    for (const type of ['range-x', 'range-y', 'marker', 'label']) {
      const item = document.createElement('span');
      item.className = 'slice-study-' + type;
      if (type === 'label') item.textContent = mark;
      point.append(item);
    }
    plot.append(point);
  }
}

function renderTable(conditions) {
  const body = el('slice-study-rows');
  body.replaceChildren();
  for (
    const { id, label, throughput, latency, completed, requested } of conditions
  ) {
    const row = body.insertRow();
    row.dataset.batch = id;
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    row.insertCell().textContent = metric(throughput?.median, 'steps/s');
    row.insertCell().textContent = metric(latency?.median, 'ms');
    row.insertCell().textContent = completed + '/' + requested;
  }
}

function showStudy(adapters) {
  const adapter = el('slice-study-adapter');
  const batch = el('slice-study-batch');
  const repeat = el('slice-study-repeat');
  const selectedRun = el('slice-study-run');
  const timelinePanel = el('study-capture-timeline');
  let timeline;
  const adapterResults = new Map(
    adapters.map(({ id, captures }) => [id, summarize(captures)]),
  );
  const conditions = [...adapterResults.values()].flat();
  const paddedMax = (values) =>
    Math.ceil((Math.max(0, ...values) + 17) / 40) * 40;
  const axis = {
    xMax: paddedMax(conditions.map(({ throughput }) => throughput?.max ?? 0)),
    yMax: paddedMax(conditions.map(({ latency }) => latency?.max ?? 0)),
  };
  for (let i = 0; i <= 4; i++) {
    for (
      const [id, value] of [
        ['slice-study-x-ticks', i * axis.xMax / 4],
        ['slice-study-y-ticks', (4 - i) * axis.yMax / 4],
      ]
    ) {
      const tick = document.createElement('span');
      tick.textContent = value;
      el(id).append(tick);
    }
  }
  adapter.replaceChildren(
    ...adapters.map(({ label, id }) => new Option(label, id)),
  );
  batch.replaceChildren(
    ...batches.map(({ label, id }) => new Option(label, id)),
  );
  batch.value = 'adaptive';

  const runs = () =>
    adapterResults.get(adapter.value)
      .find(({ id }) => String(id) === batch.value).runs;
  const report = () =>
    runs().find((item) => item.repeat === Number(repeat.value)).report;

  function updateTimeline() {
    if (!timelinePanel.open) return;
    timeline ??= createPlaybackTimeline(el('study-capture-timeline-view'));
    timeline.show(report());
  }

  function updateRun() {
    const { rates, slice_response: response } = report();
    selectedRun.textContent = [
      metric(rates.growth_steps_per_second, 'steps/s'),
      metric(response.p95_ms, 'ms p95'),
      response.completed + '/' + response.requested + ' inputs',
    ].join(' · ');
    updateTimeline();
  }

  function updateBatch() {
    const previous = repeat.value;
    repeat.replaceChildren(
      ...runs().map(({ repeat }) => new Option(String(repeat), repeat)),
    );
    if (runs().some(({ repeat }) => String(repeat) === previous)) {
      repeat.value = previous;
    }
    for (
      const node of document.querySelectorAll(
        '#slice-study-results [data-batch]',
      )
    ) {
      node.toggleAttribute('data-selected', node.dataset.batch === batch.value);
    }
    updateRun();
  }

  function updateAdapter() {
    const conditions = adapterResults.get(adapter.value);
    renderPlot(conditions, axis);
    renderTable(conditions);
    updateBatch();
  }

  adapter.addEventListener('change', updateAdapter);
  batch.addEventListener('change', updateBatch);
  repeat.addEventListener('change', updateRun);
  timelinePanel.addEventListener('toggle', updateTimeline);
  el('slice-study-download').addEventListener('click', () => {
    downloadJson(
      'pattern-engine-slice-response-' + adapter.value + '-' + batch.value +
        '-repeat-' + repeat.value + '.json',
      report(),
    );
  });
  updateAdapter();
  el('slice-study-controls').hidden = el('slice-study-results').hidden = false;
  timelinePanel.hidden = false;
}

async function loadStudy() {
  const status = el('slice-study-status');
  status.hidden = false;
  try {
    const response = await fetch(archiveFile);
    if (!response.ok) throw new Error('Capture archive unavailable.');
    const { adapters } = await response.json();
    showStudy(adapters);
    status.hidden = true;
  } catch {
    status.textContent = 'Could not load the capture charts.';
  }
}

const observer = new IntersectionObserver(([entry]) => {
  if (!entry.isIntersecting) return;
  observer.disconnect();
  loadStudy();
}, { rootMargin: '350px' });
observer.observe(el('slice-response'));
