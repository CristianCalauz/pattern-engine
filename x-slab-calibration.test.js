import {
  scoreXSlabCalibrationRun, scoreXSlabReuseRun, scoreXSlabSnapshotRun,
  summarizeXSlabCalibration, summarizeXSlabReuse, summarizeXSlabSnapshot,
  scoreXSlabSnapshotBudgetRun, xSlabSnapshotBudgetOrder,
  summarizeXSlabGrowthStages,
  scoreXSlabPreparationRun, xSlabPreparationOrder, xSlabPreparationRequestOrder,
  scoreXSlabGpuReuseRun, xSlabReuseOrder, xSlabGpuReuseRequests,
  scoreXSlabStageReuseRun, xSlabStageReuseSchedule,
  scoreXSlabSnapshotLimitRun, xSlabSnapshotLimitSchedule,
  scoreXSlabRenderOverlapRun, xSlabRenderOverlapSchedule, xSlabRenderOverlapWorkload,
  scoreXSlabSubmissionSizeRun, xSlabSubmissionSizeSchedule,
  scoreXSlabSliceResponseRun, xSlabSliceResponseWorkload,
  scoreXSlabSliceCadenceRun, xSlabSliceCadenceOrder, xSlabSliceCadenceWorkload,
} from './crystal-web/x-slab-calibration.js';

