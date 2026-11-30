import {
  comparePairedProfileFiles,
  createPairedProfileFile,
  parsePairedProfileFile,
} from './crystal-web/paired-profile-file.js';

function assertEqual(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function sampleRun() {
  const measurement = {
    field_sha256: '02'.repeat(32),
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
  assertEqual(saved.field_sha256, '02'.repeat(32));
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
  delete input.measurements[0].field_sha256;
  input.measurements[1].min_gpu_us = undefined;
  const report = JSON.parse(JSON.stringify(createPairedProfileFile(input)));
  assertEqual(report.runtime.adapter.name, null);
  assertEqual(report.field_sha256, null);
  assertEqual(report.runtime.adapter.timestamp_query_enabled, true);
  assertEqual(report.measurements.map((path) => path.gpu_compute_span_us), [null, null]);
  assertEqual(report.measurements[1].submit_to_readback_ms.median, 1.234567891);
});

function savedRun() {
  return createPairedProfileFile(sampleRun());
}

function expectFileError(text, message) {
  try {
    parsePairedProfileFile(text);
  } catch (error) {
    assertEqual(error.message.includes(message), true);
    return;
  }
  throw new Error(`Expected rejection containing "${message}"`);
}

Deno.test('paired profile import requires complete timing ranges and scalar validation', () => {
  const saved = savedRun();
  assertEqual(parsePairedProfileFile(JSON.stringify(saved)), saved);
  expectFileError('{', 'valid JSON');
  const cases = [
    [(file) => file.schema_version++, 'schema version 1'],
    [(file) => file.field_sha256 = 'bad digest', 'SHA-256 field fingerprint'],
    [(file) => file.field_sha256 = 42, 'SHA-256 field fingerprint'],
    [(file) => file.runtime.adapter.name = '', 'adapter details'],
    [(file) => file.workload.step = -1, 'field settings'],
    [(file) => file.timing.packed_readback_bytes--, 'timing protocol'],
    [(file) => file.validation.passed = false, 'passing scalar validation'],
    [(file) => file.validation.top_wall_flow = 1e-7, 'passing scalar validation'],
    [(file) => file.measurements[1].implementation = 'separate-passes', 'incomplete measurements'],
    [(file) => file.measurements[0].submit_to_readback_ms.max = 0, 'invalid timing ranges'],
    [(file) => file.measurements[0].gpu_compute_span_us = null, 'incomplete measurements'],
    [(file) => file.runtime.adapter.timestamp_query_enabled = false, 'incomplete measurements'],
  ];
  for (const [modify, problem] of cases) {
    const altered = savedRun();
    modify(altered);
    expectFileError(JSON.stringify(altered), problem);
  }
});

Deno.test('paired profile comparison matches by implementation and uses unrounded signed deltas', () => {
  const saved = savedRun();
  const local = savedRun();
  const [separate, fused] = local.measurements;
  separate.submit_to_readback_ms.median += 0.00000004;
  fused.gpu_compute_span_us.median -= 0.001;
  local.runtime.adapter.name = 'Other adapter';
  local.measurements.reverse();
  const prior = parsePairedProfileFile(JSON.stringify(saved));
  const current = parsePairedProfileFile(JSON.stringify(local));
  const { rows } = comparePairedProfileFiles(prior, current);
  assertEqual(rows.map((row) => row.label), ['Separate passes', 'Fused tile + merge']);
  assertEqual(rows[0].wall, {
    saved: saved.measurements[0].submit_to_readback_ms.median,
    local: separate.submit_to_readback_ms.median,
    change: separate.submit_to_readback_ms.median -
      saved.measurements[0].submit_to_readback_ms.median,
  });
  assertEqual(
    rows[1].gpu.change,
    fused.gpu_compute_span_us.median - saved.measurements[1].gpu_compute_span_us.median,
  );
});

Deno.test('paired profile comparison requires matching field and timing settings', () => {
  const saved = savedRun();
  const local = savedRun();
  assertEqual(comparePairedProfileFiles(saved).problem.includes('live lab'), true);
  local.workload.step = 0;
  local.workload.initial_dissolved_level = 0.45;
  assertEqual(
    comparePairedProfileFiles(saved, local).problem,
    'Field settings differ in growth step, initial dissolved level.',
  );
  local.workload = { ...saved.workload };
  local.timing.warmup_samples_per_path++;
  assertEqual(comparePairedProfileFiles(saved, local).problem.includes('timing protocol'), true);
});

Deno.test('paired profile comparison reports wall time when either run lacks GPU spans', () => {
  const detailed = savedRun();
  const wallOnly = savedRun();
  wallOnly.runtime.adapter.name = null;
  wallOnly.runtime.adapter.timestamp_query_enabled = false;
  wallOnly.measurements.forEach((row) => row.gpu_compute_span_us = null);
  const parsed = parsePairedProfileFile(JSON.stringify(wallOnly));
  for (const [saved, local] of [[detailed, parsed], [parsed, detailed]]) {
    const { rows } = comparePairedProfileFiles(saved, local);
    assertEqual(rows.map((row) => row.gpu), [null, null]);
    assertEqual(rows.map((row) => row.wall.change), [0, 0]);
  }
});

Deno.test('paired profile comparison reports matching, different, and unavailable field fingerprints', () => {
  const saved = savedRun();
  const local = savedRun();
  assertEqual(comparePairedProfileFiles(saved, local).fieldMatch, true);
  local.field_sha256 = 'a0'.repeat(32);
  const different = comparePairedProfileFiles(saved, local);
  assertEqual(different.fieldMatch, false);
  assertEqual(different.rows.map((path) => path.wall.change), [0, 0]);

  delete saved.field_sha256;
  const legacy = parsePairedProfileFile(JSON.stringify(saved));
  assertEqual(comparePairedProfileFiles(legacy, local).fieldMatch, null);
  local.field_sha256 = null;
  const withoutDigest = parsePairedProfileFile(JSON.stringify(local));
  assertEqual(comparePairedProfileFiles(savedRun(), withoutDigest).fieldMatch, null);
});
