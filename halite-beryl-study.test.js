import {
  summarizeHaliteBerylBrowser, summarizeHaliteBerylBrowserPadding, summarizeHaliteBerylPerformance,
  summarizeHaliteBerylSplit,
} from './crystal-web/halite-beryl-study.js';

const archive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-performance-data.json', import.meta.url),
));
const browserArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-browser-data.json', import.meta.url),
));
const paddingArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-browser-padding-data.json', import.meta.url),
));
const splitArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-split-data.json', import.meta.url),
));
const largerSplitArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-split-96-97-data.json', import.meta.url),
));

Deno.test('halite–beryl compares changed grids and paired dispatches separately by backend', () => {
  const [vulkan, dx12, geforce] = summarizeHaliteBerylPerformance(archive);
  const striped = platform => platform.rows.find(row => row.id === 'striped');
  const radeon = striped(vulkan);
  if (
    vulkan.id !== 'radeon-vulkan' || dx12.id !== 'radeon-dx12' ||
    radeon.boundaryMs.map(ms => ms.toFixed(2)).join(',') !== '95.19,98.33,130.67' ||
    radeon.padding.ms.map(ms => ms.toFixed(3)).join(',') !== '97.006,123.999' ||
    radeon.padding.change.toFixed(2) !== '27.63' ||
    striped(dx12).padding.change.toFixed(2) !== '31.24' ||
    geforce.id !== 'geforce-vulkan' || geforce.rows.some(row => row.padding !== null)
  ) throw new Error('The dashboard used a different grid, backend, or pairing.');
});

Deno.test('halite–beryl rejects lost or mismatched fixed-field evidence', () => {
  for (const change of [
    run => { run.padded_field_byte_match = false; },
    run => { run.rows[1].field_edge = 65; },
    run => { run.rows[1].gpu_pass_time_ms.median = 0; },
    run => { run.repeat = 2; },
  ]) {
    const altered = structuredClone(archive);
    change(altered.runs.find(run => run.study === 'padding'));
    try {
      summarizeHaliteBerylPerformance(altered);
    } catch {
      continue;
    }
    throw new Error('An incomplete or unmatched padding report was accepted.');
  }
});

Deno.test('halite–beryl pairs browser and native measurements on equal grids and kernels', () => {
  const [radeon, geforce] = summarizeHaliteBerylBrowser(browserArchive, summarizeHaliteBerylPerformance(archive));
  const tiled = radeon.rows.find(row => row.edge === 64 && row.label === 'Tiled');
  const direct = geforce.rows.find(row => row.edge === 64 && row.label === 'Direct');
  const pair = (values, decimals) => values.map(value => value.toFixed(decimals)).join(',');
  if (
    radeon.rows.length !== 6 || geforce.rows.length !== 6 ||
    pair(tiled.gpu, 2) !== '98.33,23.78' || pair(tiled.wall, 2) !== '99.14,26.30' ||
    pair(direct.gpu, 4) !== '0.1875,0.1762' || pair(direct.wall, 3) !== '0.277,3.000'
  ) throw new Error('The comparison mixed metrics, shapes, or runtimes.');
});

Deno.test('halite–beryl rejects mismatched browser geometry and run order', () => {
  const native = summarizeHaliteBerylPerformance(archive);
  for (const change of [
    run => { run.environment.adapter.vendor = 'nvidia'; },
    run => { run.benchmark.grids[0].measurements[1].workgroup = '16×4×4'; },
    run => { run.benchmark.grids.reverse(); },
    run => { run.benchmark.workload.starting_step = 120; },
  ]) {
    const altered = structuredClone(browserArchive);
    change(altered.runs[0].report);
    try {
      summarizeHaliteBerylBrowser(altered, native);
    } catch {
      continue;
    }
    throw new Error('An unmatched browser benchmark was accepted.');
  }
});

