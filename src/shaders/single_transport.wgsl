struct SingleCell {
    dissolved: f32,
    solid: f32,
}

fn diffuse_and_support(center: SingleCell, neighbors: array<SingleCell, 6>, diffusion: f32) -> vec2f {
    var flux = 0.0;
    var support = center.solid;
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let mobility = 1.0 - max(center.solid, neighbor.solid);
        flux += mobility * (neighbor.dissolved - center.dissolved);
        support = max(support, neighbor.solid);
    }
    return vec2f(center.dissolved + diffusion * flux, support);
}
