import {
  chamberPassWorkload,
  chamberPlaybackSizes,
  liveDispatchRepeats,
} from './live-dispatch.js';

export const earlyEmptySpaceSteps = [0, 8, 16, 24, 40, 56, 72, 96];
const { camera } = chamberPassWorkload;
export const earlyEmptySpaceWorkload = {
  ...chamberPassWorkload,
  viewport_px: chamberPlaybackSizes.at(-1).viewport_px,
  checkpoints: earlyEmptySpaceSteps,
  views: [
    ...[-70, -35, 0, 50, 80].map((slice) => ({ slice, camera })),
    { slice: 50, camera: { ...camera, yaw: -0.8, pitch: 0.20 } },
    { slice: 50, camera: { ...camera, yaw: 1.3, pitch: 0.72 } },
    { slice: -50, camera: { ...camera, yaw: 0.8, pitch: -0.20 } },
  ],
};

export function earlyEmptySpaceCases(repeat) {
  const { viewport_px, views, checkpoints } = earlyEmptySpaceWorkload;
  return [0, 7, 1, 6, 2, 5, 3, 4].map((position, stage) => ({
    step: checkpoints[(position + 2 * (repeat - 1)) % checkpoints.length],
    viewport_px,
    order: Array.from({ length: 4 }, (_, pass) =>
      views.map((_, index) => {
        const view = (index + pass + repeat + stage) % views.length;
        return { view, skip_first: (pass + view + repeat) % 2 === 0 };
      })).flat(),
  }));
}

export async function measureEarlyEmptySpace({
  lab,
  recipe,
  workload,
  order,
  compareFrame,
  advance,
}) {
  const { views, cut_mode: cut, warmup_render_frames: warmup } = workload;
  const compare = ({ view, skip_first }) =>
    compareFrame(lab, views[view].camera, cut, views[view].slice, skip_first);
  const field = async () => {
    const state = await lab.chamber_calibration_state();
    try {
      return {
        sha256: state.field_sha256(),
        solid_fraction: state.solid_fraction,
      };
    } finally {
      state.free();
    }
  };
  await lab.prepare_empty_space_comparison(...workload.viewport_px);
  const measurements = [];
  for (const { step, order: samples } of order) {
    lab.reset(...recipe);
    await advance(step);
    const start = await field();
    for (let index = 0; index < warmup; index++) await compare(samples[index]);
    const frames = [];
    for (const entry of samples) {
      frames.push({ ...entry, ...await compare(entry) });
    }
    const end = await field();
    measurements.push({ step, start, end, frames });
  }
  return { measurements };
}

const positive = (ms) => Number.isFinite(ms) && ms > 0;
const digest = (sha) => typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha);

export function scoreEarlyEmptySpace(run) {
  if (
    !liveDispatchRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(earlyEmptySpaceWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid early-stage sweep protocol.');
  }
  const cases = earlyEmptySpaceCases(run.repeat);
  if (run.measurements?.length !== cases.length) {
    throw new Error('Incomplete early-stage sweep.');
  }
  return Object.fromEntries(cases.map(({ step, order }, index) => {
    const row = run.measurements[index];
    if (
      row?.step !== step || !digest(row.start?.sha256) ||
      row.start.sha256 !== row.end?.sha256 ||
      !positive(row.start.solid_fraction) || row.start.solid_fraction > 1 ||
      row.start.solid_fraction !== row.end.solid_fraction ||
      row.frames?.length !== order.length || row.frames.some((frame, index) =>
        frame.view !== order[index].view ||
        frame.skip_first !== order[index].skip_first ||
        ![
          frame.baseline_ms,
          frame.blocks_ms,
          frame.skip_total_ms,
          frame.skip_render_ms,
        ].every(positive) ||
        frame.skip_total_ms < frame.skip_render_ms ||
        frame.skip_total_ms < frame.blocks_ms ||
        frame.changed_pixels !== 0 || frame.max_byte_error !== 0
      )
    ) {
      throw new Error(
        'Invalid early-stage field, pass order, timing or pixels at step ' +
          step + '.',
      );
    }
    return [
      step,
      earlyEmptySpaceWorkload.views.map((_, view) =>
        median(
          row.frames.filter((frame) =>
            frame.view === view
          ).map((frame) => frame.skip_total_ms - frame.baseline_ms),
        )
      ),
    ];
  }));
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function summarizeEarlyEmptySpace(archive) {
  if (
    archive?.format !== 'pattern-engine-early-empty-space' ||
    archive.schema_version !== 1 ||
    archive.repeats?.length !== liveDispatchRepeats.length ||
    archive.repeats.some((run, index) =>
      run.repeat !== liveDispatchRepeats[index] ||
      run.adapter !== archive.adapter ||
      run.measurements.some(({ step, start }) =>
        start.sha256 !== archive.fields?.[step]
      )
    )
  ) {
    throw new Error('Invalid early-stage archive.');
  }
  const sessions = archive.repeats.map(scoreEarlyEmptySpace);
  return earlyEmptySpaceSteps.map((step) => {
    const matches = earlyEmptySpaceWorkload.views.map((_, index) => {
      const changes = sessions.map((run) => run[step][index]);
      return {
        median: median(changes),
        min: Math.min(...changes),
        max: Math.max(...changes),
      };
    });
    return { step, views: matches };
  });
}
