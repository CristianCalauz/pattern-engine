import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  calibrateDispatch,
  calibrationEdges,
  fastestDispatch,
  heldOutOrder,
  marginHeldOutEdges,
  minimumProbeLead,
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
  calibrationFixtureHeldOutOrder,
  calibrationFixtureOrder,
  fixtureChoices,
  validateFixturePair,
} from './crystal-web/calibration-fixture.js';
import {
  probeOrderSequence,
  scoreProbeOrderRun,
} from './crystal-web/calibration-order.js';
import {
  sampleBudgetHeldOutOrder,
  sampleBudgetPicks,
  sampleBudgetSequence,
  scoreSampleBudgetRun,
} from './crystal-web/calibration-samples.js';
import {
  scoreTargetCalibrationRun,
  targetCalibrationPicks,
  targetGridOrder,
} from './crystal-web/calibration-target.js';
import {
  scoreSnapshotRun,
  snapshotGridOrder,
  snapshotPicks,
  snapshotRequestOrder,
} from './crystal-web/calibration-snapshot.js';
import {
  playbackCalibrationPicks,
  playbackCalibrationSteps,
  playbackGridOrder,
  scorePlaybackRun,
} from './crystal-web/calibration-playback.js';
import {
  endToEndGridOrder,
  endToEndPolicyOrder,
  scoreEndToEndRun,
} from './crystal-web/calibration-end-to-end.js';
import {
  fixedReuseSchedule,
  recipeReuseEdge,
  recipeReuseRecipes,
  recipeReuseSchedule,
  reuseCycleCount,
  reuseGridOrder,
  scoreRecipeReuseRun,
  scoreReuseRun,
} from './crystal-web/calibration-reuse.js';
import {
  confirmationPicks,
  scoreConfirmationRun,
} from './crystal-web/calibration-confirmation.js';
import {
  fixedXSlabEdge,
  fixedXSlabStartSteps,
  fixedXSlabSweepWidths,
  fixedXSlabWidths,
  growthBoundaryEdges,
  splitGrowthDispatch,
  splitSweepOrder,
} from './crystal-web/growth-workgroups.js';
import { validateHaliteBerylPaddingRun } from './crystal-web/halite-beryl-study.js';
import {
  scoreXSlabCalibrationRun, scoreXSlabReuseRun, scoreXSlabSnapshotRun,
  xSlabCalibrationOrder, xSlabReuseOrder, xSlabSnapshotOrder,
  scoreXSlabSnapshotBudgetRun, xSlabSnapshotBudgetOrder, xSlabSnapshotBudgets,
  xSlabSnapshotBudgetSteps,
  scoreXSlabPreparationRun, xSlabPreparationOrder, xSlabPreparationRequestOrder,
  scoreXSlabGpuReuseRun, xSlabGpuReuseRequests,
  scoreXSlabStageReuseRun, xSlabStageReuseSchedule,
  scoreXSlabSnapshotLimitRun, xSlabSnapshotLimitSchedule,
  scoreXSlabRenderOverlapRun, xSlabRenderOverlapSchedule, xSlabRenderOverlapWorkload,
  scoreXSlabSubmissionSizeRun, xSlabSubmissionSizeSchedule,
  scoreXSlabSliceResponseRun, xSlabSliceResponseWorkload,
  scoreXSlabSliceCadenceRun, xSlabSliceCadenceOrder, xSlabSliceCadenceWorkload,
} from './crystal-web/x-slab-calibration.js';

