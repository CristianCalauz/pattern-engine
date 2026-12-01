fn shading_footprint(p: vec3f) -> u32 {
    let e = 1.7 / view.angle.z;
    let q = vec3i(floor(grid_point(p)));
    // Each offset changes one lattice axis. The three expanded slabs overlap only
    // inside the central cube, even after clamping at the volume boundary.
    let minus = vec3i(floor(grid_point(p - vec3f(e))));
    let plus = vec3i(floor(grid_point(p + vec3f(e))));
    let last = vec3i(i32(view.angle.z) - 1);
    let lo = clamp(q, vec3i(0), last);
    let hi = clamp(q + vec3i(1), vec3i(0), last);
    let extent = vec3u(hi - lo + vec3i(1));
    let added = vec3u(lo - clamp(minus, vec3i(0), last) +
                      clamp(plus + vec3i(1), vec3i(0), last) - hi);
    let distinct = extent.x * extent.y * extent.z +
        added.x * extent.y * extent.z +
        added.y * extent.x * extent.z +
        added.z * extent.x * extent.y;
    let shifted = vec3u(plus - minus);
    let requests = 8u + 4u * (shifted.x + shifted.y + shifted.z);
    return distinct | (requests << 6u);
}
