import { compareXSlabTimings, parseXSlabReport } from './crystal-web/x-slab-benchmark.js';

function result() {
  const range = { min: 1, median: 2, max: 3 };
  return {
    format: 'pattern-engine-halite-beryl-x-slab-live',
    schema_version: 1,
    runtime: { adapter: 'WebGPU device', host: 'Rust/WebAssembly', gpu_api: 'WebGPU' },
    workload: {
      experiment: 'halite-beryl',
      field_edge: 104,
      starting_step: 120,
      rotation_degrees: 18,
      initial_dissolved_levels: { halite: Math.fround(0.64), beryl: Math.fround(0.64) },
      seed_layout: 'one-per-mineral',
      preparation: 'scalar',
    },
    timing: {
      steps_per_sample: 24,
      warmup_samples: 1,
      measured_samples: 11,
      voxel_updates_per_sample: 104 ** 3 * 24,
      gpu_wall_scope: 'submission through completion',
      gpu_pass_scope: 'compute pass timestamps',
    },
    validation_limits: {
      max_absolute_field_error: Math.fround(2e-4),
      max_absolute_relative_inventory_drift: 2e-6,
    },
    measurements: ['gpu-direct', 'gpu-tiled', 'gpu-split-8', 'gpu-split-24', 'gpu-split-40']
      .map((implementation, i) => ({
        implementation,
        workgroup: i === 0 ? '32×2×2' : '16×4×4',
        wall_time_ms: { ...range },
        gpu_pass_time_ms: i === 4 ? null : { ...range },
        validation: {
          passed: true,
          max_absolute_field_error: 1e-5,
          max_absolute_relative_inventory_drift: 1e-8,
        },
        ...(i >= 2 && {
          split_dispatch: {
            x_layers: [8, 24, 40][i - 2],
            interior_groups: [8 - i, 26, 26],
            boundary_groups: [676, 2028, 3380][i - 2],
            boundary_voxels: [86528, 259584, 432640][i - 2],
            boundary_workgroup: '128×1×1',
            coverage_validated: true,
            max_split_to_tiled_error: 0,
            split_matches_tiled_bytes: true,
          },
        }),
      })),
  };
}

Deno.test('live X slab comparison keeps recorded denominators and missing GPU timings separate', () => {
  const report = parseXSlabReport(JSON.stringify(result()));
  const baseline = { gpu: { ms: [1, 2, 4, 8, 16] }, wall: { ms: [4, 4, 4, 4, 4] } };
  const gpu = compareXSlabTimings(report, baseline, 'gpu');
  const wall = compareXSlabTimings(report, baseline, 'wall');
  if (JSON.stringify(gpu.map(row => row.change)) !== '[100,0,-50,-75,null]' ||
      gpu[4].local !== null || gpu[4].recorded !== 16 ||
      wall.some(row => row.change !== -50 || row.local.min !== 1 || row.local.max !== 3)) {
    throw new Error('A timing scope, range, or percentage denominator was mixed.');
  }
});

Deno.test('live X slab import rejects mismatched workloads, timing scopes, and invalid dispatches', () => {
  for (const [alter, message] of [
    [report => { report.workload.starting_step = 96; }, 'fixed 104³'],
    [report => { report.workload.initial_dissolved_levels.beryl = 0.63; }, 'fixed 104³'],
    [report => { report.timing.steps_per_sample = 48; }, 'timing scopes'],
    [report => { report.timing.gpu_wall_scope = 'includes readback'; }, 'timing scopes'],
    [report => { report.timing.gpu_pass_scope = 'whole frame'; }, 'timing scopes'],
    [report => { report.measurements.pop(); }, 'geometry'],
    [report => { report.measurements[0].workgroup = '16×4×4'; }, 'geometry'],
    [report => { report.measurements[2].split_dispatch.interior_groups[0] = 7; }, 'geometry'],
    [report => { report.measurements[3].split_dispatch.coverage_validated = false; }, 'geometry'],
    [report => { report.measurements[4].split_dispatch.split_matches_tiled_bytes = false; }, 'geometry'],
    [report => { report.measurements[0].wall_time_ms.min = 5; }, 'valid timing ranges'],
    [report => { report.measurements[1].validation.max_absolute_relative_inventory_drift = 1; }, 'inventory checks'],
    [report => { report.validation_limits.max_absolute_field_error = 1; }, 'validation limits'],
  ]) {
    const report = result();
    alter(report);
    try {
      parseXSlabReport(JSON.stringify(report));
    } catch (error) {
      if (!error.message.includes(message)) throw error;
      continue;
    }
    throw new Error('An incompatible report passed the ' + message + ' check.');
  }
});
