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
export const refinementReplayStep = 240;
export const originalOrderReplayMode = 'original-repeat';

export const isViewReadModeFlag = (option) =>
  liveViewReadModes.some((mode) => option === `--view-reads=${mode}`);

export const viewReadReplayWorkload = (mode, startStep = 0) => ({
  ...liveDispatchWorkload,
  start_step: startStep,
  minimum_growth_interval_ms: 0,
  warmup_frames: emptySpaceLiveWarmupFrames,
  viewport_px: chamberPlaybackSizes.at(-1).viewport_px,
  render_rate_hz: 120,
  view_reads: mode,
});

export function viewReadReplayOrder(repeat, mode) {
  if (mode === originalOrderReplayMode) return ['original', mode];
  return repeat % 2 ? ['original', mode] : [mode, 'original'];
}

export function scoreViewReadReplay(run, startStep = 0) {
  const mode = run.workload?.view_reads;
  const allowed = startStep === 0
    ? liveViewReadModes
    : startStep === refinementReplayStep
    ? [...refinementCacheModes, originalOrderReplayMode]
    : [];
  if (
    !allowed.includes(mode) ||
    !liveDispatchRepeats.includes(run.repeat) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid field-read replay protocol.');
  }
  const order = viewReadReplayOrder(run.repeat, mode);
  const workload = viewReadReplayWorkload(mode, startStep);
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

export function summarizeMatureRefinementReplay(archive) {
  return summarizeMatureReplay(
    archive,
    'pattern-engine-mature-refinement-replay',
    refinementCacheModes[0],
  );
}

export function summarizeOriginalOrderReplay(archive) {
  return summarizeMatureReplay(
    archive,
    'pattern-engine-original-order-replay',
    originalOrderReplayMode,
  );
}

function summarizeMatureReplay(archive, format, mode) {
  if (
    archive?.format !== format ||
    archive.schema_version !== 1 ||
    archive.start_step !== refinementReplayStep ||
    archive.mode !== mode || !archive.adapters?.length
  ) throw new Error('Invalid mature replay archive.');
  return archive.adapters.map(({ id, label, start_sha256, repeats }) => {
    if (
      repeats?.length !== liveDispatchRepeats.length ||
      repeats.some((run, index) =>
        run.repeat !== liveDispatchRepeats[index] || run.adapter !== label ||
        run.workload?.view_reads !== mode ||
        run.measurements?.some((row) => row.start_sha256 !== start_sha256)
      )
    ) {
      throw new Error(
        'A mature replay used a different starting field or protocol.',
      );
    }
    return {
      id,
      label,
      mode,
      sessions: repeats.map((run) =>
        scoreViewReadReplay(run, refinementReplayStep)
      ),
    };
  });
}
