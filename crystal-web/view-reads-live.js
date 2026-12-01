import { scoreCutawayStartup } from './empty-space-fixed.js';
import { emptySpaceLiveWarmupFrames } from './empty-space-live.js';
import {
  chamberPlaybackSizes,
  liveDispatchRepeats,
  liveDispatchWorkload,
  matchChamberSizeSlices,
  scoreDispatchPair,
} from './live-dispatch.js';
import { refinementCacheModes, viewReadModes } from './view-reads-study.js';

const liveViewReadModes = [...viewReadModes, ...refinementCacheModes];

export const isViewReadModeFlag = (option) =>
  liveViewReadModes.some((mode) => option === `--view-reads=${mode}`);

export const viewReadReplayWorkload = (mode) => ({
  ...liveDispatchWorkload,
  start_step: 0,
  minimum_growth_interval_ms: 0,
  warmup_frames: emptySpaceLiveWarmupFrames,
  viewport_px: chamberPlaybackSizes.at(-1).viewport_px,
  render_rate_hz: 120,
  view_reads: mode,
});

export function viewReadReplayOrder(repeat, mode) {
  return repeat % 2 ? ['original', mode] : [mode, 'original'];
}

export function scoreViewReadReplay(run) {
  const mode = run.workload?.view_reads;
  if (
    !liveViewReadModes.includes(mode) ||
    !liveDispatchRepeats.includes(run.repeat) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid field-read replay protocol.');
  }
  const order = viewReadReplayOrder(run.repeat, mode);
  const workload = viewReadReplayWorkload(mode);
  const timings = scoreDispatchPair(run, workload, order);
  const original = run.measurements.find((row) => row.path === 'original');
  const candidate = run.measurements.find((row) => row.path === mode);
  const matched = matchChamberSizeSlices(
    original,
    candidate,
    workload.window_ms,
  );
  timings.original.matchedSliceP95 = matched.smallP95;
  timings[mode].matchedSliceP95 = matched.largeP95;
  return { timings, jointInputs: matched.counts.both };
}

export function scoreViewReadStartup(run) {
  if (
    !liveViewReadModes.includes(run.view_reads) ||
    !liveDispatchRepeats.includes(run.repeat)
  ) {
    throw new Error('Invalid field-read startup protocol.');
  }
  return scoreCutawayStartup(
    run,
    viewReadReplayOrder(run.repeat, run.view_reads),
  );
}

export function summarizeViewReadReplay(archive) {
  const mode = archive?.mode;
  if (
    archive?.format !== 'pattern-engine-live-view-reads' ||
    archive.schema_version !== 1 ||
    !liveViewReadModes.includes(mode) || !archive.adapters?.length
  ) {
    throw new Error('Invalid field-read replay archive.');
  }
  return archive.adapters.map(({ id, label, seed_sha256, repeats }) => {
    if (
      repeats?.length !== liveDispatchRepeats.length ||
      repeats.some(({ replay, startup }, index) =>
        replay.repeat !== liveDispatchRepeats[index] ||
        startup.repeat !== replay.repeat ||
        replay.adapter !== label || startup.adapter !== label ||
        replay.workload?.view_reads !== mode || startup.view_reads !== mode ||
        replay.measurements.some((row) => row.start_sha256 !== seed_sha256) ||
        startup.seed_sha256 !== seed_sha256 ||
        JSON.stringify(startup.environment) !==
          JSON.stringify(replay.environment)
      )
    ) {
      throw new Error(
        'A field-read replay used a different adapter, seed, or protocol.',
      );
    }
    return {
      id,
      label,
      mode,
      sessions: repeats.map(({ replay, startup }) => {
        const scored = scoreViewReadReplay(replay);
        for (
          const [path, values] of Object.entries(scoreViewReadStartup(startup))
        ) {
          Object.assign(scored.timings[path], values);
        }
        return scored;
      }),
    };
  });
}
