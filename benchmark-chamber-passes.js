import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  earlyEmptySpaceCases,
  earlyEmptySpaceWorkload,
  measureEarlyEmptySpace,
  scoreEarlyEmptySpace,
} from './crystal-web/empty-space-early.js';
import {
  compareEmptySpaceFrame,
  emptySpaceCases,
  measureEmptySpace,
  scoreEmptySpaceRun,
} from './crystal-web/empty-space-benchmark.js';
import {
  emptySpaceReuseCases,
  emptySpaceReuseWorkload,
  measureEmptySpaceReuse,
  scoreEmptySpaceReuseRun,
} from './crystal-web/empty-space-reuse.js';
import {
  emptySpaceStageCases,
  emptySpaceStageRepeats,
  emptySpaceStageWorkload,
  measureEmptySpaceStages,
  scoreEmptySpaceStages,
} from './crystal-web/empty-space-stages.js';
import {
  chamberPassSlices,
  chamberPassWorkload,
  chamberPlaybackSizeOrder,
  liveDispatchRepeats,
  scoreChamberPassRun,
} from './crystal-web/live-dispatch.js';
import {
  captureRayMarch,
  rayMarchCaptureOrder,
  refinementFootprintCaptureOrder,
  refinementFootprintEncoding,
  shadingFootprintCaptureOrder,
  shadingFootprintEncoding,
  trilinearCaptureOrder,
  trilinearEncoding,
  validateRayMarchRun,
} from './crystal-web/ray-march-study.js';
import { serveAsset } from './serve.js';
import {
  cameraBasisModes,
  fixedShadingModes,
  indexedViewReadModes,
  measureViewReads,
  refinementCacheModes,
  scoreViewReads,
  shadingCornerModes,
  vertexCameraModes,
  viewReadCases,
  viewReadWorkload,
} from './crystal-web/view-reads-study.js';

