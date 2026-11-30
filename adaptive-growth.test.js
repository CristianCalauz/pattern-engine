import {
  adaptiveBurstBatch,
  createAdaptiveGrowth,
  frameGatedBurstBatch,
  ordinaryFrameBurstBatch,
} from './crystal-web/adaptive-growth.js';

Deno.test('adaptive growth learns ordinary and chart frames separately', () => {
  const growth = createAdaptiveGrowth();
  for (let i = 0; i < 6; i++) {
    growth.complete(false, growth.choose(false, false), 14);
    growth.complete(true, growth.choose(true, false), 29);
  }
  if (growth.choose(false, false) !== 8 || growth.choose(true, false) !== 2) {
    throw new Error('Ordinary and sampled frames share a batch size');
  }
});

Deno.test('adaptive growth backs off and waits before retrying a slow batch', () => {
  const growth = createAdaptiveGrowth();
  for (let i = 0; i < 3; i++) growth.complete(false, 2, 21);
  if (growth.choose(false, false) !== 4) {
    throw new Error('Fast frames did not promote');
  }
  growth.complete(false, 4, 46);
  for (let i = 0; i < 24; i++) {
    if (growth.choose(false, false) !== 2) {
      throw new Error('Slow batch was retried early');
    }
    growth.complete(false, 2, 21);
  }
  for (let i = 0; i < 3; i++) growth.complete(false, 2, 21);
  if (growth.choose(false, false) !== 4) {
    throw new Error('A new burst of fast frames did not promote');
  }
});

Deno.test('slow slice changes get one redraw before growth resumes', () => {
  const growth = createAdaptiveGrowth();
  growth.complete(false, 2, 21);
  if (growth.choose(true, true) !== 0) {
    throw new Error('Slow frame did not prioritize the pending slice');
  }
  growth.complete(false, 0, 5);
  if (growth.choose(true, true) !== 2) {
    throw new Error('Continuing slice input starved growth');
  }
  growth.complete(true, 2, 29);
  if (growth.choose(true, true) !== 0) {
    throw new Error('Slice priority did not recover');
  }
});

Deno.test('burst scheduling caps growth after close inputs and restores the learned size', () => {
  const growth = createAdaptiveGrowth(adaptiveBurstBatch);
  for (let i = 0; i < 6; i++) {
    growth.complete(false, growth.choose(false, false), 14);
  }
  growth.observeSlice(100);
  growth.observeSlice(130);
  if (growth.choose(false, false, 131) !== 8) {
    throw new Error('Spaced inputs should use the learned eight-step batch');
  }
  growth.observeSlice(142);
  if (
    growth.choose(false, false, 142) !== 1 ||
    growth.choose(true, false, 221) !== 1
  ) {
    throw new Error('Close inputs should limit both lanes to one step');
  }
  growth.observeSlice(160);
  growth.complete(false, 1, 80);
  if (
    growth.choose(false, false, 239) !== 1 ||
    growth.choose(false, false, 240) !== 8
  ) {
    throw new Error(
      'A one-step frame changed the learned batch outside a burst',
    );
  }
});

Deno.test('burst priority still gives growth a turn and leaves ordinary Adaptive unchanged', () => {
  const burst = createAdaptiveGrowth(adaptiveBurstBatch);
  const ordinary = createAdaptiveGrowth();
  for (const growth of [burst, ordinary]) {
    growth.complete(false, 2, 25);
    growth.observeSlice(100);
    growth.observeSlice(112);
    if (growth.choose(false, true, 116) !== 0) {
      throw new Error('Slow slice did not get a redraw');
    }
    growth.complete(false, 0, 3);
  }
  if (
    burst.choose(false, true, 120) !== 1 ||
    ordinary.choose(false, true, 120) !== 2
  ) {
    throw new Error('The redraw should be followed by growth');
  }
});

Deno.test('burst tuning presets apply their own cap and expiry without training on reduced work', () => {
  for (
    const [preset, cap, hold] of [
      ['adaptive-burst-1-40', 1, 40],
      ['adaptive-burst-2-80', 2, 80],
      ['adaptive-burst-2-40', 2, 40],
    ]
  ) {
    const growth = createAdaptiveGrowth(preset);
    for (let i = 0; i < 6; i++) {
      growth.complete(false, growth.choose(false, false), 14);
    }
    growth.observeSlice(100);
    growth.observeSlice(112);
    growth.complete(false, growth.choose(false, false, 120), 80);
    if (
      growth.choose(false, false, 111 + hold) !== cap ||
      growth.choose(false, false, 112 + hold) !== 8
    ) {
      throw new Error(
        'Burst cap, hold time, or learned batch was lost for ' + preset,
      );
    }
  }
  const growth = createAdaptiveGrowth('adaptive-burst-2-40');
  growth.observeSlice(100);
  growth.observeSlice(112);
  for (const at of [113, 127, 141]) {
    growth.complete(false, growth.choose(false, false, at), 14);
  }
  if (
    growth.choose(false, false, 151) !== 2 ||
    growth.choose(false, false, 152) !== 4
  ) {
    throw new Error('A matching two-step frame should train the learned batch');
  }
});

Deno.test('the frame-time gate requires recent slow evidence as well as close inputs', () => {
  const growth = createAdaptiveGrowth(frameGatedBurstBatch);
  growth.observeSlice(100);
  growth.observeSlice(112);
  if (growth.complete(false, 2, 18, 114)) {
    throw new Error('A frame at the threshold should not arm the gate');
  }
  if (growth.choose(false, false, 115) !== 2) {
    throw new Error('A fast burst should keep its learned batch');
  }
  if (!growth.complete(true, 2, 21, 118)) {
    throw new Error('The recorder should receive the slow chart frame signal');
  }
  if (growth.choose(false, false, 119) !== 1) {
    throw new Error('A recent slow chart frame should enable the cap');
  }
  growth.observeSlice(340);
  growth.observeSlice(352);
  if (
    growth.complete(false, 1, 21, 354) || growth.complete(false, 0, 21, 355)
  ) {
    throw new Error('Capped frames and redraws should not supply evidence');
  }
  if (
    growth.choose(false, false, 357) !== 1 ||
    growth.choose(false, false, 358) !== 2
  ) {
    throw new Error(
      'Reduced batches and redraws should not extend the frame-time gate',
    );
  }
  growth.complete(false, 2, 21, 400);
  if (growth.choose(false, false, 401) !== 2) {
    throw new Error('A slow frame alone should not activate the burst cap');
  }
});

Deno.test('the ordinary-frame gate leaves chart learning intact without using chart evidence', () => {
  const growth = createAdaptiveGrowth(ordinaryFrameBurstBatch);
  growth.observeSlice(100);
  growth.observeSlice(112);
  if (
    growth.complete(true, 2, 25, 114) ||
    growth.choose(true, false, 115) !== 2 ||
    growth.choose(true, true, 115) !== 0
  ) {
    throw new Error(
      'Slow chart work should inform redraw priority without opening the gate',
    );
  }
  if (
    !growth.complete(false, 2, 21, 120) || growth.choose(true, false, 121) !== 1
  ) {
    throw new Error('Ordinary evidence should cap either lane');
  }
  growth.observeSlice(335);
  growth.observeSlice(347);
  if (
    growth.complete(true, 2, 30, 353) ||
    growth.choose(false, false, 359) !== 1 ||
    growth.choose(false, false, 360) !== 2
  ) {
    throw new Error(
      'A slow chart frame should leave the ordinary evidence to expire',
    );
  }
});
