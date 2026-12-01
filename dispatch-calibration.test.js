import {
  calibrateDispatch,
  calibrationEdges,
  heldOutEdges,
  heldOutOrder,
  marginHeldOutEdges,
  minimumProbeLead,
  predictedDispatch,
  sizeCalibrationCutoff,
  sizeCalibrationEdges,
  sizeHeldOutEdges,
  summarizeDispatchCalibration,
} from './crystal-web/dispatch-calibration.js';
import {
  splitGrowthDispatch,
  splitSweepGrids,
  splitSweepTileEdges,
} from './crystal-web/growth-workgroups.js';

function grid(grid_edge, times) {
  const plan = splitGrowthDispatch(grid_edge);
  return {
    grid_edge,
    coverage_validated: true,
    interior_groups: plan.interiorGroups,
    boundary_groups: plan.boundaryGroups,
    boundary_voxels: plan.boundaryVoxels,
    boundary_workgroup: '128×1×1',
    split_to_tiled_error: 0,
    split_matches_tiled_bytes: true,
    rows: ['direct', 'tiled', 'split'].map((path, i) => {
      const ms = times[i];
      return {
        path,
        gpu_pass_ms: { min: ms, median: ms, max: ms },
        max_cpu_error: 0,
        max_relative_inventory_drift: 0,
      };
    }),
  };
}

function fixture(mode = 'alignment') {
  const sizeAware = mode !== 'alignment';
  const usesMargin = mode === 'margin';
  const edges = usesMargin
    ? marginHeldOutEdges
    : sizeAware
    ? sizeHeldOutEdges
    : heldOutEdges;
  const repeats = [1, 2, 3].map((repeat) => {
    const probes = [
      grid(65, [2, 3, 1]),
      sizeAware ? grid(33, [1, 2, 3]) : grid(64, [1, 2, 0.75]),
    ].map((
      row,
      i,
    ) => ({
      ...row,
      probe_wall_ms: (i + 1) * 120,
      preparation_ms: { tiled: 5, boundary: 6 },
    }));
    const held_out = heldOutOrder(repeat, edges).map((edge) => {
      if (sizeAware) {
        const small = edge < 49;
        return {
          ...grid(edge, small ? [1, 2, 3] : [3, 2, 1]),
          predictions: {
            one_probe: 'split',
            two_probe: small ? 'direct' : 'split',
            ...(usesMargin && { margin_probe: small ? 'direct' : 'split' }),
          },
        };
      }
      const isAligned = edge % 16 === 0;
      return {
        ...grid(edge, isAligned ? [1, 2, 0.9] : [3, 2, 1]),
        predictions: isAligned
          ? { one_probe: 'tiled', two_probe: 'direct' }
          : { one_probe: 'split', two_probe: 'split' },
      };
    });
    return { repeat, probes, held_out };
  });
  return {
    format: usesMargin
      ? 'pattern-engine-margin-dispatch-calibration'
      : sizeAware
      ? 'pattern-engine-size-dispatch-calibration'
      : 'pattern-engine-chamber-dispatch-calibration',
    schema_version: 1,
    timing: { calibration_samples: 3, held_out_samples: 11 },
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    adapters: [
      { id: 'geforce', label: 'GeForce', repeats },
      { id: 'radeon', label: 'Radeon', repeats: structuredClone(repeats) },
    ],
  };
}

Deno.test('calibration selects from its probes and treats aligned split as tiled', () => {
  const choice = calibrateDispatch(fixture().adapters[0].repeats[0].probes);
  const aligned = predictedDispatch(choice, 32);
  const partial = predictedDispatch(choice, 33);
  if (
    aligned.one_probe !== 'tiled' || aligned.two_probe !== 'direct' ||
    partial.one_probe !== 'split' || partial.two_probe !== 'split'
  ) {
    throw new Error(
      'Expected the aligned policy to exclude the duplicate split dispatch.',
    );
  }
  const prior = new Set([
    ...splitSweepTileEdges.flatMap(splitSweepGrids),
    ...calibrationEdges,
  ]);
  if (heldOutEdges.some((edge) => prior.has(edge))) {
    throw new Error(
      'The evaluation reuses a grid from calibration or the previous sweep.',
    );
  }
});

