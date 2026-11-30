import { downloadJson } from './download-json.js';
import { createPlaybackTimeline } from './playback-timeline.js';

const el = (id) => document.getElementById(id);
const studies = [
  {
    section: 'slice-response',
    prefix: 'slice-study',
    timeline: 'study-capture-timeline',
    file: 'slice-response-study-data.json',
  },
  {
    section: 'slice-bursts',
    prefix: 'burst-study',
    timeline: 'burst-study-timeline',
    file: 'burst-study-data.json',
    burst: true,
  },
];
const batches = [
  { id: 2, label: '2 steps', mark: '2' },
  { id: 4, label: '4 steps', mark: '4' },
  { id: 8, label: '8 steps', mark: '8' },
  { id: 'adaptive', label: 'Adaptive', mark: 'A' },
];

function medianRange(values) {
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
      throughput: medianRange(
        runs.map(({ report }) => report.rates.growth_steps_per_second),
      ),
      latency: medianRange(
        runs.map(({ report }) => report.slice_response.p95_ms),
      ),
      completion: medianRange(
        runs.map(({ report: { slice_response: { completed, requested } } }) =>
          requested ? completed / requested * 100 : null
        ),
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

const percent = (value) =>
  Number.isFinite(value) ? value.toFixed(1) + '%' : '—';

function renderPlot(plot, conditions, { xMax, yMax }, burst) {
  plot.replaceChildren();
  for (
    const { id, label, mark, throughput, latency, completion } of conditions
  ) {
    const vertical = burst ? completion : latency;
    if (!throughput || !vertical) continue;
    const point = document.createElement('div');
    point.className = 'slice-study-point';
    point.dataset.batch = id;
    point.toggleAttribute('data-adaptive', id === 'adaptive');
    point.title = [
      label,
      metric(throughput.median, 'steps/s'),
      burst
        ? percent(vertical.median) + ' completed'
        : metric(vertical.median, 'ms p95'),
    ].join(' · ');
    const variables = {
      '--x': throughput.median / xMax,
      '--y': 1 - vertical.median / yMax,
      '--x-min': throughput.min / xMax,
      '--x-span': (throughput.max - throughput.min) / xMax,
      '--y-top': 1 - vertical.max / yMax,
      '--y-span': (vertical.max - vertical.min) / yMax,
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

function renderTable(body, conditions, burst) {
  body.replaceChildren();
  for (
    const { id, label, throughput, latency, completion, completed, requested }
      of conditions
  ) {
    const row = body.insertRow();
    row.dataset.batch = id;
    const heading = document.createElement('th');
    heading.scope = 'row';
    heading.textContent = label;
    row.append(heading);
    row.insertCell().textContent = metric(throughput?.median, 'steps/s');
    row.insertCell().textContent = metric(latency?.median, 'ms');
    row.insertCell().textContent = burst
      ? percent(completion?.median)
      : completed + '/' + requested;
  }
}

function showStudy(adapters, { prefix, timeline: timelineId, burst }) {
  const field = (suffix) => el(prefix + '-' + suffix);
  const adapter = field('adapter');
  const batch = field('batch');
  const repeat = field('repeat');
  const selectedRun = field('run');
  const results = field('results');
  const timelinePanel = el(timelineId);
  let timeline;
  const adapterResults = new Map(
    adapters.map(({ id, captures }) => [id, summarize(captures)]),
  );
  const conditions = [...adapterResults.values()].flat();
  const paddedMax = (values) =>
    Math.ceil((Math.max(0, ...values) + 17) / 40) * 40;
  const axis = {
    xMax: paddedMax(conditions.map(({ throughput }) => throughput?.max ?? 0)),
    yMax: burst
      ? 100
      : paddedMax(conditions.map(({ latency }) => latency?.max ?? 0)),
  };
  for (let i = 0; i <= 4; i++) {
    for (
      const [id, value] of [
        ['x-ticks', i * axis.xMax / 4],
        ['y-ticks', (4 - i) * axis.yMax / 4],
      ]
    ) {
      const tick = document.createElement('span');
      tick.textContent = value;
      field(id).append(tick);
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
    timeline ??= createPlaybackTimeline(el(timelineId + '-view'));
    timeline.show(report());
  }

  function updateRun() {
    const { rates, slice_response: response } = report();
    const metrics = [
      metric(rates.growth_steps_per_second, 'steps/s'),
      metric(response.p95_ms, 'ms p95'),
      response.completed + '/' + response.requested +
      (burst ? ' completed' : ' inputs'),
    ];
    if (burst) {
      metrics.push(response.superseded + ' superseded');
      const unfinished = response.unsubmitted_at_deadline +
        response.submitted_without_completion;
      if (unfinished) metrics.push(unfinished + ' unfinished at deadline');
    }
    selectedRun.textContent = metrics.join(' · ');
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
      const node of results.querySelectorAll('[data-batch]')
    ) {
      node.toggleAttribute('data-selected', node.dataset.batch === batch.value);
    }
    updateRun();
  }

  function updateAdapter() {
    const conditions = adapterResults.get(adapter.value);
    renderPlot(field('plot'), conditions, axis, burst);
    renderTable(field('rows'), conditions, burst);
    updateBatch();
  }

  adapter.addEventListener('change', updateAdapter);
  batch.addEventListener('change', updateBatch);
  repeat.addEventListener('change', updateRun);
  timelinePanel.addEventListener('toggle', updateTimeline);
  field('download').addEventListener('click', () => {
    downloadJson(
      'pattern-engine-slice-' + (burst ? 'burst-' : 'response-') +
        adapter.value + '-' + batch.value +
        '-repeat-' + repeat.value + '.json',
      report(),
    );
  });
  updateAdapter();
  field('controls').hidden = results.hidden = false;
  timelinePanel.hidden = false;
}

async function loadStudy(study) {
  const status = el(study.prefix + '-status');
  status.hidden = false;
  try {
    const response = await fetch(new URL(study.file, import.meta.url));
    if (!response.ok) throw new Error('Capture archive unavailable.');
    const { adapters } = await response.json();
    showStudy(adapters, study);
    status.hidden = true;
  } catch {
    status.textContent = 'Could not load the capture charts.';
  }
}

for (const study of studies) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return;
    observer.disconnect();
    loadStudy(study);
  }, { rootMargin: '350px' });
  observer.observe(el(study.section));
}
