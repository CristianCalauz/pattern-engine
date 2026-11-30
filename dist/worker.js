import { createScalarStepper, median, runScalar, seedField } from './model.js';

let live;

self.onmessage = ({ data }) => {
  const { type, width, height, preset, id, feed, kill, steps, brush, rounds } = data;
  try {
    if (type === 'benchmark') {
      const start = seedField(width, height, preset.seed, preset.spacing);
      const step = createScalarStepper(width, height);
      const fields = [new Float32Array(start.length), new Float32Array(start.length)];
      const timings = [];
      let result;
      for (let run = 0; run <= rounds; run++) {
        fields[0].set(start);
        const began = performance.now();
        result = runScalar(fields, step, steps, preset.feed, preset.kill);
        const elapsed = performance.now() - began;
        if (run > 0) timings.push(elapsed);
      }
      self.postMessage({ type, id, ms: median(timings), samples: timings, field: result }, [result.buffer]);
      return;
    }

    if (type === 'reset') {
      const start = seedField(width, height, preset.seed, preset.spacing);
      live = { fields: [start, new Float32Array(start.length)], step: createScalarStepper(width, height),
        pixels: new Uint8ClampedArray(width * height * 4), width, height };
    }
    runScalar(live.fields, live.step, steps, feed, kill, brush);
    paint(live);
    const pixels = live.pixels.slice();
    self.postMessage({ type, id, pixels, steps }, [pixels.buffer]);
  } catch (error) {
    self.postMessage({ type: 'error', id, message: error.message });
  }
};

function smooth(low, high, value) {
  const x = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return x * x * (3 - 2 * x);
}

function paint({ fields, pixels, width, height }) {
  const field = fields[0];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const south = ((y + 1) % height) * width;
    for (let x = 0; x < width; x++) {
      const index = row + x;
      const v = field[index * 2 + 1];
      const gx = field[(row + (x + 1) % width) * 2 + 1] - v;
      const gy = field[(south + x) * 2 + 1] - v;
      const light = Math.max(0, (0.8 + (0.6 * gx + 0.7 * gy) * 29) / (Math.hypot(gx * 29, gy * 29, 1) * 1.22));
      const body = smooth(0.075, 0.26, v);
      const hot = smooth(0.24, 0.42, v);
      const sheen = light ** 6 * smooth(0.002, 0.027, Math.hypot(gx, gy));
      const shade = 0.65 + 0.65 * light;
      const i = index * 4;
      pixels[i] = 255 * (((0.036 + body * 0.364) * (1 - hot) + hot * 0.68) * shade + 0.36 * sheen);
      pixels[i + 1] = 255 * (((0.026 + body * 0.204) * (1 - hot) + hot * 0.56) * shade + 0.47 * sheen);
      pixels[i + 2] = 255 * (((0.12 + body * 0.66) * (1 - hot) + hot * 0.99) * shade + 0.86 * sheen);
      pixels[i + 3] = 255;
    }
  }
}
