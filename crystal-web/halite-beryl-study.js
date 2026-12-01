import { parseBenchmarkFile, validTiming } from './benchmark-file.js';
import {
  fixedXSlabEdge, fixedXSlabStartSteps, fixedXSlabSweepWidths, fixedXSlabWidths,
  growthBoundaryEdges, growthDispatch, splitGrowthDispatch,
} from './growth-workgroups.js';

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

export function validateHaliteBerylPaddingRun(report) {
  const { workload, timing, rows, padded_field_byte_match, measured_at } = report ?? {};
  if (
    workload?.experiment !== 'halite-beryl' || workload.field_edge !== 64 ||
    workload.starting_step !== 96 || workload.rotation_degrees !== 18 ||
    !['halite', 'beryl'].every(mineral => Math.fround(workload.initial_dissolved_levels?.[mineral]) === Math.fround(0.64)) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 || timing.measured_samples !== 11 ||
    padded_field_byte_match !== true || !Number.isFinite(Date.parse(measured_at)) ||
    !Array.isArray(rows) || rows.length !== 4
  ) throw new Error('Unexpected browser padding workload or field validation.');
  const paths = ['direct', 'tiled'];
  const coverage = [64, 65];
  for (const [index, row] of rows.entries()) {
    const path = paths[Math.floor(index / 2)];
    const edge = coverage[index % 2];
    const dispatch = growthDispatch(edge)[path];
    if (
      row?.path !== path || row.coverage_edge !== edge || row.workgroup !== dispatch.shape.join('×') ||
      !Array.isArray(row.workgroups) || row.workgroups.length !== dispatch.groups.length ||
      !dispatch.groups.every((count, axis) => row.workgroups[axis] === count) ||
      row.valid !== true || !validTiming(row.wall_time_ms) || !validTiming(row.gpu_pass_time_ms) ||
      row.gpu_pass_time_ms.min <= 0 || !Number.isFinite(row.max_error) ||
      row.max_error < 0 || row.max_error > 2e-4 || !Number.isFinite(row.inventory_drift) ||
      Math.abs(row.inventory_drift) > 2e-6
    ) throw new Error('Invalid browser padding geometry, timing, or field results.');
  }
  for (const index of [0, 2]) {
    const [normal, padded] = rows.slice(index, index + 2);
    if (normal.max_error !== padded.max_error || normal.inventory_drift !== padded.inventory_drift) {
      throw new Error('The byte-matched fields reported different validation results.');
    }
  }
  return rows;
}

export function summarizeHaliteBerylBrowserPadding(archive, nativePlatforms) {
  const { environment, runs } = archive ?? {};
  if (
    archive?.format !== 'pattern-engine-halite-beryl-browser-padding' || archive.schema_version !== 1 ||
    !/^Chrome\//.test(environment?.chrome) || !/^[a-f0-9]{64}$/.test(environment?.wasm_sha256) ||
    !Array.isArray(runs) || runs.length !== 6
  ) throw new Error('Invalid browser padding archive.');

  const browser = ['radeon', 'geforce'].map(adapter => {
    const repeats = runs.filter(run => run.adapter === adapter);
    if (repeats.length !== 3 || ![1, 2, 3].every(repeat => repeats.some(run => run.repeat === repeat))) {
      throw new Error('Missing or repeated browser padding runs.');
    }
    const timings = repeats.map(({ report, repeat }) => {
      const info = report.environment?.adapter;
      const vendor = adapter === 'radeon' ? 'amd' : 'nvidia';
      if (
        report.repeat !== repeat || report.environment?.chrome !== environment.chrome ||
        info?.vendor !== vendor || info.isFallbackAdapter !== false || info.description !== report.adapter
      ) throw new Error('Unexpected adapter or runtime for the browser padding run.');
      return validateHaliteBerylPaddingRun(report).map(row => row.gpu_pass_time_ms.median);
    });
    return {
      label: adapter === 'radeon' ? 'Radeon · Chrome' : 'RTX 5070 Ti · Chrome',
      paths: Object.fromEntries(['direct', 'tiled'].map((path, index) => {
        const start = index * 2;
        const pairs = timings.map(times => times.slice(start, start + 2));
        return [
          path,
          {
            ms: [0, 1].map(coverage => median(pairs.map(pair => pair[coverage]))),
            change: median(pairs.map(([normal, padded]) => 100 * (padded / normal - 1))),
          },
        ];
      })),
    };
  });
  const native = nativePlatforms.filter(platform => platform.id.startsWith('radeon-')).map(platform => ({
    label: platform.label,
    paths: Object.fromEntries(browserKernels.map(({ nativeId, label }) =>
      [label.toLowerCase(), platform.rows.find(row => row.id === nativeId).padding]
    )),
  }));
  return [browser[0], ...native, browser[1]];
}

