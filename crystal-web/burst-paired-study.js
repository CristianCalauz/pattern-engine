import {
  burstP95Requests,
  burstPairMetrics,
  burstResponsePhases,
  pairedBurstRuns,
  pairedTimestampRuns,
  summarizeBurstDeltas,
  summarizeMatchedBurstResponses,
  summarizeTailFrameWork,
  summarizeTimedBurstPair,
} from './burst-paired-metrics.js';
import {
  formatBurstDelta,
  renderBurstPairRows,
  renderBurstPhaseRows,
} from './burst-paired-view.js';
import { createBurstTailInspector } from './burst-tail-view.js';
import { downloadJson } from './download-json.js';
import { playbackSlicePlan } from './playback-capture.js';

const el = (id) => document.getElementById('burst-paired-' + id);
const phaseNumber = new Intl.NumberFormat('en', {
  maximumFractionDigits: 2,
  signDisplay: 'exceptZero',
});
const formatPhaseDelta = (value) =>
  Number.isFinite(value) ? phaseNumber.format(value) : '—';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function drawPlot(
  {
    id,
    unit,
    tick,
    readDelta = (pair) => pair.delta[id],
    format = formatBurstDelta,
  },
  groups,
  sharedLimit,
) {
  const target = el(id);
  const measured = groups.map(({ interval, pairs }) => ({
    interval,
    values: pairs.map((pair) => ({ pair, value: readDelta(pair) }))
      .filter(({ value }) => Number.isFinite(value)),
  }));
  const magnitudes = measured.flatMap(({ values }) =>
    values.map(({ value }) => Math.abs(value))
  );
  const limit = sharedLimit ??
    Math.ceil(Math.max(tick, ...magnitudes) / tick) * tick;
  const position = (value) => `${(value + limit) / (2 * limit) * 100}%`;
  const axis = element('div', '', 'study-axis');
  const ticks = element('div', '', 'study-pair-ticks');
  for (const tick of [-limit, 0, limit]) {
    ticks.append(element('span', format(tick)));
  }
  axis.setAttribute('aria-hidden', 'true');
  axis.append(ticks);
  target.replaceChildren(axis);

  const points = [];
  for (const { interval, values } of measured) {
    const row = element('div', '', 'study-chart-row study-completion-row');
    const lane = element('div', '', 'study-pair-lane');
    lane.setAttribute('aria-hidden', 'true');
    for (const [index, { pair, value }] of values.entries()) {
      const point = element('span', '', 'study-pair-point');
      point.style.left = position(value);
      point.style.top = `${10 + 80 * index / Math.max(1, values.length - 1)}%`;
      point.title = `Pair ${pair.number} · ${format(value)} ${unit}`;
      lane.append(point);
      points.push({ point, pair });
    }
    const value = element('span', '', 'study-pair-median');
    if (values.length) {
      const stats = summarizeBurstDeltas(values.map(({ value }) => value));
      const diamond = element('span', '', 'study-pair-diamond');
      diamond.style.left = position(stats.median);
      lane.append(diamond);
      const range = `range ${format(stats.min)} to ${format(stats.max)}`;
      value.title = `Median ${format(stats.median)} ${unit}, ${range} ${unit}`;
      value.append(
        element('span', 'Median ', 'sr-only'),
        format(stats.median),
        element('span', `, ${range}`, 'sr-only'),
      );
    } else {
      value.textContent = '—';
    }
    row.append(element('span', `${interval} ms`), lane, value);
    target.append(row);
  }
  return points;
}

function renderTailTable(table, groups, rows, headingLabel = 'Measure') {
  const heading = [
    headingLabel,
    ...groups.map(({ interval }) => `${interval} ms`),
  ];
  table.tHead.rows[0].replaceChildren(...heading.map((text) => {
    const cell = element('th', text);
    cell.scope = 'col';
    return cell;
  }));
  table.tBodies[0].replaceChildren(
    ...rows.map(([label, values]) => {
      const row = element('tr');
      const name = element('th', label);
      name.scope = 'row';
      row.append(name);
      for (const value of values) row.insertCell().textContent = value;
      return row;
    }),
  );
}

const countOf = (count, total) => total ? `${count}/${total}` : '—';