const [chrome, adapter, repeat, ...options] = Deno.args;
const haliteBeryl = options.includes('--halite-beryl');
const haliteBerylPadding = options.includes('--halite-beryl-padding');
const haliteBerylSplit = options.includes('--halite-beryl-split');
const haliteBerylXSlabWidths = options.includes('--halite-beryl-x-slab-widths');
const haliteBerylXSlab = options.includes('--halite-beryl-x-slab') || haliteBerylXSlabWidths;
const xSlabCalibration = options.includes('--halite-beryl-x-slab-calibration');
const xSlabReuse = options.includes('--halite-beryl-x-slab-reuse');
const xSlabSnapshot = options.includes('--halite-beryl-x-slab-snapshot');
const xSlabFieldPreparation = options.includes('--halite-beryl-x-slab-field-preparation');
const xSlabGpuReuse = options.includes('--halite-beryl-x-slab-gpu-reuse');
const xSlabStageReuse = options.includes('--halite-beryl-x-slab-stage-reuse');
const xSlabSnapshotLimit = options.includes('--halite-beryl-x-slab-snapshot-limit');
const xSlabRenderOverlap = options.includes('--halite-beryl-x-slab-render-overlap');
const xSlabSubmissionSize = options.includes('--halite-beryl-x-slab-submission-size');
const xSlabSliceResponse = options.includes('--halite-beryl-x-slab-slice-response');
const xSlabSliceCadence = options.includes('--halite-beryl-x-slab-slice-cadence');
const includeMidpoint = options.includes('--include-12-step-submissions');
const submissionComparison = xSlabSubmissionSize || xSlabSliceResponse || xSlabSliceCadence;
const renderOverlap = xSlabRenderOverlap || submissionComparison;
const xSlabSampleBudgets = options.includes('--compare-sample-budgets');
const preparation = options.includes('--pipeline-preparation');
const split = options.includes('--split');
const splitSweep = options.includes('--split-sweep');
const calibration = options.includes('--dispatch-calibration');
const sizeCalibration = options.includes('--size-calibration');
const marginCalibration = options.includes('--margin-calibration');
const calibrationSetup = options.includes('--calibration-setup');
const calibrationFixture = options.includes('--calibration-fixture');
const calibrationOrder = options.includes('--calibration-order');
const sampleComparison = options.includes('--calibration-samples');
const confirmationComparison = options.includes('--calibration-confirmation');
const targetCalibration = options.includes('--calibration-target');
const snapshotCalibration = options.includes('--calibration-snapshot');
const playbackCalibration = options.includes('--calibration-playback');
const endToEndCalibration = options.includes('--calibration-end-to-end');
const reuseCalibration = options.includes('--calibration-reuse');
const recipeReuse = options.includes('--calibration-recipe-reuse');
const adapterSelections = options.filter((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const [selection] = adapterSelections;
const splitGridOptions = options.filter((option) => /^--split-grid=\d+$/.test(option));
const splitGridEdges = splitGridOptions.map((option) => Number(option.slice('--split-grid='.length)));
const startStepOptions = options.filter((option) => /^--start-step=\d+$/.test(option));
const xSlabStartingStep = startStepOptions.length
  ? Number(startStepOptions[0].slice('--start-step='.length))
  : xSlabSampleBudgets ? 120 : 96;
const allowedStartSteps = xSlabSampleBudgets ? xSlabSnapshotBudgetSteps : fixedXSlabStartSteps;
const modeCount = Number(preparation) + Number(split) + Number(splitSweep) +
  Number(calibration) + Number(sizeCalibration) + Number(marginCalibration) +
  Number(calibrationSetup) + Number(calibrationFixture) +
  Number(calibrationOrder) + Number(sampleComparison) +
  Number(confirmationComparison) + Number(targetCalibration) +
  Number(snapshotCalibration) + Number(playbackCalibration) +
  Number(endToEndCalibration) + Number(reuseCalibration) + Number(recipeReuse) +
  Number(haliteBeryl) + Number(haliteBerylPadding) + Number(haliteBerylSplit) +
  Number(haliteBerylXSlab) + Number(xSlabCalibration) + Number(xSlabReuse) + Number(xSlabSnapshot) +
  Number(xSlabFieldPreparation) + Number(xSlabGpuReuse) + Number(xSlabStageReuse) +
  Number(xSlabSnapshotLimit) + Number(xSlabRenderOverlap) + Number(xSlabSubmissionSize) +
  Number(xSlabSliceResponse) + Number(xSlabSliceCadence);
const validRepeat =
  sampleComparison || confirmationComparison || endToEndCalibration || includeMidpoint || xSlabSliceResponse || xSlabSliceCadence
    ? /^[1-6]$/
    : calibrationFixture || calibrationOrder || targetCalibration ||
        snapshotCalibration || reuseCalibration || recipeReuse || haliteBerylXSlab ||
        xSlabCalibration || xSlabReuse || xSlabSnapshot || xSlabFieldPreparation || xSlabGpuReuse ||
        xSlabStageReuse || xSlabSnapshotLimit || renderOverlap ||
        splitGridOptions.length > 0
    ? /^[1-4]$/
    : /^[1-3]$/;
if (
  !chrome || !adapter?.trim() ||
  !validRepeat.test(repeat) ||
  adapterSelections.length > 1 || modeCount > 1 ||
  options.length !== adapterSelections.length + splitGridOptions.length + startStepOptions.length + modeCount +
    Number(xSlabSampleBudgets) + Number(includeMidpoint) ||
  (xSlabSampleBudgets && !xSlabSnapshot) ||
  (includeMidpoint && !xSlabSubmissionSize) ||
  startStepOptions.length > 1 || (startStepOptions.length > 0 && !haliteBerylXSlab && !xSlabSampleBudgets) ||
  !allowedStartSteps.includes(xSlabStartingStep) ||
  (splitGridEdges.length > 0 && !haliteBerylSplit) ||
  new Set(splitGridEdges).size !== splitGridEdges.length ||
  splitGridEdges.some(edge => !Number.isInteger(edge) || edge < 12 || edge > 160)
) {
  throw new Error(
    'Usage: benchmark-growth-boundary.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--halite-beryl | --halite-beryl-padding | --halite-beryl-split [--split-grid=EDGE ...] | --halite-beryl-x-slab [--start-step=0|96|120] | --halite-beryl-x-slab-widths [--start-step=0|96|120] | --halite-beryl-x-slab-calibration | --halite-beryl-x-slab-reuse | --halite-beryl-x-slab-snapshot [--compare-sample-budgets [--start-step=0|120|240]] | --halite-beryl-x-slab-field-preparation | --halite-beryl-x-slab-gpu-reuse | --halite-beryl-x-slab-stage-reuse | --halite-beryl-x-slab-snapshot-limit | --halite-beryl-x-slab-render-overlap | --halite-beryl-x-slab-submission-size [--include-12-step-submissions] | --halite-beryl-x-slab-slice-response | --halite-beryl-x-slab-slice-cadence | --pipeline-preparation | --split | --split-sweep | --dispatch-calibration | --size-calibration | --margin-calibration | --calibration-setup | --calibration-fixture | --calibration-order | --calibration-samples | --calibration-confirmation | --calibration-target | --calibration-snapshot | --calibration-playback | --calibration-end-to-end | --calibration-reuse | --calibration-recipe-reuse]',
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

async function setup(labSize = 64, experiment = 'chamber', renderWorkload) {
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
    globalThis.releaseBenchmarkLab?.();
    const seedLevels = Object.fromEntries(
      Array.from(new Set(['halite', 'mixed', 'chamber', experiment]), (name) =>
        [name, Array.from(benchmark_seed_levels(name))]
      ),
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
    const openLab = async (size) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 16;
      document.body.append(canvas);
      try {
        return {
          canvas,
          lab: await create_lab(
            canvas,
            halite,
            protocol.rotation_degrees,
            'mixed',
            experiment,
            calcite,
            fluorite,
            size,
          ),
        };
      } catch (error) {
        canvas.remove();
        throw error;
      }
    };
    if (renderWorkload) {
      document.body.replaceChildren();
      document.body.style.margin = '0';
    }
    const { lab, canvas } = await openLab(labSize);
    const calibrationAdapter = adapter;
    let renderLab;
    let renderCanvas;
    let renderAdapter;
    globalThis.releaseBenchmarkLab = () => {
      delete globalThis.releaseBenchmarkLab;
      renderLab?.free();
      renderCanvas?.remove();
      lab.free();
      canvas.remove();
    };
    if (renderWorkload) {
      try {
        canvas.hidden = true;
        renderCanvas = document.createElement('canvas');
        [renderCanvas.width, renderCanvas.height] = renderWorkload.viewport_px;
        renderCanvas.style.display = 'block';
        document.body.append(renderCanvas);
        const [salt, second, third] = renderWorkload.dissolved_levels;
        renderLab = await create_lab(renderCanvas, salt, renderWorkload.rotation_degrees,
          'mixed', 'chamber', second, third, renderWorkload.grid_edge);
        renderAdapter = adapter;
        if (JSON.stringify(renderAdapter) !== JSON.stringify(calibrationAdapter) ||
            renderLab.adapter() !== lab.adapter()) {
          throw new Error('Rendering and calibration must use the same adapter.');
        }
      } catch (error) {
        globalThis.releaseBenchmarkLab();
        throw error;
      }
    }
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
    globalThis.measureHaliteBerylPadding = async () => {
      const report = await lab.benchmark_halite_beryl_padding();
      const rows = report.measurements();
      try {
        return {
          field_edge: report.field_edge,
          measured_samples: report.sample_count,
          padded_field_byte_match: report.padded_field_byte_match,
          measured_at: new Date().toISOString(),
          rows: rows.map((row, index) => {
            const sample = row.timing();
            try {
              return {
                path: index < 2 ? 'direct' : 'tiled',
                coverage_edge: row.coverage_edge,
                workgroup: row.workgroup(),
                workgroups: Array.from(row.workgroups()),
                wall_time_ms: { min: sample.min_ms, median: sample.median_ms, max: sample.max_ms },
                gpu_pass_time_ms: { min: sample.min_pass_ms, median: sample.pass_ms, max: sample.max_pass_ms },
                max_error: sample.max_error,
                inventory_drift: sample.salt_drift,
                valid: sample.valid,
              };
            } finally {
              sample.free();
            }
          }),
        };
      } finally {
        rows.forEach(row => row.free());
        report.free();
      }
    };
    const measureSplit = async (
      size,
      probe,
      profile,
      benchmark = () =>
        probe
          ? lab.calibrate_chamber_dispatch(size)
          : lab.benchmark_chamber_split(size),
    ) => {
      const started = probe ? performance.now() : undefined;
      const report = await benchmark();
      const probeWall = probe ? performance.now() - started : undefined;
      const results = report.measurements();
      try {
        const data = {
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
        return { report, data };
      } catch (error) {
        report.free();
        throw error;
      } finally {
        results.forEach((result) => result.free());
      }
    };
    async function splitReport(size, probe, profile, compareXSlab, startingStep, include40, benchmark) {
      const { report, data } = await measureSplit(size, probe, profile, benchmark);
      function readPartition(reserved) {
        const wider = report.take_wider_x(reserved);
        if (!wider) throw new Error('Missing the wider X partition.');
        const sample = wider.timing();
        try {
          if (wider.starting_step !== startingStep) throw new Error('The wider partition used a different starting step.');
          return {
            grid_edge: size,
            interior_groups: Array.from(wider.interior_groups()),
            boundary_groups: wider.boundary_groups,
            boundary_voxels: wider.boundary_voxels,
            boundary_workgroup: data.boundary_workgroup,
            coverage_validated: true,
            split_to_tiled_error: wider.split_to_tiled_error,
            split_matches_tiled_bytes: wider.split_matches_tiled,
            results: measurementRows([sample]),
          };
        } finally {
          sample.free();
          wider.free();
        }
      }
      try {
        return compareXSlab ? {
          ...data,
          starting_step: startingStep,
          wider_x: readPartition(1),
          ...(include40 && { widest_x: readPartition(2) }),
        } : data;
      } finally {
        report.free();
      }
    }
    globalThis.measureSplit = (
      size, probe = false, profile = false, compareXSlab = false, startingStep, include40 = false,
    ) => splitReport(
      size, probe, profile, compareXSlab, startingStep, include40,
      experiment === 'halite-beryl'
        ? () => lab.benchmark_halite_beryl_split(size, compareXSlab, startingStep, include40)
        : undefined,
    );
    globalThis.measureXSlabProbe = (size, startingStep) => splitReport(
      size, true, true, true, startingStep, true, () => lab.calibrate_halite_beryl_x_slab(),
    );
    globalThis.measureXSlabReuse = async (size, step, order) => {
      async function prepare() {
        const started = performance.now();
        const fixture = await lab.prepare_halite_beryl_x_slab_fixture();
        return {
          fixture,
          setup: {
            wall_ms: performance.now() - started,
            field_preparation_ms: fixture.field_preparation_ms,
            scalar_reference_ms: fixture.scalar_reference_ms,
          },
        };
      }
      const measure = fixture => splitReport(
        size, true, true, true, step, true, () => lab.calibrate_prepared_halite_beryl_x_slab(fixture),
      );
      const cached = await prepare();
      let rebuilt;
      try {
        const first = await measure(cached.fixture);
        const runs = {};
        for (const phase of order) {
          if (phase === 'rebuilt') {
            rebuilt = await prepare();
            const timed = await measure(rebuilt.fixture);
            timed.probe_wall_ms += rebuilt.setup.wall_ms;
            timed.phases_ms.field_preparation = rebuilt.setup.field_preparation_ms;
            timed.phases_ms.scalar_reference = rebuilt.setup.scalar_reference_ms;
            runs.rebuilt = timed;
          } else {
            runs.cached = await measure(cached.fixture);
          }
        }
        const proof = await lab.verify_halite_beryl_x_slab_reuse(cached.fixture, rebuilt.fixture);
        try {
          return {
            setup: cached.setup,
            rebuild_setup: rebuilt.setup,
            first,
            ...runs,
            byte_comparison: {
              field_bytes: proof.field_bytes,
              restored_field_matches: true,
              scalar_reference_matches: true,
              final_paths_matched: proof.paths_compared,
            },
          };
        } finally {
          proof.free();
        }
      } finally {
        rebuilt?.fixture.free();
        cached.fixture.free();
      }
    };
    async function measurePreparedXSlab(fixture, size, step, phase, useSnapshot, sampleCount, stepsPerSubmission) {
      try {
        const data = await splitReport(
          size, true, true, true, step, true,
          async () => {
            const report = await lab.calibrate_prepared_halite_beryl_x_slab(fixture, useSnapshot, sampleCount, stepsPerSubmission);
            if (stepsPerSubmission !== undefined && report.steps_per_submission !== stepsPerSubmission) {
              report.free();
              throw new Error('Rebuild the browser package for the requested submission size.');
            }
            return report;
          },
        );
        return stepsPerSubmission === undefined ? data : { ...data, steps_per_submission: stepsPerSubmission };
      } catch (error) {
        throw new Error(`${phase} request: ${error.message ?? error}`, { cause: error });
      }
    }
    async function xSlabSnapshotProof(fixture, rebuilt = fixture, stepsPerSubmission) {
      const proof = await lab.verify_halite_beryl_x_slab_reuse(fixture, rebuilt, true, stepsPerSubmission);
      try {
        if (stepsPerSubmission !== undefined && proof.steps_per_submission !== stepsPerSubmission) {
          throw new Error('The byte check used a different submission size.');
        }
        return {
          field_bytes: proof.field_bytes,
          reference_bytes: proof.reference_bytes,
          snapshot_bytes: proof.snapshot_bytes,
          restored_field_matches: true,
          scalar_reference_matches: true,
          final_paths_matched: proof.paths_compared,
          ...(stepsPerSubmission !== undefined && { steps_per_submission: stepsPerSubmission }),
        };
      } finally {
        proof.free();
      }
    }
    globalThis.measureXSlabSnapshot = async (size, step, order, sampleCounts) => {
      const started = performance.now();
      const fixture = await lab.prepare_halite_beryl_x_slab_fixture(step);
      try {
        const setup = {
          wall_ms: performance.now() - started,
          field_preparation_ms: fixture.field_preparation_ms,
          scalar_reference_ms: fixture.scalar_reference_ms,
        };
        const measure = (phase, useSnapshot, sampleCount) =>
          measurePreparedXSlab(fixture, size, step, phase, useSnapshot, sampleCount);
        // Prepare both pipelines and exercise the same five paths before the paired timings.
        await measure('warm-up', false);
        const uploadStarted = performance.now();
        await lab.upload_halite_beryl_x_slab_snapshot(fixture);
        const snapshot_setup_ms = performance.now() - uploadStarted;
        const runs = {};
        for (const phase of order) {
          const useSnapshot = phase === 'snapshot' || phase === 'longer';
          runs[phase] = await measure(phase, useSnapshot, sampleCounts[phase]);
        }
        return { setup, snapshot_setup_ms, ...runs, byte_comparison: await xSlabSnapshotProof(fixture) };
      } finally {
        fixture.free();
      }
    };
    async function warmXSlabPreparation(size) {
      const warm = await lab.prepare_halite_beryl_x_slab_fixture(0);
      try {
        await measurePreparedXSlab(warm, size, 0, 'warm-up', false, 3);
      } finally {
        warm.free();
      }
    }

    async function prepareXSlabFixture(step, useGpu) {
      const started = performance.now();
      const fixture = await lab.prepare_halite_beryl_x_slab_fixture(step, useGpu);
      return {
        fixture,
        setup: {
          wall_ms: performance.now() - started,
          field_preparation_ms: fixture.field_preparation_ms,
          scalar_reference_ms: fixture.scalar_reference_ms,
          gpu_readback_ms: fixture.gpu_readback_ms,
        },
      };
    }

    async function timeXSlabSnapshotUpload(fixture, previous) {
      const started = performance.now();
      if (previous) await lab.replace_halite_beryl_x_slab_snapshot(previous, fixture);
      else await lab.upload_halite_beryl_x_slab_snapshot(fixture);
      return performance.now() - started;
    }

    globalThis.measureXSlabPreparation = async (size, step, order, requestOrder) => {
      await warmXSlabPreparation(size);
      const fixtures = {};
      const preparations = {};
      try {
        for (const method of order) {
          const { fixture, setup } = await prepareXSlabFixture(step, method === 'gpu');
          fixtures[method] = fixture;
          preparations[method] = { setup };
        }

        const proof = lab.compare_halite_beryl_x_slab_preparation(fixtures.scalar, fixtures.gpu);
        let comparison;
        try {
          comparison = {
            starting_field_error: proof.starting_field_error,
            rust_reference_error: proof.rust_reference_error,
            scalar_drift: [proof.scalar_halite_drift, proof.scalar_beryl_drift],
            gpu_drift: [proof.gpu_halite_drift, proof.gpu_beryl_drift],
          };
        } finally {
          proof.free();
        }

        for (const method of order) {
          const fixture = fixtures[method];
          const result = preparations[method];
          result.snapshot_setup_ms = await timeXSlabSnapshotUpload(fixture);
          for (const phase of requestOrder) {
            const probe = phase === 'probe';
            result[phase] = await measurePreparedXSlab(fixture, size, step, method + ' ' + phase, probe, probe ? 3 : 11);
          }
          result.byte_comparison = await xSlabSnapshotProof(fixture);
        }
        return { preparations, comparison };
      } finally {
        for (const fixture of Object.values(fixtures)) fixture.free();
      }
    };
    globalThis.measureXSlabGpuReuse = async (size, step, orders) => {
      await warmXSlabPreparation(size);
      const { fixture: cached, setup } = await prepareXSlabFixture(step, true);
      try {
        const snapshot_setup_ms = await timeXSlabSnapshotUpload(cached);
        const requests = [];
        for (const order of orders) {
          const request = { order };
          let rebuilt;
          try {
            for (const method of order) {
              if (method === 'cached') {
                request.cached = { probe: await measurePreparedXSlab(cached, size, step, 'cached', true, 3) };
              } else {
                const fresh = await prepareXSlabFixture(step, true);
                rebuilt = fresh.fixture;
                request.rebuilt = {
                  setup: fresh.setup,
                  snapshot_setup_ms: await timeXSlabSnapshotUpload(rebuilt),
                  probe: await measurePreparedXSlab(rebuilt, size, step, 'rebuilt', true, 3),
                };
              }
            }
            request.cached.byte_comparison = await xSlabSnapshotProof(cached, rebuilt);
            request.rebuilt.byte_comparison = await xSlabSnapshotProof(rebuilt, cached);
            requests.push(request);
          } finally {
            rebuilt?.free();
          }
        }
        return { cached_setup: { setup, snapshot_setup_ms }, requests };
      } finally {
        cached.free();
      }
    };
    function drawFixedChamber(slicePercent = renderWorkload.slice_percent, trackSubmission) {
      const { yaw, pitch, distance } = renderWorkload.camera;
      return renderLab.frame(0, yaw, pitch, distance, renderWorkload.cut_mode, slicePercent / 100,
        undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, trackSubmission);
    }
    function captureFixedFrames(started, interval) {
      const frames = [];
      let unavailable = 0;
      let stopped = false;
      let pending;
      let wake;
      let sliceTimer;
      let latestInput;
      const slicePlan = interval === undefined ? renderWorkload.slice_plan : renderWorkload.slice_plans[interval];
      const sliceInputs = slicePlan?.map(planned => ({
        ...planned, input_ms: null, frame_index: null, frame_submitted_ms: null, frame_ready_ms: null,
      }));
      function scheduleSlice(index) {
        const input = sliceInputs?.[index];
        if (!input || stopped) return;
        sliceTimer = setTimeout(() => {
          const at = performance.now() - started;
          if (at < input.scheduled_ms) {
            scheduleSlice(index);
            return;
          }
          input.input_ms = at;
          latestInput = input;
          scheduleSlice(index + 1);
        }, Math.ceil(Math.max(0, input.scheduled_ms - (performance.now() - started))));
      }
      scheduleSlice(0);
      const finished = (async () => {
        while (!stopped) {
          await new Promise(resolve => {
            wake = resolve;
            pending = requestAnimationFrame(resolve);
          });
          if (stopped) break;
          const at = performance.now() - started;
          const input = latestInput?.frame_index === null ? latestInput : undefined;
          if (!drawFixedChamber(latestInput?.slice_percent, input ? true : undefined)) {
            unavailable++;
            continue;
          }
          if (input) {
            const submitted = renderLab.frame_submitted_ms();
            if (!Number.isFinite(submitted)) throw new Error('The matching slice frame lacked a submission timestamp.');
            input.frame_index = frames.length;
            input.frame_submitted_ms = submitted - started;
          }
          await renderLab.wait_for_frame();
          const ready = performance.now() - started;
          frames.push([at, ready]);
          if (input) input.frame_ready_ms = ready;
        }
      })();
      // The request can still be running when a render fails. Propagate at teardown.
      finished.catch(() => {});
      return async () => {
        stopped = true;
        cancelAnimationFrame(pending);
        clearTimeout(sliceTimer);
        wake();
        await finished;
        return { frames, unavailable, ...(sliceInputs && { slice_inputs: sliceInputs }) };
      };
    }
    async function renderOnlyWindow(interval) {
      const started = performance.now();
      const endFrames = captureFixedFrames(started, interval);
      await new Promise(resolve => setTimeout(resolve, renderWorkload.render_only_window_ms));
      const wall_ms = performance.now() - started;
      return { wall_ms, rendering: await endFrames(), ...(interval !== undefined && { slice_interval_ms: interval }) };
    }
    async function chamberFingerprint() {
      const state = await renderLab.chamber_calibration_state();
      try {
        return state.field_sha256();
      } finally {
        state.free();
      }
    }
    async function measureStageReuseTrace(size, stages, {
      capacity, snapshotCapacity = capacity, checkHits = true, render, stepsPerSubmission,
    }, intervals) {
      const fixtures = new Map();
      const snapshots = new Set();
      const requests = [];
      let fieldBytes;
      let referenceBytes;
      let snapshotBytes;
      try {
        for (const [index, step] of stages.entries()) {
          const started = performance.now();
          let fixture = fixtures.get(step);
          const hit = fixture !== undefined;
          const snapshotHit = snapshots.has(step);
          let setup = null;
          let snapshot_setup_ms = null;
          let probe;
          let wall_ms;
          let rendering;
          const interval = intervals?.[index];
          const endFrames = render ? captureFixedFrames(started, interval) : null;
          try {
            if (!hit) {
              if (capacity === 1) {
                for (const previous of fixtures.values()) previous.free();
                fixtures.clear();
                snapshots.clear();
              }
              ({ fixture, setup } = await prepareXSlabFixture(step, true));
              fixtures.set(step, fixture);
            }
            if (!snapshotHit) {
              const previous = snapshots.size === snapshotCapacity ? snapshots.values().next().value : undefined;
              snapshot_setup_ms = await timeXSlabSnapshotUpload(fixture, fixtures.get(previous));
              snapshots.delete(previous);
              snapshots.add(step);
            }
            probe = await measurePreparedXSlab(fixture, size, step,
              `${capacity} fixtures, ${snapshotCapacity} snapshots, step ${step}`, true, 3, stepsPerSubmission);
            wall_ms = performance.now() - started;
          } finally {
            if (endFrames) rendering = await endFrames();
          }

          // Keep the independent preparation and byte checks outside the measured request.
          let proof = null;
          if (checkHits || !snapshotHit) {
            const { fixture: fresh } = await prepareXSlabFixture(step, true);
            try {
              proof = await xSlabSnapshotProof(fixture, fresh, stepsPerSubmission);
              ({ field_bytes: fieldBytes, reference_bytes: referenceBytes, snapshot_bytes: snapshotBytes } = proof);
            } catch (error) {
              throw new Error(`Step ${step}, request ${requests.length + 1} byte check: ${error.message ?? error}`, { cause: error });
            } finally {
              fresh.free();
            }
          }
          const retainedGpuBytes = checkHits ? snapshots.size * snapshotBytes :
            [...fixtures.values()].reduce((sum, value) => sum + value.snapshot_bytes(), 0);
          requests.push({
            starting_step: step, hit, setup, snapshot_setup_ms, wall_ms, probe,
            retained_cpu_bytes: fixtures.size * (fieldBytes + referenceBytes),
            retained_gpu_bytes: retainedGpuBytes,
            byte_comparison: proof,
            ...(!checkHits && { snapshot_hit: snapshotHit }),
            ...(render && { rendering }),
            ...(interval !== undefined && { slice_interval_ms: interval }),
          });
        }
        return { capacity, requests, ...(!checkHits && { snapshot_capacity: snapshotCapacity }),
          ...(render !== undefined && { render }),
          ...(stepsPerSubmission !== undefined && { steps_per_submission: stepsPerSubmission }) };
      } finally {
        for (const fixture of fixtures.values()) fixture.free();
      }
    }
    globalThis.measureXSlabStageReuse = async (size, schedule, intervals) => {
      await warmXSlabPreparation(size);
      const controlIntervals = intervals ? intervals.slice(0, 2) : [undefined];
      let renderer;
      if (renderWorkload) {
        await renderLab.advance_chamber(renderWorkload.start_step);
        for (let i = 0; i < renderWorkload.warmup_frames;) {
          await new Promise(requestAnimationFrame);
          if (!drawFixedChamber()) continue;
          await renderLab.wait_for_frame();
          i++;
        }
        renderer = {
          workload: renderWorkload,
          calibration_adapter: calibrationAdapter,
          render_adapter: renderAdapter,
          start_sha256: await chamberFingerprint(),
          render_only: [],
        };
        for (const interval of controlIntervals) renderer.render_only.push(await renderOnlyWindow(interval));
      }
      const patterns = [];
      for (const { pattern, stages, capacities, policies = capacities.map(capacity => ({ capacity })) } of schedule) {
        const traces = [];
        for (const policy of policies) {
          try {
            traces.push(await measureStageReuseTrace(size, stages, policy, intervals));
          } catch (error) {
            const condition = policy.stepsPerSubmission === undefined
              ? `${policy.snapshotCapacity ?? policy.capacity} snapshots`
              : `${policy.stepsPerSubmission} steps per submission`;
            const rendering = policy.render ? 'with rendering' : 'with calibration alone';
            throw new Error(`${pattern}, ${condition} ${rendering}: ${error.message ?? error}`, { cause: error });
          }
        }
        patterns.push({ pattern, traces });
      }
      if (renderer) {
        for (const interval of [...controlIntervals].reverse()) renderer.render_only.push(await renderOnlyWindow(interval));
        renderer.end_sha256 = await chamberFingerprint();
      }
      return { patterns, ...(renderer && { renderer }) };
    };
    globalThis.measureFixturePair = async (size, order) => {
      let first;
      let second;
      try {
        const probe = (method) =>
          measureSplit(
            size,
            true,
            true,
            () => lab.calibrate_chamber_fixture(size, method === 'gpu'),
          );
        first = await probe(order[0]);
        second = await probe(order[1]);
        const [starting, reference] = first.report.compare_calibration_fields(
          second.report,
        );
        return {
          grid_edge: size,
          [order[0]]: first.data,
          [order[1]]: second.data,
          field_error: { starting, reference },
        };
      } finally {
        first?.report.free();
        second?.report.free();
      }
    };
    const measureFingerprintedProbe = async (
      size,
      benchmark,
      conditional = false,
    ) => {
      const { report, data } = await measureSplit(size, true, true, benchmark);
      try {
        data.field_sha256 = await report.calibration_field_sha256();
        if (conditional) {
          const wall_ms = report.confirmation_wall_ms();
          const results = report.confirmation_measurements();
          try {
            data.conditional_wall_ms = data.probe_wall_ms;
            data.probe_wall_ms -= wall_ms ?? 0;
            data.confirmation = results
              ? { wall_ms, results: measurementRows(results) }
              : null;
          } finally {
            results?.forEach((result) => result.free());
          }
        }
        return data;
      } finally {
        report.free();
      }
    };
    globalThis.measureOrderProbe = (size, warmup, previousGrowth) =>
      measureFingerprintedProbe(
        size,
        () => lab.calibrate_chamber_order(warmup, previousGrowth),
      );
    globalThis.measureSampleBudget = (size, count) =>
      measureFingerprintedProbe(
        size,
        () => lab.calibrate_chamber_samples(count, size),
      );
    globalThis.measureConditionalProbe = (size, baseline, minimumLead) =>
      measureFingerprintedProbe(
        size,
        () => lab.calibrate_chamber_confirmation(baseline, minimumLead),
        true,
      );
    globalThis.measureSnapshotPair = async (size, order) => {
      const source = await lab.prepare_calibration_source(size);
      try {
        const pair = { grid_edge: size, order };
        for (const method of order) {
          pair[method] = method === 'scalar'
            ? await globalThis.measureSampleBudget(size, 3)
            : await measureFingerprintedProbe(
              size,
              () => lab.calibrate_resident_chamber(source),
            );
        }
        pair.source_after_sha256 = await lab.calibration_source_sha256(source);
        return pair;
      } finally {
        source.free();
      }
    };
    globalThis.advancePlayback = async (steps, batchSize) => {
      for (let remaining = steps; remaining > 0;) {
        const batch = Math.min(remaining, batchSize);
        await lab.advance_chamber(batch);
        remaining -= batch;
      }
    };
    globalThis.measurePlaybackProbe = (size, count) =>
      measureFingerprintedProbe(
        size,
        () => lab.calibrate_paused_chamber(count),
      );
    globalThis.readPlaybackState = async () => {
      const state = await lab.chamber_calibration_state();
      try {
        return {
          solid_fraction: state.solid_fraction,
          source_after_sha256: state.field_sha256(),
        };
      } finally {
        state.free();
      }
    };
    const paths = ['direct', 'tiled', 'split'];
    const measurePlaybackPick = async (active, size, fastestDispatch) => {
      const { report, data: probe } = await measureSplit(
        size,
        true,
        true,
        () => active.calibrate_paused_chamber(3),
      );
      report.free();
      if (
        probe.results.length !== paths.length ||
        probe.results.some((row) =>
          !row.valid || !Number.isFinite(row.pass_ms) || row.pass_ms <= 0
        )
      ) throw new Error('Cannot apply a dispatch from an invalid probe.');
      const rows = probe.results.map((row, index) => ({
        path: paths[index],
        gpu_pass_ms: { median: row.pass_ms },
      }));
      return { probe, path: fastestDispatch({ ...probe, rows }).path };
    };
    const advanceChamberInterval = async (active, steps, batchSize, path) => {
      for (let remaining = steps; remaining > 0;) {
        const batch = Math.min(remaining, batchSize);
        await active.advance_chamber_with_dispatch(batch, path);
        remaining -= batch;
      }
    };
    const seedDigest = async (active) => {
      const state = await active.chamber_calibration_state();
      try {
        return state.field_sha256();
      } finally {
        state.free();
      }
    };
    globalThis.measureDispatchPlayback = async (
      size,
      order,
      checkpoints,
      batchSize,
    ) => {
      const { fastestDispatch } = await import('/dispatch-calibration.js');
      const adapterLabel = lab.adapter();
      const captures = [];
      try {
        for (const policy of order) {
          const { lab: active, canvas } = await openLab(size);
          try {
            if (active.adapter() !== adapterLabel) {
              throw new Error('Playback adapter changed between policies.');
            }
            const seed_sha256 = await seedDigest(active);
            const segments = [];
            let path = 'direct';
            const started = performance.now();
            for (let index = 0; index < checkpoints.length - 1; index++) {
              const from_step = checkpoints[index];
              const to_step = checkpoints[index + 1];
              let probe = null;
              if (policy === 'retune' || (policy === 'seed' && index === 0)) {
                ({ probe, path } = await measurePlaybackPick(
                  active,
                  size,
                  fastestDispatch,
                ));
              }
              const growthStarted = performance.now();
              await advanceChamberInterval(
                active,
                to_step - from_step,
                batchSize,
                path,
              );
              const growth_wall_ms = performance.now() - growthStarted;
              segments.push({
                from_step,
                to_step,
                path,
                probe,
                growth_wall_ms,
              });
            }
            const wall_ms = performance.now() - started;
            captures.push({
              policy,
              seed_sha256,
              wall_ms,
              segments,
              final: await active.chamber_calibration_state(),
            });
          } finally {
            active.free();
            canvas.remove();
          }
        }
        const direct = captures.find(({ policy }) => policy === 'direct').final;
        return captures.map(({ final, ...capture }) => ({
          ...capture,
          final_field: {
            field_sha256: final.field_sha256(),
            max_error_vs_direct: final.max_difference(direct),
            max_relative_inventory_drift: final.max_inventory_drift,
          },
        }));
      } finally {
        for (const { final } of captures) final.free();
      }
    };
    globalThis.measureResetSeries = async (
      size,
      schedule,
      checkpoints,
      batchSize,
      recipes,
    ) => {
      const { fastestDispatch } = await import('/dispatch-calibration.js');
      const baseline = {
        rotation_degrees: protocol.rotation_degrees,
        initial_dissolved_levels: values,
      };
      const resetRecipe = (
        active,
        { rotation_degrees, initial_dissolved_levels },
      ) => {
        const [salt, calcium, fluoride] = initial_dissolved_levels;
        active.reset(
          salt,
          rotation_degrees,
          'mixed',
          experiment,
          calcium,
          fluoride,
        );
      };
      const labs = {};
      try {
        for (const policy of schedule[0].order) {
          labs[policy] = await openLab(size);
          if (labs[policy].lab.adapter() !== lab.adapter()) {
            throw new Error('Playback adapter changed between policies.');
          }
        }
        const seed_sha256 = {
          direct: await seedDigest(labs.direct.lab),
          cached: await seedDigest(labs.cached.lab),
        };
        if (seed_sha256.direct !== seed_sha256.cached) {
          throw new Error('Reset series must start with matched seeds.');
        }
        const probeStarted = performance.now();
        const { probe, path } = await measurePlaybackPick(
          labs.cached.lab,
          size,
          fastestDispatch,
        );
        const calibration_wall_ms = performance.now() - probeStarted;
        const cycles = [];
        for (const [index, { order, recipe }] of schedule.entries()) {
          const timings = {};
          const states = {};
          try {
            for (const policy of order) {
              const { lab: active } = labs[policy];
              const dispatch = policy === 'direct' ? 'direct' : path;
              const started = performance.now();
              resetRecipe(active, recipe ?? baseline);
              const reset_host_ms = performance.now() - started;
              for (let i = 1; i < checkpoints.length; i++) {
                await advanceChamberInterval(
                  active,
                  checkpoints[i] - checkpoints[i - 1],
                  batchSize,
                  dispatch,
                );
              }
              timings[policy] = {
                wall_ms: performance.now() - started,
                reset_host_ms,
              };
            }
            for (const policy of order) {
              states[policy] = await labs[policy].lab
                .chamber_calibration_state();
            }
            const finalField = (state) => ({
              field_sha256: state.field_sha256(),
              max_relative_inventory_drift: state.max_inventory_drift,
            });
            cycles.push({
              cycle: index + 1,
              first: order[0],
              ...(recipe && { recipe_id: recipe.id }),
              direct: { ...timings.direct, ...finalField(states.direct) },
              cached: {
                ...timings.cached,
                ...finalField(states.cached),
                max_error_vs_direct: states.cached.max_difference(
                  states.direct,
                ),
              },
            });
          } finally {
            for (const state of Object.values(states)) state.free();
          }
        }
        const result = {
          seed_sha256,
          probe,
          path,
          calibration_wall_ms,
          cycles,
        };
        if (recipes.length) {
          // Read both seeds after timing so recipe audits do not warm up playback.
          result.recipe_seed_sha256 = {};
          for (const recipe of recipes) {
            resetRecipe(labs.direct.lab, recipe);
            resetRecipe(labs.cached.lab, recipe);
            result.recipe_seed_sha256[recipe.id] = {
              direct: await seedDigest(labs.direct.lab),
              cached: await seedDigest(labs.cached.lab),
            };
          }
        }
        return result;
      } finally {
        for (const { lab: active, canvas } of Object.values(labs)) {
          active.free();
          canvas.remove();
        }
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

function validatedSplitGrid(
  { results, ...grid }, protocol, { reservedXTiles = 0, paths = splitPaths } = {},
) {
  const { grid_edge: edge } = grid;
  const model = splitGrowthDispatch(edge, reservedXTiles);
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
    results.length !== paths.length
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
        `Expected validated ${paths[i]} timings on ${edge}³.`,
      );
    }
    return {
      path: paths[i],
      wall_ms,
      gpu_pass_ms,
      max_cpu_error: result.max_error,
      max_relative_inventory_drift: Math.abs(result.salt_drift),
    };
  });
  return { ...grid, rows };
}

function validatedConfirmationProbe({ confirmation, ...grid }, protocol) {
  return {
    ...validatedSplitGrid(grid, protocol),
    confirmation: confirmation && {
      wall_ms: confirmation.wall_ms,
      rows:
        validatedSplitGrid({ ...grid, results: confirmation.results }, protocol)
          .rows,
    },
  };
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

function validatedXSlab({ sample_count, starting_step, wider_x, widest_x, ...standard }, protocol, step, count, include40) {
  const baseline = validatedSplitGrid(standard, protocol);
  const wide = validatedSplitGrid(wider_x, protocol, { reservedXTiles: 1, paths: ['split_wider_x'] });
  const widest = include40
    ? validatedSplitGrid(widest_x, protocol, { reservedXTiles: 2, paths: ['split_40_x'] })
    : null;
  if (starting_step !== step || sample_count !== count ||
      [baseline, wide, ...(widest ? [widest] : [])].some(partition =>
        partition.grid_edge !== fixedXSlabEdge || !partition.split_matches_tiled_bytes || partition.split_to_tiled_error !== 0)) {
    throw new Error('The X slab run must use the requested protocol and match full tiling byte for byte.');
  }
  return { standard: baseline, wider_x: wide, ...(widest && { widest_x: widest }) };
}

function timedXSlabReport(measured, protocol, step, count) {
  const { sample_count, probe_wall_ms, preparation_ms, pipeline_reused, phases_ms, steps_per_submission, ...fields } = measured;
  return {
    sample_count,
    starting_step: step,
    request_wall_ms: probe_wall_ms,
    preparation_ms,
    pipeline_reused,
    phases_ms,
    ...(steps_per_submission !== undefined && { steps_per_submission }),
    ...validatedXSlab({ sample_count, ...fields }, protocol, step, count, true),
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
        exceptionDetails.exception?.description ?? exceptionDetails.exception?.value ?? exceptionDetails.text,
      );
    }
    return result.value;
  };
  await send('Page.enable');
  if (renderOverlap) {
    const [width, height] = xSlabRenderOverlapWorkload.viewport_px;
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }
  const { errorText } = await send('Page.navigate', {
    url: 'http://127.0.0.1:8080/chamber-progression-data.json',
  });
  if (errorText) {
    throw new Error('Start the local lab server first. ' + errorText);
  }
  const playbackOrder = playbackCalibration
    ? playbackGridOrder(Number(repeat))
    : [];
  const experiment = haliteBeryl || haliteBerylPadding || haliteBerylSplit || haliteBerylXSlab ||
    xSlabCalibration || xSlabReuse || xSlabSnapshot || xSlabFieldPreparation || xSlabGpuReuse ||
    xSlabStageReuse || xSlabSnapshotLimit || renderOverlap
    ? 'halite-beryl'
    : 'chamber';
  const renderWorkload = xSlabSliceCadence ? xSlabSliceCadenceWorkload :
    xSlabSliceResponse ? xSlabSliceResponseWorkload : renderOverlap ? xSlabRenderOverlapWorkload : null;
  const { adapter: info, seedLevels, ...settings } = await evaluate(
    `(${setup})(${playbackOrder[0] ?? 64}, ${JSON.stringify(experiment)}, ${JSON.stringify(renderWorkload)})`,
  );
  if (!info?.vendor || info.isFallbackAdapter) {
    throw new Error('A hardware WebGPU adapter is required.');
  }
  const { product } = await send('Browser.getVersion');
  console.error(`${product} · ${info.vendor} · ${info.architecture}`);
  const environment = { chrome: product, adapter: info, chrome_flags: flags };
  if (haliteBerylPadding) {
    console.error(`Repeat ${repeat} · fixed 64³ field with 64³ and 65³ coverage`);
    const { field_edge, measured_samples, ...result } = await evaluate('measureHaliteBerylPadding()');
    await evaluate('releaseBenchmarkLab()');
    const { grown_steps, rotation_degrees, steps } = settings.protocol;
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: {
        experiment,
        field_edge,
        starting_step: grown_steps,
        rotation_degrees,
        initial_dissolved_levels: { halite: settings.values[0], beryl: settings.values[1] },
      },
      timing: { steps_per_sample: steps, warmup_samples: 1, measured_samples },
      ...result,
    };
    validateHaliteBerylPaddingRun(report);
    return report;
  }
  if (reuseCalibration || recipeReuse) {
    const batchSize = 64;
    const grids = [];
    const edges = recipeReuse
      ? [recipeReuseEdge]
      : reuseGridOrder(Number(repeat));
    const recipes = recipeReuse ? recipeReuseRecipes : [];
    for (const edge of edges) {
      const schedule = recipeReuse
        ? recipeReuseSchedule(Number(repeat))
        : fixedReuseSchedule(Number(repeat), edge);
      console.error(
        `Repeat ${repeat} · ${edge}³ · ${
          schedule[0].order.join(' then ')
        } · ${reuseCycleCount} resets`,
      );
      const raw = await evaluate(
        `measureResetSeries(${edge}, ${JSON.stringify(schedule)}, ${
          JSON.stringify(playbackCalibrationSteps)
        }, ${batchSize}, ${JSON.stringify(recipes)})`,
      );
      grids.push({
        grid_edge: edge,
        ...raw,
        probe: validatedSplitGrid(raw.probe, settings.protocol),
      });
    }
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: {
        ...workload,
        starting_step: 0,
        ending_step: playbackCalibrationSteps.at(-1),
        ...(recipeReuse && { reset_recipes: recipes }),
      },
      validation_limits,
      timing: {
        checkpoints: playbackCalibrationSteps,
        advance_batch_steps: batchSize,
        probe_samples: 3,
        reset_cycles: reuseCycleCount,
      },
      grids,
    };
    (recipeReuse ? scoreRecipeReuseRun : scoreReuseRun)(run);
    return run;
  }
  if (endToEndCalibration) {
    const batchSize = 64;
    const grids = [];
    for (const edge of endToEndGridOrder(Number(repeat))) {
      const order = endToEndPolicyOrder(Number(repeat), edge);
      console.error(`Repeat ${repeat} · ${edge}³ · ${order.join(' then ')}`);
      const raw = await evaluate(
        `measureDispatchPlayback(${edge}, ${JSON.stringify(order)}, ${
          JSON.stringify(playbackCalibrationSteps)
        }, ${batchSize})`,
      );
      const policies = raw.map(({ segments, ...policy }) => ({
        ...policy,
        segments: segments.map(({ probe, ...segment }) => ({
          ...segment,
          probe: probe ? validatedSplitGrid(probe, settings.protocol) : null,
        })),
      }));
      grids.push({ grid_edge: edge, policies });
    }
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: {
        ...workload,
        starting_step: 0,
        ending_step: playbackCalibrationSteps.at(-1),
      },
      validation_limits,
      timing: {
        checkpoints: playbackCalibrationSteps,
        advance_batch_steps: batchSize,
        probe_samples: 3,
      },
      grids,
    };
    scoreEndToEndRun(run);
    return run;
  }
  if (playbackCalibration) {
    const warmupEdge = 12;
    const batchSize = 64;
    const grids = [];
    for (const [index, edge] of playbackOrder.entries()) {
      if (index) {
        const active = await evaluate(`(${setup})(${edge})`);
        if (JSON.stringify(active.adapter) !== JSON.stringify(info)) {
          throw new Error('The playback adapter changed between grids.');
        }
      }
      const warmup = validatedSplitGrid(
        await evaluate(`measureSplit(${warmupEdge}, true, true)`),
        settings.protocol,
      );
      calibrationSetupTimes(warmup, { edge: warmupEdge, reused: false });
      let early;
      let previousStep = 0;
      const checkpoints = [];
      for (const step of playbackCalibrationSteps) {
        console.error(`Repeat ${repeat} · ${edge}³ · step ${step}`);
        await evaluate(`advancePlayback(${step - previousStep}, ${batchSize})`);
        const probe = validatedSplitGrid(
          await evaluate(`measurePlaybackProbe(${edge}, 3)`),
          settings.protocol,
        );
        const predictions = playbackCalibrationPicks(probe, early);
        early = predictions.early;
        const reference = validatedSplitGrid(
          await evaluate(`measurePlaybackProbe(${edge}, 11)`),
          settings.protocol,
        );
        checkpoints.push({
          step,
          ...await evaluate('readPlaybackState()'),
          predictions,
          probe,
          reference,
        });
        previousStep = step;
      }
      grids.push({ grid_edge: edge, checkpoints });
    }
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, starting_step: 0, playback_path: 'direct' },
      validation_limits,
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        pipeline_warmup_edge: warmupEdge,
        advance_batch_steps: batchSize,
        local_samples: 3,
        reference_samples: 11,
      },
      grids,
    };
    scorePlaybackRun(run);
    return run;
  }
  if (targetCalibration || snapshotCalibration) {
    const [baselineEdge, secondaryEdge] = sizeCalibrationEdges;
    const warmupEdge = 12;
    console.error(`Repeat ${repeat} · warm pipelines at ${warmupEdge}³`);
    const warmup = validatedSplitGrid(
      await evaluate(`measureSplit(${warmupEdge}, true, true)`),
      settings.protocol,
    );
    calibrationSetupTimes(warmup, { edge: warmupEdge, reused: false });
    console.error(
      `Repeat ${repeat} · transfer probes at ${baselineEdge}³ and ${secondaryEdge}³`,
    );
    const baseline = validatedSplitGrid(
      await evaluate(`measureSplit(${baselineEdge}, true, true)`),
      settings.protocol,
    );
    const path = fastestDispatch(baseline).path;
    const secondary = validatedConfirmationProbe(
      await evaluate(
        `measureConditionalProbe(${secondaryEdge}, ${
          JSON.stringify(path)
        }, ${minimumProbeLead})`,
      ),
      settings.protocol,
    );
    const order = (snapshotCalibration ? snapshotGridOrder : targetGridOrder)(
      Number(repeat),
    );
    const targets = [];
    for (const edge of order) {
      if (snapshotCalibration) {
        const requestOrder = snapshotRequestOrder(Number(repeat));
        console.error(
          `Repeat ${repeat} · ${edge}³ · ${requestOrder.join(' then ')}`,
        );
        const measured = await evaluate(
          `measureSnapshotPair(${edge}, ${JSON.stringify(requestOrder)})`,
        );
        const pair = {
          ...measured,
          scalar: validatedSplitGrid(measured.scalar, settings.protocol),
          resident: validatedSplitGrid(measured.resident, settings.protocol),
        };
        targets.push({
          ...pair,
          predictions: snapshotPicks(baseline, secondary, pair),
        });
        continue;
      }
      console.error(`Repeat ${repeat} · ${edge}³ · target probe`);
      const probe = validatedSplitGrid(
        await evaluate(`measureSampleBudget(${edge}, 3)`),
        settings.protocol,
      );
      targets.push({
        ...probe,
        predictions: targetCalibrationPicks(baseline, secondary, probe),
      });
    }
    const references = [];
    for (const edge of [...order].reverse()) {
      console.error(`Repeat ${repeat} · ${edge}³ · independent reference`);
      references.push(
        validatedSplitGrid(
          await evaluate(`measureSampleBudget(${edge}, 11)`),
          settings.protocol,
        ),
      );
    }
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        pipeline_warmup_edge: warmupEdge,
        local_samples: 3,
        reference_samples: 11,
      },
      baseline,
      secondary,
      ...(snapshotCalibration ? { pairs: targets } : { targets }),
      references,
    };
    (snapshotCalibration ? scoreSnapshotRun : scoreTargetCalibrationRun)(run);
    return run;
  }
  if (sampleComparison || confirmationComparison) {
    const [baselineEdge, probeEdge] = sizeCalibrationEdges;
    console.error(`Repeat ${repeat} · baseline at ${baselineEdge}³`);
    const baseline = validatedSplitGrid(
      await evaluate(`measureSplit(${baselineEdge}, true, true)`),
      settings.protocol,
    );
    const baselinePath = fastestDispatch(baseline).path;
    const blocks = [];
    for (const order of sampleBudgetSequence(Number(repeat))) {
      const block = [];
      for (const count of order) {
        const conditional = confirmationComparison && count === 3;
        console.error(
          `Repeat ${repeat} · ${probeEdge}³ · ${
            conditional ? 'conditional confirmation' : `${count} samples`
          }`,
        );
        const grid = await evaluate(
          conditional
            ? `measureConditionalProbe(${probeEdge}, ${
              JSON.stringify(baselinePath)
            }, ${minimumProbeLead})`
            : `measureSampleBudget(${probeEdge}, ${count})`,
        );
        const probe =
          (conditional ? validatedConfirmationProbe : validatedSplitGrid)(
            grid,
            settings.protocol,
          );
        if (conditional) {
          console.error(
            `Repeat ${repeat} · ${
              probe.confirmation ? 'confirmation timed' : 'confirmation skipped'
            }`,
          );
        }
        block.push(probe);
      }
      blocks.push(block);
    }
    const heldOut = [];
    for (const edge of sampleBudgetHeldOutOrder(Number(repeat))) {
      const predictions =
        (confirmationComparison ? confirmationPicks : sampleBudgetPicks)(
          baseline,
          blocks,
          edge,
        );
      console.error(`Repeat ${repeat} · held-out grid · ${edge}³`);
      const grid = validatedSplitGrid(
        await evaluate(`measureSplit(${edge})`),
        settings.protocol,
      );
      heldOut.push({ ...grid, predictions });
    }
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        held_out_samples: 11,
      },
      baseline,
      blocks,
      held_out: heldOut,
    };
    (confirmationComparison ? scoreConfirmationRun : scoreSampleBudgetRun)(run);
    return run;
  }
  if (calibrationOrder) {
    const [baselineEdge, probeEdge] = sizeCalibrationEdges;
    console.error(`Repeat ${repeat} · baseline at ${baselineEdge}³`);
    const baseline = validatedSplitGrid(
      await evaluate(`measureSplit(${baselineEdge}, true, true)`),
      settings.protocol,
    );
    const blocks = [];
    for (
      const { id, warmup, previousGrowth } of probeOrderSequence(Number(repeat))
    ) {
      const probes = [];
      for (const position of [1, 2]) {
        console.error(`Repeat ${repeat} · 33³ · ${id} · request ${position}`);
        const grid = await evaluate(
          `measureOrderProbe(${probeEdge}, ${warmup}, ${previousGrowth})`,
        );
        probes.push(validatedSplitGrid(grid, settings.protocol));
      }
      blocks.push({ condition: id, probes });
    }
    const run = {
      environment,
      adapter,
      repeat: Number(repeat),
      ...splitRecipe(settings),
      timing: {
        steps_per_sample: settings.protocol.steps,
        samples: 3,
        previous_growth_steps: settings.protocol.grown_steps,
      },
      baseline,
      blocks,
    };
    scoreProbeOrderRun(run);
    return run;
  }
  if (calibrationFixture) {
    const order = calibrationFixtureOrder(Number(repeat));
    const recipe = splitRecipe(settings);
    const warmupEdge = 12;
    console.error(`Repeat ${repeat} · warm pipelines at ${warmupEdge}³`);
    const warm = validatedSplitGrid(
      await evaluate(`measureSplit(${warmupEdge}, true, true)`),
      settings.protocol,
    );
    calibrationSetupTimes(warm, { edge: warmupEdge, reused: false });
    const pairs = [];
    for (const edge of sizeCalibrationEdges) {
      console.error(`Repeat ${repeat} · ${edge}³ · ${order.join(' then ')}`);
      const { scalar, gpu, ...pair } = await evaluate(
        `measureFixturePair(${edge}, ${JSON.stringify(order)})`,
      );
      const validated = {
        ...pair,
        scalar: validatedSplitGrid(scalar, settings.protocol),
        gpu: validatedSplitGrid(gpu, settings.protocol),
      };
      validateFixturePair(validated, edge, recipe.validation_limits);
      pairs.push(validated);
    }
    const heldOut = [];
    for (const edge of calibrationFixtureHeldOutOrder(Number(repeat))) {
      const predictions = fixtureChoices(pairs, edge);
      console.error(`Repeat ${repeat} · held-out grid · ${edge}³`);
      const grid = validatedSplitGrid(
        await evaluate(`measureSplit(${edge})`),
        settings.protocol,
      );
      if (grid.sample_count !== 11) {
        throw new Error('Unexpected held-out sample count.');
      }
      heldOut.push({ ...grid, predictions });
    }
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      order,
      ...recipe,
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        pipeline_warmup_edge: warmupEdge,
        calibration_samples: 3,
        held_out_samples: 11,
      },
      pairs,
      held_out: heldOut,
    };
  }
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
  if (xSlabStageReuse || xSlabSnapshotLimit || renderOverlap) {
    const edge = fixedXSlabEdge;
    const repeatNumber = Number(repeat);
    const schedule = submissionComparison
      ? xSlabSubmissionSizeSchedule(repeatNumber, includeMidpoint || xSlabSliceResponse || xSlabSliceCadence) :
      (xSlabRenderOverlap ? xSlabRenderOverlapSchedule :
        xSlabSnapshotLimit ? xSlabSnapshotLimitSchedule : xSlabStageReuseSchedule)(repeatNumber);
    const intervals = xSlabSliceCadence ? xSlabSliceCadenceOrder(repeatNumber) : undefined;
    const order = schedule.map(trace => trace.pattern);
    const conditions = submissionComparison
      ? schedule[0].policies.map(({ stepsPerSubmission }) => `${stepsPerSubmission} steps per submission`)
      : order;
    console.error(`Repeat ${repeat} · ${edge}³ · step ${schedule[0].stages[0]} first · ${conditions.join(' then ')}`);
    if (intervals) console.error(`Slice input intervals (ms) · ${intervals.join(', ')}`);
    const { patterns, renderer } = await evaluate(
      `measureXSlabStageReuse(${edge}, ${JSON.stringify(schedule)}, ${JSON.stringify(intervals)})`,
    );
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: repeatNumber,
      workload: { ...workload, field_edge: edge, starting_step: schedule[0].stages[0], preparation: 'gpu' },
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      validation_limits,
      order,
      ...(renderer && { renderer }),
      patterns: patterns.map(({ pattern, traces }) => ({
        pattern,
        traces: traces.map(({ requests, ...policy }) => ({
          ...policy,
          requests: requests.map(({ probe, ...request }) => ({
            ...request, probe: timedXSlabReport(probe, settings.protocol, request.starting_step, 3),
          })),
        })),
      })),
    };
    if (xSlabSliceCadence) {
      scoreXSlabSliceCadenceRun(report);
    } else if (xSlabSliceResponse) {
      scoreXSlabSliceResponseRun(report);
    } else if (xSlabSubmissionSize) {
      scoreXSlabSubmissionSizeRun(report, includeMidpoint);
    } else {
      (xSlabRenderOverlap ? scoreXSlabRenderOverlapRun :
        xSlabSnapshotLimit ? scoreXSlabSnapshotLimitRun : scoreXSlabStageReuseRun)(report);
    }
    return report;
  }
  if (xSlabGpuReuse) {
    const edge = fixedXSlabEdge;
    const step = 240;
    const orders = Array.from({ length: xSlabGpuReuseRequests }, (_, i) => xSlabReuseOrder(Number(repeat) + i));
    console.error(`Repeat ${repeat} · ${edge}³ at step ${step} · ${orders.map(order => order.join(' then ')).join(' · ')}`);
    const { cached_setup, requests } = await evaluate(
      `measureXSlabGpuReuse(${edge}, ${step}, ${JSON.stringify(orders)})`,
    );
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, field_edge: edge, starting_step: step, preparation: 'gpu' },
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      validation_limits,
      order: orders[0],
      cached_setup,
      requests: requests.map(({ order, cached, rebuilt }) => ({
        order,
        cached: { ...cached, probe: timedXSlabReport(cached.probe, settings.protocol, step, 3) },
        rebuilt: { ...rebuilt, probe: timedXSlabReport(rebuilt.probe, settings.protocol, step, 3) },
      })),
    };
    scoreXSlabGpuReuseRun(report);
    return report;
  }
  if (xSlabFieldPreparation) {
    const edge = fixedXSlabEdge;
    const step = 240;
    const order = xSlabPreparationOrder(Number(repeat));
    const requestOrder = xSlabPreparationRequestOrder(Number(repeat));
    console.error(`Repeat ${repeat} · ${edge}³ at step ${step} · ${order.join(' then ')} · ${requestOrder.join(' then ')}`);
    const { preparations, comparison } = await evaluate(
      `measureXSlabPreparation(${edge}, ${step}, ${JSON.stringify(order)}, ${JSON.stringify(requestOrder)})`,
    );
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, field_edge: edge, starting_step: step, preparation: 'scalar-and-gpu' },
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      validation_limits,
      order,
      request_order: requestOrder,
      comparison,
      preparations: Object.fromEntries(Object.entries(preparations).map(([method, { probe, reference, ...setup }]) =>
        [method, {
          ...setup,
          probe: timedXSlabReport(probe, settings.protocol, step, 3),
          reference: timedXSlabReport(reference, settings.protocol, step, 11),
        }]
      )),
    };
    scoreXSlabPreparationRun(report);
    return report;
  }
  if (xSlabSnapshot) {
    const edge = fixedXSlabEdge;
    const step = xSlabSampleBudgets ? xSlabStartingStep : 120;
    const order = xSlabSampleBudgets
      ? xSlabSnapshotBudgetOrder(Number(repeat))
      : xSlabSnapshotOrder(Number(repeat));
    const sampleCounts = xSlabSampleBudgets ? xSlabSnapshotBudgets : { host: 3, snapshot: 3 };
    console.error(`Repeat ${repeat} · ${edge}³ at step ${step} · ${order.join(' then ')}`);
    const { setup, snapshot_setup_ms, byte_comparison, ...runs } = await evaluate(
      `measureXSlabSnapshot(${edge}, ${step}, ${JSON.stringify(order)}, ${JSON.stringify(sampleCounts)})`,
    );
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, field_edge: edge, starting_step: step, preparation: 'scalar' },
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      validation_limits,
      order,
      setup,
      snapshot_setup_ms,
      byte_comparison,
      ...Object.fromEntries(Object.entries(sampleCounts).map(([phase, count]) =>
        [phase, timedXSlabReport(runs[phase], settings.protocol, step, count)]
      )),
    };
    if (xSlabSampleBudgets) scoreXSlabSnapshotBudgetRun(report, step);
    else scoreXSlabSnapshotRun(report);
    return report;
  }
  if (xSlabReuse) {
    const edge = fixedXSlabEdge;
    const step = 120;
    const order = xSlabReuseOrder(Number(repeat));
    console.error(`Repeat ${repeat} · ${edge}³ at step ${step} · ${order.join(' then ')}`);
    const { first, rebuilt, cached, ...profile } = await evaluate(
      `measureXSlabReuse(${edge}, ${step}, ${JSON.stringify(order)})`,
    );
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, field_edge: edge, starting_step: step, preparation: 'scalar' },
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      validation_limits,
      order,
      ...profile,
      first: timedXSlabReport(first, settings.protocol, step, 3),
      rebuilt: timedXSlabReport(rebuilt, settings.protocol, step, 3),
      cached: timedXSlabReport(cached, settings.protocol, step, 3),
    };
    scoreXSlabReuseRun(report);
    return report;
  }
  if (xSlabCalibration) {
    const edge = fixedXSlabEdge;
    const step = 120;
    const order = xSlabCalibrationOrder(Number(repeat));
    const runs = {};
    for (const phase of order) {
      const probe = phase === 'probe';
      console.error(`Repeat ${repeat} · ${phase} · ${edge}³ at step ${step}`);
      const measured = await evaluate(probe
        ? `measureXSlabProbe(${edge}, ${step})`
        : `measureSplit(${edge}, true, true, true, ${step}, true)`);
      runs[phase] = timedXSlabReport(measured, settings.protocol, step, probe ? 3 : 11);
    }
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    const report = {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, field_edge: edge, starting_step: step, preparation: 'scalar' },
      validation_limits,
      timing: { steps_per_sample: settings.protocol.steps, warmup_samples: 1 },
      order,
      ...runs,
    };
    scoreXSlabCalibrationRun(report);
    return report;
  }
  if (haliteBerylXSlab) {
    const edge = fixedXSlabEdge;
    const widths = haliteBerylXSlabWidths ? fixedXSlabSweepWidths : fixedXSlabWidths;
    console.error(`Repeat ${repeat} · ${widths.join('/')} X layers on the same ${edge}³ halite–beryl field at step ${xSlabStartingStep}`);
    const measured = await evaluate(
      `measureSplit(${edge}, false, false, true, ${xSlabStartingStep}, ${haliteBerylXSlabWidths})`,
    );
    const { sample_count, starting_step } = measured;
    const partitions = validatedXSlab(measured, settings.protocol, xSlabStartingStep, 11, haliteBerylXSlabWidths);
    await evaluate('releaseBenchmarkLab()');
    const { workload, validation_limits } = splitRecipe(settings);
    return {
      environment,
      adapter,
      repeat: Number(repeat),
      workload: { ...workload, starting_step },
      validation_limits,
      timing: {
        steps_per_sample: settings.protocol.steps,
        warmup_samples: 1,
        measured_samples: sample_count,
      },
      ...partitions,
    };
  }
  if (split || splitSweep || haliteBerylSplit) {
    const grids = [];
    let measuredSamples;
    const edges = splitGridEdges.length
      ? splitGridEdges.map((_, i) => splitGridEdges[(i + offset) % splitGridEdges.length])
      : splitSweep
      ? splitSweepOrder(Number(repeat))
      : [...rotate(growthBoundaryEdges), ...(haliteBerylSplit ? [] : splitControls)];
    for (const edge of edges) {
      console.error(`Repeat ${repeat} · ${experiment === 'halite-beryl' ? 'halite–beryl' : 'split chamber'} · ${edge}³`);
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
    if (haliteBerylSplit) await evaluate('releaseBenchmarkLab()');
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
  if (haliteBeryl) await evaluate('releaseBenchmarkLab()');
  return {
    environment,
    repeat: Number(repeat),
    benchmark: validatedBenchmark(settings, measured),
  };
});

console.log(JSON.stringify(report, null, 2));
