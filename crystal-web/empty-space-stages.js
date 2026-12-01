import { chamberPassWorkload, chamberPlaybackSizes } from './live-dispatch.js';

export const emptySpaceStageRepeats = [1, 2, 3, 4, 5, 6];
export const emptySpaceStages = [0, 96, 240];
const { camera } = chamberPassWorkload;

export const emptySpaceStageWorkload = {
  ...chamberPassWorkload,
  stage_steps: emptySpaceStages,
  viewport_px: chamberPlaybackSizes.at(-1).viewport_px,
  views: [
    { slice: -50, camera },
    { slice: 50, camera },
    { slice: 50, camera: { ...camera, yaw: -1.1, pitch: 0.38 } },
    { slice: 50, camera: { ...camera, yaw: 1.3, pitch: 0.72 } },
  ],
};

export function emptySpaceStageCases(repeat) {
  const stageOrders = [
    [0, 1, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
    [0, 2, 1],
    [1, 0, 2],
  ];
  return stageOrders[repeat - 1].map((stageIndex, position) => ({
    step: emptySpaceStages[stageIndex],
    viewport_px: emptySpaceStageWorkload.viewport_px,
    pairs: balancedPairs(emptySpaceStageWorkload.views, repeat, position),
  }));
}

function balancedPairs(views, repeat, index) {
  return Array.from({ length: 8 }, (_, position) => {
    const bits = (position + repeat - 1 + index) % 8;
    return {
      fresh_first: Boolean(bits & 4),
      fresh_skip_first: Boolean(bits & 2),
      reused_skip_first: Boolean(bits & 1),
    };
  }).flatMap((pair, position) =>
    views.map((_, index) => ({
      ...pair,
      view: (index + position + repeat - 1) % views.length,
    }))
  );
}

export async function measureEmptySpaceStages(
  { lab, recipe, workload, order, compareFrame, advance },
) {
  const { views, cut_mode: cut, warmup_render_frames: warmup } = workload;
  const compare = (view, skipFirst, reuse) =>
    compareFrame(lab, view.camera, cut, view.slice, skipFirst, reuse);
  const measurements = [];
  await lab.prepare_empty_space_comparison(...workload.viewport_px);

  async function fieldState() {
    const state = await lab.chamber_calibration_state();
    try {
      return {
        sha256: state.field_sha256(),
        solid_fraction: state.solid_fraction,
      };
    } finally {
      state.free();
    }
  }

  for (const { step, pairs } of order) {
    lab.reset(...recipe);
    await advance(step);
    const start = await fieldState();
    for (let index = 0; index < warmup; index++) {
      await compare(
        views[index % views.length],
        index % 2 === 0,
        index % 2 === 1,
      );
    }
    const samples = [];
    for (const order of pairs) {
      const {
        view,
        fresh_first: freshFirst,
        fresh_skip_first: freshSkip,
        reused_skip_first: reusedSkip,
      } = order;
      let fresh;
      let reused;
      if (freshFirst) {
        fresh = await compare(views[view], freshSkip, false);
        reused = await compare(views[view], reusedSkip, true);
      } else {
        reused = await compare(views[view], reusedSkip, true);
        fresh = await compare(views[view], freshSkip, false);
      }
      samples.push({ order, fresh, reused });
    }
    const end = await fieldState();
    measurements.push({ step, start, end, samples });
  }
  return { measurements };
}

const positive = (ms) => Number.isFinite(ms) && ms > 0;
const digest = (sha256) =>
  typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256);
const matchesPixels = (frame) =>
  frame.changed_pixels === 0 && frame.max_byte_error === 0;