function renderTailOverlap(groups) {
  const metrics = [
    [
      'Same scheduled request at p95',
      ({ combined, ordinary }) => combined && ordinary,
      ({ combined, ordinary }) => combined.index === ordinary.index,
    ],
    [
      'Combined p95 completed by both',
      ({ combined }) => combined,
      ({ combined }) => combined.timing.responseDelta !== null,
    ],
    [
      'Ordinary p95 completed by both',
      ({ ordinary }) => ordinary,
      ({ ordinary }) => ordinary.timing.responseDelta !== null,
    ],
  ];
  renderTailTable(
    el('tail-overlap'),
    groups,
    metrics.map(
      ([label, hasRank, matches]) => [
        label,
        groups.map(({ pairs }) => {
          const eligible = pairs.map(({ p95 }) => p95).filter(hasRank);
          return countOf(eligible.filter(matches).length, eligible.length);
        }),
      ],
    ),
  );
}

function renderTailFrameWork(groups) {
  const totals = groups.map(({ pairs }) =>
    summarizeTailFrameWork(pairs.map(({ p95 }) => p95.ordinary))
  );
  renderTailTable(el('tail-frame-work'), groups, [
    [
      'Frames matched in both traces',
      totals.map(({ compared, shared }) => countOf(compared, shared)),
    ],
    [
      'More growth steps under ordinary',
      totals.map((summary) =>
        countOf(summary.moreOrdinarySteps, summary.compared)
      ),
    ],
    [
      'Chart sampled only under ordinary',
      totals.map((summary) =>
        countOf(summary.ordinaryChartOnly, summary.compared)
      ),
    ],
    [
      'Same step count and chart flag',
      totals.map((summary) => countOf(summary.sameWork, summary.compared)),
    ],
  ]);
}

function showComparison(blocks) {
  const groups = pairedBurstRuns(blocks).map(({ interval, pairs }) => ({
    interval,
    pairs: pairs.map((pair) => {
      const { requested, samples, stats } = summarizeMatchedBurstResponses(
        pair,
      );
      return {
        ...pair,
        requested,
        matched: samples.length,
        phases: stats,
        p95: burstP95Requests(pair),
      };
    }),
  }));
  const intervalPicker = el('interval');
  const pairPicker = el('pair');
  const tailInspector = createBurstTailInspector(el('tail-inspector'));
  renderTailOverlap(groups);
  renderTailFrameWork(groups);
  const points = burstPairMetrics.flatMap((metric) => drawPlot(metric, groups));
  const phaseValues = groups.flatMap(({ pairs }) =>
    pairs.flatMap(({ phases }) =>
      phases ? Object.values(phases).map(({ median }) => Math.abs(median)) : []
    )
  );
  const phaseLimit = Math.ceil(Math.max(1, ...phaseValues));
  for (const { id } of burstResponsePhases) {
    points.push(...drawPlot(
      {
        id: 'phase-' + id,
        unit: 'ms',
        readDelta: (pair) => pair.phases?.[id].median,
        format: formatPhaseDelta,
      },
      groups,
      phaseLimit,
    ));
  }
  intervalPicker.replaceChildren(
    ...groups.map(({ interval }) => new Option(`${interval} ms`, interval)),
  );

  const currentGroup = () =>
    groups.find(({ interval }) => String(interval) === intervalPicker.value);
  const currentPair = () =>
    currentGroup().pairs.find(({ number }) =>
      String(number) === pairPicker.value
    );
  function showPair() {
    const pair = currentPair();
    const interval = currentGroup().interval;
    tailInspector.show(pair, interval);
    renderBurstPairRows(el('rows'), pair, (report) => {
      tailInspector.inspect(report === pair.combined ? 'combined' : 'ordinary');
    });
    el('phase-sample').textContent =
      `${interval} ms · Pair ${pair.number} · ${pair.matched} of ${pair.requested} requests completed under both gates.`;
    renderBurstPhaseRows(el('phase-rows'), pair.phases, formatPhaseDelta);
    for (const { point, pair: plotted } of points) {
      point.toggleAttribute('data-selected', plotted === pair);
    }
  }
  function showInterval() {
    pairPicker.replaceChildren(
      ...currentGroup().pairs.map(({ number, block }) =>
        new Option(`${number} · Block ${block}`, number)
      ),
    );
    showPair();
  }
  showInterval();
  intervalPicker.addEventListener('change', showInterval);
  pairPicker.addEventListener('change', showPair);
  for (const policy of ['combined', 'ordinary']) {
    el(`download-${policy}`).addEventListener('click', () => {
      const { interval } = currentGroup();
      const pair = currentPair();
      downloadJson(
        `pattern-engine-radeon-${interval}ms-pair-${pair.number}-${policy}.json`,
        pair[policy],
      );
    });
  }
}

