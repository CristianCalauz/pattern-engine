import {
  summarizeHaliteBerylBrowser, summarizeHaliteBerylBrowserPadding, summarizeHaliteBerylPerformance,
  summarizeHaliteBerylFixedXSlab, summarizeHaliteBerylSplit,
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
const fixedXSlabArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-fixed-x-slab-data.json', import.meta.url),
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

Deno.test('fixed X-slab timings compare the two partitions within each repeat and keep both scopes', () => {
  const { devices, repeats, startingStep, fields } = summarizeHaliteBerylFixedXSlab(fixedXSlabArchive);
  const runtimes = devices.flatMap(device => device.runtimes);
  if (
    repeats !== 4 || startingStep !== 96 || fields !== 32 ||
    runtimes.map(({ gpu }) => gpu.change.toFixed(2)).join() !== '-12.41,-3.77,-2.16,-2.87' ||
    runtimes.map(({ gpu }) => gpu.overlap).join() !== '0,4,4,4' ||
    runtimes[1].gpu.ms[3].toFixed(3) !== '87.167' ||
    runtimes[3].wall.ms[3] !== 4.9 || runtimes[3].wall.change !== -3.125
  ) throw new Error('The fixed-field comparison mixed paths, timing scopes, or repeat pairs.');
});

Deno.test('fixed X-slab reports keep the recorded seed and step-120 workloads separate', async () => {
  for (const [startingStep, min, max] of [[0, 2.7, 7], [120, 4.4, 11.9]]) {
    const archive = JSON.parse(await Deno.readTextFile(new URL(
      `./crystal-web/halite-beryl-fixed-x-slab-step-${startingStep}-data.json`, import.meta.url,
    )));
    const summary = summarizeHaliteBerylFixedXSlab({ ...archive, runs: [...archive.runs].reverse() });
    const { ranges } = summary.devices[1].runtimes[1].wall;
    if (
      summary.startingStep !== startingStep || summary.fields !== 32 ||
      ranges.map(range => range.repeat).join() !== '1,2,3,4' ||
      ranges[0].wider.min !== min || ranges[0].wider.max !== max
    ) {
      throw new Error('The growth-stage summary mixed starting steps or repeat ranges.');
    }
    for (const runtime of ['vulkan', 'chrome']) {
      const altered = structuredClone(archive);
      const { report } = altered.runs.find(run => run.runtime === runtime);
      const recipe = runtime === 'vulkan' ? report : report.workload;
      recipe.starting_step = 96;
      try {
        summarizeHaliteBerylFixedXSlab(altered);
      } catch {
        continue;
      }
      throw new Error(`A step-96 ${runtime} run was accepted in the step-${startingStep} archive.`);
    }
  }
});

Deno.test('the width sweep keeps the third split paired with both earlier widths', async () => {
  const archive = JSON.parse(await Deno.readTextFile(new URL(
    './crystal-web/halite-beryl-fixed-x-slab-widths-data.json', import.meta.url,
  )));
  const { devices, fields, startingStep, widths } = summarizeHaliteBerylFixedXSlab(archive);
  const gpu = devices[0].runtimes[0].gpu;
  const { wider, widest } = gpu.ranges[0];
  if (
    fields !== 48 || startingStep !== 120 || widths.join() !== '8,24,40' ||
    gpu.ms.length !== 5 || wider.median !== 349.24462 || widest.median !== 328.0311 ||
    !Number.isFinite(gpu.widestAgainstWider.change)
  ) throw new Error('The width sweep mixed its partitions or timing scope.');

  archive.runs[0].report.widest_x.split_matches_tiled_bytes = false;
  try {
    summarizeHaliteBerylFixedXSlab(archive);
  } catch {
    return;
  }
  throw new Error('The width sweep accepted a third partition without a byte match.');
});

Deno.test('fixed X-slab timings require both partitions of the validated 104³ field', () => {
  for (const change of [
    archive => { archive.workload.field_edge = 100; },
    archive => { archive.runs[0].report.wider_x.interior_groups[0] = 6; },
    archive => { archive.runs[0].report.wider_x.split_matches_tiled_bytes = false; },
    archive => { archive.runs[0].report.standard.rows[2].gpu_pass_ms.max = 0; },
    archive => { archive.runs[0].repeat = 2; },
  ]) {
    const altered = structuredClone(fixedXSlabArchive);
    change(altered);
    try {
      summarizeHaliteBerylFixedXSlab(altered);
    } catch {
      continue;
    }
    throw new Error('The fixed-field comparison accepted an incompatible run.');
  }
});
