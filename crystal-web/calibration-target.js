import {
  confirmationDecision,
  validateConfirmationProbe,
} from './calibration-confirmation.js';
import { calibrationSetupTimes } from './calibration-setup.js';
import {
  calibrateDispatch,
  fastestDispatch,
  predictedDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const targetEdges = [26, 43, 48, 49, 63, 81];
export const targetTransferMethods = [
  ['baseline', '65³ only'],
  ['margin', '65³ and 33³ · 5% rule'],
  ['confirmed', '65³ and 33³ · confirmation'],
];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function targetGridOrder(repeat) {
  const offset = repeat - 1;
  return targetEdges.slice(offset).concat(targetEdges.slice(0, offset));
}

export function targetCalibrationPicks(baseline, secondary, probe) {
  const edge = probe.grid_edge;
  const choice = predictedDispatch(
    calibrateDispatch([baseline, secondary]),
    edge,
    'margin',
  );
  const confirmed = predictedDispatch(
    confirmationDecision(baseline, secondary).choice,
    edge,
    'margin',
  );
  return {
    baseline: choice.one_probe,
    margin: choice.margin_probe,
    confirmed: confirmed.margin_probe,
    local: fastestDispatch(probe).path,
  };
}

export function targetPayback(wallMs, steps, local, transferred) {
  const savedMs = transferred.median - local.median;
  return {
    savedMs,
    steps: savedMs > 0 ? Math.ceil(wallMs / savedMs) * steps : null,
    separated: transferred.min > local.max,
  };
}

const digest = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function scoreTargetCalibrationRun(run) {
  const {
    baseline,
    secondary,
    targets,
    references,
    repeat,
    timing,
    validation_limits: limits,
  } = run;
  const order = targetGridOrder(repeat);
  if (
    ![1, 2, 3, 4].includes(repeat) || !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 ||
    timing.pipeline_warmup_edge !== 12 ||
    timing.local_samples !== 3 || timing.reference_samples !== 11 ||
    targets?.map((probe) => probe.grid_edge).join() !== order.join() ||
    references?.map((probe) => probe.grid_edge).join() !==
      [...order].reverse().join()
  ) {
    throw new Error('Invalid target-grid calibration protocol.');
  }
  const transferProbes = [baseline, secondary];
  for (const [index, edge] of sizeCalibrationEdges.entries()) {
    const probe = transferProbes[index];
    calibrationSetupTimes(probe, { edge, reused: true });
    splitGpuMedians(probe, splitGrowthDispatch(edge), limits);
    if (probe.sample_count !== 3) {
      throw new Error('Expected three samples in each transfer probe.');
    }
  }
  validateConfirmationProbe(baseline, secondary, limits);
  return targets.map((probe) => {
    const { grid_edge: edge, field_sha256: fingerprint, predictions } = probe;
    const reference = references.find((grid) => grid.grid_edge === edge);
    if (
      !digest(fingerprint) || reference.field_sha256 !== fingerprint ||
      probe.sample_count !== 3 || reference.sample_count !== 11
    ) {
      throw new Error(
        'Expected the same field bytes with three local and eleven reference samples.',
      );
    }
    const { wall } = calibrationSetupTimes(probe, { edge, reused: true });
    calibrationSetupTimes(reference, { edge, reused: true });
    const plan = splitGrowthDispatch(edge);
    splitGpuMedians(probe, plan, limits);
    splitGpuMedians(reference, plan, limits);
    const choices = targetCalibrationPicks(baseline, secondary, probe);
    if (
      Object.entries(choices).some(([method, path]) =>
        predictions?.[method] !== path
      )
    ) {
      throw new Error(
        'Archived prediction disagrees with its target or transfer probe.',
      );
    }
    const time = (path) =>
      reference.rows.find((row) => row.path === path).gpu_pass_ms;
    const best = fastestDispatch(reference).gpu_pass_ms.median;
    const local = time(choices.local);
    const comparisons = Object.fromEntries(
      targetTransferMethods.map(([method]) => {
        const transferred = time(choices[method]);
        return [method, {
          hit: transferred.median === best,
          ...targetPayback(wall, timing.steps_per_sample, local, transferred),
        }];
      }),
    );
    return {
      edge,
      wall,
      fingerprint,
      localHit: local.median === best,
      comparisons,
    };
  });
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarizeCases(cases, method) {
  const compared = cases.map(({ comparisons }) => comparisons[method]);
  const paybacks = compared.flatMap(({ steps }) =>
    steps === null ? [] : [steps]
  );
  return {
    hits: compared.filter(({ hit }) => hit).length,
    faster: paybacks.length,
    slower: compared.filter(({ savedMs }) => savedMs < 0).length,
    separated: compared.filter(({ separated }) => separated).length,
    minSteps: paybacks.length ? Math.min(...paybacks) : null,
    medianSteps: paybacks.length ? median(paybacks) : null,
  };
}

export function summarizeTargetCalibration(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-target' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid target-grid calibration archive.');
  }
  const fingerprints = new Map();
  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4') {
      throw new Error('Expected four scheduled sessions.');
    }
    const cases = repeats.flatMap(scoreTargetCalibrationRun);
    const grids = targetEdges.map((edge) => {
      const matches = cases.filter((grid) => grid.edge === edge);
      for (const { fingerprint } of matches) {
        if (fingerprints.has(edge) && fingerprints.get(edge) !== fingerprint) {
          throw new Error('Target field differs across sessions.');
        }
        fingerprints.set(edge, fingerprint);
      }
      return {
        edge,
        wall: median(matches.map((grid) => grid.wall)),
        total: matches.length,
        localHits: matches.filter(({ localHit }) => localHit).length,
        comparisons: Object.fromEntries(
          targetTransferMethods.map((
            [method],
          ) => [method, summarizeCases(matches, method)]),
        ),
      };
    });
    return {
      id,
      label,
      grids,
      total: cases.length,
      localHits: cases.filter(({ localHit }) => localHit).length,
      comparisons: Object.fromEntries(
        targetTransferMethods.map((
          [method],
        ) => [method, summarizeCases(cases, method)]),
      ),
    };
  });
}
