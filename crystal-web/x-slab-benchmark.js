import { validTiming } from './benchmark-file.js';
import { fixedXSlabEdge, fixedXSlabSweepWidths, splitGrowthDispatch } from './growth-workgroups.js';

const startingStep = 120;
const experiment = 'halite-beryl';
export const xSlabReportName = 'pattern-engine-halite-beryl-x-slab-live.json';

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

function readPartition(report, reserved, boundaryWorkgroup) {
  const { interiorGroups, boundaryGroups, boundaryVoxels } = splitGrowthDispatch(fixedXSlabEdge, reserved);
  const interior = Array.from(report.interior_groups());
  if (!report.split_matches_tiled || report.split_to_tiled_error !== 0 ||
      interior.length !== interiorGroups.length || !interior.every((count, axis) => count === interiorGroups[axis]) ||
      report.boundary_groups !== boundaryGroups || report.boundary_voxels !== boundaryVoxels) {
    throw new Error('The split output or dispatch geometry did not match.');
  }
  return {
    x_layers: fixedXSlabSweepWidths[reserved],
    interior_groups: interior,
    boundary_groups: report.boundary_groups,
    boundary_voxels: report.boundary_voxels,
    boundary_workgroup: boundaryWorkgroup,
    coverage_validated: true,
    max_split_to_tiled_error: report.split_to_tiled_error,
    split_matches_tiled_bytes: report.split_matches_tiled,
  };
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
        format: 'pattern-engine-halite-beryl-x-slab-live',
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
          gpu_wall_scope: 'submission through completion',
          gpu_pass_scope: 'compute pass timestamps',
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

export function renderXSlabTimings(root, report) {
  const { measurements, timing, runtime } = report;
  const body = root.querySelector('tbody');
  const template = root.querySelector('template');
  const rows = measurements.map(({ implementation, split_dispatch, wall_time_ms, gpu_pass_time_ms }) => {
    const row = template.content.firstElementChild.cloneNode(true);
    row.dataset.path = implementation;
    row.querySelector('th').textContent = split_dispatch
      ? `Split · ${split_dispatch.x_layers} layers`
      : implementation === 'gpu-direct' ? 'Whole-grid direct' : 'Full tiled';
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
