export const benchmarkPaths = [
  { id: 'cpu-scalar', label: 'CPU scalar' },
  { id: 'gpu-direct', label: 'GPU direct' },
  { id: 'gpu-tiled', label: 'GPU tiled' },
];

function timing(median, min, max) {
  return { median, min, max };
}

export function createBenchmarkFile({
  experiment,
  field,
  levels,
  adapter,
  protocol,
  grids,
}) {
  return {
    format: 'pattern-engine-benchmark',
    schema_version: 1,
    runtime: { adapter, host: 'Rust/WebAssembly', gpu_api: 'WebGPU' },
    workload: {
      experiment,
      starting_field: field,
      starting_step: field === 'grown' ? protocol.grown_steps : 0,
      rotation_degrees: protocol.rotation_degrees,
      initial_dissolved_levels: levels,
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
