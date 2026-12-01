import {
  targetCalibrationPicks,
  targetGridOrder,
  targetPayback,
} from './crystal-web/calibration-target.js';

const rows = (direct, tiled, split) =>
  [direct, tiled, split].map((median, index) => ({
    path: ['direct', 'tiled', 'split'][index],
    gpu_pass_ms: { median },
  }));

Deno.test('target calibration preserves the transfer cutoff and aligned aliases', () => {
  const baseline = { grid_edge: 65, rows: rows(20, 22, 23) };
  const secondary = {
    grid_edge: 33,
    rows: rows(20, 22, 18),
    confirmation: { rows: rows(20, 18, 22) },
  };
  const aligned = targetCalibrationPicks(baseline, secondary, {
    grid_edge: 48,
    rows: rows(1, 2, 0.9),
  });
  const cutoff = targetCalibrationPicks(baseline, secondary, {
    grid_edge: 49,
    rows: rows(3, 1, 2),
  });
  if (
    aligned.local !== 'direct' || aligned.margin !== 'tiled' ||
    aligned.confirmed !== 'direct' || cutoff.margin !== 'direct' ||
    cutoff.confirmed !== 'direct' || cutoff.local !== 'tiled'
  ) {
    throw new Error(
      'Target ranking and transfer alias handling must stay independent.',
    );
  }
  if (
    new Set([1, 2, 3, 4].map((repeat) => targetGridOrder(repeat)[0])).size !== 4
  ) {
    throw new Error('Expected four different target order rotations.');
  }
});

Deno.test('payback counts complete 24-step passes and tracks observed range overlap', () => {
  const local = { min: 0.75, median: 1, max: 1.125 };
  const clear = targetPayback(100.1, 24, local, {
    min: 1.25,
    median: 1.5,
    max: 2,
  });
  const noisy = targetPayback(100.1, 24, local, {
    min: 1,
    median: 1.25,
    max: 1.5,
  });
  const same = targetPayback(100.1, 24, local, local);
  const slower = targetPayback(100.1, 24, local, {
    min: 0.5,
    median: 0.75,
    max: 1,
  });
  if (
    clear.steps !== 201 * 24 || !clear.separated || noisy.steps !== 401 * 24 ||
    noisy.separated || same.steps !== null || slower.steps !== null ||
    slower.savedMs !== -0.25
  ) {
    throw new Error(
      'Expected payback only for positive savings, with range separation recorded independently.',
    );
  }
});
