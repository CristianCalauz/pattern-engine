import {
  compareBenchmarkFiles,
  createBenchmarkFile,
  parseBenchmarkFile,
} from './crystal-web/benchmark-file.js';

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
  values: [0.64, 0.64, 0],
  adapter: 'Test adapter',
  protocol: {
    steps: 24,
    grown_steps: 96,
    sample_count: 5,
    split_sample_count: 11,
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

function benchmark() {
  const grid = input.grids[1];
  return createBenchmarkFile({
    ...input,
    grids: [input.grids[0], {
      ...grid,
      results: [grid.results[0], grid.results[1], common],
    }, input.grids[2]],
  });
}

function expectBadFile(text, message) {
  try {
    parseBenchmarkFile(text);
  } catch (error) {
    assert(error.message.includes(message), error.message);
    return;
  }
  throw new Error(`Expected a rejection containing ${message}`);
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

Deno.test('beryl benchmarks round-trip with one dissolved level', () => {
  const text = JSON.stringify(createBenchmarkFile({ ...input, experiment: 'beryl', values: [0.64] }));
  const saved = parseBenchmarkFile(text);
  const levels = saved.workload.initial_dissolved_levels;
  assert(saved.workload.experiment === 'beryl' && saved.workload.starting_step === 96, 'Wrong beryl workload');
  assert(Object.keys(levels).join() === 'beryl' && levels.beryl === 0.64, 'Wrong beryl seed levels');
});

Deno.test('halite–beryl benchmarks keep both dissolved supplies', () => {
  const text = JSON.stringify(createBenchmarkFile({ ...input, experiment: 'halite-beryl', values: [0.64, 0.61] }));
  const saved = parseBenchmarkFile(text);
  const levels = saved.workload.initial_dissolved_levels;
  assert(Object.keys(levels).join() === 'halite,beryl', 'Wrong mixed seed minerals');
  assert(levels.halite === 0.64 && levels.beryl === 0.61, 'Wrong mixed seed levels');
});

Deno.test('optional tiled pipeline timings round-trip without changing solver comparisons', () => {
  const existing = benchmark();
  const grid = input.grids[1];
  const build = { host_time_ms: 97.4123456789, reused: false };
  const reuse = { host_time_ms: 0, reused: true };
  const withPipeline = createBenchmarkFile({
    ...input,
    grids: [
      {
        ...grid,
        results: [grid.results[0], grid.results[1], common],
        pipeline: build,
      },
      { ...grid, size: 96, workload: 96 ** 3 * 24, pipeline: reuse },
    ],
  });
  const [built, reused] =
    parseBenchmarkFile(JSON.stringify(withPipeline)).grids;
  assert(
    built.tiled_pipeline_preparation.host_time_ms === build.host_time_ms &&
      built.tiled_pipeline_preparation.reused === false &&
      reused.tiled_pipeline_preparation.host_time_ms === 0 &&
      reused.tiled_pipeline_preparation.reused === true &&
      !Object.hasOwn(existing.grids[0], 'tiled_pipeline_preparation'),
    'Pipeline creation, reuse and absent records should remain distinct',
  );
  const [comparable] = compareBenchmarkFiles(existing, withPipeline).grids;
  assert(
    comparable.rows.every((row) => row.wall.change === 0),
    'Setup entered the solver comparison',
  );

  for (
    const invalid of [
      null,
      { host_time_ms: -1, reused: false },
      { host_time_ms: '4', reused: true },
      { host_time_ms: 0, reused: 'true' },
    ]
  ) {
    built.tiled_pipeline_preparation = invalid;
    expectBadFile(
      JSON.stringify({ ...withPipeline, grids: [built, reused] }),
      'pipeline preparation',
    );
  }
});

Deno.test('benchmark import accepts the saved schema and validates ranges, grids, and status', () => {
  const valid = createBenchmarkFile(input);
  const parsed = parseBenchmarkFile(JSON.stringify(valid));
  assert(
    parsed.grids[0].measurements[1].gpu_pass_time_ms.median === passMedian,
    'Import changed precision',
  );
  expectBadFile('{broken', 'valid JSON');
  expectBadFile(
    JSON.stringify({ ...valid, schema_version: 3 }),
    'schema version 1 or 2',
  );
  expectBadFile(
    JSON.stringify({ ...valid, grids: [...valid.grids, ...valid.grids] }),
    'grid measurements',
  );

  const inverted = structuredClone(valid);
  inverted.grids[0].measurements[0].wall_time_ms.min = 1;
  expectBadFile(JSON.stringify(inverted), 'invalid timing ranges');
  const inconsistent = structuredClone(valid);
  inconsistent.grids[0].measurements[0].validation.max_absolute_field_error = 1;
  expectBadFile(JSON.stringify(inconsistent), 'grid measurements');
  delete valid.workload.initial_dissolved_levels.fluorite;
  expectBadFile(JSON.stringify(valid), 'benchmark settings');
});

function splitBenchmark() {
  const grid = {
    ...input.grids[1],
    size: 65,
    workload: 65 ** 3 * 24,
    workgroups: ['32×2×2', '16×4×4', '128×1×1'],
    results: [common, input.grids[1].results[1], common],
    pipeline: { host_time_ms: 81.401, reused: false },
    boundaryPipeline: { host_time_ms: 0, reused: true },
    partition: {
      coverage_validated: true,
      interior_groups: [4, 16, 16],
      boundary_groups: 98,
      boundary_voxels: 12481,
      max_split_to_tiled_error: 0,
      split_matches_tiled_bytes: true,
    },
  };
  return createBenchmarkFile({ ...input, mode: 'split', grids: [grid] });
}

Deno.test('split reports preserve the three GPU paths, scope, and coverage evidence', () => {
  const data = splitBenchmark();
  const [grid] = parseBenchmarkFile(JSON.stringify(data)).grids;
  assert(
    data.schema_version === 2 && data.timing.measured_samples === 11,
    'Wrong split protocol',
  );
  assert(
    grid.measurements.map((row) => row.implementation).join() ===
        'gpu-direct,gpu-tiled,gpu-split' &&
      grid.measurements[1].gpu_pass_time_ms.median === passMedian &&
      grid.split_dispatch.split_matches_tiled_bytes &&
      grid.split_dispatch.boundary_voxels === 12481 &&
      grid.boundary_pipeline_preparation.reused,
    'Lost split timing or validation evidence',
  );
  const invalidGeometry = structuredClone(data);
  invalidGeometry.grids[0].split_dispatch.boundary_groups = 97;
  expectBadFile(JSON.stringify(invalidGeometry), 'split dispatch validation');
  const invalidDifference = structuredClone(data);
  invalidDifference.grids[0].split_dispatch.max_split_to_tiled_error = 1e-6;
  expectBadFile(JSON.stringify(invalidDifference), 'split dispatch validation');
  const wrongPath = structuredClone(data);
  wrongPath.grids[0].measurements[0].implementation = 'cpu-scalar';
  expectBadFile(JSON.stringify(wrongPath), 'grid measurements');
  const wrongField = structuredClone(data);
  wrongField.workload.starting_field = 'fresh';
  expectBadFile(JSON.stringify(wrongField), 'benchmark settings');
});

Deno.test('split reports compare all GPU paths only with matching split runs', () => {
  const saved = splitBenchmark();
  const local = splitBenchmark();
  local.grids[0].measurements[2].wall_time_ms.median = 12.5;
  const [grid] = compareBenchmarkFiles(saved, local).grids;
  assert(
    grid.rows.every((row) => row.gpu) &&
      grid.rows[2].label === 'GPU split' &&
      grid.rows[2].wall.change === 12.5 - wallMedian,
    'Wrong split comparison',
  );
  assert(
    compareBenchmarkFiles(saved, benchmark()).problem.includes('dispatch mode'),
    'Mixed dispatch modes',
  );
  local.grids[0].measurements[1].workgroup = '8×4×4';
  assert(
    compareBenchmarkFiles(saved, local).grids[0].rows[2].problem.includes(
      'Workgroup',
    ),
    'Ignored changed interior tiling',
  );
  local.timing.measured_samples = 5;
  assert(
    compareBenchmarkFiles(saved, local).problem.includes('timing'),
    'Compared different sample counts',
  );
});

Deno.test('comparison uses unrounded signed medians and requires timestamps on both runs', () => {
  const saved = benchmark();
  const local = benchmark();
  local.runtime.adapter = 'Other device';
  local.grids[0].measurements[1].wall_time_ms.median = 12.02;
  local.grids[0].measurements[1].gpu_pass_time_ms.median = 0.15;
  local.grids[0].measurements[2].gpu_pass_time_ms = {
    min: 0.05,
    median: 0.1,
    max: 0.15,
  };
  const [cpu, direct, tiled] =
    compareBenchmarkFiles(saved, local).grids[0].rows;
  assert(
    cpu.wall.change === 0 && direct.wall.change === 12.02 - wallMedian,
    'Incorrect wall-time difference',
  );
  assert(
    direct.pass.change === 0.15 - passMedian && tiled.pass === null,
    'Incorrect compute-pass difference',
  );
});

Deno.test('comparison excludes different settings, missing grids, failed validation, and other workgroups', () => {
  const saved = benchmark();
  const local = benchmark();
  local.workload.initial_dissolved_levels.fluorite = 0.5;
  assert(
    compareBenchmarkFiles(saved, local).problem.includes('workload settings'),
    'Accepted another seed supply',
  );
  local.workload.initial_dissolved_levels.fluorite = 0;
  local.timing.measured_samples = 6;
  assert(
    compareBenchmarkFiles(saved, local).problem.includes(
      'timing or validation',
    ),
    'Accepted another sample protocol',
  );
  local.timing.measured_samples = 5;
  local.grids[0].measurements[1].workgroup = '16×4×2';
  const rows = compareBenchmarkFiles(saved, local).grids[0].rows;
  assert(
    rows[1].problem.includes('Workgroup') && rows[2].wall,
    'Workgroup mismatch hid other paths',
  );
  local.grids[0].validation_passed = false;
  assert(
    compareBenchmarkFiles(saved, local).grids[0].problem ===
      'Local run failed validation.',
    'Used a failed local grid',
  );
  local.grids = [];
  assert(
    compareBenchmarkFiles(saved, local).grids[0].problem ===
      'Awaiting local benchmark.',
    'Missing run was not identified',
  );
  local.supported_grid_edges = [33, 96];
  assert(
    compareBenchmarkFiles(saved, local).grids[0].problem ===
      'Grid unavailable in this lab.',
    'Unsupported grid was not identified',
  );
  assert(
    compareBenchmarkFiles(createBenchmarkFile(input), local).grids[0]
      .problem === 'Saved run failed validation.',
    'Used a failed saved grid',
  );
});
