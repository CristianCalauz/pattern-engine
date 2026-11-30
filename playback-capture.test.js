import {
  captureWindowMs,
  createPlaybackCapture,
  parsePlaybackCaptureFile,
  playbackCapturesMatch,
} from './crystal-web/playback-capture.js';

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
