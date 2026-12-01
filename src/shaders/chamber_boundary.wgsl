override INTERIOR_TILE_X: u32;
override INTERIOR_TILE_Y: u32;
override INTERIOR_TILE_Z: u32;

@compute @workgroup_size(X, Y, Z)
fn direct_boundary(@builtin(global_invocation_id) id: vec3u) {
    let n = edge();
    let shape = vec3u(INTERIOR_TILE_X, INTERIOR_TILE_Y, INTERIOR_TILE_Z);
    let tiled_groups = vec3u(n) / shape;
    let inside = (tiled_groups - vec3u(reserved_x_tiles(), 0u, 0u)) * shape;
    let outside = vec3u(n) - inside;

    // Pack the three disjoint slabs, starting with the complete Z slices.
    let z_count = n * n * outside.z;
    let y_count = n * outside.y * inside.z;
    let x_count = outside.x * inside.y * inside.z;
    let i = id.x;
    if (i >= z_count + y_count + x_count) { return; }

    var voxel: vec3u;
    if (i < z_count) {
        voxel = vec3u(i % n, (i / n) % n, inside.z + i / (n * n));
    } else if (i < z_count + y_count) {
        let j = i - z_count;
        voxel = vec3u(j % n, inside.y + (j / n) % outside.y, j / (n * outside.y));
    } else {
        let j = i - z_count - y_count;
        voxel = vec3u(inside.x + j % outside.x, (j / outside.x) % inside.y,
            j / (outside.x * inside.y));
    }

    let p = vec3i(voxel);
    update(voxel, at(p),
        at(p - vec3i(1, 0, 0)), at(p + vec3i(1, 0, 0)),
        at(p - vec3i(0, 1, 0)), at(p + vec3i(0, 1, 0)),
        at(p - vec3i(0, 0, 1)), at(p + vec3i(0, 0, 1)));
}
