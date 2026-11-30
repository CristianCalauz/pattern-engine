export const sceneWidthLimit = 1050;

// The lab caps the scene at 1,050 px wide and keeps it landscape. The live
// chart has a 1,320 px page width limit, a 244 px CSS height, and at most 2× DPR.
const sceneLimit = [sceneWidthLimit, sceneWidthLimit];
const chartLimit = [2640, 488];

export function savedRenderSizes({ view, chart }) {
  const fits = (size, limit) =>
    Array.isArray(size) && size.length === 2 &&
    size.every((part, i) =>
      Number.isSafeInteger(part) && part > 0 && part <= limit[i]
    );
  if (
    !fits(view.viewport_px, sceneLimit) ||
    (chart.viewport_px !== null && !fits(chart.viewport_px, chartLimit))
  ) return null;
  return { canvas: view.viewport_px, chart: chart.viewport_px };
}

export function fitRenderBox(
  [availableWidth, availableHeight],
  [width, height],
) {
  const scale = Math.min(availableWidth / width, availableHeight / height);
  const displayWidth = width * scale;
  const displayHeight = height * scale;
  return {
    left: (availableWidth - displayWidth) / 2,
    top: (availableHeight - displayHeight) / 2,
    width: displayWidth,
    height: displayHeight,
  };
}
