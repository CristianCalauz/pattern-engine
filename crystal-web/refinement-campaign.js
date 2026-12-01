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

// Alternate process order while crossing it with both existing order controls.
export const refinementProcessRepeats = [1, 3, 2, 4];

export function refinementProcessOrder(repeat) {
  return repeat <= 2 ? ['shared', 'separate'] : ['separate', 'shared'];
}

export function refinementCampaignOrder(repeat) {
  return repeat === 1 || repeat === 4
    ? [originalOrderReplayMode, cacheMode]
    : [cacheMode, originalOrderReplayMode];
}

function scoreCampaignPairs(block, separateProcesses) {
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

  return {
    repeat,
    cacheFirst,
    controlFirst: order[0] === originalOrderReplayMode,
    differences,
    responses: [control.responses, cache.responses],
  };
}

function commonSliceIndices(responsePairs) {
  const [first, ...rest] = responsePairs.map((rows) =>
    new Set(rows.map(({ index }) => index))
  );
  return new Set(
    [...first].filter((index) => rest.every((indices) => indices.has(index))),
  );
}

function withMatchedSlices(scored, shared) {
  const { responses, differences, ...order } = scored;
  const sliceDelta = (pair) => {
    const matched = pair.filter((row) => shared.has(row.index));
    const percentile = (key) =>
      nearestRank(matched.map((row) => row[key]).sort((a, b) => a - b), 0.95);
    return percentile('largeMs') - percentile('smallMs');
  };
  const matchedSliceP95 = shared.size
    ? {
      control: (order.cacheFirst ? -1 : 1) * sliceDelta(responses[0]),
      cache: sliceDelta(responses[1]),
    }
    : { control: null, cache: null };
  return {
    ...order,
    sharedInputs: shared.size,
    differences: { ...differences, matchedSliceP95 },
  };
}

export function scoreRefinementCampaignBlock(block, separateProcesses = false) {
  const scored = scoreCampaignPairs(block, separateProcesses);
  return withMatchedSlices(scored, commonSliceIndices(scored.responses));
}

export function scoreRefinementProcessBlock(block) {
  const { repeat, adapter, protocols } = block;
  const order = refinementProcessOrder(repeat);
  if (
    !liveDispatchRepeats.includes(repeat) ||
    protocols?.length !== order.length ||
    protocols.some(({ protocol }, index) => protocol !== order[index])
  ) throw new Error('Invalid refinement process order.');

  const scored = protocols.map(({ protocol, pairs }) =>
    scoreCampaignPairs({ repeat, adapter, pairs }, protocol === 'separate')
  );
  const pairs = protocols.flatMap(({ pairs }) => pairs);
  const [first] = pairs;
  if (
    pairs.some((run) =>
      JSON.stringify(run.environment) !== JSON.stringify(first.environment) ||
      run.measurements[0].start_sha256 !== first.measurements[0].start_sha256
    )
  ) throw new Error('Chrome process setups used different replay conditions.');

  const shared = commonSliceIndices(scored.flatMap((row) => row.responses));
  const results = Object.fromEntries(scored.map((row, index) => {
    const { differences, cacheFirst } = withMatchedSlices(row, shared);
    return [
      order[index],
      Object.fromEntries(
        Object.entries(differences).map(([key, { control, cache }]) => [key, {
          order: control === null ? null : (cacheFirst ? -1 : 1) * control,
          cache,
          adjusted: cache === null ? null : cache - control,
        }]),
      ),
    ];
  }));
  return {
    repeat,
    separateFirst: order[0] === 'separate',
    cacheFirst: scored[0].cacheFirst,
    controlFirst: scored[0].controlFirst,
    sharedInputs: shared.size,
    results,
  };
}

function validateCampaignArchive(archive, format, repeats) {
  if (
    archive?.format !== format ||
    archive.schema_version !== 1 ||
    archive.start_step !== refinementReplayStep ||
    !/^[0-9a-f]{64}$/.test(archive.start_sha256) ||
    archive.blocks?.length !== repeats.length ||
    archive.blocks.some((block, index) =>
      block.repeat !== repeats[index] || block.adapter !== archive.adapter
    )
  ) throw new Error('Invalid interleaved refinement replay archive.');
}

function archiveMatchesPairs(archive, pairs) {
  return pairs?.every((run) =>
    JSON.stringify(run.environment) === JSON.stringify(archive.environment) &&
    run.measurements?.every((row) => row.start_sha256 === archive.start_sha256)
  );
}

function summarizeCampaignArchive(archive, format, separateProcesses) {
  validateCampaignArchive(archive, format, liveDispatchRepeats);
  if (
    archive.blocks.some((block) => !archiveMatchesPairs(archive, block.pairs))
  ) {
    throw new Error('Invalid interleaved refinement replay archive.');
  }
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

export function summarizeRefinementProcesses(archive) {
  validateCampaignArchive(
    archive,
    'pattern-engine-refinement-processes',
    refinementProcessRepeats,
  );
  if (
    archive.blocks.some((block) =>
      !block.protocols?.every(({ pairs }) =>
        archiveMatchesPairs(archive, pairs)
      )
    )
  ) throw new Error('Invalid refinement process archive.');
  return archive.blocks.map(scoreRefinementProcessBlock);
}
