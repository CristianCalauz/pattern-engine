import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

export const calibrationEdges = Object.freeze([65, 64]);
export const heldOutEdges = Object.freeze([32, 33, 36, 55, 60, 70, 76, 87, 96]);
export const calibrationPolicies = Object.freeze(['one_probe', 'two_probe']);

const aligned = (edge) => splitGrowthDispatch(edge).boundaryVoxels === 0;
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function heldOutOrder(repeat) {
  const start = (repeat - 1) * 3;
  return heldOutEdges.slice(start).concat(heldOutEdges.slice(0, start));
}

function fastest(grid) {
  const rows = aligned(grid.grid_edge) ? grid.rows.slice(0, 2) : grid.rows;
  return rows.reduce((best, row) =>
    row.gpu_pass_ms.median < best.gpu_pass_ms.median ? row : best
  );
}

export function calibrateDispatch([partial, full]) {
  return { partial: fastest(partial).path, aligned: fastest(full).path };
}

export function predictedDispatch(choice, edge) {
  if (!aligned(edge)) {
    return { one_probe: choice.partial, two_probe: choice.partial };
  }
  return {
    one_probe: choice.partial === 'split' ? 'tiled' : choice.partial,
    two_probe: choice.aligned,
  };
}

function scoreGrid({ predictions, ...grid }, choice, limits) {
  splitGpuMedians(grid, splitGrowthDispatch(grid.grid_edge), limits);
  const predicted = predictedDispatch(choice, grid.grid_edge);
  const winner = fastest(grid);
  const scores = Object.fromEntries(calibrationPolicies.map((method) => {
    if (predictions?.[method] !== predicted[method]) {
      throw new Error(
        'A held-out prediction disagrees with its calibration probes.',
      );
    }
    const chosen = grid.rows.find((row) => row.path === predicted[method]);
    return [method, {
      path: chosen.path,
      extra: chosen.gpu_pass_ms.median / winner.gpu_pass_ms.median - 1,
    }];
  }));
  return { edge: grid.grid_edge, winner: winner.path, scores };
}

function validateSession(run, limits) {
  if (
    run.probes?.map((grid) => grid.grid_edge).join() !==
      calibrationEdges.join() ||
    run.held_out?.map((grid) => grid.grid_edge).join() !==
      heldOutOrder(run.repeat).join()
  ) {
    throw new Error(
      'Expected the fixed probes followed by the held-out grids.',
    );
  }
  for (const probe of run.probes) {
    splitGpuMedians(probe, splitGrowthDispatch(probe.grid_edge), limits);
    if (
      !nonnegative(probe.probe_wall_ms) || probe.probe_wall_ms === 0 ||
      !nonnegative(probe.preparation_ms?.tiled) ||
      !nonnegative(probe.preparation_ms?.boundary)
    ) {
      throw new Error('Expected host calibration and pipeline timings.');
    }
  }
  const [partial, full] = run.probes;
  const choice = calibrateDispatch(run.probes);
  return {
    wallMs: {
      one_probe: partial.probe_wall_ms,
      two_probe: partial.probe_wall_ms + full.probe_wall_ms,
    },
    grids: run.held_out.map((grid) => scoreGrid(grid, choice, limits)),
  };
}

export function summarizeDispatchCalibration(archive) {
  const { adapters, timing, validation_limits: limits } = archive;
  if (
    archive.format !== 'pattern-engine-chamber-dispatch-calibration' ||
    archive.schema_version !== 1 || adapters?.length !== 2 ||
    timing?.calibration_samples !== 3 || timing.held_out_samples !== 11 ||
    !nonnegative(limits?.field_error) || !nonnegative(limits?.inventory_drift)
  ) {
    throw new Error('Invalid dispatch calibration archive.');
  }
  return adapters.map(({ id, label, repeats }) => {
    if (
      repeats?.length !== 3 ||
      ![1, 2, 3].every((number) => repeats.some((run) => run.repeat === number))
    ) {
      throw new Error('Expected three calibration sessions per adapter.');
    }
    const runs = repeats.map((run) => validateSession(run, limits));
    const summary = Object.fromEntries(calibrationPolicies.map((method) => {
      const grids = heldOutEdges.map((edge) => {
        const outcomes = runs.map((run) =>
          run.grids.find((grid) => grid.edge === edge)
        );
        return {
          edge,
          predictions: outcomes.map((row) => row.scores[method].path),
          winners: outcomes.map((row) => row.winner),
          hits: outcomes.filter((row) => row.scores[method].extra === 0).length,
          worst: Math.max(...outcomes.map((row) => row.scores[method].extra)),
        };
      });
      const [min, median, max] = runs.map((run) => run.wallMs[method]).sort((
        a,
        b,
      ) => a - b);
      return [method, {
        grids,
        hits: grids.reduce((sum, grid) => sum + grid.hits, 0),
        total: heldOutEdges.length * runs.length,
        worst: Math.max(...grids.map((grid) => grid.worst)),
        wallMs: { min, median, max },
      }];
    }));
    return { id, label, summary };
  });
}
