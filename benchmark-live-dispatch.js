import { withBenchmarkChrome } from './benchmark-chrome.js';
import {
  emptySpaceFixedOrder,
  emptySpaceFixedWorkload,
  scoreEmptySpaceFixed,
} from './crystal-web/empty-space-fixed.js';
import { playbackSlicePlan } from './crystal-web/playback-capture.js';
import {
  refinementCampaignOrder,
  refinementProcessOrder,
  scoreRefinementCampaignBlock,
  scoreRefinementProcessBlock,
} from './crystal-web/refinement-campaign.js';
import {
  isViewReadModeFlag,
  originalOrderReplayMode,
  refinementReplayStep,
  scoreViewReadReplay,
  viewReadReplayOrder,
  viewReadReplayWorkload,
} from './crystal-web/view-reads-live.js';
import {
  chamberPlaybackRepeats,
  liveDispatchOrder,
  liveDispatchRepeats,
  liveDispatchSweepPlan,
  liveDispatchWorkload,
  scoreLiveDispatchRun,
  scoreLiveDispatchSweepRun,
} from './crystal-web/live-dispatch.js';

const [chrome, adapter, repeatArg, ...options] = Deno.args;
const repeat = Number(repeatArg);
const selections = options.filter((option) =>
  /^--adapter-luid=-?\d+,\d+$/.test(option)
);
const [selection] = selections;
const sweep = options.includes('--sweep');
const early = options.includes('--empty-space-120');
const orderControl = options.includes('--original-order-control');
const campaign = options.includes('--refinement-campaign');
const isolatedCampaign = options.includes('--refinement-campaign-isolated');
const processCampaign = options.includes('--refinement-campaign-processes');
const readOptions = options.filter(isViewReadModeFlag);
const modeCount = [
  sweep,
  early,
  orderControl,
  campaign,
  isolatedCampaign,
  processCampaign,
].filter(Boolean).length + readOptions.length;
const viewReads = orderControl
  ? originalOrderReplayMode
  : readOptions[0]?.split('=')[1];
const mature = options.includes(`--start-step=${refinementReplayStep}`);
const viewReadStart =
  mature || orderControl || campaign || isolatedCampaign || processCampaign
    ? refinementReplayStep
    : 0;
