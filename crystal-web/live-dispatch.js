import {
  captureStartStep,
  captureWindowMs,
  playbackSlicePlan,
} from './playback-capture.js';
import { nearestRank } from './slice-playback.js';
import { chamberPlaybackModes } from './chamber-playback.js';

export const liveDispatchWorkload = {
  grid_edge: 63,
  start_step: captureStartStep,
  rotation_degrees: 18,
  dissolved_levels: [0.64, 0.64, 0.64],
  steps_per_growth_frame: 2,
  minimum_growth_interval_ms: 40,
  window_ms: captureWindowMs,
  warmup_frames: 6,
  viewport_px: [720, 504],
  camera: { yaw: 0.10, pitch: 0.56, distance: 2.58 },
  cut_mode: 1,
  start_slice_percent: 50,
};

export const liveDispatchPaths = ['direct', 'tiled'];
export const liveDispatchRepeats = [1, 2, 3, 4];
export const chamberPlaybackRepeats = [1, 2, 3, 4, 5, 6];
export const chamberPlaybackWorkload = {
  ...liveDispatchWorkload,
  warmup_frames: liveDispatchWorkload.start_step /
    liveDispatchWorkload.steps_per_growth_frame,
  mode_gaps_ms: Object.fromEntries(
    Object.entries(chamberPlaybackModes).map((
      [mode, { minimumGap }],
    ) => [mode, minimumGap]),
  ),
};
export const chamberPlaybackSizes = [
  { id: 'small', viewport_px: chamberPlaybackWorkload.viewport_px },
  { id: 'large', viewport_px: [960, 672] },
];
export const chamberFastModes = ['fast-direct', 'fast-tiled'];
export const chamberPlaybackSizeWorkload = {
  ...chamberPlaybackWorkload,
  framebuffer_sizes_px: chamberPlaybackSizes.map(({ viewport_px }) =>
    viewport_px
  ),
};

export const chamberPassWorkload = {
  grid_edge: liveDispatchWorkload.grid_edge,
  start_step: liveDispatchWorkload.start_step,
  rotation_degrees: liveDispatchWorkload.rotation_degrees,
  dissolved_levels: liveDispatchWorkload.dissolved_levels,
  steps_per_growth_frame: liveDispatchWorkload.steps_per_growth_frame,
  warmup_render_frames: liveDispatchWorkload.warmup_frames,
  camera: liveDispatchWorkload.camera,
  cut_mode: liveDispatchWorkload.cut_mode,
  start_slice_percent: liveDispatchWorkload.start_slice_percent,
};
export const chamberPassSlices = playbackSlicePlan('burst').map(({ slice_percent }) => slice_percent);
export const chamberPassMetrics = ['growth_ms', 'render_ms', 'completion_ms'];

export function chamberPlaybackOrder(repeat) {
  const modes = Object.keys(chamberPlaybackModes);
  const first = (repeat - 1) % modes.length;
  const rest = modes.filter((_, index) => index !== first);
  return [modes[first], ...(repeat > modes.length ? rest.reverse() : rest)];
}

export function chamberPlaybackSizeOrder(repeat) {
  const conditions = chamberPlaybackSizes.flatMap(({ id, viewport_px }) =>
    chamberFastModes.map((path) => ({
      condition: `${id}/${path}`,
      path,
      viewport_px,
    }))
  );
  // Balance both position and the condition immediately before a run.
  return [0, 1, 3, 2].map((index) =>
    conditions[(index + repeat - 1) % conditions.length]
  );
}
const sweepWorkload = { ...liveDispatchWorkload, render_rate_hz: 120 };
export const liveDispatchConditions = [
  { id: 'paced', workload: sweepWorkload },
  {
    id: 'faster',
    workload: { ...sweepWorkload, minimum_growth_interval_ms: 24 },
  },
  {
    id: 'every-frame',
    workload: { ...sweepWorkload, minimum_growth_interval_ms: 0 },
  },
  {
    id: 'larger',
    workload: {
      ...sweepWorkload,
      minimum_growth_interval_ms: 0,
      viewport_px: [1080, 756],
    },
  },
];

export function liveDispatchOrder(repeat) {
  return repeat % 2 === 1 ? liveDispatchPaths : liveDispatchPaths.toReversed();
}

export function liveDispatchSweepPlan(repeat) {
  // Each condition appears once in every position and directly precedes each other condition once.
  return [0, 1, 3, 2].map((slot) => {
    const index = (slot + repeat - 1) % liveDispatchConditions.length;
    return {
      ...liveDispatchConditions[index],
      order: liveDispatchOrder(repeat + index),
    };
  });
}

