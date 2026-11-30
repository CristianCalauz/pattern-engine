const stencil = /* wgsl */ `
struct Params {
  size: vec2u,
  feed: f32,
  kill: f32,
  brushCount: u32,
}
@group(0) @binding(0) var<storage, read> source: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> destination: array<vec2f>;
@group(0) @binding(2) var<uniform> params: Params;
@group(0) @binding(3) var<storage, read> points: array<vec4f>;
const TILE = 16u;
const HALO = 18u;

fn readCell(location: vec2u) -> vec2f {
  return source[location.y * params.size.x + location.x];
}

fn writeCell(id: vec2u, center: vec2f, axial: vec2f, diagonal: vec2f) {
  let lap = 0.2 * axial + 0.05 * diagonal - center;
  let reaction = center.x * center.y * center.y;
  let change = vec2f(lap.x - reaction + params.feed * (1.0 - center.x),
    0.5 * lap.y + reaction - (params.feed + params.kill) * center.y);
  var value = clamp(center + change, vec2f(0), vec2f(1));
  for (var i = 0u; i < params.brushCount; i++) {
    let point = points[i];
    let diff = abs(vec2f(id) - point.xy);
    let distance = min(diff, vec2f(params.size) - diff);
    if (dot(distance, distance) <= point.z * point.z) {
      value = vec2f(0.49, 0.28);
    }
  }
  destination[id.y * params.size.x + id.x] = value;
}

@compute @workgroup_size(16, 16)
fn direct(@builtin(global_invocation_id) global: vec3u) {
  let id = global.xy;
  if (any(id >= params.size)) { return; }
  let west = select(id.x - 1u, params.size.x - 1u, id.x == 0u);
  let north = select(id.y - 1u, params.size.y - 1u, id.y == 0u);
  let east = select(id.x + 1u, 0u, id.x + 1u == params.size.x);
  let south = select(id.y + 1u, 0u, id.y + 1u == params.size.y);
  let axial = readCell(vec2u(west, id.y)) + readCell(vec2u(east, id.y))
    + readCell(vec2u(id.x, north)) + readCell(vec2u(id.x, south));
  let diagonal = readCell(vec2u(west, north)) + readCell(vec2u(east, north))
    + readCell(vec2u(west, south)) + readCell(vec2u(east, south));
  writeCell(id, readCell(id), axial, diagonal);
}

var<workgroup> sharedTile: array<vec2f, 324>;

fn wrapTileEdge(location: vec2i) -> vec2u {
  let size = vec2i(params.size);
  // Valid outputs only need neighbors up to one cell beyond the domain.
  // Extra lanes in a partial tile can use the same safe index as that neighbor.
  let wrappedHigh = select(location, vec2i(0), location >= size);
  return vec2u(select(wrappedHigh, size - 1, location < vec2i(0)));
}

@compute @workgroup_size(16, 16)
fn tiled(@builtin(global_invocation_id) global: vec3u,
         @builtin(workgroup_id) group: vec3u,
         @builtin(local_invocation_id) local: vec3u,
         @builtin(local_invocation_index) lane: u32) {
  let origin = group.xy * TILE;
  let id = global.xy;

  // Each lane loads its own center. The first 68 lanes also load the halo.
  sharedTile[(local.y + 1u) * HALO + local.x + 1u] = readCell(wrapTileEdge(vec2i(id)));
  if (lane < 4u * HALO - 4u) {
    var halo = vec2u(lane % HALO, select(0u, HALO - 1u, lane >= HALO));
    if (lane >= 2u * HALO) {
      let side = lane - 2u * HALO;
      halo = vec2u(select(0u, HALO - 1u, side >= TILE), side % TILE + 1u);
    }
    let location = wrapTileEdge(vec2i(origin + halo) - 1);
    sharedTile[halo.y * HALO + halo.x] = readCell(location);
  }

  // Partial edge workgroups still populate the tile and reach the barrier.
  workgroupBarrier();
  if (any(id >= params.size)) { return; }
  let center = (local.y + 1u) * HALO + local.x + 1u;
  let axial = sharedTile[center - 1u] + sharedTile[center + 1u]
    + sharedTile[center - HALO] + sharedTile[center + HALO];
  let diagonal = sharedTile[center - HALO - 1u] + sharedTile[center - HALO + 1u]
    + sharedTile[center + HALO - 1u] + sharedTile[center + HALO + 1u];
  writeCell(id, sharedTile[center], axial, diagonal);
}
`;

export const stencilCode = stencil;

export const renderCode = /* wgsl */ `
struct View {
  grid: vec2u,
  screen: vec2f,
}
@group(0) @binding(0) var<storage, read> field: array<vec2f>;
@group(0) @binding(1) var<uniform> view: View;

@vertex fn vertex(@builtin(vertex_index) lane: u32) -> @builtin(position) vec4f {
  let corners = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
  return vec4f(corners[lane], 0, 1);
}

fn concentration(p: vec2i) -> f32 {
  let grid = vec2i(view.grid);
  let c = vec2u((p + grid) % grid);
  return field[c.y * view.grid.x + c.x].y;
}

@fragment fn fragment(@builtin(position) p: vec4f) -> @location(0) vec4f {
  let uv = p.xy / view.screen;
  let aspect = view.screen.x / view.screen.y;
  let crop = 0.74 * vec2f(min(aspect, 1.0), min(1.0 / aspect, 1.0));
  let sampleAt = (vec2f(0.5) + (uv - 0.5) * crop) * vec2f(view.grid) - 0.5;
  let cell = vec2i(floor(sampleAt));
  let blend = fract(sampleAt);
  let a = concentration(cell);
  let b = concentration(cell + vec2i(1, 0));
  let c = concentration(cell + vec2i(0, 1));
  let d = concentration(cell + vec2i(1, 1));
  let v = mix(mix(a, b, blend.x), mix(c, d, blend.x), blend.y);
  let gx = mix(b - a, d - c, blend.y);
  let gy = mix(c - a, d - b, blend.x);
  let normal = normalize(vec3f(-gx * 29, -gy * 29, 1));
  let light = max(dot(normal, normalize(vec3f(-0.6, -0.7, 0.8))), 0.0);
  let body = smoothstep(0.075, 0.26, v);
  let hot = smoothstep(0.24, 0.42, v);
  let base = mix(vec3f(0.036, 0.026, 0.12), vec3f(0.40, 0.23, 0.78), body);
  let tint = mix(base, vec3f(0.68, 0.56, 0.99), hot);
  let edge = smoothstep(0.002, 0.027, length(vec2f(gx, gy)));
  let sheen = vec3f(0.36, 0.47, 0.86) * pow(light, 6) * edge;
  let vignette = 1.05 - 0.48 * length((uv - 0.5) * vec2f(1.15, 0.75));
  let grain = fract(sin(dot(p.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5;
  return vec4f((tint * (0.65 + 0.65 * light) + sheen) * vignette + grain * 0.025, 1);
}
`;