const [chrome, adapter, repeatArg, ...options] = Deno.args;
const selection = options.find((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const comparisonModes = {
  '--empty-space': {
    order: emptySpaceCases,
    measure: measureEmptySpace,
    score: scoreEmptySpaceRun,
  },
  '--empty-space-reuse': {
    order: emptySpaceReuseCases,
    workload: emptySpaceReuseWorkload,
    measure: measureEmptySpaceReuse,
    score: scoreEmptySpaceReuseRun,
  },
  '--empty-space-stages': {
    order: emptySpaceStageCases,
    workload: emptySpaceStageWorkload,
    repeats: emptySpaceStageRepeats,
    measure: measureEmptySpaceStages,
    score: scoreEmptySpaceStages,
  },
  '--empty-space-early': {
    order: earlyEmptySpaceCases,
    workload: earlyEmptySpaceWorkload,
    measure: measureEarlyEmptySpace,
    score: scoreEarlyEmptySpace,
  },
  '--view-reads': {
    order: viewReadCases,
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: scoreViewReads,
  },
  '--view-reads=indexed': {
    order: (repeat) => viewReadCases(repeat, indexedViewReadModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, indexedViewReadModes),
  },
  '--camera-basis': {
    order: (repeat) => viewReadCases(repeat, cameraBasisModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, cameraBasisModes),
  },
  '--vertex-camera': {
    order: (repeat) => viewReadCases(repeat, vertexCameraModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, vertexCameraModes),
  },
  '--shading-corners': {
    order: (repeat) => viewReadCases(repeat, shadingCornerModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, shadingCornerModes),
  },
  '--shading-corners=fixed': {
    order: (repeat) => viewReadCases(repeat, fixedShadingModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, fixedShadingModes),
  },
  '--refinement-cache': {
    order: (repeat) => viewReadCases(repeat, refinementCacheModes),
    workload: viewReadWorkload,
    measure: measureViewReads,
    score: (run) => scoreViewReads(run, refinementCacheModes),
  },
  '--ray-march': {
    order: rayMarchCaptureOrder,
    workload: viewReadWorkload,
    measure: captureRayMarch,
    score: validateRayMarchRun,
    timestamps: false,
  },
  '--trilinear-samples': {
    order: trilinearCaptureOrder,
    workload: viewReadWorkload,
    measure: captureRayMarch,
    score: (run) => {
      if (run.encoding !== trilinearEncoding) {
        throw new Error(
          'The diagnostic did not return packed trilinear counts.',
        );
      }
      return validateRayMarchRun(run);
    },
    timestamps: false,
  },
  '--shading-footprint': {
    order: shadingFootprintCaptureOrder,
    workload: viewReadWorkload,
    measure: captureRayMarch,
    score: (run) => {
      if (run.encoding !== shadingFootprintEncoding) {
        throw new Error(
          'The diagnostic did not return a packed shading footprint.',
        );
      }
      return validateRayMarchRun(run);
    },
    timestamps: false,
  },
  '--refinement-footprint': {
    order: refinementFootprintCaptureOrder,
    workload: viewReadWorkload,
    measure: captureRayMarch,
    score: (run) => {
      if (run.encoding !== refinementFootprintEncoding) {
        throw new Error(
          'The diagnostic did not return a packed refinement footprint.',
        );
      }
      return validateRayMarchRun(run);
    },
    timestamps: false,
  },
};
const modes = options.filter((option) =>
  Object.hasOwn(comparisonModes, option)
);
const mode = comparisonModes[modes[0]];
const repeat = Number(repeatArg);
if (
  !chrome || !adapter?.trim() ||
  !(mode?.repeats ?? liveDispatchRepeats).includes(repeat) ||
  modes.length > 1 ||
  options.length !== Number(Boolean(selection)) + modes.length
) {
  throw new Error(
    'Usage: benchmark-chamber-passes.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--empty-space | --empty-space-reuse | --empty-space-stages | --empty-space-early | --view-reads | --view-reads=indexed | --camera-basis | --vertex-camera | --ray-march | --trilinear-samples | --shading-corners | --shading-corners=fixed | --shading-footprint | --refinement-cache | --refinement-footprint]',
  );
}
const flags = [
  '--enable-webgpu-developer-features',
  ...(selection
    ? [
      '--use-angle=d3d11',
      selection.replace('--adapter-luid=', '--use-adapter-luid='),
    ]
    : []),
];
const order = (mode?.order ?? chamberPlaybackSizeOrder)(repeat);
const workload = mode?.workload ?? chamberPassWorkload;
const measureComparison = mode?.measure;

async function measure(
  workload,
  order,
  slices,
  repeat,
  timestamps,
  measureComparison,
  compareFrame,
) {
  if (document.readyState === 'loading') {
    await new Promise((resolve) =>
      document.addEventListener('DOMContentLoaded', resolve, { once: true })
    );
  }
  if (!navigator.gpu) throw new Error('Chrome requires a WebGPU adapter.');
  let adapterInfo;
  const requestAdapter = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await requestAdapter.apply(this, args);
    if (adapter) {
      const { vendor, architecture, description, isFallbackAdapter } =
        adapter.info;
      adapterInfo = { vendor, architecture, description, isFallbackAdapter };
    }
    return adapter;
  };

  const { default: init, create_lab } = await import('/pkg/pattern_engine.js');
  await init();
  const {
    grid_edge: edge,
    rotation_degrees: rotation,
    dissolved_levels: [halite, calcite, fluorite],
    start_step: startStep,
    steps_per_growth_frame: batch,
    warmup_render_frames: warmup,
    camera: { yaw, pitch, distance },
    cut_mode: cut,
    start_slice_percent: startSlice,
  } = workload;
  const canvas = document.querySelector('canvas');
  [canvas.width, canvas.height] = order[0].viewport_px;
  const recipe = [halite, rotation, 'mixed', 'chamber', calcite, fluorite];
  const lab = await create_lab(canvas, ...recipe, edge);

  async function advance(steps) {
    for (let remaining = steps; remaining > 0;) {
      const count = Math.min(64, remaining);
      await lab.advance_chamber(count);
      remaining -= count;
    }
  }

  async function draw(steps, slice, tiled, timing) {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (
        lab.frame(
          steps,
          yaw,
          pitch,
          distance,
          cut,
          slice / 100,
          undefined,
          undefined,
          false,
          false,
          false,
          false,
          undefined,
          undefined,
          timing,
          timing,
          tiled,
        )
      ) {
        const submitted = lab.frame_submitted_ms();
        await lab.wait_for_frame();
        return timing ? performance.now() - submitted : undefined;
      }
      await new Promise(requestAnimationFrame);
    }
    throw new Error('The benchmark canvas could not present a frame.');
  }

  try {
    if (
      !adapterInfo?.vendor || adapterInfo.isFallbackAdapter ||
      lab.grid_edge() !== edge
    ) {
      throw new Error(
        'The requested grid and a hardware WebGPU adapter are required.',
      );
    }
    if (measureComparison) {
      if (
        timestamps && (!lab.frame_timestamps_supported() ||
          typeof lab.prepare_empty_space_comparison !== 'function')
      ) {
        throw new Error(
          'Build the current browser package and select a WebGPU adapter with timestamp queries.',
        );
      }
      const comparison = await measureComparison({
        lab,
        recipe,
        workload,
        slices,
        order,
        repeat,
        advance,
        draw,
        compareFrame,
      });
      return { adapterInfo, ...comparison };
    }
    if (
      typeof lab.begin_chamber_pass_timestamps !== 'function' ||
      !lab.frame_timestamps_supported()
    ) {
      throw new Error(
        'Build the current browser package and select a WebGPU adapter with timestamp queries.',
      );
    }
    await lab.prepare_chamber_frame_tiling();
    const endStep = startStep + slices.length * batch;
    const measurements = [];
    for (const { condition, path, viewport_px } of order) {
      [canvas.width, canvas.height] = viewport_px;
      lab.resize(...viewport_px);
      lab.reset(...recipe);
      await advance(startStep);
      for (let frame = 0; frame < warmup; frame++) {
        await draw(0, startSlice, false, false);
      }
      const start = await lab.chamber_calibration_state();
      const start_sha256 = start.field_sha256();
      start.free();
      if (!lab.begin_chamber_pass_timestamps(slices.length)) {
        throw new Error('The timestamp buffer could not be allocated.');
      }
      const completion_ms = [];
      for (const [index, slice] of slices.entries()) {
        completion_ms.push(
          await draw(batch, slice, path === 'fast-tiled', true),
        );
        if (lab.frame_timestamp_slot() !== index) {
          throw new Error('Missing growth/render timestamp pair.');
        }
      }
      const timings = await lab.read_frame_timestamps();
      if (
        timings.length !== 2 * slices.length ||
        timings.some((ms) => !Number.isFinite(ms) || ms < 0) ||
        completion_ms.some((ms) => !Number.isFinite(ms) || ms < 0)
      ) {
        throw new Error('The capture returned invalid GPU pass times.');
      }
      const final = await lab.chamber_calibration_state();
      try {
        measurements.push({
          condition,
          path,
          viewport_px,
          start_sha256,
          final_field: {
            step: endStep,
            field_sha256: final.field_sha256(),
            max_relative_inventory_drift: final.max_inventory_drift,
          },
          frames: slices.map((_, index) => ({
            growth_ms: timings[index * 2],
            render_ms: timings[index * 2 + 1],
            completion_ms: completion_ms[index],
          })),
        });
      } finally {
        final.free();
      }
    }

    lab.reset(...recipe);
    await advance(endStep);
    const reference = await lab.chamber_calibration_state();
    const direct_reference_sha256 = reference.field_sha256();
    reference.free();
    if (
      new Set(measurements.map(({ start_sha256 }) => start_sha256)).size !==
        1 ||
      measurements.some(({ final_field }) =>
        final_field.field_sha256 !== direct_reference_sha256 ||
        !Number.isFinite(final_field.max_relative_inventory_drift) ||
        final_field.max_relative_inventory_drift > 2e-6
      )
    ) {
      throw new Error(
        'The fixed-frame runs diverged from the common start or direct reference.',
      );
    }

    return { adapterInfo, direct_reference_sha256, measurements };
  } finally {
    lab.free();
  }
}

