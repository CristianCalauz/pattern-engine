import { isBurstGateEvidence, slowFrameHoldMs } from './adaptive-growth.js';

// Animation timestamps and capture-relative clock samples can round differently.
const clockToleranceMs = 1e-6; // One nanosecond.

export function createPlaybackFrameTrace(
  origin,
  duration,
  traceGate = false,
  gpuTimestamps = false,
) {
  const animation = [];
  const frames = [];
  const slots = gpuTimestamps ? new Map() : undefined;
  let lastEvidence = null;
  const elapsed = (at) => {
    const time = at - origin;
    return Number.isFinite(at) && time >= 0 && time < duration ? time : null;
  };

  return {
    animation(at) {
      const time = elapsed(at);
      if (time !== null) animation.push(time);
    },
    submit(
      startedAt,
      submittedAt,
      steps,
      sampledChart,
      decisionAt,
      timestampSlot,
    ) {
      const start = elapsed(startedAt);
      if (start === null) return;
      const frame = {
        start_ms: start,
        submitted_ms: elapsed(submittedAt),
        ready_ms: null,
        steps,
        sampled_chart: sampledChart,
      };
      if (traceGate && steps === 1) {
        frame.gate_source = lastEvidence;
        frame.decision_ms = elapsed(decisionAt);
      }
      const index = frames.length;
      frames.push(frame);
      if (
        slots && frame.submitted_ms !== null &&
        Number.isSafeInteger(timestampSlot) && timestampSlot >= 0
      ) {
        slots.set(index, timestampSlot);
      }
      return (readyAt, armedGate) => {
        if (frame.submitted_ms !== null) frame.ready_ms = elapsed(readyAt);
        if (traceGate && armedGate && frame.ready_ms !== null) {
          frame.gate_evidence = true;
          lastEvidence = index;
        }
      };
    },
    report(gpuDurations) {
      return {
        animation_ms: animation.slice(),
        ...(gpuTimestamps && { gpu_timestamps: true }),
        frames: frames.map((frame, index) => {
          const slot = slots?.get(index);
          if (slot === undefined) return { ...frame };
          const duration = gpuDurations?.[slot];
          return {
            ...frame,
            gpu_ms: Number.isFinite(duration) && duration > 0 ? duration : null,
          };
        }),
      };
    },
  };
}

export function validPlaybackFrameTrace(report, validSteps, gatePolicy) {
  const { window_ms: duration, frame_trace: trace, growth_batches: growth } =
    report;
  if (
    !Array.isArray(trace?.animation_ms) || !Array.isArray(trace.frames) ||
    (trace.gpu_timestamps !== undefined && trace.gpu_timestamps !== true)
  ) {
    return false;
  }
  const inWindow = (time, since = 0) =>
    Number.isFinite(time) && time >= since && time < duration;
  if (
    !trace.animation_ms.every((time, i, times) => inWindow(time, times[i - 1]))
  ) return false;

  let previousReady = 0;
  let growthIndex = 0;
  let lastEvidence = -1;
  const sliceFrames = new Set();
  const timedSlices = new Set(
    trace.gpu_timestamps
      ? report.slice_inputs.map((input) =>
        `${input.frame_submitted_ms}/${input.frame_ready_ms}`
      )
      : [],
  );
  for (const [index, frame] of trace.frames.entries()) {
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
    if (
      Object.hasOwn(frame, 'gpu_ms') &&
      (submitted === null || !timedSlices.has(`${submitted}/${ready}`) ||
        (frame.gpu_ms !== null &&
          (!Number.isFinite(frame.gpu_ms) || frame.gpu_ms <= 0)))
    ) return false;
    if (gatePolicy) {
      const {
        gate_source: source,
        decision_ms: decision,
        gate_evidence: evidence,
      } = frame;
      if (steps === 1) {
        if (
          lastEvidence < 0 || source !== lastEvidence || !inWindow(decision) ||
          decision - start > clockToleranceMs ||
          decision - trace.frames[source].ready_ms >
            slowFrameHoldMs + clockToleranceMs
        ) return false;
      } else if (source !== undefined || decision !== undefined) return false;

      const adjustment = evidence === true
        ? clockToleranceMs
        : -clockToleranceMs;
      const eligible = steps > 1 && ready !== null &&
        isBurstGateEvidence(
          gatePolicy,
          frame.sampled_chart,
          ready - start + adjustment,
        );
      if (eligible ? evidence !== true : evidence !== undefined) return false;
      if (eligible) lastEvidence = index;
    }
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

export function playbackSliceFrame(report, input) {
  const submitted = input?.frame_submitted_ms;
  if (!Number.isFinite(submitted)) return null;
  let match = null;
  for (const [index, frame] of (report.frame_trace?.frames ?? []).entries()) {
    if (
      frame.submitted_ms !== submitted ||
      frame.ready_ms !== input.frame_ready_ms
    ) continue;
    if (match) return null;
    match = { index, frame };
  }
  return match;
}

export function playbackGateDecisions(trace) {
  return trace.frames.filter((frame) => Number.isInteger(frame.gate_source))
    .map((frame) => ({
      frame,
      source: trace.frames[frame.gate_source],
    }));
}