Deno.test('size calibration uses the nearer probe and counts its independent cost', () => {
  const archive = fixture('size');
  const choice = calibrateDispatch(archive.adapters[0].repeats[0].probes);
  const small = predictedDispatch(choice, 48, 'size');
  const midpoint = predictedDispatch(choice, sizeCalibrationCutoff, 'size');
  const [{ summary, secondProbeMs }] = summarizeDispatchCalibration(archive);
  if (
    small.one_probe !== 'tiled' || small.two_probe !== 'direct' ||
    midpoint.one_probe !== 'split' || midpoint.two_probe !== 'split' ||
    summary.one_probe.hits !== 9 || summary.one_probe.worst !== 2 ||
    summary.two_probe.hits !== 27 || summary.two_probe.worst !== 0 ||
    secondProbeMs.median !== 240 || summary.two_probe.wallMs.median !== 360
  ) {
    throw new Error(
      'The size rule, held-out score, or added probe cost was incorrect.',
    );
  }
  const prior = new Set([
    ...splitSweepTileEdges.flatMap(splitSweepGrids),
    ...calibrationEdges,
    ...heldOutEdges,
    ...sizeCalibrationEdges,
  ]);
  if (sizeHeldOutEdges.some((edge) => prior.has(edge))) {
    throw new Error(
      'The size calibration evaluation overlaps previously measured grids.',
    );
  }
});

Deno.test('margin calibration keeps the 65³ choice until the small probe leads by at least 5%', () => {
  const first = grid(65, [1, 2, 3]);
  const weak = calibrateDispatch([first, grid(33, [20, 19.8, 22])]);
  const threshold = calibrateDispatch([first, grid(33, [20, 19, 22])]);
  const below = predictedDispatch(weak, 38, 'margin');
  const at = predictedDispatch(threshold, 38, 'margin');
  if (
    !(weak.secondaryLead < minimumProbeLead) ||
    threshold.secondaryLead !== minimumProbeLead ||
    below.one_probe !== 'direct' || below.two_probe !== 'tiled' ||
    below.margin_probe !== 'direct' ||
    at.margin_probe !== 'tiled' ||
    predictedDispatch(threshold, sizeCalibrationCutoff, 'margin')
        .margin_probe !== 'direct'
  ) {
    throw new Error(
      'The lead threshold or size cutoff accepted the wrong dispatch.',
    );
  }
});

Deno.test('margin reports retain all three scores and use fresh held-out sizes', () => {
  const [{ summary, secondaryLead, passedMargin }] =
    summarizeDispatchCalibration(fixture('margin'));
  if (
    summary.one_probe.hits !== 9 || summary.margin_probe.hits !== 27 ||
    summary.margin_probe.worst !== 0 ||
    summary.margin_probe.wallMs.median !== summary.two_probe.wallMs.median ||
    secondaryLead.median !== 2 / 3 || passedMargin !== 3
  ) {
    throw new Error('The margin report lost a score, probe cost, or lead.');
  }
  const prior = new Set([
    12,
    ...splitSweepTileEdges.flatMap(splitSweepGrids),
    ...calibrationEdges,
    ...heldOutEdges,
    ...sizeCalibrationEdges,
    ...sizeHeldOutEdges,
  ]);
  if (marginHeldOutEdges.some((edge) => prior.has(edge))) {
    throw new Error(
      'The margin evaluation overlaps previously measured grids.',
    );
  }
});

Deno.test('held-out scoring preserves probe cost and rejects predictions fitted to its results', () => {
  const archive = fixture();
  const [{ summary }] = summarizeDispatchCalibration(archive);
  if (
    summary.one_probe.hits !== 21 || summary.one_probe.total !== 27 ||
    summary.one_probe.worst !== 1 || summary.one_probe.wallMs.median !== 120 ||
    summary.two_probe.hits !== 27 || summary.two_probe.worst !== 0 ||
    summary.two_probe.wallMs.median !== 360
  ) {
    throw new Error(
      'Unexpected accuracy, excess GPU time, or calibration cost.',
    );
  }
  const row = archive.adapters[0].repeats[0].held_out[0];
  row.predictions.one_probe = 'direct';
  let error;
  try {
    summarizeDispatchCalibration(archive);
  } catch (failure) {
    error = failure.message;
  }
  if (!error?.includes('disagrees with its calibration')) {
    throw new Error(
      'Expected a prediction unsupported by the probes to be rejected.',
    );
  }
});
