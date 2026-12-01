import { withBenchmarkChrome } from './benchmark-chrome.js';
import { selectPairedProfileReplay } from './crystal-web/paired-profile-file.js';
import { parsePlaybackCaptureFile } from './crystal-web/playback-capture.js';
import { serveAsset } from './serve.js';

const [chrome, ...options] = Deno.args;
const live = options.includes('--live');
if (!chrome || options.length !== Number(live)) {
  throw new Error('Usage: verify-portfolio.js CHROME [--live]');
}

const study = '/paired-profile-study.html';
const profileReplay = '/?replay=halite-profiles#profile-replay';
const chapters = ['chamber-playback-study', 'chamber-playback-sizes'];
const gallery = 'chamber-progression';
const replay = 'pattern-engine-halite-archived-8.json';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function until(description, predicate) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await pause(50);
  }
  throw new Error('Timed out waiting for ' + description);
}

async function evaluate(send, probe, ...args) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression: '(' + probe.toString() + ')(...' + JSON.stringify(args) + ')',
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  }
  return result.value;
}

function waitForPage(send, description, probe, ...args) {
  return until(description, async () => {
    try {
      return await evaluate(send, probe, ...args);
    } catch (error) {
      if (
        !/execution context (was destroyed|with given id)|cannot find context/i.test(
          error.message,
        )
      ) throw error;
    }
  });
}

async function navigate(send, url) {
  const { errorText } = await send('Page.navigate', { url });
  check(!errorText, 'Could not open ' + url + ' · ' + errorText);
  await waitForPage(
    send,
    url,
    (expected) => location.href === expected && document.readyState !== 'loading',
    url,
  );
}

async function fetchAsset(url, type) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
  check(response.ok, url + ' returned HTTP ' + response.status);
  check(
    response.headers.get('Content-Type')?.split(';')[0] === type,
    'Unexpected MIME type at ' + url,
  );
  return new Uint8Array(await response.arrayBuffer());
}

async function sameBytes(actual, expected, label) {
  const hashes = await Promise.all(
    [actual, expected].map(async (bytes) =>
      new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    ),
  );
  check(
    hashes[0].every((byte, index) => byte === hashes[1][index]),
    label + ' did not match its source file',
  );
}

const file = (name) => new URL('./crystal-web/' + name, import.meta.url);

async function auditArchives(origin, links) {
  const unique = new Set(links);
  const walkthroughArchives = [gallery, 'chamber-playback', chapters[1]];
  for (const archive of walkthroughArchives) {
    check(
      unique.has('/' + archive + '-data.json'),
      'The ' + archive + ' archive link is missing',
    );
  }
  const decoder = new TextDecoder();
  let bytes = 0;
  for (const path of [...unique].sort()) {
    const response = await fetchAsset(origin + path, 'application/json');
    try {
      JSON.parse(decoder.decode(response));
    } catch (error) {
      throw new Error(path + ' did not contain valid JSON', { cause: error });
    }
    await sameBytes(response, await Deno.readFile(file(path.slice(1))), path);
    bytes += response.length;
  }
  console.log(
    'Archive links checked. ' + unique.size + ' unique files, ' + bytes.toLocaleString('en') +
      ' bytes.',
  );
}

async function download(profile, name) {
  return await until(name + ' download', async () => {
    try {
      return await Deno.readFile(profile + '/' + name);
    } catch (error) {
      const writing = Deno.build.os === 'windows' && error.message.includes('(os error 32)');
      if (!(error instanceof Deno.errors.NotFound) && !writing) throw error;
    }
  });
}

