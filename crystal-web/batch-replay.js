import { burstPlaybackSetupMatches } from './burst-paired-metrics.js';
import { downloadJson } from './download-json.js';
import {
  playbackSlicePlan,
  playbackSliceProtocol,
  validatePlaybackCapture,
} from './playback-capture.js';
import { nearestRank, rankedSliceResponses } from './slice-playback.js';

export const batchReplayRuns = [
  { batch: 8, label: '8 steps' },
  { batch: 'adaptive', label: 'Adaptive' },
];

export async function loadBatchReplay() {
  const response = await fetch(
    new URL('./slice-response-study-data.json', import.meta.url),
  );
  if (!response.ok) throw new Error('Batch archive unavailable.');
  const archive = await response.json();
  const radeon = archive.adapters.find(({ id }) => id === 'radeon');
  const reports = batchReplayRuns.map(({ batch }) =>
    validatePlaybackCapture(
      radeon.captures.find(({ repeat, report }) =>
        repeat === 1 && report.growth_batch === batch
      )?.report,
    )
  );
  const [reference, adaptive] = reports;
  const inputs = playbackSlicePlan('steady').length;
  if (
    !burstPlaybackSetupMatches(reference, adaptive) ||
    reference.workload.grid_edge !== 160 ||
    reference.view.mode !== 'attachment' ||
    reference.chart.renderer !== 'resident' ||
    reference.chart.sample_interval_ms !== 250 ||
    reports.some((report) =>
      playbackSliceProtocol(report) !== 'steady' ||
      report.slice_response.requested !== inputs
    )
  ) {
    throw new Error('Archived runs do not match the Halite batch comparison.');
  }
  return reports;
}

export function renderBatchReplay(target, reports, source, inspect) {
  const table = document.createElement('table');
  const title = target.querySelector('h3');
  table.setAttribute('aria-labelledby', title.id);
  const heading = table.createTHead().insertRow();
  for (
    const label of [
      'Measure',
      ...batchReplayRuns.map(({ label }) => label),
    ]
  ) {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = label;
    heading.append(cell);
  }
  const body = table.createTBody();
  const measurements = [
    [
      'Growth steps/s',
      (report) => report.rates.growth_steps_per_second.toFixed(1),
    ],
    ['Slice p95', (report, index) => {
      const response = nearestRank(
        rankedSliceResponses(report.slice_inputs),
        0.95,
      );
      if (!response) return '—';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'playback-p95';
      button.textContent = response.total.toFixed(1) + ' ms';
      button.setAttribute(
        'aria-label',
        'Inspect ' + source + ' ' + batchReplayRuns[index].label + ' p95, ' +
          button.textContent,
      );
      button.addEventListener('click', () => inspect(report, response.index));
      return button;
    }],
    [
      'Slice inputs completed',
      ({ slice_response: { completed, requested } }) =>
        `${completed} / ${requested}`,
    ],
  ];
  for (const [label, value] of measurements) {
    const row = body.insertRow();
    const name = document.createElement('th');
    name.scope = 'row';
    name.textContent = label;
    row.append(name);
    reports.forEach((report, index) =>
      row.insertCell().append(value(report, index))
    );
  }
  const downloads = document.createElement('div');
  downloads.className = 'playback-capture-actions';
  reports.forEach((report, index) => {
    const { batch, label } = batchReplayRuns[index];
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Download ' + label;
    button.setAttribute(
      'aria-label',
      'Download ' + source + ' ' + label + ' JSON',
    );
    button.addEventListener(
      'click',
      () =>
        downloadJson(`pattern-engine-halite-${source}-${batch}.json`, report),
    );
    downloads.append(button);
  });
  target.replaceChildren(title, table, downloads);
  target.hidden = false;
}
