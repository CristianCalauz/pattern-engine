import {
  chamberPlaybackOrder,
  chamberPlaybackRepeats,
  chamberPlaybackSizeOrder,
  chamberPlaybackWorkload,
  liveDispatchRepeats,
  liveDispatchSweepPlan,
  liveDispatchWorkload,
  matchChamberSizeSlices,
  scoreChamberPlaybackRun,
  scoreLiveDispatchRun,
  scoreLiveDispatchSweepRun,
} from './crystal-web/live-dispatch.js';
import { playbackSlicePlan } from './crystal-web/playback-capture.js';

function fixture() {
  return {
    repeat: 1,
    workload: liveDispatchWorkload,
    tiled_preparation_ms: 200,
    measurements: ['direct', 'tiled'].map((path) => ({
      path,
      start_sha256: 'aa'.repeat(32),
      inputs: playbackSlicePlan('burst').map((item) => ({
        ...item,
        input_ms: item.scheduled_ms,
      })),
      frames: [
        {
          started_ms: 149,
          submitted_ms: 150,
          ready_ms: 160,
          steps: 2,
          input: 1,
        },
        {
          started_ms: 180,
          submitted_ms: 182,
          ready_ms: 212,
          steps: 0,
          input: 4,
        },
        {
          started_ms: 5990,
          submitted_ms: 5991,
          ready_ms: 6002,
          steps: 2,
          input: null,
        },
      ],
      final_field: {
        step: 100,
        field_sha256: 'bb'.repeat(32),
        direct_reference_sha256: 'bb'.repeat(32),
        max_relative_inventory_drift: 0,
        max_error_vs_direct: 0,
      },
    })),
  };
}

Deno.test('rendered dispatch counts only in-window completion and verifies all submitted growth', () => {
  const { tiled } = scoreLiveDispatchRun(fixture());
  if (
    tiled.throughput !== 2 / 6 || tiled.inputs !== 2 || tiled.frames !== 2 ||
    tiled.frameP95 !== 30 || tiled.growthFrameP95 !== 10 ||
    tiled.sliceP95 !== 34
  ) {
    throw new Error(
      'Expected completed growth and slice timings from the window.',
    );
  }
});

Deno.test('framebuffer order balances both size and dispatch across sessions', () => {
  const plans = liveDispatchRepeats.map(chamberPlaybackSizeOrder);
  const precedences = new Set(
    plans.flatMap((plan) =>
      plan.slice(1).map((entry, index) =>
        plan[index].condition + ' then ' + entry.condition
      )
    ),
  );
  if (
    precedences.size !== 12 ||
    plans.some((_, index) =>
      new Set(plans.map((plan) => plan[index].condition)).size !== 4
    )
  ) {
    throw new Error(
      'Each condition must occupy every slot and precede each other condition once.',
    );
  }
});

Deno.test('framebuffer slice p95 uses the exact jointly completed requests', () => {
  const make = (arrivals, completed) => ({
    inputs: arrivals.map((input_ms, index) => ({
      scheduled_ms: index * 10,
      slice_percent: index,
      input_ms,
    })),
    frames: completed.map(([input, ready_ms]) => ({ input, ready_ms })),
  });
  const small = make([10, 20, 30, 40, 50, 60], [[0, 15], [1, 82], [3, 49], [
    5,
    101,
  ]]);
  const large = make([12, 22, 34, 42, 52, 62], [[0, 26], [2, 91], [3, 49], [
    5,
    100,
  ]]);
  const matched = matchChamberSizeSlices(small, large, 100);
  if (
    Object.values(matched.counts).join() !== '2,1,1,2' ||
    matched.responses.map(({ index, delta }) => [index, delta].join('/'))
        .join() !== '0/9,3/-2' ||
    matched.smallP95 !== 9 || matched.largeP95 !== 14
  ) {
    throw new Error(
      'Expected identical input indices, actual input times, and no out-of-window completions.',
    );
  }

  large.frames = [];
  const disjoint = matchChamberSizeSlices(small, large, 100);
  if (
    disjoint.responses.length || disjoint.smallP95 !== null ||
    disjoint.largeP95 !== null
  ) {
    throw new Error(
      'Expected no paired latency when no request finishes at both sizes.',
    );
  }
});

