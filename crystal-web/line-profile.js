const colors = ['#b1e2c1', '#92bce6', '#eec18a'];
const axisColor = '#b1c1b5';
const gridColor = '#34463d';
const left = 51;
const right = 18;
const tickFormat = new Intl.NumberFormat('en', { maximumFractionDigits: 3 });

export function downloadProfile(
  { trial, mineral, sliceY, start, end, values },
) {
  const sampleCount = values.length / 4;
  const documentData = {
    format: 'pattern-engine-line-profile',
    schema_version: 1,
    trial,
    profile: {
      mineral,
      slice_y: sliceY,
      start: { x: start.x, z: start.z },
      end: { x: end.x, z: end.z },
      sample_count: sampleCount,
      difference_convention: 'shared - isolated',
    },
    units: {
      position: 'normalized chamber units',
      distance: 'chamber units',
      concentration: 'dimensionless',
    },
    samples: Array.from({ length: sampleCount }, (_, i) => {
      const [distance, shared, isolated, difference] = values.subarray(
        4 * i,
        4 * (i + 1),
      );
      return { distance, shared, isolated, difference };
    }),
  };
  const data = new Blob([JSON.stringify(documentData, null, 2), '\n'], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(data);
  const link = document.createElement('a');
  link.href = url;
  link.download = `pattern-engine-${trial.preset}-${mineral}-profile.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function axisLimit(value) {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].find((step) => step * power >= value) * power;
}

export function createProfilePlot(canvas, slider, reading) {
  const ctx = canvas.getContext('2d');
  let rows;
  let index = 0;

  function paint() {
    if (!rows || canvas.clientWidth <= left + right || !canvas.clientHeight) {
      return;
    }
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const ratio = Math.min(devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * ratio);
    const pixelHeight = Math.round(height * ratio);
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.font = '11px system-ui';

    const span = width - left - right;
    const length = rows.at(-1)[0];
    const x = (distance) => left + span * distance / length;
    const high = axisLimit(
      Math.max(
        0.05,
        ...rows.map(([, shared, alone]) => Math.max(shared, alone)),
      ),
    );
    const delta = axisLimit(
      Math.max(0.01, ...rows.map((row) => Math.abs(row[3]))),
    );
    const topHeight = Math.round((height - 92) * 0.56);
    const top = { y: 24, height: topHeight, min: 0, max: high };
    const bottom = {
      y: top.y + top.height + 37,
      height: height - topHeight - 92,
      min: -delta,
      max: delta,
    };
    const y = (track, value) =>
      track.y + track.height * (track.max - value) / (track.max - track.min);
    const selected = rows[index];

    function rule(x0, y0, x1, y1, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }

    function drawTrack(track, title, ticks, columns) {
      ctx.textAlign = 'left';
      ctx.fillStyle = axisColor;
      ctx.fillText(title, left, track.y - 9);
      ctx.textAlign = 'right';
      for (const tick of ticks) {
        const line = y(track, tick);
        rule(
          left,
          line,
          width - right,
          line,
          tick === 0 ? '#687d71' : gridColor,
        );
        ctx.fillText(tickFormat.format(tick), left - 7, line + 3);
      }
      rule(
        x(selected[0]),
        track.y,
        x(selected[0]),
        track.y + track.height,
        '#9bac9f',
      );

      for (const column of columns) {
        const color = colors[column - 1];
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.setLineDash(column === 2 ? [5, 4] : []);
        ctx.beginPath();
        for (const [i, row] of rows.entries()) {
          if (i === 0) ctx.moveTo(x(row[0]), y(track, row[column]));
          else ctx.lineTo(x(row[0]), y(track, row[column]));
        }
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x(selected[0]), y(track, selected[column]), 3, 0, 2 * Math.PI);
        ctx.fill();
      }
    }

    drawTrack(top, 'Concentration', [0, high / 2, high], [1, 2]);
    drawTrack(bottom, 'Shared − alone', [-delta, 0, delta], [3]);
    ctx.fillStyle = axisColor;
    ctx.textAlign = 'left';
    ctx.fillText('0', left, height - 17);
    ctx.textAlign = 'right';
    ctx.fillText(tickFormat.format(length), width - right, height - 17);
    ctx.textAlign = 'center';
    ctx.fillText('Distance along the line', left + span / 2, height - 3);
  }

  function select(next) {
    if (!rows) return;
    index = Math.max(0, Math.min(rows.length - 1, next));
    slider.value = String(index);
    const [distance, shared, alone, difference] = rows[index];
    const rounded = difference.toFixed(6);
    const delta = Number(rounded) === 0
      ? '0.000000'
      : `${difference > 0 ? '+' : ''}${rounded}`;
    const position = `${distance.toFixed(3)} chamber units`;
    reading.textContent = `${position} · Shared ${shared.toFixed(6)} · Alone ${
      alone.toFixed(6)
    } · Difference ${delta}`;
    slider.setAttribute('aria-valuetext', reading.textContent);
    paint();
  }

  slider.addEventListener('input', () => select(Number(slider.value)));
  canvas.addEventListener('pointermove', (event) => {
    if (!rows || event.pointerType === 'touch') return;
    const rect = canvas.getBoundingClientRect();
    const fraction = (event.clientX - rect.left - left) /
      (rect.width - left - right);
    const next = Math.max(
      0,
      Math.min(rows.length - 1, Math.round(fraction * (rows.length - 1))),
    );
    if (next !== index) select(next);
  });
  new ResizeObserver(paint).observe(canvas);

  return {
    show(samples) {
      rows = Array.from(
        { length: samples.length / 4 },
        (_, i) => samples.subarray(4 * i, 4 * (i + 1)),
      );
      slider.max = String(rows.length - 1);
      select(Math.floor(rows.length / 2));
    },
    clear() {
      rows = undefined;
    },
  };
}
