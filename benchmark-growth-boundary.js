import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  createBenchmarkFile,
  parseBenchmarkFile,
} from './crystal-web/benchmark-file.js';
import { growthBoundaryEdges } from './crystal-web/growth-workgroups.js';

const [chrome, adapter, repeat, selection, ...extra] = Deno.args;
if (
  !chrome || !adapter?.trim() || !/^[1-3]$/.test(repeat) || extra.length ||
  (selection && !/^--adapter-luid=-?\d+,\d+$/.test(selection))
) {
  throw new Error(
    'Usage: benchmark-growth-boundary.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW]',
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
const order = growthBoundaryEdges.slice(offset).concat(
  growthBoundaryEdges.slice(0, offset),
);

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
    const values = Array.from(benchmark_seed_levels(experiment));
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
    globalThis.measureGrowth = async (size) => {
      const results = await lab.benchmark(size, experiment, true);
      try {
        return {
          size,
          measuredAt: new Date().toISOString(),
          workload: size ** 3 * protocol.steps,
          workgroups: [null, lab.direct_workgroup(), lab.tiled_workgroup()],
          results: results.map((result) => {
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
          }),
        };
      } finally {
        results.forEach((result) => result.free());
      }
    };
    return { experiment, field: 'grown', values, protocol, adapter };
  } finally {
    GPU.prototype.requestAdapter = requestAdapter;
  }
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
  const { adapter: info, ...settings } = await evaluate(`(${setup})()`);
  if (!info?.vendor || info.isFallbackAdapter) {
    throw new Error('A hardware WebGPU adapter is required.');
  }
  const { product } = await send('Browser.getVersion');
  console.error(`${product} · ${info.vendor} · ${info.architecture}`);
  const measured = [];
  for (const edge of order) {
    console.error(`Repeat ${repeat} · ${edge}³`);
    measured.push(await evaluate(`measureGrowth(${edge})`));
  }
  const benchmark = createBenchmarkFile({
    ...settings,
    adapter,
    grids: measured,
  });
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
  return {
    environment: { chrome: product, adapter: info, chrome_flags: flags },
    repeat: Number(repeat),
    benchmark,
  };
});

console.log(JSON.stringify(report, null, 2));
