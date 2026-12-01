import {
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './crystal-web/adaptive-growth.js';
import {
  captureSlicePlan,
  captureWindowMs,
  createPlaybackCapture,
  hasPlaybackGpuTimestamps,
  parsePlaybackCaptureFile,
  playbackCapturesMatch,
  playbackSlicePlan,
  playbackSliceProtocol,
} from './crystal-web/playback-capture.js';
import {
  playbackGateDecisions,
  sliceFrameWait,
} from './crystal-web/playback-frame-trace.js';

const settings = {
  measured_at: '2026-11-30T18:00:00Z',
  runtime: { adapter: 'First adapter', browser: 'Chrome' },
  workload: {
    experiment: 'halite',
    grid_edge: 160,
    start_step: 96,
    seed_layout: 'near',
    initial_dissolved_level: 0.64,
    rotation_degrees: 18,
  },
  growth_batch: 'adaptive',
  view: {
    mode: 'attachment',
    slice_percent: 0,
    viewport_px: [815, 460],
    camera: { yaw: 0.42, pitch: 0.44, distance: 2.48 },
  },
  chart: {
    renderer: 'resident',
    sample_interval_ms: 250,
    viewport_px: [815, 242],
    transport: false,
  },
};

Deno.test('GPU timestamp slots annotate only their recorded slice frames', () => {
  const origin = 10000;
  const capture = createPlaybackCapture(settings, origin, 'steady', {
    traceFrames: true,
    gpuTimestamps: true,
  });
  capture.trace.submit(origin + 1, origin + 2, 0, false)?.(origin + 3);
  for (
    const [slot, { scheduled_ms }] of capture.slicePlan.slice(0, 2).entries()
  ) {
    const at = origin + scheduled_ms;
    const input = capture.sliceInput(at);
    const complete = capture.trace.submit(at + 1, at + 2, 0, false, at, slot);
    input.submitted(at + 2);
    if (!slot) {
      input.complete(at + 10);
      complete(at + 10);
    }
  }
  const report = capture.report(new Float64Array([1.25, NaN]));
  const parsed = parsePlaybackCaptureFile(JSON.stringify(report));
  const [background, measured, unavailable] = parsed.frame_trace.frames;
  if (
    !hasPlaybackGpuTimestamps(parsed) || Object.hasOwn(background, 'gpu_ms') ||
    measured.gpu_ms !== 1.25 || unavailable.gpu_ms !== null ||
    unavailable.ready_ms !== null
  ) {
    throw new Error(
      'The timestamp slots did not stay attached to their slice frames',
    );
  }

  for (
    const change of [
      (trace) => {
        trace.gpu_timestamps = false;
      },
      (trace) => {
        trace.frames[0].gpu_ms = 1;
      },
      (trace) => {
        trace.frames[1].gpu_ms = -1;
      },
    ]
  ) {
    const invalid = structuredClone(report);
    change(invalid.frame_trace);
    try {
      parsePlaybackCaptureFile(JSON.stringify(invalid));
    } catch (error) {
      if (error.message.includes('frame trace')) continue;
      throw error;
    }
    throw new Error('Invalid frame timestamp metadata was accepted');
  }
});

Deno.test('playback capture exports exactly the completed work inside its six-second window', () => {
  const started = 30000;
  const capture = createPlaybackCapture(settings, started);
  capture.growth(started - 1, 8);
  capture.growth(started, 2);
  capture.growth(started + 20, 0);
  capture.growth(started + 60, 8);
  capture.chart(started + 70, 106);
  capture.growth(started + captureWindowMs, 8);
  capture.chart(started + captureWindowMs + 10, 114);
  const report = capture.report();
  if (
    report.window_ms !== 6000 || report.completed.last_growth_step !== 106 ||
    report.completed.growth_steps !== 10 ||
    report.completed.growth_batches !== 2 ||
    report.completed.chart_updates !== 1 ||
    report.rates.growth_steps_per_second !== 10 / 6 ||
    report.rates.growth_batches_per_second !== 2 / 6 ||
    report.rates.chart_updates_per_second !== 1 / 6 ||
    JSON.stringify(report.growth_batches) !==
      JSON.stringify([{ ready_ms: 0, steps: 2 }, { ready_ms: 60, steps: 8 }]) ||
    report.chart_updates[0].step !== 106
  ) {
    throw new Error('Window boundary or completion counts were incorrect');
  }
});

Deno.test('a capture without a live chart reports an unavailable chart rate', () => {
  const capture = createPlaybackCapture({
    ...settings,
    chart: { renderer: 'off', sample_interval_ms: null, viewport_px: null },
  }, 0);
  if (capture.report().rates.chart_updates_per_second !== null) {
    throw new Error('An inactive chart received an update rate');
  }
});

Deno.test('two captures can vary batch and live chart settings while holding the field and view fixed', () => {
  const differentChart = {
    ...settings,
    growth_batch: 2,
    chart: { ...settings.chart, renderer: 'readback', sample_interval_ms: 500 },
  };
  const differentField = {
    ...settings,
    workload: { ...settings.workload, seed_layout: 'wide' },
  };
  const differentSlice = {
    ...settings,
    view: { ...settings.view, slice_percent: 20 },
  };
  const differentViewport = {
    ...settings,
    chart: { ...settings.chart, viewport_px: [320, 220] },
  };
  if (
    !playbackCapturesMatch(settings, differentChart) ||
    playbackCapturesMatch(settings, differentField) ||
    playbackCapturesMatch(settings, differentSlice) ||
    playbackCapturesMatch(settings, differentViewport)
  ) {
    throw new Error('Capture comparison used a mismatched starting workload');
  }
});

function savedCapture(mode = 'resident') {
  const capture = createPlaybackCapture({
    ...settings,
    ...(mode === 'off' && {
      view: { ...settings.view, mode: 'surface', slice_percent: null },
      chart: {
        renderer: 'off',
        sample_interval_ms: null,
        viewport_px: null,
        transport: false,
      },
    }),
  }, 0);
  capture.growth(10, 2);
  capture.growth(20, 8);
  if (mode !== 'off') capture.chart(25, 106);
  return capture.report();
}

Deno.test('capture import accepts version 1 exports with and without live chart updates', () => {
  for (const file of [savedCapture(), savedCapture('off')]) {
    const imported = parsePlaybackCaptureFile(JSON.stringify(file));
    if (JSON.stringify(imported) !== JSON.stringify(file)) {
      throw new Error('The export changed after import');
    }
  }
});

Deno.test('capture import validates the recorded configuration', () => {
  const file = savedCapture();
  for (
    const changes of [
      { schema_version: 2 },
      { window_ms: 5000 },
      { runtime: { adapter: ' ', browser: 'Chrome' } },
      { workload: { ...file.workload, seed_layout: ['near'] } },
      {
        view: { ...file.view, camera: { ...file.view.camera, distance: null } },
      },
      { view: { ...file.view, viewport_px: [0, 242] } },
      { view: { ...file.view, slice_percent: 100 } },
      { chart: { ...file.chart, sample_interval_ms: 251 } },
      {
        chart: {
          ...file.chart,
          renderer: 'off',
          sample_interval_ms: null,
          viewport_px: null,
        },
      },
    ]
  ) {
    let accepted = true;
    try {
      parsePlaybackCaptureFile(JSON.stringify({ ...file, ...changes }));
    } catch {
      accepted = false;
    }
    if (accepted) throw new Error('Invalid capture configuration accepted');
  }
});

Deno.test('capture import validates samples and derives the reported counts and rates', () => {
  const file = savedCapture();
  for (
    const changes of [
      { growth_batch: 2 },
      { growth_batches: [{ ready_ms: 6000, steps: 8 }] },
      { growth_batches: [...file.growth_batches].reverse() },
      { chart_updates: [{ ready_ms: 25, step: 96 }] },
      { completed: { ...file.completed, last_growth_step: 97 } },
      { rates: { ...file.rates, growth_steps_per_second: 10 } },
    ]
  ) {
    let accepted = true;
    try {
      parsePlaybackCaptureFile(JSON.stringify({ ...file, ...changes }));
    } catch {
      accepted = false;
    }
    if (accepted) throw new Error('Invalid or inconsistent samples accepted');
  }
});

Deno.test('comparison ignores JSON key order, adapter identity, and the settings under test', () => {
  const original = savedCapture();
  const reordered = (object) =>
    Object.fromEntries(Object.entries(object).reverse());
  const local = {
    ...original,
    runtime: { adapter: 'Second adapter', browser: 'Another browser' },
    growth_batch: 8,
    workload: reordered(original.workload),
    view: {
      ...reordered(original.view),
      camera: reordered(original.view.camera),
    },
    chart: { ...original.chart, renderer: 'readback', sample_interval_ms: 500 },
  };
  if (
    !playbackCapturesMatch(original, local) ||
    playbackCapturesMatch(original, { ...local, window_ms: 5000 }) ||
    playbackCapturesMatch(original, {
      ...local,
      view: { ...local.view, viewport_px: [600, 350] },
    })
  ) {
    throw new Error(
      'Comparison failed to match the field and view consistently',
    );
  }
});

function sliceCapture() {
  const started = 10000;
  const capture = createPlaybackCapture(settings, started, 'steady');
  capture.sliceInput(started + 129);
  const first = capture.sliceInput(started + 130);
  capture.sliceInput(started + 296);
  first.complete(started + 200);
  first.submitted(started + 129);
  first.submitted(started + 270);
  first.complete(started + 269);
  first.complete(started + 305);
  first.complete(started + 320);
  const third = capture.sliceInput(started + 533);
  third.submitted(started + 540);
  third.complete(started + 545);
  const unfinished = capture.sliceInput(started + 724);
  unfinished.submitted(started + 5990);
  unfinished.complete(started + captureWindowMs);
  capture.sliceInput(started + captureWindowMs);
  return capture.report();
}

Deno.test('version 3 reports submission timings and retains both kinds of unfinished input', () => {
  const file = sliceCapture();
  const [first, second, third, fourth] = file.slice_inputs;
  const { requested, completed, median_ms, p95_ms } = file.slice_response;
  if (
    file.schema_version !== 3 || captureSlicePlan.length !== 30 ||
    first.slice_percent !== -59 || first.frame_submitted_ms !== 270 ||
    first.frame_ready_ms !== 305 ||
    second.frame_submitted_ms !== null || second.frame_ready_ms !== null ||
    third.frame_submitted_ms !== 540 || third.frame_ready_ms !== 545 ||
    fourth.frame_submitted_ms !== 5990 || fourth.frame_ready_ms !== null ||
    requested !== 4 || completed !== 2 ||
    median_ms !== 12 || p95_ms !== 175 ||
    JSON.stringify(parsePlaybackCaptureFile(JSON.stringify(file))) !==
      JSON.stringify(file)
  ) {
    throw new Error('Slice timings or unfinished samples changed');
  }
  const empty = createPlaybackCapture(settings, 0, 'steady').report();
  if (
    empty.slice_response.median_ms !== null ||
    empty.slice_response.p95_ms !== null
  ) {
    throw new Error(
      'A capture without completed slices received a latency estimate',
    );
  }
});

Deno.test('slice capture import validates the sequence, completion order, and computed latency', () => {
  const file = sliceCapture();
  const [first, second, third, fourth] = file.slice_inputs;
  const withFirst = (
    changes,
  ) => [{ ...first, ...changes }, second, third, fourth];
  for (
    const changes of [
      { slice_inputs: withFirst({ slice_percent: 13 }) },
      { slice_inputs: withFirst({ scheduled_ms: 120 }) },
      { slice_inputs: withFirst({ input_ms: 129 }) },
      { slice_inputs: withFirst({ frame_submitted_ms: 129 }) },
      { slice_inputs: withFirst({ frame_submitted_ms: null }) },
      { slice_inputs: withFirst({ frame_submitted_ms: undefined }) },
      {
        slice_inputs: withFirst({
          frame_submitted_ms: captureWindowMs,
          frame_ready_ms: null,
        }),
      },
      {
        slice_inputs: [first, second, {
          ...third,
          frame_submitted_ms: 542,
          frame_ready_ms: 541,
        }, fourth],
      },
      { slice_inputs: withFirst({ frame_ready_ms: 129 }) },
      { slice_inputs: withFirst({ frame_ready_ms: captureWindowMs }) },
      { slice_inputs: withFirst({ frame_ready_ms: 546 }) },
      { slice_response: { ...file.slice_response, p95_ms: 1 } },
      { ...savedCapture('off'), schema_version: 2 },
    ]
  ) {
    let accepted = true;
    try {
      parsePlaybackCaptureFile(JSON.stringify({ ...file, ...changes }));
    } catch {
      accepted = false;
    }
    if (accepted) throw new Error('Invalid slice capture accepted');
  }
});

Deno.test('playback comparison matches scripted captures and separates fixed-view runs', () => {
  const original = sliceCapture();
  const replay = { ...original, growth_batch: 2 };
  if (
    !playbackCapturesMatch(original, replay) ||
    playbackCapturesMatch(original, savedCapture())
  ) {
    throw new Error('Comparison used a different slice input protocol');
  }
});

Deno.test('version 2 captures still parse and compare with version 3 captures', () => {
  const timed = sliceCapture();
  const legacy = {
    ...timed,
    schema_version: 2,
    slice_inputs: timed.slice_inputs.map((
      { scheduled_ms, input_ms, slice_percent, frame_ready_ms },
    ) => ({ scheduled_ms, input_ms, slice_percent, frame_ready_ms })),
  };
  const imported = parsePlaybackCaptureFile(JSON.stringify(legacy));
  if (
    !playbackCapturesMatch(timed, imported) ||
    Object.hasOwn(imported.slice_inputs[0], 'frame_submitted_ms')
  ) {
    throw new Error(
      'Version 2 playback should match while retaining its original timing information',
    );
  }
});

function burstCapture() {
  const started = 5000;
  const capture = createPlaybackCapture(settings, started, 'burst');
  const inputs = capture.slicePlan.slice(0, 5).map(({ scheduled_ms }, index) =>
    capture.sliceInput(started + (index === 4 ? 5998 : scheduled_ms))
  );
  inputs[1].submitted(started + 150);
  inputs[1].complete(started + 200);
  inputs[3].submitted(started + 5995);
  inputs[3].complete(started + captureWindowMs);
  return capture.report();
}

Deno.test('burst captures keep the schedule and distinguish superseded and unfinished requests', () => {
  const burst = burstCapture();
  const plan = playbackSlicePlan('burst');
  const expected = {
    requested: 5,
    completed: 1,
    median_ms: 58,
    p95_ms: 58,
    planned: 72,
    submitted: 2,
    superseded: 2,
    unsubmitted_at_deadline: 1,
    submitted_without_completion: 1,
  };
  if (
    burst.schema_version !== 4 || burst.slice_protocol !== 'burst' ||
    plan.length !== 72 || plan[11].scheduled_ms !== 262 ||
    plan[12].scheduled_ms !== 1130 ||
    plan.at(-1).scheduled_ms !== 5262 ||
    JSON.stringify(burst.slice_response) !== JSON.stringify(expected) ||
    JSON.stringify(parsePlaybackCaptureFile(JSON.stringify(burst))) !==
      JSON.stringify(burst)
  ) {
    throw new Error('Burst schedule or outcome counts changed');
  }
});

Deno.test('burst imports reject a different plan and compare within the burst protocol', () => {
  const burst = burstCapture();
  for (
    const changes of [
      { slice_protocol: undefined },
      { slice_protocol: 'steady' },
      {
        slice_inputs: [
          { ...burst.slice_inputs[0], scheduled_ms: 131 },
          ...burst.slice_inputs.slice(1),
        ],
      },
      { slice_response: { ...burst.slice_response, superseded: 1 } },
      {
        slice_inputs: [...burst.slice_inputs.slice(0, 4), {
          ...burst.slice_inputs[4],
          input_ms: 178,
        }],
      },
    ]
  ) {
    let accepted = true;
    try {
      parsePlaybackCaptureFile(JSON.stringify({ ...burst, ...changes }));
    } catch {
      accepted = false;
    }
    if (accepted) throw new Error('Invalid burst capture accepted');
  }
  if (
    playbackCapturesMatch(burst, sliceCapture()) ||
    !playbackCapturesMatch(burst, { ...burst, growth_batch: 8 })
  ) {
    throw new Error('Burst comparison used the wrong input protocol');
  }
});

Deno.test('the burst-aware Adaptive preset can replay single-step growth', () => {
  const capture = createPlaybackCapture(
    { ...settings, growth_batch: 'adaptive-burst' },
    0,
    'burst',
  );
  capture.growth(14, 1);
  capture.growth(60, 8);
  const report = capture.report();
  const imported = parsePlaybackCaptureFile(JSON.stringify(report));
  if (
    imported.growth_batch !== 'adaptive-burst' ||
    imported.completed.growth_steps !== 9 ||
    !playbackCapturesMatch(imported, { ...imported, growth_batch: 'adaptive' })
  ) {
    throw new Error('Adaptive burst settings or completed batches changed');
  }
  let accepted = true;
  try {
    parsePlaybackCaptureFile(
      JSON.stringify({ ...report, growth_batch: 'adaptive' }),
    );
  } catch {
    accepted = false;
  }
  if (accepted) {
    throw new Error('Ordinary Adaptive accepted reserved one-step batches');
  }
  parsePlaybackCaptureFile(
    JSON.stringify({ ...report, growth_batch: 'adaptive-burst-1-40' }),
  );
  parsePlaybackCaptureFile(
    JSON.stringify({ ...report, growth_batch: 'adaptive-burst-frame-time' }),
  );
  const capped = createPlaybackCapture(
    { ...settings, growth_batch: 'adaptive-burst-2-40' },
    0,
    'burst',
  );
  capped.growth(150, 2);
  parsePlaybackCaptureFile(JSON.stringify(capped.report()));
  accepted = true;
  try {
    parsePlaybackCaptureFile(
      JSON.stringify({ ...report, growth_batch: 'adaptive-burst-2-80' }),
    );
  } catch {
    accepted = false;
  }
  if (accepted) throw new Error('Two-step burst cap accepted a one-step batch');
});

function tracedCapture(protocol) {
  const capture = createPlaybackCapture(settings, 10000, protocol, {
    traceFrames: true,
  });
  for (const time of [-1, 90, 115, 132, 150, 175, 192, 200, 205, 6000]) {
    capture.trace.animation(10000 + time);
  }
  const prior = capture.trace.submit(10095, 10112, 4, true);
  const input = capture.sliceInput(10130);
  prior(10180);
  capture.growth(10180, 4);
  const redraw = capture.trace.submit(10193, 10200, 0, false);
  input.submitted(10200);
  redraw(10250);
  input.complete(10250);
  capture.trace.submit(15990, 15998, 2, false)(16000);
  return capture.report();
}

Deno.test('traced steady and burst captures retain redraws and unfinished batches and compare with legacy captures', () => {
  for (const protocol of ['steady', 'burst']) {
    const report = tracedCapture(protocol);
    const parsed = parsePlaybackCaptureFile(JSON.stringify(report));
    const legacy = createPlaybackCapture(settings, 10000, protocol).report();
    const waiting = sliceFrameWait(parsed, parsed.slice_inputs[0]);
    if (
      parsed.schema_version !== 5 ||
      playbackSliceProtocol(parsed) !== protocol ||
      !playbackCapturesMatch(parsed, legacy) ||
      parsed.completed.growth_steps !== 4 ||
      parsed.frame_trace.frames[1].steps !== 0 ||
      parsed.frame_trace.frames[2].ready_ms !== null ||
      parsed.frame_trace.animation_ms.length !== 8 ||
      waiting.preparing !== 7 || waiting.submitted !== 50 ||
      waiting.betweenFrames !== 13 || waiting.animationCallbacks !== 4
    ) {
      throw new Error('Trace exposed the wrong frame, window, or wait phases');
    }
  }
});

Deno.test('traced imports reject mismatched slice frames, growth samples, and overlapping frames', () => {
  const file = tracedCapture('burst');
  const { frames, animation_ms: animation } = file.frame_trace;
  for (
    const trace of [
      { frames, animation_ms: [...animation, 120] },
      { frames: frames.slice(1), animation_ms: animation },
      {
        frames: [frames[0], { ...frames[1], start_ms: 179 }, frames[2]],
        animation_ms: animation,
      },
      {
        frames: [frames[0], { ...frames[1], submitted_ms: 201 }, frames[2]],
        animation_ms: animation,
      },
      {
        frames: [frames[0], frames[1], { ...frames[2], ready_ms: 6000 }],
        animation_ms: animation,
      },
    ]
  ) {
    try {
      parsePlaybackCaptureFile(JSON.stringify({ ...file, frame_trace: trace }));
    } catch (error) {
      if (!error.message.includes('frame trace')) throw error;
      continue;
    }
    throw new Error('Inconsistent frame trace accepted');
  }
});

Deno.test('growth-frame inputs require the requested work in their traced frame', () => {
  const capture = createPlaybackCapture(
    { ...settings, growth_batch: 4 },
    0,
    'growth',
  );
  if (capture.slicePlan.length !== 20 || capture.sliceInput(129)) {
    throw new Error('Growth-frame capture changed its planned sequence.');
  }
  for (const at of [150, 400]) {
    const { sampled_chart } = capture.nextSlice;
    const input = capture.sliceInput(at);
    const complete = capture.trace.submit(at, at + 1, 4, sampled_chart);
    input.submitted(at + 1);
    input.complete(at + 2);
    complete(at + 2);
    capture.growth(at + 2, 4);
  }
  const report = parsePlaybackCaptureFile(JSON.stringify(capture.report()));
  if (
    playbackSliceProtocol(report) !== 'growth' ||
    report.slice_response.completed !== 2 ||
    report.slice_inputs[0].sampled_chart ||
    !report.slice_inputs[1].sampled_chart
  ) {
    throw new Error('Saved targets lost their ordinary and chart frame work.');
  }
  for (
    const change of [
      (file) => {
        file.slice_inputs[1].sampled_chart = false;
      },
      (file) => {
        file.frame_trace.frames[1].sampled_chart = false;
      },
      (file) => {
        file.chart.renderer = 'readback';
      },
      (file) => {
        file.growth_batch = 'adaptive';
      },
    ]
  ) {
    const invalid = structuredClone(report);
    change(invalid);
    try {
      parsePlaybackCaptureFile(JSON.stringify(invalid));
    } catch (error) {
      if (
        error.message.includes('slice samples') ||
        error.message.includes('frame trace')
      ) continue;
      throw error;
    }
    throw new Error(
      'The capture accepted different work from its planned target.',
    );
  }
});

function gateTraceCapture(growthBatch = frameGatedBurstBatch) {
  const capture = createPlaybackCapture(
    { ...settings, growth_batch: growthBatch },
    10000,
    'burst',
    { traceFrames: true },
  );
  const ordinary = capture.trace.submit(10090, 10095, 2, false, 10089);
  ordinary(10120, true);
  capture.growth(10120, 2);
  const slice = capture.sliceInput(10130);
  const firstCap = capture.trace.submit(10160, 10162, 1, false, 10159);
  firstCap(10178, false);
  slice.submitted(10162);
  slice.complete(10178);
  capture.growth(10178, 1);
  const chart = capture.trace.submit(10181, 10184, 2, true, 10180);
  chart(10216, growthBatch === frameGatedBurstBatch);
  capture.growth(10216, 2);
  capture.trace.submit(10224, 10225, 1, false, 10220)(16000, false);
  return capture.report();
}

Deno.test('a gate trace identifies ordinary and chart evidence even for an unfinished cap', () => {
  const report = parsePlaybackCaptureFile(JSON.stringify(gateTraceCapture()));
  const [ordinary, chart] = playbackGateDecisions(report.frame_trace);
  if (
    report.schema_version !== 6 || ordinary.frame.gate_source !== 0 ||
    ordinary.source.sampled_chart ||
    chart.frame.gate_source !== 2 || !chart.source.sampled_chart ||
    chart.frame.ready_ms !== null
  ) {
    throw new Error('The trace lost one of the exact frame links');
  }
  const legacy = {
    ...report,
    schema_version: 5,
    frame_trace: {
      ...report.frame_trace,
      frames: report.frame_trace.frames.map((
        { start_ms, submitted_ms, ready_ms, steps, sampled_chart },
      ) => ({ start_ms, submitted_ms, ready_ms, steps, sampled_chart })),
    },
  };
  if (
    !playbackCapturesMatch(
      report,
      parsePlaybackCaptureFile(JSON.stringify(legacy)),
    )
  ) {
    throw new Error(
      'Version 5 gated traces should still compare without provenance',
    );
  }
});

Deno.test('ordinary-frame traces retain the prior ordinary source through slow chart work', () => {
  const report = parsePlaybackCaptureFile(
    JSON.stringify(gateTraceCapture(ordinaryFrameBurstBatch)),
  );
  const decisions = playbackGateDecisions(report.frame_trace);
  if (
    report.schema_version !== 6 ||
    report.frame_trace.frames[2].gate_evidence !== undefined ||
    decisions.length !== 2 ||
    decisions.some(({ frame, source }) =>
      frame.gate_source !== 0 || source.sampled_chart
    )
  ) {
    throw new Error(
      'The ordinary gate should preserve the earlier source for both caps',
    );
  }
  const wrongPolicy = {
    ...gateTraceCapture(),
    growth_batch: ordinaryFrameBurstBatch,
  };
  try {
    parsePlaybackCaptureFile(JSON.stringify(wrongPolicy));
  } catch (error) {
    if (!error.message.includes('frame trace')) throw error;
    return;
  }
  throw new Error('An ordinary-frame capture accepted chart evidence');
});

Deno.test('gate trace import tolerates rounding when rebasing a frame at the cutoff', () => {
  const capture = createPlaybackCapture(
    { ...settings, growth_batch: ordinaryFrameBurstBatch },
    40.3,
    'burst',
    { traceFrames: true },
  );
  capture.trace.submit(150.4, 151.4, 2, false, 150.3)(168.4, false);
  capture.growth(168.4, 2);
  const report = capture.report();
  const [frame] = report.frame_trace.frames;
  if (168.4 - 150.4 !== 18 || frame.ready_ms - frame.start_ms <= 18) {
    throw new Error('The fixture should cross 18 ms only after rebasing');
  }
  parsePlaybackCaptureFile(JSON.stringify(report));
});

Deno.test('gate trace import accepts sub-nanosecond animation clock rounding', () => {
  const report = gateTraceCapture();
  const cap = report.frame_trace.frames[1];
  cap.decision_ms = cap.start_ms + 1.1920929e-8;
  parsePlaybackCaptureFile(JSON.stringify(report));
});

Deno.test('a gate trace rejects missing, stale, and ineligible evidence', () => {
  const report = gateTraceCapture();
  const [first, firstCap, chart, lastCap] = report.frame_trace.frames;
  for (
    const frames of [
      [
        first,
        { ...firstCap, decision_ms: firstCap.start_ms + 0.1 },
        chart,
        lastCap,
      ],
      [first, firstCap, chart, { ...lastCap, gate_source: 0 }],
      [first, firstCap, chart, { ...lastCap, gate_source: null }],
      [first, firstCap, chart, {
        ...lastCap,
        decision_ms: 457,
        start_ms: 458,
        submitted_ms: 459,
      }],
      [first, firstCap, { ...chart, gate_evidence: undefined }, lastCap],
      [first, { ...firstCap, gate_evidence: true }, chart, lastCap],
    ]
  ) {
    try {
      parsePlaybackCaptureFile(
        JSON.stringify({
          ...report,
          frame_trace: { ...report.frame_trace, frames },
        }),
      );
    } catch (error) {
      if (!error.message.includes('frame trace')) throw error;
      continue;
    }
    throw new Error('Inconsistent gate evidence was accepted');
  }
});
