import { withBenchmarkChrome } from './benchmark-chrome.js';
import { parsePairedProfileFile } from './crystal-web/paired-profile-file.js';
import { profilePage } from './transport-copy-benchmark.js';

const durationMs = 6000;
const [chrome, recipe, ...options] = Deno.args;
const adapters = options.filter((value) =>
  /^--adapter-luid=-?\d+,\d+$/.test(value)
);
const repeats = options.filter((value) => /^--repeats=[1-9]\d*$/.test(value));
if (
  !chrome || !recipe || adapters.length > 1 || repeats.length > 1 ||
  adapters.length + repeats.length !== options.length
) {
  throw new Error(
    'Usage: benchmark-live-profile-chart.js CHROME SAVED_RUN_JSON [--adapter-luid=HIGH,LOW] [--repeats=3]',
  );
}
const path = await Deno.realPath(recipe);
const saved = parsePairedProfileFile(await Deno.readTextFile(path));
const count = repeats.length ? Number(repeats[0].split('=')[1]) : 3;
if (!Number.isSafeInteger(count)) {
  throw new Error('Pass a safe integer to --repeats.');
}
const flags = adapters.length
  ? [
    '--use-angle=d3d11',
    adapters[0].replace('--adapter-luid=', '--use-adapter-luid='),
  ]
  : [];

function captureAdapter() {
  const request = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (options) {
    const adapter = await request.call(this, options);
    if (adapter) {
      const { vendor, architecture, isFallbackAdapter } = adapter.info;
      globalThis.playbackAdapter = { vendor, architecture, isFallbackAdapter };
    }
    return adapter;
  };
}

