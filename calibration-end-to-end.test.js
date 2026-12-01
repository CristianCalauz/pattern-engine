import {
  endToEndGridOrder,
  endToEndPolicyOrder,
  scoreEndToEndRun,
} from './crystal-web/calibration-end-to-end.js';
import { playbackCalibrationSteps } from './crystal-web/calibration-playback.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

function makeProbe(edge, index) {
  const plan = splitGrowthDispatch(edge);
  return {
    grid_edge: edge,
    boundary_workgroup: '128×1×1',
    boundary_groups: plan.boundaryGroups,
    boundary_voxels: plan.boundaryVoxels,
    interior_groups: plan.interiorGroups,
    coverage_validated: true,
    split_to_tiled_error: 0,
    split_matches_tiled_bytes: true,
    sample_count: 3,
    probe_wall_ms: 60,
    preparation_ms: { tiled: 0, boundary: 0 },
    pipeline_reused: { tiled: index > 0, boundary: index > 0 },
    phases_ms: {
      queue_drain: 0,
      field_preparation: 10,
      scalar_reference: 15,
      coverage: 5,
      sampling: 20,
      validation: 10,
    },
    rows: ['direct', 'tiled', 'split'].map((path, i) => {
      const ms = [2, 1, 3][i];
      return {
        path,
        gpu_pass_ms: { median: ms, min: ms, max: ms },
        max_cpu_error: 0,
        max_relative_inventory_drift: 0,
      };
    }),
  };
}

function fixture() {
  return {
    repeat: 1,
    timing: {
      checkpoints: playbackCalibrationSteps,
      advance_batch_steps: 64,
      probe_samples: 3,
    },
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    grids: endToEndGridOrder(1).map((edge) => ({
      grid_edge: edge,
      policies: endToEndPolicyOrder(1, edge).map((policy) => ({
        policy,
        seed_sha256: 'aa'.repeat(32),
        final_field: {
          field_sha256: 'bb'.repeat(32),
          max_error_vs_direct: 0,
          max_relative_inventory_drift: 0,
        },
        wall_ms: { direct: 18, seed: 76, retune: 197 }[policy],
        segments: playbackCalibrationSteps.slice(0, -1).map((
          from_step,
          index,
        ) => ({
          from_step,
          to_step: playbackCalibrationSteps[index + 1],
          path: policy === 'direct' ? 'direct' : 'tiled',
          growth_wall_ms: policy === 'direct' ? 5 : 4,
          probe: policy === 'retune' || policy === 'seed' && index === 0
            ? makeProbe(edge, index)
            : null,
        })),
      })),
    })),
  };
}

Deno.test('matched playback rotates all six policy orders on each grid', () => {
  for (const edge of endToEndGridOrder(1)) {
    const orders = [1, 2, 3, 4, 5, 6].map((repeat) =>
      endToEndPolicyOrder(repeat, edge).join()
    );
    if (new Set(orders).size !== 6) {
      throw new Error('Playback policies must use every order once.');
    }
  }
});

Deno.test('matched playback measures probe cost separately and validates the final field', () => {
  const run = fixture();
  const [{ timings }] = scoreEndToEndRun(run);
  if (
    timings.direct.calibration !== 0 || timings.seed.calibration !== 60 ||
    timings.retune.calibration !== 180 || timings.seed.growth !== 12 ||
    !timings.retune.identical
  ) {
    throw new Error(
      'Expected the recorded probe schedule and final-field comparison.',
    );
  }
  run.grids[0].policies[1].final_field.max_error_vs_direct = 1e-2;
  try {
    scoreEndToEndRun(run);
  } catch (error) {
    if (
      error instanceof Error && error.message.includes('validated final fields')
    ) return;
    throw error;
  }
  throw new Error('Expected a divergent final field to invalidate the match.');
});
