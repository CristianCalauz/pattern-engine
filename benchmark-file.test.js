import { createBenchmarkFile } from './crystal-web/benchmark-file.js';

const measuredAt = '2026-11-30T09:42:18.000Z';
const wallMedian = 12.123456789;
const passMedian = 0.123456789;
const common = {
  median_ms: wallMedian,
  min_ms: 12,
  max_ms: 13,
  max_error: 1.25e-7,
  salt_drift: -1.5e-9,
  valid: true,
};
const input = {
  experiment: 'chamber',
  field: 'grown',
  levels: { halite: 0.64, calcite: 0.64, fluorite: 0 },
  adapter: 'Test adapter',
  protocol: {
    steps: 24,
    grown_steps: 96,
    sample_count: 5,
    rotation_degrees: 18,
    field_tolerance: 2e-4,
    inventory_tolerance: 2e-6,
  },
  grids: [
    { size: 33, workload: 33 ** 3 * 24 },
    {
      size: 64,
      workload: 64 ** 3 * 24,
      measuredAt,
      workgroups: [null, '32×2×2', '16×4×4'],
      results: [
        { ...common, min_ms: 0, median_ms: 0 },
        { ...common, pass_ms: passMedian, min_pass_ms: 0.1, max_pass_ms: 0.2 },
        { ...common, max_error: 3e-4, valid: false },
      ],
    },
    { size: 96, workload: 96 ** 3 * 24 },
  ],
};

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

Deno.test('benchmark files keep the selected workload and explicit grid coverage', () => {
  const data = createBenchmarkFile(input);
  assert(
    data.format === 'pattern-engine-benchmark' && data.schema_version === 1,
    'Unexpected schema',
  );
  assert(
    data.workload.experiment === 'chamber' &&
      data.workload.starting_field === 'grown' &&
      data.workload.starting_step === 96 &&
      data.workload.initial_dissolved_levels.fluorite === 0,
    'Wrong seed recipe',
  );
  assert(
    createBenchmarkFile({ ...input, field: 'fresh' }).workload.starting_step ===
      0,
    'Fresh seed has extra steps',
  );
  assert(
    data.timing.measured_samples === 5 && data.timing.steps_per_sample === 24,
    'Wrong sample protocol',
  );
  assert(
    data.supported_grid_edges.join() === '33,64,96' && data.grids.length === 1,
    'Unmeasured grids entered the export',
  );
  const [grid] = data.grids;
  assert(
    grid.grid_edge === 64 && grid.voxel_updates_per_sample === 64 ** 3 * 24 &&
      grid.measured_at === measuredAt,
    'Wrong grid metadata',
  );
});

Deno.test('benchmark files preserve timing precision and distinguish missing samples from zero', () => {
  const data = JSON.parse(JSON.stringify(createBenchmarkFile(input)));
  const [grid] = data.grids;
  const [cpu, direct, tiled] = grid.measurements;
  assert(
    cpu.implementation === 'cpu-scalar' && cpu.workgroup === null &&
      cpu.wall_time_ms.median === 0 &&
      cpu.gpu_pass_time_ms === null,
    'CPU zero and absent GPU timestamps should remain distinct',
  );
  assert(
    direct.implementation === 'gpu-direct' && direct.workgroup === '32×2×2' &&
      direct.wall_time_ms.median === wallMedian &&
      direct.gpu_pass_time_ms.median === passMedian &&
      direct.gpu_pass_time_ms.min === 0.1 &&
      direct.gpu_pass_time_ms.max === 0.2,
    'Direct timing was rounded or lost',
  );
  assert(
    tiled.implementation === 'gpu-tiled' && !tiled.validation.passed &&
      !grid.validation_passed &&
      tiled.gpu_pass_time_ms === null &&
      tiled.validation.max_absolute_relative_inventory_drift === 1.5e-9,
    'Failed validation or missing timestamps were lost',
  );
});
