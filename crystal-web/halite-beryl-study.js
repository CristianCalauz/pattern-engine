import { parseBenchmarkFile, validTiming } from './benchmark-file.js';
import { growthBoundaryEdges } from './growth-workgroups.js';

const platforms = [
  { id: 'radeon-vulkan', adapter: 'radeon', backend: 'vulkan', label: 'Radeon · Vulkan', padding: true },
  { id: 'radeon-dx12', adapter: 'radeon', backend: 'dx12', label: 'Radeon · Direct3D 12 (DXC)', padding: true },
  { id: 'geforce-vulkan', adapter: 'geforce', backend: 'vulkan', label: 'RTX 5070 Ti · Vulkan', padding: false },
];

const kernels = [
  { id: 'direct-32', label: 'Direct', shape: '32 × 2 × 2' },
  { id: 'direct-16', label: 'Direct', shape: '16 × 4 × 4' },
  { id: 'striped', label: 'Tiled striped' },
  { id: 'cached', label: 'Tiled cached' },
  { id: 'concentrations', label: 'Tiled concentrations' },
];

const rowKey = (kernel, field, coverage) => [kernel, field, coverage].join('/');
const sweep = growthBoundaryEdges.map(edge => [edge, edge]);
const padding = [[64, 64], [64, 65]];

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
}

function readTimings(runs, sizes, repeats, study) {
  if (runs.length !== repeats || !Array.from({ length: repeats }, (_, i) => i + 1).every(
    number => runs.some(run => run.repeat === number)
  )) throw new Error('Missing or repeated halite–beryl benchmark runs.');

  return runs.map(run => {
    if (
      !Array.isArray(run.rows) || run.rows.length !== sizes.length * kernels.length ||
      (study === 'padding' && run.padded_field_byte_match !== true)
    ) throw new Error('Incomplete halite–beryl field validation.');
    const measurements = new Map(run.rows.map(row => [
      rowKey(row.kernel, row.field_edge, row.coverage_edge), row,
    ]));
    for (const { id } of kernels) {
      for (const [field, coverage] of sizes) {
        const key = rowKey(id, field, coverage);
        const row = measurements.get(key);
        if (
          !validTiming(row?.gpu_pass_time_ms) || row.gpu_pass_time_ms.min <= 0 ||
          !validTiming(row.wall_time_ms) ||
          !(row.max_error >= 0 && row.max_error <= 2e-4) ||
          !(row.inventory_drift >= 0 && row.inventory_drift <= 2e-6) ||
          !Number.isFinite(row.max_error) || !Number.isFinite(row.inventory_drift)
        ) throw new Error('Invalid halite–beryl field or timing.');
      }
    }
    return measurements;
  });
}

function kernelMeasurements(kernel, boundaryRuns, paddingRuns) {
  const { id } = kernel;
  const gpuMedian = (times, size) => times.get(rowKey(id, ...size)).gpu_pass_time_ms.median;
  const medians = (runs, sizes) => sizes.map(size =>
    median(runs.map(times => gpuMedian(times, size)))
  );
  const change = (runs, from, to) => median(runs.map(times =>
    100 * (gpuMedian(times, to) / gpuMedian(times, from) - 1)
  ));
  return {
    ...kernel,
    boundaryMs: medians(boundaryRuns, sweep),
    boundaryWallMs: sweep.map(size =>
      median(boundaryRuns.map(times => times.get(rowKey(id, ...size)).wall_time_ms.median))
    ),
    boundaryChange: change(boundaryRuns, [64, 64], [65, 65]),
    padding: paddingRuns.length ? {
      ms: medians(paddingRuns, padding),
      change: change(paddingRuns, [64, 64], [64, 65]),
    } : null,
  };
}

export function summarizeHaliteBerylPerformance(archive) {
  const workload = archive?.workload;
  const timing = archive?.timing;
  if (
    archive?.format !== 'pattern-engine-halite-beryl-performance' || archive.schema_version !== 1 ||
    workload?.experiment !== 'halite-beryl' || workload.starting_step !== 96 ||
    workload.rotation_degrees !== 18 ||
    workload.initial_dissolved_levels?.halite !== 0.64 || workload.initial_dissolved_levels?.beryl !== 0.64 ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 || timing.measured_samples !== 11 ||
    !Array.isArray(archive.runs) || archive.runs.length !== 12
  ) throw new Error('Unexpected halite–beryl benchmark recipe.');

  return platforms.map(({ id, adapter, backend, label, padding: hasPadding }) => {
    const runs = archive.runs.filter(run => run.adapter === adapter && run.backend === backend);
    const boundaryRuns = readTimings(runs.filter(run => run.study === 'boundary'), sweep, 2, 'boundary');
    const paddingRuns = readTimings(runs.filter(run => run.study === 'padding'), padding, hasPadding ? 3 : 0, 'padding');
    return { id, label, rows: kernels.map(kernel => kernelMeasurements(kernel, boundaryRuns, paddingRuns)) };
  });
}

