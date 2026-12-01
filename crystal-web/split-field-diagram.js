import { tiledShape } from './growth-workgroups.js';

const axes = ['x', 'y', 'z'];
const palette = {
  interior: { faces: ['#295948', '#477e66', '#1d483c'], edge: '#8ac5a5' },
  x: { faces: ['#a87541', '#e9bf8e', '#946437'], edge: '#f5d0a3' },
  y: { faces: ['#79527d', '#b994bf', '#65466b'], edge: '#e8c0ed' },
  z: { faces: ['#426a7e', '#87b1c9', '#547f98'], edge: '#b9def5' },
};

function isometric([x, y, z]) {
  return [(x - z) * Math.sqrt(3) / 2, (x + z) / 2 - y];
}

export function drawSplitField(canvas, regions, selected) {
  const context = canvas.getContext('2d');
  if (!context) return;
  const { width, height } = canvas;
  context.clearRect(0, 0, width, height);
  const boxes = regions.filter(region => region.voxels > 0).map(region => ({
    ...region,
    origin: region.origin.map((value, axis) => value + (axes[axis] === region.id ? 18 : 0)),
  }));
  const corners = boxes.flatMap(({ origin, size }) =>
    [0, 1].flatMap(x => [0, 1].flatMap(y => [0, 1].map(z =>
      isometric([x, y, z].map((side, axis) => origin[axis] + size[axis] * side))
    )))
  );
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const spanX = Math.max(...xs) - left;
  const spanY = Math.max(...ys) - top;
  const scale = Math.min((width - 48) / spanX, (height - 34) / spanY);
  const insetX = (width - spanX * scale) / 2;
  const insetY = (height - spanY * scale) / 2;
  function project(point) {
    const [x, y] = isometric(point);
    return [insetX + (x - left) * scale, insetY + (y - top) * scale];
  }
  function line(points) {
    context.beginPath();
    context.moveTo(...points[0]);
    for (const point of points.slice(1)) context.lineTo(...point);
  }

  for (const { id, origin, size } of boxes) {
    const color = palette[id];
    context.globalAlpha = selected && selected !== id ? 0.32 : 1;
    for (const axis of [2, 0, 1]) {
      const [u, v] = [0, 1, 2].filter(index => index !== axis);
      const anchor = [...origin];
      anchor[axis] += size[axis];
      const at = (a, b) => {
        const point = [...anchor];
        point[u] += a;
        point[v] += b;
        return project(point);
      };
      line([at(0, 0), at(size[u], 0), at(size[u], size[v]), at(0, size[v])]);
      context.closePath();
      context.fillStyle = color.faces[axis];
      context.fill();
      context.strokeStyle = color.edge;
      context.lineWidth = selected === id ? 2.6 : 1.3;
      context.stroke();

      if (id === 'interior') {
        context.strokeStyle = '#a8dbc236';
        context.lineWidth = 0.9;
        for (let a = tiledShape[u]; a < size[u]; a += tiledShape[u]) {
          line([at(a, 0), at(a, size[v])]);
          context.stroke();
        }
        for (let b = tiledShape[v]; b < size[v]; b += tiledShape[v]) {
          line([at(0, b), at(size[u], b)]);
          context.stroke();
        }
      }
    }
  }
  context.globalAlpha = 1;
}
