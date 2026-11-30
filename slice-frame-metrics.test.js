import {
  medianP95Phases,
  p95SlicePhases,
} from './crystal-web/slice-frame-metrics.js';

function capture(intervals) {
  return {
    slice_inputs: intervals.map(([before, after], index) => {
      const input_ms = index * 100;
      return {
        input_ms,
        frame_submitted_ms: input_ms + before,
        frame_ready_ms: after === null ? null : input_ms + before + after,
      };
    }),
  };
}

Deno.test('p95 reports both intervals from the ranked completed input', () => {
  const report = capture([
    [50, 1],
    [100, null],
    [3, 39],
    ...Array.from({ length: 28 }, () => [1, 1]),
  ]);
  const phases = p95SlicePhases(report);
  if (
    phases.index !== 2 || phases.total !== 42 ||
    phases.beforeSubmission !== 3 || phases.afterSubmission !== 39
  ) {
    throw new Error(
      'P95 did not use the two timings from the second-slowest completed input',
    );
  }
  delete report.slice_inputs[2].frame_submitted_ms;
  if (
    p95SlicePhases(report) !== null ||
    p95SlicePhases(capture([[2, null]])) !== null
  ) {
    throw new Error('Missing timestamps should not produce a timing split');
  }
});

Deno.test('the two middle response totals determine both displayed intervals', () => {
  const samples = [
    capture([[1, 99]]),
    capture([[4, 36]]),
    capture([[6, 4]]),
    capture([[49, 1]]),
    capture([[2, null]]),
  ];
  const timing = medianP95Phases(samples);
  if (
    timing.count !== 4 || timing.total !== 45 ||
    timing.beforeSubmission !== 26.5 ||
    timing.afterSubmission !== 18.5 ||
    timing.beforeSubmission + timing.afterSubmission !== timing.total ||
    medianP95Phases([]) !== null
  ) {
    throw new Error('The median combined measurements from different ranks');
  }
});
