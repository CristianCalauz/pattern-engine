import {
  growthDispatch,
  tiledWorkgroupSlice,
} from './crystal-web/growth-workgroups.js';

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
