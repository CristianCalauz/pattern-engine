override INPUT_ROW = X + 4u;
override INPUT_PLANE = INPUT_ROW * (Y + 4u);
override INPUT_CELLS = INPUT_PLANE * (Z + 4u);
override HALO_LOADER = 0u;
const MASKED_HALO = 1u;
const ROW_HALO = 2u;
override INNER_ROWS = (Y + 4u) * Z;
override NEAR_ROWS = 2u * (Y + 2u);
override FOOTPRINT_ROWS = INNER_ROWS + NEAR_ROWS + 2u * Y;
var<workgroup> inputs: array<Cell, INPUT_CELLS>;

fn in_two_step_footprint(q: vec3u) -> bool {
    // The distance to the output box counts face-neighbor moves into it.
    let p = vec3i(q);
    let nearest = clamp(p, vec3i(2), vec3i(vec3u(X, Y, Z) + vec3u(1u)));
    let distance = abs(p - nearest);
    return distance.x + distance.y + distance.z <= 2;
}

fn footprint_row(j: u32) -> vec2u {
    // Traverse the central Z planes, the two adjacent planes, then the outer pair.
    if (j < INNER_ROWS) {
        return vec2u(j % (Y + 4u), j / (Y + 4u) + 2u);
    }
    let halo = j - INNER_ROWS;
    if (halo < NEAR_ROWS) {
        return vec2u(halo % (Y + 2u) + 1u, 1u + halo / (Y + 2u) * (Z + 1u));
    }
    let outer = halo - NEAR_ROWS;
    return vec2u(outer % Y + 2u, outer / Y * (Z + 3u));
}

fn load_footprint_rows(origin: vec3i, lane: vec3u) {
    // An X strip of lanes shares an input row. Its remaining halo distance sets the span.
    let first_row = lane.z * Y + lane.y;
    for (var row = first_row; row < FOOTPRINT_ROWS; row += Y * Z) {
        let yz = footprint_row(row);
        let p = vec2i(yz);
        let nearest = clamp(p, vec2i(2), vec2i(vec2u(Y, Z) + vec2u(1u)));
        let distance = abs(p - nearest);
        let inset = u32(distance.x + distance.y);
        let offset = yz.y * INPUT_PLANE + yz.x * INPUT_ROW;
        for (var x = inset + lane.x; x < INPUT_ROW - inset; x += X) {
            inputs[offset + x] = at(origin + vec3i(vec3u(x, yz)));
        }
    }
}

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
    if (HALO_LOADER == ROW_HALO) {
        load_footprint_rows(origin, lane);
    } else {
        for (var j = i; j < INPUT_CELLS; j += lanes) {
            let q = vec3u(j % INPUT_ROW, (j % INPUT_PLANE) / INPUT_ROW, j / INPUT_PLANE);
            if (HALO_LOADER != MASKED_HALO || in_two_step_footprint(q)) {
                inputs[j] = at(origin + vec3i(q));
            }
        }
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
