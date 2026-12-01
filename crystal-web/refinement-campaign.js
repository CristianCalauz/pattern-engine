import {
  liveDispatchRepeats,
  matchChamberSizeSlices,
} from './live-dispatch.js';
import { nearestRank } from './slice-playback.js';
import {
  originalOrderReplayMode,
  refinementReplayStep,
  scoreViewReadReplay,
} from './view-reads-live.js';
import { refinementCacheModes } from './view-reads-study.js';

const [cacheMode] = refinementCacheModes;
const metrics = ['throughput', 'frameP95', 'inputs'];

export function refinementCampaignOrder(repeat) {
  return repeat === 1 || repeat === 4
    ? [originalOrderReplayMode, cacheMode]
    : [cacheMode, originalOrderReplayMode];
}

export function scoreRefinementCampaignBlock(block, separateProcesses = false) {
  const { repeat, adapter, pairs } = block;
  const order = refinementCampaignOrder(repeat);
  if (
    !liveDispatchRepeats.includes(repeat) || pairs?.length !== order.length ||
    pairs.some((run, index) =>
      run.repeat !== repeat || run.adapter !== adapter ||
      run.workload?.view_reads !== order[index] ||
      (run.separate_processes === true) !== separateProcesses ||
      JSON.stringify(run.environment) !== JSON.stringify(pairs[0].environment)
    )
  ) throw new Error('Invalid interleaved refinement replay block.');

  const scored = Object.fromEntries(pairs.map((run) => {
    const mode = run.workload.view_reads;
    const { timings } = scoreViewReadReplay(run, refinementReplayStep);
    const original = run.measurements.find((row) => row.path === 'original');
    const alternate = run.measurements.find((row) => row.path === mode);
    const { responses } = matchChamberSizeSlices(
      original,
      alternate,
      run.workload.window_ms,
    );
    return [mode, { run, timings, responses }];
  }));
  const control = scored[originalOrderReplayMode];
  const cache = scored[cacheMode];
  const start = control.run.measurements[0].start_sha256;
  if (cache.run.measurements[0].start_sha256 !== start) {
    throw new Error('Interleaved pairs used different starting fields.');
  }

  const cacheFirst = cache.run.measurements[0].path === cacheMode;
  const controlSign = cacheFirst ? -1 : 1;
  const delta = (pair, mode, key) =>
    pair.timings[mode][key] - pair.timings.original[key];
  const differences = Object.fromEntries(metrics.map((key) => [key, {
    control: controlSign * delta(control, originalOrderReplayMode, key),
    cache: delta(cache, cacheMode, key),
  }]));

  const controlIndices = new Set(control.responses.map((row) => row.index));
  const shared = new Set(
    cache.responses.map((row) => row.index).filter((index) =>
      controlIndices.has(index)
    ),
  );
  const sliceDelta = (pair) => {
    const responses = pair.responses.filter((row) => shared.has(row.index));
    const percentile = (key) =>
      nearestRank(responses.map((row) => row[key]).sort((a, b) => a - b), 0.95);
    return percentile('largeMs') - percentile('smallMs');
  };
  differences.matchedSliceP95 = shared.size
    ? { control: controlSign * sliceDelta(control), cache: sliceDelta(cache) }
    : { control: null, cache: null };
  return {
    repeat,
    cacheFirst,
    controlFirst: order[0] === originalOrderReplayMode,
    sharedInputs: shared.size,
    differences,
  };
}

function summarizeCampaignArchive(archive, format, separateProcesses) {
  if (
    archive?.format !== format ||
    archive.schema_version !== 1 ||
    archive.start_step !== refinementReplayStep ||
    !/^[0-9a-f]{64}$/.test(archive.start_sha256) ||
    archive.blocks?.length !== liveDispatchRepeats.length ||
    archive.blocks.some((block, index) =>
      block.repeat !== liveDispatchRepeats[index] ||
      block.adapter !== archive.adapter ||
      block.pairs?.some((run) =>
        JSON.stringify(run.environment) !==
          JSON.stringify(archive.environment) ||
        run.measurements?.some((row) =>
          row.start_sha256 !== archive.start_sha256
        )
      )
    )
  ) throw new Error('Invalid interleaved refinement replay archive.');
  return archive.blocks.map((block) =>
    scoreRefinementCampaignBlock(block, separateProcesses)
  );
}

export function summarizeRefinementCampaign(archive) {
  return summarizeCampaignArchive(
    archive,
    'pattern-engine-refinement-campaign',
    false,
  );
}

export function summarizeIsolatedRefinementCampaign(archive) {
  return summarizeCampaignArchive(
    archive,
    'pattern-engine-isolated-refinement-campaign',
    true,
  );
}
