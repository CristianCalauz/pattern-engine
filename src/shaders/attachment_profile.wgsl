override ATTACHMENT_COUNT_LANES: u32 = 64u;

@group(1) @binding(0) var<storage, read_write> attachment_counts: array<atomic<u32>>;
@group(1) @binding(1) var<storage, read_write> layer_counts: array<u32>;

var<workgroup> attachment_votes: array<u32, ATTACHMENT_COUNT_LANES>;

fn attachment_vote(index: u32, layer: u32, edge: u32) -> u32 {
    let q = vec3i(i32(index % edge), i32(layer), i32(index / edge));
    return select(0u, 1u, attachment_voxel(q, view.material.zw).eligible);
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

@compute @workgroup_size(ATTACHMENT_COUNT_LANES)
fn profile_attachment(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    var vote = 0u;
    if (id.x < edge * edge) {
        vote = attachment_vote(id.x, id.y, edge);
    }
    reduce_votes(lane, vote);
    // Each row of workgroups reduces into its own layer counter.
    if (lane == 0u && attachment_votes[0] > 0u) {
        atomicAdd(&attachment_counts[id.y], attachment_votes[0]);
    }
}

@compute @workgroup_size(ATTACHMENT_COUNT_LANES)
fn profile_attachment_by_layer(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    var total = 0u;
    for (var index = lane; index < edge * edge; index += ATTACHMENT_COUNT_LANES) {
        total += attachment_vote(index, group.y, edge);
    }
    reduce_votes(lane, total);
    // Each layer has one writer, including when its new count is zero.
    if (lane == 0u) {
        layer_counts[group.y] = attachment_votes[0];
    }
}
