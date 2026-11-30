struct Cell {
    dissolved: f32,
    solid: f32,
}

struct Model {
    grid: vec4u,
    kinetics: vec4f,
    orientation: vec4f,
}

@group(0) @binding(0) var<uniform> model: Model;
@group(0) @binding(1) var<storage, read> source: array<Cell>;
@group(0) @binding(2) var<storage, read_write> destination: array<Cell>;

const X = 8u;
const Y = 4u;
const Z = 4u;
const ROW = X + 2u;
const PLANE = ROW * (Y + 2u);
var<workgroup> tile: array<Cell, 360>;

fn index(p: vec3u) -> u32 {
    return (p.z * model.grid.x + p.y) * model.grid.x + p.x;
}

fn at(p: vec3i) -> Cell {
    let bounded = clamp(p, vec3i(0), vec3i(i32(model.grid.x) - 1));
    return source[index(vec3u(bounded))];
}

fn into_crystal(normal: vec3f) -> f32 {
    let magnitude = length(normal);
    if (magnitude < 1e-6) { return 1.0; }
    let c = model.orientation.x;
    let s = model.orientation.y;
    let local = abs(vec3f(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z));
    let nearest_axis = max(max(local.x, local.y), local.z) / magnitude;
    return 1.0 + model.kinetics.w * max(0.0, 1.0 - nearest_axis);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let neighbors = array(west, east, down, up, back, front);
    var flux = 0.0;
    var support = center.solid;
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let mobility = 1.0 - max(center.solid, neighbor.solid);
        flux += mobility * (neighbor.dissolved - center.dissolved);
        support = max(support, neighbor.solid);
    }
    let dissolved = center.dissolved + model.kinetics.x * flux;
    let available = max(dissolved - model.kinetics.y, 0.0);
    let contact = max(0.0, (support - 0.08) / 0.92);
    var attached = 0.0;
    if (available > 0.0 && contact > 0.0 && center.solid < 1.0) {
        let normal = vec3f(west.solid - east.solid, down.solid - up.solid, back.solid - front.solid);
        let requested = model.kinetics.z * available * contact * into_crystal(normal);
        attached = min(requested, min(available, 1.0 - center.solid));
    }
    destination[index(p)] = Cell(dissolved - attached, center.solid + attached);
}

@compute @workgroup_size(X, Y, Z)
fn direct(@builtin(global_invocation_id) id: vec3u) {
    if (any(id >= vec3u(model.grid.x))) { return; }
    let p = vec3i(id);
    update(id, at(p),
        at(p - vec3i(1, 0, 0)), at(p + vec3i(1, 0, 0)),
        at(p - vec3i(0, 1, 0)), at(p + vec3i(0, 1, 0)),
        at(p - vec3i(0, 0, 1)), at(p + vec3i(0, 0, 1)));
}

@compute @workgroup_size(X, Y, Z)
fn tiled(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_id) lane: vec3u) {
    let p = vec3i(id);
    let i = (lane.z + 1u) * PLANE + (lane.y + 1u) * ROW + lane.x + 1u;
    tile[i] = at(p);
    if (lane.x == 0u) { tile[i - 1u] = at(p - vec3i(1, 0, 0)); }
    if (lane.x == X - 1u) { tile[i + 1u] = at(p + vec3i(1, 0, 0)); }
    if (lane.y == 0u) { tile[i - ROW] = at(p - vec3i(0, 1, 0)); }
    if (lane.y == Y - 1u) { tile[i + ROW] = at(p + vec3i(0, 1, 0)); }
    if (lane.z == 0u) { tile[i - PLANE] = at(p - vec3i(0, 0, 1)); }
    if (lane.z == Z - 1u) { tile[i + PLANE] = at(p + vec3i(0, 0, 1)); }
    // Overhang lanes populate their part of the tile before they exit.
    workgroupBarrier();
    if (any(id >= vec3u(model.grid.x))) { return; }
    update(id, tile[i], tile[i - 1u], tile[i + 1u], tile[i - ROW], tile[i + ROW], tile[i - PLANE], tile[i + PLANE]);
}
