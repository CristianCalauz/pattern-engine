@group(0) @binding(2) var<storage, read_write> flags: array<u32>;

var<workgroup> occupied: atomic<u32>;

@compute @workgroup_size(64)
fn build_blocks(@builtin(workgroup_id) block: vec3u, @builtin(local_invocation_index) lane: u32) {
    if (lane == 0u) { atomicStore(&occupied, 0u); }
    workgroupBarrier();
    let n = u32(view.angle.z);
    for (var i = lane; i < 512u; i += 64u) {
        let p = block * 8u + vec3u(i % 8u, (i / 8u) % 8u, i / 64u);
        if (all(p < vec3u(n))) {
            let index = 3u * ((p.z * n + p.y) * n + p.x);
            let solid = field[index].y + field[index + 1u].y + field[index + 2u].y;
            // Round outward from the fragment's 0.08 threshold.
            if (solid >= 0.0799) {
                atomicStore(&occupied, 1u);
                break;
            }
        }
    }
    workgroupBarrier();
    if (lane == 0u) {
        flags[block_index(block, n)] = atomicLoad(&occupied);
    }
}