const repeats = early ? chamberPlaybackRepeats : liveDispatchRepeats;
if (
  !chrome || !adapter?.trim() || !repeats.includes(repeat) ||
  modeCount > 1 ||
  (mature && viewReads !== 'refinement-cache') ||
  selections.length > 1 ||
  options.length !== selections.length + modeCount + Number(mature)
) {
  throw new Error(
    'Usage: benchmark-live-dispatch.js CHROME ADAPTER_LABEL REPEAT [--adapter-luid=HIGH,LOW] [--sweep | --empty-space-120 | --view-reads=MODE [--start-step=240] | --original-order-control | --refinement-campaign | --refinement-campaign-isolated | --refinement-campaign-processes]',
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
    render_rate_hz: renderRate,
    warmup_frames: warmup,
    viewport_px: [width, height],
    camera: { yaw, pitch, distance },
    cut_mode: cut,
    start_slice_percent: startSlice,
    empty_space_until_step: cutoff,
    view_reads: viewReads,
  } = workload;
  const animation = () => new Promise(requestAnimationFrame);
  const draw = (lab, steps, percent, tiled, skipEmpty = false) =>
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
      skipEmpty,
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

  function record(lab, path) {
    const frames = [];
    const inputs = [];
    const tickPeriod = renderRate ? 1000 / renderRate : 0;
    const scheduledTicks = windowMs * (renderRate ?? 0) / 1000;
    let render_ticks = 0;
    let busy_ticks = 0;
    let nextTick = 0;
    let pending = null;
    let slice = startSlice;
    let lastAdvance = -Infinity;
    let fieldStep = startStep;
    let work;
    let raf;
    let timer;
    let frameTimer;
    const startedAt = performance.now();
    const endsAt = startedAt + windowMs;

    return new Promise((resolve, reject) => {
      const stop = () => {
        cancelAnimationFrame(raf);
        clearTimeout(timer);
        clearTimeout(frameTimer);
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

      function finish() {
        stop();
        Promise.resolve(work).then(() =>
          resolve({
            frames,
            inputs,
            ...(renderRate &&
              {
                render_ticks,
                busy_ticks,
                missed_ticks: scheduledTicks - render_ticks,
              }),
            step: fieldStep,
          }), reject);
      }

      function maybeDraw(now, at, tick) {
        if (work) {
          if (renderRate) busy_ticks++;
          return;
        }
        const steps = now - lastAdvance >= interval ? batch : 0;
        if (!steps && pending === null) return;
        try {
          const skipEmpty = path === 'skip-early' &&
            fieldStep + steps <= cutoff;
          if (!draw(lab, steps, slice, path === 'tiled', skipEmpty)) return;
          fieldStep += steps;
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
              ...(renderRate && { tick }),
              ...(cutoff && { skip_empty_space: skipEmpty }),
            });
            work = undefined;
          });
          work.catch(fail);
        } catch (error) {
          fail(error);
        }
      }

      function animationFrame(now) {
        const at = performance.now();
        if (at >= endsAt) return finish();
        raf = requestAnimationFrame(animationFrame);
        maybeDraw(now, at);
      }

      function scheduleFixedFrame() {
        const delay = startedAt + nextTick * tickPeriod - performance.now();
        frameTimer = setTimeout(fixedFrame, Math.ceil(Math.max(0, delay)));
      }

      function fixedFrame() {
        const at = performance.now();
        if (at >= endsAt) return finish();
        const tick = Math.min(
          scheduledTicks - 1,
          Math.floor((at - startedAt) / tickPeriod),
        );
        if (tick < nextTick) return scheduleFixedFrame();
        // A late callback consumes the most recent slot and leaves the expired slots missed.
        nextTick = tick + 1;
        scheduleFixedFrame();
        render_ticks++;
        maybeDraw(startedAt + tick * tickPeriod, at, tick);
      }

      schedule(0);
      if (renderRate) scheduleFixedFrame();
      else raf = requestAnimationFrame(animationFrame);
    });
  }

  try {
    const { default: init, create_lab } = await import(
      '/pkg/pattern_engine.js'
    );
    await init();
    document.body.replaceChildren();
    document.body.style.margin = '0';
    let tiled_preparation_ms = cutoff || viewReads ? 0 : undefined;
    let empty_space_preparation_ms;
    for (const path of order) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      canvas.style.display = 'block';
      document.body.append(canvas);
      const scene = { canvas };
      scenes.push(scene);
      // The order control keeps two trace labels for the same original renderer.
      const viewShader = viewReads &&
        (path === 'original-repeat' ? 'original' : path);
      const lab = scene.lab = await create_lab(
        canvas,
        halite,
        rotation,
        'mixed',
        'chamber',
        calcite,
        fluorite,
        edge,
        viewShader,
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
      if (path === 'skip-early') {
        if (typeof lab.prepare_live_empty_space !== 'function') {
          throw new Error(
            'Build the current browser package for the early-skipping replay.',
          );
        }
        const at = performance.now();
        await lab.prepare_live_empty_space();
        empty_space_preparation_ms = performance.now() - at;
      }
      await advance(
        lab,
        cutoff || viewReads ? startStep : startStep - warmup * batch,
      );
      for (let drawn = 0; drawn < warmup;) {
        await animation();
        if (!draw(lab, batch, startSlice, tiled)) continue;
        await lab.wait_for_frame();
        drawn++;
      }
      if (cutoff || viewReads) {
        reset(lab);
        await advance(lab, startStep);
      }
      const start = await lab.chamber_calibration_state();
      let start_sha256;
      try {
        start_sha256 = start.field_sha256();
      } finally {
        start.free();
      }
      const trace = await record(lab, path);
      const final = await lab.chamber_calibration_state();
      captures.push({ path, start_sha256, ...trace, final });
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
    return {
      adapterInfo,
      tiled_preparation_ms,
      measurements,
      ...(cutoff && { empty_space_preparation_ms }),
    };
  } finally {
    for (const { final } of captures) final.free();
    for (const { canvas, lab } of scenes) {
      lab?.free();
      canvas.remove();
    }
    GPU.prototype.requestAdapter = requestAdapter;
  }
}

function logViewReadReplay(run) {
  const { timings, jointInputs } = scoreViewReadReplay(run, viewReadStart);
  for (
    const [path, { throughput, frameP95, matchedSliceP95 }] of Object.entries(
      timings,
    )
  ) {
    const matched = matchedSliceP95 === null
      ? '—'
      : matchedSliceP95.toFixed(1) + ' ms';
    console.error(
      `${path} · ${throughput.toFixed(1)} steps/s · ${
        frameP95.toFixed(1)
      } ms p95 frame · ${matched} matched slice p95`,
    );
  }
  console.error(`${jointInputs} shared slice completions.`);
}