const browserKernels = [
  { nativeId: 'direct-32', browserId: 'gpu-direct', label: 'Direct', shape: '32×2×2' },
  { nativeId: 'striped', browserId: 'gpu-tiled', label: 'Tiled', shape: '16×4×4' },
];

function readBrowserRun(run, acquisition, chrome) {
  const { adapter, repeat } = acquisition;
  const vendor = adapter === 'radeon' ? 'amd' : 'nvidia';
  const info = run?.environment?.adapter;
  const report = parseBenchmarkFile(JSON.stringify(run?.benchmark));
  const { runtime, workload, timing, supported_grid_edges: edges, grids } = report;
  const expectedEdges = growthBoundaryEdges.map((_, index) =>
    growthBoundaryEdges[(index + repeat - 1) % growthBoundaryEdges.length]
  );
  if (
    run.repeat !== repeat || run.environment.chrome !== chrome || info?.vendor !== vendor ||
    info.isFallbackAdapter !== false || info.description !== runtime.adapter ||
    runtime.host !== 'Rust/WebAssembly' || runtime.gpu_api !== 'WebGPU' || report.schema_version !== 1 ||
    workload.experiment !== 'halite-beryl' || workload.starting_field !== 'grown' ||
    workload.starting_step !== 96 || workload.rotation_degrees !== 18 || workload.seed_layout !== 'one-per-mineral' ||
    !Object.values(workload.initial_dissolved_levels).every(level => Math.fround(level) === Math.fround(0.64)) ||
    timing.steps_per_sample !== 24 || timing.warmup_samples !== 1 || timing.measured_samples !== 5 ||
    timing.gpu_wall_scope !== 'submission through completion' || timing.gpu_pass_scope !== 'compute pass timestamps' ||
    grids.length !== expectedEdges.length || edges.join() !== expectedEdges.join() ||
    !grids.every((grid, index) => grid.grid_edge === expectedEdges[index] && grid.validation_passed)
  ) throw new Error('Unexpected halite–beryl browser benchmark settings or adapter.');

  for (const { measurements } of grids) {
    for (const { browserId, shape } of browserKernels) {
      const row = measurements.find(row => row.implementation === browserId);
      if (
        row?.workgroup !== shape || !(row.gpu_pass_time_ms?.min > 0) ||
        !(row.wall_time_ms.median > 0) ||
        row.validation.max_absolute_field_error > 2e-4 ||
        row.validation.max_absolute_relative_inventory_drift > 2e-6
      ) throw new Error('Unexpected browser kernel geometry or field validation.');
    }
  }
  return grids;
}

export function summarizeHaliteBerylBrowser(archive, nativePlatforms) {
  const { environment, runs } = archive ?? {};
  if (
    archive?.format !== 'pattern-engine-halite-beryl-browser' || archive.schema_version !== 1 ||
    !/^Chrome\//.test(environment?.chrome) || !/^[a-f0-9]{64}$/.test(environment?.wasm_sha256) ||
    !Array.isArray(runs) || runs.length !== 6
  ) throw new Error('Invalid halite–beryl browser archive.');

  return ['radeon', 'geforce'].map(adapter => {
    const repeats = runs.filter(run => run.adapter === adapter);
    if (repeats.length !== 3 || ![1, 2, 3].every(repeat => repeats.some(run => run.repeat === repeat))) {
      throw new Error('Missing or repeated halite–beryl browser runs.');
    }
    const browser = repeats.map(run => readBrowserRun(run.report, run, environment.chrome));
    const native = nativePlatforms.find(platform => platform.id === `${adapter}-vulkan`);
    const rows = growthBoundaryEdges.flatMap((edge, index) => browserKernels.map(({ nativeId, browserId, label }) => {
      const reference = native.rows.find(row => row.id === nativeId);
      const timings = browser.map(grids => grids.find(grid => grid.grid_edge === edge)
        .measurements.find(row => row.implementation === browserId));
      return {
        edge,
        label,
        gpu: [reference.boundaryMs[index], median(timings.map(row => row.gpu_pass_time_ms.median))],
        wall: [reference.boundaryWallMs[index], median(timings.map(row => row.wall_time_ms.median))],
      };
    }));
    return { id: adapter, label: native.label.split(' · ')[0], rows };
  });
}
