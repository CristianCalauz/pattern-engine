import {
  chamberPlaybackRepeats,
  chamberPlaybackSizeWorkload,
  matchChamberSizeSlices,
  scoreChamberPlaybackCaptures,
} from './live-dispatch.js';
import { earlyEmptySpaceSteps } from './empty-space-early.js';
import { nearestRank } from './slice-playback.js';

export const emptySpaceLiveCutoffs = earlyEmptySpaceSteps.slice(1);
export const emptySpaceLiveViewSlices = [-50, 50];
export const emptySpaceLiveWarmupFrames = 32;
export const emptySpaceLiveWorkload = (cutoff, warmed = false) => ({
  ...chamberPlaybackSizeWorkload,
  viewport_px: chamberPlaybackSizeWorkload.framebuffer_sizes_px.at(-1),
  start_step: 0,
  warmup_frames: warmed ? emptySpaceLiveWarmupFrames : 0,
  empty_space_until_step: cutoff,
});

export function emptySpaceLiveOrder(repeat, cutoff) {
  const order = repeat % 2
    ? ['original', 'skip-early']
    : ['skip-early', 'original'];
  return order.map((condition) => ({
    condition,
    path: 'fast-direct',
    viewport_px: emptySpaceLiveWorkload(cutoff).viewport_px,
  }));
}

const digest = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function scoreEmptySpaceLive(run) {
  const cutoff = run.workload?.empty_space_until_step;
  const warmup = run.workload?.warmup_frames;
  if (
    !chamberPlaybackRepeats.includes(run.repeat) ||
    !emptySpaceLiveCutoffs.includes(cutoff) ||
    ![0, emptySpaceLiveWarmupFrames].includes(warmup) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter ||
    !Number.isFinite(run.empty_space_preparation_ms) ||
    run.empty_space_preparation_ms < 0
  ) {
    throw new Error('Invalid early-skipping playback protocol.');
  }
  const workload = emptySpaceLiveWorkload(cutoff, warmup > 0);
  const order = emptySpaceLiveOrder(run.repeat, cutoff);
  if (
    run.measurements?.length !== order.length ||
    run.measurements.some((row, index) =>
      row.condition !== order[index].condition ||
      row.path !== order[index].path ||
      row.viewport_px?.join() !== order[index].viewport_px.join()
    )
  ) throw new Error('Invalid playback order or canvas dimensions.');
  const pixels = workload.viewport_px[0] * workload.viewport_px[1];
  if (
    run.pixel_checks?.length !== 2 * emptySpaceLiveViewSlices.length ||
    new Set(run.pixel_checks.map((row) => row.original_sha256)).size < 2 ||
    run.pixel_checks.some((row, index) =>
      row.step !== (index < emptySpaceLiveViewSlices.length ? 0 : cutoff) ||
      row.slice !==
        emptySpaceLiveViewSlices[index % emptySpaceLiveViewSlices.length] ||
      row.pixels !== pixels || !digest(row.original_sha256) ||
      row.original_sha256 !== row.skipping_sha256
    )
  ) throw new Error('The live canvas pixel checks failed.');

  const paths = order.map(({ condition }) => condition);
  const timings = scoreChamberPlaybackCaptures(
    {
      ...run,
      measurements: run.measurements.map((row) => ({
        ...row,
        path: row.condition,
      })),
    },
    workload,
    paths,
  );
  for (const { condition, frames } of run.measurements) {
    let steps = 0;
    let through;
    const earlyGrowth = [];
    for (
      const { steps: batch, ready_ms, submitted_ms, skip_empty_space } of frames
    ) {
      steps += batch;
      if (
        skip_empty_space !== (condition === 'skip-early' && steps <= cutoff)
      ) {
        throw new Error(
          'Skipping was used outside its recorded growth window.',
        );
      }
      if (batch > 0 && steps <= cutoff) {
        earlyGrowth.push(ready_ms - submitted_ms);
      }
      if (batch > 0 && steps === cutoff) through = ready_ms;
    }
    if (!Number.isFinite(through) || through >= workload.window_ms) {
      throw new Error('The live field did not reach the early cutoff in time.');
    }
    timings[condition].throughMs = through;
    timings[condition].earlyGrowthP95 = nearestRank(
      earlyGrowth.toSorted((a, b) => a - b),
      0.95,
    );
  }
  const original = run.measurements.find(({ condition }) =>
    condition === 'original'
  );
  const skipping = run.measurements.find(({ condition }) =>
    condition === 'skip-early'
  );
  const shared = matchChamberSizeSlices(original, skipping, workload.window_ms);
  timings.original.matchedSliceP95 = shared.smallP95;
  timings['skip-early'].matchedSliceP95 = shared.largeP95;
  return {
    timings,
    jointInputs: shared.counts.both,
    skippingFirst: paths[0] === 'skip-early',
    preparationMs: run.empty_space_preparation_ms,
  };
}

export function summarizeEmptySpaceLive(archive) {
  if (
    archive?.format !== 'pattern-engine-live-empty-space' ||
    archive.schema_version !== 1 ||
    archive.cohorts?.map(({ warmup_frames }) => warmup_frames).join() !==
      [0, emptySpaceLiveWarmupFrames].join()
  ) throw new Error('Invalid live empty-space archive.');
  return archive.cohorts.map(({ warmup_frames, repeats }) => {
    if (
      repeats?.length !== chamberPlaybackRepeats.length ||
      repeats.some((run, index) =>
        run.repeat !== chamberPlaybackRepeats[index] ||
        run.adapter !== archive.adapter ||
        run.workload?.empty_space_until_step !== archive.cutoff ||
        run.workload.warmup_frames !== warmup_frames ||
        run.measurements.some((row) => row.start_sha256 !== archive.seed_sha256)
      )
    ) throw new Error('A live empty-space cohort used a different setup.');
    return { warmup_frames, sessions: repeats.map(scoreEmptySpaceLive) };
  });
}
