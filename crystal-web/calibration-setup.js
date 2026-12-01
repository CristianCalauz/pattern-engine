export const calibrationSetupCases = [
  { edge: 65, reused: false, label: '65³ · first request' },
  { edge: 33, reused: true, label: '33³ · cached pipelines' },
  { edge: 65, reused: true, label: '65³ · cached pipelines' },
];

export const calibrationSetupPhases = [
  ['queue_drain', 'Queue drain'],
  ['pipelines', 'Pipeline preparation'],
  ['field_preparation', 'Starting field'],
  ['scalar_reference', 'Scalar reference'],
  ['coverage', 'Coverage check'],
  ['sampling', 'Warm-up and sampling'],
  ['validation', 'Output validation'],
  ['other', 'Other request time'],
];

export function calibrationSetupTimes(probe, { edge, reused }) {
  const phases = probe.phases_ms;
  const tiled = probe.preparation_ms?.tiled;
  const boundary = probe.preparation_ms?.boundary;
  const wall = probe.probe_wall_ms;
  const phaseEntries = calibrationSetupPhases.filter(([key]) =>
    key !== 'pipelines' && key !== 'other'
  ).map(([key]) => [key, phases?.[key]]);
  const accounted = [tiled, boundary, ...phaseEntries.map(([, ms]) => ms)];
  if (
    probe.grid_edge !== edge || probe.pipeline_reused?.tiled !== reused ||
    probe.pipeline_reused?.boundary !== reused || !Number.isFinite(wall) ||
    wall <= 0 || !accounted.every((ms) => Number.isFinite(ms) && ms >= 0)
  ) {
    throw new Error(`Invalid calibration phase timings at ${edge}³.`);
  }
  const remainder = wall - accounted.reduce((sum, ms) => sum + ms, 0);
  // Rust and JavaScript express the same browser clock at different precisions.
  if (remainder < -0.01) {
    throw new Error(`Calibration phases exceed the request time at ${edge}³.`);
  }
  return {
    ...Object.fromEntries(phaseEntries),
    pipelines: tiled + boundary,
    other: Math.max(0, remainder),
    wall,
  };
}
