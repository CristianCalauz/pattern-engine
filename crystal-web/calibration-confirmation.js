import {
  calibrateDispatch,
  fastestDispatch,
  minimumProbeLead,
  predictedDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import {
  sampleBudgetPicks,
  scoreSampleBudgetRun,
} from './calibration-samples.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

const methods = [3, 11, 'confirmed'];

export function confirmationDecision(baseline, probe) {
  const first = calibrateDispatch([baseline, probe]);
  const requested = first.secondaryLead >= minimumProbeLead;
  if (requested !== Boolean(probe.confirmation)) {
    throw new Error(
      'Confirmation timing must match the first probe’s 5% gate.',
    );
  }
  const second = requested
    ? calibrateDispatch([baseline, { ...probe, rows: probe.confirmation.rows }])
    : null;
  const accepted = second !== null &&
    second.secondaryLead >= minimumProbeLead &&
    second.secondary === first.secondary;
  return {
    requested,
    accepted,
    choice: accepted ? first : { ...first, secondaryLead: 0 },
  };
}

export function confirmationPicks(baseline, blocks, edge) {
  const fixed = sampleBudgetPicks(baseline, blocks, edge);
  return blocks.map((block, i) => {
    const probe = block.find((entry) => entry.sample_count === 3);
    const { choice } = confirmationDecision(baseline, probe);
    return {
      ...fixed[i],
      confirmed: predictedDispatch(choice, edge, 'margin').margin_probe,
    };
  });
}

export function validateConfirmationProbe(baseline, probe, limits) {
  const { conditional_wall_ms: wall, confirmation } = probe;
  const extra = confirmation?.wall_ms ?? 0;
  if (
    !(confirmation === null ||
      Number.isFinite(confirmation?.wall_ms) && extra > 0) ||
    !Number.isFinite(wall) ||
    Math.abs(wall - probe.probe_wall_ms - extra) > 0.01
  ) {
    throw new Error(
      'Expected a measured confirmation duration and total request time.',
    );
  }
  if (confirmation) {
    splitGpuMedians(
      { ...probe, rows: confirmation.rows },
      splitGrowthDispatch(probe.grid_edge),
      limits,
    );
  }
  return { ...confirmationDecision(baseline, probe), wall, extra };
}

export function scoreConfirmationRun(run) {
  const { fingerprint, agreement, scores, times } = scoreSampleBudgetRun(run);
  const probes = run.blocks.map((block) =>
    validateConfirmationProbe(
      run.baseline,
      block.find((entry) => entry.sample_count === 3),
      run.validation_limits,
    )
  );
  let index = 0;
  for (const grid of run.held_out) {
    const best = fastestDispatch(grid).gpu_pass_ms.median;
    const predictions = confirmationPicks(
      run.baseline,
      run.blocks,
      grid.grid_edge,
    );
    for (const [block, { confirmed }] of predictions.entries()) {
      if (grid.predictions[block].confirmed !== confirmed) {
        throw new Error(
          'The held-out prediction disagrees with the confirmation gate.',
        );
      }
      scores[index++].confirmed = grid.rows.find(({ path }) =>
            path === confirmed
          ).gpu_pass_ms.median / best - 1;
    }
  }
  const [first, second] = probes.map(({ choice }) =>
    predictedDispatch(choice, sizeCalibrationEdges[1], 'margin').margin_probe
  );
  agreement.confirmed = first === second;
  return { fingerprint, agreement, scores, times, probes };
}

function median(values) {
  const sorted = values.sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function summarizeConfirmations(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-confirmation' ||
    archive.schema_version !== 1 || archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid confirmation archive.');
  }
  const fingerprints = new Set();
  const adapters = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4,5,6') {
      throw new Error('Expected six scheduled sessions.');
    }
    const runs = repeats.map(scoreConfirmationRun);
    for (const { fingerprint } of runs) fingerprints.add(fingerprint);
    const probes = runs.flatMap((run) => run.probes);
    const scores = runs.flatMap((run) => run.scores);
    const times = runs.flatMap(({ times, probes }) =>
      times.map((time, i) => ({
        3: time[3].wall,
        11: time[11].wall,
        confirmed: probes[i].wall,
      }))
    );
    const attempts = probes.filter(({ requested }) => requested);
    return {
      id,
      label,
      total: scores.length,
      sessions: runs.length,
      probes: probes.length,
      attempted: attempts.length,
      accepted: attempts.filter(({ accepted }) => accepted).length,
      extra: attempts.length
        ? median(attempts.map(({ extra }) => extra))
        : null,
      saved: median(times.map((time) => time[11] - time.confirmed)),
      summary: methods.map((method) => ({
        method,
        agreed: runs.filter(({ agreement }) => agreement[method]).length,
        hits: scores.filter((score) => score[method] === 0).length,
        worst: Math.max(...scores.map((score) => score[method])),
        wall: median(times.map((time) => time[method])),
      })),
    };
  });
  if (fingerprints.size !== 1) {
    throw new Error('The 33³ fixture differs across sessions.');
  }
  return adapters;
}
