fn refine_cached(camera: vec3f, direction: vec3f, start: f32, stop: f32) -> f32 {
    var near = start;
    var far = stop;
    var previous = vec3i(0);
    var corners: array<vec4f, 8>;
    for (var j = 0u; j < 7u; j++) {
        let mid = 0.5 * (near + far);
        let cell = grid_point(camera + direction * mid);
        let q = vec3i(floor(cell));
        if (j == 0u || any(q != previous)) {
            previous = q;
            corners = array(
                at(q), at(q + vec3i(1, 0, 0)), at(q + vec3i(0, 1, 0)), at(q + vec3i(1, 1, 0)),
                at(q + vec3i(0, 0, 1)), at(q + vec3i(1, 0, 1)), at(q + vec3i(0, 1, 1)), at(q + vec3i(1, 1, 1)),
            );
        }
        if (solid(trilinear(corners, fract(cell))) > 0.38) { far = mid; }
        else { near = mid; }
    }
    return 0.5 * (near + far);
}
