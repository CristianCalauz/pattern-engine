import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './adaptive-growth.js';
import {
  hasPlaybackFrameTrace,
  hasPlaybackGpuTimestamps,
  playbackCapturesMatch,
  playbackSliceProtocol,
} from './playback-capture.js';
import { playbackSliceFrame } from './playback-frame-trace.js';
import { p95SlicePhases } from './slice-frame-metrics.js';
import { burstSliceOutcome } from './slice-playback.js';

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

export const burstResponsePhases = [
  { id: 'response', label: 'Input to completion' },
  { id: 'beforeSubmission', label: 'Input to submission' },
  { id: 'afterSubmission', label: 'Submission to completion' },
];

export function burstPlaybackSetupMatches(previous, latest, options) {
  return playbackCapturesMatch(previous, latest, options) &&
    previous.chart.renderer === latest.chart.renderer &&
    previous.chart.sample_interval_ms === latest.chart.sample_interval_ms &&
    previous.chart.transport === latest.chart.transport;
}

export function compareBurstPair(combined, ordinary) {
  if (
    combined?.growth_batch !== frameGatedBurstBatch ||
    ordinary?.growth_batch !== ordinaryFrameBurstBatch ||
    playbackSliceProtocol(combined) !== 'burst' ||
    !burstPlaybackSetupMatches(combined, ordinary) ||
    combined.slice_response.requested !== ordinary.slice_response.requested
  ) {
    throw new Error(
      'The two burst policies must use the same replay settings.',
    );
  }
  const delta = Object.fromEntries(burstPairMetrics.map(({ id, read }) => {
    const before = read(combined);
    const after = read(ordinary);
    return [
      id,
      Number.isFinite(before) && Number.isFinite(after) ? after - before : null,
    ];
  }));
  return { combined, ordinary, delta };
}

export function compareBurstOrders(reports) {
  if (reports.length !== 2 && reports.length !== 4) {
    throw new Error('Expected a complete pair in each selected run order.');
  }
  const combinedFirst = compareBurstPair(reports[0], reports[1]);
  if (reports.length === 2) return { combinedFirst };
  const ordinaryFirst = compareBurstPair(reports[3], reports[2]);
  if (
    !burstPlaybackSetupMatches(
      combinedFirst.combined,
      ordinaryFirst.combined,
    ) ||
    combinedFirst.combined.slice_response.requested !==
      ordinaryFirst.combined.slice_response.requested
  ) {
    throw new Error('Both run orders must use the same replay settings.');
  }
  return { combinedFirst, ordinaryFirst };
}

function burstRequestTimings({ slice_inputs: inputs }, index) {
  const input = inputs[index];
  const { scheduled_ms, input_ms, frame_submitted_ms, frame_ready_ms } = input;
  return {
    outcome: burstSliceOutcome(input, index, inputs.length),
    scheduleDelay: input_ms - scheduled_ms,
    beforeSubmission: frame_submitted_ms === null
      ? null
      : frame_submitted_ms - input_ms,
    afterSubmission: frame_ready_ms === null
      ? null
      : frame_ready_ms - frame_submitted_ms,
    response: frame_ready_ms === null ? null : frame_ready_ms - input_ms,
  };
}

export function compareBurstRequest(pair, index) {
  const combined = burstRequestTimings(pair.combined, index);
  const ordinary = burstRequestTimings(pair.ordinary, index);
  return {
    combined,
    ordinary,
    responseDelta: combined.response === null || ordinary.response === null
      ? null
      : ordinary.response - combined.response,
  };
}

export function burstP95Requests(pair) {
  function find(gate) {
    const p95 = p95SlicePhases(pair[gate]);
    if (!p95) return null;
    const { scheduled_ms, slice_percent } = pair[gate].slice_inputs[p95.index];
    return {
      index: p95.index,
      scheduledMs: scheduled_ms,
      slicePercent: slice_percent,
      timing: compareBurstRequest(pair, p95.index),
      frames: {
        combined: playbackSliceFrame(
          pair.combined,
          pair.combined.slice_inputs[p95.index],
        ),
        ordinary: playbackSliceFrame(
          pair.ordinary,
          pair.ordinary.slice_inputs[p95.index],
        ),
      },
    };
  }
  return { combined: find('combined'), ordinary: find('ordinary') };
}

export function summarizeTailFrameWork(requests) {
  const counts = {
    shared: 0,
    compared: 0,
    moreOrdinarySteps: 0,
    ordinaryChartOnly: 0,
    sameWork: 0,
  };
  for (const request of requests) {
    if (request?.timing.responseDelta == null) continue;
    counts.shared++;
    const { combined, ordinary } = request.frames;
    if (!combined || !ordinary) continue;
    counts.compared++;
    const a = combined.frame;
    const b = ordinary.frame;
    if (b.steps > a.steps) counts.moreOrdinarySteps++;
    if (b.sampled_chart && !a.sampled_chart) counts.ordinaryChartOnly++;
    if (a.steps === b.steps && a.sampled_chart === b.sampled_chart) {
      counts.sameWork++;
    }
  }
  return counts;
}

