var<workgroup> tile_levels: array<vec2f, TILE_CELLS>;

fn stage_cell(i: u32, p: vec3i) {
    let cell = at(p);
    tile[i] = cell;
    tile_levels[i] = dissolved_amounts(cell) / liquid_fraction(solid_amounts(cell));
}

fn face_indices(middle: u32) -> array<u32, 6> {
    return array(middle - 1u, middle + 1u, middle - ROW, middle + ROW, middle - PLANE, middle + PLANE);
}

@compute @workgroup_size(X, Y, Z)
fn tiled_cached(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) lane: vec3u,
    @builtin(local_invocation_index) i: u32,
) {
    let origin = vec3i(id - lane) - vec3i(1);
    let middle = center_index(lane);
    stage_cell(middle, vec3i(id));
    let faces = 2u * (X * Y + X * Z + Y * Z);
    for (var j = i; j < faces; j += X * Y * Z) {
        let q = face_position(j);
        stage_cell(q.z * PLANE + q.y * ROW + q.x, origin + vec3i(q));
    }
    // Overhang lanes are needed for the next valid voxel's clamped neighbors.
    workgroupBarrier();
    if (any(id >= vec3u(edge()))) { return; }

    let center = tile[middle];
    let liquid = liquid_fraction(solid_amounts(center));
    let level = tile_levels[middle];
    let indices = face_indices(middle);
    var flux = vec2f(0.0);
    var support = solid_amounts(center);
    var solids: array<vec2f, 6>;
    for (var j = 0u; j < 6u; j++) {
        let neighbor = tile[indices[j]];
        solids[j] = solid_amounts(neighbor);
        flux += min(liquid, liquid_fraction(solid_amounts(neighbor))) * (tile_levels[indices[j]] - level);
        support = max(support, solids[j]);
    }
    let dissolved = dissolved_amounts(center);
    let diffusion = vec2f(model.halite.kinetics.x, model.calcite.kinetics.x);
    grow(id, center, solids, liquid, dissolved + diffusion * flux, support);
}

struct Concentrations {
    level: vec2f,
    solid: vec2f,
}

var<workgroup> concentration_tile: array<Concentrations, TILE_CELLS>;

@compute @workgroup_size(X, Y, Z)
fn tiled_concentrations(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) lane: vec3u,
    @builtin(local_invocation_index) i: u32,
) {
    let origin = vec3i(id - lane) - vec3i(1);
    let middle = center_index(lane);
    let center = at(vec3i(id));
    let liquid = liquid_fraction(solid_amounts(center));
    let dissolved = dissolved_amounts(center);
    let level = dissolved / liquid;
    concentration_tile[middle] = Concentrations(level, solid_amounts(center));
    let faces = 2u * (X * Y + X * Z + Y * Z);
    for (var j = i; j < faces; j += X * Y * Z) {
        let q = face_position(j);
        let cell = at(origin + vec3i(q));
        concentration_tile[q.z * PLANE + q.y * ROW + q.x] =
            Concentrations(dissolved_amounts(cell) / liquid_fraction(solid_amounts(cell)), solid_amounts(cell));
    }
    workgroupBarrier();
    if (any(id >= vec3u(edge()))) { return; }

    let indices = face_indices(middle);
    var flux = vec2f(0.0);
    var support = solid_amounts(center);
    var solids: array<vec2f, 6>;
    for (var j = 0u; j < 6u; j++) {
        let neighbor = concentration_tile[indices[j]];
        solids[j] = neighbor.solid;
        let other_liquid = liquid_fraction(neighbor.solid);
        flux += min(liquid, other_liquid) * (neighbor.level - level);
        support = max(support, neighbor.solid);
    }
    let diffusion = vec2f(model.halite.kinetics.x, model.calcite.kinetics.x);
    grow(id, center, solids, liquid, dissolved + diffusion * flux, support);
}
