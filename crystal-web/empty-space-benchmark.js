import {
  chamberPassSlices,
  chamberPassWorkload,
  chamberPlaybackSizes,
  liveDispatchRepeats,
} from './live-dispatch.js';

export const emptySpaceCases = (repeat) =>
  repeat % 2 === 1 ? chamberPlaybackSizes : chamberPlaybackSizes.toReversed();

export async function compareEmptySpaceFrame(
  lab,
  { yaw, pitch, distance },
  channel,
  slice,
  skipFirst,
  reuse = false,
) {
  const sample = await lab.compare_empty_space_frame(
    yaw,
    pitch,
    distance,
    channel,
    slice / 100,
    skipFirst,
    reuse,
  );
  try {
    return {
      baseline_ms: sample.baseline_ms,
      blocks_ms: sample.blocks_ms,
      skip_render_ms: sample.skip_render_ms,
      skip_total_ms: sample.skip_total_ms,
      changed_pixels: sample.changed_pixels,
      max_byte_error: sample.max_byte_error,
      ...(reuse && { rebuilt_blocks: sample.rebuilt_blocks }),
    };
  } finally {
    sample.free();
  }
}

export async function measureEmptySpace({
  lab,
  recipe,
  workload,
  slices,
  order: sizes,
  repeat,
  advance,
  compareFrame,
}) {
  const {
    start_step: startStep,
    steps_per_growth_frame: batch,
    warmup_render_frames: warmup,
    start_slice_percent: startSlice,
    cut_mode: cut,
    camera,
  } = workload;
  const measurements = [];

  const compare = (camera, channel, slice, skipFirst) =>
    compareFrame(lab, camera, channel, slice, skipFirst);

  for (const { id, viewport_px } of sizes) {
    await lab.prepare_empty_space_comparison(...viewport_px);
    lab.reset(...recipe);
    await advance(startStep);
    const start = await lab.chamber_calibration_state();
    const start_sha256 = start.field_sha256();
    start.free();
    for (let frame = 0; frame < warmup; frame++) {
      await compare(camera, cut, startSlice, frame % 2 === 1);
    }
    const frames = [];
    for (const [index, slice] of slices.entries()) {
      await advance(batch);
      frames.push(
        await compare(camera, cut, slice, (index + repeat) % 2 === 0),
      );
    }

    // Check surface mode, other cut channels, and rays approaching from the other side.
    const controls = [];
    for (
      const [channel, slice, yaw, pitch] of [
        [0, 0, 1.55, 0.29],
        [1, 80, -2.2, -0.36],
        [2, 0, 3.0, 0.38],
        [3, -80, -0.76, -0.55],
      ]
    ) {
      const orbit = { yaw, pitch, distance: camera.distance };
      controls.push({
        channel,
        slice,
        camera: orbit,
        ...await compare(orbit, channel, slice, false),
      });
    }
    const final = await lab.chamber_calibration_state();
    try {
      measurements.push({
        id,
        viewport_px,
        start_sha256,
        final_field: {
          step: startStep + slices.length * batch,
          field_sha256: final.field_sha256(),
          max_relative_inventory_drift: final.max_inventory_drift,
        },
        frames,
        controls,
      });
    } finally {
      final.free();
    }
  }
  return { measurements };
}

const timingKeys = [
  'baseline_ms',
  'blocks_ms',
  'skip_render_ms',
  'skip_total_ms',
];
const digest = (hash) =>
  typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash);

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] +
    sorted[Math.floor(sorted.length / 2)]) / 2;
}

export function scoreEmptySpaceRun(run) {
  const endStep = chamberPassWorkload.start_step +
    chamberPassSlices.length * chamberPassWorkload.steps_per_growth_frame;
  if (
    !liveDispatchRepeats.includes(run.repeat) ||
    JSON.stringify(run.workload) !== JSON.stringify(chamberPassWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter ||
    run.slices_percent?.join() !== chamberPassSlices.join() ||
    run.measurements?.length !== chamberPlaybackSizes.length
  ) {
    throw new Error('The empty-space timing sweep is incomplete.');
  }
  const start = run.measurements[0]?.start_sha256;
  const end = run.measurements[0]?.final_field?.field_sha256;
  if (!digest(start) || !digest(end) || start === end) {
    throw new Error('Missing or unchanged chamber field.');
  }
  return Object.fromEntries(
    emptySpaceCases(run.repeat).map(({ id, viewport_px }, index) => {
      const {
        id: size,
        viewport_px: pixels,
        frames,
        controls,
        start_sha256,
        final_field,
      } = run.measurements[index];
      const pixelCount = viewport_px[0] * viewport_px[1];
      const valid = (frame) =>
        timingKeys.every((key) =>
          Number.isFinite(frame[key]) && frame[key] > 0
        ) &&
        frame.skip_total_ms >= frame.skip_render_ms &&
        frame.skip_total_ms >= frame.blocks_ms &&
        Number.isInteger(frame.changed_pixels) && frame.changed_pixels >= 0 &&
        frame.changed_pixels <= pixelCount &&
        Number.isInteger(frame.max_byte_error) && frame.max_byte_error >= 0 &&
        frame.max_byte_error <= 255 &&
        Boolean(frame.changed_pixels) === Boolean(frame.max_byte_error);
      if (
        id !== size || pixels?.join() !== viewport_px.join() ||
        start_sha256 !== start ||
        final_field?.step !== endStep || final_field.field_sha256 !== end ||
        !Number.isFinite(final_field.max_relative_inventory_drift) ||
        final_field.max_relative_inventory_drift < 0 ||
        final_field.max_relative_inventory_drift > 2e-6 ||
        frames?.length !== chamberPassSlices.length || controls?.length !== 4 ||
        controls.some((row, channel) => row.channel !== channel) ||
        ![...frames, ...controls].every(valid)
      ) {
        throw new Error(
          'Invalid empty-space timings or field comparison for ' + id + '.',
        );
      }

      const checked = [...frames, ...controls];
      return [id, {
        ...Object.fromEntries(
          timingKeys.map((key) => [
            key,
            median(frames.map((frame) => frame[key])),
          ]),
        ),
        paired_ms: median(
          frames.map(({ skip_total_ms, baseline_ms }) =>
            skip_total_ms - baseline_ms
          ),
        ),
        changed_pixels: checked.reduce(
          (sum, frame) => sum + frame.changed_pixels,
          0,
        ),
        max_byte_error: Math.max(
          ...checked.map((frame) => frame.max_byte_error),
        ),
        compared_pixels: checked.length * pixelCount,
      }];
    }),
  );
}

export function summarizeEmptySpaceStudy(archive) {
  if (
    archive?.format !== 'pattern-engine-empty-space-comparison' ||
    archive.schema_version !== 1 || !archive.adapters?.length
  ) throw new Error('Invalid empty-space archive.');
  return archive.adapters.map(({ id, label, repeats }) => {
    if (
      repeats?.length !== liveDispatchRepeats.length ||
      repeats.some((run, index) =>
        run.repeat !== liveDispatchRepeats[index] || run.adapter !== label
      )
    ) throw new Error('Expected four empty-space repeats per adapter.');
    const sessions = repeats.map(scoreEmptySpaceRun);
    const fieldKeys = repeats.map(({ measurements: [row] }) =>
      row.start_sha256 + row.final_field.field_sha256
    );
    if (new Set(fieldKeys).size !== 1) {
      throw new Error('The empty-space repeats used different fields.');
    }
    return { id, label, sessions };
  });
}
