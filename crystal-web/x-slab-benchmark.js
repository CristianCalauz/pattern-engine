import { validTiming } from './benchmark-file.js';
import { fixedXSlabEdge, fixedXSlabSweepWidths, growthDispatch, splitGrowthDispatch } from './growth-workgroups.js';

const startingStep = 120;
const experiment = 'halite-beryl';
const format = 'pattern-engine-halite-beryl-x-slab-live';
const timingScopes = {
  gpu_wall_scope: 'submission through completion',
  gpu_pass_scope: 'compute pass timestamps',
};
export const xSlabReportName = format + '.json';
export const xSlabFileLimit = 64 * 1024;
const paths = [
  { id: 'gpu-direct', label: 'Whole-grid direct' },
  { id: 'gpu-tiled', label: 'Full tiled' },
  ...fixedXSlabSweepWidths.map(width => ({ id: 'gpu-split-' + width, label: `${width}-layer split` })),
];

function readTiming(sample, implementation, workgroup) {
  const wall = { median: sample.median_ms, min: sample.min_ms, max: sample.max_ms };
  const gpu = sample.pass_ms == null ? null : {
    median: sample.pass_ms, min: sample.min_pass_ms, max: sample.max_pass_ms,
  };
  if (!sample.valid || !validTiming(wall) || (gpu && !validTiming(gpu))) {
    throw new Error(`${implementation} did not return validated timings.`);
  }
  return {
    implementation,
    workgroup,
    wall_time_ms: wall,
    gpu_pass_time_ms: gpu,
    validation: {
      passed: sample.valid,
      max_absolute_field_error: sample.max_error,
      max_absolute_relative_inventory_drift: Math.abs(sample.salt_drift),
    },
  };
}

function matchesPartition(split, reserved) {
  const { interiorGroups, boundaryGroups, boundaryVoxels } = splitGrowthDispatch(fixedXSlabEdge, reserved);
  return split?.x_layers === fixedXSlabSweepWidths[reserved] &&
    Array.isArray(split.interior_groups) && split.interior_groups.length === interiorGroups.length &&
    interiorGroups.every((count, axis) => count === split.interior_groups[axis]) &&
    split.boundary_groups === boundaryGroups && split.boundary_voxels === boundaryVoxels &&
    split.boundary_workgroup === '128×1×1' && split.coverage_validated === true &&
    split.split_matches_tiled_bytes === true && split.max_split_to_tiled_error === 0;
}

function readPartition(report, reserved, boundaryWorkgroup) {
  const split = {
    x_layers: fixedXSlabSweepWidths[reserved],
    interior_groups: Array.from(report.interior_groups()),
    boundary_groups: report.boundary_groups,
    boundary_voxels: report.boundary_voxels,
    boundary_workgroup: boundaryWorkgroup,
    coverage_validated: true,
    max_split_to_tiled_error: report.split_to_tiled_error,
    split_matches_tiled_bytes: report.split_matches_tiled,
  };
  if (!matchesPartition(split, reserved)) {
    throw new Error('The split output or dispatch geometry did not match.');
  }
  return split;
}

function readWiderSplit(report, reserved, boundary, tiled) {
  const wider = report.take_wider_x(reserved);
  if (!wider) throw new Error('The benchmark did not return every X slab width.');
  try {
    if (wider.starting_step !== startingStep) throw new Error('The splits did not use the same starting step.');
    const partition = readPartition(wider, reserved, boundary);
    const sample = wider.timing();
    try {
      return { ...readTiming(sample, 'gpu-split-' + partition.x_layers, tiled), split_dispatch: partition };
    } finally {
      sample.free();
    }
  } finally {
    wider.free();
  }
}

export async function measureXSlabWidths(lab, protocol, levels) {
  const adapter = lab.adapter();
  const direct = lab.direct_workgroup();
  const tiled = lab.tiled_workgroup();
  const report = await lab.benchmark_halite_beryl_split(fixedXSlabEdge, true, startingStep, true);
  try {
    const samples = report.measurements();
    try {
      const sampleCount = report.sample_count();
      if (samples.length !== 3 || sampleCount !== protocol.split_sample_count) {
        throw new Error('The benchmark did not return the expected samples.');
      }
      const boundary = report.boundary_workgroup();
      const partition = readPartition(report, 0, boundary);
      return {
        format,
        schema_version: 1,
        measured_at: new Date().toISOString(),
        runtime: { adapter, host: 'Rust/WebAssembly', gpu_api: 'WebGPU' },
        workload: {
          experiment,
          field_edge: fixedXSlabEdge,
          starting_step: startingStep,
          rotation_degrees: protocol.rotation_degrees,
          initial_dissolved_levels: { halite: levels[0], beryl: levels[1] },
          seed_layout: 'one-per-mineral',
          preparation: 'scalar',
        },
        timing: {
          steps_per_sample: protocol.steps,
          warmup_samples: 1,
          measured_samples: sampleCount,
          voxel_updates_per_sample: fixedXSlabEdge ** 3 * protocol.steps,
          ...timingScopes,
        },
        validation_limits: {
          max_absolute_field_error: protocol.field_tolerance,
          max_absolute_relative_inventory_drift: protocol.inventory_tolerance,
        },
        measurements: [
          readTiming(samples[0], 'gpu-direct', direct),
          readTiming(samples[1], 'gpu-tiled', tiled),
          { ...readTiming(samples[2], 'gpu-split-' + partition.x_layers, tiled), split_dispatch: partition },
          ...fixedXSlabSweepWidths.slice(1).map((_, i) => readWiderSplit(report, i + 1, boundary, tiled)),
        ],
      };
    } finally {
      samples.forEach(sample => sample.free());
    }
  } finally {
    report.free();
  }
}

