import { summarizeComparison, validTiming } from './benchmark-file.js';

export const pairedProfilePaths = [
  { id: 'separate-passes', label: 'Separate passes' },
  { id: 'fused-tile-merge', label: 'Fused tile + merge' },
];

const format = 'pattern-engine-paired-profile-benchmark';
const schemaVersion = 1;
const workloadLabels = {
  experiment: 'experiment',
  grid_edge: 'grid edge',
  seed_layout: 'seed layout',
  step: 'growth step',
  initial_dissolved_level: 'initial dissolved level',
  rotation_degrees: 'rotation',
};
const timingKeys = [
  'warmup_samples_per_path',
  'measured_samples_per_path',
  'packed_readback_bytes',
  'wall_scope',
  'gpu_scope',
];

function timing(median, min, max) {
  return { median, min, max };
}

export function createPairedProfileFile({
  gridEdge,
  seedLayout,
  step,
  initialDissolvedLevel,
  rotationDegrees,
  adapter,
  measurements,
  measuredAt,
}) {
  const [protocol] = measurements;
  const hasGpuSpans = measurements.every(({ median_gpu_us, min_gpu_us, max_gpu_us }) =>
    [median_gpu_us, min_gpu_us, max_gpu_us].every(Number.isFinite)
  );
  return {
    format,
    schema_version: schemaVersion,
    measured_at: measuredAt,
    field_sha256: protocol.field_sha256 ?? null,
    runtime: {
      host: 'Rust/WebAssembly',
      gpu_api: 'WebGPU',
      adapter: {
        name: adapter.name || null,
        backend: adapter.backend,
        timestamp_query_enabled: adapter.timestamp_query_enabled,
      },
    },
    workload: {
      experiment: 'halite',
      grid_edge: gridEdge,
      seed_layout: seedLayout,
      step,
      initial_dissolved_level: initialDissolvedLevel,
      rotation_degrees: rotationDegrees,
    },
    timing: {
      warmup_samples_per_path: protocol.warmup_count,
      measured_samples_per_path: protocol.sample_count,
      packed_readback_bytes: protocol.packed_readback_bytes,
      wall_scope: 'queue submission through packed staging readback',
      gpu_scope: 'first compute pass start through second compute pass end',
    },
    validation: {
      passed: true,
      exact_attachment_layers: gridEdge,
      signed_flow_interfaces: gridEdge + 1,
      bottom_wall_flow: 0,
      top_wall_flow: 0,
    },
    measurements: measurements.map((report, i) => ({
      implementation: pairedProfilePaths[i].id,
      submit_to_readback_ms: timing(report.median_ms, report.min_ms, report.max_ms),
      gpu_compute_span_us: hasGpuSpans
        ? timing(report.median_gpu_us, report.min_gpu_us, report.max_gpu_us)
        : null,
      max_absolute_flow_error: report.max_flow_error,
    })),
  };
}

const present = (value) => typeof value === 'string' && value.trim() !== '';
const nonnegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;
const within = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;

function validMeasurements(measurements, timestampsEnabled) {
  if (!Array.isArray(measurements) || measurements.length !== pairedProfilePaths.length) {
    return false;
  }
  if (
    !pairedProfilePaths.every(({ id }) => measurements.some((row) => row?.implementation === id))
  ) {
    return false;
  }
  const pairedSpans = timestampsEnabled &&
    measurements.every(({ gpu_compute_span_us: span }) => validTiming(span) && span.min > 0);
  return (pairedSpans ||
    measurements.every(({ gpu_compute_span_us }) => gpu_compute_span_us === null)) &&
    measurements.every(({ submit_to_readback_ms: wall, max_absolute_flow_error: error }) =>
      validTiming(wall) && Number.isFinite(error) && error >= 0
    );
}

export function parsePairedProfileFile(text) {
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON benchmark file.');
  }
  return validatePairedProfileFile(file);
}

