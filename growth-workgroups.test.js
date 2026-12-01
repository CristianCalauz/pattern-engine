import {
  growthDispatch,
  splitGrowthDispatch,
  splitGrowthSlice,
  tiledWorkgroupSlice,
} from './crystal-web/growth-workgroups.js';
import boundaryBenchmark from './crystal-web/direct-boundary-data.json' with {
  type: 'json',
};
import radeonBoundaryBenchmark from './crystal-web/direct-boundary-radeon-data.json' with {
  type: 'json',
};

Deno.test('partial workgroups stage the full tile but write only in-bounds voxels', () => {
  const aligned = growthDispatch(64);
  const partial = growthDispatch(65);
  if (
    aligned.direct.lanes !== aligned.updates ||
    aligned.tiled.lanes !== aligned.updates ||
    aligned.tiled.loads / aligned.updates !== 2.125 ||
    partial.updates !== 274625 ||
    partial.direct.total !== 3267 ||
    partial.direct.lanes - partial.updates !== 143551 ||
    partial.direct.loads !== 1922375 ||
    partial.tiled.total !== 1445 ||
    partial.tiled.lanes - partial.updates !== 95295 ||
    partial.tiled.loads !== 786080
  ) {
    throw new Error(
      'Whole-grid counts should include every launched group and tiled load.',
    );
  }
});

Deno.test('the padded workgroup loads its six faces and clamps reads at the far corner', () => {
  const layers = [-1, 0, 1, 2, 3, 4].map((z) =>
    tiledWorkgroupSlice(65, true, z)
  );
  const { origin, updates, cells } = layers[1];
  const padded = layers.flatMap((layer) => layer.cells);
  const kinds = padded.reduce((total, cell) => {
    total[cell.kind]++;
    return total;
  }, { update: 0, overhang: 0, face: 0, unused: 0 });
  const sample = cells.find(({ voxel }) => voxel?.join(',') === '80,64,64');
  if (
    origin.join(',') !== '64,64,64' || updates !== 1 ||
    kinds.update !== 1 || kinds.overhang !== 255 ||
    kinds.face !== 288 || kinds.unused !== 104 ||
    sample?.kind !== 'face' || sample.sample.join(',') !== '64,64,64'
  ) {
    throw new Error(
      'The far-corner tile should stage clamped faces and overhang lanes.',
    );
  }
});

Deno.test('split dispatch counts match the recorded native workgroups and load model', () => {
  for (
    const saved of [
      ...boundaryBenchmark.geometry,
      ...radeonBoundaryBenchmark.geometry,
    ]
  ) {
    const plan = splitGrowthDispatch(saved.grid_edge);
    const { tiled, updates } = growthDispatch(saved.grid_edge);
    if (
      plan.interiorGroups.join() !== saved.interior_groups.join() ||
      plan.regions[0].voxels !== saved.interior_voxels ||
      plan.boundaryVoxels !== saved.boundary_voxels ||
      plan.boundaryGroups !== saved.boundary_groups ||
      plan.loads !== saved.modeled_loads_per_step.split ||
      tiled.loads !== saved.modeled_loads_per_step.tiled ||
      plan.regions.reduce((sum, region) => sum + region.voxels, 0) !== updates
    ) {
      throw new Error(`Unexpected split dispatch at ${saved.grid_edge}³.`);
    }
  }
  const aligned = splitGrowthDispatch(64);
  const partial = splitGrowthDispatch(65);
  if (
    aligned.dispatches !== 1 || partial.dispatches !== 2 ||
    partial.total !== 1122 || partial.lanes !== 274688
  ) {
    throw new Error(
      'Split dispatch should launch groups only for regions with updates.',
    );
  }
});

Deno.test('each axis projects the disjoint slabs in shader packing order', () => {
  for (const edge of [33, 63, 64, 65]) {
    const { regions } = splitGrowthDispatch(edge);
    const [xEnd, yEnd, zEnd] = regions[0].size;
    for (const axis of [0, 1, 2]) {
      const interiorEnd = regions[0].size[axis];
      for (const layer of new Set([0, interiorEnd - 1, edge - 1])) {
        const { horizontal, vertical, regions: rectangles } = splitGrowthSlice(
          regions,
          axis,
          layer,
        );
        const owners = Array(edge * edge).fill('');
        for (const { id, x, y, width, height } of rectangles) {
          for (let row = y; row < y + height; row++) {
            for (let col = x; col < x + width; col++) {
              const index = row * edge + col;
              if (owners[index]) {
                throw new Error('The projected regions overlap.');
              }
              owners[index] = id;
            }
          }
        }
        for (const [index, owner] of owners.entries()) {
          const coords = [0, 0, 0];
          coords[axis] = layer;
          coords[horizontal] = index % edge;
          coords[vertical] = Math.floor(index / edge);
          const [x, y, z] = coords;
          const expected = z >= zEnd
            ? 'z'
            : y >= yEnd
            ? 'y'
            : x >= xEnd
            ? 'x'
            : 'interior';
          if (owner !== expected) {
            throw new Error(
              `Wrong split region at ${coords.join(', ')} on ${edge}³.`,
            );
          }
        }
      }
    }
  }
});
