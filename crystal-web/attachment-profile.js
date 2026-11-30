const inset = { left: 40, right: 15, top: 13, bottom: 26 };
const liveColor = '#82d5a8';
const referenceColor = '#eec18a';

export function attachmentLayer(height, layers) {
  return Math.min(
    layers - 1,
    Math.max(0, Math.floor((height + 100) * layers / 200)),
  );
}

export function layerHeight(layer, layers) {
  return Math.round(200 * (layer + 0.5) / layers - 100);
}

export function createAttachmentPlot(canvas, selectLayer) {
  const ctx = canvas.getContext('2d');
  let current;
  let reference;
  let selected;

  function paint() {
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const plotWidth = width - inset.left - inset.right;
    if (plotWidth <= 0 || !height) return;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!current) return;

    const layers = current.length;
    const cellWidth = plotWidth / layers;
    const plotRight = width - inset.right;
    const floor = height - inset.bottom;
    const peakShare = 100 * Math.max(...current, ...(reference ?? [])) /
      layers ** 2;
    const scale = [5, 10, 20, 40, 60, 80, 100].find((limit) =>
      limit >= peakShare
    );
    const x = (layer) => inset.left + (layer + 0.5) * cellWidth;
    const y = (count) =>
      floor - (floor - inset.top) * (100 * count / layers ** 2) / scale;

    ctx.font = '11px system-ui';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const tick of [0, scale / 2, scale]) {
      const row = floor - (floor - inset.top) * tick / scale;
      ctx.fillStyle = '#34463d';
      ctx.fillRect(inset.left, row, plotWidth, 1);
      ctx.fillStyle = '#b1c1b5';
      ctx.fillText(`${tick}%`, inset.left - 6, row);
    }
    ctx.fillStyle = '#b1c1b5';
    ctx.textAlign = 'left';
    ctx.fillText('Bottom', inset.left, height - 11);
    ctx.textAlign = 'center';
    ctx.fillText('Midplane', inset.left + plotWidth / 2, height - 11);
    ctx.textAlign = 'right';
    ctx.fillText('Top', plotRight, height - 11);

    ctx.fillStyle = '#eec18a30';
    ctx.fillRect(
      x(selected) - cellWidth / 2,
      inset.top,
      cellWidth,
      floor - inset.top,
    );
    for (const [layer, count] of current.entries()) {
      ctx.fillStyle = layer === selected ? '#c5f5d7' : liveColor;
      const top = y(count);
      const gap = Math.min(1, 0.18 * cellWidth);
      ctx.fillRect(
        x(layer) - (cellWidth - gap) / 2,
        top,
        cellWidth - gap,
        floor - top,
      );
    }
    if (reference) {
      ctx.strokeStyle = referenceColor;
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (const [layer, count] of reference.entries()) {
        if (layer === 0) ctx.moveTo(x(layer), y(count));
        else ctx.lineTo(x(layer), y(count));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.fillStyle = '#eec18a';
    ctx.fillRect(x(selected) - 0.5, floor, 1, 6);
  }

  function select(index) {
    const target = Math.min(current.length - 1, Math.max(0, index));
    if (target !== selected) selectLayer(target);
  }

  canvas.addEventListener('click', (event) => {
    if (!current) return;
    const rect = canvas.getBoundingClientRect();
    const position = event.clientX - rect.left - canvas.clientLeft;
    const span = canvas.clientWidth - inset.left - inset.right;
    select(Math.floor((position - inset.left) / span * current.length));
  });
  canvas.addEventListener('keydown', (event) => {
    if (!current) return;
    const target = {
      ArrowLeft: selected - 1,
      ArrowRight: selected + 1,
      ArrowDown: selected - 1,
      ArrowUp: selected + 1,
      Home: 0,
      End: current.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    select(target);
  });
  new ResizeObserver(paint).observe(canvas);

  return (counts, pinned, layer) => {
    current = counts;
    reference = pinned;
    selected = layer;
    canvas.tabIndex = counts ? 0 : -1;
    canvas.setAttribute('aria-disabled', String(!counts));
    canvas.setAttribute(
      'aria-valuemax',
      String(counts ? counts.length - 1 : 0),
    );
    canvas.setAttribute('aria-valuenow', String(layer ?? 0));
    paint();
  };
}
