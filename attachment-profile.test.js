import {
  attachmentLayer,
  layerHeight,
} from './crystal-web/attachment-profile.js';

Deno.test('every attachment layer has a distinct selectable slider height', () => {
  for (let layer = 0; layer < 64; layer++) {
    const height = layerHeight(layer, 64);
    if (Math.abs(height) > 99 || attachmentLayer(height, 64) !== layer) {
      throw new Error(
        `Layer ${layer} maps to an unusable height of ${height}%`,
      );
    }
  }
});

Deno.test('height maps to the upper layer at voxel boundaries', () => {
  const cases = [[-99, 0], [-26, 23], [-25, 24], [-1, 31], [0, 32], [99, 63]];
  for (const [height, expected] of cases) {
    const layer = attachmentLayer(height, 64);
    if (layer !== expected) {
      throw new Error(
        `${height}% selected layer ${layer}, expected ${expected}`,
      );
    }
  }
});
