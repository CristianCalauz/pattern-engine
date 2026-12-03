import { withBenchmarkChrome } from './benchmark-chrome.js';
import { parseBenchmarkFile } from './crystal-web/benchmark-file.js';
import { batchReplayRuns } from './crystal-web/batch-replay.js';
import { burstPlaybackSetupMatches } from './crystal-web/burst-paired-metrics.js';
import { summarizeHaliteBerylFixedXSlab } from './crystal-web/halite-beryl-study.js';
import { selectPairedProfileReplay } from './crystal-web/paired-profile-file.js';
import { parsePlaybackCaptureFile } from './crystal-web/playback-capture.js';
import { xSlabReportName } from './crystal-web/x-slab-benchmark.js';
import { serveAsset } from './serve.js';

const [chrome, ...options] = Deno.args;
const live = options.includes('--live');
const adapterLuid = options.find(option => /^--adapter-luid=-?\d+,\d+$/.test(option));
const expectedAdapter = options.find(option => option.startsWith('--expect-adapter='))?.slice('--expect-adapter='.length).trim();
if (!chrome ||
    options.length !== Number(live) + Number(Boolean(adapterLuid)) + Number(Boolean(expectedAdapter)) ||
    (expectedAdapter && !live) ||
    (adapterLuid && (Deno.build.os !== 'windows' || !expectedAdapter))) {
  throw new Error('Usage: verify-portfolio.js BROWSER [--live [--expect-adapter=NAME [--adapter-luid=HIGH,LOW]]]');
}

const study = '/paired-profile-study.html';
const berylStudy = '#halite-beryl-performance';
const berylArchive = 'halite-beryl-performance-data.json';
const berylBrowserStudy = '#halite-beryl-browser';
const berylBrowserArchive = 'halite-beryl-browser-data.json';
const berylPaddingStudy = '#halite-beryl-browser-padding';
const berylPaddingArchive = 'halite-beryl-browser-padding-data.json';
const berylSplitStudy = '#halite-beryl-split';
const berylSplitArchive = 'halite-beryl-split-data.json';
const berylLargerSplitArchive = 'halite-beryl-split-96-97-data.json';
const berylXSplitArchive = 'halite-beryl-split-100-104-data.json';
const berylFixedXStudy = '#halite-beryl-fixed-x-slab';
const berylFixedXArchives = {
  0: 'halite-beryl-fixed-x-slab-step-0-data.json',
  96: 'halite-beryl-fixed-x-slab-data.json',
  120: 'halite-beryl-fixed-x-slab-step-120-data.json',
};
const berylWidthSweep = '#halite-beryl-x-slab-widths';
const berylWidthArchive = 'halite-beryl-fixed-x-slab-widths-data.json';
const submissionSizeArchive = 'halite-beryl-x-slab-submission-size-data.json';
const submissionSweepArchive = 'halite-beryl-x-slab-submission-sweep-data.json';
const calibrationSliceArchive = 'halite-beryl-x-slab-slice-response-data.json';
const sliceCadenceArchive = 'halite-beryl-x-slab-slice-cadence-data.json';
const profileReplay = '/?replay=halite-profiles#profile-replay';
const chapters = ['chamber-playback-study', 'chamber-playback-sizes'];
const gallery = 'chamber-progression';
const replay = 'pattern-engine-halite-archived-8.json';
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, message) {
  if (!condition) throw new Error(message);
}

async function until(description, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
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
        !/execution context (was destroyed|with given id)|cannot find context|inspected target navigated or closed/i.test(
          error.message,
        )
      ) throw error;
    }
  });
}

