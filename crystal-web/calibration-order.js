import { calibrationSetupTimes } from './calibration-setup.js';
import {
  calibrateDispatch,
  predictedDispatch,
  sizeCalibrationEdges,
} from './dispatch-calibration.js';
import { splitGrowthDispatch } from './growth-workgroups.js';
import { splitGpuMedians } from './split-sweep.js';

export const probeOrderConditions = [
  { id: 'quiet-one', label: 'Queue drained', warmup: 1, previousGrowth: false },
  {
    id: 'growth-one',
    label: 'After 96 growth steps',
    warmup: 1,
    previousGrowth: true,
  },
  {
    id: 'quiet-four',
    label: 'Queue drained',
    warmup: 4,
    previousGrowth: false,
  },
  {
    id: 'growth-four',
    label: 'After 96 growth steps',
    warmup: 4,
    previousGrowth: true,
  },
];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function probeOrderSequence(repeat) {
  // Each condition occupies every position once and follows every other condition once.
  return [0, 1, 3, 2].map((index) =>
    probeOrderConditions[(index + repeat - 1) % 4]
  );
}

export function probeOrderDecision(baseline, probe) {
  const choice = calibrateDispatch([baseline, probe]);
  const { one_probe, margin_probe } = predictedDispatch(
    choice,
    probe.grid_edge,
    'margin',
  );
  return {
    lead: choice.secondaryLead,
    from: one_probe,
    to: margin_probe,
    switched: one_probe !== margin_probe,
  };
}

export function scoreProbeOrderRun(run) {
  const { baseline, blocks, timing, validation_limits: limits } = run;
  const [baselineEdge, probeEdge] = sizeCalibrationEdges;
  if (
    ![1, 2, 3, 4].includes(run.repeat) || !nonnegative(limits?.field_error) ||
    !nonnegative(limits?.inventory_drift) ||
    timing?.steps_per_sample !== 24 || timing.samples !== 3 ||
    timing.previous_growth_steps !== 96 ||
    blocks?.map((block) => block.condition).join() !==
      probeOrderSequence(run.repeat).map(({ id }) => id).join()
  ) {
    throw new Error('Invalid probe-order protocol.');
  }
  calibrationSetupTimes(baseline, { edge: baselineEdge, reused: false });
  splitGpuMedians(baseline, splitGrowthDispatch(baselineEdge), limits);
  if (baseline.sample_count !== 3) {
    throw new Error('Expected three baseline samples.');
  }
  const fingerprint = blocks[0].probes?.[0]?.field_sha256;
  if (typeof fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(fingerprint)) {
    throw new Error('Expected a calibration field fingerprint.');
  }
  return {
    fingerprint,
    blocks: blocks.map(({ condition, probes }) => {
      if (probes?.length !== 2) {
        throw new Error('Expected first and second probes.');
      }
      const results = probes.map((probe) => {
        calibrationSetupTimes(probe, { edge: probeEdge, reused: true });
        splitGpuMedians(probe, splitGrowthDispatch(probeEdge), limits);
        if (probe.field_sha256 !== fingerprint || probe.sample_count !== 3) {
          throw new Error(
            'Every 33³ probe must use the same field bytes and sample count.',
          );
        }
        return probeOrderDecision(baseline, probe);
      });
      return { condition, results };
    }),
  };
}

export function summarizeProbeOrder(archive) {
  if (
    archive.format !== 'pattern-engine-calibration-order' ||
    archive.schema_version !== 1 ||
    archive.adapters?.length !== 2
  ) {
    throw new Error('Invalid calibration order archive.');
  }
  const fingerprints = new Set();
  const adapters = archive.adapters.map(({ id, label, repeats }) => {
    if (repeats?.map((run) => run.repeat).join() !== '1,2,3,4') {
      throw new Error('Expected the four scheduled sessions.');
    }
    const runs = repeats.map(scoreProbeOrderRun);
    const conditions = probeOrderConditions.map((condition) => {
      const pairs = runs.map((run) =>
        run.blocks.find((block) => block.condition === condition.id).results
      );
      const positions = [0, 1].map((position) => {
        const results = pairs.map((pair) => pair[position]);
        const [min, a, b, max] = results.map(({ lead }) => lead).sort((x, y) =>
          x - y
        );
        return {
          min,
          median: (a + b) / 2,
          max,
          switches: results.filter(({ switched }) => switched).length,
        };
      });
      return {
        ...condition,
        positions,
        disagreement: pairs.filter(([a, b]) => a.to !== b.to).length,
      };
    });
    for (const { fingerprint } of runs) fingerprints.add(fingerprint);
    return { id, label, conditions, sessions: runs.length };
  });
  if (fingerprints.size !== 1) {
    throw new Error('The 33³ fixture differs across sessions.');
  }
  return { adapters, fingerprint: [...fingerprints][0] };
}
