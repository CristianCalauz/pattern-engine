import { calibrationSetupTimes } from './calibration-setup.js';
import { fixedXSlabEdge } from './growth-workgroups.js';
import { checkedFixedXSlabRows } from './halite-beryl-study.js';
import { liveDispatchWorkload } from './live-dispatch.js';
import { burstSlicePlan, nearestRank } from './slice-playback.js';

export const xSlabCalibrationFormat = 'pattern-engine-halite-beryl-x-slab-calibration';
export const xSlabReuseFormat = 'pattern-engine-halite-beryl-x-slab-reuse';
export const xSlabSnapshotFormat = 'pattern-engine-halite-beryl-x-slab-snapshot';
export const xSlabSnapshotBudgetFormat = 'pattern-engine-halite-beryl-x-slab-snapshot-budget';
export const xSlabPreparationFormat = 'pattern-engine-halite-beryl-x-slab-field-preparation';
export const xSlabGpuReuseFormat = 'pattern-engine-halite-beryl-x-slab-gpu-reuse';
export const xSlabStageReuseFormat = 'pattern-engine-halite-beryl-x-slab-stage-reuse';
export const xSlabSnapshotLimitFormat = 'pattern-engine-halite-beryl-x-slab-snapshot-limit';
export const xSlabRenderOverlapFormat = 'pattern-engine-halite-beryl-x-slab-render-overlap';
export const xSlabSubmissionSizeFormat = 'pattern-engine-halite-beryl-x-slab-submission-size';
export const xSlabSubmissionSweepFormat = 'pattern-engine-halite-beryl-x-slab-submission-sweep';
export const xSlabSliceResponseFormat = 'pattern-engine-halite-beryl-x-slab-slice-response';
export const xSlabSliceCadenceFormat = 'pattern-engine-halite-beryl-x-slab-slice-cadence';
export const xSlabRenderOverlapWorkload = {
  grid_edge: 64,
  start_step: 120,
  viewport_px: liveDispatchWorkload.viewport_px,
  camera: liveDispatchWorkload.camera,
  cut_mode: liveDispatchWorkload.cut_mode,
  slice_percent: liveDispatchWorkload.start_slice_percent,
  rotation_degrees: liveDispatchWorkload.rotation_degrees,
  dissolved_levels: liveDispatchWorkload.dissolved_levels,
  warmup_frames: 8,
  render_only_window_ms: 3000,
};
export const xSlabSliceResponseWorkload = {
  ...xSlabRenderOverlapWorkload,
  slice_plan: burstSlicePlan(1000),
};
export const xSlabSliceCadenceWorkload = {
  ...xSlabRenderOverlapWorkload,
  slice_plans: {
    12: xSlabSliceResponseWorkload.slice_plan,
    32: xSlabSliceResponseWorkload.slice_plan.map(({ slice_percent }, index) => ({
      scheduled_ms: xSlabSliceResponseWorkload.slice_plan[0].scheduled_ms + index * 32,
      slice_percent,
    })),
  },
};
export const xSlabGpuReuseRequests = 3;
export const xSlabSnapshotBudgets = Object.freeze({ host: 3, snapshot: 3, longer: 5, reference: 11 });
export const xSlabSnapshotBudgetSteps = Object.freeze([0, 120, 240]);
const xSlabFieldBytes = fixedXSlabEdge ** 3 * 16;
export const xSlabRestoresPerProbe = 5 * (1 + 3) + 3 + 5;

export function xSlabCalibrationOrder(repeat) {
  return repeat % 2 ? ['probe', 'reference'] : ['reference', 'probe'];
}

export function xSlabReuseOrder(repeat) {
  return repeat % 2 ? ['rebuilt', 'cached'] : ['cached', 'rebuilt'];
}

export function xSlabSnapshotOrder(repeat) {
  return repeat % 2 ? ['host', 'snapshot'] : ['snapshot', 'host'];
}

export function xSlabSnapshotBudgetOrder(repeat) {
  const phases = Object.keys(xSlabSnapshotBudgets);
  // Balance request position and every ordered pair of adjacent requests.
  return [0, 1, 3, 2].map(offset => phases[(repeat - 1 + offset) % phases.length]);
}

export function xSlabPreparationOrder(repeat) {
  return repeat % 2 ? ['scalar', 'gpu'] : ['gpu', 'scalar'];
}

export function xSlabPreparationRequestOrder(repeat) {
  return repeat <= 2 ? ['probe', 'reference'] : ['reference', 'probe'];
}

export function xSlabStageReuseSchedule(repeat) {
  const [a, b] = repeat <= 2 ? [120, 240] : [240, 120];
  const alternating = { pattern: 'alternating', stages: [a, b, a, b, a, b], capacities: repeat % 2 ? [1, 2] : [2, 1] };
  const bursts = { pattern: 'bursts', stages: [a, a, b, b, a, a], capacities: [...alternating.capacities].reverse() };
  return repeat === 1 || repeat === 4 ? [alternating, bursts] : [bursts, alternating];
}

export function xSlabSnapshotLimitSchedule(repeat) {
  const policies = {
    one: { capacity: 1, snapshotCapacity: 1 },
    two: { capacity: 2, snapshotCapacity: 2 },
    shared: { capacity: 2, snapshotCapacity: 1 },
  };
  const order = [
    ['one', 'shared', 'two'], ['shared', 'one', 'two'],
    ['two', 'shared', 'one'], ['two', 'one', 'shared'],
  ][repeat - 1];
  return xSlabStageReuseSchedule(repeat).map(({ pattern, stages }) => ({
    pattern, stages,
    policies: (pattern === 'alternating' ? order : [...order].reverse())
      .map(id => ({ id, ...policies[id], checkHits: false })),
  }));
}

export function xSlabRenderOverlapSchedule(repeat) {
  const conditions = [
    { id: 'shared', snapshotCapacity: 1, render: false },
    { id: 'two', snapshotCapacity: 2, render: false },
    { id: 'shared', snapshotCapacity: 1, render: true },
    { id: 'two', snapshotCapacity: 2, render: true },
  ];
  // Four orders balance position and each ordered pair of adjacent conditions.
  const order = [0, 1, 3, 2].map(offset => conditions[(repeat - 1 + offset) % conditions.length]);
  return xSlabStageReuseSchedule(repeat).map(({ pattern, stages }) => ({
    pattern, stages,
    policies: (pattern === 'alternating' ? order : [...order].reverse())
      .map(condition => ({ ...condition, capacity: 2, checkHits: false })),
  }));
}

// Each starting stage sees every submission size once in each position.
const submissionSweepOrders = [
  [24, 12, 6], [6, 12, 24],
  [12, 6, 24], [24, 6, 12],
  [6, 24, 12], [12, 24, 6],
];

