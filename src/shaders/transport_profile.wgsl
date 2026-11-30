const TRANSPORT_LANES = 256u;
@group(1) @binding(2) var<storage, read_write> layer_flow: array<f32>;
var<workgroup> subtotals: array<f32, TRANSPORT_LANES>;

@compute @workgroup_size(TRANSPORT_LANES)
fn profile_layer_transport(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    let plane = group.y;
    if (plane == 0u || plane == edge) {
        // Both reflecting walls have no flux. Every interface overwrites its output.
        if (lane == 0u) { layer_flow[plane] = 0.0; }
        return;
    }
    var total = 0.0;
    for (var column = lane; column < edge * edge; column += TRANSPORT_LANES) {
        let lower = ((column / edge) * edge + plane - 1u) * edge + column % edge;
        // Positive flow enters the upper voxel from the lower voxel.
        total += face_flux(halite_voxel(lower + edge), halite_voxel(lower));
    }
    subtotals[lane] = total;
    for (var stride = TRANSPORT_LANES / 2u; stride > 0u; stride /= 2u) {
        workgroupBarrier();
        if (lane < stride) { subtotals[lane] += subtotals[lane + stride]; }
    }
    if (lane == 0u) { layer_flow[plane] = view.material.z * subtotals[0]; }
}
