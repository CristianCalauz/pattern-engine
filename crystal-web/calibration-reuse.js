import { playbackCalibrationSteps } from './calibration-playback.js';
import { calibrationSetupTimes } from './calibration-setup.js';
import { fastestDispatch } from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const edges = [48, 63];
const sessions = [1, 2, 3, 4];
const policies = ['direct', 'cached'];
const recipeOrder = [0, 1, 3, 2];
const blockOffsets = [0, 2, 1, 3];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;
const digest = (value) =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const reuseCycleCount = 40;
export const recipeReuseEdge = 63;
export const recipeReuseRecipes = [
  {
    id: '0-low',
    rotation_degrees: 0,
    initial_dissolved_levels: [0.54, 0.57, 0.60],
  },
  {
    id: '0-high',
    rotation_degrees: 0,
    initial_dissolved_levels: [0.75, 0.72, 0.69],
  },
  {
    id: '36-low',
    rotation_degrees: 36,
    initial_dissolved_levels: [0.54, 0.57, 0.60],
  },
  {
    id: '36-high',
    rotation_degrees: 36,
    initial_dissolved_levels: [0.75, 0.72, 0.69],
  },
];

export function reuseGridOrder(repeat) {
  return repeat % 2 === 0 ? edges.toReversed() : edges;
}

export function reusePolicyOrder(repeat, edge, cycle) {
  const offset = Math.floor((repeat - 1) / 2) + edges.indexOf(edge) + cycle - 1;
  return offset % 2 === 0 ? policies : policies.toReversed();
}

export function fixedReuseSchedule(repeat, edge) {
  return Array.from({ length: reuseCycleCount }, (_, index) => ({
    order: reusePolicyOrder(repeat, edge, index + 1),
  }));
}

