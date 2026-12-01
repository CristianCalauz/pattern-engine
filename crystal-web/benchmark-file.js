export const benchmarkPaths = [
  { id: 'cpu-scalar', label: 'CPU scalar' },
  { id: 'gpu-direct', label: 'GPU direct' },
  { id: 'gpu-tiled', label: 'GPU tiled' },
];

const fileFormat = 'pattern-engine-benchmark';
const schemaVersion = 1;
const seedMinerals = new Map([
  ['halite', ['halite']],
  ['calcite', ['calcite']],
  ['fluorite', ['fluorite']],
  ['mixed', ['halite', 'calcite']],
  ['chamber', ['halite', 'calcite', 'fluorite']],
]);
const workloadKeys = [
  'experiment',
  'starting_field',
  'starting_step',
  'rotation_degrees',
  'seed_layout',
];
const timingCounts = ['steps_per_sample', 'warmup_samples', 'measured_samples'];
const timingScopes = ['cpu_wall_scope', 'gpu_wall_scope', 'gpu_pass_scope'];
const validationKeys = [
  'max_absolute_field_error',
  'max_absolute_relative_inventory_drift',
];

function timing(median, min, max) {
  return { median, min, max };
}

export function createBenchmarkFile({
  experiment,
  field,
  values,
  adapter,
  protocol,
  grids,
}) {
  return {
    format: fileFormat,
    schema_version: schemaVersion,
    runtime: { adapter, host: 'Rust/WebAssembly', gpu_api: 'WebGPU' },
    workload: {
      experiment,
      starting_field: field,
      starting_step: field === 'grown' ? protocol.grown_steps : 0,
      rotation_degrees: protocol.rotation_degrees,
      initial_dissolved_levels: Object.fromEntries(
        seedMinerals.get(experiment).map((name, i) => [name, values[i]]),
      ),
      seed_layout: 'one-per-mineral',
    },
    timing: {
      steps_per_sample: protocol.steps,
      warmup_samples: 1,
      measured_samples: protocol.sample_count,
      cpu_wall_scope: 'scalar solver',
      gpu_wall_scope: 'submission through completion',
      gpu_pass_scope: 'compute pass timestamps',
    },
    validation_limits: {
      max_absolute_field_error: protocol.field_tolerance,
      max_absolute_relative_inventory_drift: protocol.inventory_tolerance,
    },
    supported_grid_edges: grids.map((grid) => grid.size),
    grids: grids.filter((grid) => grid.results).map((grid) => ({
      grid_edge: grid.size,
      voxel_updates_per_sample: grid.workload,
      measured_at: grid.measuredAt,
      validation_passed: grid.results.every((result) => result.valid),
      ...(grid.pipeline && { tiled_pipeline_preparation: grid.pipeline }),
      measurements: grid.results.map((result, i) => ({
        implementation: benchmarkPaths[i].id,
        workgroup: grid.workgroups[i],
        wall_time_ms: timing(result.median_ms, result.min_ms, result.max_ms),
        gpu_pass_time_ms: result.pass_ms == null
          ? null
          : timing(result.pass_ms, result.min_pass_ms, result.max_pass_ms),
        validation: {
          passed: result.valid,
          max_absolute_field_error: result.max_error,
          max_absolute_relative_inventory_drift: Math.abs(result.salt_drift),
        },
      })),
    })),
  };
}

const nonnegative = (value) => Number.isFinite(value) && value >= 0;
const positiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const present = (value) => typeof value === 'string' && value.trim() !== '';

export function validTiming(range) {
  return nonnegative(range?.min) && nonnegative(range.median) &&
    nonnegative(range.max) &&
    range.min <= range.median && range.median <= range.max;
}

function hasKeys(object, keys, check) {
  return keys.every((key) => check(object?.[key]));
}

function validMeasurement(measurement, i, limits) {
  const pass = measurement?.gpu_pass_time_ms;
  const validation = measurement?.validation;
  return measurement?.implementation === benchmarkPaths[i].id &&
    (i === 0
      ? measurement.workgroup === null && pass === null
      : present(measurement.workgroup)) &&
    validTiming(measurement.wall_time_ms) &&
    (pass === null || validTiming(pass)) &&
    typeof validation?.passed === 'boolean' &&
    validationKeys.every((key) =>
      nonnegative(validation[key]) ||
      (validation[key] === null && !validation.passed)
    ) &&
    validation.passed ===
      validationKeys.every((key) =>
        validation[key] !== null && validation[key] <= limits[key]
      );
}

