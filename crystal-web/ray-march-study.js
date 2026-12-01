import { viewReadSteps, viewReadWorkload } from './view-reads-study.js';

export const rayMarchScale = 160;
export const rayMarchCaptureOrder = () =>
  viewReadSteps.map((step) => ({
    step,
    viewport_px: viewReadWorkload.viewport_px,
  }));

export async function captureRayMarch(
  { lab, recipe, workload, order, advance },
) {
  if (typeof lab.capture_ray_march !== 'function') {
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
      const counts = await lab.capture_ray_march(
        ...viewport_px,
        yaw,
        pitch,
        distance,
        channel,
        slice / 100,
      );
      const bytes = new Uint8Array(counts.length * 2);
      const data = new DataView(bytes.buffer);
      for (let pixel = 0; pixel < counts.length; pixel++) {
        data.setUint16(pixel * 2, counts[pixel], true);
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
  return { measurements };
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

export async function decodeRayMarchCounts(packed, pixels) {
  const compressed = Uint8Array.fromBase64(packed);
  const stream = new Blob([compressed]).stream().pipeThrough(
    new DecompressionStream('deflate'),
  );
  const bytes = await new Response(stream).arrayBuffer();
  if (bytes.byteLength !== pixels * 2) {
    throw new Error('The diagnostic map has the wrong dimensions.');
  }
  const data = new DataView(bytes);
  const counts = new Uint16Array(pixels);
  for (let pixel = 0; pixel < pixels; pixel++) {
    counts[pixel] = data.getUint16(pixel * 2, true);
  }
  return counts;
}

export function summarizeRayMarchCounts(counts) {
  const histogram = new Uint32Array(rayMarchScale + 1);
  let total = 0;
  let max = 0;
  for (const count of counts) {
    if (count > rayMarchScale) {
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
