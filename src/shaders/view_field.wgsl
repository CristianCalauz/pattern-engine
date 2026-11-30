struct View {
    viewport: vec4f, // width, height, orbit distance, yaw
    angle: vec4f,    // pitch, cutaway channel (0 for surface), grid size, slice position
    material: vec4f, // mode and scale, or probe diffusion and saturation. Last pair holds pixel or transport data.
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> field: array<vec2f>;

fn cell_index(q: vec3i) -> u32 {
    let size = i32(view.angle.z);
    let p = vec3u(clamp(q, vec3i(0), vec3i(size - 1)));
    let n = u32(size);
    return (p.z * n + p.y) * n + p.x;
}

fn halite_voxel(q: vec3i) -> SingleCell {
    let data = field[cell_index(q)];
    return SingleCell(data.x, data.y);
}

struct AttachmentVoxel {
    index: vec3i,
    dissolved: f32,
    support: f32,
    solid: f32,
    eligible: bool,
}

fn attachment_layer() -> i32 {
    return clamp(i32(floor((view.angle.w * 0.5 + 0.5) * view.angle.z)), 0, i32(view.angle.z) - 1);
}

fn attachment_voxel(q: vec3i, coefficients: vec2f) -> AttachmentVoxel {
    let center = halite_voxel(q);
    let transport = diffuse_and_support(center, array(
        halite_voxel(q - vec3i(1, 0, 0)), halite_voxel(q + vec3i(1, 0, 0)),
        halite_voxel(q - vec3i(0, 1, 0)), halite_voxel(q + vec3i(0, 1, 0)),
        halite_voxel(q - vec3i(0, 0, 1)), halite_voxel(q + vec3i(0, 0, 1)),
    ), coefficients.x);
    let available = max(transport.x - coefficients.y, 0.0);
    let eligible = reaches_attachment(center.solid, available, transport.y);
    return AttachmentVoxel(q, transport.x, transport.y, center.solid, eligible);
}
