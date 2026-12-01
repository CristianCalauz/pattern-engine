import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

export const calibrationEdges = Object.freeze([65, 64]);
export const heldOutEdges = Object.freeze([32, 33, 36, 55, 60, 70, 76, 87, 96]);
export const sizeCalibrationEdges = Object.freeze([65, 33]);
export const sizeHeldOutEdges = Object.freeze([
  28,
  31,
  34,
  37,
  40,
  44,
  50,
  62,
  92,
]);
export const calibrationPolicies = Object.freeze(['one_probe', 'two_probe']);
export const marginHeldOutEdges = Object.freeze([
  27,
  30,
  35,
  38,
  41,
  45,
  51,
  61,
  94,
]);
export const minimumProbeLead = 0.05;
export const marginCalibrationPolicies = Object.freeze([
  ...calibrationPolicies,
  'margin_probe',
]);
export const sizeCalibrationCutoff =
  (sizeCalibrationEdges[0] + sizeCalibrationEdges[1]) / 2;

const studies = {
  'pattern-engine-chamber-dispatch-calibration': {
    probes: calibrationEdges,
    heldOut: heldOutEdges,
    mode: 'alignment',
  },
  'pattern-engine-size-dispatch-calibration': {
    probes: sizeCalibrationEdges,
    heldOut: sizeHeldOutEdges,
    mode: 'size',
  },
  'pattern-engine-margin-dispatch-calibration': {
    probes: sizeCalibrationEdges,
    heldOut: marginHeldOutEdges,
    mode: 'margin',
    policies: marginCalibrationPolicies,
  },
};

const aligned = (edge) => splitGrowthDispatch(edge).boundaryVoxels === 0;
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function heldOutOrder(repeat, edges = heldOutEdges) {
  const start = (repeat - 1) * 3;
  return edges.slice(start).concat(edges.slice(0, start));
}

export function fastestDispatch(grid) {
  const rows = aligned(grid.grid_edge) ? grid.rows.slice(0, 2) : grid.rows;
  return rows.reduce((best, row) =>
    row.gpu_pass_ms.median < best.gpu_pass_ms.median ? row : best
  );
}

export function calibrateDispatch([first, second]) {
  const primary = fastestDispatch(first).path;
  const secondary = fastestDispatch(second);
  const reference = aligned(second.grid_edge) && primary === 'split'
    ? 'tiled'
    : primary;
  const current =
    second.rows.find((row) => row.path === reference).gpu_pass_ms.median;
  return {
    primary,
    secondary: secondary.path,
    secondaryLead: (current - secondary.gpu_pass_ms.median) / current,
  };
}

export function predictedDispatch(choice, edge, mode = 'alignment') {
  const isAligned = aligned(edge);
  const useSecond = mode === 'alignment'
    ? isAligned
    : edge < sizeCalibrationCutoff;
  const pathForGrid = (path) => isAligned && path === 'split' ? 'tiled' : path;
  return {
    one_probe: pathForGrid(choice.primary),
    two_probe: pathForGrid(useSecond ? choice.secondary : choice.primary),
    ...(mode === 'margin' && {
      margin_probe: pathForGrid(
        useSecond && choice.secondaryLead >= minimumProbeLead
          ? choice.secondary
          : choice.primary,
      ),
    }),
  };
}

function scoreGrid({ predictions, ...grid }, choice, limits, study) {
  splitGpuMedians(grid, splitGrowthDispatch(grid.grid_edge), limits);
  const predicted = predictedDispatch(choice, grid.grid_edge, study.mode);
  const winner = fastestDispatch(grid);
  const scores = Object.fromEntries(
    (study.policies ?? calibrationPolicies).map((method) => {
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
    }),
  );
  return { edge: grid.grid_edge, winner: winner.path, scores };
}

function validateSession(run, limits, study) {
  if (
    run.probes?.map((grid) => grid.grid_edge).join() !==
      study.probes.join() ||
    run.held_out?.map((grid) => grid.grid_edge).join() !==
      heldOutOrder(run.repeat, study.heldOut).join()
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
  const [first, second] = run.probes;
  const choice = calibrateDispatch(run.probes);
  const combinedMs = first.probe_wall_ms + second.probe_wall_ms;
  return {
    secondProbeMs: second.probe_wall_ms,
    secondaryLead: choice.secondaryLead,
    wallMs: {
      one_probe: first.probe_wall_ms,
      two_probe: combinedMs,
      margin_probe: combinedMs,
    },
    grids: run.held_out.map((grid) => scoreGrid(grid, choice, limits, study)),
  };
}

function range(values) {
  const [min, median, max] = values.sort((a, b) => a - b);
  return { min, median, max };
}

export function summarizeDispatchCalibration(archive) {
  const { adapters, timing, validation_limits: limits } = archive;
  const study = Object.hasOwn(studies, archive.format)
    ? studies[archive.format]
    : undefined;
  if (
    !study ||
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
    const runs = repeats.map((run) => validateSession(run, limits, study));
    const summary = Object.fromEntries(
      (study.policies ?? calibrationPolicies).map((method) => {
        const grids = study.heldOut.map((edge) => {
          const outcomes = runs.map((run) =>
            run.grids.find((grid) => grid.edge === edge)
          );
          return {
            edge,
            predictions: outcomes.map((row) => row.scores[method].path),
            winners: outcomes.map((row) => row.winner),
            hits: outcomes.filter((row) =>
              row.scores[method].extra === 0
            ).length,
            worst: Math.max(...outcomes.map((row) => row.scores[method].extra)),
          };
        });
        return [method, {
          grids,
          hits: grids.reduce((sum, grid) => sum + grid.hits, 0),
          total: study.heldOut.length * runs.length,
          worst: Math.max(...grids.map((grid) => grid.worst)),
          wallMs: range(runs.map((run) => run.wallMs[method])),
        }];
      }),
    );
    return {
      id,
      label,
      summary,
      secondProbeMs: range(runs.map((run) => run.secondProbeMs)),
      ...(study.mode === 'margin' && {
        secondaryLead: range(runs.map((run) => run.secondaryLead)),
        passedMargin: runs.filter((run) =>
          run.secondaryLead >= minimumProbeLead
        ).length,
      }),
    };
  });
}