async function verifyPreview(origin, send, profile) {
  const page = (probe, ...args) => evaluate(send, probe, ...args);
  const ready = (description, probe, ...args) =>
    waitForPage(send, description, probe, ...args);
  const click = (selector) =>
    page((selector) => document.querySelector(selector).click(), selector);

  await send('Emulation.setDeviceMetricsOverride', {
    width: 320,
    height: 800,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
  await navigate(send, origin + '/#walkthrough');
  await click('#walkthrough-chamber');
  await ready('the captured fluorite preview', () => {
    const poster = document.querySelector('#poster');
    return location.hash === '#lab' &&
      !document.querySelector('#chamber-preview-caption').hidden &&
      document.querySelector('#scene').hidden && !poster.hidden &&
      poster.src.endsWith('/chamber-step-120-cutaway.jpg') && poster.naturalWidth > 0;
  });
  check(
    await page(() => document.documentElement.scrollWidth === innerWidth),
    'The 320 px preview overflows horizontally',
  );
  await click('#shared-chamber-study a');
  await ready(
    'the gallery controls',
    () =>
      location.hash === '#chamber-progression' &&
      !document.querySelector('#chamber-progression-steps').hidden,
  );
  await click('#chamber-progression-steps input[value="0"]');
  await ready(
    'both seed images',
    () =>
      document.querySelector('#chamber-progression').dataset.step === '0' &&
      ['surface', 'cutaway'].every((view) =>
        document.querySelector('#chamber-progression-' + view).naturalWidth > 0
      ),
  );
  await click('#chamber-progression a[download]');
  const name = gallery + '-data.json';
  await sameBytes(
    await download(profile, name),
    await Deno.readFile(file(name)),
    'Gallery download',
  );
  const links = await page(() =>
    Array.from(document.querySelectorAll('a[download]'), (anchor) => new URL(anchor.href))
      .filter((url) => url.origin === location.origin && url.pathname.endsWith('.json'))
      .map((url) => url.pathname)
  );

  for (const chapter of chapters) {
    await navigate(send, origin + study + '#' + chapter);
    await ready(
      chapter + ' chart',
      (id) => !document.getElementById(id + '-results').hidden,
      chapter,
    );
  }
  const aligned = () =>
    Math.abs(document.querySelector('#chamber-playback-sizes').getBoundingClientRect().top) <=
      16;
  await ready('the chart fragment to align', aligned);
  await page(() => {
    document.documentElement.style.overflowAnchor =
      document.body.style.overflowAnchor =
        'none';
    const spacer = document.createElement('div');
    spacer.id = 'verification-spacer';
    spacer.style.height = '1200px';
    document.body.prepend(spacer);
  });
  await ready('the fragment to recover after a 1,200 px shift', aligned);
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x: 160,
    y: 200,
    deltaX: 0,
    deltaY: 560,
  });
  const scrolledPast = (distance) =>
    document.querySelector('#chamber-playback-sizes').getBoundingClientRect().top < -distance;
  await ready('the visitor to scroll past the linked heading', scrolledPast, 300);
  await page(async () => {
    document.querySelector('#verification-spacer').style.height = '1350px';
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve))
    );
  });
  check(await page(scrolledPast, 100), 'The fragment took over after the visitor scrolled');

  await click('a[href*="replay=halite-batches"]');
  await ready(
    'the archived Halite comparison',
    () =>
      location.hash === '#batch-replay' &&
      !document.querySelector('#batch-replay-archive').hidden,
  );
  await click('#batch-replay-archive .playback-p95');
  await ready('the p95 timeline', () =>
    document.querySelector('#playback-timeline').open &&
    document.querySelector('#playback-timeline .capture-timeline-summary')?.value);
  await click('#batch-replay-archive [aria-label="Download archived 8 steps JSON"]');
  const report = parsePlaybackCaptureFile(
    new TextDecoder().decode(await download(profile, replay)),
  );
  check(
    report.workload.grid_edge === 160 && report.growth_batch === 8 &&
      report.slice_response.requested === 30,
    'The Halite download did not reproduce the archived eight-step run',
  );
  await navigate(send, origin + study + '#performance');
  await click('#performance-compute a[href*="replay=halite-profiles"]');
  await ready(
    'the saved 64³ profile replay',
    (expected) =>
      location.href === expected &&
      document.querySelector('#paired-profile-benchmark').open &&
      !document.querySelector('#profile-replay').hidden &&
      !document.querySelector('#paired-profile-comparison').hidden &&
      document.querySelector('#paired-comparison-workload').textContent
        .includes('64³ halite') &&
      document.querySelector('#paired-comparison-workload').textContent
        .includes('Step 96') &&
      document.querySelector('#paired-comparison-saved').textContent.includes(
        'GeForce RTX 5070 Ti',
      ),
    origin + profileReplay,
  );
  check(
    await page(() =>
      document.querySelector('#run-profile-replay').disabled &&
      document.documentElement.scrollWidth === innerWidth
    ),
    'The profile replay enabled WebGPU or overflowed in the 320 px preview',
  );
  console.log(
    'The 320 px preview, gallery and replay downloads, both charts, fragment scrolling, and the archived profile replay passed.',
  );
  return links;
}

