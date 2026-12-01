import {
  splitGrowthDispatch,
  splitSweepOrder,
} from './crystal-web/growth-workgroups.js';
import { compareSplitSweep } from './crystal-web/split-sweep.js';

function fixture() {
  const repeats = [1, 2, 3].map((repeat) => ({
    repeat,
    grids: splitSweepOrder(repeat).map((grid_edge) => {
      const geometry = splitGrowthDispatch(grid_edge);
      const times = grid_edge === 65
        ? [[10, 1, 0.5], [10, 4, 7], [10, 8, 6]][repeat - 1]
        : [3, 2, 2];
      return {
        grid_edge,
        coverage_validated: true,
        interior_groups: geometry.interiorGroups,
        boundary_groups: geometry.boundaryGroups,
        boundary_voxels: geometry.boundaryVoxels,
        boundary_workgroup: '128×1×1',
        split_to_tiled_error: 0,
        split_matches_tiled_bytes: true,
        rows: ['direct', 'tiled', 'split'].map((path, index) => {
          const ms = times[index];
          return {
            path,
            gpu_pass_ms: { min: ms, median: ms, max: ms },
            max_cpu_error: 0,
            max_relative_inventory_drift: 0,
          };
        }),
      };
    }),
  }));
  return {
    format: 'pattern-engine-browser-split-sweep',
    schema_version: 1,
    validation_limits: { field_error: 2e-4, inventory_drift: 2e-6 },
    adapters: [
      { id: 'geforce', label: 'GeForce', repeats },
      { id: 'radeon', label: 'Radeon', repeats: structuredClone(repeats) },
    ],
  };
}

Deno.test('split sweep ratios pair each grid within the same session', () => {
  const [adapter] = compareSplitSweep(fixture());
  const { rows } = adapter.families.find(({ tileEdge }) => tileEdge === 64);
  const aligned = rows.find(({ edge }) => edge === 64);
  const partial = rows.find(({ edge }) => edge === 65);
  if (
    partial.timeChange.min !== -0.5 || partial.timeChange.median !== -0.25 ||
    partial.timeChange.max !== 0.75 || partial.fastest ||
    partial.loadChange >= 0 || partial.splitGroups !== 1122 ||
    !aligned.aligned || aligned.loadChange !== 0 ||
    aligned.timeChange.median !== 0
  ) {
    throw new Error(
      'Expected paired changes, an aligned control, and a mixed winner.',
    );
  }
});

Deno.test('split sweep rotates the families and rejects missing runs or coverage', () => {
  if (
    [1, 2, 3].map((repeat) => splitSweepOrder(repeat)[0]).join() !== '47,65,88'
  ) {
    throw new Error('Expected three distinct starting grids.');
  }
  for (
    const [damage, reason] of [
      [(data) => data.adapters[0].repeats[0].grids.pop(), 'matched repeats'],
      [
        (data) =>
          data.adapters[0].repeats[0].grids[0].coverage_validated = false,
        'validated split field',
      ],
    ]
  ) {
    const data = fixture();
    damage(data);
    let message;
    try {
      compareSplitSweep(data);
    } catch (error) {
      message = error.message;
    }
    if (!message?.includes(reason)) {
      throw new Error(`Expected invalid evidence to be rejected as ${reason}.`);
    }
  }
});