const archive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-calibration-data.json', import.meta.url),
));
const reuseArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-reuse-data.json', import.meta.url),
));
const snapshotArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-snapshot-data.json', import.meta.url),
));
const growthArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-growth-stages-data.json', import.meta.url),
));
const stageReuseArchive = JSON.parse(await Deno.readTextFile(
  new URL('./crystal-web/halite-beryl-x-slab-stage-reuse-data.json', import.meta.url),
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

Deno.test('the X slab reuse campaign separates setup, first use, and repeat costs', () => {
  const summary = summarizeXSlabReuse(reuseArchive);
  if (summary.length !== 2 || summary.some(({ runs, setupMs, firstUseMs, rebuiltMs, cachedMs }) =>
    runs.length !== 4 || firstUseMs <= setupMs || rebuiltMs <= cachedMs ||
    runs.some(({ savedMs, cached, rebuilt, reductionPercent }) =>
      savedMs !== rebuilt.wall - cached.wall ||
      reductionPercent !== 100 * (1 - cached.wall / rebuilt.wall))
  )) throw new Error('The X slab reuse costs were mixed.');
});

Deno.test('the X slab reuse comparison requires actual restore and final-field evidence', () => {
  for (const alter of [
    run => { run.byte_comparison.restored_field_matches = false; },
    run => { run.byte_comparison.scalar_reference_matches = false; },
    run => { run.byte_comparison.final_paths_matched = 4; },
    run => { run.byte_comparison.field_bytes = 16; },
    run => { run.cached.phases_ms.scalar_reference = 1; },
    run => { run.rebuild_setup.field_preparation_ms /= 2; },
    run => { run.setup.wall_ms = 1; },
    run => { run.first.pipeline_reused.boundary = true; },
  ]) {
    const run = structuredClone(reuseArchive.adapters[0].repeats[0]);
    alter(run);
    try {
      scoreXSlabReuseRun(run);
    } catch {
      continue;
    }
    throw new Error('A run with mismatched fixture costs or byte evidence was accepted.');
  }
});

Deno.test('the snapshot report keeps the one-time upload separate from 28 restores per probe', () => {
  const summaries = summarizeXSlabSnapshot(snapshotArchive);
  if (summaries.length !== 2 || summaries.some(summary =>
    summary.runs.length !== 4 ||
    summary.snapshotBytes !== 17_997_824 ||
    summary.hostUploadBytesPerProbe !== 503_939_072 ||
    summary.runs.some(({ host, snapshot, savedMs }) => host.wall - snapshot.wall !== savedMs)
  )) throw new Error('The snapshot study mixed setup and paired restore measurements.');
});

Deno.test('the snapshot report requires a warm pipeline and matching readbacks', () => {
  for (const alter of [
    run => { run.snapshot.pipeline_reused.tiled = false; },
    run => { run.snapshot_setup_ms = 0; },
    run => { run.byte_comparison.restored_field_matches = false; },
    run => { run.byte_comparison.final_paths_matched = 4; },
    run => { run.order.reverse(); },
  ]) {
    const run = structuredClone(snapshotArchive.adapters[0].repeats[0]);
    alter(run);
    try {
      scoreXSlabSnapshotRun(run);
    } catch {
      continue;
    }
    throw new Error('The snapshot comparison accepted incomplete or unpaired evidence.');
  }
});

Deno.test('each snapshot sample budget occupies every position and follows every other budget once', () => {
  const orders = [1, 2, 3, 4].map(xSlabSnapshotBudgetOrder);
  const transitions = orders.flatMap(order => order.slice(1).map((phase, i) => order[i] + ' → ' + phase));
  if (new Set(transitions).size !== 12 ||
      orders[0].some((_, position) => new Set(orders.map(order => order[position])).size !== 4)) {
    throw new Error('The sample budget comparison does not balance order.');
  }
});

Deno.test('snapshot budget scoring requires the full independent reference and byte proof', () => {
  const example = snapshotArchive.adapters[0].repeats[0];
  const run = {
    ...example,
    order: xSlabSnapshotBudgetOrder(1),
    longer: { ...example.snapshot, sample_count: 5 },
    reference: { ...example.host, sample_count: 11 },
  };
  const { probes, reference } = scoreXSlabSnapshotBudgetRun(run);
  if (probes.host.gpu.penalty !== 0 || probes.host.wall.penalty !== 0 ||
      reference.wall !== example.host.request_wall_ms ||
      probes.longer.costs.wall !== example.snapshot.request_wall_ms) {
    throw new Error('The budget score mixed up probe and reference costs.');
  }
  for (const incompatible of [
    { ...run, reference: example.host },
    { ...run, longer: example.snapshot },
    { ...run, byte_comparison: { ...run.byte_comparison, final_paths_matched: 4 } },
  ]) {
    try {
      scoreXSlabSnapshotBudgetRun(incompatible);
    } catch {
      continue;
    }
    throw new Error('The budget comparison accepted an incomplete report.');
  }
});

Deno.test('snapshot budgets only compare probes and references from the requested growth step', () => {
  const example = snapshotArchive.adapters[0].repeats[0];
  const startingStep = 240;
  const request = (report, sampleCount) => ({
    ...report, sample_count: sampleCount, starting_step: startingStep,
  });
  const run = {
    ...example,
    workload: { ...example.workload, starting_step: startingStep },
    order: xSlabSnapshotBudgetOrder(1),
    host: request(example.host, 3),
    snapshot: request(example.snapshot, 3),
    longer: request(example.snapshot, 5),
    reference: request(example.host, 11),
  };
  scoreXSlabSnapshotBudgetRun(run, startingStep);
  for (const check of [
    () => scoreXSlabSnapshotBudgetRun(run),
    () => scoreXSlabSnapshotBudgetRun(run, 96),
    () => scoreXSlabSnapshotBudgetRun({ ...run, reference: { ...run.reference, starting_step: 0 } }, startingStep),
  ]) {
    try {
      check();
    } catch {
      continue;
    }
    throw new Error('A different growth step was accepted as part of the comparison.');
  }
});

Deno.test('the growth-stage comparison requires all three stages and one Wasm build', () => {
  const archive = growthArchive;
  const stages = summarizeXSlabGrowthStages(archive);
  if (stages.map(stage => stage.startingStep).join() !== '0,120,240' ||
      stages.map(stage => stage.devices[1].probes.longer.gpu.matched).join() !== '3,2,1') {
    throw new Error('The growth-stage comparison mixed the recorded winner counts.');
  }

  const [seed, middle, grown] = archive.stages;
  for (const altered of [
    [seed, grown],
    [seed, middle, { ...grown, adapters: grown.adapters.slice(0, 1) }],
    [seed, middle, { ...grown, environment: { wasm_sha256: '0'.repeat(64) } }],
  ]) {
    try {
      summarizeXSlabGrowthStages({ ...archive, stages: altered });
    } catch {
      continue;
    }
    throw new Error('The growth-stage comparison accepted an incomplete or mixed-build archive.');
  }
});

Deno.test('the preparation comparison requires GPU readback and both mineral checks', () => {
  const example = growthArchive.stages[2].adapters[0].repeats[0];
  const { setup, snapshot_setup_ms, byte_comparison, snapshot, reference } = example;
  const preparation = {
    setup: { ...setup, gpu_readback_ms: 0 },
    snapshot_setup_ms, byte_comparison, probe: snapshot, reference,
  };
  const run = {
    ...example,
    workload: { ...example.workload, preparation: 'scalar-and-gpu' },
    order: xSlabPreparationOrder(1),
    request_order: xSlabPreparationRequestOrder(1),
    comparison: {
      starting_field_error: 1e-6, rust_reference_error: 2e-6,
      scalar_drift: [0, 0], gpu_drift: [1e-7, -1e-7],
    },
    preparations: {
      scalar: preparation,
      gpu: { ...preparation, setup: { ...preparation.setup, gpu_readback_ms: 2 } },
    },
  };
  if (scoreXSlabPreparationRun(run).gpu.readbackMs !== 2) throw new Error('Readback time was lost.');
  for (const invalid of [
    { ...run, preparations: { scalar: preparation, gpu: preparation } },
    { ...run, comparison: { ...run.comparison, gpu_drift: [0, 3e-6] } },
    { ...run, comparison: { ...run.comparison, starting_field_error: 3e-4 } },
    { ...run, request_order: [...run.request_order].reverse() },
  ]) {
    try {
      scoreXSlabPreparationRun(invalid);
    } catch {
      continue;
    }
    throw new Error('An invalid preparation comparison was accepted.');
  }
});

Deno.test('cumulative GPU reuse charges the first setup and validates retained buffers for every pair', () => {
  const example = growthArchive.stages[2].adapters[0].repeats[0];
  const setup = {
    wall_ms: 150, field_preparation_ms: 50, scalar_reference_ms: 99, gpu_readback_ms: 3,
  };
  const bytes = example.byte_comparison.field_bytes;
  const proof = {
    ...example.byte_comparison,
    reference_bytes: bytes, snapshot_bytes: bytes, scalar_reference_matches: true,
  };
  const request = { probe: example.snapshot, byte_comparison: proof };
  const run = {
    ...example,
    workload: { ...example.workload, preparation: 'gpu' },
    order: xSlabReuseOrder(1),
    cached_setup: { setup, snapshot_setup_ms: 10 },
    requests: Array.from({ length: xSlabGpuReuseRequests }, (_, i) => ({
      order: xSlabReuseOrder(1 + i),
      cached: request,
      rebuilt: { ...request, setup, snapshot_setup_ms: 10 },
    })),
  };
  const result = scoreXSlabGpuReuseRun(run);
  if (result.retainedCpuBytes !== 2 * bytes || result.retainedGpuBytes !== bytes ||
      result.cumulative[0].savedMs !== 0 || result.firstSaving !== 2 ||
      Math.abs(result.cumulative[2].savedMs - 320) > 1e-6) {
    throw new Error('The reuse comparison miscounted setup or retained bytes.');
  }
  const malformed = structuredClone(run);
  const rebuilt = malformed.requests[2].rebuilt;
  rebuilt.byte_comparison = { ...rebuilt.byte_comparison, snapshot_bytes: bytes - 16 };
  try {
    scoreXSlabGpuReuseRun(malformed);
  } catch {
    return;
  }
  throw new Error('The comparison accepted the wrong retained snapshot size.');
});

Deno.test('the stage traces count misses after eviction and retain both preparations only in the two-fixture policy', () => {
  const repeat = 1;
  const schedule = xSlabStageReuseSchedule(repeat);
  const example = growthArchive.stages[1].adapters[0].repeats[0];
  const setup = { wall_ms: 150, field_preparation_ms: 50, scalar_reference_ms: 99, gpu_readback_ms: 3 };
  const bytes = example.byte_comparison.field_bytes;
  const byteComparison = {
    ...example.byte_comparison, reference_bytes: bytes, snapshot_bytes: bytes, scalar_reference_matches: true,
  };
  const expectedHits = {
    alternating: { 1: '000000', 2: '001111' },
    bursts: { 1: '010101', 2: '010111' },
  };
  const run = {
    ...example,
    workload: { ...example.workload, preparation: 'gpu' },
    order: schedule.map(({ pattern }) => pattern),
    patterns: schedule.map(({ pattern, stages, capacities }) => ({
      pattern,
      traces: capacities.map(capacity => ({
        capacity,
        requests: stages.map((step, i) => {
          const hit = expectedHits[pattern][capacity][i] === '1';
          const retained = capacity === 2 ? new Set(stages.slice(0, i + 1)).size : 1;
          const probe = { ...example.snapshot, starting_step: step };
          return {
            starting_step: step, hit, setup: hit ? null : setup, snapshot_setup_ms: hit ? null : 10,
            retained_cpu_bytes: retained * bytes * 2, retained_gpu_bytes: retained * bytes,
            wall_ms: probe.request_wall_ms + (hit ? 0 : 160), probe, byte_comparison: byteComparison,
          };
        }),
      })),
    })),
  };
  const { alternating, bursts } = scoreXSlabStageReuseRun(run);
  if (alternating.one.hits !== 0 || alternating.two.hits !== 4 || bursts.one.hits !== 3 || bursts.two.hits !== 4 ||
      Math.abs(alternating.savedMs - 640) > 1e-6 || Math.abs(bursts.savedMs - 160) > 1e-6 ||
      alternating.one.peakCpuBytes !== 2 * bytes || bursts.two.peakGpuBytes !== 2 * bytes) {
    throw new Error('The comparison miscounted avoided setup or fixture residency.');
  }
  for (const mutation of [
    { hit: false }, { retained_gpu_bytes: bytes }, { setup }, { wall_ms: 0 },
    { probe: { ...example.snapshot, starting_step: 240 } },
    { byte_comparison: { ...byteComparison, final_paths_matched: 4 } },
  ]) {
    const changed = structuredClone(run);
    Object.assign(changed.patterns[0].traces[1].requests[2], mutation);
    try {
      scoreXSlabStageReuseRun(changed);
    } catch {
      continue;
    }
    throw new Error('The same trace accepted a wrong hit, size, setup, timing, stage, or proof.');
  }
});

Deno.test('a shared snapshot uploads on a stage switch without rebuilding the retained CPU fixture', () => {
  const original = stageReuseArchive.adapters[0].repeats[0];
  const schedule = xSlabSnapshotLimitSchedule(original.repeat);
  const run = {
    ...original,
    patterns: schedule.map(({ pattern, policies }, i) => ({
      pattern,
      traces: policies.map(({ id, capacity, snapshotCapacity }) => {
        const baseline = original.patterns[i].traces.find(trace => trace.capacity === capacity);
        return {
          capacity, snapshot_capacity: snapshotCapacity,
          requests: baseline.requests.map((request, index) => {
            const sameStage = request.starting_step === baseline.requests[index - 1]?.starting_step;
            const snapshotHit = id === 'shared' ? sameStage : request.hit;
            const rewrite = request.hit && !snapshotHit;
            return {
              ...request,
              snapshot_hit: snapshotHit,
              snapshot_setup_ms: rewrite ? 5 : request.snapshot_setup_ms,
              wall_ms: request.wall_ms + (rewrite ? 5 : 0),
              retained_gpu_bytes: id === 'shared' ? request.byte_comparison.snapshot_bytes : request.retained_gpu_bytes,
              byte_comparison: snapshotHit ? null : request.byte_comparison,
            };
          }),
        };
      }),
    })),
  };
  const { alternating, bursts } = scoreXSlabSnapshotLimitRun(run);
  if (alternating.shared.hits !== 4 || alternating.shared.requests.some(request => request.snapshotHit) ||
      bursts.shared.requests.filter(request => request.snapshotHit).length !== 3 ||
      alternating.shared.peakCpuBytes !== alternating.two.peakCpuBytes ||
      alternating.shared.peakGpuBytes !== alternating.one.peakGpuBytes) {
    throw new Error('The shared snapshot lost the CPU cache or claimed extra GPU memory.');
  }
  const active = alternating.shared.requests[2];
  if (active.setupMs !== 5 || active.uploadMs !== 5 || !active.hit || active.snapshotHit) {
    throw new Error('A warm CPU fixture charged rebuild time or skipped its GPU upload.');
  }
  for (const change of [
    { snapshot_hit: true }, { snapshot_setup_ms: null }, { byte_comparison: null }, { retained_gpu_bytes: 0 },
  ]) {
    const changed = structuredClone(run);
    const position = schedule[0].policies.findIndex(policy => policy.id === 'shared');
    Object.assign(changed.patterns[0].traces[position].requests[2], change);
    try {
      scoreXSlabSnapshotLimitRun(changed);
    } catch {
      continue;
    }
    throw new Error('A shared snapshot accepted a missing upload or incorrect evidence.');
  }
});

Deno.test('the overlap comparison measures completed frames inside timed requests separately from render-only frames', async () => {
  const archive = JSON.parse(await Deno.readTextFile(
    new URL('./crystal-web/halite-beryl-x-slab-snapshot-limit-data.json', import.meta.url),
  ));
  const original = archive.adapters[0].repeats[0];
  const { adapter } = original.environment;
  const run = {
    ...original,
    renderer: {
      workload: xSlabRenderOverlapWorkload,
      calibration_adapter: adapter,
      render_adapter: adapter,
      start_sha256: 'a'.repeat(64),
      end_sha256: 'a'.repeat(64),
      render_only: Array.from({ length: 2 }, () => ({
        wall_ms: 3000, rendering: { frames: [[2, 10], [16, 29]], unavailable: 0 },
      })),
    },
    patterns: xSlabRenderOverlapSchedule(original.repeat).map(({ pattern, policies }, index) => ({
      pattern,
      traces: policies.map(({ capacity, snapshotCapacity, render }) => {
        const originalTrace = original.patterns[index].traces.find(trace =>
          trace.capacity === capacity && trace.snapshot_capacity === snapshotCapacity);
        return {
          ...originalTrace, render,
          requests: originalTrace.requests.map(request => ({
            ...request,
            ...(render && { rendering: { frames: [[4, 14], [20, 37]], unavailable: 0 } }),
          })),
        };
      }),
    })),
  };
  const { renderOnly, patterns } = scoreXSlabRenderOverlapRun(run);
  if (renderOnly.p95Ms !== 13 || renderOnly.completed !== 4 ||
      patterns.alternating.shared.concurrent.frameStats.p95Ms !== 17 ||
      patterns.alternating.shared.concurrent.frameStats.completed !== 12 ||
      patterns.bursts.two.control.wallMs !== patterns.bursts.two.concurrent.wallMs) {
    throw new Error('The frame metrics used the wrong workload or counted an uncompleted frame.');
  }
  for (const [flaw, mutate] of [
    ['adapter mismatch', run => { run.renderer.render_adapter = { ...adapter, vendor: 'amd' }; }],
    ['changed chamber', run => { run.renderer.end_sha256 = 'b'.repeat(64); }],
    ['missing overlap', run => { run.patterns[0].traces[2].requests[0].rendering.frames = []; }],
    ['frame outside the request', run => {
      const req = run.patterns[0].traces[2].requests[0];
      req.rendering.frames.push([req.wall_ms + 1, req.wall_ms + 2]);
    }],
    ['frame in the control', run => {
      run.patterns[0].traces[0].requests[0].rendering = { frames: [[1, 5]], unavailable: 0 };
    }],
  ]) {
    const invalid = structuredClone(run);
    mutate(invalid);
    try {
      scoreXSlabRenderOverlapRun(invalid);
    } catch {
      continue;
    }
    throw new Error('The overlap comparison accepted ' + flaw + '.');
  }
});

Deno.test('submission scoring checks the actual size in both the probe and the exact comparison', async () => {
  const archive = JSON.parse(await Deno.readTextFile(
    new URL('./crystal-web/halite-beryl-x-slab-render-overlap-data.json', import.meta.url),
  ));
  const original = archive.adapters[0].repeats[0];
  const [{ pattern, policies }] = xSlabSubmissionSizeSchedule(original.repeat);
  const example = original.patterns[0].traces.find(trace => trace.render && trace.snapshot_capacity === 1);
  const run = {
    ...original,
    order: [pattern],
    patterns: [{
      pattern,
      traces: policies.map(({ stepsPerSubmission }) => ({
        ...example,
        steps_per_submission: stepsPerSubmission,
        requests: example.requests.map(request => ({
          ...request,
          probe: { ...request.probe, steps_per_submission: stepsPerSubmission },
          byte_comparison: { ...request.byte_comparison, steps_per_submission: stepsPerSubmission },
        })),
      })),
    }],
  };
  const { traces } = scoreXSlabSubmissionSizeRun(run);
  if (traces[6].requests.length !== 6 || traces[6].wallMs !== traces[24].wallMs ||
      traces[6].frameStats.p95Ms !== traces[24].frameStats.p95Ms ||
      xSlabSubmissionSizeSchedule(2)[0].policies[0].stepsPerSubmission !== 6) {
    throw new Error('The paired traces mixed their request, rendering, or submission order.');
  }
  for (const reportField of ['probe', 'byte_comparison']) {
    const invalid = structuredClone(run);
    invalid.patterns[0].traces[1].requests[2][reportField].steps_per_submission = 24;
    try {
      scoreXSlabSubmissionSizeRun(invalid);
    } catch {
      continue;
    }
    throw new Error('The comparison accepted a claim of six-step submissions with 24-step evidence.');
  }
});

Deno.test('the three submission sizes cycle through every position at each starting stage', () => {
  const sessions = Array.from({ length: 6 }, (_, index) => xSlabSubmissionSizeSchedule(index + 1, true)[0]);
  const orders = sessions.map(({ policies }) => policies.map(({ stepsPerSubmission }) => stepsPerSubmission));
  if (new Set(orders.map(order => order.join())).size !== 6) {
    throw new Error('Expected all six submission orders.');
  }
  for (const step of [120, 240]) {
    const atStage = orders.filter((_, index) => sessions[index].stages[0] === step);
    for (let position = 0; position < 3; position++) {
      const sizes = atStage.map(order => order[position]).sort((a, b) => a - b);
      if (sizes.join() !== '6,12,24') {
        throw new Error(`The submission order is unbalanced at step ${step}, position ${position + 1}.`);
      }
    }
  }
});

Deno.test('calibration slice replay matches completed input positions and counts unfinished inputs', async () => {
  const original = JSON.parse(await Deno.readTextFile(
    new URL('./crystal-web/halite-beryl-x-slab-submission-sweep-data.json', import.meta.url),
  )).adapters[0].repeats[0];
  const plan = xSlabSliceResponseWorkload.slice_plan;
  function withReplay(window, steps) {
    const frames = [];
    const slice_inputs = plan.map((input, index) => {
      const input_ms = input.scheduled_ms + 1;
      if (steps === 6 && index === 0) {
        return { ...input, input_ms, frame_index: null, frame_submitted_ms: null, frame_ready_ms: null };
      }
      const start = steps === 12 && index === plan.length - 1 ? window.wall_ms - 2 : input_ms + 2;
      const frame_index = frames.length;
      const frame_ready_ms = start + 5;
      frames.push([start, frame_ready_ms]);
      return { ...input, input_ms, frame_index, frame_submitted_ms: start + 1, frame_ready_ms };
    });
    return { ...window, rendering: { frames, unavailable: 0, slice_inputs } };
  }
  original.renderer.workload = xSlabSliceResponseWorkload;
  original.renderer.render_only = original.renderer.render_only.map(window => withReplay(window));
  const traces = original.patterns[0].traces;
  for (const trace of traces) {
    trace.requests = trace.requests.map(window => withReplay(window, trace.steps_per_submission));
  }

  const { controlSlices, slices } = scoreXSlabSliceResponseRun(original);
  if (controlSlices.completed !== 24 || slices[24].cached.completed !== 48 ||
      slices[12].cached.awaitingCompletion !== 4 || slices[6].cached.superseded !== 4 ||
      [24, 12, 6].some(steps => slices[steps].matchedCached.completed !== 40 ||
        slices[steps].matchedCached.inputP95Ms !== 7)) {
    throw new Error('Slice outcomes or paired input positions were counted incorrectly.');
  }

  const input = traces[0].requests[0].rendering.slice_inputs[0];
  Object.assign(input, { frame_index: null, frame_submitted_ms: null, frame_ready_ms: null });
  try {
    scoreXSlabSliceResponseRun(original);
  } catch (error) {
    if (error.message.includes('missing its matching frame')) return;
    throw error;
  }
  throw new Error('The scorer treated an input with a matching frame as superseded.');
});

Deno.test('slice cadence pairs input positions within each interval', async () => {
  const archive = JSON.parse(await Deno.readTextFile(
    new URL('./crystal-web/halite-beryl-x-slab-slice-response-data.json', import.meta.url),
  ));
  const run = archive.adapters[0].repeats[0];
  const orders = Array.from({ length: 6 }, (_, i) => xSlabSliceCadenceOrder(i + 1));
  for (let index = 0; index < 6; index++) {
    if (orders.filter(order => order[index] === 12).length !== 3) {
      throw new Error('Each request position should run both cadences equally often.');
    }
  }

  const intervals = orders[0];
  const [first, second] = intervals;
  function withCadence(window, interval, supersedeFirst = false) {
    const frames = [];
    const slice_inputs = xSlabSliceCadenceWorkload.slice_plans[interval].map((input, index) => {
      const input_ms = input.scheduled_ms + 1;
      if (supersedeFirst && index === 0) {
        return { ...input, input_ms, frame_index: null, frame_submitted_ms: null, frame_ready_ms: null };
      }
      const start = input_ms + 1;
      const frame_index = frames.length;
      const frame_ready_ms = input_ms + (interval === 12 ? 7 : 15);
      frames.push([start, frame_ready_ms]);
      return { ...input, input_ms, frame_index, frame_submitted_ms: start + 1, frame_ready_ms };
    });
    return { ...window, slice_interval_ms: interval, rendering: { frames, unavailable: 0, slice_inputs } };
  }
  run.renderer.workload = xSlabSliceCadenceWorkload;
  const [before, after] = run.renderer.render_only;
  run.renderer.render_only = [withCadence(before, first), withCadence(before, second),
    withCadence(after, second), withCadence(after, first)];
  for (const trace of run.patterns[0].traces) {
    trace.requests = trace.requests.map((window, index) => {
      const interval = intervals[index];
      return withCadence(window, interval, interval === 32 && trace.steps_per_submission === 6);
    });
  }
  const { cadences } = scoreXSlabSliceCadenceRun(run);
  const fast = cadences[12].slices[24];
  const paced = cadences[32].slices[24];
  if (fast.cold.planned !== 12 || paced.cold.planned !== 12 || fast.cached.planned !== 24 ||
      paced.cached.planned !== 24 || fast.matchedCached.completed !== 24 || paced.matchedCached.completed !== 22 ||
      fast.matchedCached.inputP95Ms !== 7 || paced.matchedCached.inputP95Ms !== 15) {
    throw new Error('The scorer joined positions across cadences or fixture groups.');
  }
  run.patterns[0].traces[0].requests[0].slice_interval_ms = second;
  try {
    scoreXSlabSliceCadenceRun(run);
  } catch (error) {
    if (error.message.includes('balanced request and control order')) return;
    throw error;
  }
  throw new Error('The scorer accepted a mislabeled cadence.');
});
