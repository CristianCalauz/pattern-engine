const directShape = [32, 2, 2];
export const tiledShape = [16, 4, 4];
export const growthBoundaryEdges = Object.freeze([63, 64, 65]);
const volume = ([x, y, z]) => x * y * z;
const tileLanes = volume(tiledShape);
const [width, height, depth] = tiledShape;
const faceLoads = 2 * (width * height + width * depth + height * depth);

function dispatch(grid, shape) {
  const groups = shape.map((span) => Math.ceil(grid / span));
  const total = volume(groups);
  return { shape, groups, total, lanes: total * volume(shape) };
}

export function growthDispatch(grid) {
  const updates = grid ** 3;
  const direct = dispatch(grid, directShape);
  const tiled = dispatch(grid, tiledShape);
  return {
    updates,
    direct: { ...direct, loads: updates * 7 },
    tiled: { ...tiled, loads: tiled.total * (tileLanes + faceLoads) },
  };
}

export function tiledWorkgroupSlice(grid, farCorner, z) {
  const origin = tiledShape.map((span) =>
    farCorner ? (Math.ceil(grid / span) - 1) * span : 0
  );
  const updates = volume(
    tiledShape.map((span, axis) => Math.min(span, grid - origin[axis])),
  );
  const cells = [];
  // Match the padded tile coordinates in growth_dispatch.wgsl. Only the
  // interior and the six faces are loaded before the workgroup barrier.
  for (let y = -1; y <= height; y++) {
    for (let x = -1; x <= width; x++) {
      const local = [x, y, z];
      const faces = local.filter((value, axis) =>
        value < 0 || value >= tiledShape[axis]
      ).length;
      if (faces > 1) {
        cells.push({ kind: 'unused' });
        continue;
      }
      const voxel = local.map((value, axis) => origin[axis] + value);
      const sample = voxel.map((value) =>
        Math.min(grid - 1, Math.max(0, value))
      );
      const kind = faces
        ? 'face'
        : voxel.some((value, axis) => value !== sample[axis])
        ? 'overhang'
        : 'update';
      cells.push({ kind, voxel, sample });
    }
  }
  return {
    origin,
    updates,
    lanes: tileLanes,
    faceLoads,
    columns: width + 2,
    cells,
  };
}
