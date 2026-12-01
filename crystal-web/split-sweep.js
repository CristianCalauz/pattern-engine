import { validTiming } from './benchmark-file.js';
import {
  growthDispatch,
  splitGrowthDispatch,
  splitSweepGrids,
  splitSweepOrder,
  splitSweepTileEdges,
} from './growth-workgroups.js';

const paths = ['direct', 'tiled', 'split'];
const nonnegative = (value) => Number.isFinite(value) && value >= 0;

export function splitGpuMedians(grid, plan, limits) {
  if (
    !grid?.coverage_validated ||
    grid.interior_groups?.join() !== plan.interiorGroups.join() ||
    grid.boundary_groups !== plan.boundaryGroups ||
    grid.boundary_voxels !== plan.boundaryVoxels ||
    grid.boundary_workgroup !== '128×1×1' ||
    !nonnegative(grid.split_to_tiled_error) ||
    grid.split_to_tiled_error > limits.field_error ||
    typeof grid.split_matches_tiled_bytes !== 'boolean' ||
    (grid.split_matches_tiled_bytes && grid.split_to_tiled_error !== 0) ||
    (plan.boundaryVoxels === 0 && !grid.split_matches_tiled_bytes) ||
    grid.rows?.length !== paths.length
  ) {
    throw new Error('Expected a validated split field and matching geometry.');
  }
  return grid.rows.map((row, i) => {
    if (
      row.path !== paths[i] || !validTiming(row.gpu_pass_ms) ||
      row.gpu_pass_ms.median <= 0 || !nonnegative(row.max_cpu_error) ||
      row.max_cpu_error > limits.field_error ||
      !nonnegative(row.max_relative_inventory_drift) ||
      row.max_relative_inventory_drift > limits.inventory_drift
    ) {
      throw new Error('Expected validated GPU timing for each dispatch path.');
    }
    return row.gpu_pass_ms.median;
  });
}

function compareGrid(edge, repeats, limits) {
  const split = splitGrowthDispatch(edge);
  const { tiled } = growthDispatch(edge);
  const times = repeats.map(({ grids }) =>
    splitGpuMedians(
      grids.find((grid) => grid.grid_edge === edge),
      split,
      limits,
    )
  );
  const [min, median, max] = times.map(([, tiledMs, splitMs]) =>
    splitMs / tiledMs - 1
  ).sort((a, b) => a - b);
  return {
    edge,
    aligned: split.boundaryVoxels === 0,
    tiledGroups: tiled.total,
    splitGroups: split.total,
    loadChange: split.loads / tiled.loads - 1,
    timeChange: { min, median, max },
    fastest: paths.find((_, i) =>
      times.every((run) => run.every((ms, other) => i === other || run[i] < ms))
    ),
  };
}

export function compareSplitSweep(archive) {
  const { adapters, validation_limits: limits } = archive;
  if (
    archive.format !== 'pattern-engine-browser-split-sweep' ||
    archive.schema_version !== 1 || adapters?.length !== 2 ||
    !nonnegative(limits?.field_error) || !nonnegative(limits?.inventory_drift)
  ) {
    throw new Error('Invalid split sweep archive.');
  }
  return adapters.map(({ id, label, repeats }) => {
    if (
      repeats?.length !== 3 ||
      ![1, 2, 3].every((repeat) =>
        repeats.find((run) => run.repeat === repeat)?.grids?.map((grid) =>
          grid.grid_edge
        ).join() === splitSweepOrder(repeat).join()
      )
    ) {
      throw new Error('Expected three matched repeats of the sweep.');
    }
    const families = splitSweepTileEdges.map((tileEdge) => ({
      tileEdge,
      rows: splitSweepGrids(tileEdge).map((edge) =>
        compareGrid(edge, repeats, limits)
      ),
    }));
    return { id, label, families };
  });
}
