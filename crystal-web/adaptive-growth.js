// Frame times include the browser completion callback before the next frame can submit.
const growAtMs = 24;
const shrinkAtMs = 40;
const sliceBudgetMs = 18;
const fastFrames = 3;
const retryFrames = 24;
const burstGapMs = 24;
const burstHoldMs = 80;

export const adaptiveBurstBatch = 'adaptive-burst';

export function isAdaptiveBatch(batch) {
  return batch === 'adaptive' || batch === adaptiveBurstBatch;
}

export function createAdaptiveGrowth(burstAware = false) {
  const lane = () => ({ steps: 2, elapsed: 0, fast: 0, cooldown: 0 });
  const plain = lane();
  const chart = lane();
  let growthOwed = false;
  let lastSlice = -Infinity;
  let burstUntil = -Infinity;

  return {
    observeSlice(at) {
      if (!burstAware) return;
      if (at - lastSlice <= burstGapMs) burstUntil = at + burstHoldMs;
      lastSlice = at;
    },
    choose(withChart, pendingSlice, now = Infinity) {
      const current = withChart ? chart : plain;
      const expected = current.elapsed || plain.elapsed;
      if (pendingSlice && !growthOwed && expected > sliceBudgetMs) return 0;
      return now < burstUntil ? 1 : current.steps;
    },
    complete(withChart, steps, elapsed) {
      growthOwed = steps === 0;
      // One-step burst frames do not train the ordinary batch sizes.
      if (steps < 2) return;
      const current = withChart ? chart : plain;
      current.elapsed = elapsed;
      if (elapsed > shrinkAtMs) {
        current.steps = Math.max(2, current.steps / 2);
        current.fast = 0;
        current.cooldown = retryFrames;
      } else if (current.cooldown > 0) {
        current.cooldown--;
      } else {
        current.fast = elapsed <= growAtMs ? current.fast + 1 : 0;
        if (current.fast === fastFrames) {
          current.steps = Math.min(8, current.steps * 2);
          current.fast = 0;
        }
      }
    },
  };
}