function clickControl(send, selector) {
  return evaluate(send, (selector) => document.querySelector(selector).click(), selector);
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
  check(unique.has('/' + berylArchive), 'The halite–beryl archive link is missing');
  check(unique.has('/' + berylBrowserArchive), 'The halite–beryl browser archive link is missing');
  check(unique.has('/' + berylPaddingArchive), 'The halite–beryl browser padding archive link is missing');
  check(unique.has('/' + berylSplitArchive), 'The halite–beryl split archive link is missing');
  check(unique.has('/' + berylLargerSplitArchive), 'The larger halite–beryl split archive link is missing');
  check(unique.has('/' + berylXSplitArchive), 'The halite–beryl X-slab archive link is missing');
  for (const archive of Object.values(berylFixedXArchives)) {
    check(unique.has('/' + archive), 'The fixed X-slab archive link is missing for ' + archive);
  }
  check(unique.has('/' + berylWidthArchive), 'The X slab width sweep archive link is missing');
  check(unique.has('/' + submissionSizeArchive), 'The submission-size archive link is missing');
  check(unique.has('/' + submissionSweepArchive), 'The three-schedule archive link is missing');
  check(unique.has('/' + calibrationSliceArchive), 'The calibration slice-response archive link is missing');
  check(unique.has('/' + sliceCadenceArchive), 'The slice cadence archive link is missing');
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
  const click = (selector) => clickControl(send, selector);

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
  await click('#chamber-progression a[href="#performance"]');
  await ready('the performance summary from the gallery', () =>
    location.hash === '#performance' &&
    document.querySelector('#chamber-progression').dataset.step === '0'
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
  await navigate(send, origin + '/#walkthrough');
  await click('#walkthrough-performance');
  await ready('the performance summary from the lab', () =>
    location.hash === '#performance' &&
    document.querySelector('#performance-compute') !== null
  );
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
  await navigate(send, origin + study + '#performance');
  await click('#performance a[href="' + berylStudy + '"]');
  await ready('the default halite–beryl comparison', () =>
    location.hash === '#halite-beryl-performance' &&
    document.querySelector('#halite-beryl-sweep-rows tr[data-kernel="striped"] td:nth-child(3)')?.textContent === '98.33' &&
    document.querySelector('#halite-beryl-padding-rows tr[data-kernel="striped"] td:last-child')?.textContent === '+27.6%'
  );
  const selectBackend = (id) => page((id) => {
    const select = document.querySelector('#halite-beryl-device');
    select.value = id;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }, id);
  await selectBackend('radeon-dx12');
  check(await page(() =>
    document.querySelector('#halite-beryl-padding-rows tr[data-kernel="striped"] td:last-child').textContent === '+31.2%' &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The Direct3D 12 panel showed different timings or overflowed');
  await selectBackend('geforce-vulkan');
  check(await page(() =>
    document.querySelector('#halite-beryl-padding-table').hidden &&
    document.querySelector('#halite-beryl-sweep-rows tr[data-kernel="striped"] td:last-child').textContent === '0.227'
  ), 'The GeForce panel mixed results from different adapters');
  await click('#halite-beryl-commands summary');
  check(await page(() => {
    const details = document.querySelector('#halite-beryl-commands');
    return details.open && details.textContent.includes('--halite-beryl --boundary 65 64 63') &&
      details.textContent.includes('--halite-beryl --dispatch-padding');
  }), 'The native reproduction commands did not open');
  await click(berylStudy + ' a[download]');
  await sameBytes(await download(profile, berylArchive), await Deno.readFile(file(berylArchive)), berylArchive);
  await navigate(send, origin + study + berylBrowserStudy);
  await ready('the archived halite–beryl browser comparison', () =>
    !document.querySelector('#halite-beryl-browser-table').hidden &&
    document.querySelector('#halite-beryl-browser-status').textContent.includes('23.78 ms')
  );
  await page(() => {
    document.querySelector('#halite-beryl-browser-adapter').value = 'geforce';
    const metric = document.querySelector('#halite-beryl-browser-metric');
    metric.value = 'wall';
    metric.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-browser-status').textContent.includes('2.90 ms') &&
    document.querySelector('#halite-beryl-browser-rows tr:nth-child(3) td:last-child').textContent === '3.00' &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The browser comparison mixed timing scopes or overflowed');
  await click(berylBrowserStudy + ' a[download]');
  await sameBytes(await download(profile, berylBrowserArchive), await Deno.readFile(file(berylBrowserArchive)), berylBrowserArchive);
  await click(berylBrowserStudy + ' a[href="' + berylPaddingStudy + '"]');
  await ready('the linked halite–beryl padding comparison', () =>
    location.hash === '#halite-beryl-browser-padding' &&
    !document.querySelector('#halite-beryl-browser-padding-table').hidden &&
    document.querySelector('#halite-beryl-browser-padding-status').textContent.includes('+0.3% in Chrome')
  );
  await page(() => {
    const kernel = document.querySelector('#halite-beryl-browser-padding-kernel');
    kernel.value = 'direct';
    kernel.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check(await page(() =>
    Array.from(document.querySelectorAll('#halite-beryl-browser-padding-rows td:last-child'), cell => cell.textContent)
      .join() === '+1.3%,−1.6%,−2.7%,+2.1%' &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The padding comparison mixed kernels or overflowed');
  await click(berylPaddingStudy + ' a[download]');
  await sameBytes(await download(profile, berylPaddingArchive), await Deno.readFile(file(berylPaddingArchive)), berylPaddingArchive);
  await click(berylPaddingStudy + ' a[href="' + berylSplitStudy + '"]');
  await ready('the split diagram and Radeon timing table', () =>
    location.hash === '#halite-beryl-split' &&
    document.querySelector('#halite-beryl-split-table')?.hidden === false &&
    document.querySelector('#halite-beryl-split-groups').textContent.includes('98 direct boundary workgroups') &&
    document.querySelector('#halite-beryl-split-rows tr:first-child td[data-fastest] meter')?.value === 25.27106
  );
  await click(berylSplitStudy + ' button[data-region="x"]');
  check(await page(() =>
    document.querySelector('#halite-beryl-split-region').textContent.includes('X 64 · Y 0–63 · Z 0–63')
  ), 'The exploded diagram highlighted a different slab');
  await page(() => {
    const grid = document.querySelector('#halite-beryl-split-grid');
    grid.value = '64';
    grid.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-split button[data-region="x"]').disabled &&
    document.querySelector('#halite-beryl-split-status').textContent.includes('same tiled dispatch')
  ), 'The aligned grid used boundary geometry or timings');
  await page(() => {
    for (const [id, value] of [['grid', '65'], ['adapter', 'geforce'], ['metric', 'wall']]) {
      const select = document.getElementById('halite-beryl-split-' + id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-split-rows tr:last-child td:last-child meter').value === 4 &&
    document.querySelector('#halite-beryl-split-status').textContent.includes('wall-clock time') &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The alternate adapter or timing scope showed different results');
  await click(berylSplitStudy + ' a[href="./' + berylSplitArchive + '"]');
  await sameBytes(await download(profile, berylSplitArchive), await Deno.readFile(file(berylSplitArchive)), berylSplitArchive);
  await page(() => {
    const grid = document.querySelector('#halite-beryl-split-grid');
    grid.value = '96';
    grid.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-split-region').textContent.includes('entire 96³ field') &&
    Array.from(document.querySelectorAll('#halite-beryl-split button[data-region]:not([data-region="interior"])'))
      .every(button => button.disabled) &&
    document.querySelector('#halite-beryl-split-status').textContent.includes('same tiled dispatch')
  ), 'The 96³ grid used boundary geometry or timings');
  await page(() => {
    for (const [id, value] of [['grid', '97'], ['adapter', 'radeon'], ['metric', 'gpu']]) {
      const select = document.getElementById('halite-beryl-split-' + id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  check(await page(() => {
    const method = document.querySelector('#halite-beryl-split-method').textContent;
    return document.querySelector('#halite-beryl-split-groups').textContent.includes('219 direct boundary workgroups') &&
      document.querySelector('#halite-beryl-split-rows tr:nth-child(1) td:nth-child(2)[data-fastest] meter')?.value.toFixed(2) === '88.66' &&
      document.querySelector('#halite-beryl-split-rows tr:nth-child(2) td:nth-child(3)[data-fastest] meter')?.value.toFixed(2) === '79.05' &&
      method.includes('medians of 4 repeats') && method.includes('All 32 split fields') &&
      document.documentElement.scrollWidth === innerWidth;
  }), 'The 97³ grid mixed dispatches or timing campaigns');
  await click(berylSplitStudy + ' a[href="./' + berylLargerSplitArchive + '"]');
  await sameBytes(
    await download(profile, berylLargerSplitArchive),
    await Deno.readFile(file(berylLargerSplitArchive)),
    berylLargerSplitArchive,
  );
  await click('#halite-beryl-split-explorer');
  await ready('the 97³ split workgroup explorer', () =>
    location.hash === '#workgroups' && document.querySelector('#workgroup-grid')?.value === '97' &&
    document.querySelector('#workgroup-view-split').getAttribute('aria-pressed') === 'true' &&
    document.querySelector('#workgroup-split-groups').textContent.includes('219 direct groups for 27,937 boundary voxels')
  );
  await click('#workgroup-split-edge');
  check(await page(() =>
    document.querySelector('#workgroup-split-layer').value === '96' &&
    document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('Z slab 9,409 voxels') &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The 97³ explorer did not display the outer slice at 320 px');
  await click('#workgroup-split-study');
  await ready('the original 97³ timings from the slice explorer', () =>
    location.search === '?split-grid=97' && location.hash === '#halite-beryl-split' &&
    document.querySelector('#halite-beryl-split-grid')?.value === '97' &&
    document.querySelector('#halite-beryl-split-table').hidden === false
  );
  await page(() => {
    const grid = document.querySelector('#halite-beryl-split-grid');
    grid.value = '100';
    grid.dispatchEvent(new Event('change', { bubbles: true }));
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-split-groups').textContent.includes('313 direct boundary workgroups') &&
    document.querySelector('#halite-beryl-split button[data-region="x"] small').textContent === '40,000 voxels' &&
    !document.querySelector('#halite-beryl-split-table').hidden
  ), 'The 100³ grid did not show the narrower X slab and its timings');
  await page(() => {
    const grid = document.querySelector('#halite-beryl-split-grid');
    grid.value = '104';
    grid.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click(berylSplitStudy + ' button[data-region="x"]');
  check(await page(() =>
    document.querySelector('#halite-beryl-split-groups').textContent.includes('676 direct boundary workgroups') &&
    document.querySelector('#halite-beryl-split-region').textContent.includes('X 96–103 · Y 0–103 · Z 0–103') &&
    document.querySelector('#halite-beryl-split button[data-region="y"]').disabled &&
    document.querySelector('#halite-beryl-split button[data-region="z"]').disabled &&
    document.querySelector('#halite-beryl-split-rows tr:nth-child(1) td:nth-child(2)[data-fastest] meter')?.value.toFixed(2) === '102.16' &&
    document.querySelector('#halite-beryl-split-rows tr:nth-child(2) td:nth-child(3)[data-fastest] meter')?.value.toFixed(2) === '90.46' &&
    !document.querySelector('#halite-beryl-split-table').hidden
  ), 'The 104³ comparison mixed slab geometry or timing winners');
  await click(berylSplitStudy + ' a[href="./' + berylXSplitArchive + '"]');
  await sameBytes(await download(profile, berylXSplitArchive), await Deno.readFile(file(berylXSplitArchive)), berylXSplitArchive);
  await click('#halite-beryl-split-explorer');
  await ready('the 104³ split workgroup explorer', () =>
    location.hash === '#workgroups' && document.querySelector('#workgroup-grid')?.value === '104' &&
    document.querySelector('#workgroup-split-groups').textContent.includes('676 direct groups for 86,528 boundary voxels')
  );
  await page(() => {
    const axis = document.querySelector('#workgroup-split-axis');
    axis.value = '0';
    axis.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await click('#workgroup-split-edge');
  check(await page(() =>
    document.querySelector('#workgroup-split-layer').value === '103' &&
    document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('X slab 10,816 voxels') &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The 104³ X slice did not show the wider slab at 320 px');
  await click('#workgroup-split-study');
  await ready('the 104³ timings from the slice explorer', () =>
    location.search === '?split-grid=104' && location.hash === '#halite-beryl-split' &&
    document.querySelector('#halite-beryl-split-grid')?.value === '104' &&
    document.querySelector('#halite-beryl-split-table').hidden === false
  );
  await click(berylSplitStudy + ' a[href="' + berylFixedXStudy + '"]');
  await ready('the fixed 104³ X-slab comparison', () =>
    location.hash === '#halite-beryl-fixed-x-slab' &&
    document.querySelector('#halite-beryl-fixed-x-slab-stage').value === '96' &&
    document.querySelector('#halite-beryl-fixed-x-slab-table')?.hidden === false &&
    document.querySelector('#halite-beryl-fixed-x-slab figure[data-x-slab="8"] figcaption p').textContent.includes('X 96–103') &&
    document.querySelector('#halite-beryl-fixed-x-slab figure[data-x-slab="24"] figcaption p').textContent.includes('X 80–103') &&
    document.querySelector('#halite-beryl-fixed-x-slab-rows tr:last-child td:last-child[data-fastest] meter')?.value.toFixed(2) === '87.17' &&
    document.querySelector('#halite-beryl-fixed-x-slab-status').textContent.includes('0 of 4 Vulkan repeats and 4 of 4 Chrome repeats')
  );
  await page(() => {
    for (const [id, value] of [['adapter', 'geforce'], ['metric', 'wall']]) {
      const select = document.getElementById('halite-beryl-fixed-x-slab-' + id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-fixed-x-slab-rows tr:last-child td:last-child meter')?.value === 4.9 &&
    document.querySelector('#halite-beryl-fixed-x-slab-status').textContent.includes('wall-clock time by −11.7% on Vulkan and −3.1% in Chrome') &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The fixed-field wall-clock comparison mixed scopes or overflowed at 320 px');
  await click('#halite-beryl-fixed-x-slab-ranges summary');
  for (const [step, median, pairedChange, range] of [
    ['96', 4.9, '−3.1%', null],
    ['0', 4.9, '−14.0%', '2.70–7.00'],
    ['120', 6.25, '+8.7%', '4.40–11.90'],
  ]) {
    await page((step) => {
      const stage = document.querySelector('#halite-beryl-fixed-x-slab-stage');
      stage.value = step;
      stage.dispatchEvent(new Event('change', { bubbles: true }));
    }, step);
    await ready('the step-' + step + ' fixed-field timings and ranges', (step, median, pairedChange, range) =>
      new URLSearchParams(location.search).get('x-slab-step') === step &&
      !document.querySelector('#halite-beryl-fixed-x-slab-table').hidden &&
      document.querySelector('#halite-beryl-fixed-x-slab-method').textContent.includes('from step ' + step + '.') &&
      document.querySelector('#halite-beryl-fixed-x-slab-rows tr:last-child td:last-child meter')?.value === median &&
      document.querySelector('#halite-beryl-fixed-x-slab-status').textContent.includes(pairedChange + ' in Chrome') &&
      document.querySelector('#halite-beryl-fixed-x-slab-ranges').open &&
      document.querySelector('#halite-beryl-fixed-x-slab-chrome-ranges').rows.length === 4 &&
      (!range || document.querySelector('#halite-beryl-fixed-x-slab-chrome-ranges tr:first-child td:last-child').textContent === range) &&
      document.documentElement.scrollWidth === innerWidth,
      step, median, pairedChange, range,
    );
    const archive = berylFixedXArchives[step];
    await click(berylFixedXStudy + ' a[data-x-slab-step="' + step + '"]');
    await sameBytes(await download(profile, archive), await Deno.readFile(file(archive)), archive);
  }
  for (const [width, layer, directGroups] of [['8', '96', '676'], ['24', '80', '2,028']]) {
    await click(berylFixedXStudy + ' figure[data-x-slab="' + width + '"] a');
    await ready('the ' + width + '-layer X slab on the 104³ field', (width, layer, directGroups) =>
      location.hash === '#workgroups' && document.querySelector('#workgroup-grid')?.value === '104' &&
      new URLSearchParams(location.search).get('x-slab-step') === '120' &&
      document.querySelector('#workgroup-split-width').value === width &&
      document.querySelector('#workgroup-split-axis').value === '0' &&
      document.querySelector('#workgroup-split-layer').value === layer &&
      document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('X slab 10,816 voxels') &&
      document.querySelector('#workgroup-split-groups').textContent.includes(directGroups + ' direct groups'),
      width, layer, directGroups,
    );
    if (width === '24') {
      await page(() => {
        const width = document.querySelector('#workgroup-split-width');
        width.value = '8';
        width.dispatchEvent(new Event('change', { bubbles: true }));
      });
      check(await page(() =>
        document.querySelector('#workgroup-split-layer').value === '80' &&
        document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('Tiled interior 10,816 voxels') &&
        document.documentElement.scrollWidth === innerWidth
      ), 'Switching partitions should keep X = 80 and change its owner');
    }
    await click('#workgroup-fixed-x-study');
    await ready('the fixed-field timings from the slice explorer', () =>
      location.hash === '#halite-beryl-fixed-x-slab' &&
      document.querySelector('#halite-beryl-fixed-x-slab-stage')?.value === '120' &&
      document.querySelector('#halite-beryl-fixed-x-slab-table')?.hidden === false
    );
  }
  await click(berylFixedXStudy + ' a[href="' + berylWidthSweep + '"]');
  await ready('the step-120 width sweep', () =>
    location.hash === '#halite-beryl-x-slab-widths' &&
    document.querySelector('#halite-beryl-x-slab-widths-table')?.hidden === false &&
    document.querySelector('#halite-beryl-x-slab-widths figure[data-x-slab="40"] figcaption p').textContent.includes('X 64–103 · 432,640 direct voxels') &&
    document.querySelector('#halite-beryl-x-slab-widths-rows').rows.length === 5 &&
    document.querySelector('#halite-beryl-x-slab-widths-rows tr:last-child td:nth-child(2) meter')?.value.toFixed(2) === '329.13' &&
    document.querySelector('#halite-beryl-x-slab-widths-rows tr:nth-child(4) td:last-child[data-fastest] meter')?.value.toFixed(2) === '87.31' &&
    document.querySelector('#halite-beryl-x-slab-widths-status').lastElementChild.textContent.includes('−5.2% on Vulkan and +11.7% in Chrome') &&
    document.querySelector('#halite-beryl-x-slab-widths-method').textContent.includes('All 48 split fields')
  );
  await click(berylWidthSweep + ' summary');
  check(await page(() =>
    document.querySelector('#halite-beryl-x-slab-widths-ranges').open &&
    document.querySelector('#halite-beryl-x-slab-widths-vulkan-ranges tr:first-child td:last-child').textContent === '322.98–333.42' &&
    document.documentElement.scrollWidth === innerWidth
  ), 'The 40-layer GPU sample range is wrong or overflows at 320 px');
  await page(() => {
    for (const [id, value] of [['adapter', 'geforce'], ['metric', 'wall']]) {
      const select = document.getElementById('halite-beryl-x-slab-widths-' + id);
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
  });
  check(await page(() =>
    document.querySelector('#halite-beryl-x-slab-widths-rows tr:last-child td:last-child meter')?.value === 5.8 &&
    document.querySelector('#halite-beryl-x-slab-widths-chrome-ranges tr:first-child td:last-child').textContent === '2.60–6.90' &&
    document.querySelector('#halite-beryl-x-slab-widths-status').lastElementChild.textContent.includes('wall-clock time by −4.1% on Vulkan and +1.8% in Chrome')
  ), 'The width sweep mixed adapters or timing scopes');
  await click(berylWidthSweep + ' a[download]');
  await sameBytes(await download(profile, berylWidthArchive), await Deno.readFile(file(berylWidthArchive)), berylWidthArchive);
  await click(berylWidthSweep + ' figure[data-x-slab="40"] a');
  await ready('the 40-layer boundary at X = 64', () =>
    location.hash === '#workgroups' && document.querySelector('#workgroup-grid')?.value === '104' &&
    document.querySelector('#workgroup-split-width').value === '40' &&
    document.querySelector('#workgroup-split-axis').value === '0' &&
    document.querySelector('#workgroup-split-layer').value === '64' &&
    document.querySelector('#workgroup-split-groups').textContent.includes('3,380 direct groups for 432,640 boundary voxels') &&
    document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('X slab 10,816 voxels')
  );
  for (const width of ['24', '8']) {
    await page(width => {
      const select = document.querySelector('#workgroup-split-width');
      select.value = width;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, width);
    check(await page(() =>
      document.querySelector('#workgroup-split-layer').value === '64' &&
      document.querySelector('#workgroup-split-plane').getAttribute('aria-label').includes('Tiled interior 10,816 voxels')
    ), 'The narrower slab should tile X = 64 without moving the slice');
  }
  await click('#workgroup-width-sweep');
  await ready('the step-120 width timings from the slice explorer', () =>
    location.hash === '#halite-beryl-x-slab-widths' &&
    document.querySelector('#halite-beryl-x-slab-widths-table')?.hidden === false
  );
  await click(berylStudy + ' a[href*="#lab"]');
  await ready('the halite–beryl preview from the study', () => {
    const poster = document.querySelector('#poster');
    return location.hash === '#lab' && document.querySelector('#mineral')?.value === 'halite-beryl' &&
      !poster.hidden && poster.currentSrc.endsWith('/halite-beryl.jpg') && poster.naturalWidth > 0;
  });
  console.log('The halite–beryl timings, ten archives, all three starting stages, and the X = 64 width comparison passed at 320 px.');
  await navigate(send, origin + study + berylWidthSweep);
  await click(berylWidthSweep + ' a[href*="#x-slab-benchmark"]');
  await ready('the X slab benchmark preview with WebGPU disabled', () =>
    location.hash === '#x-slab-benchmark' &&
    document.querySelector('#x-slab-status')?.textContent.includes('WebGPU adapter is required') &&
    document.querySelector('#run-x-slab').disabled &&
    document.querySelector('#download-x-slab').disabled &&
    document.querySelector('#x-slab-results').hidden &&
    document.documentElement.scrollWidth === innerWidth
  );
  await navigate(send, origin + study + '#x-slab-optimization');
  await ready('the mobile snapshot comparison without WebGPU', () => {
    const table = document.querySelector('#x-slab-optimization-table');
    return table?.hidden === false && table.tBodies[0].rows.length === 2 &&
      document.querySelector('#x-slab-optimization-method').textContent.includes('28 starting-field uploads') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-sample-budget');
  await ready('the mobile sample-count comparison without WebGPU', () => {
    const rtx = document.querySelector('#x-slab-sample-budget-geforce')?.rows;
    const radeon = document.querySelector('#x-slab-sample-budget-radeon')?.rows;
    return document.querySelector('#x-slab-sample-budget-results')?.hidden === false &&
      rtx?.length === 4 && radeon?.length === 4 &&
      Math.round(rtx[2].querySelector('meter')?.value) === 718 &&
      Math.round(radeon[2].querySelector('meter')?.value) === 3893 &&
      radeon[1].cells[2].textContent === '2/4' && radeon[2].cells[2].textContent === '3/4' &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-growth-stages');
  await ready('the growth-stage control', () => document.querySelector('#x-slab-growth-stages-results')?.hidden === false);
  for (const [step, expectedMatches] of [[0, '3/4'], [120, '2/4'], [240, '1/4']]) {
    await evaluate(send, (step) => {
      const select = document.querySelector('#x-slab-growth-stage');
      select.value = String(step);
      select.dispatchEvent(new Event('change'));
    }, step);
    await ready(`the growth-stage comparison at step ${step}`, (expectedMatches) => {
      const rtx = document.querySelector('#x-slab-growth-stages-geforce')?.rows;
      const radeon = document.querySelector('#x-slab-growth-stages-radeon')?.rows;
      return rtx?.length === 4 && radeon?.length === 4 &&
        rtx[2].cells[2].textContent === '4/4' && radeon[2].cells[2].textContent === expectedMatches &&
        Math.round(radeon[0].querySelector('meter')?.max) === 7816 &&
        document.querySelector('#x-slab-growth-stages-radeon-reference').textContent.includes('24-layer split') &&
        document.documentElement.scrollWidth === innerWidth;
    }, expectedMatches);
  }
  await navigate(send, origin + study + '#x-slab-field-preparation');
  await ready('the mobile preparation comparison without WebGPU', () => {
    const rtx = document.querySelector('#x-slab-field-preparation-geforce')?.rows;
    const radeon = document.querySelector('#x-slab-field-preparation-radeon')?.rows;
    return document.querySelector('#x-slab-field-preparation-results')?.hidden === false &&
      rtx?.length === 2 && radeon?.length === 2 &&
      rtx[1].cells[1].textContent === '1.69' && radeon[1].cells[1].textContent === '2.55' &&
      rtx[0].querySelector('meter')?.max === radeon[0].querySelector('meter')?.max &&
      document.querySelector('#x-slab-field-preparation-validation').textContent.includes('All 80 snapshot outputs') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-gpu-reuse');
  await ready('the mobile fixture-reuse comparison without WebGPU', () => {
    const panel = document.querySelector('#x-slab-gpu-reuse-results');
    const rtx = document.querySelector('#x-slab-gpu-reuse-geforce')?.rows;
    const radeon = document.querySelector('#x-slab-gpu-reuse-radeon')?.rows;
    return panel?.hidden === false && rtx?.length === 3 && radeon?.length === 3 &&
      rtx[2].cells[1].textContent === '3.45' && radeon[2].cells[2].textContent === '16.23' &&
      [...panel.querySelectorAll('meter')].every(bar => bar.max.toFixed(2) === '16.23') &&
      document.querySelector('#x-slab-gpu-reuse-memory').textContent.includes('8 of 8 sessions') &&
      document.querySelector('#x-slab-gpu-reuse-validation').textContent.includes('All 240 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-stage-reuse');
  await ready('the stage-switching comparison without WebGPU', () => {
    const rtx = document.querySelector('#x-slab-stage-reuse-geforce')?.rows;
    return document.querySelector('#x-slab-stage-reuse-results')?.hidden === false &&
      rtx?.length === 2 && rtx[0].cells[1].textContent === '13.27' && rtx[0].cells[2].textContent === '6';
  });
  await evaluate(send, () => {
    const select = document.querySelector('#x-slab-stage-reuse-pattern');
    select.value = 'bursts';
    select.dispatchEvent(new Event('change'));
  });
  await ready('the stage-switching burst times, build counts, and memory', () => {
    const panel = document.querySelector('#x-slab-stage-reuse-results');
    const rtx = document.querySelector('#x-slab-stage-reuse-geforce')?.rows;
    const radeon = document.querySelector('#x-slab-stage-reuse-radeon')?.rows;
    return rtx[0].cells[2].textContent === '3' && rtx[1].cells[2].textContent === '2' &&
      radeon[0].cells[1].textContent === '26.54' && radeon[1].cells[1].textContent === '23.81' &&
      [...panel.querySelectorAll('meter')].every(bar => bar.max.toFixed(2) === '32.44') &&
      document.querySelector('#x-slab-stage-reuse-radeon-range').textContent.includes('−3.04 to 8.08 s') &&
      document.querySelector('#x-slab-stage-reuse-memory').textContent.includes('68.7 MiB') &&
      document.querySelector('#x-slab-stage-reuse-validation').textContent.includes('All 960 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-snapshot-limit');
  await ready('the shared-snapshot comparison without WebGPU', () => {
    const rows = document.querySelector('#x-slab-snapshot-limit-geforce')?.rows;
    return document.querySelector('#x-slab-snapshot-limit-results')?.hidden === false &&
      rows?.length === 3 && rows[1].cells[1].textContent === '6.73' && rows[1].cells[2].textContent === '17.2' &&
      rows[2].cells[2].textContent === '34.3';
  });
  await evaluate(send, () => {
    const select = document.querySelector('#x-slab-snapshot-limit-pattern');
    select.value = 'bursts';
    select.dispatchEvent(new Event('change'));
  });
  await ready('the shared-snapshot burst timings and retained memory', () => {
    const panel = document.querySelector('#x-slab-snapshot-limit-results');
    const radeon = document.querySelector('#x-slab-snapshot-limit-radeon')?.rows;
    return radeon?.length === 3 && radeon[1].cells[1].textContent === '27.09' &&
      [...panel.querySelectorAll('meter')].every(bar => bar.max.toFixed(2) === '36.17') &&
      document.querySelector('#x-slab-snapshot-limit-radeon-revisit').textContent.includes('0.25 s slower') &&
      document.querySelector('#x-slab-snapshot-limit-memory').textContent.includes('68.7 MiB') &&
      document.querySelector('#x-slab-snapshot-limit-validation').textContent.includes('All 880 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-render-overlap');
  await ready('the render-only controls and frame timings without WebGPU', () => {
    const panel = document.querySelector('#x-slab-render-overlap-results');
    const rtx = document.querySelector('#x-slab-render-overlap-geforce tbody')?.rows;
    const radeon = document.querySelector('#x-slab-render-overlap-radeon tbody')?.rows;
    return panel?.hidden === false && rtx?.length === 3 && radeon?.length === 3 &&
      rtx[0].cells[1].textContent === '4.9' && rtx[1].cells[1].textContent === '49.8' &&
      radeon[0].cells[1].textContent === '9.7' && radeon[1].cells[1].textContent === '104.1' &&
      [...panel.querySelectorAll('meter')].every(bar => bar.max.toFixed(1) === '125.9') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    for (const [id, value] of [['pattern', 'bursts'], ['metric', 'calibration']]) {
      const select = document.querySelector('#x-slab-render-overlap-' + id);
      select.value = value;
      select.dispatchEvent(new Event('change'));
    }
  });
  await ready('the paired calibration times for burst requests', () => {
    const panel = document.querySelector('#x-slab-render-overlap-results');
    const radeon = document.querySelector('#x-slab-render-overlap-radeon tbody')?.rows;
    return radeon?.length === 2 && radeon[0].cells[1].textContent === '25.44' &&
      radeon[0].cells[2].textContent === '29.14' &&
      [...panel.querySelectorAll('meter')].every(bar => bar.max.toFixed(2) === '29.14') &&
      document.querySelector('#x-slab-render-overlap-radeon-change').textContent.includes('+2.39 s') &&
      document.querySelector('#x-slab-render-overlap-validation').textContent.includes('All 1,040 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await navigate(send, origin + study + '#x-slab-submission-size');
  await ready('the submission-size frame comparison without WebGPU', () => {
    const panel = document.querySelector('#x-slab-submission-size-results');
    const rtx = document.querySelector('#x-slab-submission-size-geforce tbody')?.rows;
    const radeon = document.querySelector('#x-slab-submission-size-radeon tbody')?.rows;
    return panel?.hidden === false && rtx?.length === 3 && radeon?.length === 3 &&
      rtx[0].cells[1].textContent === '4.9' && rtx[1].cells[1].textContent === '56.0' &&
      rtx[2].cells[1].textContent === '50.1' && radeon[1].cells[1].textContent === '100.2' &&
      radeon[2].cells[1].textContent === '50.8' && radeon[2].cells[2].textContent === '29.3' &&
      document.querySelector('#x-slab-submission-size-geforce-change').textContent.includes('3 of 4 sessions') &&
      document.querySelector('#x-slab-submission-size-radeon-change').textContent.includes('4 of 4 sessions') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    const metric = document.querySelector('#x-slab-submission-size-metric');
    metric.value = 'calibration';
    metric.dispatchEvent(new Event('change'));
  });
  await ready('the six-request times and exact submission-size checks', () => {
    const rtx = document.querySelector('#x-slab-submission-size-geforce tbody')?.rows;
    const radeon = document.querySelector('#x-slab-submission-size-radeon tbody')?.rows;
    return rtx?.length === 2 && radeon?.length === 2 &&
      rtx[0].cells[1].textContent === '6.54' && rtx[1].cells[1].textContent === '7.94' &&
      radeon[0].cells[1].textContent === '25.08' && radeon[1].cells[1].textContent === '25.88' &&
      document.querySelector('#x-slab-submission-size-geforce-change').textContent.includes('+1.36 s') &&
      document.querySelector('#x-slab-submission-size-radeon-change').textContent.includes('+0.39 s') &&
      document.querySelector('#x-slab-submission-size-validation').textContent.includes('All 480 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await click('#x-slab-submission-size a[href="#x-slab-submission-sweep"]');
  await ready('the three submission schedules with rendering', () => {
    const rtx = [...document.querySelectorAll('#x-slab-submission-sweep-geforce tbody tr')];
    const radeon = [...document.querySelectorAll('#x-slab-submission-sweep-radeon tbody tr')];
    const order = 'render-only,24,12,6';
    return location.hash === '#x-slab-submission-sweep' &&
      document.getElementById('x-slab-submission-sweep-results').hidden === false &&
      [rtx, radeon].every(rows => rows.map(row => row.dataset.schedule).join() === order) &&
      rtx[2].cells[1].textContent === '52.50' && rtx[2].cells[2].textContent === '21.3' &&
      radeon[2].cells[1].textContent === '65.05' && radeon[3].cells[1].textContent === '48.85' &&
      document.querySelector('#x-slab-submission-sweep-geforce-change').textContent.includes('2 of 6 sessions') &&
      document.querySelector('#x-slab-submission-sweep-radeon-change').textContent.includes('6 of 6 sessions') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    const metric = document.querySelector('#x-slab-submission-sweep-metric');
    metric.value = 'calibration';
    metric.dispatchEvent(new Event('change'));
  });
  await ready('the calibration times and exact checks for all three schedules', () => {
    const rtx = [...document.querySelectorAll('#x-slab-submission-sweep-geforce tbody tr')];
    const radeon = [...document.querySelectorAll('#x-slab-submission-sweep-radeon tbody tr')];
    return rtx.map(row => row.cells[1].textContent).join() === '6.55,7.24,8.07' &&
      radeon.map(row => row.cells[1].textContent).join() === '24.84,25.58,26.75' &&
      document.querySelector('#x-slab-submission-sweep-geforce-change').textContent.includes('−0.86 s against six steps') &&
      document.querySelector('#x-slab-submission-sweep-radeon-change').textContent.includes('−0.97 s against six steps') &&
      document.querySelector('#x-slab-submission-sweep-validation').textContent.includes('All 1,080 final output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await click('#x-slab-submission-sweep a[href="#x-slab-slice-response"]');
  await ready('matched slice latencies and counts during calibration', () => {
    const rtx = [...document.querySelectorAll('#x-slab-slice-response-geforce tbody tr')];
    const radeon = [...document.querySelectorAll('#x-slab-slice-response-radeon tbody tr')];
    return location.hash === '#x-slab-slice-response' &&
      !document.querySelector('#x-slab-slice-response-results').hidden &&
      rtx.map(row => row.cells[1].textContent).join() === '43.7,42.9,46.9' &&
      radeon.map(row => row.cells[1].textContent).join() === '99.0,73.6,52.9' &&
      rtx[1].cells[2].textContent === '145 / 288' && radeon[2].cells[2].textContent === '103 / 288' &&
      document.querySelector('#x-slab-slice-response-radeon-change').textContent.includes('−57.7 ms') &&
      document.querySelector('#x-slab-slice-response-validation').textContent.includes('All 1,080 calibration output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await click('#x-slab-slice-response-sessions summary');
  await evaluate(send, () => {
    const metric = document.querySelector('#x-slab-slice-response-metric');
    metric.value = 'scheduledP95Ms';
    metric.dispatchEvent(new Event('change'));
  });
  await ready('scheduled slice latency and the expanded session comparisons', () => {
    const rtx = document.querySelector('#x-slab-slice-response-geforce-sessions tbody');
    const radeon = document.querySelector('#x-slab-slice-response-radeon-sessions tbody');
    return document.getElementById('x-slab-slice-response-sessions').open &&
      rtx.rows.length === 6 && radeon.rows.length === 6 &&
      [...rtx.rows[0].cells].map(cell => cell.textContent).join() === '1,7,−21.3,−16.3' &&
      [...radeon.rows[0].cells].map(cell => cell.textContent).join() === '1,4,−31.6,−26.6' &&
      document.querySelector('#x-slab-slice-response-radeon tbody tr:last-child td').textContent === '71.6' &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    const metric = document.querySelector('#x-slab-slice-response-metric');
    metric.value = 'wallMs';
    metric.dispatchEvent(new Event('change'));
  });
  await ready('calibration time alongside slice completion counts', () => {
    const radeon = [...document.querySelectorAll('#x-slab-slice-response-radeon tbody tr')];
    const notes = document.querySelector('#x-slab-slice-response-radeon-change').textContent;
    return radeon.map(row => row.cells[1].textContent).join() === '23.66,24.70,25.64' &&
      radeon[2].cells[2].textContent === '103 / 288' && notes.includes('+1.76 s') &&
      document.getElementById('x-slab-slice-response-radeon-control').hidden &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await click('#x-slab-slice-response a[href="#x-slab-slice-cadence"]');
  await ready('slice completions at both input spacings', () => {
    const rtx = document.querySelector('#x-slab-slice-cadence-geforce tbody').rows;
    const radeon = document.querySelector('#x-slab-slice-cadence-radeon tbody').rows;
    return location.hash === '#x-slab-slice-cadence' &&
      document.getElementById('x-slab-slice-cadence-results').hidden === false &&
      rtx?.length === 3 && radeon?.length === 3 &&
      rtx[1].cells[1].textContent === '65 / 144' && rtx[1].cells[2].textContent === '136 / 144' &&
      radeon[2].cells[1].textContent === '51 / 144' && radeon[2].cells[2].textContent === '124 / 144' &&
      document.getElementById('x-slab-slice-cadence-geforce-control').textContent.includes('144 of 144 at 32 ms') &&
      document.getElementById('x-slab-slice-cadence-validation').textContent.includes('All 1,080 calibration output comparisons') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    const metric = document.getElementById('x-slab-slice-cadence-metric');
    metric.value = 'latency';
    metric.dispatchEvent(new Event('change'));
  });
  await ready('paired cached latency for each input spacing', () => {
    const rtx = document.querySelector('#x-slab-slice-cadence-geforce tbody').rows;
    const radeon = document.querySelector('#x-slab-slice-cadence-radeon tbody').rows;
    const matches = document.getElementById('x-slab-slice-cadence-radeon-matches');
    return rtx[2].cells[1].textContent === '15.9' && rtx[2].cells[2].textContent === '44.0' &&
      radeon[0].cells[1].textContent === '97.2' && radeon[0].cells[2].textContent === '105.8' &&
      !matches.hidden && matches.textContent.includes('Matched 17 positions at 12 ms and 46 at 32 ms') &&
      matches.textContent.includes('−52.8 ms') && document.documentElement.scrollWidth === innerWidth;
  });
  await evaluate(send, () => {
    const phase = document.getElementById('x-slab-slice-cadence-phase');
    phase.value = 'cold';
    phase.dispatchEvent(new Event('change'));
  });
  await ready('latency for fixture-building requests', () => {
    const rtx = document.querySelector('#x-slab-slice-cadence-geforce tbody').rows;
    const radeon = document.querySelector('#x-slab-slice-cadence-radeon tbody').rows;
    return rtx[2].cells[2].textContent === '113.0' && radeon[1].cells[1].textContent === '185.7' &&
      document.getElementById('x-slab-slice-cadence-radeon-matches').hidden &&
      document.getElementById('x-slab-slice-cadence-metric-note').textContent.includes('all completed inputs in the fixture-building requests') &&
      document.documentElement.scrollWidth === innerWidth;
  });
  return links;
}

async function verifyAdapter(send) {
  if (!expectedAdapter) return;
  const adapter = await evaluate(send, () => globalThis.portfolioTestAdapter);
  const label = adapter && [adapter.description, adapter.vendor, adapter.architecture].filter(Boolean).join(' · ');
  check(label && !adapter.fallback && label.toLowerCase().includes(expectedAdapter.toLowerCase()),
    `Expected WebGPU adapter "${expectedAdapter}", found "${label || 'unknown'}".`);
  return label;
}

async function verifyLive(origin, send, profile) {
  if (expectedAdapter) {
    await send('Page.enable');
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${() => {
      if (!navigator.gpu) return;
      const requestAdapter = GPU.prototype.requestAdapter;
      GPU.prototype.requestAdapter = async function (...args) {
        const selected = await requestAdapter.apply(this, args);
        if (selected) {
          const { description, vendor, architecture, isFallbackAdapter } = selected.info;
          globalThis.portfolioTestAdapter = { description, vendor, architecture, fallback: isFallbackAdapter };
        }
        return selected;
      };
    }})()` });
  }
  await navigate(send, origin + '/#walkthrough');
  await clickControl(send, '#walkthrough-chamber');
  await waitForPage(send, 'the live chamber', () => {
    const error = document.querySelector('#view-error');
    if (error && !error.hidden) throw new Error(error.textContent);
    return location.hash === '#lab' &&
      new URLSearchParams(location.search).get('experiment') === 'chamber' &&
      document.querySelector('#scene')?.hidden === false &&
      document.querySelector('#viewer-controls')?.disabled === false;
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
  const labLabel = await evaluate(send, () => {
    document.querySelector('#play').click();
    return document.querySelector('#adapter').textContent;
  });
  const adapter = await verifyAdapter(send) ?? labLabel;
  console.log(
    'Live WebGPU initialized at the seeds and completed Fast direct growth on ' + adapter +
      '.',
  );

  await clickControl(send, '#shared-chamber-study a');
  await waitForPage(send, 'the gallery from the live chamber', () =>
    location.hash === '#chamber-progression' &&
    document.querySelector('#chamber-progression-steps')?.hidden === false
  );
  await clickControl(send, '#chamber-progression a[href="#performance"]');
  await waitForPage(send, 'the performance summary from the gallery', () =>
    location.hash === '#performance'
  );
  await clickControl(send, '#performance-compute a[href*="replay=halite-profiles"]');
  const archive = JSON.parse(
    await Deno.readTextFile(file('paired-profile-study-data.json')),
  );
  const saved = selectPairedProfileReplay(archive);
  await waitForPage(
    send,
    'the live profile replay controls',
    (expected) =>
      location.href === expected && document.querySelector('#run-profile-replay')?.disabled === false,
    origin + profileReplay,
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
  await verifyLiveBatchReplay(origin, send, profile);
  await navigate(send, origin + study + berylStudy);
  await clickControl(send, berylStudy + ' a[href*="#benchmark"]');
  await waitForPage(send, 'the live halite–beryl benchmark from the study', () =>
    location.hash === '#benchmark' && document.querySelector('#mineral')?.value === 'halite-beryl' &&
    document.querySelector('#run-sweep')?.disabled === false &&
    document.querySelector('#bench-start').value === 'grown' &&
    Array.from(document.querySelector('#bench-size').options, option => option.value).join() === '63,64,65'
  );
  await clickControl(send, '#run-sweep');
  await waitForPage(send, 'the pre-grown halite–beryl sweep results', () => {
    const status = document.querySelector('#bench-status').textContent;
    if (status.includes('Sweep stopped') || status.includes('Validation failed')) throw new Error(status);
    return status.includes('3 of 3 grids validated.');
  });
  await clickControl(send, '#download-benchmark');
  const report = parseBenchmarkFile(new TextDecoder().decode(
    await download(profile, 'pattern-engine-halite-beryl-grown-boundary-benchmark.json'),
  ));
  check(
    report.workload.experiment === 'halite-beryl' && report.workload.starting_step === 96 &&
      report.grids.map(grid => grid.grid_edge).join() === '63,64,65' &&
      report.grids.every(grid => grid.validation_passed),
    'The live sweep exported a different workload',
  );
  await clickControl(send, '#bench-halite-beryl-study a');
  await waitForPage(send, 'the recorded browser timings from the lab', () =>
    location.hash === '#halite-beryl-browser' && document.querySelector('#halite-beryl-browser-table')?.hidden === false
  );
  console.log('The case-study link ran and exported all three pre-grown browser grids.');
  await verifyLiveXSlab(origin, send, profile);
}

async function verifyLiveXSlab(origin, send, profile) {
  await navigate(send, origin + study + berylWidthSweep);
  await clickControl(send, berylWidthSweep + ' a[href*="#x-slab-benchmark"]');
  await waitForPage(send, 'the live X slab benchmark from the case study', () =>
    location.hash === '#x-slab-benchmark' &&
    document.querySelector('#run-x-slab')?.disabled === false &&
    document.querySelector('#mineral').value === 'halite-beryl'
  );
  await verifyAdapter(send);
  await evaluate(send, () => document.querySelector('#view').scrollIntoView());
  const sceneStep = await waitForPage(send, 'the rendered halite–beryl seeds', () => {
    const step = document.querySelector('#step').value;
    return !document.querySelector('#scene').hidden && step === '0' && step;
  });
  await clickControl(send, '#run-x-slab');
  const result = await until('five validated X slab paths', () => evaluate(send, () => {
    const status = document.querySelector('#x-slab-status').textContent;
    if (status.includes('stopped.')) throw new Error(status);
    if (document.querySelector('#download-x-slab').disabled) return null;
    return {
      status,
      step: document.querySelector('#step').value,
      resultsVisible: !document.querySelector('#x-slab-results').hidden,
      paths: [...document.querySelectorAll('#x-slab-results tbody tr')].map(row => row.dataset.path),
    };
  }), 90_000);
  const paths = ['gpu-direct', 'gpu-tiled', 'gpu-split-8', 'gpu-split-24', 'gpu-split-40'];
  check(
    result.resultsVisible && result.paths.join() === paths.join() &&
      result.status.includes('All three splits covered the grid and matched full tiling byte for byte'),
    'The X slab benchmark did not display validation for all five paths',
  );
  check(result.step === sceneStep, 'The X slab benchmark changed the live scene step');
  await clickControl(send, '#download-x-slab');
  const report = JSON.parse(new TextDecoder().decode(await download(profile, xSlabReportName)));
  const { workload, timing, measurements, validation_limits: limits } = report;
  const { halite, beryl } = workload.initial_dissolved_levels;
  check(
    report.format === 'pattern-engine-halite-beryl-x-slab-live' && report.schema_version === 1 &&
      report.runtime.adapter.length > 0 && report.runtime.gpu_api === 'WebGPU' &&
      workload.experiment === 'halite-beryl' && workload.field_edge === 104 &&
      workload.starting_step === 120 && workload.rotation_degrees === 18 &&
      workload.preparation === 'scalar' && Math.abs(halite - 0.64) < 1e-6 && Math.abs(beryl - 0.64) < 1e-6 &&
      timing.measured_samples === 11 && timing.warmup_samples === 1 && timing.steps_per_sample === 24 &&
      timing.voxel_updates_per_sample === 104 ** 3 * 24,
    'The download described a different X slab workload',
  );
  check(
    measurements.map(row => row.implementation).join() === paths.join() &&
      measurements.every(({ wall_time_ms: wall, gpu_pass_time_ms: gpu, validation }) =>
        wall.min > 0 && wall.max >= wall.median && wall.median >= wall.min &&
        (gpu === null || (gpu.min >= 0 && gpu.max >= gpu.median && gpu.median >= gpu.min)) &&
        validation.passed && validation.max_absolute_field_error <= limits.max_absolute_field_error &&
        validation.max_absolute_relative_inventory_drift <= limits.max_absolute_relative_inventory_drift
      ) &&
      measurements.slice(2).every(({ split_dispatch: split }, i) =>
        split.x_layers === [8, 24, 40][i] && split.interior_groups.join() === [6 - i, 26, 26].join() &&
        split.boundary_voxels === 104 ** 2 * split.x_layers && split.boundary_groups === split.boundary_voxels / 128 &&
        split.coverage_validated && split.split_matches_tiled_bytes && split.max_split_to_tiled_error === 0
      ),
    'The download omitted timings or split validation',
  );
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
  check(
    await evaluate(send, () => document.documentElement.scrollWidth === innerWidth),
    'The 320 px X slab timing table overflows horizontally',
  );
  await send('Emulation.clearDeviceMetricsOverride');
  await clickControl(send, '#x-slab-benchmark .bench-study a');
  await waitForPage(send, 'the return to the recorded width comparison', () =>
    location.hash === '#x-slab-comparison' &&
    document.querySelector('#load-x-slab-result')?.disabled === false &&
    Math.abs(document.querySelector('#x-slab-comparison').getBoundingClientRect().top) < 20
  );
  console.log('The five-path live benchmark validated and exported step 120 on ' + report.runtime.adapter + '.');
  await verifyXSlabComparison(send, profile, report);
}

async function verifyXSlabComparison(send, profile, report) {
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: '#x-slab-result-file' });
  const choose = name => send('DOM.setFileInputFiles', { nodeId, files: [profile + '/' + name] });
  const select = (id, index) => evaluate(send, (id, index) => {
    const input = document.getElementById('x-slab-comparison-' + id);
    input.selectedIndex = index;
    input.dispatchEvent(new Event('change'));
  }, id, index);
  const displayedRows = () => evaluate(send, () =>
    [...document.querySelectorAll('#x-slab-comparison-table tbody tr')].map(row => ({
      id: row.dataset.path,
      recorded: row.cells[1].textContent,
      delta: row.cells[3].textContent,
    }))
  );
  await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 800, deviceScaleFactor: 1, mobile: true });
  await choose(xSlabReportName);
  await waitForPage(send, 'the local report compared with the archive', () => {
    const message = document.querySelector('#x-slab-comparison-status').textContent;
    if (!document.querySelector('#load-x-slab-result').disabled && !message.startsWith('Loaded') &&
        !message.startsWith('Choose a result JSON downloaded')) throw new Error(message);
    return !document.querySelector('#x-slab-comparison-results').hidden;
  });
  const archive = summarizeHaliteBerylFixedXSlab(JSON.parse(await Deno.readTextFile(file(berylWidthArchive))));
  const expected = [
    [0, 'chrome', archive.devices[0].runtimes[1]],
    [1, 'vulkan', archive.devices[0].runtimes[0]],
    [2, 'chrome', archive.devices[1].runtimes[1]],
    [3, 'vulkan', archive.devices[1].runtimes[0]],
  ];
  for (const [index, runtime, baseline] of expected) {
    await select('baseline', index);
    for (const [i, metric, scope] of [[0, 'gpu', 'gpu_pass_time_ms'], [1, 'wall', 'wall_time_ms']]) {
      if (metric === 'gpu' && report.measurements.every(row => row[scope] === null)) continue;
      await select('metric', i);
      const rows = await displayedRows();
      check(rows.length === 5 && rows.every(({ id, recorded, delta }, j) => {
        const path = report.measurements[j];
        const archived = baseline[metric].ms[j];
        const local = path[scope];
        const change = local && 100 * (local.median / archived - 1);
        const signed = change === null ? '—' : (change < 0 ? '−' : '+') + Math.abs(change).toFixed(1) + '%';
        return id === path.implementation && recorded === archived.toFixed(3) && delta === signed;
      }), 'Incorrect five-path comparison for ' + runtime + ' ' + metric);
    }
  }
  check(await evaluate(send, () => document.documentElement.scrollWidth === innerWidth),
    'The 320 px comparison overflows horizontally');
  const mismatch = structuredClone(report);
  mismatch.timing.gpu_wall_scope = 'includes readback';
  await Deno.writeTextFile(profile + '/different-timing.json', JSON.stringify(mismatch));
  const preserved = await displayedRows();
  await choose('different-timing.json');
  await waitForPage(send, 'the mismatched timing scope rejection', () =>
    document.querySelector('#x-slab-comparison-status').textContent.includes('timing scopes differ')
  );
  check(JSON.stringify(await displayedRows()) === JSON.stringify(preserved),
    'An incompatible file displaced the valid comparison');
  const wallOnly = structuredClone(report);
  for (const row of wallOnly.measurements) row.gpu_pass_time_ms = null;
  await Deno.writeTextFile(profile + '/wall-only.json', JSON.stringify(wallOnly));
  await choose('wall-only.json');
  await waitForPage(send, 'the wall-clock report with no GPU timestamps', () => {
    const metric = document.querySelector('#x-slab-comparison-metric');
    return metric.value === 'wall' && metric.options[0].disabled &&
      document.querySelector('#x-slab-comparison-status').textContent.includes('wall-clock timings');
  });
  await clickControl(send, '#clear-x-slab-result');
  check(await evaluate(send, () => document.querySelector('#x-slab-comparison-results').hidden &&
    document.activeElement.id === 'load-x-slab-result'), 'Clear did not reset the comparison and return focus');
  await send('Emulation.clearDeviceMetricsOverride');
  console.log('The case study reloaded the live download, compared Vulkan and Chrome, and preserved results when timing scopes differed.');
}

async function verifyLiveBatchReplay(origin, send, profile) {
  await navigate(send, origin + '/#walkthrough');
  await clickControl(send, '#walkthrough-performance');
  await waitForPage(send, 'the performance summary from the walkthrough', () =>
    location.hash === '#performance' && document.querySelector('#performance-playback') !== null
  );
  await clickControl(send, '#performance-playback a[href*="replay=halite-batches"]');
  await waitForPage(send, 'the live batch replay', () =>
    location.hash === '#batch-replay' && document.querySelector('#run-batch-replay')?.disabled === false
  );
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
  await clickControl(send, '#run-batch-replay');
  await waitForPage(send, 'the second recording window', () => {
    const status = document.querySelector('#batch-replay-status').textContent;
    if (status.startsWith('Comparison stopped.')) throw new Error(status);
    return status.includes('Run 2 of 2') || !document.querySelector('#batch-replay-local').hidden;
  });
  await waitForPage(send, 'both local batch captures', () =>
    !document.querySelector('#batch-replay-local').hidden &&
    document.querySelector('#play').getAttribute('aria-pressed') === 'false'
  );

  const archive = JSON.parse(await Deno.readTextFile(file('slice-response-study-data.json')));
  const archived = archive.adapters.find(({ id }) => id === 'radeon').captures;
  const decoder = new TextDecoder();
  for (const { batch, label } of batchReplayRuns) {
    const reference = archived.find(({ repeat, report }) => repeat === 1 && report.growth_batch === batch).report;
    await clickControl(send, `#batch-replay-local [aria-label="Download local ${label} JSON"]`);
    const capture = parsePlaybackCaptureFile(
      decoder.decode(await download(profile, `pattern-engine-halite-local-${batch}.json`)),
    );
    check(
      capture.growth_batch === batch &&
        burstPlaybackSetupMatches(reference, capture) &&
        capture.slice_response.requested === 30 &&
        capture.rates.growth_steps_per_second > 0,
      'The local ' + label + ' capture did not match the archived playback setup',
    );
    console.log(label + ' replay completed ' + capture.slice_response.completed + ' of 30 slice requests.');
  }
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
  if (live) {
    const flags = expectedAdapter ? ['--enable-webgpu-developer-features'] : [];
    if (adapterLuid) flags.push('--use-angle=d3d11', adapterLuid.replace('--adapter-luid=', '--use-adapter-luid='));
    await withBenchmarkChrome(chrome, flags, (send, profile) => verifyLive(origin, send, profile));
  }
} finally {
  await server.shutdown();
}