export function xSlabSubmissionSizeSchedule(repeat, includeMidpoint = false) {
  const startAt120 = includeMidpoint ? repeat % 2 === 1 : repeat <= 2;
  const [a, b] = startAt120 ? [120, 240] : [240, 120];
  const order = includeMidpoint ? submissionSweepOrders[repeat - 1] : repeat % 2 ? [24, 6] : [6, 24];
  if (!order) throw new Error('Expected a submission sweep repeat from 1 to 6.');
  return [{
    pattern: 'alternating', stages: [a, b, a, b, a, b],
    policies: order.map(stepsPerSubmission => ({
      capacity: 2, snapshotCapacity: 1, checkHits: false, render: true, stepsPerSubmission,
    })),
  }];
}

export function xSlabSliceCadenceOrder(repeat) {
  const order = [[12, 32], [12, 32], [32, 12], [32, 12], [12, 32], [32, 12]][repeat - 1];
  if (!order) throw new Error('Expected a slice cadence repeat from 1 to 6.');
  const [a, b] = order;
  // The first two requests build the fixtures. The next four use each stage at each cadence.
  return [a, b, a, b, b, a];
}

function calibrationRequest(report, sampleCount, reused, startingStep = 120) {
  if (report?.sample_count !== sampleCount || (report.starting_step ?? 120) !== startingStep) {
    throw new Error('Unexpected X slab sample count or starting step.');
  }
  const rows = checkedFixedXSlabRows(report, true);
  const costs = calibrationSetupTimes({
    grid_edge: report.standard.grid_edge,
    probe_wall_ms: report.request_wall_ms,
    phases_ms: report.phases_ms,
    preparation_ms: report.preparation_ms,
    pipeline_reused: report.pipeline_reused,
  }, { edge: fixedXSlabEdge, reused });
  return { rows, costs };
}

function scorePick(probe, reference, timing) {
  const timings = rows => rows.map(row => row[timing].median);
  const short = timings(probe);
  const pick = short.indexOf(Math.min(...short));
  const heldOut = timings(reference);
  const fastest = Math.min(...heldOut);
  return {
    pick: probe[pick].path,
    winners: reference.filter((_, i) => heldOut[i] === fastest).map(row => row.path),
    penalty: 100 * (heldOut[pick] / fastest - 1),
    directPenalty: 100 * (heldOut[0] / fastest - 1),
  };
}

function checkRecipe(run, orderForRepeat, startingStep = 120, preparation = 'scalar', repeatCount = 4) {
  const { repeat, workload, timing, order, validation_limits: limits } = run ?? {};
  const levels = workload?.initial_dissolved_levels;
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > repeatCount ||
      !Array.isArray(order) || order.join() !== orderForRepeat(repeat).join() ||
      workload?.experiment !== 'halite-beryl' || workload.field_edge !== fixedXSlabEdge ||
      workload.starting_step !== startingStep || workload.rotation_degrees !== 18 || workload.preparation !== preparation ||
      !Array.isArray(levels) || levels.length !== 2 ||
      !levels.every(level => Number.isFinite(level) && Math.fround(level) === Math.fround(0.64)) ||
      timing?.steps_per_sample !== 24 || timing.warmup_samples !== 1 ||
      limits?.field_error !== Math.fround(2e-4) || limits.inventory_drift !== 2e-6) {
    throw new Error(`Unexpected step-${startingStep} X slab calibration protocol.`);
  }
}

export function scoreXSlabCalibrationRun(run) {
  checkRecipe(run, xSlabCalibrationOrder);
  const { repeat, order } = run;
  const probe = calibrationRequest(run.probe, 3, order[0] !== 'probe');
  const reference = calibrationRequest(run.reference, 11, order[0] !== 'reference');
  return {
    repeat,
    order,
    costs: { probe: probe.costs, reference: reference.costs },
    gpu: scorePick(probe.rows, reference.rows, 'gpu_pass_ms'),
    wall: scorePick(probe.rows, reference.rows, 'wall_ms'),
  };
}

function fixtureSetup(setup) {
  const { wall_ms, field_preparation_ms, scalar_reference_ms } = setup ?? {};
  if (!Number.isFinite(wall_ms) || wall_ms <= 0 ||
      ![field_preparation_ms, scalar_reference_ms].every(ms => Number.isFinite(ms) && ms > 0) ||
      field_preparation_ms + scalar_reference_ms > wall_ms + 0.01) {
    throw new Error('Invalid X slab fixture setup times.');
  }
  return wall_ms;
}

export function scoreXSlabReuseRun(run) {
  checkRecipe(run, xSlabReuseOrder);
  const setupMs = fixtureSetup(run.setup);
  const rebuildSetupMs = fixtureSetup(run.rebuild_setup);
  const first = calibrationRequest(run.first, 3, false).costs;
  const rebuilt = calibrationRequest(run.rebuilt, 3, true).costs;
  const cached = calibrationRequest(run.cached, 3, true).costs;
  if ([first, cached].some(costs => costs.field_preparation !== 0 || costs.scalar_reference !== 0) ||
      rebuilt.field_preparation !== run.rebuild_setup.field_preparation_ms ||
      rebuilt.scalar_reference !== run.rebuild_setup.scalar_reference_ms ||
      rebuilt.wall <= rebuildSetupMs) {
    throw new Error('X slab probe costs do not match the fixture setup records.');
  }
  const proof = run.byte_comparison;
  if (proof?.field_bytes !== xSlabFieldBytes ||
      proof.restored_field_matches !== true || proof.scalar_reference_matches !== true ||
      proof.final_paths_matched !== 5) {
    throw new Error('Expected byte equality for the restored field, scalar reference, and all five paths.');
  }
  return {
    repeat: run.repeat,
    order: run.order,
    setupMs,
    rebuildSetupMs,
    first,
    rebuilt,
    cached,
    savedMs: rebuilt.wall - cached.wall,
    reductionPercent: 100 * (1 - cached.wall / rebuilt.wall),
  };
}

function checkSnapshotSetup(run, costs) {
  const scalarSetupMs = fixtureSetup(run.setup);
  const snapshotSetupMs = run.snapshot_setup_ms;
  if (!Number.isFinite(snapshotSetupMs) || snapshotSetupMs <= 0 ||
      costs.some(cost => cost.field_preparation !== 0 || cost.scalar_reference !== 0)) {
    throw new Error('The comparison requires a separate GPU upload and timed requests with a cached scalar fixture.');
  }
  const proof = run.byte_comparison;
  if (proof?.field_bytes !== xSlabFieldBytes || proof.restored_field_matches !== true ||
      proof.final_paths_matched !== 5) {
    throw new Error('Expected byte equality for the uploaded starting field and all five final outputs.');
  }
  return { scalarSetupMs, snapshotSetupMs };
}

export function scoreXSlabSnapshotRun(run) {
  checkRecipe(run, xSlabSnapshotOrder);
  const host = calibrationRequest(run.host, 3, true).costs;
  const snapshot = calibrationRequest(run.snapshot, 3, true).costs;
  return {
    repeat: run.repeat, order: run.order, ...checkSnapshotSetup(run, [host, snapshot]), host, snapshot,
    savedMs: host.wall - snapshot.wall,
    reductionPercent: 100 * (1 - snapshot.wall / host.wall),
  };
}

