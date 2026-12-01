import { playbackCalibrationSteps } from './calibration-playback.js';
import { calibrationSetupTimes } from './calibration-setup.js';
import { fastestDispatch } from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const edges = [48, 63];
const sessions = [1, 2, 3, 4];
const policies = ['direct', 'cached'];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;
const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const reuseCycleCount = 40;

export function reuseGridOrder(repeat) {
  return repeat % 2 === 0 ? edges.toReversed() : edges;
}

export function reusePolicyOrder(repeat, edge, cycle) {
  const offset = Math.floor((repeat - 1) / 2) + edges.indexOf(edge) + cycle - 1;
  return offset % 2 === 0 ? policies : policies.toReversed();
}

export function accumulateReuse(calibration, cycles) {
  const totals = [{
    cycle: 0,
    direct: 0,
    cached: calibration,
    extra: calibration,
  }];
  for (const { direct: directWall, cached: cachedWall } of cycles) {
    const previous = totals.at(-1);
    const direct = previous.direct + directWall;
    const cached = previous.cached + cachedWall;
    totals.push({
      cycle: totals.length,
      direct,
      cached,
      extra: cached - direct,
    });
  }
  const lastDeficit = totals.findLastIndex(({ extra }) => extra > 0);
  return {
    totals,
    firstPayback:
      totals.find(({ cycle, extra }) => cycle > 0 && extra <= 0)?.cycle ?? null,
    sustainedPayback: totals[Math.max(1, lastDeficit + 1)]?.cycle ?? null,
  };
}

export function scoreReuseRun(run) {
  const { repeat, workload, timing, grids, validation_limits: limits } = run;
  if (
    !sessions.includes(repeat) ||
    workload?.experiment !== 'chamber' || workload.starting_step !== 0 ||
    workload.ending_step !== playbackCalibrationSteps.at(-1) ||
    !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.advance_batch_steps !== 64 || timing.probe_samples !== 3 ||
    timing.reset_cycles !== reuseCycleCount ||
    timing.checkpoints?.join() !== playbackCalibrationSteps.join() ||
    grids?.map(({ grid_edge }) => grid_edge).join() !==
      reuseGridOrder(repeat).join()
  ) throw new Error('Invalid reset series protocol.');

  return grids.map(({
    grid_edge: edge,
    seed_sha256: seed,
    path,
    probe,
    calibration_wall_ms: calibration,
    cycles,
  }) => {
    if (
      !digest(seed?.direct) || seed.direct !== seed.cached ||
      !nonnegative(calibration) ||
      probe?.sample_count !== timing.probe_samples ||
      cycles?.length !== reuseCycleCount
    ) throw new Error('Expected matched seeds and one initial calibration.');

    const probeWall =
      calibrationSetupTimes(probe, { edge, reused: false }).wall;
    splitGpuMedians(probe, splitGrowthDispatch(edge), limits);
    if (
      calibration + 0.01 < probeWall || path !== fastestDispatch(probe).path
    ) {
      throw new Error('Invalid initial probe cost or dispatch choice.');
    }

    const directFinal = cycles[0]?.direct?.field_sha256;
    let identical = 0;
    let maxError = 0;
    let maxDrift = 0;
    const times = cycles.map(({ cycle, first, direct, cached }, index) => {
      if (
        cycle !== index + 1 ||
        first !== reusePolicyOrder(repeat, edge, cycle)[0]
      ) {
        throw new Error('Unexpected reset or policy order.');
      }
      for (const result of [direct, cached]) {
        if (
          !digest(result?.field_sha256) ||
          result.field_sha256 === seed.direct ||
          !nonnegative(result.max_relative_inventory_drift) ||
          result.max_relative_inventory_drift > limits.inventory_drift ||
          !nonnegative(result.wall_ms) || result.wall_ms === 0 ||
          !nonnegative(result.reset_host_ms) ||
          result.reset_host_ms > result.wall_ms
        ) throw new Error('Invalid reset timing or final field.');
        maxDrift = Math.max(maxDrift, result.max_relative_inventory_drift);
      }
      const error = cached.max_error_vs_direct;
      const exact = cached.field_sha256 === directFinal;
      if (
        direct.field_sha256 !== directFinal || !nonnegative(error) ||
        error > limits.field_error || (exact && error !== 0)
      ) {
        throw new Error(
          'Expected reproducible direct growth and a validated cached field.',
        );
      }
      identical += Number(exact);
      maxError = Math.max(maxError, error);
      return { direct: direct.wall_ms, cached: cached.wall_ms };
    });
    return {
      edge,
      calibration,
      path,
      identical,
      maxError,
      maxDrift,
      ...accumulateReuse(calibration, times),
    };
  });
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function summarizeCalibrationReuse(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-reuse' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) throw new Error('Invalid reset series archive.');

  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map(({ repeat }) => repeat).join() !== sessions.join()) {
      throw new Error('Expected four counterbalanced reset series.');
    }
    const series = repeats.flatMap(scoreReuseRun);
    return {
      id,
      label,
      grids: edges.map((edge) => {
        const matches = series.filter((match) => match.edge === edge);
        return {
          edge,
          calibration: median(matches.map(({ calibration }) => calibration)),
          paths: matches.map(({ path }) => path),
          totals: matches[0].totals.map(({ cycle }) => ({
            cycle,
            direct: median(matches.map(({ totals }) => totals[cycle].direct)),
            cached: median(matches.map(({ totals }) => totals[cycle].cached)),
            extra: median(matches.map(({ totals }) => totals[cycle].extra)),
          })),
          firstPayback: matches.map(({ firstPayback }) => firstPayback),
          sustainedPayback: matches.map(({ sustainedPayback }) =>
            sustainedPayback
          ),
          identical: matches.reduce((sum, { identical }) => sum + identical, 0),
          comparisons: matches.length * reuseCycleCount,
          maxError: Math.max(...matches.map(({ maxError }) => maxError)),
          maxDrift: Math.max(...matches.map(({ maxDrift }) => maxDrift)),
        };
      }),
    };
  });
}
