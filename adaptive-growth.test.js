import { createAdaptiveGrowth } from './crystal-web/adaptive-growth.js';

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
