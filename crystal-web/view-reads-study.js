import {
  chamberPassWorkload,
  chamberPlaybackSizes,
  liveDispatchRepeats,
} from './live-dispatch.js';
import { earlyEmptySpaceWorkload } from './empty-space-early.js';

export const viewReadModes = ['nearest', 'trilinear'];
export const indexedViewReadModes = ['indexed'];
export const cameraBasisModes = ['camera-basis'];
export const vertexCameraModes = ['vertex-camera'];
export const shadingCornerModes = ['shading-corners'];
export const fixedShadingModes = [
  ...shadingCornerModes,
  'shading-corners-fixed',
];
export const refinementCacheModes = ['refinement-cache'];
export const viewReadSteps = [0, 96, 240];
export const viewReadWorkload = {
  ...chamberPassWorkload,
  viewport_px: chamberPlaybackSizes.at(-1).viewport_px,
  views: [
    ...earlyEmptySpaceWorkload.views.map((view) => ({ ...view, channel: 1 })),
    ...[0, 2, 3].map((channel) => ({
      camera: chamberPassWorkload.camera,
      slice: 0,
      channel,
    })),
  ],
};

export function viewReadCases(repeat, variants = viewReadModes) {
  const modes = repeat % 2 ? variants : variants.toReversed();
  const { views, viewport_px } = viewReadWorkload;
  return modes.map((mode, position) => ({
    mode,
    viewport_px,
    stages: viewReadSteps.map((_, index) => {
      const step =
        viewReadSteps[(index + repeat + position - 1) % viewReadSteps.length];
      return {
        step,
        order: Array.from({ length: 2 }, (_, pass) =>
          views.map((_, index) => {
            const view = (index + repeat + pass) % views.length;
            return { view, candidate_first: (pass + view + repeat) % 2 === 0 };
          })).flat(),
      };
    }),
  }));
}

export async function measureViewReads(
  { lab, recipe, workload, order, advance },
) {
  const { views, warmup_render_frames: warmup } = workload;
  const state = async () => {
    const snapshot = await lab.chamber_calibration_state();
    try {
      return snapshot.field_sha256();
    } finally {
      snapshot.free();
    }
  };
  const render = async ({ view: index, candidate_first }) => {
    const { camera: { yaw, pitch, distance }, slice, channel } = views[index];
    const sample = await lab.compare_empty_space_frame(
      yaw,
      pitch,
      distance,
      channel,
      slice / 100,
      candidate_first,
    );
    try {
      if (
        sample.rebuilt_blocks || sample.blocks_ms !== 0 ||
        sample.skip_total_ms !== sample.skip_render_ms
      ) {
        throw new Error(
          'A field-read comparison must contain only the two draw passes.',
        );
      }
      return {
        view: index,
        candidate_first,
        original_ms: sample.baseline_ms,
        candidate_ms: sample.skip_render_ms,
        changed_pixels: sample.changed_pixels,
        max_byte_error: sample.max_byte_error,
      };
    } finally {
      sample.free();
    }
  };
  const measurements = [];
  for (const { mode, viewport_px, stages } of order) {
    await lab.prepare_empty_space_comparison(...viewport_px, mode);
    for (const { step, order } of stages) {
      lab.reset(...recipe);
      await advance(step);
      const start_sha256 = await state();
      for (let index = 0; index < warmup; index++) await render(order[index]);
      const frames = [];
      for (const entry of order) frames.push(await render(entry));
      const end_sha256 = await state();
      measurements.push({ mode, step, start_sha256, end_sha256, frames });
    }
  }
  return { measurements };
}

const digest = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const positive = (ms) => Number.isFinite(ms) && ms > 0;
const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
};

export function scoreViewReads(run, modes = viewReadModes) {
  if (
    !liveDispatchRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(viewReadWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter
  ) {
    throw new Error('Invalid field-read benchmark protocol.');
  }
  const cases = viewReadCases(run.repeat, modes).flatMap(({ mode, stages }) =>
    stages.map((stage) => ({ mode, ...stage }))
  );
  if (run.measurements?.length !== cases.length) {
    throw new Error('Incomplete field-read experiment.');
  }
  const [width, height] = viewReadWorkload.viewport_px;
  const pixels = width * height;
  const fields = new Map();
  return Object.fromEntries(cases.map(({ mode, step, order }, index) => {
    const row = run.measurements[index];
    if (
      row.mode !== mode || row.step !== step || !digest(row.start_sha256) ||
      row.start_sha256 !== row.end_sha256 ||
      (fields.has(step) && fields.get(step) !== row.start_sha256) ||
      row.frames?.length !== order.length || row.frames.some((frame, index) =>
        frame.view !== order[index].view ||
        frame.candidate_first !== order[index].candidate_first ||
        !positive(frame.original_ms) || !positive(frame.candidate_ms) ||
        !Number.isInteger(frame.changed_pixels) || frame.changed_pixels < 0 ||
        frame.changed_pixels > pixels ||
        !Number.isInteger(frame.max_byte_error) || frame.max_byte_error < 0 ||
        frame.max_byte_error > 255 ||
        Boolean(frame.changed_pixels) !== Boolean(frame.max_byte_error)
      )
    ) {
      throw new Error(
        'Invalid field, pass order, or timings at ' + mode + ' step ' + step +
          '.',
      );
    }
    fields.set(step, row.start_sha256);
    return [mode + '/' + step, {
      original_ms: median(row.frames.map((frame) =>
        frame.original_ms
      )),
      candidate_ms: median(row.frames.map((frame) => frame.candidate_ms)),
      paired_ms: median(
        row.frames.map((frame) => frame.candidate_ms - frame.original_ms),
      ),
      changed_pixels: row.frames.reduce(
        (sum, frame) => sum + frame.changed_pixels,
        0,
      ),
      max_byte_error: Math.max(
        ...row.frames.map((frame) => frame.max_byte_error),
      ),
      compared_pixels: pixels * row.frames.length,
    }];
  }));
}

export function summarizeViewReads(archive) {
  const modes = archive?.modes ?? viewReadModes;
  if (
    archive?.format !== 'pattern-engine-view-reads' ||
    archive.schema_version !== 1 ||
    !archive.adapters?.length ||
    ![
      viewReadModes,
      indexedViewReadModes,
      cameraBasisModes,
      vertexCameraModes,
      shadingCornerModes,
      fixedShadingModes,
      refinementCacheModes,
    ]
      .some((expected) =>
        Array.isArray(modes) && modes.length === expected.length &&
        expected.every((mode, index) => modes[index] === mode)
      )
  ) throw new Error('Invalid field-read archive.');
  return archive.adapters.map(({ id, label, fields, repeats }) => {
    if (
      repeats?.length !== liveDispatchRepeats.length ||
      repeats.some((run, index) =>
        run.repeat !== liveDispatchRepeats[index] ||
        run.adapter !== label || run.measurements.some((row) =>
          row.start_sha256 !== fields[row.step]
        )
      )
    ) throw new Error('Incomplete field-read archive or unmatched fields.');
    return {
      id,
      label,
      sessions: repeats.map((run) => scoreViewReads(run, modes)),
    };
  });
}
