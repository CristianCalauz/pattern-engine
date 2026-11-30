function nearestRank(values, quantile) {
  return values[Math.ceil(quantile * values.length) - 1];
}

function range(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length
    ? {
      median: nearestRank(sorted, 0.5),
      min: sorted[0],
      max: sorted.at(-1),
    }
    : null;
}

export function summarizePlaybackRuns(runs) {
  const conditions = new Map();
  for (const run of runs) {
    const interval = run.sample_interval_ms ?? 250;
    const batch = run.growth_batch_steps ?? 2;
    const key = batch + '/' + interval + '/' + run.renderer;
    const group = conditions.get(key) ??
      {
        sample_interval_ms: interval,
        growth_batch_steps: batch,
        renderer: run.renderer,
        windows: [],
      };
    group.windows.push(run);
    conditions.set(key, group);
  }

  return [...conditions.values()].map(({ windows, ...condition }) => {
    const perWindow = windows.map((run) => {
      const seconds = run.window_ms / 1000;
      const completed = run.cutaway_inputs.filter((input) =>
        Number.isFinite(input.frame_ready_ms)
      );
      const latencies = completed.map((input) =>
        input.frame_ready_ms - input.input_ms
      ).sort((a, b) => a - b);
      return {
        chart_updates_per_second: run.chart_updates.length / seconds,
        growth_steps_per_second: run.frames.reduce((total, frame) =>
          total + frame.steps, 0) / seconds,
        growth_submissions_per_second: run.frames.filter((frame) =>
          frame.steps > 0
        ).length / seconds,
        slice_p50_ms: nearestRank(latencies, 0.5),
        slice_p95_ms: nearestRank(latencies, 0.95),
        requested: run.cutaway_inputs.length,
        completed: completed.length,
        landed_on_chart_frame: completed.filter((input) =>
          input.chart_update
        ).length,
      };
    });

    return {
      ...condition,
      windows: windows.length,
      requested_inputs: perWindow.reduce(
        (sum, window) => sum + window.requested,
        0,
      ),
      completed_inputs: perWindow.reduce(
        (sum, window) => sum + window.completed,
        0,
      ),
      chart_frame_inputs: perWindow.reduce(
        (sum, window) => sum + window.landed_on_chart_frame,
        0,
      ),
      chart_updates_per_second: range(
        perWindow.map((window) => window.chart_updates_per_second),
      ),
      growth_steps_per_second: range(
        perWindow.map((window) => window.growth_steps_per_second),
      ),
      growth_submissions_per_second: range(
        perWindow.map((window) => window.growth_submissions_per_second),
      ),
      slice_p50_ms: range(perWindow.map((window) => window.slice_p50_ms)),
      slice_p95_ms: range(perWindow.map((window) => window.slice_p95_ms)),
    };
  });
}