export function scoreXSlabSnapshotBudgetRun(run, startingStep = 120) {
  if (!xSlabSnapshotBudgetSteps.includes(startingStep)) throw new Error('Unsupported calibration starting step.');
  checkRecipe(run, xSlabSnapshotBudgetOrder, startingStep);
  const requests = Object.fromEntries(Object.entries(xSlabSnapshotBudgets).map(([phase, count]) =>
    [phase, calibrationRequest(run[phase], count, true, startingStep)]
  ));
  const { reference, ...probes } = requests;
  return {
    repeat: run.repeat,
    order: run.order,
    ...checkSnapshotSetup(run, Object.values(requests).map(request => request.costs)),
    reference: reference.costs,
    probes: Object.fromEntries(Object.entries(probes).map(([phase, { rows, costs }]) => [phase, {
      costs,
      gpu: scorePick(rows, reference.rows, 'gpu_pass_ms'),
      wall: scorePick(rows, reference.rows, 'wall_ms'),
    }])),
  };
}

export function scoreXSlabPreparationRun(run) {
  const startingStep = 240;
  checkRecipe(run, xSlabPreparationOrder, startingStep, 'scalar-and-gpu');
  if (!Array.isArray(run.request_order) ||
      run.request_order.join() !== xSlabPreparationRequestOrder(run.repeat).join()) {
    throw new Error('Unexpected probe and reference order.');
  }
  const { comparison, validation_limits: limits } = run;
  const errors = [comparison?.starting_field_error, comparison?.rust_reference_error];
  const drifts = [comparison?.scalar_drift, comparison?.gpu_drift];
  if (!errors.every(error => Number.isFinite(error) && error >= 0 && error <= limits.field_error) ||
      !drifts.every(drift => Array.isArray(drift) && drift.length === 2 &&
        drift.every(value => Number.isFinite(value) && Math.abs(value) <= limits.inventory_drift))) {
    throw new Error('The two preparations must pass the field and per-mineral inventory checks.');
  }
  return Object.fromEntries(['scalar', 'gpu'].map(method => {
    const measured = run.preparations?.[method];
    const probe = calibrationRequest(measured?.probe, 3, true, startingStep);
    const reference = calibrationRequest(measured.reference, 11, true, startingStep);
    const { scalarSetupMs: setupMs, snapshotSetupMs } = checkSnapshotSetup(measured, [probe.costs, reference.costs]);
    const readbackMs = measured.setup.gpu_readback_ms;
    if (!Number.isFinite(readbackMs) || readbackMs > measured.setup.field_preparation_ms ||
        (method === 'scalar' ? readbackMs !== 0 : readbackMs <= 0)) {
      throw new Error('The field preparation timings must include GPU readback.');
    }
    return [method, {
      setupMs, snapshotSetupMs, readbackMs,
      fieldMs: measured.setup.field_preparation_ms,
      referenceMs: measured.setup.scalar_reference_ms,
      probeMs: probe.costs.wall,
      gpu: scorePick(probe.rows, reference.rows, 'gpu_pass_ms'),
      wall: scorePick(probe.rows, reference.rows, 'wall_ms'),
    }];
  }));
}

function checkGpuReuseProof(proof) {
  if (proof?.field_bytes !== xSlabFieldBytes || proof.reference_bytes !== xSlabFieldBytes ||
      proof.snapshot_bytes !== xSlabFieldBytes || proof.restored_field_matches !== true ||
      proof.scalar_reference_matches !== true || proof.final_paths_matched !== 5) {
    throw new Error('Each reuse comparison must report both retained fields, snapshot size, and exact output parity.');
  }
}

function checkGpuSnapshotSetup(measured, costs) {
  const setup = checkSnapshotSetup(measured, costs);
  const readbackMs = measured.setup.gpu_readback_ms;
  if (!Number.isFinite(readbackMs) || readbackMs <= 0 || readbackMs > measured.setup.field_preparation_ms) {
    throw new Error('The GPU fixture timing must include readback.');
  }
  return setup;
}

export function scoreXSlabGpuReuseRun(run) {
  const startingStep = 240;
  checkRecipe(run, xSlabReuseOrder, startingStep, 'gpu');
  if (run.requests?.length !== xSlabGpuReuseRequests || !Array.isArray(run.requests)) {
    throw new Error('Expected three paired calibration requests.');
  }
  const checked = run.requests.map(({ order, cached, rebuilt }, index) => {
    if (!Array.isArray(order) || order.join() !== xSlabReuseOrder(run.repeat + index).join()) {
      throw new Error('Unexpected rebuild and reuse order.');
    }
    checkGpuReuseProof(cached?.byte_comparison);
    checkGpuReuseProof(rebuilt?.byte_comparison);
    const reuse = calibrationRequest(cached.probe, 3, true, startingStep).costs;
    const fresh = calibrationRequest(rebuilt.probe, 3, true, startingStep).costs;
    const setup = checkGpuSnapshotSetup(rebuilt, [fresh]);
    return { reuse, rebuiltMs: setup.scalarSetupMs + setup.snapshotSetupMs + fresh.wall };
  });
  const firstProof = run.requests[0].cached.byte_comparison;
  const { scalarSetupMs, snapshotSetupMs } = checkGpuSnapshotSetup(
    { ...run.cached_setup, byte_comparison: firstProof },
    checked.map(request => request.reuse),
  );
  const setupMs = scalarSetupMs + snapshotSetupMs;
  let cachedTotalMs = setupMs;
  let rebuiltTotalMs = 0;
  const cumulative = checked.map(({ reuse, rebuiltMs }, index) => {
    cachedTotalMs += reuse.wall;
    rebuiltTotalMs += rebuiltMs;
    return {
      request: index + 1, cachedTotalMs, rebuiltTotalMs,
      cachedProbeMs: reuse.wall, rebuiltRequestMs: rebuiltMs,
      savedMs: rebuiltTotalMs - cachedTotalMs,
      reductionPercent: 100 * (1 - cachedTotalMs / rebuiltTotalMs),
    };
  });
  return {
    setupMs, cumulative,
    retainedCpuBytes: firstProof.field_bytes + firstProof.reference_bytes,
    retainedGpuBytes: firstProof.snapshot_bytes,
    firstSaving: cumulative.find(point => point.savedMs > 0)?.request ?? null,
  };
}