export function scoreEmptySpaceStages(run) {
  if (
    !emptySpaceStageRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(emptySpaceStageWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid fixed-field stage protocol.');
  }
  const stages = emptySpaceStageCases(run.repeat);
  if (run.measurements?.length !== stages.length) {
    throw new Error('Missing fixed growth stage.');
  }
  const fields = run.measurements.map(({ start }) => start?.sha256);
  if (new Set(fields).size !== stages.length || !fields.every(digest)) {
    throw new Error('Expected different chamber fields at each growth stage.');
  }
  return Object.fromEntries(stages.map(({ step, pairs }, index) => {
    const row = run.measurements[index];
    if (
      row.step !== step || row.end?.sha256 !== row.start.sha256 ||
      row.end.solid_fraction !== row.start.solid_fraction ||
      !positive(row.start.solid_fraction) || row.start.solid_fraction > 1 ||
      row.samples?.length !== pairs.length
    ) {
      throw new Error(
        'The field changed or a fixed-field sample is missing at step ' + step +
          '.',
      );
    }
    const samples = row.samples.map(({ order, fresh, reused }, index) => {
      if (
        JSON.stringify(order) !== JSON.stringify(pairs[index]) ||
        ![fresh, reused].every((frame) =>
          frame && positive(frame.baseline_ms) &&
          positive(frame.skip_render_ms) && matchesPixels(frame)
        ) || !positive(fresh.blocks_ms) || !positive(fresh.skip_total_ms) ||
        fresh.skip_total_ms < fresh.blocks_ms ||
        fresh.skip_total_ms < fresh.skip_render_ms ||
        reused.rebuilt_blocks !== false || reused.blocks_ms !== 0 ||
        reused.skip_total_ms !== reused.skip_render_ms
      ) {
        throw new Error(
          'The timing, pixels, or pass order did not match at step ' + step +
            '.',
        );
      }
      return { order, fresh, reused };
    });
    return [step, { solid_fraction: row.start.solid_fraction, samples }];
  }));
}

export function summarizeEmptySpaceStages(archive) {
  if (
    archive?.format !== 'pattern-engine-empty-space-stages' ||
    archive.schema_version !== 1 ||
    archive.repeats?.length !== emptySpaceStageRepeats.length ||
    archive.repeats.some((run, index) =>
      run.repeat !== emptySpaceStageRepeats[index] ||
      run.adapter !== archive.adapter ||
      run.measurements.some(({ step, start }) =>
        archive.fields?.[step] !== start.sha256
      )
    )
  ) {
    throw new Error('Invalid fixed-field archive.');
  }
  return archive.repeats.map(scoreEmptySpaceStages);
}

export function stageDrawTimings({ samples }, position = 'all') {
  const skipFirst = position === 'skip-first';
  const matched = position === 'all'
    ? samples
    : samples.filter(({ order }) =>
      order.fresh_skip_first === skipFirst &&
      order.reused_skip_first === skipFirst
    );
  const median = (values) => {
    const sorted = values.toSorted((a, b) => a - b);
    return (sorted[Math.floor((sorted.length - 1) / 2)] +
      sorted[Math.floor(sorted.length / 2)]) / 2;
  };
  return {
    original_ms: median(
      matched.flatMap((
        { fresh, reused },
      ) => [fresh.baseline_ms, reused.baseline_ms]),
    ),
    fresh_ms: median(matched.map(({ fresh }) => fresh.skip_render_ms)),
    reused_ms: median(matched.map(({ reused }) => reused.skip_render_ms)),
    build_draw_ms: median(matched.map(({ fresh }) => fresh.skip_total_ms)),
    build_draw_change_ms: median(
      matched.map(({ fresh }) => fresh.skip_total_ms - fresh.baseline_ms),
    ),
    fresh_change_ms: median(
      matched.map(({ fresh }) => fresh.skip_render_ms - fresh.baseline_ms),
    ),
    reuse_change_ms: median(
      matched.map(({ reused }) => reused.skip_render_ms - reused.baseline_ms),
    ),
    fresh_minus_reuse_ms: median(
      matched.map(({ fresh, reused }) =>
        fresh.skip_render_ms - reused.skip_render_ms
      ),
    ),
    original_pair_change_ms: median(
      matched.map(({ fresh, reused }) =>
        fresh.baseline_ms - reused.baseline_ms
      ),
    ),
    build_ms: median(matched.map(({ fresh }) => fresh.blocks_ms)),
  };
}