const splitPaths = ['direct', 'tiled', 'split'];

function validateSplitRun({ report, adapter, runtime, repeat }, startingStep) {
  const { environment, workload, timing } = report ?? {};
  const vendor = adapter === 'radeon' ? 'amd' : 'nvidia';
  const deviceName = adapter === 'radeon' ? 'Radeon' : 'RTX 5070 Ti';
  if (
    runtime === 'chrome'
      ? report?.repeat !== repeat || environment?.adapter?.vendor !== vendor ||
        environment.adapter.isFallbackAdapter !== false ||
        !environment.adapter.description?.includes(deviceName) || !/^Chrome\//.test(environment.chrome)
      : environment?.backend !== 'Vulkan' || !environment.adapter?.includes(deviceName) ||
        (report.starting_step ?? 96) !== startingStep
  ) throw new Error('Unexpected split benchmark adapter or runtime.');
  if (runtime === 'chrome' && (
    workload?.experiment !== 'halite-beryl' || workload.starting_step !== startingStep || workload.rotation_degrees !== 18 ||
    !Array.isArray(workload.initial_dissolved_levels) || workload.initial_dissolved_levels.length !== 2 ||
    !workload.initial_dissolved_levels.every(level => Number.isFinite(level) && Math.fround(level) === Math.fround(0.64)) ||
    timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 || timing.measured_samples !== 11
  )) throw new Error('Unexpected Chrome split benchmark workload.');
}

function checkedSplitRows(grid, edge, reservedXTiles = 0, paths = splitPaths) {
  const { interiorGroups, boundaryGroups, boundaryVoxels } = splitGrowthDispatch(edge, reservedXTiles);
  if (
    grid?.grid_edge !== edge || !Array.isArray(grid.interior_groups) || grid.interior_groups.length !== 3 ||
    !interiorGroups.every((count, axis) => grid.interior_groups[axis] === count) ||
    grid.boundary_groups !== boundaryGroups || grid.boundary_voxels !== boundaryVoxels ||
    grid.boundary_workgroup !== '128×1×1' || grid.coverage_validated !== true ||
    grid.split_to_tiled_error !== 0 || grid.split_matches_tiled_bytes !== true ||
    !Array.isArray(grid.rows) || grid.rows.length !== paths.length
  ) throw new Error('Invalid split geometry or field validation.');
  if (!grid.rows.every((row, i) =>
    row?.path === paths[i] && validTiming(row.gpu_pass_ms) && row.gpu_pass_ms.min > 0 &&
    validTiming(row.wall_ms) && row.wall_ms.min > 0 &&
    Number.isFinite(row.max_cpu_error) && row.max_cpu_error >= 0 && row.max_cpu_error <= 2e-4 &&
    Number.isFinite(row.max_relative_inventory_drift) &&
    row.max_relative_inventory_drift >= 0 && row.max_relative_inventory_drift <= 2e-6
  )) throw new Error('Invalid split benchmark timings.');
  return grid.rows;
}

function splitTiming(rows, metric, reference = 1, comparison = 2) {
  const samples = rows.map(run => run.map(row => row[metric].median));
  return {
    ms: samples[0].map((_, index) => median(samples.map(times => times[index]))),
    change: median(samples.map(times => 100 * (times[comparison] / times[reference] - 1))),
  };
}

function splitDevices(runs, repeatCount, summarize, startingStep = 96) {
  return ['radeon', 'geforce'].map(adapter => ({
    id: adapter,
    label: adapter === 'radeon' ? 'Radeon' : 'RTX 5070 Ti',
    runtimes: ['vulkan', 'chrome'].map(runtime => {
      const repeats = runs.filter(run => run?.adapter === adapter && run.runtime === runtime);
      if (
        repeats.length !== repeatCount || new Set(repeats.map(run => run.repeat)).size !== repeatCount ||
        !repeats.every(({ repeat }) => Number.isInteger(repeat) && repeat >= 1 && repeat <= repeatCount)
      ) throw new Error('Missing or repeated halite–beryl split runs.');
      repeats.forEach(run => validateSplitRun(run, startingStep));
      return summarize(repeats);
    }),
  }));
}

function isSplitRecipe(workload, timing, startingStep = 96) {
  return workload?.experiment === 'halite-beryl' && workload.starting_step === startingStep &&
    workload.rotation_degrees === 18 &&
    workload.initial_dissolved_levels?.halite === 0.64 && workload.initial_dissolved_levels?.beryl === 0.64 &&
    timing?.steps_per_sample === 24 && timing.warmup_samples === 1 && timing.measured_samples === 11;
}

