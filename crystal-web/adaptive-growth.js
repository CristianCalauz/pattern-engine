// Frame times include the browser completion callback before the next frame can submit.
const growAtMs = 24;
const shrinkAtMs = 40;
const sliceBudgetMs = 18;
const fastFrames = 3;
const retryFrames = 24;
const burstGapMs = 24;
export const adaptiveBurstBatch = 'adaptive-burst';
const burstPolicies = new Map([
  [adaptiveBurstBatch, { steps: 1, holdMs: 80, label: 'Adaptive · bursts' }],
  ['adaptive-burst-1-40', {
    steps: 1,
    holdMs: 40,
    label: 'Bursts · 1 step, 40 ms',
  }],
  ['adaptive-burst-2-80', {
    steps: 2,
    holdMs: 80,
    label: 'Bursts · 2 steps, 80 ms',
  }],
  ['adaptive-burst-2-40', {
    steps: 2,
    holdMs: 40,
    label: 'Bursts · 2 steps, 40 ms',
  }],
]);
export const adaptiveBurstBatches = [...burstPolicies.keys()];

export function adaptiveBurstPolicy(batch) {
  return burstPolicies.get(batch);
}

export function isAdaptiveBatch(batch) {
  return batch === 'adaptive' || burstPolicies.has(batch);
}

export function createAdaptiveGrowth(batch) {
  const policy = adaptiveBurstPolicy(batch);
  const lane = () => ({ steps: 2, elapsed: 0, fast: 0, cooldown: 0 });
  const plain = lane();
  const chart = lane();
  let growthOwed = false;
  let lastSlice = -Infinity;
  let burstUntil = -Infinity;

  return {
    observeSlice(at) {
      if (!policy) return;
      if (at - lastSlice <= burstGapMs) burstUntil = at + policy.holdMs;
      lastSlice = at;
    },
    choose(withChart, pendingSlice, now = Infinity) {
      const current = withChart ? chart : plain;
      const expected = current.elapsed || plain.elapsed;
      if (pendingSlice && !growthOwed && expected > sliceBudgetMs) return 0;
      return policy && now < burstUntil
        ? Math.min(policy.steps, current.steps)
        : current.steps;
    },
    complete(withChart, steps, elapsed) {
      growthOwed = steps === 0;
      const current = withChart ? chart : plain;
      // A capped frame measures a smaller batch than this lane's learned size.
      if (steps < current.steps) return;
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