const server = Deno.serve(
  { hostname: '127.0.0.1', port: 0, onListen() {} },
  (request) =>
    new URL(request.url).pathname === '/'
      ? new Response(
        '<!doctype html><title>Chamber pass timing</title><style>body{margin:0}</style><canvas></canvas>',
        {
          headers: { 'Content-Type': 'text/html; charset=utf-8' },
        },
      )
      : serveAsset(request),
);
try {
  const report = await withBenchmarkChrome(chrome, flags, async (send) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1024,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const { errorText } = await send('Page.navigate', {
      url: 'http://127.0.0.1:' + server.addr.port,
    });
    if (errorText) throw new Error(errorText);
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: '(' + measure + ')(...' +
        JSON.stringify([
          workload,
          order,
          chamberPassSlices,
          repeat,
          mode?.timestamps ?? true,
        ]) +
        (measureComparison
          ? ', ' + measureComparison + ', ' + compareEmptySpaceFrame
          : '') +
        ')',
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    const { product } = await send('Browser.getVersion');
    const { adapterInfo, ...data } = result.value;
    return {
      environment: {
        chrome: product,
        adapter: adapterInfo,
        chrome_flags: flags,
      },
      adapter,
      repeat,
      workload,
      slices_percent: chamberPassSlices,
      ...data,
    };
  });
  const score = mode?.score ?? scoreChamberPassRun;
  score(report);
  console.log(JSON.stringify(report));
} finally {
  await server.shutdown();
}
