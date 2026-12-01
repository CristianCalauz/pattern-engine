import {
  calibrationFixtureHeldOutOrder,
  calibrationFixtureOrder,
  fixtureChoices,
  validateFixturePair,
} from './crystal-web/calibration-fixture.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

const sample = (medians, error = 0) =>
  ['direct', 'tiled', 'split'].map((path, i) => ({
    path,
    gpu_pass_ms: { min: medians[i], median: medians[i], max: medians[i] },
    max_cpu_error: error,
    max_relative_inventory_drift: 0,
  }));

Deno.test('fixture choices apply the same margin to each preparation method', () => {
  const pairs = [
    {
      scalar: { grid_edge: 65, rows: sample([1, 1.05, 1.2]) },
      gpu: { grid_edge: 65, rows: sample([1.04, 1, 1.2]) },
    },
    {
      scalar: { grid_edge: 33, rows: sample([1.1, 1, 1.2]) },
      gpu: { grid_edge: 33, rows: sample([1, 1.01, 1.2]) },
    },
  ];
  const small = fixtureChoices(pairs, 47);
  const large = fixtureChoices(pairs, 53);
  if (
    small.scalar !== 'tiled' || small.gpu !== 'tiled' ||
    large.scalar !== 'direct' || large.gpu !== 'tiled'
  ) {
    throw new Error('Expected separate probe rankings with the shared gate.');
  }
  const repeats = [1, 2, 3, 4];
  if (
    repeats.map((i) => calibrationFixtureOrder(i)[0]).join() !==
      'scalar,gpu,scalar,gpu' ||
    new Set(repeats.map((i) => calibrationFixtureHeldOutOrder(i)[0])).size !== 4
  ) {
    throw new Error('Expected both probe orders and four held-out rotations.');
  }
});

Deno.test('fixture validation bounds the final error against the canonical scalar field', () => {
  const edge = 33;
  const plan = splitGrowthDispatch(edge);
  const grid = {
    grid_edge: edge,
    interior_groups: plan.interiorGroups,
    boundary_groups: plan.boundaryGroups,
    boundary_voxels: plan.boundaryVoxels,
    boundary_workgroup: '128×1×1',
    coverage_validated: true,
    split_to_tiled_error: 0,
    split_matches_tiled_bytes: true,
    sample_count: 3,
    pipeline_reused: { tiled: true, boundary: true },
    probe_wall_ms: 100,
    preparation_ms: { tiled: 0, boundary: 0 },
    phases_ms: {
      queue_drain: 1,
      field_preparation: 40,
      scalar_reference: 21,
      coverage: 5,
      sampling: 25,
      validation: 7,
    },
  };
  const pair = {
    grid_edge: edge,
    scalar: { ...grid, rows: sample([1, 2, 2.5]) },
    gpu: { ...grid, rows: sample([1, 2, 2.5], 9e-5) },
    field_error: { starting: 8e-5, reference: 1e-4 },
  };
  const limits = { field_error: 2e-4, inventory_drift: 2e-6 };
  if (validateFixturePair(pair, edge, limits) !== 1e-4 + 9e-5) {
    throw new Error('The bound must include the probe and reference errors.');
  }
  pair.field_error.reference = 1.2e-4;
  try {
    validateFixturePair(pair, edge, limits);
  } catch (error) {
    if (
      error instanceof Error && error.message.includes('scalar field tolerance')
    ) return;
    throw error;
  }
  throw new Error(
    'Expected errors beyond the canonical tolerance to be rejected.',
  );
});