async function capturePair(send, mode, isolatedPath) {
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: sweep ? 1280 : 1024,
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
  const conditions = mode
    ? [{
      workload: viewReadReplayWorkload(mode, viewReadStart),
      order: isolatedPath ? [isolatedPath] : viewReadReplayOrder(repeat, mode),
    }]
    : early
    ? [{
      workload: emptySpaceFixedWorkload,
      order: emptySpaceFixedOrder(repeat),
    }]
    : sweep
    ? liveDispatchSweepPlan(repeat)
    : [{
      workload: liveDispatchWorkload,
      order: liveDispatchOrder(repeat),
    }];
  const cases = [];
  let actualAdapter;
  const inputs = JSON.stringify(playbackSlicePlan('burst'));
  for (const { id, workload, order } of conditions) {
    const label = id ? `${id} · ` : '';
    console.error(
      `Repeat ${repeat} · ${adapter} · ${label}${order.join(' then ')}`,
    );
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${measure})(${JSON.stringify(workload)}, ${inputs}, ${
        JSON.stringify(order)
      })`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    const { adapterInfo, ...data } = result.value;
    if (
      actualAdapter &&
      JSON.stringify(actualAdapter) !== JSON.stringify(adapterInfo)
    ) {
      throw new Error('WebGPU changed adapters between sweep conditions.');
    }
    actualAdapter = adapterInfo;
    cases.push({ ...(id && { condition: id }), workload, ...data });
  }
  const { product } = await send('Browser.getVersion');
  const environment = {
    chrome: product,
    adapter: actualAdapter,
    chrome_flags: flags,
  };
  const run = {
    environment,
    adapter,
    repeat,
    ...(sweep ? { cases } : cases[0]),
  };
  if (mode) {
    if (!isolatedPath) logViewReadReplay(run);
    return run;
  }
  if (early) {
    const { timings } = scoreEmptySpaceFixed(run);
    for (
      const [path, { throughMs, earlyUnfilledSlots, throughput }] of Object
        .entries(timings)
    ) {
      console.error(
        `${path} · step 72 in ${
          throughMs.toFixed(1)
        } ms · ${earlyUnfilledSlots} open or missed early slots · ${
          throughput.toFixed(1)
        } steps/s`,
      );
    }
    return run;
  }
  const summaries = sweep
    ? scoreLiveDispatchSweepRun(run)
    : { paced: scoreLiveDispatchRun(run) };
  for (const [id, summary] of Object.entries(summaries)) {
    for (
      const [path, { throughput, frameP95, inputs, busyPercent }] of Object
        .entries(summary)
    ) {
      const busy = sweep ? ` · ${busyPercent.toFixed(1)}% ticks busy` : '';
      console.error(
        `${id} · ${path} · ${throughput.toFixed(1)} steps/s · ${
          frameP95.toFixed(1)
        } ms p95 frame · ${inputs} inputs${busy}`,
      );
    }
  }
  return run;
}

async function captureIsolatedPair(mode) {
  const runs = [];
  for (const path of viewReadReplayOrder(repeat, mode)) {
    runs.push(
      await withBenchmarkChrome(
        chrome,
        flags,
        (send) => capturePair(send, mode, path),
      ),
    );
  }
  const [first, second] = runs;
  if (
    first.measurements.length !== 1 || second.measurements.length !== 1 ||
    first.tiled_preparation_ms !== second.tiled_preparation_ms ||
    JSON.stringify(first.workload) !== JSON.stringify(second.workload) ||
    JSON.stringify(first.environment) !== JSON.stringify(second.environment)
  ) throw new Error('Separated Chrome runs used different replay conditions.');
  const pair = {
    ...first,
    separate_processes: true,
    measurements: [...first.measurements, ...second.measurements],
  };
  logViewReadReplay(pair);
  return pair;
}

async function captureCampaignPairs(separateProcesses) {
  const pairs = [];
  for (const mode of refinementCampaignOrder(repeat)) {
    pairs.push(
      separateProcesses
        ? await captureIsolatedPair(mode)
        : await withBenchmarkChrome(chrome, flags, (send) =>
          capturePair(send, mode)),
    );
  }
  return pairs;
}

async function measureCampaignBlock() {
  const block = {
    adapter,
    repeat,
    pairs: await captureCampaignPairs(isolatedCampaign),
  };
  scoreRefinementCampaignBlock(block, isolatedCampaign);
  return block;
}

async function measureProcessBlock() {
  const protocols = [];
  for (const protocol of refinementProcessOrder(repeat)) {
    console.error(`Repeat ${repeat} · ${protocol} Chrome processes`);
    protocols.push({
      protocol,
      pairs: await captureCampaignPairs(protocol === 'separate'),
    });
  }
  const block = { adapter, repeat, protocols };
  scoreRefinementProcessBlock(block);
  return block;
}

const report = processCampaign
  ? await measureProcessBlock()
  : campaign || isolatedCampaign
  ? await measureCampaignBlock()
  : await withBenchmarkChrome(chrome, flags, (send) =>
    capturePair(send, viewReads));

console.log(JSON.stringify(report, null, 2));
