fn measure_refinement_sample(
    p: vec3f,
    step: u32,
    previous: ptr<function, vec3i>,
    reused: ptr<function, u32>,
) -> vec4f {
    let q = vec3i(floor(grid_point(p)));
    if (step != 0u && all(q == *previous)) {
        *reused += 1u;
    }
    *previous = q;
    return sample_field(p);
}

fn refinement_footprint(
    camera: vec3f,
    direction: vec3f,
    start: f32,
    stop: f32,
    original: f32,
    reused: u32,
) -> u32 {
    let cached = refine_cached(camera, direction, start, stop);
    let original_pos = camera + direction * original;
    let cached_pos = camera + direction * cached;
    let changed = bitcast<u32>(cached) != bitcast<u32>(original) ||
        any(bitcast<vec3u>(cached_pos) != bitcast<vec3u>(original_pos));
    return (1u + reused) | select(0u, 8u, changed);
}
