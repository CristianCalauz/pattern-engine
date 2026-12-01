import { validTiming } from './benchmark-file.js';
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
    const times = new Map();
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
        times.set(key, row.gpu_pass_time_ms.median);
      }
    }
    return times;
  });
}

function kernelMeasurements(kernel, boundaryRuns, paddingRuns) {
  const { id } = kernel;
  const medians = (runs, sizes) => sizes.map(([field, coverage]) =>
    median(runs.map(times => times.get(rowKey(id, field, coverage))))
  );
  const change = (runs, from, to) => median(runs.map(times =>
    100 * (times.get(rowKey(id, ...to)) / times.get(rowKey(id, ...from)) - 1)
  ));
  return {
    ...kernel,
    boundaryMs: medians(boundaryRuns, sweep),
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
