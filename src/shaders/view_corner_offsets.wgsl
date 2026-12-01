fn sample_field(p: vec3f) -> vec4f {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    let n = u32(view.angle.z);
    let last = vec3i(i32(n) - 1);
    let lo = vec3u(clamp(q, vec3i(0), last));
    let hi = vec3u(clamp(q + vec3i(1), vec3i(0), last));
    let offsets = (hi - lo) * vec3u(1u, n, n * n);

    let front = (lo.z * n + lo.y) * n + lo.x;
    let front_next_row = front + offsets.y;
    let back = front + offsets.z;
    let back_next_row = back + offsets.y;
    return trilinear(array(
        field_cell(front), field_cell(front + offsets.x),
        field_cell(front_next_row), field_cell(front_next_row + offsets.x),
        field_cell(back), field_cell(back + offsets.x),
        field_cell(back_next_row), field_cell(back_next_row + offsets.x),
    ), fract(cell));
}