const finiteTime = (time) => Number.isFinite(time) && time >= 0;
const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function scoreLiveDispatchRun(run) {
  if (!liveDispatchRepeats.includes(run.repeat)) {
    throw new Error('Invalid rendered dispatch protocol.');
  }
  return scoreDispatchPair(
    run,
    liveDispatchWorkload,
    liveDispatchOrder(run.repeat),
  );
}

export function scoreDispatchPair(
  run,
  expectedWorkload,
  order,
) {
  const { workload, measurements } = run;
  const plan = playbackSlicePlan('burst');
  const {
    start_step,
    steps_per_growth_frame: batch,
    window_ms: window,
    render_rate_hz: renderRate,
    minimum_growth_interval_ms: interval,
  } = expectedWorkload;
  const scheduledTicks = window * (renderRate ?? 0) / 1000;
  const tickPeriod = renderRate ? 1000 / renderRate : 0;
  if (
    Object.keys(expectedWorkload).some((key) =>
      JSON.stringify(workload?.[key]) !==
        JSON.stringify(expectedWorkload[key])
    ) ||
    measurements?.map(({ path }) => path).join() !==
      order.join() ||
    !finiteTime(run.tiled_preparation_ms)
  ) throw new Error('Invalid rendered dispatch protocol.');

  const seed = measurements[0].start_sha256;
  if (
    !digest(seed) || measurements.some((sample) => sample.start_sha256 !== seed)
  ) {
    throw new Error('Rendered dispatch must start with matching fields.');
  }

  return Object.fromEntries(
    measurements.map(
      (
        {
          path,
          frames,
          inputs,
          final_field: final,
          render_ticks,
          busy_ticks,
          missed_ticks,
        },
      ) => {
        if (!frames?.length || inputs?.length !== plan.length) {
          throw new Error('Expected the complete burst plan.');
        }
        if (
          renderRate && (
            !Number.isInteger(render_ticks) || !Number.isInteger(busy_ticks) ||
            !Number.isInteger(missed_ticks) || missed_ticks < 0 ||
            busy_ticks < 0 || render_ticks - busy_ticks < frames.length ||
            render_ticks + missed_ticks !== scheduledTicks
          )
        ) throw new Error('Invalid render tick counts.');
        for (
          const [index, { slice_percent, scheduled_ms, input_ms }] of inputs
            .entries()
        ) {
          const expected = plan[index];
          if (
            expected.slice_percent !== slice_percent ||
            expected.scheduled_ms !== scheduled_ms ||
            !finiteTime(input_ms) || input_ms + 0.01 < scheduled_ms ||
            input_ms >= window ||
            input_ms < (inputs[index - 1]?.input_ms ?? 0)
          ) throw new Error('Invalid observed slice input.');
        }

        let submittedSteps = 0;
        let completedSteps = 0;
        let previousReady = 0;
        let previousInput = -1;
        let previousTick = -1;
        let previousGrowthTick = -Infinity;
        const frameTimes = [];
        const growthFrameTimes = [];
        const sliceTimes = [];
        for (
          const { started_ms, submitted_ms, ready_ms, steps, input, tick }
            of frames
        ) {
          if (
            !finiteTime(started_ms) || started_ms < previousReady ||
            started_ms >= window ||
            !finiteTime(submitted_ms) || submitted_ms < started_ms ||
            !finiteTime(ready_ms) || ready_ms < submitted_ms ||
            (steps !== 0 && steps !== batch) || (steps === 0 && input === null)
          ) throw new Error('Invalid rendered frame timing or work.');
          if (renderRate) {
            if (
              !Number.isInteger(tick) || tick <= previousTick ||
              tick >= scheduledTicks ||
              started_ms + 0.01 < tick * tickPeriod ||
              (tick + 1) * tickPeriod + 0.01 < started_ms ||
              (steps &&
                (tick - previousGrowthTick) * tickPeriod + 0.01 < interval)
            ) {
              throw new Error(
                'Frame work did not match the fixed render schedule.',
              );
            }
            previousTick = tick;
            if (steps) previousGrowthTick = tick;
          }
          previousReady = ready_ms;
          submittedSteps += steps;

          if (input !== null) {
            if (
              !Number.isInteger(input) || input <= previousInput ||
              !inputs[input] ||
              inputs[input].input_ms > started_ms
            ) throw new Error('Invalid slice completion evidence.');
            if (ready_ms < window) {
              sliceTimes.push(ready_ms - inputs[input].input_ms);
            }
            previousInput = input;
          }
          if (ready_ms < window) {
            completedSteps += steps;
            const duration = ready_ms - submitted_ms;
            frameTimes.push(duration);
            if (steps) growthFrameTimes.push(duration);
          }
        }

        if (
          !completedSteps || !sliceTimes.length ||
          final?.step !== start_step + submittedSteps ||
          !digest(final.field_sha256) ||
          final.field_sha256 !== final.direct_reference_sha256 ||
          final.field_sha256 === seed || final.max_error_vs_direct !== 0 ||
          !finiteTime(final.max_relative_inventory_drift) ||
          final.max_relative_inventory_drift > 2e-6
        ) {
          throw new Error(
            'Rendered playback failed its direct field comparison.',
          );
        }

        return [path, {
          throughput: completedSteps / (window / 1000),
          frameP95: nearestRank(frameTimes.toSorted((a, b) => a - b), 0.95),
          growthFrameP95: nearestRank(
            growthFrameTimes.toSorted((a, b) => a - b),
            0.95,
          ),
          sliceP95: nearestRank(sliceTimes.toSorted((a, b) => a - b), 0.95),
          inputs: sliceTimes.length,
          frames: frameTimes.length,
          maxDrift: final.max_relative_inventory_drift,
          ...(renderRate && {
            busyPercent: 100 * busy_ticks / render_ticks,
            missedPercent: 100 * missed_ticks / scheduledTicks,
          }),
        }];
      },
    ),
  );
}