function scoreStageReuseTrace(trace, stages, { capacity, snapshotCapacity = capacity, checkHits = true }) {
  if (trace?.capacity !== capacity || (!checkHits && trace.snapshot_capacity !== snapshotCapacity) ||
      !Array.isArray(trace.requests) || trace.requests.length !== stages.length) {
    throw new Error('Unexpected fixture capacity or request count.');
  }
  const retained = new Set();
  const snapshots = new Set();
  const requests = trace.requests.map((request, i) => {
    const step = stages[i];
    const hit = retained.has(step);
    const snapshotHit = snapshots.has(step);
    if (!hit) {
      if (capacity === 1) {
        retained.clear();
        snapshots.clear();
      }
      retained.add(step);
    }
    if (!snapshotHit) {
      if (snapshots.size === snapshotCapacity) snapshots.clear();
      snapshots.add(step);
    }
    if (checkHits || !snapshotHit) {
      checkGpuReuseProof(request.byte_comparison);
    } else if (request.byte_comparison !== null) {
      throw new Error('Exact proofs belong to new snapshot uploads.');
    }
    const cpuBytes = retained.size * 2 * xSlabFieldBytes;
    const gpuBytes = snapshots.size * xSlabFieldBytes;
    if (request.starting_step !== step || request.hit !== hit || request.retained_cpu_bytes !== cpuBytes ||
        request.retained_gpu_bytes !== gpuBytes || (!checkHits && request.snapshot_hit !== snapshotHit)) {
      throw new Error('The calibration request disagrees with the stage order or retained fixtures.');
    }
    const { costs } = calibrationRequest(request.probe, 3, true, step);
    const uploadMs = request.snapshot_setup_ms;
    if (snapshotHit ? uploadMs !== null : !Number.isFinite(uploadMs) || uploadMs <= 0) {
      throw new Error('Only a snapshot miss may include an upload.');
    }
    let setupMs = uploadMs ?? 0;
    if (hit) {
      if (request.setup !== null || costs.field_preparation !== 0 || costs.scalar_reference !== 0) {
        throw new Error('A CPU fixture hit must skip field and reference preparation.');
      }
    } else {
      const { scalarSetupMs } = checkGpuSnapshotSetup(request, [costs]);
      setupMs += scalarSetupMs;
    }
    const wallMs = request.wall_ms;
    if (!Number.isFinite(wallMs) || wallMs < setupMs + costs.wall - 0.01) {
      throw new Error('Request time must include preparation, upload, and the probe.');
    }
    return { step, hit, snapshotHit, wallMs, setupMs, uploadMs, cpuBytes, gpuBytes };
  });
  return {
    requests,
    wallMs: requests.reduce((sum, request) => sum + request.wallMs, 0),
    hits: requests.filter(request => request.hit).length,
    peakCpuBytes: Math.max(...requests.map(request => request.cpuBytes)),
    peakGpuBytes: Math.max(...requests.map(request => request.gpuBytes)),
  };
}

export function scoreXSlabStageReuseRun(run) {
  const schedule = xSlabStageReuseSchedule(run?.repeat);
  checkRecipe(run, repeat => xSlabStageReuseSchedule(repeat).map(trace => trace.pattern), schedule[0].stages[0], 'gpu');
  if (!Array.isArray(run.patterns) || run.patterns.length !== schedule.length) {
    throw new Error('Expected both calibration request patterns.');
  }
  return Object.fromEntries(schedule.map(({ pattern, stages, capacities }, i) => {
    const measured = run.patterns[i];
    if (measured?.pattern !== pattern || !Array.isArray(measured.traces) || measured.traces.length !== capacities.length) {
      throw new Error('Unexpected calibration pattern or policy order.');
    }
    const byCapacity = Object.fromEntries(capacities.map((capacity, i) =>
      [capacity, scoreStageReuseTrace(measured.traces[i], stages, { capacity })]));
    const { 1: one, 2: two } = byCapacity;
    return [pattern, {
      one, two,
      savedMs: one.wallMs - two.wallMs,
      reductionPercent: 100 * (1 - two.wallMs / one.wallMs),
    }];
  }));
}

export function scoreXSlabSnapshotLimitRun(run) {
  checkRecipe(run, repeat => xSlabStageReuseSchedule(repeat).map(trace => trace.pattern),
    xSlabStageReuseSchedule(run?.repeat)[0].stages[0], 'gpu');
  const schedule = xSlabSnapshotLimitSchedule(run.repeat);
  if (!Array.isArray(run.patterns) || run.patterns.length !== schedule.length) {
    throw new Error('Expected both calibration request patterns.');
  }
  return Object.fromEntries(schedule.map(({ pattern, stages, policies }, i) => {
    const measured = run.patterns[i];
    if (measured?.pattern !== pattern || !Array.isArray(measured.traces) || measured.traces.length !== policies.length) {
      throw new Error('Unexpected calibration pattern or policy order.');
    }
    return [pattern, Object.fromEntries(policies.map((policy, i) =>
      [policy.id, scoreStageReuseTrace(measured.traces[i], stages, policy)]))];
  }));
}

function scoreFrameWindows(windows) {
  const times = [];
  let elapsed = 0;
  let completed = 0;
  let unavailable = 0;
  for (const { wall_ms, rendering } of windows) {
    if (!Number.isFinite(wall_ms) || wall_ms <= 0 || !Array.isArray(rendering?.frames) ||
        rendering.frames.length === 0 || !Number.isSafeInteger(rendering.unavailable) || rendering.unavailable < 0) {
      throw new Error('Each timed render window must contain accepted frames.');
    }
    let previousReady = 0;
    for (const frame of rendering.frames) {
      const [start, ready] = frame;
      if (frame.length !== 2 || !Number.isFinite(start) || !Number.isFinite(ready) ||
          start < previousReady || start > wall_ms || ready <= start) {
        throw new Error('Expected one frame in flight, starting inside its render window.');
      }
      previousReady = ready;
      times.push(ready - start);
      if (ready <= wall_ms) completed++;
    }
    elapsed += wall_ms;
    unavailable += rendering.unavailable;
  }
  return {
    p95Ms: nearestRank(times.sort((a, b) => a - b), 0.95),
    frames: times.length,
    completed,
    unavailable,
    framesPerSecond: 1000 * completed / elapsed,
  };
}

function scoreFixedRenderer({ renderer, environment }, workload = xSlabRenderOverlapWorkload, controlCount = 2) {
  const { calibration_adapter: calibrationAdapter, render_adapter: renderAdapter } = renderer ?? {};
  const adapterAttributes = ['vendor', 'architecture', 'description', 'isFallbackAdapter'];
  if (JSON.stringify(renderer?.workload) !== JSON.stringify(workload) ||
      !environment?.adapter?.vendor || environment.adapter.isFallbackAdapter !== false ||
      !adapterAttributes.every(key => calibrationAdapter?.[key] === environment.adapter[key] &&
        renderAdapter?.[key] === environment.adapter[key]) ||
      !/^[a-f0-9]{64}$/.test(renderer.start_sha256) || renderer.start_sha256 !== renderer.end_sha256 ||
      !Array.isArray(renderer.render_only) || renderer.render_only.length !== controlCount ||
      renderer.render_only.some(window => window?.wall_ms < workload.render_only_window_ms)) {
    throw new Error('Expected the fixed chamber on the calibration adapter with before-and-after render controls.');
  }
  return { renderOnly: scoreFrameWindows(renderer.render_only), fieldHash: renderer.start_sha256 };
}

