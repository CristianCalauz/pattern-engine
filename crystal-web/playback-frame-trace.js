export function createPlaybackFrameTrace(origin, duration) {
  const animation = [];
  const frames = [];
  const elapsed = (at) => {
    const time = at - origin;
    return Number.isFinite(at) && time >= 0 && time < duration ? time : null;
  };

  return {
    animation(at) {
      const time = elapsed(at);
      if (time !== null) animation.push(time);
    },
    submit(startedAt, submittedAt, steps, sampledChart) {
      const start = elapsed(startedAt);
      if (start === null) return;
      const frame = {
        start_ms: start,
        submitted_ms: elapsed(submittedAt),
        ready_ms: null,
        steps,
        sampled_chart: sampledChart,
      };
      frames.push(frame);
      return (readyAt) => {
        if (frame.submitted_ms !== null) frame.ready_ms = elapsed(readyAt);
      };
    },
    report() {
      return {
        animation_ms: animation.slice(),
        frames: frames.map((frame) => ({ ...frame })),
      };
    },
  };
}

export function validPlaybackFrameTrace(report, validSteps) {
  const { window_ms: duration, frame_trace: trace, growth_batches: growth } =
    report;
  if (!Array.isArray(trace?.animation_ms) || !Array.isArray(trace.frames)) {
    return false;
  }
  const inWindow = (time, since = 0) =>
    Number.isFinite(time) && time >= since && time < duration;
  if (
    !trace.animation_ms.every((time, i, times) => inWindow(time, times[i - 1]))
  ) return false;

  let previousReady = 0;
  let growthIndex = 0;
  const sliceFrames = new Set();
  for (const frame of trace.frames) {
    if (
      !inWindow(frame?.start_ms, previousReady) ||
      typeof frame.sampled_chart !== 'boolean' ||
      !(frame.steps === 0 || validSteps(frame.steps))
    ) return false;
    const { start_ms: start, submitted_ms: submitted, ready_ms: ready, steps } =
      frame;
    if (submitted === null ? ready !== null : !inWindow(submitted, start)) {
      return false;
    }
    if (ready !== null && !inWindow(ready, submitted)) return false;
    previousReady = ready ?? Infinity;
    if (submitted !== null) sliceFrames.add(`${submitted}/${ready}`);
    if (steps && ready !== null) {
      const batch = growth[growthIndex++];
      if (batch?.steps !== steps || batch.ready_ms !== ready) return false;
    }
  }
  return growthIndex === growth.length &&
    report.slice_inputs.every((input) =>
      input.frame_submitted_ms === null ||
      sliceFrames.has(`${input.frame_submitted_ms}/${input.frame_ready_ms}`)
    );
}

export function sliceFrameWait(report, input) {
  const trace = report.frame_trace;
  const end = input?.frame_submitted_ms;
  if (!trace || end == null) return null;
  const start = input.input_ms;
  const overlap = (from, to) =>
    Math.max(0, Math.min(end, to) - Math.max(start, from));
  let preparing = 0;
  let submitted = 0;
  for (const frame of trace.frames) {
    const boundary = frame.submitted_ms ?? report.window_ms;
    preparing += overlap(frame.start_ms, boundary);
    submitted += overlap(boundary, frame.ready_ms ?? report.window_ms);
  }
  return {
    preparing,
    submitted,
    betweenFrames: Math.max(0, end - start - preparing - submitted),
    animationCallbacks:
      trace.animation_ms.filter((time) => time >= start && time < end).length,
  };
}