export function parseBenchmarkFile(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON benchmark file.');
  }
  if (data?.format !== fileFormat || data.schema_version !== schemaVersion) {
    throw new Error('Choose a Pattern Engine benchmark with schema version 1.');
  }
  const {
    runtime,
    workload,
    timing,
    validation_limits: limits,
    supported_grid_edges: edges,
    grids,
  } = data;
  const minerals = seedMinerals.get(workload?.experiment);
  const levels = workload?.initial_dissolved_levels;
  if (
    !minerals || !hasKeys(runtime, ['host', 'gpu_api', 'adapter'], present) ||
    !['fresh', 'grown'].includes(workload.starting_field) ||
    !Number.isSafeInteger(workload.starting_step) ||
    workload.starting_step < 0 ||
    !Number.isFinite(workload.rotation_degrees) ||
    !present(workload.seed_layout) ||
    !hasKeys(levels, minerals, nonnegative) ||
    Object.keys(levels).length !== minerals.length ||
    !hasKeys(timing, timingCounts, positiveInteger) ||
    !hasKeys(timing, timingScopes, present) ||
    !hasKeys(limits, validationKeys, nonnegative)
  ) {
    throw new Error(
      'The file is missing benchmark settings or timing information.',
    );
  }
  if (
    !Array.isArray(edges) || !edges.every(positiveInteger) ||
    new Set(edges).size !== edges.length ||
    !Array.isArray(grids) || !grids.length ||
    new Set(grids.map((grid) => grid?.grid_edge)).size !== grids.length ||
    !grids.every((grid) =>
      edges.includes(grid?.grid_edge) &&
      positiveInteger(grid.voxel_updates_per_sample) &&
      grid.voxel_updates_per_sample ===
        grid.grid_edge ** 3 * timing.steps_per_sample &&
      present(grid.measured_at) &&
      Number.isFinite(Date.parse(grid.measured_at)) &&
      Array.isArray(grid.measurements) &&
      grid.measurements.length === benchmarkPaths.length &&
      grid.measurements.every((measurement, i) =>
        validMeasurement(measurement, i, limits)
      ) &&
      grid.validation_passed ===
        grid.measurements.every((row) => row.validation.passed)
    )
  ) {
    throw new Error(
      'The file contains incomplete grid measurements or invalid timing ranges.',
    );
  }
  if (
    grids.some(({ tiled_pipeline_preparation: pipeline }) =>
      pipeline !== undefined &&
      (!nonnegative(pipeline?.host_time_ms) ||
        typeof pipeline?.reused !== 'boolean')
    )
  ) {
    throw new Error(
      'The file contains invalid tiled pipeline preparation timings.',
    );
  }
  return data;
}

function sameValues(a, b, keys) {
  return keys.every((key) => a[key] === b[key]);
}

export function summarizeComparison(saved, local) {
  return {
    saved: saved.median,
    local: local.median,
    change: local.median - saved.median,
  };
}

export function compareBenchmarkFiles(saved, local) {
  const recipeMatches =
    sameValues(saved.workload, local.workload, workloadKeys) &&
    sameValues(
      saved.workload.initial_dissolved_levels,
      local.workload.initial_dissolved_levels,
      seedMinerals.get(saved.workload.experiment),
    );
  if (!recipeMatches) {
    return {
      problem: 'The saved workload settings differ from this lab’s benchmark.',
    };
  }
  if (
    !sameValues(saved.timing, local.timing, [
      ...timingCounts,
      ...timingScopes,
    ]) ||
    !sameValues(saved.runtime, local.runtime, ['host', 'gpu_api']) ||
    !sameValues(
      saved.validation_limits,
      local.validation_limits,
      validationKeys,
    )
  ) {
    return {
      problem:
        'The saved timing or validation method differs from this lab’s benchmark.',
    };
  }

  return {
    grids: saved.grids.map((grid) => {
      const size = grid.grid_edge;
      const current = local.grids.find((row) => row.grid_edge === size);
      if (!grid.validation_passed) {
        return { size, problem: 'Saved run failed validation.' };
      }
      if (!local.supported_grid_edges.includes(size)) {
        return { size, problem: 'Grid unavailable in this lab.' };
      }
      if (!current) return { size, problem: 'Awaiting local benchmark.' };
      if (!current.validation_passed) {
        return { size, problem: 'Local run failed validation.' };
      }

      const rows = grid.measurements.map((prior, i) => {
        const next = current.measurements[i];
        const label = benchmarkPaths[i].label;
        if (prior.workgroup !== next.workgroup) {
          return { label, problem: 'Workgroup size differs.' };
        }
        const wall = summarizeComparison(prior.wall_time_ms, next.wall_time_ms);
        const pass = prior.gpu_pass_time_ms && next.gpu_pass_time_ms
          ? summarizeComparison(prior.gpu_pass_time_ms, next.gpu_pass_time_ms)
          : null;
        return { label, wall, pass, gpu: i > 0 };
      });
      return { size, rows };
    }),
  };
}
