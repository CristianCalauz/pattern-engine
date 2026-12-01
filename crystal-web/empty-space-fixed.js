import {
  chamberPlaybackRepeats,
  liveDispatchWorkload,
  matchChamberSizeSlices,
  scoreDispatchPair,
} from './live-dispatch.js';
import {
  emptySpaceLiveWarmupFrames,
  emptySpaceLiveWorkload,
} from './empty-space-live.js';
import { nearestRank } from './slice-playback.js';

const cutoff = 72;
export const emptySpaceFixedWorkload = {
  ...liveDispatchWorkload,
  start_step: 0,
  minimum_growth_interval_ms: 0,
  warmup_frames: emptySpaceLiveWarmupFrames,
  viewport_px: emptySpaceLiveWorkload(cutoff).viewport_px,
  render_rate_hz: 120,
  empty_space_until_step: cutoff,
};

export function emptySpaceFixedOrder(repeat) {
  return repeat % 2 ? ['original', 'skip-early'] : ['skip-early', 'original'];
}

const digest = (hash) =>
  typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash);
const validTime = (ms) => Number.isFinite(ms) && ms >= 0;

export function scoreEmptySpaceFixed(run) {
  if (
    !chamberPlaybackRepeats.includes(run.repeat) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter ||
    !validTime(run.empty_space_preparation_ms)
  ) {
    throw new Error('Invalid 120 Hz early-skipping protocol.');
  }
  const order = emptySpaceFixedOrder(run.repeat);
  const timings = scoreDispatchPair(run, emptySpaceFixedWorkload, order);
  const { window_ms: window, empty_space_until_step: cutoff } =
    emptySpaceFixedWorkload;
  for (const { path, frames } of run.measurements) {
    let steps = 0;
    let through;
    let firstTick;
    let cutoffTick;
    const early = [];
    for (const frame of frames) {
      steps += frame.steps;
      if (
        frame.skip_empty_space !== (path === 'skip-early' && steps <= cutoff)
      ) {
        throw new Error(
          'The 120 Hz trace used skipping outside the requested condition.',
        );
      }
      if (frame.steps > 0 && steps <= cutoff) {
        firstTick ??= frame.tick;
        early.push(frame.ready_ms - frame.submitted_ms);
        if (steps === cutoff) {
          through = frame.ready_ms;
          cutoffTick = frame.tick;
        }
      }
    }
    if (!validTime(through) || through >= window) {
      throw new Error('The cutaway did not reach step 72.');
    }
    timings[path].throughMs = through;
    timings[path].earlyFrameP95 = nearestRank(
      early.toSorted((a, b) => a - b),
      0.95,
    );
    timings[path].earlyUnfilledSlots = cutoffTick - firstTick + 1 -
      early.length;
  }
  const original = run.measurements.find((row) => row.path === 'original');
  const skipping = run.measurements.find((row) => row.path === 'skip-early');
  const matched = matchChamberSizeSlices(original, skipping, window);
  timings.original.matchedSliceP95 = matched.smallP95;
  timings['skip-early'].matchedSliceP95 = matched.largeP95;
  return {
    timings,
    jointInputs: matched.counts.both,
    skippingFirst: order[0] === 'skip-early',
  };
}

export function scoreEmptySpaceStartup(run) {
  return scoreCutawayStartup(
    run,
    emptySpaceFixedOrder(run.repeat),
    'skip-early',
  );
}

export function scoreCutawayStartup(run, order, preparationPath) {
  if (
    !chamberPlaybackRepeats.includes(run.repeat) || !digest(run.seed_sha256) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter ||
    run.samples?.map((row) => row.path).join() !== order.join()
  ) {
    throw new Error('Invalid first-cutaway startup protocol.');
  }
  const [width, height] = emptySpaceFixedWorkload.viewport_px;
  for (const row of run.samples) {
    const preparedDuringLabCreation = row.path !== preparationPath;
    const points = [
      row.module_ms,
      row.lab_ms,
      row.renderer_ms,
      row.submitted_ms,
      row.completed_ms,
    ];
    if (
      !points.every(validTime) || points.some((value, index) =>
        index > 0 && value < points[index - 1]
      ) ||
      (row.renderer_ms === row.lab_ms) !== preparedDuringLabCreation ||
      row.seed_sha256 !== run.seed_sha256 || row.pixels !== width * height ||
      !digest(row.pixel_sha256)
    ) {
      throw new Error('Invalid first-cutaway timings, pixels, or seed field.');
    }
  }
  if (run.samples[0].pixel_sha256 !== run.samples[1].pixel_sha256) {
    throw new Error('The startup cutaway pixels changed between renderers.');
  }
  return Object.fromEntries(run.samples.map((row) => [row.path, {
    startupMs: row.completed_ms,
    preparationMs: row.renderer_ms - row.lab_ms,
    seedFrameMs: row.completed_ms - row.submitted_ms,
    labMs: row.lab_ms,
  }]));
}

export function summarizeEmptySpaceFixed(archive) {
  if (
    archive?.format !== 'pattern-engine-fixed-empty-space' ||
    archive.schema_version !== 1 ||
    !digest(archive.seed_sha256) ||
    archive.repeats?.length !== chamberPlaybackRepeats.length ||
    archive.repeats.some(({ replay, startup }, index) =>
      replay.repeat !== chamberPlaybackRepeats[index] ||
      startup.repeat !== replay.repeat ||
      replay.adapter !== archive.adapter ||
      startup.adapter !== archive.adapter ||
      replay.measurements.some((row) =>
        row.start_sha256 !== archive.seed_sha256
      ) ||
      startup.seed_sha256 !== archive.seed_sha256 ||
      JSON.stringify(startup.environment) !== JSON.stringify(replay.environment)
    )
  ) throw new Error('Invalid fixed early-skipping archive.');
  return archive.repeats.map(({ replay, startup }) => {
    const replayed = scoreEmptySpaceFixed(replay);
    const started = scoreEmptySpaceStartup(startup);
    for (const path of Object.keys(started)) {
      Object.assign(replayed.timings[path], started[path]);
    }
    return replayed;
  });
}
