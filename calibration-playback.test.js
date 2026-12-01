import {
  playbackCalibrationPicks,
  playbackCalibrationSteps,
  playbackGridOrder,
  scorePlaybackRun,
} from './crystal-web/calibration-playback.js';
import { splitGrowthDispatch } from './crystal-web/growth-workgroups.js';

function measurement(edge, step, count, medians) {
  const plan = splitGrowthDispatch(edge);
  return {
    grid_edge: edge,
    field_sha256: step.toString(16).padStart(64, '0'),
    sample_count: count,
    coverage_validated: true,
    interior_groups: plan.interiorGroups,
    boundary_groups: plan.boundaryGroups,
    boundary_voxels: plan.boundaryVoxels,
    boundary_workgroup: '128×1×1',
    split_matches_tiled_bytes: true,
    split_to_tiled_error: 0,
    pipeline_reused: { tiled: true, boundary: true },
    preparation_ms: { tiled: 0, boundary: 0 },
    probe_wall_ms: 40,
    phases_ms: {
      queue_drain: 0,
      field_preparation: 10,
      scalar_reference: 10,
      coverage: 5,
      sampling: 10,
      validation: 5,
    },
    rows: ['direct', 'tiled', 'split'].map((path, index) => ({
      path,
      gpu_pass_ms: {
        min: medians[index],
        median: medians[index],
        max: medians[index],
      },
      max_cpu_error: 0,
      max_relative_inventory_drift: 0,
    })),
  };
}

function runAtThreeGrids() {
  return {
    repeat: 1,
    timing: {
      steps_per_sample: 24,
      warmup_samples: 1,
      pipeline_warmup_edge: 12,
      advance_batch_steps: 64,
      local_samples: 3,
      reference_samples: 11,
    },
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    grids: playbackGridOrder(1).map((edge) => ({
      grid_edge: edge,
      checkpoints: playbackCalibrationSteps.map((step) => {
        const medians = step === 0 ? [2, 3, 4] : [3, 2, 4];
        const probe = measurement(edge, step, 3, medians);
        return {
          step,
          probe,
          reference: measurement(edge, step, 11, medians),
          predictions: playbackCalibrationPicks(probe, 'direct'),
          solid_fraction: 0.02,
          source_after_sha256: probe.field_sha256,
        };
      }),
    })),
  };
}

Deno.test('playback scoring holds the seed choice fixed and compares retuning at later steps', () => {
  const [seed, later] = scorePlaybackRun(runAtThreeGrids());
  if (
    seed.referenceChanged || seed.scores.early.excess !== 0 ||
    !later.referenceChanged ||
    later.scores.early.excess !== 0.5 || !later.scores.early.separated ||
    later.scores.local.excess !== 0
  ) {
    throw new Error(
      'Expected a later change to penalize the reused seed choice.',
    );
  }
});

Deno.test('playback fingerprint validation rejects a changed source at the same checkpoint', () => {
  const run = runAtThreeGrids();
  run.grids[0].checkpoints[1].source_after_sha256 = 'ab'.repeat(32);
  try {
    scorePlaybackRun(run);
  } catch (error) {
    if (
      error instanceof Error && error.message.includes('identical paused input')
    ) return;
    throw error;
  }
  throw new Error('Expected the paused field fingerprint to be enforced.');
});
