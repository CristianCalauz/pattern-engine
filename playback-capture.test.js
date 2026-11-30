import {
  captureWindowMs,
  createPlaybackCapture,
  playbackCapturesMatch,
} from './crystal-web/playback-capture.js';

const settings = {
  measured_at: '2026-11-30T18:00:00Z',
  workload: { grid_edge: 160, start_step: 96, seed_layout: 'near' },
  growth_batch: 'adaptive',
  view: { mode: 'attachment', slice_percent: 0, viewport_px: [815, 460] },
  chart: {
    renderer: 'resident',
    sample_interval_ms: 250,
    viewport_px: [815, 242],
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
