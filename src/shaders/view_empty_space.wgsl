@group(0) @binding(2) var<storage, read> flags: array<u32>;

fn empty_block_exit(ray: ChamberRay, p: vec3f) -> f32 {
    let edge = u32(view.angle.z);
    let voxel = vec3u(clamp(vec3i(round(grid_point(p))), vec3i(0), vec3i(i32(edge) - 1)));
    let block = voxel / 8u;
    if (flags[block_index(block, edge)] != 0u) { return 0.0; }

    // A nearest-voxel boundary lies at an integer coordinate before the half-voxel offset.
    let boundary = vec3f(block * 8u + select(vec3u(0u), vec3u(8u), ray.direction > vec3f(0.0)));
    let plane = boundary * (2.0 / f32(edge)) - 1.0;
    let departure = (plane - ray.camera) * ray.inverse;
    // Stop eliding samples a little before the boundary to cover rounding at ties.
    return min(departure.x, min(departure.y, departure.z)) - 0.0001;
}
