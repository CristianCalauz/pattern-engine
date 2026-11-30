import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './crystal-web/adaptive-growth.js';
import {
  burstPlaybackSetupMatches,
  compareBurstOrders,
  compareBurstPair,
  pairedBurstRuns,
  summarizeBurstDeltas,
} from './crystal-web/burst-paired-metrics.js';

function capture(
  batch,
  interval,
  p95,
  completed,
  throughput,
  chartWidth = 815,
) {
  return {
    repeat: 1,
    report: {
      growth_batch: batch,
      schema_version: 6,
      slice_protocol: 'burst',
      workload: { experiment: 'halite', grid_edge: 128, start_step: 96 },
      view: {
        mode: 'attachment',
        slice_percent: 0,
        camera: { yaw: 0, pitch: 0, distance: 3 },
        viewport_px: [833, 468],
      },
      chart: {
        sample_interval_ms: interval,
        renderer: 'resident',
        transport: false,
        viewport_px: [chartWidth, 242],
      },
      window_ms: 6000,
      slice_response: { p95_ms: p95, requested: 72, completed },
      rates: { growth_steps_per_second: throughput },
    },
  };
}

Deno.test('burst pairs preserve policy order and keep repeated IDs local to each block', () => {
  const combined = capture(frameGatedBurstBatch, 125, 25, 45, 94);
  const ordinary = capture(ordinaryFrameBurstBatch, 125, 23, 42, 100);
  const [group] = pairedBurstRuns([
    { block: 1, interval: 125, captures: [ordinary, combined] },
    {
      block: 4,
      interval: 125,
      captures: [combined, capture(ordinaryFrameBurstBatch, 125, 30, 45, 90)],
    },
  ]);
  const [first, second] = group.pairs;
  if (
    first.block !== 1 || second.block !== 4 || second.number !== 2 ||
    first.delta.p95 !== -2 || first.delta.completed !== -3 ||
    first.delta.throughput !== 6 ||
    second.delta.p95 !== 5 || second.delta.completed !== 0 ||
    second.delta.throughput !== -4
  ) {
    throw new Error(
      'Pairs or signed changes were assigned to the wrong captures',
    );
  }
  const stats = summarizeBurstDeltas(group.pairs.map(({ delta }) => delta.p95));
  if (
    stats.median !== 1.5 || stats.min !== -2 || stats.max !== 5 ||
    stats.negative !== 1 || stats.positive !== 1
  ) {
    throw new Error('The paired range did not summarize the signed changes');
  }
});

Deno.test('burst pairs reject missing, duplicate, and mismatched captures', () => {
  const combined = capture(frameGatedBurstBatch, 500, 25, 45, 94);
  const ordinary = capture(ordinaryFrameBurstBatch, 500, 23, 42, 100, 800);
  for (
    const captures of [[combined], [combined, combined], [combined, ordinary]]
  ) {
    try {
      pairedBurstRuns([{ block: 2, interval: 500, captures }]);
    } catch {
      continue;
    }
    throw new Error('An incomplete or mismatched burst pair was accepted');
  }
});

Deno.test('a saved setup can start a burst pair with an unavailable p95', () => {
  const combined = capture(frameGatedBurstBatch, 500, 25, 45, 94).report;
  const ordinary = capture(ordinaryFrameBurstBatch, 500, null, 0, 100).report;
  const saved = { ...combined, schema_version: 3, slice_protocol: undefined };
  if (
    burstPlaybackSetupMatches(saved, combined) ||
    !burstPlaybackSetupMatches(saved, combined, {
      matchSliceProtocol: false,
    }) ||
    burstPlaybackSetupMatches(
      { ...saved, chart: { ...saved.chart, sample_interval_ms: 250 } },
      combined,
      { matchSliceProtocol: false },
    )
  ) {
    throw new Error(
      'A saved setup can change protocol but must preserve the chart settings',
    );
  }
  const { delta } = compareBurstPair(combined, ordinary);
  if (delta.p95 !== null || delta.completed !== -45 || delta.throughput !== 6) {
    throw new Error(
      'Missing p95 should leave the other paired differences available',
    );
  }
});

Deno.test('both burst run orders report ordinary minus combined', () => {
  const combined = capture(frameGatedBurstBatch, 500, 25, 45, 94).report;
  const ordinary = capture(ordinaryFrameBurstBatch, 500, 30, 42, 100).report;
  const reverse = [
    capture(ordinaryFrameBurstBatch, 500, 20, 47, 96).report,
    capture(frameGatedBurstBatch, 500, 22, 44, 98).report,
  ];
  const single = compareBurstOrders([combined, ordinary]);
  const { combinedFirst, ordinaryFirst } = compareBurstOrders([
    combined,
    ordinary,
    ...reverse,
  ]);
  if (
    single.ordinaryFirst || combinedFirst.delta.p95 !== 5 ||
    combinedFirst.delta.completed !== -3 ||
    combinedFirst.delta.throughput !== 6 || ordinaryFirst.delta.p95 !== -2 ||
    ordinaryFirst.delta.completed !== 3 ||
    ordinaryFirst.delta.throughput !== -2 ||
    ordinaryFirst.ordinary !== reverse[0] ||
    ordinaryFirst.combined !== reverse[1]
  ) {
    throw new Error(
      'The reverse run order should leave the comparison direction intact',
    );
  }
});

Deno.test('burst run orders reject partial pairs, repeated order, and changes between pairs', () => {
  const combined = capture(frameGatedBurstBatch, 125, 25, 45, 94).report;
  const ordinary = capture(ordinaryFrameBurstBatch, 125, 30, 42, 100).report;
  for (
    const reports of [
      [combined, ordinary, ordinary],
      [combined, ordinary, combined, ordinary],
      [
        combined,
        ordinary,
        capture(ordinaryFrameBurstBatch, 500, 20, 47, 96).report,
        capture(frameGatedBurstBatch, 500, 22, 44, 98).report,
      ],
    ]
  ) {
    try {
      compareBurstOrders(reports);
    } catch {
      continue;
    }
    throw new Error(
      'An incomplete or mismatched replay comparison was accepted',
    );
  }
});
