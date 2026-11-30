import { fitRenderBox, savedRenderSizes } from './crystal-web/render-sizing.js';

function report(canvas, chart) {
  return { view: { viewport_px: canvas }, chart: { viewport_px: chart } };
}

Deno.test('saved render sizes preserve exact capture dimensions and allow a canvas-only capture', () => {
  const both = savedRenderSizes(report([833, 468], [815, 242]));
  const canvasOnly = savedRenderSizes(report([833, 468], null));
  if (
    JSON.stringify(both) !== '{"canvas":[833,468],"chart":[815,242]}' ||
    JSON.stringify(canvasOnly) !== '{"canvas":[833,468],"chart":null}'
  ) {
    throw new Error('Saved canvas or chart dimensions were changed');
  }
});

Deno.test('saved render sizes reject allocations outside the lab’s render bounds', () => {
  for (
    const candidate of [
      report([1051, 468], null),
      report([833, 8192], null),
      report([833, 468], [2700, 242]),
      report([833, 468], [815, 489]),
      report([0, 468], null),
      report([833, 468], [815, 0.5]),
    ]
  ) {
    if (savedRenderSizes(candidate) !== null) {
      throw new Error('Unsafe render dimensions accepted');
    }
  }
});

Deno.test('render fitting centers the original aspect ratio in a responsive box', () => {
  const narrow = fitRenderBox([320, 240], [800, 400]);
  const wide = fitRenderBox([900, 200], [600, 400]);
  const hidden = fitRenderBox([0, 0], [600, 400]);
  if (
    narrow.left !== 0 || narrow.top !== 40 || narrow.width !== 320 ||
    narrow.height !== 160 ||
    wide.left !== 300 || wide.top !== 0 || wide.width !== 300 ||
    wide.height !== 200 ||
    hidden.width !== 0 || hidden.height !== 0
  ) {
    throw new Error('Incorrect responsive canvas fit');
  }
});
