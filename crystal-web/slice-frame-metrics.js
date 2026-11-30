import { nearestRank, rankedSliceResponses } from './slice-playback.js';

export function p95SlicePhases(report) {
  const response = nearestRank(
    rankedSliceResponses(report.slice_inputs ?? []),
    0.95,
  );
  if (!response) return null;
  const { input_ms, frame_submitted_ms, frame_ready_ms } =
    report.slice_inputs[response.index];
  if (!Number.isFinite(frame_submitted_ms)) return null;
  return {
    ...response,
    beforeSubmission: frame_submitted_ms - input_ms,
    afterSubmission: frame_ready_ms - frame_submitted_ms,
  };
}

export function medianP95Phases(captures) {
  const ranked = captures.map(p95SlicePhases).filter(Boolean).sort((a, b) =>
    a.total - b.total
  );
  if (!ranked.length) return null;
  // Select the same middle observations for both phases so their sum is the median total.
  const lower = ranked[Math.floor((ranked.length - 1) / 2)];
  const upper = ranked[Math.ceil((ranked.length - 1) / 2)];
  return {
    count: ranked.length,
    total: (lower.total + upper.total) / 2,
    beforeSubmission: (lower.beforeSubmission + upper.beforeSubmission) / 2,
    afterSubmission: (lower.afterSubmission + upper.afterSubmission) / 2,
  };
}