export function summarizeHaliteBerylSplit(archive) {
  const { workload, timing, runs } = archive ?? {};
  const { grid_edges: gridEdges, repeats_per_condition: repeatCount } = archive?.campaign ?? {
    grid_edges: growthBoundaryEdges,
    repeats_per_condition: 3,
  };
  if (
    archive?.format !== 'pattern-engine-halite-beryl-split' || archive.schema_version !== 1 ||
    !isSplitRecipe(workload, timing) ||
    !Array.isArray(gridEdges) || gridEdges.length === 0 || new Set(gridEdges).size !== gridEdges.length ||
    !gridEdges.every(edge => Number.isInteger(edge) && edge >= 12 && edge <= 160) ||
    !Number.isSafeInteger(repeatCount) || repeatCount < 1 ||
    !Array.isArray(runs) || runs.length !== 4 * repeatCount
  ) throw new Error('Unexpected halite–beryl split archive.');

  return splitDevices(runs, repeatCount, repeats => {
    const grids = repeats.map(({ report, repeat }) => {
      if (!Array.isArray(report.grids) || report.grids.length !== gridEdges.length) {
        throw new Error('Missing split benchmark grids.');
      }
      return new Map(report.grids.map((grid, index) => {
        const edge = gridEdges[(index + repeat - 1) % gridEdges.length];
        return [edge, checkedSplitRows(grid, edge)];
      }));
    });
    return gridEdges.map(edge => {
      const rows = grids.map(run => run.get(edge));
      return { edge, gpu: splitTiming(rows, 'gpu_pass_ms'), wall: splitTiming(rows, 'wall_ms') };
    });
  });
}

export function checkedFixedXSlabRows(report, include40) {
  return [
    ...checkedSplitRows(report.standard, fixedXSlabEdge),
    ...checkedSplitRows(report.wider_x, fixedXSlabEdge, 1, ['split_wider_x']),
    ...(include40 ? checkedSplitRows(report.widest_x, fixedXSlabEdge, 2, ['split_40_x']) : []),
  ];
}

export function summarizeHaliteBerylFixedXSlab(archive) {
  const { campaign, environment, workload, timing, runs } = archive ?? {};
  const repeats = campaign?.repeats_per_condition;
  const startingStep = workload?.starting_step;
  const include40 = archive?.schema_version === 2;
  const widths = include40 ? fixedXSlabSweepWidths : fixedXSlabWidths;
  if (
    archive?.format !== 'pattern-engine-halite-beryl-fixed-x-slab' || (archive.schema_version !== 1 && !include40) ||
    !fixedXSlabStartSteps.includes(startingStep) ||
    !isSplitRecipe(workload, timing, startingStep) || workload.field_edge !== fixedXSlabEdge ||
    !Array.isArray(campaign?.compared_x_slab_widths) ||
    campaign.compared_x_slab_widths.length !== widths.length ||
    !widths.every((width, index) => width === campaign.compared_x_slab_widths[index]) ||
    repeats !== 4 || !Array.isArray(runs) || runs.length !== 4 * repeats ||
    ![environment?.native_sha256, environment?.wasm_sha256].every(hash => /^[a-f0-9]{64}$/.test(hash))
  ) throw new Error('Unexpected halite–beryl fixed X-slab archive.');

  const devices = splitDevices(runs, repeats, trials => {
    const ordered = [...trials].sort((a, b) => a.repeat - b.repeat);
    const rows = ordered.map(({ report }) => checkedFixedXSlabRows(report, include40));
    const summarize = metric => {
      const ranges = rows.map(([, , standard, wider, widest], index) => ({
        repeat: ordered[index].repeat,
        standard: standard[metric],
        wider: wider[metric],
        ...(widest && { widest: widest[metric] }),
      }));
      const overlap = (from, to) => ranges.filter(range =>
        range[from].min <= range[to].max && range[to].min <= range[from].max
      ).length;
      return {
        ...splitTiming(rows, metric, 2, 3),
        ranges,
        overlap: overlap('standard', 'wider'),
        ...(include40 && {
          widestAgainstWider: {
            change: median(ranges.map(({ wider, widest }) => 100 * (widest.median / wider.median - 1))),
            overlap: overlap('wider', 'widest'),
          },
        }),
      };
    };
    return { gpu: summarize('gpu_pass_ms'), wall: summarize('wall_ms') };
  }, startingStep);
  return { devices, repeats, startingStep, widths, fields: runs.length * widths.length };
}
