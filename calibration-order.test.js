import {
  probeOrderDecision,
  probeOrderSequence,
  scoreProbeOrderRun,
} from './crystal-web/calibration-order.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

function probe(edge, medians) {
  const plan = splitGrowthDispatch(edge);
  const reused = edge === 33;
  return {
    grid_edge: edge,
    field_sha256: 'ab'.repeat(32),
    sample_count: 3,
    coverage_validated: true,
    boundary_groups: plan.boundaryGroups,
    interior_groups: plan.interiorGroups,
    boundary_voxels: plan.boundaryVoxels,
    boundary_workgroup: '128×1×1',
    split_matches_tiled_bytes: true,
    split_to_tiled_error: 0,
    probe_wall_ms: 40,
    pipeline_reused: { tiled: reused, boundary: reused },
    preparation_ms: { tiled: 0, boundary: 0 },
    phases_ms: {
      queue_drain: 0,
      field_preparation: 10,
      scalar_reference: 5,
      coverage: 5,
      sampling: 10,
      validation: 10,
    },
    rows: ['direct', 'tiled', 'split'].map((path, index) => {
      const ms = medians[index];
      return {
        path,
        gpu_pass_ms: { min: ms, median: ms, max: ms },
        max_cpu_error: 0,
        max_relative_inventory_drift: 0,
      };
    }),
  };
}

Deno.test('each probe condition occupies each position and follows every other condition', () => {
  const sessions = [1, 2, 3, 4].map(probeOrderSequence);
  const neighbors = sessions.flatMap((session) =>
    session.slice(1).map(({ id }, i) => `${session[i].id}/${id}`)
  );
  if (
    new Set(neighbors).size !== 12 ||
    sessions.some((_, i) =>
      new Set(sessions.map((session) => session[i].id)).size !== 4
    )
  ) {
    throw new Error(
      'Expected all positions and adjacent pairs to be balanced.',
    );
  }
});

Deno.test('probe order study checks the 5% decision and requires identical fields', () => {
  const baseline = probe(65, [4, 5, 6]);
  const first = probe(33, [20, 19.01, 22]);
  const second = probe(33, [20, 19, 22]);
  if (
    probeOrderDecision(baseline, first).switched ||
    probeOrderDecision(baseline, second).to !== 'tiled'
  ) {
    throw new Error('Expected the second probe to meet the 5% cutoff exactly.');
  }
  const run = {
    repeat: 1,
    timing: { steps_per_sample: 24, samples: 3, previous_growth_steps: 96 },
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    baseline,
    blocks: probeOrderSequence(1).map(({ id }) => ({
      condition: id,
      probes: [first, second],
    })),
  };
  const scored = scoreProbeOrderRun(run);
  if (
    scored.fingerprint !== first.field_sha256 ||
    scored.blocks[0].results[0].to !== 'direct'
  ) {
    throw new Error('Expected validated decisions in request order.');
  }
  second.field_sha256 = 'ac'.repeat(32);
  try {
    scoreProbeOrderRun(run);
  } catch (error) {
    if (error instanceof Error && error.message.includes('same field bytes')) {
      return;
    }
    throw error;
  }
  throw new Error('Expected the changed fixture to invalidate the session.');
});
