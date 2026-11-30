struct Cell {
    halite_dissolved: f32,
    halite_solid: f32,
    calcite_dissolved: f32,
    calcite_solid: f32,
}

struct Chamber {
    halite: Model,
    calcite: Model,
}

@group(0) @binding(0) var<uniform> model: Chamber;
@group(0) @binding(1) var<storage, read> source: array<Cell>;
@group(0) @binding(2) var<storage, read_write> destination: array<Cell>;

fn edge() -> u32 { return model.halite.grid.x; }

fn liquid_fraction(cell: Cell) -> f32 {
    return 1.0 - 0.92 * (cell.halite_solid + cell.calcite_solid);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let neighbors = array(west, east, down, up, back, front);
    let liquid = liquid_fraction(center);
    let dissolved = vec2f(center.halite_dissolved, center.calcite_dissolved);
    let level = dissolved / liquid;
    var flux = vec2f(0.0);
    var support = vec2f(center.halite_solid, center.calcite_solid);
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let other_liquid = liquid_fraction(neighbor);
        let other_level = vec2f(neighbor.halite_dissolved, neighbor.calcite_dissolved) / other_liquid;
        flux += min(liquid, other_liquid) * (other_level - level);
        support = max(support, vec2f(neighbor.halite_solid, neighbor.calcite_solid));
    }
    let transported = dissolved + vec2f(model.halite.kinetics.x, model.calcite.kinetics.x) * flux;
    let available = max(transported - liquid * vec2f(model.halite.kinetics.y, model.calcite.kinetics.y), vec2f(0.0));
    let h = requested(model.halite, center.halite_solid,
        array(west.halite_solid, east.halite_solid, down.halite_solid, up.halite_solid, back.halite_solid, front.halite_solid),
        available.x, support.x);
    let c = requested(model.calcite, center.calcite_solid,
        array(west.calcite_solid, east.calcite_solid, down.calcite_solid, up.calcite_solid, back.calcite_solid, front.calcite_solid),
        available.y, support.y);
    let capacity = max(1.0 - (center.halite_solid + center.calcite_solid), 0.0);
    var scale = 1.0;
    if (h + c > capacity) { scale = capacity / (h + c); }
    let attached = scale * vec2f(h, c);
    destination[index(p)] = Cell(
        transported.x - attached.x, center.halite_solid + attached.x,
        transported.y - attached.y, center.calcite_solid + attached.y);
}
