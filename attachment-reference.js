export function referenceAttachment(
  voxels,
  [x, y, z],
  edge = 3,
  contributions,
) {
  const clamp = (value) => Math.min(edge - 1, Math.max(0, value));
  const voxel = (x, y, z) => {
    const i = 2 * ((clamp(z) * edge + clamp(y)) * edge + clamp(x));
    return [voxels[i], voxels[i + 1]];
  };
  const [dissolved, solid] = voxel(x, y, z);
  const neighbors = [
    voxel(x - 1, y, z),
    voxel(x + 1, y, z),
    voxel(x, y - 1, z),
    voxel(x, y + 1, z),
    voxel(x, y, z - 1),
    voxel(x, y, z + 1),
  ];
  let flux = 0;
  let support = solid;
  for (const [supply, occupancy] of neighbors) {
    const exchange = (1 - Math.max(solid, occupancy)) * (supply - dissolved);
    flux += exchange;
    contributions?.push(0.15 * exchange);
    support = Math.max(occupancy, support);
  }
  return [dissolved + 0.15 * flux, support, 1 - solid];
}