Deno.test('live chamber playback balances all three modes across six sessions', () => {
  const orders = chamberPlaybackRepeats.map(chamberPlaybackOrder);
  if (new Set(orders.map((order) => order.join())).size !== 6) {
    throw new Error('Expected all six playback orders.');
  }
  for (const position of [0, 1, 2]) {
    if (new Set(orders.map((order) => order[position])).size !== 3) {
      throw new Error('Expected all three playback modes in every position.');
    }
  }
});

Deno.test('live chamber playback reports completed growth relative to observed callbacks', () => {
  const run = fixture();
  run.repeat = 6;
  run.workload = chamberPlaybackWorkload;
  run.measurements = chamberPlaybackOrder(run.repeat).map((path) => ({
    ...run.measurements[0],
    path,
    animation_callbacks: 60,
  }));
  const score = scoreChamberPlaybackRun(run)['fast-tiled'];
  if (
    score.animationHz !== 10 ||
    Math.abs(score.growthCallbackPercent - 100 / 60) > 1e-9
  ) {
    throw new Error('Expected one completed growth batch in 60 callbacks.');
  }
  run.measurements[0].animation_callbacks = 1;
  try {
    scoreChamberPlaybackRun(run);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('animation callback count')
    ) return;
    throw error;
  }
  throw new Error('Expected impossible callback counts to fail.');
});

Deno.test('dispatch sweep balances condition and dispatch order', () => {
  const plans = liveDispatchRepeats.map(liveDispatchSweepPlan);
  const precedences = new Set(
    plans.flatMap((plan) =>
      plan.slice(1).map((condition, index) =>
        plan[index].id + ' then ' + condition.id
      )
    ),
  );
  if (precedences.size !== 12) {
    throw new Error('Each ordered pair of conditions must occur once.');
  }
  for (const [index, { id }] of plans[0].entries()) {
    if (
      new Set(plans.map((plan) => plan[index].id)).size !== plans.length ||
      plans.filter((plan) =>
          plan.find((entry) => entry.id === id).order[0] === 'direct'
        ).length !== 2
    ) {
      throw new Error(
        'Expected every position and both dispatch orders to balance.',
      );
    }
  }
});

Deno.test('dispatch sweep requires a shared starting field and valid busy ticks', () => {
  const cases = liveDispatchSweepPlan(1).map(({ id, workload, order }) => {
    const { measurements, tiled_preparation_ms } = fixture();
    return {
      condition: id,
      workload,
      tiled_preparation_ms,
      measurements: order.map((path) => {
        const sample = measurements.find((measurement) =>
          measurement.path === path
        );
        return {
          ...sample,
          frames: sample.frames.map((frame) => ({
            ...frame,
            tick: Math.floor(frame.started_ms * 120 / 1000),
          })),
          render_ticks: 700,
          busy_ticks: 140,
          missed_ticks: 20,
        };
      }),
    };
  });
  const data = { repeat: 1, cases };
  const scores = scoreLiveDispatchSweepRun(data);
  if (
    scores.larger.tiled.busyPercent !== 20 ||
    scores.larger.tiled.missedPercent !== 100 * 20 / 720
  ) {
    throw new Error(
      'Expected the busy and missed percentages to use their respective counts.',
    );
  }
  for (
    const [change, message] of [
      [{ start_sha256: 'dd'.repeat(32) }, 'same starting field'],
      [{ busy_ticks: 698 }, 'render tick counts'],
      [{ missed_ticks: 21 }, 'render tick counts'],
    ]
  ) {
    const invalid = structuredClone(data);
    Object.assign(invalid.cases[0].measurements[0], change);
    try {
      scoreLiveDispatchSweepRun(invalid);
    } catch (error) {
      if (error instanceof Error && error.message.includes(message)) continue;
      throw error;
    }
    throw new Error('Expected malformed sweep evidence to fail.');
  }
});

Deno.test('rendered dispatch rejects a different field or a reference at the wrong step', () => {
  const corruptions = [
    (final) => final.step -= 2,
    (final) => final.direct_reference_sha256 = 'cc'.repeat(32),
  ];
  for (const corrupt of corruptions) {
    const run = fixture();
    corrupt(run.measurements[1].final_field);
    try {
      scoreLiveDispatchRun(run);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('direct field comparison')
      ) continue;
      throw error;
    }
    throw new Error(
      'Expected an exact direct comparison at the actual ending step.',
    );
  }
});
