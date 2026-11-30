export const presets = {
  labyrinth: { feed: 0.029, kill: 0.057, seed: 137, maturity: 650, spacing: 27 },
  coral: { feed: 0.055, kill: 0.062, seed: 192, maturity: 550, spacing: 33 },
  mitosis: { feed: 0.0367, kill: 0.0649, seed: 253, maturity: 650, spacing: 26 },
};

export function seedField(width, height, seed, spacing = 42) {
  const field = new Float32Array(width * height * 2);
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  for (let i = 0; i < field.length; i += 2) field[i] = 1;
  for (let y = 0; y < height; y += spacing) {
    for (let x = 0; x < width; x += spacing) {
      const cx = x + Math.floor(random() * spacing);
      const cy = y + Math.floor(random() * spacing);
      const radius = 4 + Math.floor(random() * 7);
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > radius * radius) continue;
          const row = (cy + dy + height) % height;
          const col = (cx + dx + width) % width;
          const i = (row * width + col) * 2;
          field[i] = 0.5 + random() * 0.035;
          field[i + 1] = 0.25 + random() * 0.035;
        }
      }
    }
  }
  return field;
}

export function createScalarStepper(width, height) {
  const prev = Int32Array.from({ length: width }, (_, x) => ((x + width - 1) % width) * 2);
  const next = Int32Array.from({ length: width }, (_, x) => ((x + 1) % width) * 2);
  const stride = width * 2;

  return (source, target, feed, kill, brush = []) => {
    for (let y = 0; y < height; y++) {
      const row = y * stride;
      const north = (y === 0 ? height - 1 : y - 1) * stride;
      const south = (y === height - 1 ? 0 : y + 1) * stride;
      for (let x = 0; x < width; x++) {
        const col = x * 2;
        const west = prev[x];
        const east = next[x];
        const i = row + col;
        const u = source[i];
        const v = source[i + 1];
        const lapU = 0.2 * (source[row + west] + source[row + east] + source[north + col] + source[south + col])
          + 0.05 * (source[north + west] + source[north + east] + source[south + west] + source[south + east]) - u;
        const lapV = 0.2 * (source[row + west + 1] + source[row + east + 1] + source[north + col + 1] + source[south + col + 1])
          + 0.05 * (source[north + west + 1] + source[north + east + 1] + source[south + west + 1] + source[south + east + 1]) - v;
        const reaction = u * v * v;
        target[i] = Math.min(1, Math.max(0, u + (lapU - reaction + feed * (1 - u))));
        target[i + 1] = Math.min(1, Math.max(0, v + (0.5 * lapV + reaction - (feed + kill) * v)));
      }
    }

    for (const { x, y, radius } of brush) {
      for (let dy = -radius; dy <= radius; dy++) {
        for (let dx = -radius; dx <= radius; dx++) {
          if (dx * dx + dy * dy > radius * radius) continue;
          const i = (((y + dy + height) % height) * width + (x + dx + width) % width) * 2;
          target[i] = 0.49;
          target[i + 1] = 0.28;
        }
      }
    }
  };
}

export function runScalar(fields, step, count, feed, kill, brush = []) {
  for (let i = 0; i < count; i++) {
    step(fields[0], fields[1], feed, kill, i === 0 ? brush : undefined);
    fields.reverse();
  }
  return fields[0];
}

export function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function compareFields(reference, actual) {
  if (reference.length !== actual.length) return { max: Infinity, rmse: Infinity };
  let max = 0;
  let sum = 0;
  for (let i = 0; i < reference.length; i++) {
    const delta = Math.abs(reference[i] - actual[i]);
    if (!Number.isFinite(delta)) return { max: Infinity, rmse: Infinity };
    max = Math.max(delta, max);
    sum += delta * delta;
  }
  return { max, rmse: Math.sqrt(sum / reference.length) };
}