export function summarizeTimedBurstPair({ combined, ordinary }) {
  const gpuChanges = [];
  const completionChanges = [];
  let shared = 0;
  let sameWork = 0;
  for (const [index, before] of combined.slice_inputs.entries()) {
    const after = ordinary.slice_inputs[index];
    if (before.frame_ready_ms === null || after.frame_ready_ms === null) {
      continue;
    }
    shared++;
    const a = playbackSliceFrame(combined, before)?.frame;
    const b = playbackSliceFrame(ordinary, after)?.frame;
    if (
      !Number.isFinite(a?.gpu_ms) || a.gpu_ms <= 0 ||
      !Number.isFinite(b?.gpu_ms) || b.gpu_ms <= 0
    ) continue;
    gpuChanges.push(b.gpu_ms - a.gpu_ms);
    completionChanges.push(
      (after.frame_ready_ms - after.frame_submitted_ms) -
        (before.frame_ready_ms - before.frame_submitted_ms),
    );
    if (a.steps === b.steps && a.sampled_chart === b.sampled_chart) sameWork++;
  }
  const timed = gpuChanges.length;
  return {
    shared,
    timed,
    sameWork,
    gpu: timed ? summarizeBurstDeltas(gpuChanges) : null,
    completion: timed ? summarizeBurstDeltas(completionChanges) : null,
  };
}

function summarizeTimestampOverhead(untimed, timed) {
  if (
    !hasPlaybackFrameTrace(untimed) || !hasPlaybackGpuTimestamps(timed) ||
    timed.growth_batch !== untimed.growth_batch ||
    !burstPlaybackSetupMatches(untimed, timed) ||
    untimed.slice_inputs.length !== timed.slice_inputs.length
  ) {
    throw new Error(
      'A timestamp overhead pair must hold the traced workload and growth batch fixed.',
    );
  }
  const changes = [];
  const matched = [];
  const byWork = { redraw: [], growth: [], chart: [] };
  for (const [index, before] of untimed.slice_inputs.entries()) {
    const after = timed.slice_inputs[index];
    if (before.frame_ready_ms === null || after.frame_ready_ms === null) {
      continue;
    }
    const change = (after.frame_ready_ms - after.frame_submitted_ms) -
      (before.frame_ready_ms - before.frame_submitted_ms);
    changes.push(change);
    const a = playbackSliceFrame(untimed, before)?.frame;
    const b = playbackSliceFrame(timed, after)?.frame;
    if (
      !a || !b || a.steps !== b.steps || a.sampled_chart !== b.sampled_chart
    ) continue;
    matched.push(change);
    const kind = a.sampled_chart ? 'chart' : a.steps ? 'growth' : 'redraw';
    byWork[kind].push(change);
  }
  const work = Object.fromEntries(
    Object.entries(byWork).map(([kind, values]) => [kind, values.length]),
  );
  const workCompletion = Object.fromEntries(
    Object.entries(byWork).map(([kind, values]) => [
      kind,
      values.length ? summarizeBurstDeltas(values) : null,
    ]),
  );
  return {
    shared: changes.length,
    completion: changes.length ? summarizeBurstDeltas(changes) : null,
    sameWork: matched.length,
    matchedCompletion: matched.length ? summarizeBurstDeltas(matched) : null,
    work,
    workCompletion,
    throughput: timed.rates.growth_steps_per_second -
      untimed.rates.growth_steps_per_second,
    completed: timed.slice_response.completed -
      untimed.slice_response.completed,
  };
}

export function pairedTimestampRuns(captures) {
  const repeats = new Map();
  for (const { repeat, report } of captures) {
    const pair = repeats.get(repeat) ?? {};
    const mode = hasPlaybackGpuTimestamps(report) ? 'timed' : 'untimed';
    if (!Number.isSafeInteger(repeat) || repeat < 1 || pair[mode]) {
      throw new Error(
        'Expected one capture per timestamp mode in each repeat.',
      );
    }
    pair[mode] = report;
    repeats.set(repeat, pair);
  }
  return [...repeats].map(([number, { untimed, timed }]) => {
    if (!untimed || !timed) {
      throw new Error('A timestamp overhead repeat needs both capture modes.');
    }
    return { number, ...summarizeTimestampOverhead(untimed, timed) };
  });
}

export function summarizeMatchedBurstResponses(pair) {
  const requested = pair.combined.slice_inputs.length;
  const samples = [];
  for (let index = 0; index < requested; index++) {
    const { combined, ordinary, responseDelta } = compareBurstRequest(
      pair,
      index,
    );
    if (responseDelta === null) continue;
    samples.push({
      index,
      response: responseDelta,
      beforeSubmission: ordinary.beforeSubmission - combined.beforeSubmission,
      afterSubmission: ordinary.afterSubmission - combined.afterSubmission,
    });
  }
  const stats = samples.length
    ? Object.fromEntries(
      burstResponsePhases.map(({ id }) => [
        id,
        summarizeBurstDeltas(samples.map((sample) => sample[id])),
      ]),
    )
    : null;
  return { requested, samples, stats };
}

export function summarizeBurstCompletions({ combined, ordinary }) {
  const counts = { both: 0, combined: 0, ordinary: 0, neither: 0 };
  const outcomes = combined.slice_inputs.map(({ frame_ready_ms }, index) => {
    const combinedComplete = frame_ready_ms !== null;
    const ordinaryComplete = ordinary.slice_inputs[index].frame_ready_ms !==
      null;
    const outcome = combinedComplete === ordinaryComplete
      ? (combinedComplete ? 'both' : 'neither')
      : (combinedComplete ? 'combined' : 'ordinary');
    counts[outcome]++;
    return outcome;
  });
  return { counts, outcomes };
}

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
      const pair = compareBurstPair(combined, ordinary);
      if (combined.chart.sample_interval_ms !== interval) {
        throw new Error(
          'The two burst policies must use the same replay settings.',
        );
      }
      if (Object.values(pair.delta).some((value) => value === null)) {
        throw new Error('A burst pair is missing a measurement.');
      }
      pairs.push({
        number: pairs.length + 1,
        block,
        ...pair,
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