export function scoreXSlabRenderOverlapRun(run) {
  const firstStep = xSlabStageReuseSchedule(run?.repeat)[0].stages[0];
  checkRecipe(run, repeat => xSlabStageReuseSchedule(repeat).map(trace => trace.pattern), firstStep, 'gpu');
  const { patterns } = run;
  const schedule = xSlabRenderOverlapSchedule(run.repeat);
  if (!Array.isArray(patterns) || patterns.length !== schedule.length) {
    throw new Error('Expected both render overlap request patterns.');
  }
  return {
    ...scoreFixedRenderer(run),
    patterns: Object.fromEntries(schedule.map(({ pattern, stages, policies }, i) => {
      const measured = patterns[i];
      if (measured?.pattern !== pattern || !Array.isArray(measured.traces) || measured.traces.length !== policies.length) {
        throw new Error('Unexpected render overlap pattern or policy order.');
      }
      const pairs = { shared: {}, two: {} };
      for (const [index, policy] of policies.entries()) {
        const trace = measured.traces[index];
        if (trace?.render !== policy.render) throw new Error('The trace ran in the wrong render condition.');
        const calibration = scoreStageReuseTrace(trace, stages, policy);
        if (policy.render) {
          pairs[policy.id].concurrent = { ...calibration, frameStats: scoreFrameWindows(trace.requests) };
        } else {
          if (trace.requests.some(request => request.rendering !== undefined)) {
            throw new Error('A calibration-only trace must skip drawing.');
          }
          pairs[policy.id].control = calibration;
        }
      }
      return [pattern, pairs];
    })),
  };
}

export function scoreXSlabSubmissionSizeRun(run, includeMidpoint = false) {
  return scoreSubmissionRun(run, includeMidpoint, xSlabRenderOverlapWorkload);
}

function scoreSubmissionRun(run, includeMidpoint, workload, controlCount) {
  const [{ pattern, stages, policies }] = xSlabSubmissionSizeSchedule(run?.repeat, includeMidpoint);
  checkRecipe(run, () => [pattern], stages[0], 'gpu', includeMidpoint ? submissionSweepOrders.length : 4);
  if (!Array.isArray(run.patterns) || run.patterns.length !== 1 ||
      run.patterns[0]?.pattern !== pattern || !Array.isArray(run.patterns[0].traces) ||
      run.patterns[0].traces.length !== policies.length) {
    throw new Error('Expected one alternating trace per submission size.');
  }
  const renderer = scoreFixedRenderer(run, workload, controlCount);
  const traces = Object.fromEntries(policies.map((policy, index) => {
    const trace = run.patterns[0].traces[index];
    const steps = policy.stepsPerSubmission;
    if (trace?.render !== true || trace.steps_per_submission !== steps) {
      throw new Error('Expected the scheduled submission size with concurrent rendering.');
    }
    const calibration = scoreStageReuseTrace(trace, stages, policy);
    if (trace.requests.some(({ probe, byte_comparison }) => probe.steps_per_submission !== steps ||
        byte_comparison === null || byte_comparison.steps_per_submission !== steps)) {
      throw new Error('The probe and byte comparison must both use the measured submission size.');
    }
    return [steps, { ...calibration, frameStats: scoreFrameWindows(trace.requests) }];
  }));
  return { ...renderer, traces };
}

function validatedSliceInputs({ wall_ms: deadline, rendering: { frames, slice_inputs: inputs } }, plan) {
  if (!Array.isArray(inputs) || inputs.length !== plan.length) {
    throw new Error('Expected the same planned slice requests in every render window.');
  }
  let lastFrame = -1;
  return inputs.map((input, index) => {
    const { scheduled_ms, slice_percent, input_ms, frame_index, frame_submitted_ms, frame_ready_ms } = input;
    const previousDelivery = inputs[index - 1]?.input_ms;
    const nextDelivery = inputs[index + 1]?.input_ms ?? Infinity;
    if (scheduled_ms !== plan[index].scheduled_ms || slice_percent !== plan[index].slice_percent ||
        (input_ms !== null && (!Number.isFinite(input_ms) || input_ms < scheduled_ms || input_ms > deadline ||
          previousDelivery === null || input_ms < (previousDelivery ?? 0)))) {
      throw new Error('Unexpected slice input schedule or delivery.');
    }

    // Equal browser timestamps do not establish whether the callback or frame started first.
    const firstEligible = frames.findIndex(([start]) => input_ms !== null && start > input_ms && start < nextDelivery);
    if (frame_index === null) {
      if (firstEligible !== -1 || frame_submitted_ms !== null || frame_ready_ms !== null) {
        throw new Error('A slice request is missing its matching frame.');
      }
      const outcome = input_ms === null ? 'undelivered' : Number.isFinite(nextDelivery) ? 'superseded' : 'awaitingSubmission';
      return { ...input, outcome };
    }
    const frame = frames[frame_index];
    if (!frame || !Number.isInteger(frame_index) || frame_index <= lastFrame ||
        input_ms === null || frame[0] < input_ms || frame[0] > nextDelivery ||
        (firstEligible !== -1 && frame_index > firstEligible) ||
        !Number.isFinite(frame_submitted_ms) || frame_submitted_ms < frame[0] ||
        frame_ready_ms !== frame[1] || frame_ready_ms < frame_submitted_ms) {
      throw new Error('Invalid submission or GPU completion for a slice request.');
    }
    lastFrame = frame_index;
    return { ...input, outcome: frame_ready_ms <= deadline ? 'completed' : 'awaitingCompletion' };
  });
}

function sliceResponseMetrics(inputs) {
  const completed = inputs.filter(input => input.outcome === 'completed');
  const p95 = (samples, time) => nearestRank(samples.map(time).sort((a, b) => a - b), 0.95) ?? null;
  return {
    planned: inputs.length,
    completed: completed.length,
    undelivered: inputs.filter(({ outcome }) => outcome === 'undelivered').length,
    superseded: inputs.filter(({ outcome }) => outcome === 'superseded').length,
    awaitingSubmission: inputs.filter(({ outcome }) => outcome === 'awaitingSubmission').length,
    awaitingCompletion: inputs.filter(({ outcome }) => outcome === 'awaitingCompletion').length,
    inputP95Ms: p95(completed, input => input.frame_ready_ms - input.input_ms),
    scheduledP95Ms: p95(completed, input => input.frame_ready_ms - input.scheduled_ms),
    deliveryP95Ms: p95(inputs.filter(input => input.input_ms !== null), input => input.input_ms - input.scheduled_ms),
    submissionP95Ms: p95(completed, input => input.frame_submitted_ms - input.input_ms),
    completionP95Ms: p95(completed, input => input.frame_ready_ms - input.frame_submitted_ms),
  };
}

export function scoreXSlabSliceResponseRun(run) {
  const result = scoreSubmissionRun(run, true, xSlabSliceResponseWorkload);
  return { ...result, ...scoreSliceWindows(run) };
}