function selectStudyAdapter(adapter, groups, showGroups) {
  const labels = {
    radeon: 'Integrated Radeon',
    geforce: 'GeForce RTX 5070 Ti',
  };
  adapter.replaceChildren(
    ...[...new Set(groups.map((group) => group.adapter))].map((id) =>
      new Option(labels[id], id)
    ),
  );
  function showAdapter() {
    showGroups(
      groups.filter((group) => group.adapter === adapter.value)
        .sort((a, b) => a.interval - b.interval),
    );
  }
  adapter.addEventListener('change', showAdapter);
  showAdapter();
}

function showTimestampComparison(blocks) {
  const groups = blocks.map((block) => {
    const [{ interval, pairs }] = pairedBurstRuns([block]);
    return {
      adapter: block.adapter,
      interval,
      pairs: pairs.map((pair) => ({
        ...pair,
        timing: summarizeTimedBurstPair(pair),
      })),
    };
  });
  const metrics = ['gpu', 'completion'];
  const limit = Math.ceil(Math.max(
    1,
    ...groups.flatMap(({ pairs }) =>
      pairs.flatMap(({ timing }) =>
        timing.timed
          ? metrics.map((metric) => Math.abs(timing[metric].median))
          : []
      )
    ),
  ));
  selectStudyAdapter(el('timestamp-adapter'), groups, (selected) => {
    for (const metric of metrics) {
      drawPlot(
        {
          id: 'timestamp-' + metric,
          unit: 'ms',
          readDelta: (pair) => pair.timing[metric]?.median,
          format: formatPhaseDelta,
        },
        selected,
        limit,
      );
    }
    const counts = selected.map(({ pairs }) => ({
      shared: pairs.reduce((sum, pair) => sum + pair.timing.shared, 0),
      timed: pairs.reduce((sum, pair) => sum + pair.timing.timed, 0),
      sameWork: pairs.reduce((sum, pair) => sum + pair.timing.sameWork, 0),
      measured: pairs.filter((pair) => pair.timing.timed > 0).length,
      pairs: pairs.length,
    }));
    renderTailTable(el('timestamp-coverage'), selected, [
      [
        'Pairs in plots',
        counts.map(({ measured, pairs }) => countOf(measured, pairs)),
      ],
      [
        'Shared completions with both spans',
        counts.map(({ timed, shared }) => countOf(timed, shared)),
      ],
      [
        'Same growth steps and chart flag',
        counts.map(({ sameWork, timed }) => countOf(sameWork, timed)),
      ],
    ]);
  });
}

function renderFixedWorkCoverage(groups) {
  const countWork = (kind) =>
    groups.map(({ pairs }) =>
      pairs.reduce((sum, pair) => sum + pair.work[kind], 0)
    );
  renderTailTable(el('fixed-coverage'), groups, [
    [
      'Pairs with matching work',
      groups.map(({ pairs }) =>
        countOf(
          pairs.filter(({ sameWork }) => sameWork > 0).length,
          pairs.length,
        )
      ),
    ],
    [
      'Matching frames / shared completions',
      groups.map(({ pairs }) =>
        countOf(
          pairs.reduce((sum, pair) => sum + pair.sameWork, 0),
          pairs.reduce((sum, pair) => sum + pair.shared, 0),
        )
      ),
    ],
    ['Redraws', countWork('redraw')],
    ['Growth without chart', countWork('growth')],
    ['Chart sampled', countWork('chart')],
  ]);
}