export function selectPairedProfileReplay(archive) {
  const run = archive?.format === 'pattern-engine-paired-profile-study' &&
      archive.schema_version === 1 && Array.isArray(archive.grids)
    ? archive.grids.find((grid) => grid?.saved_run?.workload?.grid_edge === 64)?.saved_run
    : undefined;
  if (
    run?.workload.step !== 96 || run.workload.seed_layout !== 'near' ||
    !run.field_sha256 || run.runtime?.adapter?.name !== archive.environment?.adapter ||
    run.runtime?.adapter?.name !== 'NVIDIA GeForce RTX 5070 Ti'
  ) {
    throw new Error('The archive is missing the saved 64³ GeForce field.');
  }
  return validatePairedProfileFile(run);
}

function validatePairedProfileFile(file) {
  if (file?.format !== format || file.schema_version !== schemaVersion) {
    throw new Error('Choose a Pattern Engine paired profile benchmark with schema version 1.');
  }
  if (
    file.field_sha256 != null &&
    (typeof file.field_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(file.field_sha256))
  ) {
    throw new Error('The file has an invalid SHA-256 field fingerprint.');
  }
  const { runtime, workload, timing, validation, measurements } = file;
  const adapter = runtime?.adapter;
  const edge = workload?.grid_edge;
  if (
    !present(file.measured_at) || !Number.isFinite(Date.parse(file.measured_at)) ||
    !present(runtime?.host) || !present(runtime?.gpu_api) || !present(adapter?.backend) ||
    !(adapter.name === null || present(adapter.name)) ||
    typeof adapter.timestamp_query_enabled !== 'boolean' ||
    workload?.experiment !== 'halite' || !Number.isInteger(edge) || !within(edge, 12, 160) ||
    !['single', 'near', 'wide'].includes(workload.seed_layout) ||
    !nonnegativeInteger(workload.step) ||
    !within(workload.initial_dissolved_level, 0, 0.9) || !within(workload.rotation_degrees, 0, 45)
  ) {
    throw new Error('The file has invalid adapter details or field settings.');
  }
  if (
    !nonnegativeInteger(timing?.warmup_samples_per_path) ||
    !nonnegativeInteger(timing.measured_samples_per_path) ||
    timing.measured_samples_per_path === 0 ||
    timing.packed_readback_bytes !== 8 * edge + 4 ||
    !present(timing.wall_scope) || !present(timing.gpu_scope)
  ) {
    throw new Error('The file has an invalid timing protocol.');
  }
  if (
    validation?.passed !== true || validation.exact_attachment_layers !== edge ||
    validation.signed_flow_interfaces !== edge + 1 ||
    validation.bottom_wall_flow !== 0 || validation.top_wall_flow !== 0
  ) {
    throw new Error('The file must report passing scalar validation for both profiles.');
  }
  if (!validMeasurements(measurements, adapter.timestamp_query_enabled)) {
    throw new Error('The file contains incomplete measurements or invalid timing ranges.');
  }
  return file;
}

export function comparePairedProfileFiles(saved, local) {
  if (!local) return { problem: 'Run the saved workload in the live lab to compare.' };
  const differences = Object.entries(workloadLabels)
    .filter(([key]) => saved.workload[key] !== local.workload[key])
    .map(([, label]) => label);
  if (differences.length) {
    return { problem: `Field settings differ in ${differences.join(', ')}.` };
  }
  if (
    timingKeys.some((key) => saved.timing[key] !== local.timing[key]) ||
    saved.runtime.host !== local.runtime.host || saved.runtime.gpu_api !== local.runtime.gpu_api
  ) {
    return { problem: 'The saved timing protocol or runtime differs from the local run.' };
  }
  return {
    fieldMatch: saved.field_sha256 && local.field_sha256
      ? saved.field_sha256 === local.field_sha256
      : null,
    rows: pairedProfilePaths.map(({ id, label }) => {
      const prior = saved.measurements.find((row) => row.implementation === id);
      const current = local.measurements.find((row) => row.implementation === id);
      return {
        label,
        wall: summarizeComparison(prior.submit_to_readback_ms, current.submit_to_readback_ms),
        gpu: prior.gpu_compute_span_us && current.gpu_compute_span_us
          ? summarizeComparison(prior.gpu_compute_span_us, current.gpu_compute_span_us)
          : null,
      };
    }),
  };
}
