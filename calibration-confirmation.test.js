import {
  confirmationDecision,
  confirmationPicks,
} from './crystal-web/calibration-confirmation.js';

const rows = (direct, tiled, split) =>
  [direct, tiled, split].map((median, i) => ({
    path: ['direct', 'tiled', 'split'][i],
    gpu_pass_ms: { median },
  }));

const baseline = { grid_edge: 65, rows: rows(20, 22, 23) };
const probe = (medians, repeat) => ({
  grid_edge: 33,
  sample_count: 3,
  rows: rows(...medians),
  confirmation: repeat ? { rows: rows(...repeat) } : null,
});

Deno.test('confirmation runs only at the 5% gate and requires the same challenger twice', () => {
  const skipped = confirmationDecision(baseline, probe([20, 19.1, 23]));
  const below = confirmationDecision(
    baseline,
    probe([20, 19, 23], [20, 19.1, 23]),
  );
  const different = confirmationDecision(
    baseline,
    probe([20, 19, 23], [20, 22, 18]),
  );
  const accepted = confirmationDecision(
    baseline,
    probe([20, 19, 23], [20, 19, 23]),
  );
  if (
    skipped.requested || skipped.accepted || !below.requested ||
    below.accepted ||
    different.accepted || !accepted.accepted ||
    accepted.choice.secondary !== 'tiled'
  ) {
    throw new Error(
      'Expected two qualifying wins by the same path before switching.',
    );
  }
  try {
    confirmationDecision(baseline, probe([20, 19, 23]));
  } catch (error) {
    if (error instanceof Error && error.message.includes('first probe')) return;
    throw error;
  }
  throw new Error('Expected the recorded timing to match the trigger.');
});

Deno.test('aligned target aliases stay separate from confirming the raw 33³ challenger', () => {
  const first = probe([20, 22, 18], [20, 18, 22]);
  const second = probe([20, 22, 18], [20, 22, 18]);
  const long = { grid_edge: 33, sample_count: 11, rows: rows(20, 22, 18) };
  const [rejected, accepted] = confirmationPicks(baseline, [[first, long], [
    long,
    second,
  ]], 48);
  if (
    rejected[3] !== 'tiled' || rejected[11] !== 'tiled' ||
    rejected.confirmed !== 'direct' ||
    accepted.confirmed !== 'tiled'
  ) {
    throw new Error(
      'Expected target aliases after the 33³ gate has been evaluated.',
    );
  }
});