async function verifyLive(origin, send) {
  await navigate(send, origin + '/?experiment=chamber&walkthrough=1#lab');
  await waitForPage(send, 'the live chamber', () => {
    const error = document.querySelector('#view-error');
    if (!error.hidden) throw new Error(error.textContent);
    return !document.querySelector('#scene').hidden &&
      !document.querySelector('#viewer-controls').disabled;
  });
  const seededCutaway = await evaluate(
    send,
    () =>
      document.querySelector('#step').value === '0' &&
      document.querySelector('#play').getAttribute('aria-pressed') === 'false' &&
      document.querySelector('#cut').getAttribute('aria-pressed') === 'true' &&
      document.querySelector('#channel').value === '3',
  );
  check(
    seededCutaway,
    'The live guide did not open paused at the seeds with the fluorite cutaway',
  );
  await evaluate(send, () => {
    const playback = document.querySelector('#chamber-playback');
    playback.value = 'fast-direct';
    playback.dispatchEvent(new Event('change', { bubbles: true }));
    if (playback.value !== 'fast-direct') {
      throw new Error('Fast direct playback is unavailable');
    }
    document.querySelector('#play').click();
  });
  await waitForPage(
    send,
    'completed fast-mode growth',
    () =>
      Number(document.querySelector('#step').value.replaceAll(',', '')) > 0 &&
      Number(document.querySelector('#playback-steps-rate').textContent) > 0,
  );
  const adapter = await evaluate(send, () => {
    document.querySelector('#play').click();
    return document.querySelector('#adapter').textContent;
  });
  console.log(
    'Live WebGPU initialized at the seeds and completed Fast direct growth on ' + adapter +
      '.',
  );

  const archive = JSON.parse(
    await Deno.readTextFile(file('paired-profile-study-data.json')),
  );
  const saved = selectPairedProfileReplay(archive);
  await navigate(send, origin + profileReplay);
  await waitForPage(
    send,
    'the live profile replay controls',
    () => !document.querySelector('#run-profile-replay').disabled,
  );
  await evaluate(send, () => {
    document.querySelector('#run-profile-replay').click();
    document.querySelector('#cancel-paired-restore').click();
  });
  await waitForPage(
    send,
    'the cancelled restore',
    () =>
      document.querySelector('#profile-replay-status').textContent.includes(
        'cancelled',
      ) &&
      !document.querySelector('#run-profile-replay').disabled &&
      document.querySelector('#live-profile-results').hidden,
  );
  await evaluate(
    send,
    () => document.querySelector('#run-profile-replay').click(),
  );
  const compared = await waitForPage(
    send,
    'the profile timings and field comparison',
    () => {
      const status =
        document.querySelector('#profile-replay-status').textContent;
      if (/stopped\./i.test(status)) throw new Error(status);
      const comparison = document.querySelector(
        '#paired-comparison-fingerprint',
      );
      if (
        comparison.hidden ||
        document.querySelector('#live-profile-results').hidden
      ) return null;
      return {
        fingerprint:
          document.querySelector('#live-profile-fingerprint code').textContent,
        match: comparison.dataset.match,
        step: document.querySelector('#step').value,
        summary: document.querySelector('#live-profile-status').textContent,
      };
    },
  );
  check(
    /^[0-9a-f]{64}$/.test(compared.fingerprint) &&
      compared.match === String(compared.fingerprint === saved.field_sha256) &&
      compared.step === '96' &&
      compared.summary.includes('64 counts matched exactly') &&
      compared.summary.includes('65 flow totals passed scalar validation'),
    'The live profile replay did not validate step 96 and compare its field fingerprint',
  );
  console.log(
    'The live profile replay cancelled, retried, and benchmarked the 64³ field with fingerprint match ' +
      compared.match + '.',
  );
}

const server = Deno.serve({ hostname: '127.0.0.1', port: 0, onListen() {} }, serveAsset);
const origin = 'http://127.0.0.1:' + server.addr.port;
try {
  const wasm = await fetchAsset(origin + '/pkg/pattern_engine_bg.wasm', 'application/wasm')
    .catch((error) => {
      throw new Error(
        'The browser package could not be served. See the local build commands in README.md.',
        { cause: error },
      );
    });
  check(
    wasm.length > 8 && wasm.slice(0, 8).join(',') === '0,97,115,109,1,0,0,0',
    'Invalid Wasm header',
  );
  await fetchAsset(origin + '/pkg/pattern_engine.js', 'text/javascript');
  const prototype = await fetch(origin + '/prototype', { signal: AbortSignal.timeout(10000) });
  check(
    prototype.ok && prototype.redirected && prototype.url === origin + '/prototype/',
    'The 2D prototype route failed',
  );
  await prototype.body.cancel();

  const links = await withBenchmarkChrome(
    chrome,
    ['--disable-gpu', '--disable-unsafe-webgpu'],
    (send, profile) => verifyPreview(origin, send, profile),
  );
  await auditArchives(origin, links);
  if (live) await withBenchmarkChrome(chrome, [], (send) => verifyLive(origin, send));
} finally {
  await server.shutdown();
}
