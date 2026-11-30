const ATTACHMENT_COUNT_LANES = 64u;

@group(1) @binding(0) var<storage, read_write> attachment_count: atomic<u32>;

var<workgroup> attachment_votes: array<u32, ATTACHMENT_COUNT_LANES>;

@compute @workgroup_size(ATTACHMENT_COUNT_LANES)
fn count_attachment(@builtin(global_invocation_id) id: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    var vote = 0u;
    if (id.x < edge * edge) {
        let q = vec3i(i32(id.x % edge), attachment_layer(), i32(id.x / edge));
        vote = select(0u, 1u, attachment_voxel(q, view.material.zw).eligible);
    }
    attachment_votes[lane] = vote;
    for (var stride = ATTACHMENT_COUNT_LANES / 2u; stride > 0u; stride /= 2u) {
        workgroupBarrier();
        if (lane < stride) {
            attachment_votes[lane] += attachment_votes[lane + stride];
        }
    }
    // Publish at most one atomic addition per workgroup.
    if (lane == 0u && attachment_votes[0] > 0u) {
        atomicAdd(&attachment_count, attachment_votes[0]);
    }
}
