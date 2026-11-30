// Frame times include the browser completion callback before the next frame can submit.
const growAtMs = 24;
const shrinkAtMs = 40;
export const sliceBudgetMs = 18;
const fastFrames = 3;
const retryFrames = 24;
const burstGapMs = 24;
export const slowFrameHoldMs = 240;
export const adaptiveBurstBatch = 'adaptive-burst';
export const tunedBurstBatch = 'adaptive-burst-1-40';
export const frameGatedBurstBatch = 'adaptive-burst-frame-time';
export const ordinaryFrameBurstBatch = 'adaptive-burst-ordinary-frames';
const burstCapPresets = [
  [adaptiveBurstBatch, { steps: 1, holdMs: 80, label: 'Adaptive · bursts' }],
  [tunedBurstBatch, {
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
];
const burstPolicies = new Map([
  ...burstCapPresets,
  [frameGatedBurstBatch, {
    steps: 1,
    holdMs: 40,
    gateOnFrameTime: 'all',
    label: 'Bursts · slow frames',
  }],
  [ordinaryFrameBurstBatch, {
    steps: 1,
    holdMs: 40,
    gateOnFrameTime: 'ordinary',
    label: 'Bursts · ordinary frames',
  }],
]);
export const adaptiveBurstBatches = burstCapPresets.map(([batch]) => batch);

export function adaptiveBurstPolicy(batch) {
  return burstPolicies.get(batch);
}

export function isAdaptiveBatch(batch) {
  return batch === 'adaptive' || burstPolicies.has(batch);
}

export function isBurstGateEvidence(policy, withChart, elapsed) {
  return elapsed > sliceBudgetMs && (policy?.gateOnFrameTime === 'all' ||
    (policy?.gateOnFrameTime === 'ordinary' && !withChart));
}

export function createAdaptiveGrowth(batch) {
  const policy = adaptiveBurstPolicy(batch);
  const lane = () => ({ steps: 2, elapsed: 0, fast: 0, cooldown: 0 });
  const plain = lane();
  const chart = lane();
  let growthOwed = false;
  let lastSlice = -Infinity;
  let burstUntil = -Infinity;
  let slowFrameUntil = -Infinity;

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
      return policy && now < burstUntil &&
          (!policy.gateOnFrameTime || now < slowFrameUntil)
        ? Math.min(policy.steps, current.steps)
        : current.steps;
    },
    complete(withChart, steps, elapsed, completedAt = -Infinity) {
      growthOwed = steps === 0;
      const current = withChart ? chart : plain;
      // A capped frame measures a smaller batch than this lane's learned size.
      if (steps < current.steps) return false;
      const armed = isBurstGateEvidence(policy, withChart, elapsed);
      if (armed) {
        slowFrameUntil = completedAt + slowFrameHoldMs;
      }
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
      return armed;
    },
  };
}
