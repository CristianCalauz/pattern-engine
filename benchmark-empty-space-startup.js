import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  emptySpaceFixedOrder,
  emptySpaceFixedWorkload,
  scoreEmptySpaceStartup,
} from './crystal-web/empty-space-fixed.js';
import { chamberPlaybackRepeats } from './crystal-web/live-dispatch.js';
import { serveAsset } from './serve.js';
import {
  scoreViewReadStartup,
  viewReadReplayOrder,
} from './crystal-web/view-reads-live.js';

const [chrome, adapter, repeatArg, ...options] = Deno.args;
const repeat = Number(repeatArg);
const selection = options.find((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const readOption = options.find((option) =>
  /^--view-reads=(nearest|trilinear)$/.test(option)
);
const viewReads = readOption?.split('=')[1];
if (
  !chrome || !adapter?.trim() || !chamberPlaybackRepeats.includes(repeat) ||
  options.length !== Number(Boolean(selection)) + Number(Boolean(viewReads))
) {
  throw new Error(
    'Usage: benchmark-empty-space-startup.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--view-reads=MODE]',
  );
}
const flags = selection
  ? [
    '--use-angle=d3d11',
    selection.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];
const order = viewReads
  ? viewReadReplayOrder(repeat, viewReads)
  : emptySpaceFixedOrder(repeat);

async function startCutaway(workload, path) {
  if (!navigator.gpu) throw new Error('Chrome requires a WebGPU adapter.');
  let adapterInfo;
  const request = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await request.apply(this, args);
    if (adapter) {
      const { vendor, architecture, description, isFallbackAdapter } =
        adapter.info;
      adapterInfo = { vendor, architecture, description, isFallbackAdapter };
    }
    return adapter;
  };

  const { default: init, create_lab } = await import('/pkg/pattern_engine.js');
  await init();
  const module_ms = performance.now();
  const {
    grid_edge: edge,
    rotation_degrees: rotation,
    dissolved_levels: [halite, calcite, fluorite],
    camera: { yaw, pitch, distance },
    cut_mode: cut,
    start_slice_percent: slice,
    viewport_px: [width, height],
  } = workload;
  const canvas = document.querySelector('canvas');
  [canvas.width, canvas.height] = [width, height];
  const lab = await create_lab(
    canvas,
    halite,
    rotation,
    'mixed',
    'chamber',
    calcite,
    fluorite,
    edge,
    path === 'skip-early' ? 'original' : path,
  );
  const lab_ms = performance.now();
  const skip = path === 'skip-early';
  try {
    if (
      !adapterInfo?.vendor || adapterInfo.isFallbackAdapter ||
      lab.grid_edge() !== edge
    ) {
      throw new Error(
        'The startup benchmark requires the chamber grid and a hardware adapter.',
      );
    }
    if (skip) await lab.prepare_live_empty_space();
    const renderer_ms = skip ? performance.now() : lab_ms;

    const submit = async (onFrame) => {
      for (let attempt = 0; attempt < 8; attempt++) {
        if (
          lab.frame(
            0,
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
            true,
            false,
            false,
            skip,
          )
        ) {
          return await onFrame();
        }
        await new Promise(requestAnimationFrame);
      }
      throw new Error('The startup canvas could not submit a cutaway.');
    };

    const { submitted_ms, completed_ms } = await submit(async () => {
      const submitted_ms = lab.frame_submitted_ms();
      await lab.wait_for_frame();
      return { submitted_ms, completed_ms: performance.now() };
    });
    // Capture the same still frame after timing so pixel readback stays out of startup.
    const bitmap = await submit(async () => {
      const [bitmap] = await Promise.all([
        createImageBitmap(canvas),
        lab.wait_for_frame(),
      ]);
      return bitmap;
    });
    const readback = new OffscreenCanvas(width, height).getContext('2d', {
      willReadFrequently: true,
    });
    readback.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = readback.getImageData(0, 0, width, height);
    if (!data.some((byte, index) => index % 4 !== 3 && byte !== 0)) {
      throw new Error('The startup canvas did not contain a visible cutaway.');
    }
    const pixel_sha256 = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      (byte) => byte.toString(16).padStart(2, '0'),
    ).join('');
    const state = await lab.chamber_calibration_state();
    try {
      return {
        adapterInfo,
        path,
        module_ms,
        lab_ms,
        renderer_ms,
        submitted_ms,
        completed_ms,
        pixels: data.length / 4,
        pixel_sha256,
        seed_sha256: state.field_sha256(),
      };
    } finally {
      state.free();
    }
  } finally {
    lab.free();
    GPU.prototype.requestAdapter = request;
  }
}

const server = Deno.serve(
  { hostname: '127.0.0.1', port: 0, onListen() {} },
  (request) => {
    const url = new URL(request.url);
    if (url.pathname !== '/') return serveAsset(request);
    const path = url.searchParams.get('renderer');
    if (!order.includes(path)) {
      return new Response(
        null,
        { status: 404 },
      );
    }
    const expression = '(' + startCutaway + ')(' +
      JSON.stringify(emptySpaceFixedWorkload) +
      ',' + JSON.stringify(path) + ')';
    return new Response(
      '<!doctype html><title>First cutaway benchmark</title><style>body{margin:0}</style><canvas></canvas>' +
        '<script type="module">globalThis.cutawayResult = ' + expression +
        '.then(value => ({value}), error => ({error:String(error)}));</script>',
      {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      },
    );
  },
);

try {
  const samples = [];
  let environment;
  for (const path of order) {
    const { info, sample } = await withBenchmarkChrome(
      chrome,
      flags,
      async (send) => {
        await send('Emulation.setDeviceMetricsOverride', {
          width: 1024,
          height: 720,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const { errorText } = await send('Page.navigate', {
          url: 'http://127.0.0.1:' + server.addr.port + '/?renderer=' + path,
        });
        if (errorText) throw new Error(errorText);
        const { result, exceptionDetails } = await send('Runtime.evaluate', {
          expression:
            '(async () => { const deadline = performance.now() + 20000; ' +
            'while (!globalThis.cutawayResult) { if (performance.now() > deadline) ' +
            'throw new Error("Startup benchmark did not load."); await new Promise(resolve => setTimeout(resolve, 20)); } ' +
            'return await globalThis.cutawayResult; })()',
          returnByValue: true,
          awaitPromise: true,
        });
        if (exceptionDetails) {
          throw new Error(
            exceptionDetails.exception?.description ?? exceptionDetails.text,
          );
        }
        if (result.value.error) throw new Error(result.value.error);
        const { adapterInfo, ...sample } = result.value.value;
        const { product } = await send('Browser.getVersion');
        return {
          info: { chrome: product, adapter: adapterInfo, chrome_flags: flags },
          sample,
        };
      },
    );
    if (environment && JSON.stringify(environment) !== JSON.stringify(info)) {
      throw new Error(
        'The two startup profiles used different Chrome adapters or versions.',
      );
    }
    environment = info;
    samples.push(sample);
  }
  const report = {
    adapter,
    repeat,
    environment,
    seed_sha256: samples[0].seed_sha256,
    samples,
    ...(viewReads && { view_reads: viewReads }),
  };
  if (viewReads) scoreViewReadStartup(report);
  else scoreEmptySpaceStartup(report);
  console.log(JSON.stringify(report, null, 2));
} finally {
  await server.shutdown();
}