export function scoreXSlabSliceCadenceRun(run) {
  const intervals = xSlabSliceCadenceOrder(run?.repeat);
  const result = scoreSubmissionRun(run, true, xSlabSliceCadenceWorkload, 4);
  const [first, second] = intervals;
  const controls = [first, second, second, first];
  if (run.renderer.render_only.some((window, index) => window.slice_interval_ms !== controls[index]) ||
      run.patterns[0].traces.some(trace => trace.requests.some((request, index) =>
        request.slice_interval_ms !== intervals[index]))) {
    throw new Error('Slice cadence must match the balanced request and control order.');
  }
  return {
    ...result,
    cadences: { 12: scoreSliceWindows(run, 12), 32: scoreSliceWindows(run, 32) },
  };
}

function scoreSliceWindows(run, interval) {
  const plan = interval === undefined ? xSlabSliceResponseWorkload.slice_plan : xSlabSliceCadenceWorkload.slice_plans[interval];
  const withInterval = window => interval === undefined || window.slice_interval_ms === interval;
  const controlInputs = run.renderer.render_only.filter(withInterval).flatMap(window => validatedSliceInputs(window, plan));
  const windows = Object.fromEntries(run.patterns[0].traces.map(trace => {
    const requests = trace.requests.filter(withInterval).map(request => ({
      hit: request.hit, inputs: validatedSliceInputs(request, plan),
    }));
    return [trace.steps_per_submission, {
      cold: requests.filter(request => !request.hit).flatMap(({ inputs }) => inputs),
      cached: requests.filter(request => request.hit).flatMap(({ inputs }) => inputs),
    }];
  }));
  const sizes = [24, 12, 6];
  const matchedCachedPositions = windows[24].cached.flatMap((_, index) =>
    sizes.every(steps => windows[steps].cached[index].outcome === 'completed') ? [index] : []);
  return {
    controlSlices: sliceResponseMetrics(controlInputs),
    slices: Object.fromEntries(sizes.map(steps => [steps, {
      cold: sliceResponseMetrics(windows[steps].cold),
      cached: sliceResponseMetrics(windows[steps].cached),
      matchedCached: sliceResponseMetrics(matchedCachedPositions.map(index => windows[steps].cached[index])),
    }])),
  };
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const center = (sorted.length - 1) / 2;
  return (sorted[Math.floor(center)] + sorted[Math.ceil(center)]) / 2;
}

function summarizeCosts(runs, phase) {
  const costs = runs.map(run => run.costs[phase]);
  return {
    request_ms: median(costs.map(cost => cost.wall)),
    field_and_reference_ms: median(costs.map(cost => cost.field_preparation + cost.scalar_reference)),
    sampling_ms: median(costs.map(cost => cost.sampling)),
  };
}

function summarizePicks(runs, metric) {
  const scores = runs.map(run => run[metric]);
  const penalties = scores.map(score => score.penalty);
  return {
    matched: scores.filter(score => score.winners.includes(score.pick)).length,
    direct_matched: scores.filter(score => score.winners.includes('direct')).length,
    median_penalty_percent: median(penalties),
    max_penalty_percent: Math.max(...penalties),
    median_direct_penalty_percent: median(scores.map(score => score.directPenalty)),
  };
}

function checkedCampaign(archive, format, scoreRun, requireBothAdapters = true, repeatCount = 4) {
  if (archive?.format !== format || archive.schema_version !== 1 ||
      !/^[a-f0-9]{64}$/.test(archive.environment?.wasm_sha256) ||
      !Array.isArray(archive.adapters) || archive.adapters.length > 2 ||
      archive.adapters.length < (requireBothAdapters ? 2 : 1)) {
    throw new Error('Unexpected X slab calibration archive.');
  }
  return archive.adapters.map(({ id, label, repeats }, i) => {
    const device = i === 0 ? 'RTX 5070 Ti' : 'Radeon';
    const vendor = i === 0 ? 'nvidia' : 'amd';
    if (id !== (i === 0 ? 'geforce' : 'radeon') || typeof label !== 'string' ||
        !label.includes(device) || !Array.isArray(repeats) || repeats.length !== repeatCount ||
        repeats.some((run, i) =>
          run?.repeat !== i + 1 || run.adapter !== label || !/^Chrome\//.test(run.environment?.chrome) ||
          run.environment?.adapter?.vendor !== vendor || run.environment.adapter.isFallbackAdapter !== false ||
          !run.environment.adapter.description?.includes(device))) {
      throw new Error(`Expected ${repeatCount} independent Chrome sessions on each measured adapter.`);
    }
    return { id, label, runs: repeats.map(scoreRun) };
  });
}

export function summarizeXSlabCalibration(archive) {
  return checkedCampaign(archive, xSlabCalibrationFormat, scoreXSlabCalibrationRun).map(({ id, label, runs }) => ({
    id, label, runs,
    costs: { probe: summarizeCosts(runs, 'probe'), reference: summarizeCosts(runs, 'reference') },
    gpu: summarizePicks(runs, 'gpu'),
    wall: summarizePicks(runs, 'wall'),
  }));
}

export function summarizeXSlabReuse(archive) {
  return checkedCampaign(archive, xSlabReuseFormat, scoreXSlabReuseRun).map(({ id, label, runs }) => ({
    id, label, runs,
    setupMs: median(runs.map(run => run.setupMs)),
    firstUseMs: median(runs.map(run => run.setupMs + run.first.wall)),
    rebuiltMs: median(runs.map(run => run.rebuilt.wall)),
    cachedMs: median(runs.map(run => run.cached.wall)),
    cachedSamplingMs: median(runs.map(run => run.cached.sampling)),
    cachedCoverageMs: median(runs.map(run => run.cached.coverage)),
    cachedValidationMs: median(runs.map(run => run.cached.validation)),
    savedMs: median(runs.map(run => run.savedMs)),
    reductionPercent: median(runs.map(run => run.reductionPercent)),
  }));
}

export function summarizeXSlabSnapshot(archive) {
  return checkedCampaign(archive, xSlabSnapshotFormat, scoreXSlabSnapshotRun).map(({ id, label, runs }) => ({
    id, label, runs,
    snapshotBytes: xSlabFieldBytes,
    hostUploadBytesPerProbe: xSlabFieldBytes * xSlabRestoresPerProbe,
    snapshotSetupMs: median(runs.map(run => run.snapshotSetupMs)),
    hostMs: median(runs.map(run => run.host.wall)),
    snapshotMs: median(runs.map(run => run.snapshot.wall)),
    hostSamplingMs: median(runs.map(run => run.host.sampling)),
    snapshotSamplingMs: median(runs.map(run => run.snapshot.sampling)),
    savedMs: median(runs.map(run => run.savedMs)),
    reductionPercent: median(runs.map(run => run.reductionPercent)),
  }));
}