Deno.test('halite–beryl padding keeps each Chrome repeat paired with its normal dispatch', () => {
  const results = summarizeHaliteBerylBrowserPadding(paddingArchive, summarizeHaliteBerylPerformance(archive));
  const changes = results.map(runtime => runtime.paths.tiled.change.toFixed(2)).join(',');
  const { ms, change } = results[0].paths.tiled;
  if (changes !== '0.28,27.63,31.24,14.50' || !(change > 0 && ms[1] < ms[0])) {
    throw new Error('The fixed-field comparison used a ratio of independent timing medians.');
  }
});

Deno.test('halite–beryl padding rejects altered coverage and missing byte comparisons', () => {
  const native = summarizeHaliteBerylPerformance(archive);
  for (const change of [
    report => { report.workload.field_edge = 65; },
    report => { report.rows[1].workgroups[0] = 2; },
    report => { report.padded_field_byte_match = false; },
    report => { report.rows[1].max_error = 0; },
  ]) {
    const altered = structuredClone(paddingArchive);
    change(altered.runs[0].report);
    try {
      summarizeHaliteBerylBrowserPadding(altered, native);
    } catch {
      continue;
    }
    throw new Error('An unmatched browser padding report was accepted.');
  }
});

Deno.test('halite–beryl split charts preserve paired changes and separate timing scopes', () => {
  const devices = summarizeHaliteBerylSplit(splitArchive);
  const atBoundary = devices.flatMap(({ runtimes }) => runtimes.map(grids => grids.find(grid => grid.edge === 65)));
  const changes = atBoundary.map(({ gpu }) => gpu.change.toFixed(2)).join();
  if (
    changes !== '-21.95,4.91,12.93,-3.40' ||
    atBoundary[0].gpu.ms.map(ms => ms.toFixed(3)).join() !== '25.271,130.561,101.868' ||
    atBoundary[3].wall.ms.map(ms => ms.toFixed(1)).join() !== '3.9,3.9,4.0'
  ) throw new Error('The split comparison mixed adapters, dispatches, or timing scopes.');
});

Deno.test('halite–beryl larger grids preserve the four-repeat medians and runtime-specific winners', () => {
  const devices = summarizeHaliteBerylSplit(largerSplitArchive);
  const runtimes = devices.flatMap(device => device.runtimes);
  const atBoundary = runtimes.map(grids => grids.find(grid => grid.edge === 97).gpu);
  if (
    runtimes.some(grids => grids.map(grid => grid.edge).join() !== '96,97') ||
    atBoundary.map(({ change }) => change.toFixed(2)).join() !== '-15.52,3.29,8.41,-6.45' ||
    atBoundary.map(({ ms }) => ms.indexOf(Math.min(...ms))).join() !== '0,1,0,0' ||
    atBoundary[0].ms.map(ms => ms.toFixed(3)).join() !== '88.656,397.500,335.820'
  ) throw new Error('The larger split campaign used different grids, timings, or repeat pairs.');
});

Deno.test('halite–beryl larger grids require every declared repeat in rotated order', () => {
  for (const change of [
    archive => { archive.campaign.repeats_per_condition = 3; },
    archive => { archive.runs[0].report.grids.reverse(); },
    archive => {
      archive.runs.find(run => run.adapter === 'radeon' && run.runtime === 'vulkan' && run.repeat === 2).repeat = 1;
    },
  ]) {
    const altered = structuredClone(largerSplitArchive);
    change(altered);
    try {
      summarizeHaliteBerylSplit(altered);
    } catch {
      continue;
    }
    throw new Error('An incomplete or reordered split campaign was accepted.');
  }
});

Deno.test('halite–beryl split archive requires coverage and matching final fields', () => {
  for (const change of [
    archive => { archive.runs[0].report.grids[2].boundary_voxels += 1; },
    archive => { archive.runs[0].report.grids[2].split_matches_tiled_bytes = false; },
    archive => { archive.runs.find(run => run.runtime === 'chrome').report.workload.starting_step = 120; },
    archive => { archive.runs[1].repeat = 2; },
  ]) {
    const altered = structuredClone(splitArchive);
    change(altered);
    try {
      summarizeHaliteBerylSplit(altered);
    } catch {
      continue;
    }
    throw new Error('A split report with altered validation or workload was accepted.');
  }
});
