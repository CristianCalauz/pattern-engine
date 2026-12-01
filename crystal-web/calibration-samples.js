import { calibrationSetupTimes } from './calibration-setup.js';
import {
  calibrateDispatch,
  predictedDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const budgets = [3, 11];
const heldOutEdges = [23, 24, 26, 43, 46, 48];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function sampleBudgetSequence(repeat) {
  const ascending = [3, 11];
  const descending = [11, 3];
  return repeat % 2 === 1 ? [ascending, descending] : [descending, ascending];
}

export function sampleBudgetHeldOutOrder(repeat) {
  const offset = repeat - 1;
  return heldOutEdges.slice(offset).concat(heldOutEdges.slice(0, offset));
}

export function sampleBudgetPicks(baseline, blocks, edge) {
  return blocks.map((block) =>
    Object.fromEntries(block.map((probe) => {
      const choice = calibrateDispatch([baseline, probe]);
      return [
        probe.sample_count,
        predictedDispatch(choice, edge, 'margin').margin_probe,
      ];
    }))
  );
}

export function scoreSampleBudgetRun(run) {
  const {
    repeat,
    baseline,
    blocks,
    held_out: heldOut,
    timing,
    validation_limits: limits,
  } = run;
  const [baselineEdge, probeEdge] = sizeCalibrationEdges;
  const sequence = sampleBudgetSequence(repeat);
  if (
    !Number.isInteger(repeat) || repeat < 1 || repeat > 6 ||
    !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 ||
    timing.held_out_samples !== 11 ||
    baseline?.sample_count !== 3 || blocks?.length !== 2 ||
    blocks.some((block, i) =>
      block.map((probe) => probe.sample_count).join() !== sequence[i].join()
    ) ||
    heldOut?.map((grid) => grid.grid_edge).join() !==
      sampleBudgetHeldOutOrder(repeat).join()
  ) {
    throw new Error('Invalid sample-count protocol.');
  }
  calibrationSetupTimes(baseline, { edge: baselineEdge, reused: false });
  splitGpuMedians(baseline, splitGrowthDispatch(baselineEdge), limits);
  const fingerprint = blocks[0][0].field_sha256;
  if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw new Error('Expected a calibration field fingerprint.');
  }
  const times = blocks.map((block) =>
    Object.fromEntries(block.map((probe) => {
      if (probe.field_sha256 !== fingerprint) {
        throw new Error('The 33³ starting field differs between probes.');
      }
      splitGpuMedians(probe, splitGrowthDispatch(probeEdge), limits);
      const { wall, sampling } = calibrationSetupTimes(probe, {
        edge: probeEdge,
        reused: true,
      });
      return [probe.sample_count, { wall, sampling }];
    }))
  );

  const [first, second] = sampleBudgetPicks(baseline, blocks, probeEdge);
  const agreement = Object.fromEntries(
    budgets.map((count) => [count, first[count] === second[count]]),
  );
  const scores = heldOut.flatMap((grid) => {
    const plan = splitGrowthDispatch(grid.grid_edge);
    const medians = splitGpuMedians(grid, plan, limits);
    const best = Math.min(
      ...(plan.boundaryVoxels ? medians : medians.slice(0, 2)),
    );
    const picks = sampleBudgetPicks(baseline, blocks, grid.grid_edge);
    if (
      grid.sample_count !== 11 || grid.predictions?.length !== picks.length ||
      picks.some((block, i) =>
        budgets.some((count) => grid.predictions[i]?.[count] !== block[count])
      )
    ) {
      throw new Error(
        'Unexpected held-out samples or sample-count predictions.',
      );
    }
    return picks.map((block) =>
      Object.fromEntries(budgets.map((count) => {
        const index = grid.rows.findIndex(({ path }) => path === block[count]);
        return [count, medians[index] / best - 1];
      }))
    );
  });
  return { fingerprint, agreement, times, scores };
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[mid]) / 2;
}

export function summarizeSampleBudgets(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-samples' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid sample-count archive.');
  }
  const fingerprints = new Set();
  const adapters = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4,5,6') {
      throw new Error('Expected the six scheduled sessions.');
    }
    const sessions = repeats.map(scoreSampleBudgetRun);
    for (const { fingerprint } of sessions) fingerprints.add(fingerprint);
    const times = sessions.flatMap((session) => session.times);
    const scores = sessions.flatMap((session) => session.scores);
    const summary = budgets.map((count) => ({
      count,
      agreed: sessions.filter(({ agreement }) => agreement[count]).length,
      hits: scores.filter((score) => score[count] === 0).length,
      worst: Math.max(...scores.map((score) => score[count])),
      wall: median(times.map((time) => time[count].wall)),
    }));
    return {
      id,
      label,
      summary,
      sessions: sessions.length,
      total: scores.length,
      addedWall: median(times.map((time) => time[11].wall - time[3].wall)),
      addedSampling: median(
        times.map((time) => time[11].sampling - time[3].sampling),
      ),
    };
  });
  if (fingerprints.size !== 1) {
    throw new Error('The 33³ fixture differs across sessions.');
  }
  return adapters;
}