export function parseXSlabReport(text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    throw new Error('Choose a valid JSON file exported by the live X slab benchmark.');
  }
  if (report?.format !== format || report.schema_version !== 1) {
    throw new Error('Choose a version 1 result from the live X slab benchmark.');
  }
  const { workload, timing, runtime, measurements, validation_limits: limits } = report;
  const levels = workload?.initial_dissolved_levels;
  if (workload?.experiment !== experiment || workload.field_edge !== fixedXSlabEdge ||
      workload.starting_step !== startingStep || workload.rotation_degrees !== 18 ||
      workload.seed_layout !== 'one-per-mineral' || workload.preparation !== 'scalar' ||
      ![levels?.halite, levels?.beryl].every(value =>
        Number.isFinite(value) && Math.fround(value) === Math.fround(0.64))) {
    throw new Error('This comparison needs the fixed 104³ halite–beryl field at step 120.');
  }
  if (timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 || timing.measured_samples !== 11 ||
      timing.voxel_updates_per_sample !== fixedXSlabEdge ** 3 * 24 ||
      Object.entries(timingScopes).some(([key, value]) => timing[key] !== value)) {
    throw new Error('The sample counts or timing scopes differ from the recorded width sweep.');
  }
  if (runtime?.host !== 'Rust/WebAssembly' || runtime.gpu_api !== 'WebGPU' ||
      typeof runtime.adapter !== 'string' || !runtime.adapter.trim()) {
    throw new Error('The report is missing its WebGPU runtime or adapter label.');
  }
  const fieldLimit = limits?.max_absolute_field_error;
  const inventoryLimit = limits?.max_absolute_relative_inventory_drift;
  if (!Number.isFinite(fieldLimit) || Math.fround(fieldLimit) !== Math.fround(2e-4) || inventoryLimit !== 2e-6) {
    throw new Error('The validation limits differ from the recorded width sweep.');
  }
  const { direct, tiled } = growthDispatch(fixedXSlabEdge);
  if (!Array.isArray(measurements) || measurements.length !== paths.length ||
      !paths.every(({ id }, i) => {
        const row = measurements[i];
        return row?.implementation === id && row.workgroup === (i === 0 ? direct : tiled).shape.join('×') &&
          (i < 2 ? row.split_dispatch === undefined : matchesPartition(row.split_dispatch, i - 2));
      })) {
    throw new Error('The five paths or their workgroup geometry differ from the recorded width sweep.');
  }
  if (!measurements.every(({ wall_time_ms, gpu_pass_time_ms, validation }) =>
      validTiming(wall_time_ms) && (gpu_pass_time_ms === null || validTiming(gpu_pass_time_ms)) &&
      validation?.passed === true &&
      Number.isFinite(validation.max_absolute_field_error) && validation.max_absolute_field_error >= 0 &&
      validation.max_absolute_field_error <= fieldLimit &&
      Number.isFinite(validation.max_absolute_relative_inventory_drift) &&
      validation.max_absolute_relative_inventory_drift >= 0 &&
      validation.max_absolute_relative_inventory_drift <= inventoryLimit)) {
    throw new Error('All five paths need valid timing ranges and passing field and inventory checks.');
  }
  return report;
}

export function compareXSlabTimings(report, baseline, metric) {
  const scope = metric === 'gpu' ? 'gpu_pass_time_ms' : 'wall_time_ms';
  return paths.map(({ id, label }, i) => {
    const local = report.measurements[i][scope];
    const recorded = baseline[metric].ms[i];
    const change = local && 100 * (local.median / recorded - 1);
    return { id, label, local, recorded, change: Number.isFinite(change) ? change : null };
  });
}

export function renderXSlabTimings(root, report) {
  const { measurements, timing, runtime } = report;
  const body = root.querySelector('tbody');
  const template = root.querySelector('template');
  const rows = measurements.map(({ implementation, wall_time_ms, gpu_pass_time_ms }, i) => {
    const row = template.content.firstElementChild.cloneNode(true);
    row.dataset.path = implementation;
    row.querySelector('th').textContent = paths[i].label;
    for (const [cell, stats] of [[row.cells[1], wall_time_ms], [row.cells[2], gpu_pass_time_ms]]) {
      cell.querySelector('strong').textContent = stats ? stats.median.toFixed(3) : 'Unavailable';
      cell.querySelector('small').textContent = stats ? `${stats.min.toFixed(3)} – ${stats.max.toFixed(3)}` : '';
    }
    return row;
  });
  body.replaceChildren(...rows);
  root.querySelector('#x-slab-device').textContent = runtime.adapter;
  root.querySelector('#x-slab-timing-note').textContent =
    `Median and range of ${timing.measured_samples} samples per path, in milliseconds.`;
}
