import { summarizeHaliteBerylBrowser, summarizeHaliteBerylPerformance } from './crystal-web/halite-beryl-study.js';

const archive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-performance-data.json', import.meta.url),
));
const browserArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-browser-data.json', import.meta.url),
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
