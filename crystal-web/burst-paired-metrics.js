import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './adaptive-growth.js';
import { playbackCapturesMatch } from './playback-capture.js';

export const burstPairMetrics = [
  {
    id: 'p95',
    label: 'P95 slice response (ms)',
    unit: 'ms',
    tick: 5,
    read: (report) => report.slice_response.p95_ms,
  },
  {
    id: 'completed',
    label: 'Completed slice inputs',
    unit: 'inputs',
    tick: 2,
    read: (report) => report.slice_response.completed,
  },
  {
    id: 'throughput',
    label: 'Growth throughput (steps/s)',
    unit: 'steps/s',
    tick: 10,
    read: (report) => report.rates.growth_steps_per_second,
  },
];

export function pairedBurstRuns(blocks) {
  const byInterval = new Map();
  for (const { block, interval, captures } of blocks) {
    const pairs = byInterval.get(interval) ?? [];
    const repeats = new Map();
    for (const { repeat, report } of captures) {
      const pair = repeats.get(repeat) ?? {};
      const slot = report.growth_batch === frameGatedBurstBatch
        ? 'combined'
        : report.growth_batch === ordinaryFrameBurstBatch
        ? 'ordinary'
        : undefined;
      if (!Number.isSafeInteger(repeat) || repeat < 1 || !slot || pair[slot]) {
        throw new Error(
          'Expected one capture per burst policy in each repeat.',
        );
      }
      pair[slot] = report;
      repeats.set(repeat, pair);
    }
    for (const { combined, ordinary } of repeats.values()) {
      if (
        !combined || !ordinary || !playbackCapturesMatch(combined, ordinary) ||
        combined.chart.sample_interval_ms !== interval ||
        ordinary.chart.sample_interval_ms !== interval ||
        combined.chart.renderer !== ordinary.chart.renderer ||
        combined.chart.transport !== ordinary.chart.transport ||
        combined.slice_response.requested !== ordinary.slice_response.requested
      ) {
        throw new Error(
          'The two burst policies must use the same replay settings.',
        );
      }
      const delta = Object.fromEntries(burstPairMetrics.map(({ id, read }) => {
        const before = read(combined);
        const after = read(ordinary);
        if (!Number.isFinite(before) || !Number.isFinite(after)) {
          throw new Error('A burst pair is missing a measurement.');
        }
        return [id, after - before];
      }));
      pairs.push({
        number: pairs.length + 1,
        block,
        combined,
        ordinary,
        delta,
      });
    }
    byInterval.set(interval, pairs);
  }
  return [...byInterval].sort(([a], [b]) => a - b).map(([interval, pairs]) => ({
    interval,
    pairs,
  }));
}

export function summarizeBurstDeltas(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const negative = sorted.filter((value) => value < 0).length;
  const positive = sorted.filter((value) => value > 0).length;
  return {
    min: sorted[0],
    median: (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) / 2,
    max: sorted.at(-1),
    negative,
    positive,
    equal: sorted.length - negative - positive,
  };
}
