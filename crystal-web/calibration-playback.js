import { calibrationSetupTimes } from './calibration-setup.js';
import { fastestDispatch } from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const edges = [26, 48, 63];
export const playbackCalibrationSteps = [0, 25, 96, 241];
const methods = ['direct', 'early', 'local'];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function playbackGridOrder(repeat) {
  const offset = repeat - 1;
  return edges.slice(offset).concat(edges.slice(0, offset));
}

export function playbackCalibrationPicks(
  probe,
  early = fastestDispatch(probe).path,
) {
  return { direct: 'direct', early, local: fastestDispatch(probe).path };
}

export function scorePlaybackRun(run) {
  const { repeat, timing, grids, validation_limits: limits } = run;
  if (
    ![1, 2, 3].includes(repeat) || !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 ||
    timing.pipeline_warmup_edge !== 12 ||
    timing.advance_batch_steps !== 64 || timing.local_samples !== 3 ||
    timing.reference_samples !== 11 ||
    grids?.map(({ grid_edge }) => grid_edge).join() !==
      playbackGridOrder(repeat).join()
  ) throw new Error('Invalid playback calibration protocol.');
  return grids.flatMap(({ grid_edge: edge, checkpoints }) => {
    if (
      checkpoints?.map(({ step }) => step).join() !==
        playbackCalibrationSteps.join()
    ) {
      throw new Error('Unexpected playback checkpoints.');
    }
    const plan = splitGrowthDispatch(edge);
    const early = fastestDispatch(checkpoints[0].probe).path;
    const seedWinner = fastestDispatch(checkpoints[0].reference).path;
    if (new Set(checkpoints.map(({ probe }) => probe.field_sha256)).size < 2) {
      throw new Error(`Expected playback growth at ${edge}³.`);
    }
    return checkpoints.map(
      (
        {
          step,
          probe,
          reference,
          predictions,
          solid_fraction: solid,
          source_after_sha256: source,
        },
      ) => {
        const fingerprint = probe.field_sha256;
        if (
          typeof fingerprint !== 'string' ||
          !/^[0-9a-f]{64}$/.test(fingerprint) ||
          fingerprint !== reference.field_sha256 || fingerprint !== source
        ) {
          throw new Error(
            `Expected identical paused input for both measurements at ${edge}³, step ${step}.`,
          );
        }
        if (
          probe.sample_count !== 3 || reference.sample_count !== 11 ||
          !nonnegative(solid) || solid > 1
        ) {
          throw new Error(
            `Invalid sample count or solid fraction at ${edge}³, step ${step}.`,
          );
        }
        for (const measurement of [probe, reference]) {
          calibrationSetupTimes(measurement, { edge, reused: true });
          splitGpuMedians(measurement, plan, limits);
        }
        const picks = playbackCalibrationPicks(probe, early);
        if (methods.some((method) => picks[method] !== predictions?.[method])) {
          throw new Error(
            'Playback prediction disagrees with its short probe.',
          );
        }
        const winner = fastestDispatch(reference);
        const best = winner.gpu_pass_ms;
        const scores = Object.fromEntries(methods.map((method) => {
          const { gpu_pass_ms: picked } = reference.rows.find(({ path }) =>
            path === picks[method]
          );
          return [method, {
            excess: picked.median / best.median - 1,
            separated: picked.min > best.max,
          }];
        }));
        return {
          edge,
          step,
          solid,
          winner: winner.path,
          referenceChanged: winner.path !== seedWinner,
          scores,
          wall: probe.probe_wall_ms,
        };
      },
    );
  });
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

function summarizeCases(cases) {
  return {
    total: cases.length,
    changed: cases.filter(({ referenceChanged }) => referenceChanged).length,
    methods: Object.fromEntries(methods.map((method) => {
      const scores = cases.map(({ scores }) => scores[method]);
      return [method, {
        hits: scores.filter(({ excess }) => excess === 0).length,
        worst: Math.max(...scores.map(({ excess }) => excess)),
        separated: scores.filter(({ separated }) => separated).length,
      }];
    })),
  };
}

export function summarizePlaybackCalibration(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-playback' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid playback calibration archive.');
  }
  return archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map(({ repeat }) => repeat).join() !== '1,2,3') {
      throw new Error('Expected three ordered sessions.');
    }
    const cases = repeats.flatMap(scorePlaybackRun);
    const later = cases.filter(({ step }) => step > 0);
    const grids = edges.map((edge) => ({
      edge,
      later: summarizeCases(later.filter((row) => row.edge === edge)),
      checkpoints: playbackCalibrationSteps.map((step) => {
        const matches = cases.filter((row) =>
          row.step === step && row.edge === edge
        );
        return {
          step,
          solid: median(matches.map((row) => row.solid)),
          wall: median(matches.map((row) => row.wall)),
          ...summarizeCases(matches),
        };
      }),
    }));
    return { id, label, grids, later: summarizeCases(later) };
  });
}
