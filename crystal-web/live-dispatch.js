import {
  captureStartStep,
  captureWindowMs,
  playbackSlicePlan,
} from './playback-capture.js';
import { nearestRank } from './slice-playback.js';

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

export function liveDispatchOrder(repeat) {
  return repeat % 2 === 1 ? liveDispatchPaths : liveDispatchPaths.toReversed();
}

const finiteTime = (time) => Number.isFinite(time) && time >= 0;
const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function scoreLiveDispatchRun(run) {
  const { repeat, workload, measurements } = run;
  const plan = playbackSlicePlan('burst');
  const { start_step, steps_per_growth_frame: batch, window_ms: window } =
    liveDispatchWorkload;
  if (
    !liveDispatchRepeats.includes(repeat) ||
    Object.keys(liveDispatchWorkload).some((key) =>
      JSON.stringify(workload?.[key]) !==
        JSON.stringify(liveDispatchWorkload[key])
    ) ||
    measurements?.map(({ path }) => path).join() !==
      liveDispatchOrder(repeat).join() ||
    !finiteTime(run.tiled_preparation_ms)
  ) throw new Error('Invalid rendered dispatch protocol.');

  const seed = measurements[0].start_sha256;
  if (
    !digest(seed) || measurements.some((sample) => sample.start_sha256 !== seed)
  ) {
    throw new Error('Rendered dispatch must start with matching fields.');
  }

  return Object.fromEntries(
    measurements.map(({ path, frames, inputs, final_field: final }) => {
      if (!frames?.length || inputs?.length !== plan.length) {
        throw new Error('Expected the complete burst plan.');
      }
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
      const frameTimes = [];
      const growthFrameTimes = [];
      const sliceTimes = [];
      for (
        const { started_ms, submitted_ms, ready_ms, steps, input } of frames
      ) {
        if (
          !finiteTime(started_ms) || started_ms < previousReady ||
          started_ms >= window ||
          !finiteTime(submitted_ms) || submitted_ms < started_ms ||
          !finiteTime(ready_ms) || ready_ms < submitted_ms ||
          (steps !== 0 && steps !== batch) || (steps === 0 && input === null)
        ) throw new Error('Invalid rendered frame timing or work.');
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
      }];
    }),
  );
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function summarizeLiveDispatch(archive) {
  if (
    archive.format !== 'pattern-engine-live-dispatch' ||
    archive.schema_version !== 1 ||
    archive.adapters?.length !== 2
  ) throw new Error('Invalid rendered dispatch archive.');

  return archive.adapters.map(({ id, label, repeats }) => {
    if (
      repeats?.map(({ repeat }) => repeat).join() !== liveDispatchRepeats.join()
    ) {
      throw new Error('Expected four matched sessions per adapter.');
    }
    const cases = repeats.map(scoreLiveDispatchRun);
    const metrics = Object.fromEntries(
      [
        'throughput',
        'frameP95',
        'growthFrameP95',
        'sliceP95',
        'inputs',
        'frames',
      ].map((key) => [
        key,
        {
          direct: median(cases.map((run) => run.direct[key])),
          tiled: median(cases.map((run) => run.tiled[key])),
          delta: median(cases.map((run) => run.tiled[key] - run.direct[key])),
        },
      ]),
    );
    return { id, label, metrics, cases };
  });
}