export function summarizeXSlabSnapshotBudget(archive) {
  const startingStep = archive?.campaign?.starting_step ?? 120;
  const score = run => scoreXSlabSnapshotBudgetRun(run, startingStep);
  return checkedCampaign(archive, xSlabSnapshotBudgetFormat, score, false).map(({ id, label, runs }) => ({
    id, label, runs,
    snapshotSetupMs: median(runs.map(run => run.snapshotSetupMs)),
    referenceMs: median(runs.map(run => run.reference.wall)),
    longerVsHostMs: median(runs.map(run => run.probes.longer.costs.wall - run.probes.host.costs.wall)),
    probes: Object.fromEntries(['host', 'snapshot', 'longer'].map(phase => {
      const probes = runs.map(run => run.probes[phase]);
      return [phase, {
        requestMs: median(probes.map(probe => probe.costs.wall)),
        gpu: summarizePicks(probes, 'gpu'),
        wall: summarizePicks(probes, 'wall'),
      }];
    })),
  }));
}

export function summarizeXSlabGrowthStages(archive) {
  const { stages } = archive ?? {};
  if (archive?.format !== 'pattern-engine-halite-beryl-x-slab-growth-stages' ||
      archive.schema_version !== 1 || !Array.isArray(stages) || stages.length !== xSlabSnapshotBudgetSteps.length ||
      stages.some((stage, index) => stage?.campaign?.starting_step !== xSlabSnapshotBudgetSteps[index] ||
        stage.environment?.wasm_sha256 !== stages[0]?.environment?.wasm_sha256)) {
    throw new Error('Expected the three growth stages measured with the same Wasm build.');
  }
  return stages.map(stage => {
    const devices = summarizeXSlabSnapshotBudget(stage);
    if (devices.length !== 2) throw new Error('Both GPUs must be measured at each growth stage.');
    return { startingStep: stage.campaign.starting_step, devices };
  });
}

export function summarizeXSlabPreparation(archive) {
  return checkedCampaign(archive, xSlabPreparationFormat, scoreXSlabPreparationRun).map(({ id, label, runs }) => ({
    id, label, runs,
    savedMs: median(runs.map(({ scalar, gpu }) => scalar.setupMs - gpu.setupMs)),
    reductionPercent: median(runs.map(({ scalar, gpu }) => 100 * (1 - gpu.setupMs / scalar.setupMs))),
    preparations: Object.fromEntries(['scalar', 'gpu'].map(method => {
      const examples = runs.map(run => run[method]);
      const timingKeys = ['setupMs', 'snapshotSetupMs', 'readbackMs', 'fieldMs', 'referenceMs', 'probeMs'];
      return [method, {
        ...Object.fromEntries(timingKeys.map(key => [key, median(examples.map(example => example[key]))])),
        gpu: summarizePicks(examples, 'gpu'),
        wall: summarizePicks(examples, 'wall'),
      }];
    })),
  }));
}

export function summarizeXSlabGpuReuse(archive) {
  return checkedCampaign(archive, xSlabGpuReuseFormat, scoreXSlabGpuReuseRun).map(({ id, label, runs }) => ({
    id, label, runs,
    setupMs: median(runs.map(run => run.setupMs)),
    retainedCpuBytes: runs[0].retainedCpuBytes,
    retainedGpuBytes: runs[0].retainedGpuBytes,
    cumulative: runs[0].cumulative.map(({ request }, index) => {
      const comparisons = runs.map(run => run.cumulative[index]);
      const timingKeys = ['cachedTotalMs', 'rebuiltTotalMs', 'savedMs', 'reductionPercent'];
      return {
        request,
        ...Object.fromEntries(timingKeys.map(key => [key, median(comparisons.map(point => point[key]))])),
        faster: comparisons.filter(point => point.savedMs > 0).length,
      };
    }),
  }));
}

export function summarizeXSlabStageReuse(archive) {
  return checkedCampaign(archive, xSlabStageReuseFormat, scoreXSlabStageReuseRun).map(({ id, label, runs }) => ({
    id, label,
    patterns: Object.fromEntries(['alternating', 'bursts'].map(pattern => {
      const pairs = runs.map(run => run[pattern]);
      const savings = pairs.map(pair => pair.savedMs);
      const summarizePolicy = policy => ({
        wallMs: median(pairs.map(pair => pair[policy].wallMs)),
        hits: pairs[0][policy].hits,
        peakCpuBytes: pairs[0][policy].peakCpuBytes,
        peakGpuBytes: pairs[0][policy].peakGpuBytes,
      });
      return [pattern, {
        one: summarizePolicy('one'),
        two: summarizePolicy('two'),
        savedMs: median(savings),
        savingsRangeMs: [Math.min(...savings), Math.max(...savings)],
        reductionPercent: median(pairs.map(pair => pair.reductionPercent)),
        faster: pairs.filter(pair => pair.savedMs > 0).length,
      }];
    })),
  }));
}

export function summarizeXSlabSnapshotLimit(archive) {
  return checkedCampaign(archive, xSlabSnapshotLimitFormat, scoreXSlabSnapshotLimitRun).map(({ id, label, runs }) => ({
    id, label,
    patterns: Object.fromEntries(['alternating', 'bursts'].map(pattern => {
      const pairs = runs.map(run => run[pattern]);
      const policies = Object.fromEntries(['one', 'two', 'shared'].map(policy => {
        const measured = pairs.map(pair => pair[policy]);
        const first = measured[0];
        return [policy, {
          wallMs: median(measured.map(trace => trace.wallMs)),
          builds: first.requests.length - first.hits,
          uploads: first.requests.filter(request => !request.snapshotHit).length,
          peakCpuBytes: first.peakCpuBytes,
          peakGpuBytes: first.peakGpuBytes,
        }];
      }));
      const savedVsOne = pairs.map(({ one, shared }) => one.wallMs - shared.wallMs);
      const addedVsTwo = pairs.map(({ two, shared }) => shared.wallMs - two.wallMs);
      return [pattern, {
        policies,
        savedVsOneMs: median(savedVsOne),
        addedVsTwoMs: median(addedVsTwo),
        fasterThanOne: savedVsOne.filter(ms => ms > 0).length,
        fasterThanTwo: addedVsTwo.filter(ms => ms < 0).length,
        revisitUploadMs: median(pairs.map(({ shared }) =>
          median(shared.requests.filter(request => request.hit && !request.snapshotHit).map(request => request.uploadMs)))),
      }];
    })),
  }));
}

