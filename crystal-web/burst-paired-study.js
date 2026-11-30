import {
  burstPairMetrics,
  pairedBurstRuns,
  summarizeBurstDeltas,
} from './burst-paired-metrics.js';
import { downloadJson } from './download-json.js';

const el = (id) => document.getElementById('burst-paired-' + id);
const number = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const signed = new Intl.NumberFormat('en', {
  signDisplay: 'exceptZero',
  maximumFractionDigits: 1,
});

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function drawPlot(metric, groups) {
  const target = el(metric.id);
  const values = groups.flatMap(({ pairs }) =>
    pairs.map(({ delta }) => Math.abs(delta[metric.id]))
  );
  const limit = Math.ceil(Math.max(metric.tick, ...values) / metric.tick) *
    metric.tick;
  const position = (value) => `${(value + limit) / (2 * limit) * 100}%`;
  const axis = element('div', '', 'study-axis');
  const ticks = element('div', '', 'study-pair-ticks');
  for (const tick of [-limit, 0, limit]) {
    ticks.append(element('span', signed.format(tick)));
  }
  axis.setAttribute('aria-hidden', 'true');
  axis.append(ticks);
  target.replaceChildren(axis);

  const points = [];
  for (const { interval, pairs } of groups) {
    const row = element('div', '', 'study-chart-row study-completion-row');
    const lane = element('div', '', 'study-pair-lane');
    lane.setAttribute('aria-hidden', 'true');
    for (const [index, pair] of pairs.entries()) {
      const value = pair.delta[metric.id];
      const point = element('span', '', 'study-pair-point');
      point.style.left = position(value);
      point.style.top = `${10 + 80 * index / Math.max(1, pairs.length - 1)}%`;
      point.title = `Pair ${pair.number} · ${
        signed.format(value)
      } ${metric.unit}`;
      lane.append(point);
      points.push({ point, pair });
    }
    const stats = summarizeBurstDeltas(
      pairs.map(({ delta }) => delta[metric.id]),
    );
    const diamond = element('span', '', 'study-pair-diamond');
    diamond.style.left = position(stats.median);
    lane.append(diamond);
    const value = element('span', '', 'study-pair-median');
    value.append(
      element('span', 'Median ', 'sr-only'),
      signed.format(stats.median),
      element(
        'span',
        `, range ${signed.format(stats.min)} to ${signed.format(stats.max)}`,
        'sr-only',
      ),
    );
    row.append(element('span', `${interval} ms`), lane, value);
    target.append(row);
  }
  return points;
}

function showComparison(blocks) {
  const groups = pairedBurstRuns(blocks);
  const intervalPicker = el('interval');
  const pairPicker = el('pair');
  const points = burstPairMetrics.flatMap((metric) => drawPlot(metric, groups));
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
    el('rows').replaceChildren(
      ...burstPairMetrics.map(({ id, label, read }) => {
        const row = element('tr');
        const heading = element('th', label);
        heading.scope = 'row';
        row.append(
          heading,
          element('td', number.format(read(pair.combined))),
          element('td', number.format(read(pair.ordinary))),
          element('td', signed.format(pair.delta[id])),
        );
        return row;
      }),
    );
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

const panel = el('experiment');
const results = el('results');
const status = el('status');
let loading = false;
async function loadOpenPanel() {
  if (!panel.open || loading || !results.hidden) return;
  loading = true;
  status.hidden = false;
  status.textContent = 'Loading Radeon burst pairs…';
  try {
    const response = await fetch(
      new URL('./burst-paired-study-data.json', import.meta.url),
    );
    if (!response.ok) throw new Error('Archive unavailable.');
    const { blocks } = await response.json();
    showComparison(blocks);
    results.hidden = false;
    status.hidden = true;
  } catch {
    status.textContent =
      'The Radeon pairs could not be loaded. Reopen this panel to retry.';
  } finally {
    loading = false;
  }
}
panel.addEventListener('toggle', loadOpenPanel);
loadOpenPanel();
