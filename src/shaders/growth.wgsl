struct Cell {
    dissolved: f32,
    solid: f32,
}

struct Model {
    grid: vec4u,
    kinetics: vec4f,
    facets: array<vec4f, 3>,
}

@group(0) @binding(0) var<uniform> model: Model;
@group(0) @binding(1) var<storage, read> source: array<Cell>;
@group(0) @binding(2) var<storage, read_write> destination: array<Cell>;

override X: u32 = 8u;
override Y: u32 = 4u;
override Z: u32 = 4u;
override ROW = X + 2u;
override PLANE = ROW * (Y + 2u);
override TILE_CELLS = PLANE * (Z + 2u);
var<workgroup> tile: array<Cell, TILE_CELLS>;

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
    let first = model.facets[0];
    var projections: vec3f;
    if (model.grid.y == 0u) {
        let c = first.x;
        let s = first.z;
        projections = vec3f(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z);
    } else {
        projections = vec3f(dot(first.xyz, normal), dot(model.facets[1].xyz, normal), dot(model.facets[2].xyz, normal));
    }
    let local = abs(projections);
    let alignment = max(max(local.x, local.y), local.z) / magnitude;
    return 1.0 + model.kinetics.w * max(0.0, 1.0 - alignment);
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
        var face_contact = contact;
        if (model.grid.y == 1u) {
            let backing = west.solid + east.solid + down.solid + up.solid + back.solid + front.solid;
            face_contact *= min(backing / 3.0, 1.0);
        }
        let requested = model.kinetics.z * available * face_contact * into_crystal(normal);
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

fn center_index(lane: vec3u) -> u32 {
    return (lane.z + 1u) * PLANE + (lane.y + 1u) * ROW + lane.x + 1u;
}

fn update_from_tile(id: vec3u, lane: vec3u) {
    if (any(id >= vec3u(model.grid.x))) { return; }
    let i = center_index(lane);
    update(id, tile[i], tile[i - 1u], tile[i + 1u], tile[i - ROW], tile[i + ROW], tile[i - PLANE], tile[i + PLANE]);
}

@compute @workgroup_size(X, Y, Z)
fn tiled(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_id) lane: vec3u) {
    let p = vec3i(id);
    let i = center_index(lane);
    tile[i] = at(p);
    if (lane.x == 0u) { tile[i - 1u] = at(p - vec3i(1, 0, 0)); }
    if (lane.x == X - 1u) { tile[i + 1u] = at(p + vec3i(1, 0, 0)); }
    if (lane.y == 0u) { tile[i - ROW] = at(p - vec3i(0, 1, 0)); }
    if (lane.y == Y - 1u) { tile[i + ROW] = at(p + vec3i(0, 1, 0)); }
    if (lane.z == 0u) { tile[i - PLANE] = at(p - vec3i(0, 0, 1)); }
    if (lane.z == Z - 1u) { tile[i + PLANE] = at(p + vec3i(0, 0, 1)); }
    // Overhang lanes populate their part of the tile before they exit.
    workgroupBarrier();
    update_from_tile(id, lane);
}

fn face_position(j: u32) -> vec3u {
    // Consecutive lanes read consecutive X cells on the Z and Y faces.
    let z_faces = 2u * X * Y;
    let y_faces = 2u * X * Z;
    if (j < z_faces) {
        let face = j / (X * Y);
        return vec3u(j % X + 1u, (j / X) % Y + 1u, face * (Z + 1u));
    }
    if (j < z_faces + y_faces) {
        let offset = j - z_faces;
        let face = offset / (X * Z);
        return vec3u(offset % X + 1u, face * (Y + 1u), (offset / X) % Z + 1u);
    }
    let offset = j - z_faces - y_faces;
    let face = offset / (Y * Z);
    return vec3u(face * (X + 1u), offset % Y + 1u, (offset / Y) % Z + 1u);
}

@compute @workgroup_size(X, Y, Z)
fn tiled_striped(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) lane: vec3u,
    @builtin(local_invocation_index) i: u32,
) {
    let origin = vec3i(id - lane) - vec3i(1);
    tile[center_index(lane)] = at(vec3i(id));
    let faces = 2u * (X * Y + X * Z + Y * Z);
    for (var j = i; j < faces; j += X * Y * Z) {
        let q = face_position(j);
        tile[(q.z * PLANE) + (q.y * ROW) + q.x] = at(origin + vec3i(q));
    }
    workgroupBarrier();
    update_from_tile(id, lane);
}

@compute @workgroup_size(X, Y, Z)
fn tiled_box(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) lane: vec3u,
    @builtin(local_invocation_index) i: u32,
) {
    let origin = vec3i(id - lane) - vec3i(1);
    // Load the padded tile in memory order, including unused edges and corners.
    for (var j = i; j < TILE_CELLS; j += X * Y * Z) {
        let q = vec3u(j % ROW, (j % PLANE) / ROW, j / PLANE);
        tile[j] = at(origin + vec3i(q));
    }
    workgroupBarrier();
    update_from_tile(id, lane);
}
