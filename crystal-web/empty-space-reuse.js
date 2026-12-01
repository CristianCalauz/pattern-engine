import { accumulateReuse } from './calibration-reuse.js';
import {
  chamberPassSlices,
  chamberPassWorkload,
  chamberPlaybackSizes,
  liveDispatchRepeats,
} from './live-dispatch.js';

export const emptySpaceReuseWorkload = {
  ...chamberPassWorkload,
  start_step: 240,
};
export const emptySpaceReuseInputs = ['slice', 'orbit'];
export const emptySpaceReuseCount = chamberPassSlices.length;
const controlSteps = [
  'redraw',
  'advance-two',
  'render-two',
  'reset',
  'redraw-after-reset',
];

export function emptySpaceReuseCases(repeat) {
  const { camera, start_slice_percent: center } = emptySpaceReuseWorkload;
  const cases = chamberPlaybackSizes.flatMap(({ id, viewport_px }) =>
    emptySpaceReuseInputs.map((input) => ({
      condition: id + '/' + input,
      viewport_px,
      views: chamberPassSlices.map((slice, index) => {
        if (input === 'slice') return { slice, camera };
        const progress = index / (emptySpaceReuseCount - 1);
        return {
          slice: center,
          camera: {
            yaw: camera.yaw + (progress - 0.5) * 2.4,
            pitch: camera.pitch + 0.30 * Math.sin(progress * 2 * Math.PI),
            distance: camera.distance,
          },
        };
      }),
    }))
  );
  // Balance the first condition and the immediately preceding condition.
  return [0, 1, 3, 2].map((index) =>
    cases[(index + repeat - 1) % cases.length]
  );
}

export async function measureEmptySpaceReuse({
  lab,
  recipe,
  workload,
  order,
  repeat,
  advance,
  draw,
  compareFrame,
}) {
  const {
    start_step: step,
    camera,
    cut_mode: cut,
    start_slice_percent: center,
    warmup_render_frames: warmup,
    steps_per_growth_frame: batch,
  } = workload;
  const measurements = [];
  const compare = (view, skipFirst, reuse = true) =>
    compareFrame(
      lab,
      view.camera,
      cut,
      view.slice,
      skipFirst,
      reuse,
    );
  async function fingerprint() {
    const state = await lab.chamber_calibration_state();
    try {
      return state.field_sha256();
    } finally {
      state.free();
    }
  }

  for (const { condition, viewport_px, views } of order) {
    await lab.prepare_empty_space_comparison(...viewport_px);
    lab.reset(...recipe);
    await advance(step);
    for (let index = 0; index < warmup; index++) {
      await compare({ camera, slice: center }, index % 2 === 0, false);
    }
    // Keep the warmed pipelines and restore the same field to invalidate the map.
    lab.reset(...recipe);
    await advance(step);
    const field_sha256 = await fingerprint();
    const frames = [];
    for (const [index, view] of views.entries()) {
      frames.push(await compare(view, (index + repeat) % 2 === 0));
    }
    const final_sha256 = await fingerprint();
    measurements.push({
      condition,
      viewport_px,
      field_sha256,
      final_sha256,
      frames,
    });
  }

  const controls = [];
  const control = async (action, change) => {
    await change();
    controls.push({
      action,
      field_sha256: await fingerprint(),
      ...await compare({ camera, slice: center }, false),
    });
  };
  const render = (steps) => draw(steps, center, false, false);
  await control('redraw', () => render(0));
  await control('advance-two', () => advance(batch));
  await control('render-two', () => render(batch));
  await control(
    'reset',
    () => lab.reset(recipe[0], recipe[1] + 41, ...recipe.slice(2)),
  );
  await control('redraw-after-reset', () => render(0));
  return { measurements, controls };
}

const digest = (hash) =>
  typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);
const positive = (ms) => Number.isFinite(ms) && ms > 0;

function validFrame(frame, rebuilt) {
  return frame?.rebuilt_blocks === rebuilt &&
    positive(frame.baseline_ms) && positive(frame.skip_render_ms) &&
    (rebuilt
      ? positive(frame.blocks_ms) &&
        frame.skip_total_ms >= frame.skip_render_ms &&
        frame.skip_total_ms >= frame.blocks_ms && positive(frame.skip_total_ms)
      : frame.blocks_ms === 0 &&
        frame.skip_total_ms === frame.skip_render_ms) &&
    frame.changed_pixels === 0 && frame.max_byte_error === 0;
}

export function scoreEmptySpaceReuseRun(run) {
  if (
    !liveDispatchRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(emptySpaceReuseWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid paused redraw protocol.');
  }
  const cases = emptySpaceReuseCases(run.repeat);
  const field = run.measurements?.[0]?.field_sha256;
  if (
    !digest(field) || run.measurements?.length !== cases.length ||
    run.controls?.length !== controlSteps.length
  ) {
    throw new Error('Missing a paused field or comparison.');
  }
  for (const [index, frame] of run.controls.entries()) {
    const rebuilt = index >= 1 && index <= 3;
    const previous = run.controls[index - 1]?.field_sha256 ?? field;
    if (
      frame.action !== controlSteps[index] || !digest(frame.field_sha256) ||
      (frame.field_sha256 !== previous) !== rebuilt ||
      !validFrame(frame, rebuilt)
    ) {
      throw new Error('Invalid block-map reuse after ' + frame.action + '.');
    }
  }
  return Object.fromEntries(
    cases.map(({ condition, viewport_px, views }, index) => {
      const row = run.measurements[index];
      if (
        row.condition !== condition ||
        row.viewport_px?.join() !== viewport_px.join() ||
        row.field_sha256 !== field || row.final_sha256 !== field ||
        row.frames?.length !== views.length || row.frames.some((frame, index) =>
          !validFrame(frame, index === 0)
        )
      ) {
        throw new Error(
          'Invalid map lifetime or pixel comparison for ' + condition + '.',
        );
      }
      return [condition, {
        ...accumulateReuse(
          0,
          row.frames.map(({ baseline_ms, skip_total_ms }) => ({
            direct: baseline_ms,
            cached: skip_total_ms,
          })),
        ),
        blocks_ms: row.frames[0].blocks_ms,
        compared_pixels: viewport_px[0] * viewport_px[1] * row.frames.length,
      }];
    }),
  );
}

export function summarizeEmptySpaceReuse(archive) {
  if (
    archive?.format !== 'pattern-engine-paused-empty-space' ||
    archive.schema_version !== 1 ||
    archive.repeats?.length !== liveDispatchRepeats.length ||
    archive.repeats.some((run, index) =>
      run.repeat !== liveDispatchRepeats[index] ||
      run.adapter !== archive.adapter ||
      run.measurements?.[0]?.field_sha256 !== archive.field_sha256
    )
  ) {
    throw new Error('Invalid paused block-map archive.');
  }
  return archive.repeats.map(scoreEmptySpaceReuseRun);
}
