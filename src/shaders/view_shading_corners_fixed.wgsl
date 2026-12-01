fn shading_sample_x(cell: vec3f, center: vec3i, base: array<vec4f, 8>) -> vec4f {
    let q = vec3i(floor(cell));
    let f = fract(cell);
    if (q.x == center.x) { return trilinear(base, f); }

    let low = q.x < center.x;
    let plane = q + vec3i(select(1, 0, low), 0, 0);
    let a = at(plane);
    let b = at(plane + vec3i(0, 1, 0));
    let c = at(plane + vec3i(0, 0, 1));
    let d = at(plane + vec3i(0, 1, 1));
    return trilinear(array(
        select(base[1], a, low), select(a, base[0], low),
        select(base[3], b, low), select(b, base[2], low),
        select(base[5], c, low), select(c, base[4], low),
        select(base[7], d, low), select(d, base[6], low),
    ), f);
}

fn shading_sample_y(cell: vec3f, center: vec3i, base: array<vec4f, 8>) -> vec4f {
    let q = vec3i(floor(cell));
    let f = fract(cell);
    if (q.y == center.y) { return trilinear(base, f); }

    let low = q.y < center.y;
    let plane = q + vec3i(0, select(1, 0, low), 0);
    let a = at(plane);
    let b = at(plane + vec3i(1, 0, 0));
    let c = at(plane + vec3i(0, 0, 1));
    let d = at(plane + vec3i(1, 0, 1));
    return trilinear(array(
        select(base[2], a, low), select(base[3], b, low),
        select(a, base[0], low), select(b, base[1], low),
        select(base[6], c, low), select(base[7], d, low),
        select(c, base[4], low), select(d, base[5], low),
    ), f);
}

fn shading_sample_z(cell: vec3f, center: vec3i, base: array<vec4f, 8>) -> vec4f {
    let q = vec3i(floor(cell));
    let f = fract(cell);
    if (q.z == center.z) { return trilinear(base, f); }

    let low = q.z < center.z;
    let plane = q + vec3i(0, 0, select(1, 0, low));
    let a = at(plane);
    let b = at(plane + vec3i(1, 0, 0));
    let c = at(plane + vec3i(0, 1, 0));
    let d = at(plane + vec3i(1, 1, 0));
    return trilinear(array(
        select(base[4], a, low), select(base[5], b, low),
        select(base[6], c, low), select(base[7], d, low),
        select(a, base[0], low), select(b, base[1], low),
        select(c, base[2], low), select(d, base[3], low),
    ), f);
}
