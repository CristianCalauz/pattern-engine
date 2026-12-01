import { validateConfirmationProbe } from './calibration-confirmation.js';
import { calibrationSetupTimes } from './calibration-setup.js';
import { targetCalibrationPicks, targetPayback } from './calibration-target.js';
import {
  fastestDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const edges = [26, 48, 49, 63];
const methods = ['scalar', 'resident'];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function snapshotGridOrder(repeat) {
  const offset = repeat - 1;
  return edges.slice(offset).concat(edges.slice(0, offset));
}

export const snapshotRequestOrder = (repeat) =>
  repeat % 2 === 1 ? [...methods] : [...methods].reverse();

export function snapshotPicks(baseline, secondary, { scalar, resident }) {
  const { local, confirmed } = targetCalibrationPicks(
    baseline,
    secondary,
    scalar,
  );
  return {
    scalar: local,
    resident: fastestDispatch(resident).path,
    transfer: confirmed,
  };
}

export function scoreSnapshotRun(run) {
  const {
    baseline,
    secondary,
    pairs,
    references,
    repeat,
    timing,
    validation_limits: limits,
  } = run;
  const order = snapshotGridOrder(repeat);
  if (
    ![1, 2, 3, 4].includes(repeat) || !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 ||
    timing.pipeline_warmup_edge !== 12 ||
    timing.local_samples !== 3 || timing.reference_samples !== 11 ||
    pairs?.map((pair) => pair.grid_edge).join() !== order.join() ||
    references?.map((grid) => grid.grid_edge).join() !==
      [...order].reverse().join()
  ) {
    throw new Error('Invalid snapshot calibration protocol.');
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
  return pairs.map((pair) => {
    const {
      grid_edge: edge,
      scalar,
      resident,
      source_after_sha256: source,
      predictions,
    } = pair;
    const reference = references.find((grid) => grid.grid_edge === edge);
    const fingerprint = resident.field_sha256;
    if (
      pair.order?.join() !== snapshotRequestOrder(repeat).join() ||
      typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint) ||
      [scalar.field_sha256, reference.field_sha256, source].some((hash) =>
        hash !== fingerprint
      ) ||
      scalar.sample_count !== 3 || resident.sample_count !== 3 ||
      reference.sample_count !== 11
    ) {
      throw new Error(
        'Expected matching snapshot, source, scalar and reference fields.',
      );
    }
    const plan = splitGrowthDispatch(edge);
    for (const grid of [scalar, resident, reference]) {
      splitGpuMedians(grid, plan, limits);
    }
    calibrationSetupTimes(reference, { edge, reused: true });
    const choices = snapshotPicks(baseline, secondary, pair);
    if (
      Object.entries(choices).some(([method, path]) =>
        predictions?.[method] !== path
      )
    ) {
      throw new Error('Archived snapshot choice disagrees with its probe.');
    }
    const time = (path) =>
      reference.rows.find((row) => row.path === path).gpu_pass_ms;
    const best = fastestDispatch(reference).gpu_pass_ms.median;
    const transferred = time(choices.transfer);
    const results = Object.fromEntries(methods.map((method) => {
      const probe = pair[method];
      const { wall } = calibrationSetupTimes(probe, { edge, reused: true });
      const local = time(choices[method]);
      return [method, {
        wall,
        hit: local.median === best,
        ...targetPayback(wall, timing.steps_per_sample, local, transferred),
      }];
    }));
    return {
      edge,
      fingerprint,
      same: choices.scalar === choices.resident,
      transferHit: transferred.median === best,
      results,
    };
  });
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarizeCases(cases) {
  const results = Object.fromEntries(methods.map((method) => {
    const rows = cases.map((grid) => grid.results[method]);
    const paybacks = rows.flatMap(({ steps }) => steps === null ? [] : [steps]);
    return [method, {
      wall: median(rows.map(({ wall }) => wall)),
      hits: rows.filter(({ hit }) => hit).length,
      faster: paybacks.length,
      separated: rows.filter(({ separated }) => separated).length,
      minSteps: paybacks.length ? Math.min(...paybacks) : null,
      medianSteps: paybacks.length ? median(paybacks) : null,
    }];
  }));
  return {
    results,
    total: cases.length,
    agreement: cases.filter(({ same }) => same).length,
    transferHits: cases.filter(({ transferHit }) => transferHit).length,
    savedMs: median(
      cases.map(({ results }) => results.scalar.wall - results.resident.wall),
    ),
  };
}

export function summarizeSnapshots(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-snapshot' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid snapshot calibration archive.');
  }
  const fingerprints = new Map();
  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4') {
      throw new Error('Expected four scheduled sessions.');
    }
    const cases = repeats.flatMap(scoreSnapshotRun);
    const grids = edges.map((edge) => {
      const matches = cases.filter((grid) => grid.edge === edge);
      for (const { fingerprint } of matches) {
        if (fingerprints.has(edge) && fingerprints.get(edge) !== fingerprint) {
          throw new Error('Snapshot field differs across sessions.');
        }
        fingerprints.set(edge, fingerprint);
      }
      return { edge, ...summarizeCases(matches) };
    });
    return { id, label, grids, ...summarizeCases(cases) };
  });
}
