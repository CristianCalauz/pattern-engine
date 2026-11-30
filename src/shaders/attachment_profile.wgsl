override ATTACHMENT_COUNT_LANES: u32 = 64u;
override ATTACHMENT_TILE_X: u32 = 16u;
override ATTACHMENT_TILE_Z: u32 = 4u;
override ATTACHMENT_CACHE_ROW = ATTACHMENT_TILE_X + 2u;
override ATTACHMENT_CACHE_CELLS = ATTACHMENT_CACHE_ROW * (ATTACHMENT_TILE_Z + 2u);
override PROFILE_DIFFUSION: u32 = 0u;
const DIFFUSE_ALL = 0u;
const CHECK_SUPPORT_FIRST = 1u;

@group(1) @binding(0) var<storage, read_write> attachment_counts: array<atomic<u32>>;
@group(1) @binding(1) var<storage, read_write> layer_counts: array<u32>;

var<workgroup> attachment_votes: array<u32, ATTACHMENT_COUNT_LANES>;
var<workgroup> attachment_cache: array<SingleCell, ATTACHMENT_CACHE_CELLS>;

fn has_layer_support(solid: f32, faces: array<f32, 6>) -> bool {
    let support_x = max(faces[0], faces[1]);
    let support_y = max(faces[2], faces[3]);
    let support_z = max(faces[4], faces[5]);
    return reaches_attachment(solid, true, max(max(solid, support_x), max(support_y, support_z)));
}

fn diffused_vote(center: SingleCell, neighbors: array<SingleCell, 6>) -> u32 {
    // Keep the stencil's face order and compare the diffused amount directly to saturation.
    let transport = diffuse_and_support(center, neighbors, view.material.z);
    return select(0u, 1u, transport.x > view.material.w);
}

fn attachment_vote(q: vec3i) -> u32 {
    if PROFILE_DIFFUSION == DIFFUSE_ALL {
        return select(0u, 1u, attachment_voxel(q, view.material.zw).eligible);
    }
    let cell = cell_index(q);
    let solid = field[cell].y;
    if solid >= 1.0 { return 0u; }
    let faces = attachment_face_indices(q);
    if PROFILE_DIFFUSION == CHECK_SUPPORT_FIRST {
        let neighbors = attachment_neighbors(faces);
        let support = array(
            neighbors[0].solid, neighbors[1].solid,
            neighbors[2].solid, neighbors[3].solid,
            neighbors[4].solid, neighbors[5].solid,
        );
        if !has_layer_support(solid, support) { return 0u; }
        return diffused_vote(halite_voxel(cell), neighbors);
    }
    // Load dissolved material only for cells that pass the capacity and support checks.
    let support = array(
        field[faces[0]].y, field[faces[1]].y,
        field[faces[2]].y, field[faces[3]].y,
        field[faces[4]].y, field[faces[5]].y,
    );
    if !has_layer_support(solid, support) { return 0u; }
    let neighbors = array(
        SingleCell(field[faces[0]].x, support[0]), SingleCell(field[faces[1]].x, support[1]),
        SingleCell(field[faces[2]].x, support[2]), SingleCell(field[faces[3]].x, support[3]),
        SingleCell(field[faces[4]].x, support[4]), SingleCell(field[faces[5]].x, support[5]),
    );
    return diffused_vote(SingleCell(field[cell].x, solid), neighbors);
}

fn layer_voxel(index: u32, layer: u32, edge: u32) -> vec3i {
    return vec3i(i32(index % edge), i32(layer), i32(index / edge));
}

fn reduce_votes(lane: u32, vote: u32) {
    attachment_votes[lane] = vote;
    for (var stride = ATTACHMENT_COUNT_LANES / 2u; stride > 0u; stride /= 2u) {
        workgroupBarrier();
        if (lane < stride) {
            attachment_votes[lane] += attachment_votes[lane + stride];
        }
    }
}

fn count_tile(layer: u32, lane: u32, vote: u32) {
    reduce_votes(lane, vote);
    if (lane == 0u && attachment_votes[0] > 0u) {
        atomicAdd(&attachment_counts[layer], attachment_votes[0]);
    }
}

@compute @workgroup_size(ATTACHMENT_COUNT_LANES)
fn profile_attachment(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    var vote = 0u;
    if (id.x < edge * edge) {
        vote = attachment_vote(layer_voxel(id.x, id.y, edge));
    }
    count_tile(id.y, lane, vote);
}

fn rectangular_vote(id: vec3u) -> u32 {
    let edge = u32(view.angle.z);
    if (id.x < edge && id.z < edge) {
        return attachment_vote(vec3i(id));
    }
    return 0u;
}

@compute @workgroup_size(ATTACHMENT_TILE_X, 1, ATTACHMENT_TILE_Z)
fn profile_attachment_rect(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
    count_tile(id.y, lane, rectangular_vote(id));
}

@compute @workgroup_size(ATTACHMENT_TILE_X, 1, ATTACHMENT_TILE_Z)
fn profile_attachment_rect_cached(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_id) local: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let q = vec3i(id);
    let row = ATTACHMENT_CACHE_ROW;
    let i = (local.z + 1u) * row + local.x + 1u;
    // Overhang lanes fill clamped cells before the barrier so edge voxels can reuse them.
    attachment_cache[i] = halite_voxel(cell_index(q));
    if (local.x == 0u) {
        attachment_cache[i - 1u] = halite_voxel(cell_index(q - vec3i(1, 0, 0)));
    }
    if (local.x == ATTACHMENT_TILE_X - 1u) {
        attachment_cache[i + 1u] = halite_voxel(cell_index(q + vec3i(1, 0, 0)));
    }
    if (local.z == 0u) {
        attachment_cache[i - row] = halite_voxel(cell_index(q - vec3i(0, 0, 1)));
    }
    if (local.z == ATTACHMENT_TILE_Z - 1u) {
        attachment_cache[i + row] = halite_voxel(cell_index(q + vec3i(0, 0, 1)));
    }
    workgroupBarrier();

    var vote = 0u;
    let edge = u32(view.angle.z);
    if (id.x < edge && id.z < edge) {
        let center = attachment_cache[i];
        let neighbors = array(
            attachment_cache[i - 1u], attachment_cache[i + 1u],
            halite_voxel(cell_index(q - vec3i(0, 1, 0))),
            halite_voxel(cell_index(q + vec3i(0, 1, 0))),
            attachment_cache[i - row], attachment_cache[i + row],
        );
        let transport = diffuse_and_support(center, neighbors, view.material.z);
        vote = select(0u, 1u, reaches_attachment(center.solid, transport.x > view.material.w, transport.y));
    }
    count_tile(id.y, lane, vote);
}

@compute @workgroup_size(ATTACHMENT_COUNT_LANES)
fn profile_attachment_by_layer(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    var total = 0u;
    for (var index = lane; index < edge * edge; index += ATTACHMENT_COUNT_LANES) {
        total += attachment_vote(layer_voxel(index, group.y, edge));
    }
    reduce_votes(lane, total);
    // Each layer has one writer, including when its new count is zero.
    if (lane == 0u) {
        layer_counts[group.y] = attachment_votes[0];
    }
}
