import {
  summarizePlaybackPhases,
  summarizePlaybackRuns,
} from './live-profile-metrics.js';

Deno.test('playback summary groups intervals and ignores unfinished cutaway frames', () => {
  const window = (interval, renderer, wait) => ({
    sample_interval_ms: interval,
    renderer,
    window_ms: 2000,
    chart_updates: [{ step: 4 }, { step: 6 }, { step: 8 }],
    frames: [{ steps: 2 }, { steps: 2 }, { steps: 0 }],
    cutaway_inputs: [
      { input_ms: 20, frame_ready_ms: 20 + wait, chart_update: true },
      { input_ms: 200, frame_ready_ms: 202, chart_update: false },
      { input_ms: 500, frame_ready_ms: null, chart_update: null },
    ],
  });
  const [fast, slow, resident] = summarizePlaybackRuns([
    window(125, 'readback', 25),
    window(500, 'readback', 30),
    window(125, 'resident', 50),
    window(125, 'readback', 45),
    window(125, 'readback', 35),
  ]);
  if (
    fast.windows !== 3 || fast.requested_inputs !== 9 ||
    fast.completed_inputs !== 6 ||
    fast.chart_frame_inputs !== 3 ||
    fast.chart_updates_per_second.median !== 1.5 ||
    fast.growth_steps_per_second.median !== 2 || fast.slice_p95_ms.min !== 25 ||
    fast.slice_p95_ms.median !== 35 || fast.slice_p95_ms.max !== 45 ||
    slow.sample_interval_ms !== 500 || slow.slice_p95_ms.median !== 30 ||
    resident.renderer !== 'resident' || resident.slice_p95_ms.median !== 50
  ) {
    throw new Error(
      'Unexpected playback summaries: ' +
        JSON.stringify([fast, slow, resident]),
    );
  }
});

Deno.test('a window with only unfinished inputs reports unavailable latency', () => {
  const [row] = summarizePlaybackRuns([{
    renderer: 'readback',
    window_ms: 1000,
    chart_updates: [],
    frames: [],
    cutaway_inputs: [{ input_ms: 10, frame_ready_ms: null }],
  }]);
  if (
    row.sample_interval_ms !== 250 || row.completed_inputs !== 0 ||
    row.slice_p50_ms !== null || row.slice_p95_ms !== null
  ) {
    throw new Error(
      'Unexpected summary for older window: ' + JSON.stringify(row),
    );
  }
});

Deno.test('playback groups equal intervals by growth batch and counts growth submissions', () => {
  const play = (growth_batch_steps, frames) => ({
    growth_batch_steps,
    sample_interval_ms: 250,
    renderer: 'resident',
    window_ms: 1000,
    chart_updates: [],
    frames: frames.map((steps) => ({ steps })),
    cutaway_inputs: [],
  });
  const [baseline, larger] = summarizePlaybackRuns([
    play(undefined, [0, 2, 2]),
    play(8, [8, 0, 8, 8]),
  ]);
  if (
    baseline.growth_batch_steps !== 2 ||
    baseline.growth_steps_per_second.median !== 4 ||
    baseline.growth_submissions_per_second.median !== 2 ||
    larger.growth_batch_steps !== 8 ||
    larger.growth_steps_per_second.median !== 24 ||
    larger.growth_submissions_per_second.median !== 3
  ) {
    throw new Error('Growth batches were combined or counted incorrectly.');
  }
});

Deno.test('phase summary compares window medians and preserves missing work', () => {
  const frame = (steps, chart, gpu, map = null) => ({
    steps,
    chart,
    gpu_pass_ms: gpu,
    started_ms: 10,
    ready_ms: 90,
    wasm_call_ms: 1,
    packed_map_ms: map,
  });
  const play = (renderer, frames) => ({
    growth_batch_steps: 8,
    sample_interval_ms: 250,
    renderer,
    frames,
  });
  const profile = { growth: 65, cutaway: 3, attachment: 2, transport: 1 };
  const [packed, resident] = summarizePlaybackPhases([
    play('readback', [
      frame(0, null, { cutaway: 2 }),
      frame(8, null, { cutaway: 3, growth: 64 }),
      frame(8, 'readback', profile, 80),
      frame(8, 'readback', { ...profile, attachment: 4 }, 82),
      frame(8, 'readback', { ...profile, attachment: 3 }, null),
    ]),
    play('resident', [
      frame(8, 'resident', { ...profile, chart_scale: 0.1, chart_draw: 0.4 }),
    ]),
    play('readback', [
      frame(8, 'readback', { ...profile, attachment: 8 }, 90),
    ]),
  ]);
  if (
    packed.windows !== 2 || packed.slice_only.frames !== 1 ||
    packed.slice_only.growth_ms !== null ||
    packed.growth.growth_ms.median !== 64 ||
    packed.chart_update.frames !== 4 ||
    packed.chart_update.profile_ms.median !== 4 ||
    packed.chart_update.profile_ms.max !== 9 ||
    packed.chart_update.packed_map_ms.min !== 80 ||
    packed.chart_update.packed_map_ms.max !== 90 ||
    packed.chart_update.chart_draw_ms !== null ||
    resident.slice_only.frames !== 0 ||
    resident.slice_only.completion_ms !== null ||
    resident.chart_update.chart_draw_ms.median !== 0.5 ||
    resident.chart_update.completion_ms.median !== 80
  ) {
    throw new Error(
      'Unexpected phase summary: ' + JSON.stringify([packed, resident]),
    );
  }
});

Deno.test('adaptive playback stays separate from fixed batches and counts its actual submissions', () => {
  const window = (frames) => ({
    renderer: 'resident',
    window_ms: 1000,
    frames: frames.map((steps) => ({ steps })),
    chart_updates: [],
    cutaway_inputs: [],
  });
  const [fixed, adaptive] = summarizePlaybackRuns([
    { ...window([2, 0, 2]), growth_batch_steps: 2 },
    {
      ...window([2, 4, 8, 0, 8]),
      growth_batch_steps: null,
      growth_batch_mode: 'adaptive',
    },
  ]);
  if (
    fixed.growth_steps_per_second.median !== 4 ||
    fixed.completed_batches !== undefined ||
    adaptive.growth_batch_steps !== null ||
    adaptive.growth_batch_mode !== 'adaptive' ||
    adaptive.completed_batches[2] !== 1 ||
    adaptive.completed_batches[4] !== 1 ||
    adaptive.completed_batches[8] !== 2 ||
    adaptive.growth_steps_per_second.median !== 22 ||
    adaptive.growth_submissions_per_second.median !== 4
  ) {
    throw new Error(
      'Adaptive batch counts were folded into the fixed playback summary',
    );
  }
});
