fn field_plane(z: u32, lo: vec2u, hi: vec2u, n: u32) -> array<vec4f, 4> {
    let lower = (z * n + lo.y) * n;
    let upper = (z * n + hi.y) * n;
    let a = field_cell(lower + lo.x);
    var b = a;
    if (hi.x != lo.x) { b = field_cell(lower + hi.x); }
    var c = a;
    var d = b;
    if (hi.y != lo.y) {
        c = field_cell(upper + lo.x);
        d = c;
        if (hi.x != lo.x) { d = field_cell(upper + hi.x); }
    }
    return array(a, b, c, d);
}

fn sample_field(p: vec3f) -> vec4f {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    let n = u32(view.angle.z);
    let last = vec3i(i32(n) - 1);
    let lo = vec3u(clamp(q, vec3i(0), last));
    let hi = vec3u(clamp(q + vec3i(1), vec3i(0), last));
    let lower = field_plane(lo.z, lo.xy, hi.xy, n);
    var upper = lower;
    if (hi.z != lo.z) { upper = field_plane(hi.z, lo.xy, hi.xy, n); }
    return trilinear(array(
        lower[0], lower[1], lower[2], lower[3],
        upper[0], upper[1], upper[2], upper[3],
    ), fract(cell));
}
