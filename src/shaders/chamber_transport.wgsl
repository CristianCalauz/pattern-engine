fn pore_fraction(solid: f32) -> f32 {
    return 1.0 - 0.92 * solid;
}

fn attachment_scale(capacity: f32, requested_total: f32) -> f32 {
    if (requested_total > capacity) { return capacity / requested_total; }
    return 1.0;
}
