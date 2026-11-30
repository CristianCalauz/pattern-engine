import { createPairedProfileFile } from './crystal-web/paired-profile-file.js';

function assertEqual(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function sampleRun() {
  const measurement = {
    warmup_count: 3,
    sample_count: 21,
    packed_readback_bytes: 524,
    median_ms: 1.234567891,
    min_ms: 0,
    max_ms: 2.123456789,
    median_gpu_us: 10.123456789,
    min_gpu_us: 9.123456789,
    max_gpu_us: 11.123456789,
    max_flow_error: 3.373e-6,
  };
  return {
    gridEdge: 65,
    seedLayout: 'near',
    step: 96,
    initialDissolvedLevel: 0.64,
    rotationDegrees: 18,
    measuredAt: '2026-11-30T15:00:00.000Z',
    adapter: { name: 'Test adapter', backend: 'BrowserWebGpu', timestamp_query_enabled: true },
    measurements: [measurement, { ...measurement, max_flow_error: 1.243e-6 }],
  };
}

Deno.test('paired profile export preserves the measured workload and unrounded timings', () => {
  const sources = sampleRun();
  const report = createPairedProfileFile(sources);
  sources.step = 0;
  sources.adapter.name = 'Other adapter';
  sources.measurements[0].median_ms = 8;
  const saved = JSON.parse(JSON.stringify(report));
  assertEqual(saved.format, 'pattern-engine-paired-profile-benchmark');
  assertEqual(saved.schema_version, 1);
  assertEqual(saved.measured_at, sources.measuredAt);
  assertEqual(saved.runtime.adapter, {
    name: 'Test adapter',
    backend: 'BrowserWebGpu',
    timestamp_query_enabled: true,
  });
  assertEqual(saved.workload, {
    experiment: 'halite',
    grid_edge: 65,
    seed_layout: 'near',
    step: 96,
    initial_dissolved_level: 0.64,
    rotation_degrees: 18,
  });
  assertEqual(saved.timing.packed_readback_bytes, 524);
  assertEqual(saved.timing.warmup_samples_per_path, 3);
  assertEqual(saved.timing.measured_samples_per_path, 21);
  assertEqual(saved.validation, {
    passed: true,
    exact_attachment_layers: 65,
    signed_flow_interfaces: 66,
    bottom_wall_flow: 0,
    top_wall_flow: 0,
  });
  assertEqual(saved.measurements.map((path) => path.implementation), [
    'separate-passes',
    'fused-tile-merge',
  ]);
  assertEqual(saved.measurements[0].submit_to_readback_ms, {
    median: 1.234567891,
    min: 0,
    max: 2.123456789,
  });
  assertEqual(saved.measurements[0].gpu_compute_span_us, {
    median: 10.123456789,
    min: 9.123456789,
    max: 11.123456789,
  });
  assertEqual(saved.measurements.map((path) => path.max_absolute_flow_error), [3.373e-6, 1.243e-6]);
});

Deno.test('paired profile export records unavailable adapter names and GPU timings explicitly', () => {
  const input = sampleRun();
  input.adapter.name = '';
  input.measurements[1].min_gpu_us = undefined;
  const report = JSON.parse(JSON.stringify(createPairedProfileFile(input)));
  assertEqual(report.runtime.adapter.name, null);
  assertEqual(report.runtime.adapter.timestamp_query_enabled, true);
  assertEqual(report.measurements.map((path) => path.gpu_compute_span_us), [null, null]);
  assertEqual(report.measurements[1].submit_to_readback_ms.median, 1.234567891);
});
