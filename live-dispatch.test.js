import {
  liveDispatchWorkload,
  scoreLiveDispatchRun,
} from './crystal-web/live-dispatch.js';
import { playbackSlicePlan } from './crystal-web/playback-capture.js';

function fixture() {
  return {
    repeat: 1,
    workload: liveDispatchWorkload,
    tiled_preparation_ms: 200,
    measurements: ['direct', 'tiled'].map((path) => ({
      path,
      start_sha256: 'aa'.repeat(32),
      inputs: playbackSlicePlan('burst').map((item) => ({
        ...item,
        input_ms: item.scheduled_ms,
      })),
      frames: [
        {
          started_ms: 149,
          submitted_ms: 150,
          ready_ms: 160,
          steps: 2,
          input: 1,
        },
        {
          started_ms: 180,
          submitted_ms: 182,
          ready_ms: 212,
          steps: 0,
          input: 4,
        },
        {
          started_ms: 5990,
          submitted_ms: 5991,
          ready_ms: 6002,
          steps: 2,
          input: null,
        },
      ],
      final_field: {
        step: 100,
        field_sha256: 'bb'.repeat(32),
        direct_reference_sha256: 'bb'.repeat(32),
        max_relative_inventory_drift: 0,
        max_error_vs_direct: 0,
      },
    })),
  };
}

Deno.test('rendered dispatch counts only in-window completion and verifies all submitted growth', () => {
  const { tiled } = scoreLiveDispatchRun(fixture());
  if (
    tiled.throughput !== 2 / 6 || tiled.inputs !== 2 || tiled.frames !== 2 ||
    tiled.frameP95 !== 30 || tiled.growthFrameP95 !== 10 ||
    tiled.sliceP95 !== 34
  ) {
    throw new Error(
      'Expected completed growth and slice timings from the window.',
    );
  }
});

Deno.test('rendered dispatch rejects a different field or a reference at the wrong step', () => {
  const corruptions = [
    (final) => final.step -= 2,
    (final) => final.direct_reference_sha256 = 'cc'.repeat(32),
  ];
  for (const corrupt of corruptions) {
    const run = fixture();
    corrupt(run.measurements[1].final_field);
    try {
      scoreLiveDispatchRun(run);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('direct field comparison')
      ) continue;
      throw error;
    }
    throw new Error(
      'Expected an exact direct comparison at the actual ending step.',
    );
  }
});
