import { viewReadSteps, viewReadWorkload } from './view-reads-study.js';

export const rayMarchScale = 160;
export const rayMarchCaptureOrder = () =>
  viewReadSteps.map((step) => ({
    step,
    viewport_px: viewReadWorkload.viewport_px,
  }));

export const trilinearCaptureOrder = () =>
  rayMarchCaptureOrder().map((stage) => ({ ...stage, trilinear: true }));

export const trilinearEncoding = 'deflate-packed-u32-le';

export async function captureRayMarch(
  { lab, recipe, workload, order, advance },
) {
  const trilinear = order[0].trilinear === true;
  const method = trilinear
    ? 'capture_ray_march_breakdown'
    : 'capture_ray_march';
  if (typeof lab[method] !== 'function') {
    throw new Error(
      'Build the current browser package to capture ray samples.',
    );
  }
  const fingerprint = async () => {
    const state = await lab.chamber_calibration_state();
    try {
      return state.field_sha256();
    } finally {
      state.free();
    }
  };
  const measurements = [];
  for (const { step, viewport_px } of order) {
    lab.reset(...recipe);
    await advance(step);
    const start_sha256 = await fingerprint();
    const maps = [];
    for (
      const [view, { camera: { yaw, pitch, distance }, channel, slice }]
        of workload.views.entries()
    ) {
      const counts = await lab[method](
        ...viewport_px,
        yaw,
        pitch,
        distance,
        channel,
        slice / 100,
      );
      const stride = counts.BYTES_PER_ELEMENT;
      const bytes = new Uint8Array(counts.length * stride);
      const data = new DataView(bytes.buffer);
      const write = trilinear ? data.setUint32 : data.setUint16;
      for (let pixel = 0; pixel < counts.length; pixel++) {
        write.call(data, pixel * stride, counts[pixel], true);
      }
      const stream = new Blob([bytes]).stream().pipeThrough(
        new CompressionStream('deflate'),
      );
      const compressed = new Uint8Array(
        await new Response(stream).arrayBuffer(),
      );
      maps.push({ view, counts: compressed.toBase64() });
    }
    measurements.push({
      step,
      start_sha256,
      end_sha256: await fingerprint(),
      maps,
    });
  }
  return trilinear
    ? { measurements, encoding: 'deflate-packed-u32-le' }
    : { measurements };
}

export function validateRayMarchRun(run, workload = run.workload) {
  if (
    JSON.stringify(workload) !== JSON.stringify(viewReadWorkload) ||
    !run.environment?.adapter?.vendor ||
    run.environment.adapter.isFallbackAdapter ||
    run.measurements?.length !== viewReadSteps.length ||
    run.measurements.some((stage, index) =>
      stage.step !== viewReadSteps[index] ||
      !/^[0-9a-f]{64}$/.test(stage.start_sha256) ||
      stage.start_sha256 !== stage.end_sha256 ||
      stage.maps?.length !== workload.views.length ||
      stage.maps.some((map, view) =>
        map.view !== view || typeof map.counts !== 'string' || !map.counts
      )
    )
  ) throw new Error('Invalid ray-march archive or mismatched chamber fields.');
  return run;
}

async function inflateCounts(packed, bytesExpected) {
  const compressed = Uint8Array.fromBase64(packed);
  const stream = new Blob([compressed]).stream().pipeThrough(
    new DecompressionStream('deflate'),
  );
  const bytes = await new Response(stream).arrayBuffer();
  if (bytes.byteLength !== bytesExpected) {
    throw new Error('The diagnostic map has the wrong dimensions.');
  }
  return new DataView(bytes);
}

export async function decodeRayMarchCounts(packed, pixels) {
  const data = await inflateCounts(packed, pixels * 2);
  const counts = new Uint16Array(pixels);
  for (let pixel = 0; pixel < pixels; pixel++) {
    counts[pixel] = data.getUint16(pixel * 2, true);
  }
  return counts;
}

export const rayMarchMetrics = [
  { id: 'coarse', label: 'Coarse search', shift: 0, mask: 511 },
  { id: 'trilinear', label: 'Trilinear total' },
  { id: 'cut', label: 'Cut plane', shift: 9, mask: 1 },
  { id: 'detection', label: 'Surface detection', shift: 10, mask: 511 },
  { id: 'refinement', label: 'Hit refinement', shift: 19, mask: 7 },
  { id: 'shading', label: 'Shading', shift: 22, mask: 7 },
];

export async function decodeRayMarchBreakdown(packed, pixels, metric) {
  const data = await inflateCounts(packed, pixels * 4);
  const counts = new Uint16Array(pixels);
  const { shift, mask } = metric;
  let coarse = 0;
  let cut = 0;
  let detection = 0;
  let refinement = 0;
  let shading = 0;
  for (let pixel = 0; pixel < pixels; pixel++) {
    const ray = data.getUint32(pixel * 4, true);
    const steps = ray & 511;
    const plane = (ray >> 9) & 1;
    const hits = (ray >> 10) & 511;
    const refine = (ray >> 19) & 7;
    const shade = (ray >> 22) & 7;
    if (
      ray >>> 25 || steps > rayMarchScale || hits > steps ||
      refine !== shade || (refine !== 0 && (refine !== 7 || hits === 0))
    ) {
      throw new Error('Invalid counters in a ray-march map.');
    }
    coarse += steps;
    cut += plane;
    detection += hits;
    refinement += refine;
    shading += shade;
    counts[pixel] = mask === undefined
      ? plane + hits + refine + shade
      : (ray >> shift) & mask;
  }
  return {
    counts,
    totals: {
      coarse,
      cut,
      detection,
      refinement,
      shading,
      trilinear: cut + detection + refinement + shading,
    },
  };
}

export function summarizeRayMarchCounts(counts, scale = rayMarchScale) {
  const histogram = new Uint32Array(scale + 1);
  let total = 0;
  let max = 0;
  for (const count of counts) {
    if (count > scale) {
      throw new Error('A ray exceeded the archived sample scale.');
    }
    histogram[count]++;
    total += count;
    max = Math.max(max, count);
  }
  const active = counts.length - histogram[0];
  const rank = Math.ceil(active * 0.95);
  let p95 = 0;
  for (let cumulative = 0; cumulative < rank;) cumulative += histogram[++p95];
  return { total, active, max, p95 };
}
