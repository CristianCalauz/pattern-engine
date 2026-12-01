import { scoreXSlabCalibrationRun, summarizeXSlabCalibration } from './crystal-web/x-slab-calibration.js';

const archive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-calibration-data.json', import.meta.url),
));

Deno.test('the X slab calibration study scores eight distinct probe and reference pairs', () => {
  const result = summarizeXSlabCalibration(archive);
  if (result.length !== 2 || result.some(({ runs, costs }) =>
    runs.length !== 4 || costs.probe.field_and_reference_ms <= 0 ||
    costs.probe.sampling_ms >= costs.reference.sampling_ms ||
    runs.filter(run => run.order[0] === 'probe').length !== 2
  )) throw new Error('The X slab campaign mixed request order, sample counts, or cost scopes.');
});

Deno.test('the X slab score uses only short samples to pick and counts exact held-out ties', () => {
  const run = structuredClone(archive.adapters[0].repeats[0]);
  function setMedians({ standard, wider_x, widest_x }, metric, values) {
    const rows = [...standard.rows, ...wider_x.rows, ...widest_x.rows];
    rows.forEach((row, i) => {
      row[metric] = { min: values[i], median: values[i], max: values[i] };
    });
  }
  setMedians(run.probe, 'gpu_pass_ms', [1, 1, 2, 2, 2]);
  setMedians(run.reference, 'gpu_pass_ms', [2, 1, 1, 1, 1]);
  setMedians(run.probe, 'wall_ms', [5, 4, 3, 2, 1]);
  setMedians(run.reference, 'wall_ms', [5, 4, 3, 1, 1]);
  const { gpu, wall } = scoreXSlabCalibrationRun(run);
  if (gpu.pick !== 'direct' || gpu.penalty !== 100 ||
      gpu.winners.join() !== 'tiled,split,split_wider_x,split_40_x' ||
      wall.pick !== 'split_40_x' || wall.penalty !== 0 || wall.winners.join() !== 'split_wider_x,split_40_x') {
    throw new Error('A calibration pick depended on its reference or mixed timing scopes.');
  }
});

Deno.test('the X slab campaign rejects invalid held-out coverage and phase attribution', () => {
  for (const alter of [
    run => { run.order.reverse(); },
    run => { run.workload.starting_step = 96; },
    run => { run.reference.sample_count = 3; },
    run => { run.reference.widest_x.split_matches_tiled_bytes = false; },
    run => { run.reference.pipeline_reused.tiled = false; },
    run => { run.probe.phases_ms.sampling = run.probe.request_wall_ms * 2; },
  ]) {
    const run = structuredClone(archive.adapters[0].repeats[0]);
    alter(run);
    try {
      scoreXSlabCalibrationRun(run);
    } catch {
      continue;
    }
    throw new Error('An incompatible calibration repeat was accepted.');
  }
});
