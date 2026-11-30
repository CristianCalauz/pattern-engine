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

function batchSetting(run) {
  return run.growth_batch_mode === 'adaptive'
    ? { growth_batch_steps: null, growth_batch_mode: 'adaptive' }
    : { growth_batch_steps: run.growth_batch_steps ?? 2 };
}

export function summarizePlaybackRuns(runs) {
  const conditions = new Map();
  for (const run of runs) {
    const interval = run.sample_interval_ms ?? 250;
    const setting = batchSetting(run);
    const batch = setting.growth_batch_mode ?? setting.growth_batch_steps;
    const key = batch + '/' + interval + '/' + run.renderer;
    const group = conditions.get(key) ??
      {
        sample_interval_ms: interval,
        ...setting,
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
      ...(condition.growth_batch_mode === 'adaptive' && {
        completed_batches: Object.fromEntries([2, 4, 8].map((steps) => [
          steps,
          windows.reduce(
            (sum, run) =>
              sum + run.frames.filter((frame) => frame.steps === steps).length,
            0,
          ),
        ])),
      }),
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

export function summarizePlaybackPhases(runs) {
  const conditions = new Map();
  for (const run of runs) {
    const { sample_interval_ms, renderer, frames } = run;
    const setting = batchSetting(run);
    const batch = setting.growth_batch_mode ?? setting.growth_batch_steps;
    const key = batch + '/' + sample_interval_ms + '/' + renderer;
    const condition = conditions.get(key) ?? {
      ...setting,
      sample_interval_ms,
      renderer,
      windows: [],
    };
    const cohorts = { slice_only: [], growth: [], chart_update: [] };
    for (const frame of frames) {
      const {
        gpu_pass_ms: gpu,
        steps,
        chart,
        started_ms,
        ready_ms,
        wasm_call_ms,
        packed_map_ms,
      } = frame;
      if (
        !gpu || ![started_ms, ready_ms, wasm_call_ms].every(Number.isFinite) ||
        started_ms < 0 || wasm_call_ms < 0 || ready_ms < started_ms ||
        (chart && chart !== renderer) ||
        (steps &&
          (batch === 'adaptive'
            ? ![2, 4, 8].includes(steps)
            : steps !== batch)) ||
        (packed_map_ms !== null &&
          (chart !== 'readback' || !Number.isFinite(packed_map_ms) ||
            packed_map_ms < 0))
      ) {
        throw new Error('Invalid playback frame timing');
      }
      const required = ['cutaway'];
      if (steps) required.push('growth');
      if (chart) required.push('attachment', 'transport');
      if (chart === 'resident') required.push('chart_scale', 'chart_draw');
      if (
        Object.keys(gpu).length !== required.length ||
        required.some((phase) => !Number.isFinite(gpu[phase]) || gpu[phase] < 0)
      ) {
        throw new Error('GPU pass timings do not match the playback frame');
      }
      const cohort = chart ? 'chart_update' : steps ? 'growth' : 'slice_only';
      cohorts[cohort].push({
        cutaway_ms: gpu.cutaway,
        growth_ms: gpu.growth ?? null,
        profile_ms: chart ? gpu.attachment + gpu.transport : null,
        chart_draw_ms: chart === 'resident'
          ? gpu.chart_scale + gpu.chart_draw
          : null,
        completion_ms: ready_ms - started_ms,
        wasm_call_ms,
        packed_map_ms,
      });
    }
    condition.windows.push(cohorts);
    conditions.set(key, condition);
  }

  const metrics = [
    'cutaway_ms',
    'growth_ms',
    'profile_ms',
    'chart_draw_ms',
    'completion_ms',
    'wasm_call_ms',
    'packed_map_ms',
  ];
  return [...conditions.values()].map(({ windows, ...condition }) => {
    const result = { ...condition, windows: windows.length };
    for (const cohort of ['slice_only', 'growth', 'chart_update']) {
      const groups = windows.map((window) => window[cohort]);
      const timing = {
        frames: groups.reduce((sum, group) => sum + group.length, 0),
      };
      for (const key of metrics) {
        timing[key] = range(
          groups.map((group) => range(group.map((row) => row[key]))?.median),
        );
      }
      result[cohort] = timing;
    }
    return result;
  });
}
