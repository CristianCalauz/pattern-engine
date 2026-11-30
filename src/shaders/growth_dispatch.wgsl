override X: u32 = 8u;
override Y: u32 = 4u;
override Z: u32 = 4u;
override ROW = X + 2u;
override PLANE = ROW * (Y + 2u);
override TILE_CELLS = PLANE * (Z + 2u);
var<workgroup> tile: array<Cell, TILE_CELLS>;

fn index(p: vec3u) -> u32 {
    return (p.z * edge() + p.y) * edge() + p.x;
}

fn at(p: vec3i) -> Cell {
    let bounded = clamp(p, vec3i(0), vec3i(i32(edge()) - 1));
    return read_cell(index(vec3u(bounded)));
}

@compute @workgroup_size(X, Y, Z)
fn direct(@builtin(global_invocation_id) id: vec3u) {
    if (any(id >= vec3u(edge()))) { return; }
    let p = vec3i(id);
    update(id, at(p),
        at(p - vec3i(1, 0, 0)), at(p + vec3i(1, 0, 0)),
        at(p - vec3i(0, 1, 0)), at(p + vec3i(0, 1, 0)),
        at(p - vec3i(0, 0, 1)), at(p + vec3i(0, 0, 1)));
}

@compute @workgroup_size(X, Y, Z)
fn direct_offsets(@builtin(global_invocation_id) id: vec3u) {
    let n = edge();
    if (any(id >= vec3u(n))) { return; }
    let i = index(id);
    let plane = n * n;
    let below = id > vec3u(0u);
    let above = id + vec3u(1u) < vec3u(n);
    // A missing neighbor is the center cell, which gives zero flux at the wall.
    update(id, read_cell(i),
        read_cell(i - select(0u, 1u, below.x)), read_cell(i + select(0u, 1u, above.x)),
        read_cell(i - select(0u, n, below.y)), read_cell(i + select(0u, n, above.y)),
        read_cell(i - select(0u, plane, below.z)), read_cell(i + select(0u, plane, above.z)));
}

fn center_index(lane: vec3u) -> u32 {
    return (lane.z + 1u) * PLANE + (lane.y + 1u) * ROW + lane.x + 1u;
}

fn update_from_tile(id: vec3u, lane: vec3u) {
    if (any(id >= vec3u(edge()))) { return; }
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
