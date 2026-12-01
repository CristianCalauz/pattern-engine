fn shading_corner_offset(index: u32) -> vec3i {
    return vec3i(i32(index & 1u), i32((index >> 1u) & 1u), i32(index >> 2u));
}

fn shading_sample(cell: vec3f, center: vec3i, axis: u32, base: array<vec4f, 8>) -> vec4f {
    let q = vec3i(floor(cell));
    let shift = q[axis] - center[axis];
    if (shift == 0) { return trilinear(base, fract(cell)); }

    let bit = 1u << axis;
    let lower = bit - 1u;
    let new_side = select(0u, bit, shift > 0);
    let shared_side = new_side ^ bit;
    var corners: array<vec4f, 8>;
    for (var i = 0u; i < 4u; i++) {
        // Insert the sampled axis bit into the index of a corner on this plane.
        let plane = (i & lower) | ((i & ~lower) << 1u);
        let index = plane | new_side;
        corners[index] = at(q + shading_corner_offset(index));
        corners[plane | shared_side] = base[index];
    }
    return trilinear(corners, fract(cell));
}

struct ShadingSamples {
    gradient: vec3f,
    material: vec4f,
}

fn shading_samples(p: vec3f) -> ShadingSamples {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    let base = array(
        at(q), at(q + vec3i(1, 0, 0)), at(q + vec3i(0, 1, 0)), at(q + vec3i(1, 1, 0)),
        at(q + vec3i(0, 0, 1)), at(q + vec3i(1, 0, 1)), at(q + vec3i(0, 1, 1)), at(q + vec3i(1, 1, 1)),
    );
    let e = 1.7 / view.angle.z;
    let x = vec3f(e, 0, 0);
    let y = vec3f(0, e, 0);
    let z = vec3f(0, 0, e);
    let gradient = vec3f(
        solid(shading_sample(grid_point(p - x), q, 0u, base)) - solid(shading_sample(grid_point(p + x), q, 0u, base)),
        solid(shading_sample(grid_point(p - y), q, 1u, base)) - solid(shading_sample(grid_point(p + y), q, 1u, base)),
        solid(shading_sample(grid_point(p - z), q, 2u, base)) - solid(shading_sample(grid_point(p + z), q, 2u, base)),
    );
    return ShadingSamples(gradient, trilinear(base, fract(cell)));
}
