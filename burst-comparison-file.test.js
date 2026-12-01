import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './crystal-web/adaptive-growth.js';
import {
  createBurstComparisonFile,
  readBurstComparisonFile,
} from './crystal-web/burst-comparison-file.js';
import { compareBurstOrders } from './crystal-web/burst-paired-metrics.js';
import { createPlaybackCapture } from './crystal-web/playback-capture.js';

function capture(
  batch,
  latency,
  { traceFrames = true, inputs = 72, gpuTimestamps = false } = {},
) {
  const record = createPlaybackCapture(
    {
      measured_at: '2026-11-30T21:00:00Z',
      runtime: { adapter: 'Test adapter', browser: 'Chrome' },
      workload: {
        experiment: 'halite',
        grid_edge: 128,
        start_step: 96,
        seed_layout: 'near',
        initial_dissolved_level: 0.64,
        rotation_degrees: 18,
      },
      view: {
        mode: 'cutaway',
        slice_percent: 0,
        viewport_px: [833, 468],
        camera: { yaw: 0, pitch: 0, distance: 3 },
      },
      chart: {
        renderer: 'off',
        sample_interval_ms: null,
        viewport_px: null,
        transport: false,
      },
      growth_batch: batch,
    },
    0,
    'burst',
    { traceFrames, gpuTimestamps },
  );
  record.trace?.submit(1, 2, 2, false)?.(24, true);
  record.growth(24, 2);
  for (
    const [index, { scheduled_ms: at }] of record.slicePlan.slice(0, inputs)
      .entries()
  ) {
    const slice = record.sliceInput(at);
    const steps = index === 1 ? 1 : 0;
    const frame = record.trace?.submit(
      at + 1,
      at + 2,
      steps,
      false,
      at + 1,
      index,
    );
    slice.submitted(at + 2);
    frame?.(at + latency, false);
    slice.complete(at + latency);
    record.growth(at + latency, steps);
  }
  return record.report(new Float64Array(inputs).fill(1));
}

function fixture(options) {
  const captures = [
    capture(frameGatedBurstBatch, 5, options),
    capture(ordinaryFrameBurstBatch, 7, options),
    capture(ordinaryFrameBurstBatch, 4, options),
    capture(frameGatedBurstBatch, 6, options),
  ];
  return createBurstComparisonFile(compareBurstOrders(captures));
}

Deno.test('two- and four-run comparison files retain ordered captures and rebuild their deltas', () => {
  for (const count of [2, 4]) {
    const envelope = fixture({ traceFrames: count === 4 });
    envelope.captures.length = count;
    const result = readBurstComparisonFile(
      JSON.parse(JSON.stringify({ ...envelope, delta: { p95: 500 } })),
    );
    if (
      result.combinedFirst.delta.p95 !== 2 ||
      (count === 4
        ? result.ordinaryFirst?.delta.p95 !== -2
        : result.ordinaryFirst !== undefined) ||
      JSON.stringify(createBurstComparisonFile(result)) !==
        JSON.stringify(envelope)
    ) {
      throw new Error(
        'Restoring the comparison changed its measurements or run order',
      );
    }
  }
});

Deno.test('comparison files reject unsupported versions, run order and changed replay settings', () => {
  const file = fixture();
  const [first, second, third, fourth] = file.captures;
  const changed = {
    ...fourth,
    view: { ...fourth.view, viewport_px: [800, 468] },
  };
  for (
    const invalid of [
      { ...file, schema_version: 2 },
      { ...file, captures: [first, second, third] },
      { ...file, captures: [first, second, fourth, third] },
      { ...file, captures: [first, second, third, changed] },
      fixture({ inputs: 71 }),
      {
        ...file,
        captures: [
          first,
          capture(ordinaryFrameBurstBatch, 7, { traceFrames: false }),
        ],
      },
    ]
  ) {
    try {
      readBurstComparisonFile(invalid);
    } catch {
      continue;
    }
    throw new Error('An incompatible comparison was accepted');
  }
});

Deno.test('the comparison reader validates nested capture metrics and frame evidence', () => {
  const file = fixture();
  const [first, second] = file.captures;
  const wrongMetric = {
    ...second,
    slice_response: { ...second.slice_response, p95_ms: 999 },
  };
  const wrongFrame = structuredClone(second);
  wrongFrame.frame_trace.frames.find((frame) => frame.gate_source !== undefined)
    .gate_source = -1;
  for (
    const [bad, expected] of [[wrongMetric, 'reported metrics'], [
      wrongFrame,
      'frame trace',
    ]]
  ) {
    try {
      readBurstComparisonFile({ ...file, captures: [first, bad] });
    } catch (error) {
      if (
        error.message.startsWith('Run 2.') && error.message.includes(expected)
      ) continue;
      throw error;
    }
    throw new Error('Invalid capture data was accepted in a comparison');
  }
});

Deno.test('a comparison retains GPU measurements and rejects mixed instrumentation', () => {
  const timed = fixture({ gpuTimestamps: true });
  const reopened = readBurstComparisonFile(timed);
  if (
    JSON.stringify(createBurstComparisonFile(reopened)) !==
      JSON.stringify(timed)
  ) {
    throw new Error('Reopening dropped frame timestamp measurements');
  }
  try {
    readBurstComparisonFile({
      ...timed,
      captures: [timed.captures[0], fixture().captures[1]],
    });
  } catch (error) {
    if (error.message.includes('same trace setting')) return;
    throw error;
  }
  throw new Error('A comparison mixed timed and untimed runs');
});
