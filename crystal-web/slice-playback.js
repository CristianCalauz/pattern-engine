// Version 2 playback captures use this sequence and timing.
const heights = [-59, 18, -12, 49, 6];
const gaps = [166, 237, 191, 213, 159];

export function scriptedSlicePlan(duration) {
  const inputs = [];
  for (let at = 130; at < duration - 210;) {
    const index = inputs.length % heights.length;
    inputs.push({ scheduled_ms: at, slice_percent: heights[index] });
    at += gaps[index];
  }
  return inputs;
}
