import { calibrationSetupTimes } from './calibration-setup.js';
import {
  calibrateDispatch,
  predictedDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const methods = ['scalar', 'gpu'];
const heldOutEdges = [29, 39, 42, 47, 53, 59];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export const calibrationFixtureOrder = (repeat) =>
  repeat % 2 === 1 ? [...methods] : [...methods].reverse();

export function calibrationFixtureHeldOutOrder(repeat) {
  const offset = repeat - 1;
  return heldOutEdges.slice(offset).concat(heldOutEdges.slice(0, offset));
}

export function validateFixturePair(pair, edge, limits) {
  if (pair.grid_edge !== edge) throw new Error('Unexpected fixture grid.');
  for (const method of methods) {
    const grid = pair[method];
    calibrationSetupTimes(grid, { edge, reused: true });
    splitGpuMedians(grid, splitGrowthDispatch(edge), limits);
    if (grid.sample_count !== 3) {
      throw new Error('Expected three samples per fixture.');
    }
  }
  const { starting, reference } = pair.field_error;
  // The step-120 reference gap plus the GPU path error bounds the gap to the canonical scalar field.
  const outputBound = reference +
    Math.max(...pair.gpu.rows.map((row) => row.max_cpu_error));
  if (
    ![starting, reference].every(nonnegative) ||
    starting > limits.field_error ||
    outputBound > limits.field_error
  ) {
    throw new Error(
      `The GPU fixture exceeds the scalar field tolerance at ${edge}³.`,
    );
  }
  return outputBound;
}

export function fixtureChoices(pairs, edge) {
  return Object.fromEntries(methods.map((method) => {
    const choice = calibrateDispatch(pairs.map((pair) => pair[method]));
    return [method, predictedDispatch(choice, edge, 'margin').margin_probe];
  }));
}

function range(values) {
  const sorted = values.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[mid]) /
    2;
  return { min: sorted[0], median, max: sorted.at(-1) };
}

function scoreSession(run) {
  const limits = run.validation_limits;
  if (
    !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    run.timing?.steps_per_sample !== 24 || run.timing.warmup_samples !== 1 ||
    run.timing.pipeline_warmup_edge !== 12 ||
    run.timing.calibration_samples !== 3 ||
    run.timing.held_out_samples !== 11 ||
    run.order?.join() !== calibrationFixtureOrder(run.repeat).join() ||
    run.pairs?.map((pair) => pair.grid_edge).join() !==
      sizeCalibrationEdges.join() ||
    run.held_out?.map((grid) => grid.grid_edge).join() !==
      calibrationFixtureHeldOutOrder(run.repeat).join()
  ) {
    throw new Error('Invalid fixture comparison protocol.');
  }
  const outputBounds = run.pairs.map((pair, i) =>
    validateFixturePair(pair, sizeCalibrationEdges[i], limits)
  );
  const scores = run.held_out.map((grid) => {
    const plan = splitGrowthDispatch(grid.grid_edge);
    const medians = splitGpuMedians(grid, plan, limits);
    const best = Math.min(
      ...(plan.boundaryVoxels ? medians : medians.slice(0, 2)),
    );
    const choices = fixtureChoices(run.pairs, grid.grid_edge);
    if (
      grid.sample_count !== 11 ||
      methods.some((method) => grid.predictions?.[method] !== choices[method])
    ) {
      throw new Error('Unexpected held-out samples or fixture predictions.');
    }
    const excess = (method) =>
      medians[grid.rows.findIndex(({ path }) => path === choices[method])] /
        best - 1;
    return {
      agree: choices.scalar === choices.gpu,
      scalar: excess('scalar'),
      gpu: excess('gpu'),
    };
  });
  return { outputBounds, scores };
}

export function summarizeCalibrationFixtures(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-fixture' ||
    archive.schema_version !== 1 ||
    archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid calibration fixture archive.');
  }
  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4') {
      throw new Error('Expected four counterbalanced sessions per adapter.');
    }
    const sessions = repeats.map(scoreSession);
    const scores = sessions.flatMap((session) => session.scores);
    const probes = sizeCalibrationEdges.map((edge, i) => {
      const pairs = repeats.map((run) => run.pairs[i]);
      return {
        edge,
        scalar: range(pairs.map((pair) => pair.scalar.probe_wall_ms)),
        gpu: range(pairs.map((pair) => pair.gpu.probe_wall_ms)),
        speedup: range(
          pairs.map((pair) =>
            pair.scalar.probe_wall_ms / pair.gpu.probe_wall_ms
          ),
        ).median,
        startingError: Math.max(
          ...pairs.map((pair) => pair.field_error.starting),
        ),
        referenceError: Math.max(
          ...pairs.map((pair) => pair.field_error.reference),
        ),
        outputBound: Math.max(
          ...sessions.map((session) => session.outputBounds[i]),
        ),
      };
    });
    const choices = Object.fromEntries(methods.map((method) => [method, {
      hits: scores.filter((score) => score[method] === 0).length,
      worst: Math.max(...scores.map((score) => score[method])),
    }]));
    return {
      id,
      label,
      probes,
      choices,
      agreement: scores.filter((score) => score.agree).length,
      total: scores.length,
    };
  });
}