export function scoreChamberPlaybackRun(run) {
  if (!chamberPlaybackRepeats.includes(run.repeat)) {
    throw new Error('Invalid chamber playback repeat.');
  }
  return scoreChamberPlaybackCaptures(
    run,
    chamberPlaybackWorkload,
    chamberPlaybackOrder(run.repeat),
  );
}

export function scoreChamberPlaybackCaptures(run, workload, order) {
  const scores = scoreDispatchPair(run, workload, order);
  for (const { path, animation_callbacks } of run.measurements) {
    if (
      !Number.isInteger(animation_callbacks) ||
      animation_callbacks < scores[path].frames
    ) {
      throw new Error('Invalid live animation callback count.');
    }
    scores[path].animationHz = animation_callbacks /
      (workload.window_ms / 1000);
    scores[path].growthCallbackPercent = 100 * scores[path].throughput /
      (scores[path].animationHz *
        workload.steps_per_growth_frame);
  }
  return scores;
}

export function scoreChamberPlaybackSizeRun(run) {
  if (!liveDispatchRepeats.includes(run.repeat)) {
    throw new Error('Invalid chamber framebuffer repeat.');
  }
  const order = chamberPlaybackSizeOrder(run.repeat);
  if (
    run.measurements?.length !== order.length || run.measurements.some(
      ({ condition, path, viewport_px }, index) =>
        condition !== order[index].condition ||
        path !== order[index].path ||
        viewport_px?.join() !== order[index].viewport_px.join(),
    )
  ) {
    throw new Error(
      'Chamber framebuffer conditions are out of order or the wrong size.',
    );
  }
  if (
    new Set(run.measurements.map(({ start_sha256 }) => start_sha256)).size !== 1
  ) {
    throw new Error('Both framebuffer sizes must start from the same field.');
  }
  return Object.fromEntries(chamberPlaybackSizes.map(({ id }) => {
    const measurements = run.measurements.filter(({ condition }) =>
      condition.startsWith(id + '/')
    );
    return [
      id,
      scoreChamberPlaybackCaptures(
        { ...run, measurements },
        chamberPlaybackSizeWorkload,
        order.filter(({ condition }) => condition.startsWith(id + '/')).map((
          { path },
        ) => path),
      ),
    ];
  }));
}

