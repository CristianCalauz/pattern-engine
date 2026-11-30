override INPUT_ROW = X + 4u;
override INPUT_PLANE = INPUT_ROW * (Y + 4u);
override INPUT_CELLS = INPUT_PLANE * (Z + 4u);
var<workgroup> inputs: array<Cell, INPUT_CELLS>;

fn first_step(p: vec3i, origin: vec3i) -> Cell {
    // A ghost cell at the second step must equal the updated wall cell.
    // Clamp its world coordinates before gathering the first step's neighbors.
    let bounded = clamp(p, vec3i(0), vec3i(i32(edge()) - 1));
    let q = vec3u(bounded - origin);
    let i = q.z * INPUT_PLANE + q.y * INPUT_ROW + q.x;
    return next_cell(inputs[i], inputs[i - 1u], inputs[i + 1u],
        inputs[i - INPUT_ROW], inputs[i + INPUT_ROW], inputs[i - INPUT_PLANE], inputs[i + INPUT_PLANE]);
}

@compute @workgroup_size(X, Y, Z)
fn fused_pair(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) lane: vec3u,
    @builtin(local_invocation_index) i: u32,
) {
    let origin = vec3i(id - lane) - vec3i(2);
    let lanes = X * Y * Z;
    for (var j = i; j < INPUT_CELLS; j += lanes) {
        let q = vec3u(j % INPUT_ROW, (j % INPUT_PLANE) / INPUT_ROW, j / INPUT_PLANE);
        inputs[j] = at(origin + vec3i(q));
    }
    workgroupBarrier();

    tile[center_index(lane)] = first_step(vec3i(id), origin);
    let faces = 2u * (X * Y + X * Z + Y * Z);
    for (var j = i; j < faces; j += lanes) {
        let q = face_position(j);
        tile[q.z * PLANE + q.y * ROW + q.x] = first_step(origin + vec3i(q) + vec3i(1), origin);
    }
    // Overhang lanes contribute to both stages before the final bounded write.
    workgroupBarrier();
    update_from_tile(id, lane);
}