// The lab still owns scheduling, rendering, and reading its chart samples.
async function observePlayback(page, startStep, repeats, duration) {
  const { el, ready } = page();
  const { Lab } = await import('/pkg/pattern_engine.js');
  const frame = Lab.prototype.frame;
  const wait = Lab.prototype.wait_for_frame;
  const chartStep = el('live-paired-step');
  const slice = el('slice');
  const renderer = el('live-paired-renderer');
  const play = el('play');
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const nextFrame = () =>
    new Promise((resolve) => requestAnimationFrame(resolve));
  const stepOf = (text) => Number(text.replaceAll(',', ''));
  const playOn = () => play.getAttribute('aria-pressed') === 'true';
  let active;
  let submitted;

  Lab.prototype.frame = function (...args) {
    const drawn = frame.apply(this, args);
    if (drawn && active) {
      // The optional width argument identifies a chart rendered in this frame.
      const [steps, , , , , height, , , , measure, transport, packed, width] =
        args;
      const input = active.pendingInput?.slice === Math.round(height * 100)
        ? active.pendingInput
        : undefined;
      const chartPath = measure && transport
        ? (packed ? 'readback' : width ? 'resident' : 'other')
        : null;
      submitted = { run: active, steps, input, chartPath };
    }
    return drawn;
  };
  Lab.prototype.wait_for_frame = function () {
    const result = wait.call(this);
    if (submitted) {
      const shot = submitted;
      submitted = undefined;
      result.then(() => {
        if (shot.run !== active) return;
        const time = performance.now() - active.started;
        active.frames.push({
          ready_ms: time,
          steps: shot.steps,
          chart: shot.chartPath,
        });
        if (shot.input && shot.input.frame_ready_ms === null) {
          shot.input.frame_ready_ms = time;
          if (active.pendingInput === shot.input) {
            active.pendingInput = undefined;
          }
        }
      }, () => {});
    }
    return result;
  };

  const chartObserver = new MutationObserver(() => {
    if (!active) return;
    const match = chartStep.textContent.match(/^Step ([\d,]+)$/);
    if (match) {
      active.updates.push({
        ready_ms: performance.now() - active.started,
        step: stepOf(match[1]),
      });
    }
  });
  chartObserver.observe(chartStep, { childList: true });
  const reports = [];

  for (let repeat = 0; repeat < repeats; repeat++) {
    const paths = repeat % 2
      ? ['resident', 'readback']
      : ['readback', 'resident'];
    for (const path of paths) {
      await ready(
        () => !el('restore-paired-profile').disabled,
        'the saved workload',
      );
      el('restore-paired-profile').click();
      await ready(() =>
        !el('restore-paired-profile').disabled &&
        el('paired-restore-status').textContent.startsWith(
          'Restored halite at step ',
        ), 'the restored field');
      if (stepOf(el('step').value) !== startStep || playOn()) {
        throw new Error('Unexpected restored playback state');
      }

      if (el('attachment').getAttribute('aria-pressed') !== 'true') {
        el('attachment').click();
      }
      renderer.value = path;
      renderer.dispatchEvent(new Event('change', { bubbles: true }));
      slice.value = '0';
      slice.dispatchEvent(new Event('input', { bubbles: true }));
      el('view').scrollIntoView({ block: 'start', behavior: 'instant' });
      await ready(
        () =>
          !renderer.disabled && renderer.value === path &&
          stepOf(chartStep.textContent.replace('Step ', '')) === startStep,
        'the live ' + path + ' chart',
      );
      await nextFrame();
      await nextFrame();

      const box = el('live-paired-preview');
      const viewport = [box.clientWidth, box.clientHeight];
      const elapsed = () => performance.now() - active.started;
      const inputs = [];
      const frames = [];
      const updates = [];
      active = { started: performance.now(), inputs, frames, updates };
      play.click();
      const heights = [-59, 18, -12, 49, 6];
      const gaps = [166, 237, 191, 213, 159];
      let target = 130;
      let inputIndex = 0;
      while (target < duration - 210) {
        await pause(Math.max(0, target - elapsed()));
        const value = heights[inputIndex % heights.length];
        slice.value = String(value);
        const input = {
          slice: value,
          input_ms: elapsed(),
          frame_ready_ms: null,
        };
        active.pendingInput = input;
        inputs.push(input);
        slice.dispatchEvent(new Event('input', { bubbles: true }));
        target += gaps[inputIndex++ % gaps.length];
      }
      await pause(Math.max(0, duration - elapsed()));
      const windowMs = elapsed();
      play.click();
      active = undefined;
      if (
        renderer.value !== path || frames.some((shot) =>
          shot.chart && shot.chart !== path
        ) ||
        !frames.length || !updates.length || el('view-error').hidden === false
      ) {
        throw new Error('Playback did not complete on the selected path');
      }
      reports.push({
        repeat: repeat + 1,
        renderer: path,
        viewport,
        window_ms: windowMs,
        frames,
        chart_updates: updates,
        cutaway_inputs: inputs,
      });
    }
  }
  chartObserver.disconnect();
  return reports;
}

await withBenchmarkChrome(chrome, flags, async (send) => {
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (exceptionDetails) {
      throw new Error(
        exceptionDetails.exception?.description ?? exceptionDetails.text,
      );
    }
    return result.value;
  };
  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1280,
    height: 1024,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  });
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'globalThis.profileBenchmarkGridEdge = ' +
      saved.workload.grid_edge +
      '; if (navigator.gpu) (' + captureAdapter.toString() + ')();',
  });
  await send('Page.navigate', { url: 'http://127.0.0.1:8080/' });
  const deadline = Date.now() + 10000;
  while (await evaluate('location.origin') !== 'http://127.0.0.1:8080') {
    if (Date.now() > deadline) throw new Error('The local lab did not load');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await evaluate(
    '(' + profilePage.toString() + ')().ready(() => ' +
      'document.getElementById("scene")?.hidden === false, "the live halite chamber")',
  );
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: '#paired-profile-file',
  });
  await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  const runs = await evaluate(
    '(' + observePlayback.toString() + ')(' + [
      profilePage.toString(),
      saved.workload.step,
      count,
      durationMs,
    ].join(', ') + ')',
  );
  const { product } = await send('Browser.getVersion');
  console.log(JSON.stringify(
    {
      format: 'pattern-engine-live-profile-chart-benchmark',
      schema_version: 1,
      browser: product,
      adapter: await evaluate('globalThis.playbackAdapter'),
      chrome_flags: flags,
      starting_workload: saved.workload,
      runs,
    },
    null,
    2,
  ));
});
