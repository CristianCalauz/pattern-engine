import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  emptySpaceLiveCutoffs,
  emptySpaceLiveOrder,
  emptySpaceLiveViewSlices,
  emptySpaceLiveWorkload,
  scoreEmptySpaceLive,
} from './crystal-web/empty-space-live.js';
import { playbackSlicePlan } from './crystal-web/playback-capture.js';
import {
  chamberPlaybackOrder,
  chamberPlaybackRepeats,
  chamberPlaybackSizeOrder,
  chamberPlaybackSizeWorkload,
  chamberPlaybackWorkload,
  liveDispatchRepeats,
  scoreChamberPlaybackRun,
  scoreChamberPlaybackSizeRun,
} from './crystal-web/live-dispatch.js';

const [chrome, adapter, repeatArg, ...options] = Deno.args;
const repeat = Number(repeatArg);
const sizeSweep = options.includes('--size-sweep');
const cutoffOptions = options.filter((option) =>
  /^--empty-space-window=\d+$/.test(option)
);
const cutoff = Number(cutoffOptions[0]?.split('=')[1]);
const early = cutoffOptions.length > 0;
const warmed = options.includes('--empty-space-warm');
const selections = options.filter((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const [selection] = selections;
const repeats = sizeSweep ? liveDispatchRepeats : chamberPlaybackRepeats;
if (
  !chrome || !adapter?.trim() || !repeats.includes(repeat) ||
  selections.length > 1 ||
  (warmed && !early) ||
  (early &&
    (cutoffOptions.length !== 1 || sizeSweep ||
      !emptySpaceLiveCutoffs.includes(cutoff))) ||
  options.length !==
    selections.length + cutoffOptions.length + Number(sizeSweep) +
      Number(warmed)
) {
  throw new Error(
    'Usage: benchmark-chamber-playback.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--size-sweep | --empty-space-window=STEP [--empty-space-warm]]',
  );
}

const flags = selection
  ? [
    '--use-angle=d3d11',
    selection.replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];

function captureAdapter(edge) {
  globalThis.profileBenchmarkGridEdge = edge;
  if (!navigator.gpu) return;
  const requestAdapter = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...args) {
    const selected = await requestAdapter.apply(this, args);
    if (selected) {
      const { vendor, architecture, description, isFallbackAdapter } =
        selected.info;
      const info = { vendor, architecture, description, isFallbackAdapter };
      if (
        globalThis.chamberPlaybackAdapter &&
        JSON.stringify(globalThis.chamberPlaybackAdapter) !==
          JSON.stringify(info)
      ) throw new Error('The browser changed WebGPU adapters during playback.');
      globalThis.chamberPlaybackAdapter = info;
    }
    return selected;
  };
}

async function measure(workload, plan, order, validationSlices) {
  if (document.readyState === 'loading') {
    await new Promise((resolve) =>
      document.addEventListener('DOMContentLoaded', resolve, { once: true })
    );
  }
  const el = (id) => document.getElementById(id);
  const view = el('view');
  const play = el('play');
  const select = el('chamber-playback');
  const slider = el('slice');
  const step = () => Number(el('step').value.replaceAll(',', ''));
  const isPlaying = () => play.getAttribute('aria-pressed') === 'true';
  let appError;
  const logInfo = console.info;
  console.info = (label, ...details) => {
    if (label === 'Pattern Engine') appError = details.map(String).join(' ');
    logInfo.call(console, label, ...details);
  };
  const pause = () => {
    if (isPlaying()) play.click();
  };
  const ready = async (predicate, description) => {
    const deadline = performance.now() + 15000;
    while (performance.now() < deadline) {
      if (predicate()) return;
      if (!el('view-error').hidden) {
        throw new Error(appError || el('view-error').textContent);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Timed out waiting for ' + description);
  };
  await ready(
    () => !el('scene').hidden && !select.disabled,
    'the live chamber',
  );

  const { Lab, create_lab } = await import('/pkg/pattern_engine.js');
  const {
    start_step: startStep,
    window_ms: windowMs,
    grid_edge: edge,
    dissolved_levels: [halite, calcite, fluorite],
    rotation_degrees: rotation,
    start_slice_percent: startSlice,
    steps_per_growth_frame: batch,
    warmup_frames: warmupFrames,
    empty_space_until_step: cutoff,
    cut_mode: cut,
    camera: { yaw, pitch, distance },
  } = workload;
  const canvas = el('scene');
  const setSlice = (percent) => {
    slider.value = String(percent);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  };
  pause();
  view.style.aspectRatio = 'auto';
  el('cut').click();
  setSlice(startSlice);

  const frame = Lab.prototype.frame;
  const reset = Lab.prototype.reset;
  const wait = Lab.prototype.wait_for_frame;
  const prepare = Lab.prototype.prepare_chamber_frame_tiling;
  let active;
  let resets = 0;
  let holdFrames = false;
  let inFlight;
  let submitted;
  let recording;
  let warming;
  let tiled_preparation_ms = cutoff ? 0 : undefined;
  let empty_space_preparation_ms;
  const pixel_checks = [];
  let preparationCount = 0;
  const captures = [];

  Lab.prototype.reset = function (...args) {
    const result = reset.apply(this, args);
    resets++;
    return result;
  };
  Lab.prototype.prepare_chamber_frame_tiling = async function () {
    const started = performance.now();
    await prepare.call(this);
    tiled_preparation_ms = performance.now() - started;
    preparationCount++;
  };
  Lab.prototype.frame = function (...args) {
    if (holdFrames) return false;
    const started = performance.now();
    const run = recording;
    if (run && started - run.started >= windowMs) {
      run.stop();
      return false;
    }
    if (run) {
      const [width, height] = run.viewport_px;
      const [
        steps,
        frameYaw,
        framePitch,
        frameDistance,
        cutMode,
        slice,
        trial,
        difference,
      ] = args;
      if (
        (steps > 0 &&
          (steps !== batch ||
            Boolean(args[16]) !== (run.path === 'fast-tiled'))) ||
        cutMode !== cut || trial !== undefined || difference !== undefined ||
        frameYaw !== yaw || framePitch !== pitch ||
        frameDistance !== distance ||
        Math.round(slice * 100) !== Number(slider.value) ||
        canvas.width !== width || canvas.height !== height
      ) {
        run.fail(
          new Error(
            'The live frame did not use the requested workload or dispatch.',
          ),
        );
        return false;
      }
      args[14] = true;
      if (cutoff) {
        args[17] = run.condition === 'skip-early' && run.step + steps <= cutoff;
      }
    }
    if (!frame.apply(this, args)) return false;
    active = this;
    const sample = { steps: args[0] };
    if (run) {
      sample.run = run;
      sample.started_ms = started - run.started;
      sample.submitted_ms = this.frame_submitted_ms() - run.started;
      sample.input = run.pending;
      run.pending = null;
      if (cutoff) {
        run.step += sample.steps;
        sample.skip_empty_space = args[17];
      }
    }
    submitted = sample;
    return true;
  };
  Lab.prototype.wait_for_frame = function () {
    const result = wait.call(this);
    const sample = submitted;
    submitted = undefined;
    const completed = result.then(() => {
      const at = performance.now();
      if (sample?.run) {
        const { run, ...trace } = sample;
        run.frames.push({ ...trace, ready_ms: at - run.started });
      }
      if (warming && sample?.steps) {
        warming.step += sample.steps;
        if (warming.step >= warming.target) {
          pause();
          warming = undefined;
        }
      }
    }, (error) => recording?.fail(error));
    inFlight = completed;
    completed.then(() => {
      if (inFlight === completed) inFlight = undefined;
    });
    return result;
  };

  function record(path, viewport_px, condition) {
    const started = performance.now();
    let inputTimer;
    let endTimer;
    let animation;
    return new Promise((resolve, reject) => {
      const run = recording = {
        path,
        viewport_px,
        condition,
        step: startStep,
        started,
        frames: [],
        inputs: [],
        pending: null,
        animation_callbacks: 0,
        stop() {
          cleanup();
          Promise.resolve(inFlight).then(() => resolve(run), reject);
        },
        fail(error) {
          cleanup();
          reject(error);
        },
      };
      function cleanup() {
        if (recording === run) recording = undefined;
        clearTimeout(inputTimer);
        clearTimeout(endTimer);
        cancelAnimationFrame(animation);
        pause();
      }
      function nextInput(index) {
        const expected = plan[index];
        if (!expected) return;
        const delay = expected.scheduled_ms - (performance.now() - started);
        inputTimer = setTimeout(() => {
          const input_ms = performance.now() - started;
          if (input_ms < expected.scheduled_ms) return nextInput(index);
          if (input_ms >= windowMs) return;
          run.inputs.push({ ...expected, input_ms });
          run.pending = index;
          setSlice(expected.slice_percent);
          nextInput(index + 1);
        }, Math.ceil(Math.max(0, delay)));
      }
      function observe(now) {
        if (now - started >= windowMs) return;
        run.animation_callbacks++;
        animation = requestAnimationFrame(observe);
      }
      function end() {
        const remaining = windowMs - (performance.now() - started);
        if (remaining > 0) endTimer = setTimeout(end, Math.ceil(remaining));
        else run.stop();
      }
      animation = requestAnimationFrame(observe);
      nextInput(0);
      endTimer = setTimeout(end, windowMs);
      play.click();
    });
  }

  async function canvasFingerprint(slice, skip, readback) {
    for (let attempt = 0; attempt < 8; attempt++) {
      if (
        frame.call(
          active,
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
          false,
          false,
          false,
          skip,
        )
      ) {
        // Snapshot in the same task while the WebGPU texture is available.
        const [bitmap] = await Promise.all([
          createImageBitmap(canvas),
          wait.call(active),
        ]);
        readback.clearRect(0, 0, canvas.width, canvas.height);
        readback.drawImage(bitmap, 0, 0);
        bitmap.close();
        const { data } = readback.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        );
        if (!data.some((byte, index) => index % 4 !== 3 && byte !== 0)) {
          throw new Error(
            'The live canvas snapshot did not contain a rendered cutaway.',
          );
        }
        return Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
          (byte) => byte.toString(16).padStart(2, '0'),
        ).join('');
      }
      await new Promise(requestAnimationFrame);
    }
    throw new Error('The live canvas did not present a validation frame.');
  }

  async function validateLiveRenderer() {
    if (typeof active.prepare_live_empty_space !== 'function') {
      throw new Error(
        'Build the current browser package for live empty-space playback.',
      );
    }
    holdFrames = true;
    try {
      const started = performance.now();
      await active.prepare_live_empty_space();
      empty_space_preparation_ms = performance.now() - started;
      const surface = new OffscreenCanvas(canvas.width, canvas.height);
      const readback = surface.getContext('2d', { willReadFrequently: true });
      for (const step of [0, cutoff]) {
        if (step) await active.advance_chamber(step);
        for (const slice of validationSlices) {
          const original_sha256 = await canvasFingerprint(
            slice,
            false,
            readback,
          );
          const skipping_sha256 = await canvasFingerprint(
            slice,
            true,
            readback,
          );
          pixel_checks.push({
            step,
            slice,
            pixels: canvas.width * canvas.height,
            original_sha256,
            skipping_sha256,
          });
        }
      }
    } finally {
      holdFrames = false;
    }
  }

  async function resetToSeeds() {
    const previous = resets;
    el('reset').click();
    setSlice(startSlice);
    await ready(
      () => resets > previous && step() === 0 && !inFlight,
      'the seeded chamber',
    );
  }

  async function growTo(target) {
    warming = { step: 0, target };
    play.click();
    await ready(
      () => !warming && !inFlight && step() === target,
      'live growth to step ' + target,
    );
  }

  let control;
  try {
    for (const { condition, path, viewport_px } of order) {
      const [width, height] = viewport_px;
      view.style.width = width + 'px';
      view.style.height = height + 'px';
      view.scrollIntoView({ block: 'start', behavior: 'instant' });
      setSlice(startSlice);
      await ready(
        () =>
          !inFlight && active?.grid_edge() === edge &&
          canvas.width === width && canvas.height === height,
        'the fixed canvas and chamber grid',
      );
      select.value = path;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await ready(() => !select.disabled, 'the selected playback mode');
      if (select.value !== path) {
        throw new Error(el('chamber-playback-status').textContent);
      }
      await resetToSeeds();

      if (cutoff && empty_space_preparation_ms === undefined) {
        await validateLiveRenderer();
        await resetToSeeds();
      }
      if (startStep > 0) {
        await growTo(startStep);
      } else if (cutoff && warmupFrames) {
        await growTo(warmupFrames * batch);
        await resetToSeeds();
      }
      const start = await active.chamber_calibration_state();
      let start_sha256;
      try {
        start_sha256 = start.field_sha256();
      } finally {
        start.free();
      }

      const { frames, inputs, animation_callbacks } = await record(
        path,
        viewport_px,
        condition,
      );
      const endStep = startStep +
        frames.reduce((sum, { steps }) => sum + steps, 0);
      await ready(
        () => !inFlight && step() === endStep && !isPlaying(),
        'the final rendered field',
      );
      const final = await active.chamber_calibration_state();
      captures.push({
        ...(condition && { condition, viewport_px }),
        path,
        start_sha256,
        frames,
        inputs,
        animation_callbacks,
        endStep,
        final,
      });
    }
    if (preparationCount !== (cutoff ? 0 : 1)) {
      throw new Error('Expected the live tiled pipeline to prepare once.');
    }
    const reference = document.createElement('canvas');
    reference.width = reference.height = 16;
    control = await create_lab(
      reference,
      halite,
      rotation,
      'mixed',
      'chamber',
      calcite,
      fluorite,
      edge,
    );
    const measurements = [];
    for (const { final, endStep, ...trace } of captures) {
      control.reset(halite, rotation, 'mixed', 'chamber', calcite, fluorite);
      for (let remaining = endStep; remaining > 0;) {
        const steps = Math.min(remaining, 64);
        await control.advance_chamber(steps);
        remaining -= steps;
      }
      const expected = await control.chamber_calibration_state();
      try {
        measurements.push({
          ...trace,
          final_field: {
            step: endStep,
            field_sha256: final.field_sha256(),
            direct_reference_sha256: expected.field_sha256(),
            max_error_vs_direct: final.max_difference(expected),
            max_relative_inventory_drift: final.max_inventory_drift,
          },
        });
      } finally {
        expected.free();
      }
    }
    return {
      measurements,
      tiled_preparation_ms,
      ...(cutoff && { empty_space_preparation_ms, pixel_checks }),
      adapterInfo: globalThis.chamberPlaybackAdapter,
    };
  } finally {
    pause();
    console.info = logInfo;
    Lab.prototype.frame = frame;
    Lab.prototype.reset = reset;
    Lab.prototype.wait_for_frame = wait;
    Lab.prototype.prepare_chamber_frame_tiling = prepare;
    control?.free();
    for (const { final } of captures) final.free();
  }
}

const report = await withBenchmarkChrome(chrome, flags, async (send) => {
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: sizeSweep || early ? 1440 : 1280,
    height: sizeSweep || early ? 1060 : 960,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${captureAdapter})(${chamberPlaybackWorkload.grid_edge});`,
  });
  const { errorText } = await send('Page.navigate', {
    url: 'http://127.0.0.1:8080/?experiment=chamber#lab',
  });
  if (errorText) {
    throw new Error('Start the local lab server first. ' + errorText);
  }
  const workload = early
    ? emptySpaceLiveWorkload(cutoff, warmed)
    : sizeSweep
    ? chamberPlaybackSizeWorkload
    : chamberPlaybackWorkload;
  const order = early
    ? emptySpaceLiveOrder(repeat, cutoff)
    : sizeSweep
    ? chamberPlaybackSizeOrder(repeat)
    : chamberPlaybackOrder(repeat).map((path) => ({
      path,
      viewport_px: workload.viewport_px,
    }));
  console.error(
    `Repeat ${repeat} · ${adapter} · ${
      order.map(({ condition, path }) => condition ?? path).join(' then ')
    }`,
  );
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: `(${measure})(${JSON.stringify(workload)}, ${
      JSON.stringify(playbackSlicePlan('burst'))
    }, ${JSON.stringify(order)}, ${JSON.stringify(emptySpaceLiveViewSlices)})`,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error(
      exceptionDetails.exception?.description ?? exceptionDetails.text,
    );
  }
  const { adapterInfo, ...data } = result.value;
  if (!adapterInfo?.vendor || adapterInfo.isFallbackAdapter) {
    throw new Error('A hardware WebGPU adapter is required.');
  }
  const { product } = await send('Browser.getVersion');
  const run = {
    environment: { chrome: product, adapter: adapterInfo, chrome_flags: flags },
    adapter,
    repeat,
    workload,
    ...data,
  };
  if (early) {
    const { timings, jointInputs } = scoreEmptySpaceLive(run);
    for (const { condition } of order) {
      const { throughMs, throughput } = timings[condition];
      console.error(
        `${condition} · step ${cutoff} in ${throughMs.toFixed(1)} ms · ${
          throughput.toFixed(1)
        } steps/s`,
      );
    }
    console.error(`${jointInputs} slice requests completed in both runs.`);
    return run;
  }
  const scores = sizeSweep
    ? scoreChamberPlaybackSizeRun(run)
    : scoreChamberPlaybackRun(run);
  for (const { condition, path } of order) {
    const { throughput, sliceP95, animationHz } = condition
      ? scores[condition.split('/')[0]][path]
      : scores[path];
    console.error(
      `${condition ?? path} · ${throughput.toFixed(1)} steps/s · ${
        sliceP95.toFixed(1)
      } ms p95 slice · ${animationHz.toFixed(1)} animation callbacks/s`,
    );
  }
  return run;
});
console.log(JSON.stringify(report, null, 2));