export function scoreChamberPassRun(run) {
  const expectedStep = chamberPassWorkload.start_step +
    chamberPassSlices.length * chamberPassWorkload.steps_per_growth_frame;
  if (
    !liveDispatchRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(chamberPassWorkload) ||
    run.slices_percent?.join() !== chamberPassSlices.join() ||
    !run.environment?.adapter?.vendor || run.environment.adapter.isFallbackAdapter ||
    !digest(run.direct_reference_sha256) || run.measurements?.length !== 4
  ) {
    throw new Error('Invalid chamber pass timing protocol.');
  }

  const order = chamberPlaybackSizeOrder(run.repeat);
  const start = run.measurements[0]?.start_sha256;
  if (!digest(start) || start === run.direct_reference_sha256) {
    throw new Error('Missing chamber pass starting field.');
  }
  const conditions = new Map(run.measurements.map((measurement, index) => {
    const { condition, path, viewport_px, start_sha256, final_field, frames } = measurement;
    const expected = order[index];
    if (
      condition !== expected.condition || path !== expected.path ||
      viewport_px?.join() !== expected.viewport_px.join() || start_sha256 !== start ||
      final_field?.step !== expectedStep || final_field.field_sha256 !== run.direct_reference_sha256 ||
      !finiteTime(final_field.max_relative_inventory_drift) ||
      final_field.max_relative_inventory_drift > 2e-6 || frames?.length !== chamberPassSlices.length ||
      frames.some(frame => chamberPassMetrics.some(key => !finiteTime(frame[key])) ||
        frame.growth_ms === 0 || frame.render_ms === 0)
    ) {
      throw new Error('Invalid paired timings or field comparison for ' + condition + '.');
    }
    return [condition, frames];
  }));

  return Object.fromEntries(chamberFastModes.map(path => {
    const small = conditions.get('small/' + path);
    const large = conditions.get('large/' + path);
    return [path, Object.fromEntries(chamberPassMetrics.map(key => [key, {
      small: median(small.map(frame => frame[key])),
      large: median(large.map(frame => frame[key])),
      paired: median(small.map((frame, index) => large[index][key] - frame[key])),
    }]))];
  }));
}

export function summarizeChamberPasses(archive) {
  if (
    archive?.format !== 'pattern-engine-chamber-passes' || archive.schema_version !== 1 ||
    !archive.adapters?.length
  ) {
    throw new Error('Invalid chamber pass timing archive.');
  }
  return archive.adapters.map(({ id, label, repeats }) => {
    if (
      repeats?.length !== liveDispatchRepeats.length ||
      repeats.some((run, index) => run.repeat !== liveDispatchRepeats[index] || run.adapter !== label)
    ) {
      throw new Error('Incomplete chamber pass timing repeats.');
    }
    const sessions = repeats.map(scoreChamberPassRun);
    if (
      new Set(repeats.map(run => run.measurements[0].start_sha256)).size !== 1 ||
      new Set(repeats.map(run => run.direct_reference_sha256)).size !== 1
    ) {
      throw new Error('The chamber pass repeats used different fields.');
    }
    return { id, label, sessions };
  });
}

