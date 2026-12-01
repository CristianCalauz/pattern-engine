import { withBenchmarkChrome } from './benchmark-chrome.js';

const [chrome, output, adapter, ...extra] = Deno.args;
if (
  !chrome || !output || extra.length ||
  (adapter && !/^--adapter-luid=-?\d+,\d+$/.test(adapter))
) {
  throw new Error(
    'Usage: capture-chamber-progression.js CHROME OUTPUT_DIR [--adapter-luid=HIGH,LOW]',
  );
}

const flags = adapter
  ? [
    '--use-angle=d3d11',
    adapter.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];
const workload = {
  experiment: 'chamber',
  grid_edge: 64,
  rotation_degrees: 18,
  initial_dissolved_levels: { halite: 0.64, calcite: 0.64, fluorite: 0.64 },
};
const render = {
  width: 960,
  height: 540,
  camera: { yaw: 0.10, pitch: 0.56, distance: 2.25 },
  cutaway: { mineral: 'fluorite', slice_percent: 0 },
};
const steps = [0, 24, 64, 120];
const minerals = Object.keys(workload.initial_dissolved_levels);
const files = new Map([
  ['/pkg/pattern_engine.js', 'text/javascript'],
  ['/pkg/pattern_engine_bg.wasm', 'application/wasm'],
]);
const server = Deno.serve(
  { hostname: '127.0.0.1', port: 0, onListen() {} },
  async (request) => {
    const path = new URL(request.url).pathname;
    if (path === '/') {
      return new Response(
        `<!doctype html><title>Chamber capture</title><body style="margin:0;background:#111a18"><canvas id="scene" width="${render.width}" height="${render.height}" style="display:block"></canvas>`,
        { headers: { 'Content-Type': 'text/html' } },
      );
    }
    const type = files.get(path);
    if (!type) return new Response(null, { status: 404 });
    const url = new URL('./crystal-web' + path, import.meta.url);
    try {
      return new Response(await Deno.readFile(url), {
        headers: { 'Content-Type': type },
      });
    } catch (error) {
      if (!(error instanceof Deno.errors.NotFound)) throw error;
      return new Response('Build the browser package first.', { status: 404 });
    }
  },
);

async function startChamber(workload) {
  if (document.readyState === 'loading') {
    await new Promise((done) =>
      document.addEventListener('DOMContentLoaded', done, { once: true })
    );
  }
  if (!navigator.gpu) throw new Error('Chrome requires a WebGPU adapter.');
  const requestAdapter = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await requestAdapter.apply(this, args);
    if (adapter) {
      const { vendor, architecture, description, isFallbackAdapter } =
        adapter.info;
      globalThis.chamberCaptureAdapter = {
        vendor,
        architecture,
        description,
        isFallbackAdapter,
      };
    }
    return adapter;
  };
  const { default: init, create_lab } = await import('/pkg/pattern_engine.js');
  await init();
  const { halite, calcite, fluorite } = workload.initial_dissolved_levels;
  globalThis.captureLab = await create_lab(
    document.querySelector('#scene'),
    halite,
    workload.rotation_degrees,
    'mixed',
    workload.experiment,
    calcite,
    fluorite,
    workload.grid_edge,
  );
  if (globalThis.captureLab.grid_edge() !== workload.grid_edge) {
    throw new Error('The chamber did not use the requested grid.');
  }
}

async function drawFrame(steps, camera, cutMode, slice) {
  const tick = () => new Promise((done) => requestAnimationFrame(done));
  const lab = globalThis.captureLab;
  for (let attempt = 0; attempt < 8; attempt++) {
    if (
      lab.frame(
        steps,
        camera.yaw,
        camera.pitch,
        camera.distance,
        cutMode,
        slice,
      )
    ) {
      await lab.wait_for_frame();
      await tick();
      await tick();
      return;
    }
    await tick();
  }
  throw new Error('The chamber canvas did not present a frame.');
}

const images = new Map();
let report;
try {
  report = await withBenchmarkChrome(chrome, flags, async (send) => {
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
    const capture = async (filename) => {
      const { data } = await send('Page.captureScreenshot', {
        format: 'jpeg',
        quality: 92,
        fromSurface: true,
      });
      images.set(filename, Uint8Array.fromBase64(data));
    };
    const inventory = () =>
      evaluate(
        'captureLab.mixed_inventory().then(values => Array.from(values))',
      );
    await send('Page.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: render.width,
      height: render.height,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send('Page.navigate', {
      url: `http://127.0.0.1:${server.addr.port}/`,
    });
    await evaluate(`(${startChamber})(${JSON.stringify(workload)})`);
    const info = await evaluate('globalThis.chamberCaptureAdapter');
    if (!info || info.isFallbackAdapter) {
      throw new Error('A hardware WebGPU adapter is required.');
    }
    const { product } = await send('Browser.getVersion');
    const stages = [];
    let previous = 0;
    for (const step of steps) {
      const surface = `chamber-step-${step}-surface.jpg`;
      const cutaway = `chamber-step-${step}-cutaway.jpg`;
      const draw = (advance, cut) =>
        evaluate(
          `(${drawFrame})(${advance}, ${
            JSON.stringify(render.camera)
          }, ${cut}, ${render.cutaway.slice_percent / 100})`,
        );
      await draw(step - previous, 0);
      await capture(surface);
      const values = await inventory();
      if (
        values.length !== minerals.length * 4 || !values.every(Number.isFinite)
      ) {
        throw new Error('The chamber did not report three finite inventories.');
      }
      await draw(0, minerals.indexOf(render.cutaway.mineral) + 1);
      await capture(cutaway);
      const cutawayInventory = await inventory();
      if (
        cutawayInventory.length !== values.length ||
        cutawayInventory.some((value, index) => value !== values[index])
      ) {
        throw new Error(`The cutaway changed the field at step ${step}.`);
      }
      const inventoryRows = Object.fromEntries(
        minerals.map((mineral, index) => {
          const [dissolved, solid, solid_gain, relative_drift] = values.slice(
            4 * index,
            4 * index + 4,
          );
          return [mineral, { dissolved, solid, solid_gain, relative_drift }];
        }),
      );
      stages.push({ step, surface, cutaway, inventories: inventoryRows });
      previous = step;
    }
    return {
      format: 'pattern-engine-chamber-progression',
      schema_version: 1,
      environment: { chrome: product, adapter: info, chrome_flags: flags },
      workload,
      render,
      stages,
    };
  });
} finally {
  await server.shutdown();
}

await Deno.mkdir(output, { recursive: true });
for (const [filename, bytes] of images) {
  await Deno.writeFile(`${output}/${filename}`, bytes);
}
await Deno.writeTextFile(
  `${output}/chamber-progression-data.json`,
  JSON.stringify(report, null, 2) + '\n',
);