export function summarizeXSlabRenderOverlap(archive) {
  return checkedCampaign(archive, xSlabRenderOverlapFormat, scoreXSlabRenderOverlapRun).map(({ id, label, runs }) => {
    if (new Set(runs.map(run => run.fieldHash)).size !== 1) throw new Error('The rendered chamber changed between sessions.');
    return {
      id, label,
      renderOnlyP95Ms: median(runs.map(run => run.renderOnly.p95Ms)),
      renderOnlyFps: median(runs.map(run => run.renderOnly.framesPerSecond)),
      patterns: Object.fromEntries(['alternating', 'bursts'].map(pattern => {
        const requestP95 = trace =>
          nearestRank(trace.requests.map(request => request.wallMs).sort((a, b) => a - b), 0.95);
        const policies = Object.fromEntries(['shared', 'two'].map(id => {
          const pairs = runs.map(run => run.patterns[pattern][id]);
          const added = pairs.map(({ concurrent, control }) => concurrent.wallMs - control.wallMs);
          return [id, {
            controlMs: median(pairs.map(({ control }) => control.wallMs)),
            concurrentMs: median(pairs.map(({ concurrent }) => concurrent.wallMs)),
            addedMs: median(added),
            addedRangeMs: [Math.min(...added), Math.max(...added)],
            controlRequestP95Ms: median(pairs.map(({ control }) => requestP95(control))),
            concurrentRequestP95Ms: median(pairs.map(({ concurrent }) => requestP95(concurrent))),
            frameP95Ms: median(pairs.map(({ concurrent }) => concurrent.frameStats.p95Ms)),
            fps: median(pairs.map(({ concurrent }) => concurrent.frameStats.framesPerSecond)),
          }];
        }));
        const sharedMinusTwoMs = median(runs.map(({ patterns }) =>
          patterns[pattern].shared.concurrent.wallMs - patterns[pattern].two.concurrent.wallMs));
        return [pattern, { policies, sharedMinusTwoMs }];
      })),
    };
  });
}

export function summarizeXSlabSubmissionSize(archive) {
  return summarizeSubmissionCampaign(archive, false);
}

export function summarizeXSlabSubmissionSweep(archive) {
  return summarizeSubmissionCampaign(archive, true);
}

function summarizeSubmissionCampaign(archive, includeMidpoint) {
  const format = includeMidpoint ? xSlabSubmissionSweepFormat : xSlabSubmissionSizeFormat;
  const sizes = includeMidpoint ? [24, 12, 6] : [24, 6];
  const repeatCount = includeMidpoint ? submissionSweepOrders.length : 4;
  const campaign = checkedCampaign(archive, format,
    run => scoreXSlabSubmissionSizeRun(run, includeMidpoint), true, repeatCount);
  return campaign.map(({ id, label, runs }) => {
    if (new Set(runs.map(run => run.fieldHash)).size !== 1) throw new Error('The rendered chamber changed between sessions.');
    const traceMetrics = trace => ({
      wallMs: trace.wallMs,
      frameP95Ms: trace.frameStats.p95Ms,
      fps: trace.frameStats.framesPerSecond,
    });
    const entries = sizes.map(steps => {
      const measured = runs.map(run => traceMetrics(run.traces[steps]));
      return [steps, Object.fromEntries(Object.keys(measured[0]).map(metric =>
        [metric, median(measured.map(trace => trace[metric]))]))];
    });
    function compare(steps, reference) {
      const differences = runs.map(({ traces }) => {
        const actual = traceMetrics(traces[steps]);
        const baseline = traceMetrics(traces[reference]);
        return Object.fromEntries(Object.keys(actual).map(metric => [metric, actual[metric] - baseline[metric]]));
      });
      return {
        paired: Object.fromEntries(Object.keys(differences[0]).map(metric =>
          [metric, median(differences.map(change => change[metric]))])),
        differences,
      };
    }
    const comparisons = includeMidpoint
      ? { comparisons: { '12-vs-24': compare(12, 24), '6-vs-24': compare(6, 24), '12-vs-6': compare(12, 6) } }
      : compare(6, 24);
    return {
      id, label,
      renderOnlyP95Ms: median(runs.map(({ renderOnly }) => renderOnly.p95Ms)),
      renderOnlyFps: median(runs.map(({ renderOnly }) => renderOnly.framesPerSecond)),
      submissions: Object.fromEntries(entries),
      ...comparisons,
    };
  });
}

function summarizeSliceSessions(sessions) {
  const counts = ['planned', 'completed', 'undelivered', 'superseded', 'awaitingSubmission', 'awaitingCompletion'];
  const timings = ['inputP95Ms', 'scheduledP95Ms', 'deliveryP95Ms', 'submissionP95Ms', 'completionP95Ms'];
  return {
    ...Object.fromEntries(counts.map(key => [key, sessions.reduce((total, session) => total + session[key], 0)])),
    ...Object.fromEntries(timings.map(key => {
      const values = sessions.map(session => session[key]).filter(Number.isFinite);
      return [key, values.length ? median(values) : null];
    })),
  };
}

export function summarizeXSlabSliceResponse(archive) {
  const campaign = checkedCampaign(archive, xSlabSliceResponseFormat, scoreXSlabSliceResponseRun,
    true, submissionSweepOrders.length);
  return campaign.map(({ id, label, runs }) => {
    checkSliceFields(runs);
    return { id, label, ...summarizeSliceSchedules(runs) };
  });
}

export function summarizeXSlabSliceCadence(archive) {
  const campaign = checkedCampaign(archive, xSlabSliceCadenceFormat, scoreXSlabSliceCadenceRun,
    true, submissionSweepOrders.length);
  return campaign.map(({ id, label, runs }) => {
    checkSliceFields(runs);
    const cadences = Object.fromEntries([12, 32].map(interval =>
      [interval, summarizeSliceSchedules(runs.map(run => ({ traces: run.traces, ...run.cadences[interval] })))]));
    return { id, label, cadences };
  });
}

function checkSliceFields(runs) {
  if (new Set(runs.map(run => run.fieldHash)).size !== 1) throw new Error('The rendered chamber changed between sessions.');
}

function summarizeSliceSchedules(runs) {
  const sizes = [24, 12, 6];
  const submissions = Object.fromEntries(sizes.map(steps => [steps, {
    wallMs: median(runs.map(run => run.traces[steps].wallMs)),
    frameP95Ms: median(runs.map(run => run.traces[steps].frameStats.p95Ms)),
    fps: median(runs.map(run => run.traces[steps].frameStats.framesPerSecond)),
    cold: summarizeSliceSessions(runs.map(run => run.slices[steps].cold)),
    cached: summarizeSliceSessions(runs.map(run => run.slices[steps].cached)),
    matchedCached: summarizeSliceSessions(runs.map(run => run.slices[steps].matchedCached)),
  }]));
  function compare(steps, reference) {
    const differences = runs.map(({ traces, slices }) => {
      const actual = slices[steps].matchedCached;
      const baseline = slices[reference].matchedCached;
      return {
        matchedInputs: actual.completed,
        inputP95Ms: actual.completed ? actual.inputP95Ms - baseline.inputP95Ms : null,
        scheduledP95Ms: actual.completed ? actual.scheduledP95Ms - baseline.scheduledP95Ms : null,
        wallMs: traces[steps].wallMs - traces[reference].wallMs,
      };
    });
    const paired = Object.fromEntries(['inputP95Ms', 'scheduledP95Ms', 'wallMs'].map(key => {
      const values = differences.map(value => value[key]).filter(Number.isFinite);
      return [key, values.length ? median(values) : null];
    }));
    return { paired, differences };
  }
  return {
    submissions,
    renderOnly: summarizeSliceSessions(runs.map(run => run.controlSlices)),
    comparisons: { '12-vs-24': compare(12, 24), '6-vs-24': compare(6, 24), '12-vs-6': compare(12, 6) },
  };
}
