import {
  sampleBudgetHeldOutOrder,
  sampleBudgetPicks,
  sampleBudgetSequence,
  scoreSampleBudgetRun,
} from './crystal-web/calibration-samples.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

function probe(edge, sampleCount, medians) {
  const plan = splitGrowthDispatch(edge);
  const reused = edge === 33;
  return {
    grid_edge: edge,
    field_sha256: 'f0'.repeat(32),
    sample_count: sampleCount,
    coverage_validated: true,
    boundary_groups: plan.boundaryGroups,
    interior_groups: plan.interiorGroups,
    boundary_voxels: plan.boundaryVoxels,
    boundary_workgroup: '128×1×1',
    split_matches_tiled_bytes: true,
    split_to_tiled_error: 0,
    pipeline_reused: { tiled: reused, boundary: reused },
    probe_wall_ms: 100 + sampleCount,
    preparation_ms: { tiled: 0, boundary: 0 },
    phases_ms: {
      queue_drain: 0,
      field_preparation: 50,
      scalar_reference: 20,
      coverage: 10,
      sampling: sampleCount,
      validation: 20,
    },
    rows: ['direct', 'tiled', 'split'].map((path, i) => ({
      path,
      gpu_pass_ms: { min: medians[i], median: medians[i], max: medians[i] },
      max_cpu_error: 0,
      max_relative_inventory_drift: 0,
    })),
  };
}

Deno.test('sample-count sessions balance request positions and rotate the held-out grids', () => {
  const repeats = [1, 2, 3, 4, 5, 6];
  const orders = repeats.map((repeat) => sampleBudgetSequence(repeat).flat());
  if (
    orders.some((order, i) =>
      order.join() !== (i % 2 === 0 ? '3,11,11,3' : '11,3,3,11')
    ) ||
    new Set(repeats.map((repeat) => sampleBudgetHeldOutOrder(repeat)[0]))
        .size !== 6
  ) {
    throw new Error(
      'Expected both sample counts in every position equally often.',
    );
  }
});

Deno.test('sample-count accuracy uses both blocks and maps aligned split choices', () => {
  const baseline = probe(65, 3, [1, 2, 3]);
  const blocks = [
    [probe(33, 3, [1, 2, 3]), probe(33, 11, [3, 2, 1])],
    [probe(33, 11, [3, 2, 1]), probe(33, 3, [3, 1, 2])],
  ];
  const run = {
    repeat: 1,
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    timing: { steps_per_sample: 24, warmup_samples: 1, held_out_samples: 11 },
    baseline,
    blocks,
    held_out: sampleBudgetHeldOutOrder(1).map((edge) => ({
      ...probe(edge, 11, [1, 2, 3]),
      predictions: sampleBudgetPicks(baseline, blocks, edge),
    })),
  };
  const { agreement, scores, times } = scoreSampleBudgetRun(run);
  if (
    agreement[3] || !agreement[11] || scores.length !== 12 ||
    times.some((block) => block[11].wall - block[3].wall !== 8) ||
    scores[0][3] !== 0 || scores[1][3] !== 1 || scores[0][11] !== 2 ||
    scores.at(-1)[11] !== 1
  ) {
    throw new Error(
      'Expected separate accuracy and agreement calculations for each sample count.',
    );
  }
  run.held_out[0].predictions[1][11] = 'direct';
  try {
    scoreSampleBudgetRun(run);
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('sample-count predictions')
    ) return;
    throw error;
  }
  throw new Error(
    'Expected inconsistent predictions to invalidate the session.',
  );
});
