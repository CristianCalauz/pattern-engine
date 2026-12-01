// Scripted playback captures use this sequence and timing.
const heights = [-59, 18, -12, 49, 6];
const gaps = [166, 237, 191, 213, 159];
export const burstInputsPerGroup = 12;

export function scriptedSlicePlan(duration) {
  const inputs = [];
  for (let at = 130; at < duration - 210;) {
    const index = inputs.length % heights.length;
    inputs.push({ scheduled_ms: at, slice_percent: heights[index] });
    at += gaps[index];
  }
  return inputs;
}

export function burstSlicePlan(duration) {
  const inputs = [];
  for (let start = 130; start < duration - 210; start += 1000) {
    for (let index = 0; index < burstInputsPerGroup; index++) {
      const at = start + index * 12;
      if (at >= duration - 210) break;
      inputs.push({
        scheduled_ms: at,
        slice_percent: heights[inputs.length % heights.length],
      });
    }
  }
  return inputs;
}

// Ten windows leave time for the last chart sample at the 500 ms cadence.
export function growthSlicePlan() {
  return Array.from({ length: 20 }, (_, index) => {
    const sampled_chart = index % 2 === 1;
    return {
      scheduled_ms: 130 + Math.floor(index / 2) * 500 + Number(sampled_chart),
      slice_percent: heights[index % heights.length],
      sampled_chart,
    };
  });
}

export function burstSliceOutcome(input, index, length) {
  if (input.frame_ready_ms !== null) return 'completed';
  if (input.frame_submitted_ms !== null) return 'awaiting completion';
  return index < length - 1 ? 'superseded' : 'awaiting submission';
}

export function rankedSliceResponses(inputs) {
  const responses = [];
  for (const [index, input] of inputs.entries()) {
    if (input.frame_ready_ms !== null) {
      responses.push({ index, total: input.frame_ready_ms - input.input_ms });
    }
  }
  return responses.sort((a, b) => a.total - b.total);
}

export function nearestRank(sorted, percentile) {
  return sorted[Math.ceil(sorted.length * percentile) - 1];
}
