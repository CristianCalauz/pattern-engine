struct Model {
    grid: vec4u,
    kinetics: vec4f,
    facets: array<vec4f, 4>,
}

fn into_crystal(model: Model, normal: vec3f, min_gradient: f32) -> f32 {
    let magnitude = length(normal);
    if (magnitude < 1e-6) { return 1.0; }
    let first = model.facets[0];
    var projections: vec3f;
    if (model.grid.y == 0u) {
        let c = first.x;
        let s = first.z;
        projections = vec3f(c * normal.x + s * normal.z, normal.y, -s * normal.x + c * normal.z);
    } else {
        projections = vec3f(dot(first.xyz, normal), dot(model.facets[1].xyz, normal), dot(model.facets[2].xyz, normal));
    }
    let local = abs(projections);
    var peak = max(max(local.x, local.y), local.z);
    if (model.grid.y == 2u) {
        peak = max(peak, abs(dot(model.facets[3].xyz, normal)));
    }
    var misalignment: f32;
    if (magnitude < min_gradient) {
        misalignment = (magnitude - peak) / min_gradient;
    } else {
        misalignment = 1.0 - peak / magnitude;
    }
    return 1.0 + model.kinetics.w * max(0.0, misalignment);
}

const ATTACHMENT_MIN_SUPPORT = 0.08;

fn attachment_contact(support: f32) -> f32 {
    return max(0.0, (support - ATTACHMENT_MIN_SUPPORT) / 0.92);
}

fn reaches_attachment(solid: f32, available: f32, contact: f32) -> bool {
    return !(available <= 0.0 || contact <= 0.0 || solid >= 1.0);
}

fn requested(model: Model, solid: f32, neighbors: array<f32, 6>, available: f32, support: f32, min_gradient: f32) -> f32 {
    let contact = attachment_contact(support);
    if (!reaches_attachment(solid, available, contact)) { return 0.0; }
    let normal = vec3f(neighbors[0] - neighbors[1], neighbors[2] - neighbors[3], neighbors[4] - neighbors[5]);
    var face_contact = contact;
    if (model.grid.y == 1u) {
        let backing = neighbors[0] + neighbors[1] + neighbors[2] + neighbors[3] + neighbors[4] + neighbors[5];
        face_contact *= min(backing / 3.0, 1.0);
    }
    return min(available, model.kinetics.z * available * face_contact * into_crystal(model, normal, min_gradient));
}
