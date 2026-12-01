import { withBenchmarkChrome } from './benchmark-chrome.js';
import { playbackSlicePlan } from './crystal-web/playback-capture.js';
import {
  liveDispatchOrder,
  liveDispatchRepeats,
  liveDispatchWorkload,
  scoreLiveDispatchRun,
} from './crystal-web/live-dispatch.js';

const [chrome, adapter, repeatArg, selection, ...extra] = Deno.args;
const repeat = Number(repeatArg);
if (
  !chrome || !adapter?.trim() || !liveDispatchRepeats.includes(repeat) ||
  (selection && !/^--adapter-luid=-?\d+,\d+$/.test(selection)) || extra.length
) {
  throw new Error(
    'Usage: benchmark-live-dispatch.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW]',
  );
}

const flags = selection
  ? [
    '--use-angle=d3d11',
    selection.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];

async function measure(workload, plan, order) {
  if (document.readyState === 'loading') {
    await new Promise((resolve) =>
      document.addEventListener('DOMContentLoaded', resolve, { once: true })
    );
  }
  const requestAdapter = GPU.prototype.requestAdapter;
  let adapterInfo;
  GPU.prototype.requestAdapter = async function (...args) {
    const adapter = await requestAdapter.apply(this, args);
    if (adapter) {
      const { vendor, architecture, description, isFallbackAdapter } =
        adapter.info;
      const next = { vendor, architecture, description, isFallbackAdapter };
      if (adapterInfo && JSON.stringify(next) !== JSON.stringify(adapterInfo)) {
        throw new Error(
          'WebGPU selected a different adapter for the second policy.',
        );
      }
      adapterInfo = next;
    }
    return adapter;
  };

  const captures = [];
  const scenes = [];
  const {
    grid_edge: edge,
    start_step: startStep,
    rotation_degrees: rotation,
    dissolved_levels: [halite, calcite, fluorite],
    steps_per_growth_frame: batch,
    minimum_growth_interval_ms: interval,
    window_ms: windowMs,
    warmup_frames: warmup,
    viewport_px: [width, height],
    camera: { yaw, pitch, distance },
    cut_mode: cut,
    start_slice_percent: startSlice,
  } = workload;
  const animation = () => new Promise(requestAnimationFrame);
  const draw = (lab, steps, percent, tiled) =>
    lab.frame(
      steps,
      yaw,
      pitch,
      distance,
      cut,
      percent / 100,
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
      tiled,
    );
  const reset = (lab) =>
    lab.reset(halite, rotation, 'mixed', 'chamber', calcite, fluorite);
  const advance = async (lab, steps) => {
    for (let remaining = steps; remaining > 0;) {
      const count = Math.min(remaining, 64);
      await lab.advance_chamber(count);
      remaining -= count;
    }
  };

  function record(lab, tiled) {
    const frames = [];
    const inputs = [];
    let pending = null;
    let slice = startSlice;
    let lastAdvance = -Infinity;
    let work;
    let raf;
    let timer;
    const startedAt = performance.now();
    const endsAt = startedAt + windowMs;

    return new Promise((resolve, reject) => {
      const stop = () => {
        cancelAnimationFrame(raf);
        clearTimeout(timer);
      };
      const fail = (error) => {
        stop();
        reject(error);
      };

      function schedule(index) {
        const item = plan[index];
        if (!item) return;
        const before = startedAt + item.scheduled_ms - performance.now();
        timer = setTimeout(() => {
          const input_ms = performance.now() - startedAt;
          if (input_ms < item.scheduled_ms) {
            schedule(index);
            return;
          }
          if (input_ms >= windowMs) return;
          inputs.push({ ...item, input_ms });
          pending = index;
          slice = item.slice_percent;
          schedule(index + 1);
        }, Math.ceil(Math.max(0, before)));
      }

      function frame(now) {
        const at = performance.now();
        if (at >= endsAt) {
          stop();
          Promise.resolve(work).then(() =>
            resolve({
              frames,
              inputs,
              step: startStep +
                frames.reduce((count, sample) => count + sample.steps, 0),
            }), reject);
          return;
        }
        raf = requestAnimationFrame(frame);
        if (work) return;
        const steps = now - lastAdvance >= interval ? batch : 0;
        if (!steps && pending === null) return;
        try {
          if (!draw(lab, steps, slice, tiled)) return;
          const started_ms = at - startedAt;
          const submitted_ms = lab.frame_submitted_ms() - startedAt;
          const input = pending;
          pending = null;
          if (steps) lastAdvance = now;
          work = lab.wait_for_frame().then(() => {
            frames.push({
              started_ms,
              submitted_ms,
              ready_ms: performance.now() - startedAt,
              steps,
              input,
            });
            work = undefined;
          });
          work.catch(fail);
        } catch (error) {
          fail(error);
        }
      }

      schedule(0);
      raf = requestAnimationFrame(frame);
    });
  }

  try {
    const { default: init, create_lab } = await import(
      '/pkg/pattern_engine.js'
    );
    await init();
    document.body.replaceChildren();
    document.body.style.margin = '0';
    let tiled_preparation_ms;
    for (const path of order) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.style.display = 'block';
      document.body.append(canvas);
      const scene = { canvas };
      scenes.push(scene);
      const lab = scene.lab = await create_lab(
        canvas,
        halite,
        rotation,
        'mixed',
        'chamber',
        calcite,
        fluorite,
        edge,
      );
      if (!adapterInfo?.vendor || adapterInfo.isFallbackAdapter) {
        throw new Error('A hardware WebGPU adapter is required.');
      }
      const tiled = path === 'tiled';
      if (tiled) {
        try {
          draw(lab, batch, startSlice, true);
          throw new Error('An unprepared tiled frame must fail.');
        } catch (error) {
          if (!String(error).includes('Prepare the chamber tiled pipeline')) {
            throw error;
          }
        }
        const at = performance.now();
        await lab.prepare_chamber_frame_tiling();
        tiled_preparation_ms = performance.now() - at;
      }
      await advance(lab, startStep - warmup * batch);
      for (let drawn = 0; drawn < warmup;) {
        await animation();
        if (!draw(lab, batch, startSlice, tiled)) continue;
        await lab.wait_for_frame();
        drawn++;
      }
      const start = await lab.chamber_calibration_state();
      let start_sha256;
      try {
        start_sha256 = start.field_sha256();
      } finally {
        start.free();
      }
      const { frames, inputs, step } = await record(lab, tiled);
      const final = await lab.chamber_calibration_state();
      captures.push({ path, start_sha256, frames, inputs, step, final });
      canvas.hidden = true;
      canvas.style.display = 'none';
    }

    // A faster path may complete more steps. Compare each final field at its own step.
    const control = scenes[0].lab;
    const measurements = [];
    for (const { final, step, ...capture } of captures) {
      reset(control);
      await advance(control, step);
      const reference = await control.chamber_calibration_state();
      try {
        measurements.push({
          ...capture,
          final_field: {
            step,
            field_sha256: final.field_sha256(),
            direct_reference_sha256: reference.field_sha256(),
            max_error_vs_direct: final.max_difference(reference),
            max_relative_inventory_drift: final.max_inventory_drift,
          },
        });
      } finally {
        reference.free();
      }
    }
    return { adapterInfo, tiled_preparation_ms, measurements };
  } finally {
    for (const { final } of captures) final.free();
    for (const { canvas, lab } of scenes) {
      lab?.free();
      canvas.remove();
    }
    GPU.prototype.requestAdapter = requestAdapter;
  }
}

const report = await withBenchmarkChrome(chrome, flags, async (send) => {
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1024,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const { errorText } = await send('Page.navigate', {
    url: 'http://127.0.0.1:8080/chamber-progression-data.json',
  });
  if (errorText) {
    throw new Error('Start the local lab server first. ' + errorText);
  }
  const order = liveDispatchOrder(repeat);
  console.error(`Repeat ${repeat} · ${adapter} · ${order.join(' then ')}`);
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: `(${measure})(${JSON.stringify(liveDispatchWorkload)}, ${
      JSON.stringify(playbackSlicePlan('burst'))
    }, ${JSON.stringify(order)})`,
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
  const run = {
    environment: { chrome: product, adapter: adapterInfo, chrome_flags: flags },
    adapter,
    repeat,
    workload: liveDispatchWorkload,
    ...data,
  };
  const summary = scoreLiveDispatchRun(run);
  for (const path of order) {
    const { throughput, frameP95, inputs } = summary[path];
    console.error(
      `${path} · ${throughput.toFixed(1)} steps/s · ${
        frameP95.toFixed(1)
      } ms p95 frame · ${inputs} inputs`,
    );
  }
  return run;
});

console.log(JSON.stringify(report, null, 2));
