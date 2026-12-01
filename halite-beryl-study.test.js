import { summarizeHaliteBerylPerformance } from './crystal-web/halite-beryl-study.js';

const archive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-performance-data.json', import.meta.url),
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
