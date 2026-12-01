import {
  calibrationSetupCases,
  calibrationSetupTimes,
} from './crystal-web/calibration-setup.js';

const first = calibrationSetupCases[0];
const probe = {
  grid_edge: 65,
  pipeline_reused: { tiled: false, boundary: false },
  probe_wall_ms: 150,
  preparation_ms: { tiled: 20, boundary: 10 },
  phases_ms: {
    queue_drain: 1,
    field_preparation: 70,
    scalar_reference: 15,
    coverage: 4,
    sampling: 20,
    validation: 9,
  },
};

Deno.test('calibration phase totals include both pipelines and the remainder', () => {
  const times = calibrationSetupTimes(probe, first);
  if (times.pipelines !== 30 || times.other !== 1 || times.wall !== 150) {
    throw new Error('Expected all phase timings to account for the request.');
  }
});

Deno.test('calibration phase timings require a matching probe and bounded elapsed time', () => {
  const invalidProbes = [
    { ...probe, grid_edge: 33 },
    { ...probe, pipeline_reused: { tiled: true, boundary: false } },
    { ...probe, preparation_ms: { tiled: -1, boundary: 10 } },
    { ...probe, phases_ms: {} },
    { ...probe, probe_wall_ms: 148 },
  ];
  for (const invalid of invalidProbes) {
    try {
      calibrationSetupTimes(invalid, first);
    } catch (error) {
      if (
        error instanceof Error && error.message.includes('Calibration phases')
      ) {
        continue;
      }
      if (
        error instanceof Error &&
        error.message.includes('Invalid calibration phase')
      ) {
        continue;
      }
      throw error;
    }
    throw new Error('Expected invalid timings to be rejected.');
  }
});
