// Frame times include the browser completion callback before the next frame can submit.
const growAtMs = 24;
const shrinkAtMs = 40;
const sliceBudgetMs = 18;
const fastFrames = 3;
const retryFrames = 24;

export function createAdaptiveGrowth() {
  const lane = () => ({ steps: 2, elapsed: 0, fast: 0, cooldown: 0 });
  const plain = lane();
  const chart = lane();
  let growthOwed = false;

  return {
    choose(withChart, pendingSlice) {
      const current = withChart ? chart : plain;
      const expected = current.elapsed || plain.elapsed;
      if (pendingSlice && !growthOwed && expected > sliceBudgetMs) return 0;
      return current.steps;
    },
    complete(withChart, steps, elapsed) {
      growthOwed = steps === 0;
      if (!steps) return;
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
