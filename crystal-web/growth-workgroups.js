const directShape = [32, 2, 2];
export const tiledShape = [16, 4, 4];
export const growthBoundaryEdges = Object.freeze([63, 64, 65]);
export const fixedXSlabEdge = 104;
export const fixedXSlabWidths = Object.freeze([8, 24]);
export const fixedXSlabSweepWidths = Object.freeze([...fixedXSlabWidths, 40]);
export const fixedXSlabStartSteps = Object.freeze([0, 96, 120]);
export const splitSweepTileEdges = Object.freeze([48, 64, 80]);
const volume = ([x, y, z]) => x * y * z;
const tileLanes = volume(tiledShape);
const [width, height, depth] = tiledShape;
const faceLoads = 2 * (width * height + width * depth + height * depth);
const tiledLoads = tileLanes + faceLoads;
const directLoads = 7;
const boundaryLanes = 128;

export function splitSweepGrids(tileEdge) {
  return [-1, 0, 1, 4, 8].map((offset) => tileEdge + offset);
}

export function splitSweepOrder(repeat) {
  const order = (values, start) =>
    values.slice(start).concat(values.slice(0, start));
  const offset = repeat - 1;
  return order(splitSweepTileEdges, offset).flatMap((edge) =>
    order(splitSweepGrids(edge), offset * 2)
  );
}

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
    direct: { ...direct, loads: updates * directLoads },
    tiled: { ...tiled, loads: tiled.total * tiledLoads },
  };
}

export function splitGrowthDispatch(grid, reservedXTiles = 0) {
  const interiorGroups = tiledShape.map((span) => Math.floor(grid / span));
  interiorGroups[0] -= reservedXTiles;
  const [x, y, z] = interiorGroups.map((count, axis) =>
    count * tiledShape[axis]
  );
  // Match the disjoint slabs in chamber_boundary.wgsl, in packing order.
  const regions = [
    { id: 'interior', origin: [0, 0, 0], size: [x, y, z] },
    { id: 'z', origin: [0, 0, z], size: [grid, grid, grid - z] },
    { id: 'y', origin: [0, y, 0], size: [grid, grid - y, z] },
    { id: 'x', origin: [x, 0, 0], size: [grid - x, y, z] },
  ].map((region) => ({ ...region, voxels: volume(region.size) }));
  const tiles = volume(interiorGroups);
  const interiorVoxels = regions[0].voxels;
  const boundaryVoxels = grid ** 3 - interiorVoxels;
  const boundaryGroups = Math.ceil(boundaryVoxels / boundaryLanes);
  return {
    interiorGroups,
    boundaryGroups,
    boundaryVoxels,
    regions,
    dispatches: Number(tiles > 0) + Number(boundaryGroups > 0),
    total: tiles + boundaryGroups,
    lanes: interiorVoxels + boundaryGroups * boundaryLanes,
    loads: tiles * tiledLoads + boundaryVoxels * directLoads,
  };
}

export function splitGrowthSlice(regions, axis, layer) {
  const [horizontal, vertical] = [0, 1, 2].filter((index) => index !== axis);
  return {
    horizontal,
    vertical,
    regions: regions.filter(({ origin, size, voxels }) =>
      voxels > 0 && layer >= origin[axis] && layer < origin[axis] + size[axis]
    ).map(({ id, origin, size }) => ({
      id,
      x: origin[horizontal],
      y: origin[vertical],
      width: size[horizontal],
      height: size[vertical],
    })),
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