export function scoreLiveDispatchSweepRun({ repeat, cases }) {
  if (!liveDispatchRepeats.includes(repeat)) {
    throw new Error('Invalid dispatch sweep repeat.');
  }
  const plan = liveDispatchSweepPlan(repeat);
  if (
    cases?.map(({ condition }) => condition).join() !==
      plan.map(({ id }) => id).join()
  ) {
    throw new Error('Dispatch sweep conditions are out of order.');
  }
  const starts = new Set(
    cases.flatMap(({ measurements }) =>
      measurements?.map(({ start_sha256 }) => start_sha256) ?? []
    ),
  );
  if (starts.size !== 1) {
    throw new Error('All sweep conditions must share the same starting field.');
  }
  return Object.fromEntries(cases.map((entry, index) => {
    const { id, workload, order } = plan[index];
    return [id, scoreDispatchPair({ ...entry, repeat }, workload, order)];
  }));
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function matchChamberSizeSlices(small, large, windowMs) {
  const plan = small.inputs;
  if (
    large.inputs.length !== plan.length ||
    plan.some(({ scheduled_ms, slice_percent }, index) =>
      scheduled_ms !== large.inputs[index].scheduled_ms ||
      slice_percent !== large.inputs[index].slice_percent
    )
  ) throw new Error('Expected the same ordered slice requests at both sizes.');

  const completions = ({ frames, inputs }) =>
    new Map(
      frames.filter(
        ({ input, ready_ms }) => input !== null && ready_ms < windowMs,
      ).map((
        { input, ready_ms },
      ) => [input, ready_ms - inputs[input].input_ms]),
    );
  const smallTimes = completions(small);
  const largeTimes = completions(large);
  const counts = { both: 0, smallOnly: 0, largeOnly: 0, neither: 0 };
  const responses = [];
  for (const index of plan.keys()) {
    const smallMs = smallTimes.get(index);
    const largeMs = largeTimes.get(index);
    if (smallMs !== undefined && largeMs !== undefined) {
      counts.both++;
      responses.push({ index, smallMs, largeMs, delta: largeMs - smallMs });
    } else if (smallMs !== undefined) counts.smallOnly++;
    else if (largeMs !== undefined) counts.largeOnly++;
    else counts.neither++;
  }
  const p95 = (key) =>
    responses.length
      ? nearestRank(
        responses.map((sample) => sample[key]).sort((a, b) => a - b),
        0.95,
      )
      : null;
  return {
    counts,
    responses,
    smallP95: p95('smallMs'),
    largeP95: p95('largeMs'),
  };
}

function matchedAdapters(
  archive,
  format,
  expectedRepeats = liveDispatchRepeats,
) {
  if (
    archive.format !== format ||
    archive.schema_version !== 1 ||
    archive.adapters?.length !== 2
  ) throw new Error('Invalid rendered dispatch archive.');
  for (const { repeats } of archive.adapters) {
    if (
      repeats?.map(({ repeat }) => repeat).join() !== expectedRepeats.join()
    ) {
      throw new Error('Unexpected matched session order.');
    }
  }
  return archive.adapters;
}

export function summarizeChamberPlayback(archive) {
  return matchedAdapters(
    archive,
    'pattern-engine-chamber-playback',
    chamberPlaybackRepeats,
  ).map(({ id, label, repeats }) => {
    const cases = repeats.map(scoreChamberPlaybackRun);
    const starts = new Set(
      repeats.map((run) => run.measurements[0].start_sha256),
    );
    if (starts.size !== 1) {
      throw new Error(
        'Playback sessions on one adapter must share a starting field.',
      );
    }
    return { id, label, cases };
  });
}

export function summarizeChamberPlaybackSizes(archive) {
  return matchedAdapters(archive, 'pattern-engine-chamber-playback-sizes').map(
    ({ id, label, repeats }) => {
      const cases = repeats.map(scoreChamberPlaybackSizeRun);
      const starts = new Set(
        repeats.map((run) => run.measurements[0].start_sha256),
      );
      if (starts.size !== 1) {
        throw new Error(
          'Framebuffer sessions on one adapter must share a starting field.',
        );
      }
      const paths = chamberFastModes.map((path) => {
        const sessions = repeats.map(({ measurements }, index) => {
          const select = (size) =>
            measurements.find(({ condition }) =>
              condition === `${size}/${path}`
            );
          const matched = matchChamberSizeSlices(
            select('small'),
            select('large'),
            chamberPlaybackSizeWorkload.window_ms,
          );
          return {
            small: {
              ...cases[index].small[path],
              matchedP95: matched.smallP95,
            },
            large: {
              ...cases[index].large[path],
              matchedP95: matched.largeP95,
            },
            matched,
          };
        });
        return { path, sessions };
      });
      return { id, label, paths };
    },
  );
}

const dispatchMetrics = [
  'throughput',
  'frameP95',
  'growthFrameP95',
  'sliceP95',
  'inputs',
  'frames',
];

function summarizePairs(cases, metrics) {
  return Object.fromEntries(metrics.map((key) => [
    key,
    {
      direct: median(cases.map((run) => run.direct[key])),
      tiled: median(cases.map((run) => run.tiled[key])),
      delta: median(cases.map((run) => run.tiled[key] - run.direct[key])),
    },
  ]));
}

export function summarizeLiveDispatch(archive) {
  return matchedAdapters(archive, 'pattern-engine-live-dispatch').map(
    ({ id, label, repeats }) => {
      const cases = repeats.map(scoreLiveDispatchRun);
      return {
        id,
        label,
        cases,
        metrics: summarizePairs(cases, dispatchMetrics),
      };
    },
  );
}

export function summarizeLiveDispatchSweep(archive) {
  return matchedAdapters(archive, 'pattern-engine-live-dispatch-sweep').map(
    ({ id, label, repeats }) => {
      const sessions = repeats.map(scoreLiveDispatchSweepRun);
      const starts = new Set(
        repeats.map((run) => run.cases[0].measurements[0].start_sha256),
      );
      if (starts.size !== 1) {
        throw new Error(
          'Sweep sessions on one adapter must share a starting field.',
        );
      }
      const conditions = liveDispatchConditions.map(({ id, workload }) => {
        const cases = sessions.map((session) => session[id]);
        return {
          id,
          workload,
          cases,
          metrics: summarizePairs(cases, [
            ...dispatchMetrics,
            'busyPercent',
            'missedPercent',
          ]),
        };
      });
      return { id, label, conditions };
    },
  );
}
