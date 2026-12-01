import { calibrationSetupTimes } from './calibration-setup.js';
import {
  playbackCalibrationSteps,
  playbackGridOrder,
} from './calibration-playback.js';
import { fastestDispatch } from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

export const endToEndPolicies = [['direct', 'Direct'], ['seed', 'Seed only'], [
  'retune',
  'Each pause',
]];
const orders = [
  ['direct', 'seed', 'retune'],
  ['seed', 'retune', 'direct'],
  ['retune', 'direct', 'seed'],
  ['direct', 'retune', 'seed'],
  ['retune', 'seed', 'direct'],
  ['seed', 'direct', 'retune'],
];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;
const digest = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function endToEndGridOrder(repeat) {
  return playbackGridOrder((repeat - 1) % 3 + 1);
}

export function endToEndPolicyOrder(repeat, edge) {
  const position = playbackGridOrder(1).indexOf(edge);
  return orders[(repeat - 1 + 2 * position) % orders.length];
}

function scorePolicy(run, edge, limits, seed, directFinal) {
  const { policy, wall_ms: wall, segments, final_field: final } = run;
  if (
    run.seed_sha256 !== seed || !digest(final?.field_sha256) ||
    !nonnegative(final?.max_error_vs_direct) ||
    final.max_error_vs_direct > limits.field_error ||
    !nonnegative(final.max_relative_inventory_drift) ||
    final.max_relative_inventory_drift > limits.inventory_drift ||
    (policy === 'direct' && final.max_error_vs_direct !== 0) ||
    (final.field_sha256 === directFinal && final.max_error_vs_direct !== 0)
  ) throw new Error('Expected matched seeds and validated final fields.');
  if (
    segments?.length !== playbackCalibrationSteps.length - 1 ||
    !nonnegative(wall) || wall === 0
  ) {
    throw new Error('Invalid wall time or playback intervals.');
  }
  let path = 'direct';
  let growth = 0;
  let calibration = 0;
  const plan = splitGrowthDispatch(edge);
  for (const [index, segment] of segments.entries()) {
    const { from_step, to_step, probe, growth_wall_ms } = segment;
    const expectProbe = policy === 'retune' || policy === 'seed' && index === 0;
    if (
      from_step !== playbackCalibrationSteps[index] ||
      to_step !== playbackCalibrationSteps[index + 1] ||
      (expectProbe ? probe?.sample_count !== 3 : probe !== null) ||
      !nonnegative(growth_wall_ms) || growth_wall_ms === 0
    ) {
      throw new Error(
        'Playback intervals or calibration schedule differ from the protocol.',
      );
    }
    if (probe) {
      calibration +=
        calibrationSetupTimes(probe, { edge, reused: index > 0 }).wall;
      splitGpuMedians(probe, plan, limits);
      path = fastestDispatch(probe).path;
    }
    if (segment.path !== path) {
      throw new Error('Playback dispatch differs from the selected policy.');
    }
    growth += growth_wall_ms;
  }
  if (wall + 0.01 < growth + calibration) {
    throw new Error('Playback phase times exceed the total.');
  }
  return {
    wall,
    growth,
    calibration,
    identical: final.field_sha256 === directFinal,
    maxError: final.max_error_vs_direct,
  };
}

export function scoreEndToEndRun(run) {
  const { repeat, timing, grids, validation_limits: limits } = run;
  if (
    !Number.isInteger(repeat) || repeat < 1 || repeat > 6 ||
    !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.advance_batch_steps !== 64 || timing.probe_samples !== 3 ||
    timing.checkpoints?.join() !== playbackCalibrationSteps.join() ||
    grids?.map(({ grid_edge }) => grid_edge).join() !==
      endToEndGridOrder(repeat).join()
  ) throw new Error('Invalid matched-playback protocol.');
  return grids.map(({ grid_edge: edge, policies }) => {
    if (
      policies?.map(({ policy }) => policy).join() !==
        endToEndPolicyOrder(repeat, edge).join()
    ) {
      throw new Error('Unexpected playback policy order.');
    }
    const { seed_sha256: seed, final_field: direct } = policies.find((
      { policy },
    ) => policy === 'direct');
    if (
      !digest(seed) || !digest(direct?.field_sha256) ||
      direct.field_sha256 === seed
    ) {
      throw new Error('Direct playback must advance the seeded field.');
    }
    const timings = Object.fromEntries(
      policies.map((
        policy,
      ) => [
        policy.policy,
        scorePolicy(policy, edge, limits, seed, direct.field_sha256),
      ]),
    );
    return { edge, timings };
  });
}

function timingRange(values) {
  const sorted = values.sort((a, b) => a - b);
  const mid = (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
  return { min: sorted[0], median: mid, max: sorted.at(-1) };
}

export function summarizeEndToEndPlayback(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-end-to-end' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid matched-playback archive.');
  }
  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map(({ repeat }) => repeat).join() !== '1,2,3,4,5,6') {
      throw new Error('Expected six counterbalanced sessions.');
    }
    const cases = repeats.flatMap(scoreEndToEndRun);
    const grids = playbackGridOrder(1).map((edge) => {
      const matches = cases.filter((row) => row.edge === edge);
      return {
        edge,
        timings: Object.fromEntries(
          endToEndPolicies.map(([policy]) => [
            policy,
            Object.fromEntries(
              ['wall', 'growth', 'calibration'].map((
                phase,
              ) => [
                phase,
                timingRange(
                  matches.map(({ timings }) => timings[policy][phase]),
                ),
              ]),
            ),
          ]),
        ),
      };
    });
    const comparison = Object.fromEntries(['seed', 'retune'].map((policy) => {
      const paired = cases.map(({ timings }) => ({
        extra: timings[policy].wall - timings.direct.wall,
        fasterGrowth: timings[policy].growth < timings.direct.growth,
        identical: timings[policy].identical,
        maxError: timings[policy].maxError,
      }));
      return [policy, {
        extra: timingRange(paired.map(({ extra }) => extra)).median,
        faster: paired.filter(({ extra }) => extra < 0).length,
        fasterGrowth: paired.filter(({ fasterGrowth }) => fasterGrowth).length,
        identical: paired.filter(({ identical }) => identical).length,
        maxError: Math.max(...paired.map(({ maxError }) => maxError)),
      }];
    }));
    return { id, label, total: cases.length, grids, comparison };
  });
}
