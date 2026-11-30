const inset = { left: 47, right: 22, top: 12, bottom: 25 };
const tick = new Intl.NumberFormat('en', { maximumSignificantDigits: 2 });

export function createTransportPlot(canvas) {
  const context = canvas.getContext('2d');
  let interfaces;
  let layer;

  function paint() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const span = width - inset.left - inset.right;
    if (!interfaces || span <= 0 || height <= inset.top + inset.bottom) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);

    const floor = height - inset.bottom;
    const middle = (inset.top + floor) / 2;
    const gap = span / (interfaces.length - 1);
    const peak = Math.max(...interfaces.map(Math.abs));
    const x = (index) => inset.left + index * gap;
    context.fillStyle = '#eec18a30';
    context.fillRect(x(layer) - gap / 2, inset.top, 2 * gap, floor - inset.top);
    context.font = '11px system-ui';
    context.textBaseline = 'middle';
    context.textAlign = 'right';
    for (
      const [y, value] of peak === 0
        ? [[middle, 0]]
        : [[inset.top, peak], [middle, 0], [floor, -peak]]
    ) {
      context.fillStyle = value === 0 ? '#687e70' : '#34463d';
      context.fillRect(inset.left, y, span, 1);
      context.fillStyle = '#b1c1b5';
      context.fillText(tick.format(value), inset.left - 5, y);
    }
    for (const [index, value] of interfaces.entries()) {
      if (value === 0) continue;
      const length = Math.abs(value) * (floor - middle) / peak;
      const bar = Math.max(1, gap - 1);
      context.fillStyle = value > 0 ? '#82d5a8' : '#eec18a';
      context.fillRect(
        x(index) - bar / 2,
        value > 0 ? middle - length : middle,
        bar,
        length,
      );
    }
    context.fillStyle = '#b1c1b5';
    context.textAlign = 'left';
    context.fillText('Bottom wall', inset.left, height - 10);
    context.textAlign = 'right';
    context.fillText('Top wall', inset.left + span, height - 10);
  }

  new ResizeObserver(paint).observe(canvas);
  return (flows, selectedLayer) => {
    interfaces = flows;
    layer = selectedLayer;
    paint();
  };
}
