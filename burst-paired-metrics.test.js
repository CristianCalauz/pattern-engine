import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './crystal-web/adaptive-growth.js';
import {
  burstP95Requests,
  burstPlaybackSetupMatches,
  compareBurstOrders,
  compareBurstPair,
  compareBurstRequest,
  pairedBurstRuns,
  pairedTimestampRuns,
  summarizeBurstCompletions,
  summarizeBurstDeltas,
  summarizeMatchedBurstResponses,
  summarizeTailFrameWork,
  summarizeTimedBurstPair,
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

function request(at, delivered, submitted, ready) {
  return {
    scheduled_ms: at,
    slice_percent: 18,
    input_ms: delivered,
    frame_submitted_ms: submitted,
    frame_ready_ms: ready,
  };
}

Deno.test('paired requests use the schedule index and separate delivery delay from response', () => {
  const pair = {
    combined: {
      slice_inputs: [
        request(130, 130, null, null),
        request(142, 143, 145, 155),
      ],
    },
    ordinary: {
      slice_inputs: [
        request(130, 130, null, null),
        request(142, 150, 151, 157),
      ],
    },
  };
  const { combined, ordinary, responseDelta } = compareBurstRequest(pair, 1);
  if (
    combined.outcome !== 'completed' || ordinary.outcome !== 'completed' ||
    combined.scheduleDelay !== 1 || ordinary.scheduleDelay !== 8 ||
    combined.beforeSubmission !== 2 || ordinary.beforeSubmission !== 1 ||
    combined.afterSubmission !== 10 || ordinary.afterSubmission !== 6 ||
    combined.response !== 12 || ordinary.response !== 7 ||
    responseDelta !== -5
  ) {
    throw new Error('Request timing used the wrong input or clock interval');
  }
});

Deno.test('paired requests retain partial timings and distinguish unfinished outcomes', () => {
  const pair = {
    combined: {
      slice_inputs: [
        request(130, 130, null, null),
        request(142, 142, 145, null),
      ],
    },
    ordinary: {
      slice_inputs: [
        request(130, 130, 131, 135),
        request(142, 145, null, null),
      ],
    },
  };
  const first = compareBurstRequest(pair, 0);
  const last = compareBurstRequest(pair, 1);
  if (
    first.combined.outcome !== 'superseded' ||
    first.combined.beforeSubmission !== null || first.ordinary.response !== 5 ||
    first.responseDelta !== null ||
    last.combined.outcome !== 'awaiting completion' ||
    last.combined.beforeSubmission !== 3 ||
    last.combined.afterSubmission !== null || last.combined.response !== null ||
    last.ordinary.outcome !== 'awaiting submission' ||
    last.ordinary.scheduleDelay !== 3 ||
    last.ordinary.beforeSubmission !== null ||
    last.responseDelta !== null
  ) {
    throw new Error('An unfinished request was assigned a completion timing');
  }
});

Deno.test('the completion summary counts paired requests by schedule position', () => {
  const pair = {
    combined: {
      slice_inputs: [
        request(130, 130, 131, 133),
        request(142, 142, 143, 145),
        request(154, 159, null, null),
        request(166, 166, 168, null),
      ],
    },
    ordinary: {
      slice_inputs: [
        request(130, 132, 134, 136),
        request(142, 149, 150, null),
        request(154, 154, 155, 158),
        request(166, 167, null, null),
      ],
    },
  };
  const { counts, outcomes } = summarizeBurstCompletions(pair);
  if (
    outcomes.join(',') !== 'both,combined,ordinary,neither' ||
    Object.values(counts).some((count) => count !== 1)
  ) {
    throw new Error(
      'Completion counts lost alignment or included pending frames',
    );
  }
  const allPending = {
    ...pair.combined,
    slice_inputs: pair.combined.slice_inputs.map(
      (input) => ({ ...input, frame_ready_ms: null }),
    ),
  };
  const { counts: pendingCounts } = summarizeBurstCompletions({
    combined: allPending,
    ordinary: allPending,
  });
  if (
    pendingCounts.neither !== 4 || pendingCounts.both ||
    pendingCounts.combined || pendingCounts.ordinary
  ) {
    throw new Error(
      'A pair without completions must still count every request',
    );
  }
});

Deno.test('paired response summary measures signed changes only for jointly completed inputs', () => {
  const pair = {
    combined: {
      slice_inputs: [
        request(130, 131, 133, 141),
        request(142, 142, 151, 172),
        request(154, 155, 173, 175),
        request(166, 176, 179, 205),
        request(178, 180, null, null),
        request(190, 208, 210, 218),
      ],
    },
    ordinary: {
      slice_inputs: [
        request(130, 134, 138, 145),
        request(142, 144, 149, 175),
        request(154, 177, 177, 178),
        request(166, 179, null, null),
        request(178, 181, 185, 210),
        request(190, 213, 218, 223),
      ],
    },
  };
  const { requested, samples, stats } = summarizeMatchedBurstResponses(pair);
  const { response, beforeSubmission, afterSubmission } = stats;
  if (
    requested !== 6 ||
    samples.map(({ index }) => index).join(',') !== '0,1,2,5' ||
    samples.map((sample) => sample.response).join(',') !== '1,1,-19,0' ||
    samples.map((sample) => sample.beforeSubmission).join(',') !==
      '2,-4,-18,3' ||
    samples.map((sample) => sample.afterSubmission).join(',') !==
      '-1,5,-1,-3' ||
    response.median !== 0.5 || response.min !== -19 || response.max !== 1 ||
    response.negative !== 1 || response.positive !== 2 ||
    response.equal !== 1 ||
    beforeSubmission.median !== -1 || beforeSubmission.min !== -18 ||
    beforeSubmission.max !== 3 || beforeSubmission.negative !== 2 ||
    afterSubmission.median !== -1 || afterSubmission.min !== -3 ||
    afterSubmission.max !== 5 || afterSubmission.negative !== 3
  ) {
    throw new Error(
      'Each phase must aggregate its own changes over the same matched requests',
    );
  }
});

Deno.test('no shared completion yields an empty summary and a single tie yields zero', () => {
  const completed = { slice_inputs: [request(130, 130, 131, 132)] };
  const pending = { slice_inputs: [request(130, 130, 131, null)] };
  const empty = summarizeMatchedBurstResponses({
    combined: completed,
    ordinary: pending,
  });
  const tied = summarizeMatchedBurstResponses({
    combined: completed,
    ordinary: completed,
  });
  if (
    empty.requested !== 1 || empty.samples.length || empty.stats !== null ||
    tied.samples.length !== 1 ||
    Object.values(tied.stats).some(({ median, min, max, equal }) =>
      median !== 0 || min !== 0 || max !== 0 || equal !== 1
    )
  ) {
    throw new Error(
      'Missing and equal response measurements must stay distinct',
    );
  }
});

Deno.test('p95 requests match schedule positions across gates even when the other run superseded them', () => {
  const combined = [];
  const ordinary = [];
  for (let index = 0; index < 20; index++) {
    const at = 130 + index * 90;
    const delay = index === 9 ? 70 : index === 10 ? 80 : 5;
    combined.push(request(at, at, at + 2, at + delay));
    ordinary.push(
      index === 9
        ? request(at, at + 1, null, null)
        : index === 4
        ? request(at, at + 1, at + 11, at + 27)
        : request(at, at + 1, at + 3, at + 6),
    );
  }
  const found = burstP95Requests({
    combined: { slice_inputs: combined },
    ordinary: { slice_inputs: ordinary },
  });
  if (
    found.combined.index !== 9 || found.combined.scheduledMs !== 940 ||
    found.combined.slicePercent !== 18 ||
    found.combined.timing.combined.response !== 70 ||
    found.combined.timing.ordinary.outcome !== 'superseded' ||
    found.combined.timing.responseDelta !== null ||
    found.ordinary.index !== 4 || found.ordinary.timing.responseDelta !== 21 ||
    found.ordinary.timing.ordinary.beforeSubmission !== 10 ||
    found.ordinary.timing.ordinary.afterSubmission !== 16
  ) {
    throw new Error(
      'P95 inspection must use the ranked index in both captures',
    );
  }
});

Deno.test('tail frame work uses traced shared completions as its evidence base', () => {
  const frame = (steps, sampled_chart) => ({ frame: { steps, sampled_chart } });
  const paired = (combined, ordinary, responseDelta = 2) => ({
    timing: { responseDelta },
    frames: { combined, ordinary },
  });
  const counts = summarizeTailFrameWork([
    paired(frame(0, false), frame(1, true)),
    paired(frame(2, true), frame(2, true)),
    paired(null, frame(1, true)),
    paired(null, frame(1, true), null),
    null,
  ]);
  if (
    counts.shared !== 3 || counts.compared !== 2 ||
    counts.moreOrdinarySteps !== 1 || counts.ordinaryChartOnly !== 1 ||
    counts.sameWork !== 1
  ) {
    throw new Error(
      'Unfinished or untraced requests affected frame work counts',
    );
  }
});

Deno.test('timed pair summaries use the same completed requests for both timing intervals', () => {
  const withFrames = (inputs, times, steps) => ({
    slice_inputs: inputs,
    frame_trace: {
      frames: inputs.filter((input) => input.frame_submitted_ms !== null)
        .map((input, index) => ({
          submitted_ms: input.frame_submitted_ms,
          ready_ms: input.frame_ready_ms,
          gpu_ms: times[index],
          steps: steps[index],
          sampled_chart: false,
        })),
    },
  });
  const combined = withFrames(
    [
      request(130, 130, 131, 135),
      request(142, 142, 143, 151),
      request(154, 154, 155, 172),
      request(178, 178, 179, 186),
    ],
    [1, 4, 6, 2],
    [0, 1, 1, 1],
  );
  const ordinary = withFrames(
    [
      request(130, 130, 132, 139),
      request(142, 142, 143, 149),
      request(154, 154, 155, 158),
      request(178, 178, null, null),
    ],
    [3, 2, null],
    [0, 2, 1],
  );
  const summary = summarizeTimedBurstPair({ combined, ordinary });
  const unavailable = summarizeTimedBurstPair({
    combined,
    ordinary: { slice_inputs: ordinary.slice_inputs },
  });
  if (
    summary.shared !== 3 || summary.timed !== 2 || summary.sameWork !== 1 ||
    summary.gpu.min !== -2 || summary.gpu.median !== 0 ||
    summary.gpu.max !== 2 ||
    summary.completion.min !== -2 || summary.completion.median !== 0.5 ||
    summary.completion.max !== 3 ||
    unavailable.shared !== 3 || unavailable.timed !== 0 ||
    unavailable.gpu !== null || unavailable.completion !== null
  ) {
    throw new Error(
      'Timed comparisons must use an identical sample for both intervals',
    );
  }
});

Deno.test('timestamp overhead keeps pairing direction and compares the same completed requests', () => {
  const untimed = {
    ...capture(frameGatedBurstBatch, 125, 25, 2, 60).report,
    slice_inputs: [
      request(130, 130, 131, 136),
      request(142, 142, 143, 152),
      request(154, 154, null, null),
    ],
    frame_trace: {},
  };
  const timed = {
    ...untimed,
    slice_response: { ...untimed.slice_response, completed: 3 },
    rates: { growth_steps_per_second: 59.5 },
    slice_inputs: [
      request(130, 130, 132, 140),
      request(142, 142, 143, 151),
      request(154, 154, 155, 156),
    ],
    frame_trace: { gpu_timestamps: true },
  };
  const [pair] = pairedTimestampRuns([
    { repeat: 1, report: timed },
    { repeat: 1, report: untimed },
  ]);
  if (
    pair.shared !== 2 || pair.completion.median !== 1 ||
    pair.completion.min !== -1 || pair.completion.max !== 3 ||
    pair.throughput !== -0.5 || pair.completed !== 1 ||
    pair.sameWork !== 0 || pair.matchedCompletion !== null
  ) {
    throw new Error(
      'Timestamp overhead must compare timestamped minus trace-only.',
    );
  }
  const [empty] = pairedTimestampRuns([
    { repeat: 1, report: untimed },
    {
      repeat: 1,
      report: {
        ...timed,
        slice_inputs: timed.slice_inputs.map((input) => ({
          ...input,
          frame_ready_ms: null,
        })),
      },
    },
  ]);
  if (
    empty.shared !== 0 || empty.completion !== null || empty.throughput !== -0.5
  ) {
    throw new Error(
      'Throughput must remain available without matched completion samples.',
    );
  }
  for (
    const mismatched of [
      { ...untimed, growth_batch: ordinaryFrameBurstBatch },
      { ...untimed, chart: { ...untimed.chart, sample_interval_ms: 500 } },
      { ...untimed, frame_trace: { gpu_timestamps: true } },
    ]
  ) {
    try {
      pairedTimestampRuns([{ repeat: 1, report: timed }, {
        repeat: 1,
        report: mismatched,
      }]);
    } catch {
      continue;
    }
    throw new Error(
      'A pair with changed settings or duplicate timing modes was accepted.',
    );
  }
});

Deno.test('the matched work comparison requires the same steps and chart sampling in both frames', () => {
  const report = (duration, workloads, timed) => {
    const slice_inputs = workloads.map((_, index) => {
      const at = 130 + index * 12;
      return request(at, at, at + 1, at + 1 + duration[index]);
    });
    return {
      ...capture(4, 125, 10, slice_inputs.length, 60).report,
      slice_inputs,
      frame_trace: {
        ...(timed && { gpu_timestamps: true }),
        frames: slice_inputs.map((
          { frame_submitted_ms, frame_ready_ms },
          index,
        ) => ({
          submitted_ms: frame_submitted_ms,
          ready_ms: frame_ready_ms,
          steps: workloads[index][0],
          sampled_chart: workloads[index][1],
        })),
      },
    };
  };
  const untimed = report([3, 3, 3, 3, 3], [[0, false], [4, false], [4, true], [
    4,
    false,
  ], [0, false]], false);
  const timed = report([4, 5, 6, 9, 9], [[0, false], [4, false], [4, true], [
    4,
    true,
  ], [4, false]], true);
  const [pair] = pairedTimestampRuns([
    { repeat: 1, report: untimed },
    { repeat: 1, report: timed },
  ]);
  if (
    pair.shared !== 5 || pair.completion.median !== 3 || pair.sameWork !== 3 ||
    pair.matchedCompletion.median !== 2 || pair.matchedCompletion.max !== 3 ||
    pair.work.redraw !== 1 || pair.work.growth !== 1 || pair.work.chart !== 1 ||
    pair.workCompletion.redraw.median !== 1 ||
    pair.workCompletion.growth.median !== 2 ||
    pair.workCompletion.chart.median !== 3
  ) {
    throw new Error(
      'Matching only one of the two frame work fields changed the timing sample.',
    );
  }
});
