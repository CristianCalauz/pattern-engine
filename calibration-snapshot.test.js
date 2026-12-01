import {
  scoreSnapshotRun,
  snapshotGridOrder,
  snapshotPicks,
  snapshotRequestOrder,
} from './crystal-web/calibration-snapshot.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

function probe(edge, sampleCount, medians, wall = 100) {
  const plan = splitGrowthDispatch(edge);
  return {
    grid_edge: edge,
    field_sha256: '43'.repeat(32),
    sample_count: sampleCount,
    coverage_validated: true,
    interior_groups: plan.interiorGroups,
    boundary_workgroup: '128×1×1',
    boundary_groups: plan.boundaryGroups,
    boundary_voxels: plan.boundaryVoxels,
    split_matches_tiled_bytes: true,
    split_to_tiled_error: 0,
    pipeline_reused: { tiled: true, boundary: true },
    preparation_ms: { tiled: 0, boundary: 0 },
    probe_wall_ms: wall,
    phases_ms: {
      queue_drain: 0,
      field_preparation: 10,
      scalar_reference: 10,
      coverage: 5,
      sampling: 10,
      validation: 5,
    },
    rows: ['direct', 'tiled', 'split'].map((path, i) => ({
      path,
      gpu_pass_ms: { min: medians[i], median: medians[i], max: medians[i] },
      max_cpu_error: 0,
      max_relative_inventory_drift: 0,
    })),
  };
}

Deno.test('snapshot sessions rotate all grids and alternate the paired request order', () => {
  const sessions = [1, 2, 3, 4];
  if (
    new Set(sessions.map((repeat) => snapshotGridOrder(repeat)[0])).size !==
      4 ||
    sessions.map((repeat) => snapshotRequestOrder(repeat)[0]).join() !==
      'scalar,resident,scalar,resident'
  ) {
    throw new Error(
      'Expected all grid rotations and equally many first requests per method.',
    );
  }
});

Deno.test('snapshot scoring compares separate picks and verifies the resident source after timing', () => {
  const baseline = probe(65, 3, [1, 2, 4]);
  const secondary = {
    ...probe(33, 3, [1, 2, 4]),
    confirmation: null,
    conditional_wall_ms: 100,
  };
  const run = {
    repeat: 1,
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    timing: {
      steps_per_sample: 24,
      warmup_samples: 1,
      pipeline_warmup_edge: 12,
      local_samples: 3,
      reference_samples: 11,
    },
    baseline,
    secondary,
    pairs: snapshotGridOrder(1).map((edge) => {
      const scalar = probe(edge, 3, [1, 3, 4]);
      const resident = probe(edge, 3, [3, 1, 4], 50);
      const pair = {
        grid_edge: edge,
        scalar,
        resident,
        source_after_sha256: resident.field_sha256,
        order: snapshotRequestOrder(1),
      };
      return { ...pair, predictions: snapshotPicks(baseline, secondary, pair) };
    }),
    references: snapshotGridOrder(1).reverse().map((edge) =>
      probe(edge, 11, [3, 2, 4])
    ),
  };
  const { results, transferHit, same } = scoreSnapshotRun(run)[0];
  if (
    transferHit || same || results.scalar.hit ||
    results.scalar.steps !== null || !results.resident.hit ||
    results.resident.steps !== 1200
  ) {
    throw new Error('Expected only the resident pick to pay back its setup.');
  }
  run.pairs[0].source_after_sha256 = '44'.repeat(32);
  try {
    scoreSnapshotRun(run);
  } catch (error) {
    if (error instanceof Error && error.message.includes('matching snapshot')) {
      return;
    }
    throw error;
  }
  throw new Error('Expected a changed resident source to invalidate the run.');
});
