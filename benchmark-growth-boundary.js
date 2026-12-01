import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  calibrateDispatch,
  calibrationEdges,
  heldOutOrder,
  marginHeldOutEdges,
  predictedDispatch,
  sizeCalibrationEdges,
  sizeHeldOutEdges,
} from './crystal-web/dispatch-calibration.js';
import {
  createBenchmarkFile,
  parseBenchmarkFile,
  validTiming,
} from './crystal-web/benchmark-file.js';
import {
  calibrationSetupCases,
  calibrationSetupTimes,
} from './crystal-web/calibration-setup.js';
import {
  growthBoundaryEdges,
  splitGrowthDispatch,
  splitSweepOrder,
} from './crystal-web/growth-workgroups.js';

const [chrome, adapter, repeat, ...options] = Deno.args;
const preparation = options.includes('--pipeline-preparation');
const split = options.includes('--split');
const splitSweep = options.includes('--split-sweep');
const calibration = options.includes('--dispatch-calibration');
const sizeCalibration = options.includes('--size-calibration');
const marginCalibration = options.includes('--margin-calibration');
const calibrationSetup = options.includes('--calibration-setup');
const adapterSelections = options.filter((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const [selection] = adapterSelections;
const modeCount = Number(preparation) + Number(split) + Number(splitSweep) +
  Number(calibration) + Number(sizeCalibration) + Number(marginCalibration) +
  Number(calibrationSetup);
if (
  !chrome || !adapter?.trim() || !/^[1-3]$/.test(repeat) ||
  adapterSelections.length > 1 || modeCount > 1 ||
  options.length !== adapterSelections.length + modeCount
) {
  throw new Error(
    'Usage: benchmark-growth-boundary.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--pipeline-preparation | --split | --split-sweep | --dispatch-calibration | --size-calibration | --margin-calibration | --calibration-setup]',
  );
}

const flags = ['--enable-webgpu-developer-features'];
if (selection) {
  flags.push(
    '--use-angle=d3d11',
    selection.replace('--adapter-luid=', '--use-adapter-luid='),
  );
}
const offset = Number(repeat) - 1;
const experiments = ['halite', 'mixed', 'chamber'];
const edgeForPreparation = 65;
const splitControls = [12, 68];
const splitPaths = ['direct', 'tiled', 'split'];
const rotate = (items) => items.slice(offset).concat(items.slice(0, offset));

// Run the Wasm benchmark in a tab with no animation or drawing loop.
async function setup() {
  if (document.readyState === 'loading') {
    await new Promise((resolve) =>
      document.addEventListener('DOMContentLoaded', resolve, { once: true })
    );
  }
  if (!navigator.gpu) throw new Error('Chrome requires WebGPU.');
  const requestAdapter = GPU.prototype.requestAdapter;
  let adapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const selected = await requestAdapter.apply(this, args);
    if (selected) {
      const { vendor, architecture, description, isFallbackAdapter } =
        selected.info;
      adapter = { vendor, architecture, description, isFallbackAdapter };
    }
    return selected;
  };
  try {
    const {
      default: init,
      create_lab,
      benchmark_protocol,
      benchmark_seed_levels,
    } = await import('/pkg/pattern_engine.js');
    await init();
    const experiment = 'chamber';
    const seedLevels = Object.fromEntries(
      ['halite', 'mixed', 'chamber'].map((
        name,
      ) => [name, Array.from(benchmark_seed_levels(name))]),
    );
    const values = seedLevels[experiment];
    const [halite, calcite, fluorite] = values;
    const settings = benchmark_protocol();
    const protocol = {
      steps: settings.steps,
      grown_steps: settings.grown_steps,
      sample_count: settings.sample_count,
      rotation_degrees: settings.rotation_degrees,
      field_tolerance: settings.field_tolerance,
      inventory_tolerance: settings.inventory_tolerance,
    };
    settings.free();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 16;
    document.body.append(canvas);
    const lab = await create_lab(
      canvas,
      halite,
      protocol.rotation_degrees,
      'mixed',
      experiment,
      calcite,
      fluorite,
      64,
    );
    const measurementRows = (results) =>
      results.map((result) => {
        const {
          median_ms,
          min_ms,
          max_ms,
          pass_ms,
          min_pass_ms,
          max_pass_ms,
          max_error,
          salt_drift,
          valid,
        } = result;
        return {
          median_ms,
          min_ms,
          max_ms,
          pass_ms,
          min_pass_ms,
          max_pass_ms,
          max_error,
          salt_drift,
          valid,
        };
      });
    globalThis.measureGrowth = async (
      size,
      model = experiment,
      timePipeline = false,
    ) => {
      const timed = timePipeline
        ? await lab.benchmark_with_pipeline_timing(size, model, true)
        : undefined;
      const results = timed?.measurements() ??
        await lab.benchmark(size, model, true);
      try {
        return {
          size,
          measuredAt: new Date().toISOString(),
          workload: size ** 3 * protocol.steps,
          workgroups: [null, lab.direct_workgroup(), lab.tiled_workgroup()],
          pipeline: timed && {
            host_time_ms: timed.tiled_preparation_ms,
            reused: timed.tiled_pipeline_reused,
          },
          results: measurementRows(results),
        };
      } finally {
        results.forEach((result) => result.free());
        timed?.free();
      }
    };
    globalThis.measureSplit = async (size, probe = false, profile = false) => {
      const started = probe ? performance.now() : undefined;
      const report = probe
        ? await lab.calibrate_chamber_dispatch(size)
        : await lab.benchmark_chamber_split(size);
      const probeWall = probe ? performance.now() - started : undefined;
      const results = report.measurements();
      try {
        return {
          grid_edge: size,
          measured_at: new Date().toISOString(),
          interior_groups: Array.from(report.interior_groups()),
          boundary_groups: report.boundary_groups,
          boundary_voxels: report.boundary_voxels,
          boundary_workgroup: report.boundary_workgroup(),
          coverage_validated: true,
          split_to_tiled_error: report.split_to_tiled_error,
          split_matches_tiled_bytes: report.split_matches_tiled,
          sample_count: report.sample_count(),
          ...(probe && {
            probe_wall_ms: probeWall,
            preparation_ms: {
              tiled: report.tiled_preparation_ms,
              boundary: report.boundary_preparation_ms,
            },
          }),
          ...(profile && {
            pipeline_reused: {
              tiled: report.tiled_pipeline_reused,
              boundary: report.boundary_pipeline_reused,
            },
            phases_ms: {
              queue_drain: report.queue_drain_ms,
              field_preparation: report.field_preparation_ms,
              scalar_reference: report.scalar_reference_ms,
              coverage: report.coverage_ms,
              sampling: report.sampling_ms,
              validation: report.validation_ms,
            },
          }),
          results: measurementRows(results),
        };
      } finally {
        results.forEach((result) => result.free());
        report.free();
      }
    };
    return {
      experiment,
      field: 'grown',
      values,
      protocol,
      adapter,
      seedLevels,
    };
  } finally {
    GPU.prototype.requestAdapter = requestAdapter;
  }
}

function validatedBenchmark(settings, grids) {
  const benchmark = createBenchmarkFile({ ...settings, adapter, grids });
  parseBenchmarkFile(JSON.stringify(benchmark));
  if (
    !benchmark.grids.every((grid) =>
      grid.validation_passed &&
      grid.measurements.slice(1).every((path) =>
        path.gpu_pass_time_ms?.median > 0
      )
    )
  ) {
    throw new Error('Every grid requires validated GPU timings.');
  }
  return benchmark;
}

function validatedSplitGrid({ results, ...grid }, protocol) {
  const { grid_edge: edge } = grid;
  const model = splitGrowthDispatch(edge);
  if (
    grid.interior_groups.join() !== model.interiorGroups.join() ||
    grid.boundary_voxels !== model.boundaryVoxels ||
    grid.boundary_groups !== model.boundaryGroups ||
    grid.boundary_workgroup !== '128×1×1' || !grid.coverage_validated ||
    typeof grid.split_matches_tiled_bytes !== 'boolean' ||
    !Number.isFinite(grid.split_to_tiled_error) ||
    grid.split_to_tiled_error < 0 ||
    grid.split_to_tiled_error > protocol.field_tolerance ||
    (model.boundaryVoxels === 0 && !grid.split_matches_tiled_bytes) ||
    results.length !== splitPaths.length
  ) {
    throw new Error(`Invalid split geometry or output on ${edge}³.`);
  }
  const rows = results.map((result, i) => {
    const wall_ms = {
      median: result.median_ms,
      min: result.min_ms,
      max: result.max_ms,
    };
    const gpu_pass_ms = {
      median: result.pass_ms,
      min: result.min_pass_ms,
      max: result.max_pass_ms,
    };
    if (
      !result.valid || !validTiming(wall_ms) || !validTiming(gpu_pass_ms) ||
      gpu_pass_ms.median <= 0
    ) {
      throw new Error(
        `Expected validated ${splitPaths[i]} timings on ${edge}³.`,
      );
    }
    return {
      path: splitPaths[i],
      wall_ms,
      gpu_pass_ms,
      max_cpu_error: result.max_error,
      max_relative_inventory_drift: Math.abs(result.salt_drift),
    };
  });
  return { ...grid, rows };
}

function splitRecipe(settings) {
  return {
    workload: {
      experiment: settings.experiment,
      starting_step: settings.protocol.grown_steps,
      rotation_degrees: settings.protocol.rotation_degrees,
      initial_dissolved_levels: settings.values,
    },
    validation_limits: {
      field_error: settings.protocol.field_tolerance,
      inventory_drift: settings.protocol.inventory_tolerance,
    },
  };
}

const report = await withBenchmarkChrome(chrome, flags, async (send) => {
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    return result.value;
  };
  await send('Page.enable');
  const { errorText } = await send('Page.navigate', {
    url: 'http://127.0.0.1:8080/chamber-progression-data.json',
  });
  if (errorText) {
    throw new Error('Start the local lab server first. ' + errorText);
  }
  const { adapter: info, seedLevels, ...settings } = await evaluate(
    `(${setup})()`,
  );
  if (!info?.vendor || info.isFallbackAdapter) {
    throw new Error('A hardware WebGPU adapter is required.');
  }
  const { product } = await send('Browser.getVersion');
  console.error(`${product} · ${info.vendor} · ${info.architecture}`);
  const environment = { chrome: product, adapter: info, chrome_flags: flags };
  if (calibrationSetup) {
    const calibrationSamples = 3;
    const probes = [];
    for (const condition of calibrationSetupCases) {
      console.error(`Repeat ${repeat} · ${condition.label}`);
      const measured = await evaluate(
        `measureSplit(${condition.edge}, true, true)`,
      );
      if (measured.sample_count !== calibrationSamples) {
        throw new Error('Unexpected calibration sample count.');
      }
      const probe = validatedSplitGrid(measured, settings.protocol);
      calibrationSetupTimes(probe, condition);
      probes.push(probe);
    }
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        calibration_samples: calibrationSamples,
      },
      probes,
    };
  }
  if (calibration || sizeCalibration || marginCalibration) {
    const probeSamples = 3;
    const heldOutSamples = 11;
    const run = async (edge, probe) => {
      console.error(
        `Repeat ${repeat} · ${
          probe ? 'calibration probe' : 'held-out grid'
        } · ${edge}³`,
      );
      const { sample_count, ...grid } = await evaluate(
        `measureSplit(${edge}, ${probe})`,
      );
      if (sample_count !== (probe ? probeSamples : heldOutSamples)) {
        throw new Error('Unexpected calibration or held-out sample count.');
      }
      return validatedSplitGrid(grid, settings.protocol);
    };
    const probes = [];
    for (const edge of calibration ? calibrationEdges : sizeCalibrationEdges) {
      probes.push(await run(edge, true));
    }
    const choice = calibrateDispatch(probes);
    const mode = marginCalibration
      ? 'margin'
      : sizeCalibration
      ? 'size'
      : 'alignment';
    const heldOutEdges = marginCalibration
      ? marginHeldOutEdges
      : sizeCalibration
      ? sizeHeldOutEdges
      : undefined;
    const heldOut = [];
    for (
      const edge of heldOutOrder(Number(repeat), heldOutEdges)
    ) {
      const predictions = predictedDispatch(
        choice,
        edge,
        mode,
      );
      heldOut.push({ ...await run(edge, false), predictions });
    }
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        calibration_samples: probeSamples,
        held_out_samples: heldOutSamples,
      },
      probes,
      held_out: heldOut,
    };
  }
  if (split || splitSweep) {
    const grids = [];
    let measuredSamples;
    const edges = splitSweep
      ? splitSweepOrder(Number(repeat))
      : [...rotate(growthBoundaryEdges), ...splitControls];
    for (const edge of edges) {
      console.error(`Repeat ${repeat} · split chamber · ${edge}³`);
      const measured = await evaluate(`measureSplit(${edge})`);
      const { sample_count, ...grid } = measured;
      measuredSamples ??= sample_count;
      if (
        !Number.isInteger(sample_count) || sample_count < 1 ||
        sample_count !== measuredSamples
      ) {
        throw new Error('Unexpected split benchmark sample count.');
      }
      grids.push(validatedSplitGrid(grid, settings.protocol));
    }
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        measured_samples: measuredSamples,
      },
      grids,
    };
  }
  if (preparation) {
    const cases = [];
    for (const experiment of rotate(experiments)) {
      console.error(
        `Repeat ${repeat} · ${experiment} · ${edgeForPreparation}³`,
      );
      const pair = [];
      for (const reused of [false, true]) {
        const { pipeline, ...result } = await evaluate(
          `measureGrowth(${edgeForPreparation}, ${
            JSON.stringify(experiment)
          }, true)`,
        );
        if (
          pipeline?.reused !== reused ||
          !Number.isFinite(pipeline.host_time_ms) ||
          pipeline.host_time_ms < 0
        ) {
          throw new Error(`Unexpected pipeline preparation for ${experiment}.`);
        }
        const benchmark = validatedBenchmark(
          { ...settings, experiment, values: seedLevels[experiment] },
          [result],
        );
        pair.push({ pipeline, benchmark });
      }
      const [
        { pipeline: first, benchmark },
        { pipeline: reused, benchmark: repeatBenchmark },
      ] = pair;
      cases.push({
        workload: benchmark.workload,
        first: { pipeline: first, grid: benchmark.grids[0] },
        reused: { pipeline: reused, grid: repeatBenchmark.grids[0] },
      });
    }
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      protocol: settings.protocol,
      cases,
    };
  }
  const measured = [];
  for (const edge of rotate(growthBoundaryEdges)) {
    console.error(`Repeat ${repeat} · ${edge}³`);
    measured.push(await evaluate(`measureGrowth(${edge})`));
  }
  return {
    environment,
    repeat: Number(repeat),
    benchmark: validatedBenchmark(settings, measured),
  };
});

console.log(JSON.stringify(report, null, 2));
