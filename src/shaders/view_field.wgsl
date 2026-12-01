struct View {
    viewport: vec4f, // width, height, orbit distance, yaw
    angle: vec4f,    // pitch, cutaway channel (0 for surface), grid size, slice position
    material: vec4f, // Field mode, difference scale, diffusion or beryl palette, saturation.
                    // Probes use diffusion, saturation, and pixel coordinates.
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> field: array<vec2f>;

fn cell_index(q: vec3i) -> u32 {
    let size = i32(view.angle.z);
    let p = vec3u(clamp(q, vec3i(0), vec3i(size - 1)));
    let n = u32(size);
    return (p.z * n + p.y) * n + p.x;
}

fn halite_voxel(index: u32) -> SingleCell {
    let data = field[index];
    return SingleCell(data.x, data.y);
}

struct AttachmentVoxel {
    dissolved: f32,
    support: f32,
    solid: f32,
    eligible: bool,
}

fn attachment_layer() -> i32 {
    return clamp(i32(floor((view.angle.w * 0.5 + 0.5) * view.angle.z)), 0, i32(view.angle.z) - 1);
}

fn attachment_face_indices(q: vec3i) -> array<u32, 6> {
    return array(
        cell_index(q - vec3i(1, 0, 0)), cell_index(q + vec3i(1, 0, 0)),
        cell_index(q - vec3i(0, 1, 0)), cell_index(q + vec3i(0, 1, 0)),
        cell_index(q - vec3i(0, 0, 1)), cell_index(q + vec3i(0, 0, 1)),
    );
}

fn attachment_neighbors(indices: array<u32, 6>) -> array<SingleCell, 6> {
    return array(
        halite_voxel(indices[0]), halite_voxel(indices[1]),
        halite_voxel(indices[2]), halite_voxel(indices[3]),
        halite_voxel(indices[4]), halite_voxel(indices[5]),
    );
}

fn attachment_voxel(q: vec3i, coefficients: vec2f) -> AttachmentVoxel {
    let center = halite_voxel(cell_index(q));
    let neighbors = attachment_neighbors(attachment_face_indices(q));
    return classify_attachment(center, neighbors, coefficients);
}

fn classify_attachment(center: SingleCell, neighbors: array<SingleCell, 6>, coefficients: vec2f) -> AttachmentVoxel {
    let transport = diffuse_and_support(center, neighbors, coefficients.x);
    let eligible = reaches_attachment(center.solid, transport.x > coefficients.y, transport.y);
    return AttachmentVoxel(transport.x, transport.y, center.solid, eligible);
}