export function recipeReuseSchedule(repeat) {
  return fixedReuseSchedule(repeat, recipeReuseEdge).map(({ order }, index) => {
    const slot = index % recipeOrder.length;
    const block = Math.floor(index / recipeOrder.length) % blockOffsets.length;
    // Offsets differ by two within each block pair, swapping every recipe's first policy.
    const recipeIndex = (recipeOrder[slot] + blockOffsets[block] + repeat - 1) %
      recipeOrder.length;
    return { order, recipe: recipeReuseRecipes[recipeIndex] };
  });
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

function validateResetProtocol(
  { repeat, workload, timing, validation_limits: limits },
) {
  if (
    !sessions.includes(repeat) ||
    workload?.experiment !== 'chamber' || workload.starting_step !== 0 ||
    workload.ending_step !== playbackCalibrationSteps.at(-1) ||
    !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.advance_batch_steps !== 64 || timing.probe_samples !== 3 ||
    timing.reset_cycles !== reuseCycleCount ||
    timing.checkpoints?.join() !== playbackCalibrationSteps.join()
  ) throw new Error('Invalid reset series protocol.');
}

function scoreResetGrid(grid, schedule, limits, recipeSeeds) {
  const {
    grid_edge: edge,
    seed_sha256: seed,
    path,
    probe,
    calibration_wall_ms: calibration,
    cycles,
  } = grid;
  if (
    !digest(seed?.direct) || seed.direct !== seed.cached ||
    !nonnegative(calibration) ||
    probe?.sample_count !== 3 ||
    cycles?.length !== reuseCycleCount
  ) throw new Error('Expected matched seeds and one initial calibration.');

  const probeWall = calibrationSetupTimes(probe, { edge, reused: false }).wall;
  splitGpuMedians(probe, splitGrowthDispatch(edge), limits);
  if (
    calibration + 0.01 < probeWall || path !== fastestDispatch(probe).path
  ) {
    throw new Error('Invalid initial probe cost or dispatch choice.');
  }

  const directFingerprints = new Map();
  let identical = 0;
  let maxError = 0;
  let maxDrift = 0;
  const times = cycles.map(
    ({ cycle, first, recipe_id: recipeId, direct, cached }, index) => {
      const { order, recipe } = schedule[index];
      if (
        cycle !== index + 1 ||
        first !== order[0] || recipeId !== recipe?.id
      ) {
        throw new Error('Unexpected recipe, reset, or policy order.');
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
      const directFinal = direct.field_sha256;
      const exact = cached.field_sha256 === directFinal;
      if (
        (directFingerprints.has(recipeId) &&
          directFingerprints.get(recipeId) !== directFinal) ||
        !nonnegative(error) ||
        error > limits.field_error || (exact && error !== 0)
      ) {
        throw new Error(
          'Expected reproducible direct growth and a validated cached field.',
        );
      }
      directFingerprints.set(recipeId, directFinal);
      identical += Number(exact);
      maxError = Math.max(maxError, error);
      return { direct: direct.wall_ms, cached: cached.wall_ms };
    },
  );
  if (recipeSeeds) {
    const seedFingerprints = new Set([seed.direct]);
    for (const { id } of recipeReuseRecipes) {
      const { direct, cached } = recipeSeeds[id] ?? {};
      if (!digest(direct) || direct !== cached) {
        throw new Error('Recipe seed fingerprints must match.');
      }
      seedFingerprints.add(direct);
    }
    const finalFingerprints = new Set(directFingerprints.values());
    if (
      seedFingerprints.size !== recipeReuseRecipes.length + 1 ||
      finalFingerprints.size !== recipeReuseRecipes.length ||
      [...finalFingerprints].some((hash) => seedFingerprints.has(hash))
    ) {
      throw new Error(
        'Expected distinct seeds and final fields for every reset recipe.',
      );
    }
  }
  return {
    edge,
    calibration,
    path,
    identical,
    maxError,
    maxDrift,
    ...accumulateReuse(calibration, times),
  };
}

export function scoreReuseRun(run) {
  validateResetProtocol(run);
  const { repeat, grids, validation_limits: limits } = run;
  if (
    grids?.map(({ grid_edge }) => grid_edge).join() !==
      reuseGridOrder(repeat).join()
  ) {
    throw new Error('Unexpected fixed-recipe grid order.');
  }
  return grids.map((grid) =>
    scoreResetGrid(grid, fixedReuseSchedule(repeat, grid.grid_edge), limits)
  );
}

export function scoreRecipeReuseRun(run) {
  validateResetProtocol(run);
  const { repeat, workload, grids, validation_limits: limits } = run;
  if (
    grids?.length !== 1 || grids[0].grid_edge !== recipeReuseEdge ||
    workload.rotation_degrees !== 18 ||
    workload.initial_dissolved_levels?.length !== 3 ||
    !workload.initial_dissolved_levels.every((level) =>
      Math.abs(level - 0.64) < 1e-6
    ) ||
    workload.reset_recipes?.length !== recipeReuseRecipes.length ||
    !recipeReuseRecipes.every(
      ({ id, rotation_degrees, initial_dissolved_levels }, index) => {
        const saved = workload.reset_recipes[index];
        return saved?.id === id &&
          saved.rotation_degrees === rotation_degrees &&
          saved.initial_dissolved_levels?.join() ===
            initial_dissolved_levels.join();
      },
    ) || !grids[0].recipe_seed_sha256
  ) throw new Error('Invalid varied-recipe protocol.');
  const [grid] = grids;
  const score = scoreResetGrid(
    grid,
    recipeReuseSchedule(repeat),
    limits,
    grid.recipe_seed_sha256,
  );
  const recipes = recipeReuseRecipes.map(({ id }) => {
    const cycles = grid.cycles.filter(({ recipe_id }) => recipe_id === id);
    const changes = cycles.map(({ direct, cached }) =>
      cached.wall_ms - direct.wall_ms
    );
    return {
      id,
      extra: median(changes),
      faster: changes.filter((extra) => extra < 0).length,
      comparisons: cycles.length,
    };
  });
  return { ...score, recipes };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarizeSeries(matches) {
  return {
    calibration: median(matches.map(({ calibration }) => calibration)),
    paths: matches.map(({ path }) => path),
    totals: matches[0].totals.map(({ cycle }) => ({
      cycle,
      direct: median(matches.map(({ totals }) => totals[cycle].direct)),
      cached: median(matches.map(({ totals }) => totals[cycle].cached)),
      extra: median(matches.map(({ totals }) => totals[cycle].extra)),
    })),
    firstPayback: matches.map(({ firstPayback }) => firstPayback),
    sustainedPayback: matches.map(({ sustainedPayback }) => sustainedPayback),
    identical: matches.reduce((sum, { identical }) => sum + identical, 0),
    comparisons: matches.length * reuseCycleCount,
    maxError: Math.max(...matches.map(({ maxError }) => maxError)),
    maxDrift: Math.max(...matches.map(({ maxDrift }) => maxDrift)),
  };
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
      grids: edges.map((edge) => ({
        edge,
        ...summarizeSeries(series.filter((match) => match.edge === edge)),
      })),
    };
  });
}

export function summarizeRecipeReuse(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-recipe-reuse' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) throw new Error('Invalid varied-recipe archive.');

  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map(({ repeat }) => repeat).join() !== sessions.join()) {
      throw new Error('Expected four counterbalanced recipe series.');
    }
    const series = repeats.map(scoreRecipeReuseRun);
    return {
      id,
      label,
      ...summarizeSeries(series),
      recipes: recipeReuseRecipes.map((recipe, index) => {
        const measurements = series.map(({ recipes }) => recipes[index]);
        return {
          ...recipe,
          extra: median(measurements.map(({ extra }) => extra)),
          faster: measurements.reduce((sum, { faster }) => sum + faster, 0),
          comparisons: measurements.reduce(
            (sum, { comparisons }) => sum + comparisons,
            0,
          ),
        };
      }),
    };
  });
}
