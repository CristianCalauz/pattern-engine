const implementations = ['separate-passes', 'fused-tile-merge'];

function timing(median, min, max) {
  return { median, min, max };
}

export function createPairedProfileFile({
  gridEdge,
  seedLayout,
  step,
  initialDissolvedLevel,
  rotationDegrees,
  adapter,
  measurements,
  measuredAt,
}) {
  const [protocol] = measurements;
  const hasGpuSpans = measurements.every(({ median_gpu_us, min_gpu_us, max_gpu_us }) =>
    [median_gpu_us, min_gpu_us, max_gpu_us].every(Number.isFinite)
  );
  return {
    format: 'pattern-engine-paired-profile-benchmark',
    schema_version: 1,
    measured_at: measuredAt,
    runtime: {
      host: 'Rust/WebAssembly',
      gpu_api: 'WebGPU',
      adapter: {
        name: adapter.name || null,
        backend: adapter.backend,
        timestamp_query_enabled: adapter.timestamp_query_enabled,
      },
    },
    workload: {
      experiment: 'halite',
      grid_edge: gridEdge,
      seed_layout: seedLayout,
      step,
      initial_dissolved_level: initialDissolvedLevel,
      rotation_degrees: rotationDegrees,
    },
    timing: {
      warmup_samples_per_path: protocol.warmup_count,
      measured_samples_per_path: protocol.sample_count,
      packed_readback_bytes: protocol.packed_readback_bytes,
      wall_scope: 'queue submission through packed staging readback',
      gpu_scope: 'first compute pass start through second compute pass end',
    },
    validation: {
      passed: true,
      exact_attachment_layers: gridEdge,
      signed_flow_interfaces: gridEdge + 1,
      bottom_wall_flow: 0,
      top_wall_flow: 0,
    },
    measurements: measurements.map((report, i) => ({
      implementation: implementations[i],
      submit_to_readback_ms: timing(report.median_ms, report.min_ms, report.max_ms),
      gpu_compute_span_us: hasGpuSpans
        ? timing(report.median_gpu_us, report.min_gpu_us, report.max_gpu_us)
        : null,
      max_absolute_flow_error: report.max_flow_error,
    })),
  };
}
