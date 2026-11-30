// Included by the native benchmark when the device has subgroup operations.
var<workgroup> subgroup_tile_total: atomic<u32>;

@compute @workgroup_size(ATTACHMENT_TILE_X, 1, ATTACHMENT_TILE_Z)
fn profile_attachment_subgroup_tile(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    // Padded lanes contribute zero and still participate in the collective and barrier.
    let subtotal = subgroupAdd(rectangular_vote(id));
    let leader = subgroupBroadcastFirst(lane);
    if (lane == leader && subtotal > 0u) {
        atomicAdd(&subgroup_tile_total, subtotal);
    }
    workgroupBarrier();
    if (lane == 0u) {
        let total = atomicLoad(&subgroup_tile_total);
        if (total > 0u) {
            atomicAdd(&attachment_counts[id.y], total);
        }
    }
}

@compute @workgroup_size(ATTACHMENT_TILE_X, 1, ATTACHMENT_TILE_Z)
fn profile_attachment_subgroup_direct(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let subtotal = subgroupAdd(rectangular_vote(id));
    let leader = subgroupBroadcastFirst(lane);
    if (lane == leader && subtotal > 0u) {
        atomicAdd(&attachment_counts[id.y], subtotal);
    }
}