function showTimestampOverhead(blocks, mode = 'overhead') {
  const fixed = mode === 'fixed';
  const growth = mode === 'growth';
  const prefix = mode + '-';
  const groups = blocks.map(({ adapter, interval, captures }) => ({
    adapter,
    interval,
    pairs: pairedTimestampRuns(captures),
  }));
  const growthKinds = [
    ['growth', 'Growth without chart'],
    ['chart', 'Growth with chart'],
  ];
  const plots = growth
    ? growthKinds.map(([kind]) => ({
      id: prefix + kind,
      unit: 'ms',
      readDelta: (pair) => pair.workCompletion[kind]?.median,
    }))
    : [
      {
        id: prefix + 'completion',
        unit: 'ms',
        readDelta: (pair) => pair.completion?.median,
      },
      {
        id: prefix + 'throughput',
        unit: 'steps/s',
        readDelta: (pair) => pair.throughput,
      },
    ];
  if (fixed) {
    plots.splice(1, 0, {
      id: 'fixed-matched',
      unit: 'ms',
      readDelta: (pair) => pair.matchedCompletion?.median,
    });
  }
  const limits = new Map();
  for (const unit of new Set(plots.map((plot) => plot.unit))) {
    const sameUnit = plots.filter((plot) => plot.unit === unit);
    const values = groups.flatMap(({ pairs }) =>
      pairs.flatMap((pair) => sameUnit.map((plot) => plot.readDelta(pair)))
    ).filter(Number.isFinite);
    limits.set(
      unit,
      Math.ceil(Math.max(
        1,
        ...values.map(Math.abs),
      )),
    );
  }
  selectStudyAdapter(el(prefix + 'adapter'), groups, (selected) => {
    for (const plot of plots) {
      drawPlot(
        { ...plot, format: formatPhaseDelta },
        selected,
        limits.get(plot.unit),
      );
    }
    if (growth) {
      const plan = playbackSlicePlan('growth');
      renderTailTable(
        el('growth-coverage'),
        selected,
        growthKinds.map(
          ([kind, label]) => {
            const planned = plan.filter(({ sampled_chart }) =>
              sampled_chart === (kind === 'chart')
            ).length;
            return [
              label,
              selected.map(({ pairs }) =>
                countOf(
                  pairs.reduce((sum, pair) =>
                    sum + pair.work[kind], 0),
                  pairs.length * planned,
                )
              ),
            ];
          },
        ),
        'Matched / planned',
      );
      return;
    }
    if (fixed) {
      renderFixedWorkCoverage(selected);
      return;
    }
    renderTailTable(el('overhead-coverage'), selected, [
      [
        'Pairs with shared completions',
        selected.map(({ pairs }) =>
          countOf(pairs.filter(({ shared }) => shared > 0).length, pairs.length)
        ),
      ],
      [
        'Shared completed requests',
        selected.map(({ pairs }) =>
          pairs.reduce((sum, pair) => sum + pair.shared, 0)
        ),
      ],
      [
        'Median change in completed requests',
        selected.map(({ pairs }) =>
          formatPhaseDelta(
            summarizeBurstDeltas(pairs.map(({ completed }) => completed))
              .median,
          )
        ),
      ],
    ]);
  });
}

function mountArchive(prefix, file, name, render) {
  const panel = el(prefix + 'experiment');
  const results = el(prefix + 'results');
  const status = el(prefix + 'status');
  let loading = false;
  async function loadOpenPanel() {
    if (!panel.open || loading || !results.hidden) return;
    loading = true;
    status.hidden = false;
    status.textContent = `Loading ${name}…`;
    try {
      const response = await fetch(new URL(file, import.meta.url));
      if (!response.ok) throw new Error('Archive unavailable.');
      const { blocks } = await response.json();
      render(blocks);
      results.hidden = false;
      status.hidden = true;
    } catch {
      status.textContent =
        `The ${name} could not be loaded. Reopen this panel to retry.`;
    } finally {
      loading = false;
    }
  }
  panel.addEventListener('toggle', loadOpenPanel);
  loadOpenPanel();
}

mountArchive(
  '',
  './burst-paired-study-data.json',
  'Radeon burst pairs',
  showComparison,
);
mountArchive(
  'timestamp-',
  './burst-timestamp-cadence-data.json',
  'timestamped burst pairs',
  showTimestampComparison,
);
mountArchive(
  'overhead-',
  './burst-timestamp-overhead-data.json',
  'timestamp overhead captures',
  showTimestampOverhead,
);
mountArchive(
  'fixed-',
  './burst-timestamp-fixed-work-data.json',
  'fixed growth batch captures',
  (blocks) => showTimestampOverhead(blocks, 'fixed'),
);
mountArchive(
  'growth-',
  './burst-timestamp-growth-data.json',
  'growth frame overhead captures',
  (blocks) => showTimestampOverhead(blocks, 'growth'),
);
