// Three consecutive dissolved/solid pairs, with a 24-byte storage stride.
struct Cell {
    halite: vec2f,
    calcite: vec2f,
    fluorite: vec2f,
}

struct Chamber {
    halite: Model,
    calcite: Model,
    fluorite: Model,
    min_gradients: vec4f,
}

@group(0) @binding(0) var<uniform> model: Chamber;
@group(0) @binding(1) var<storage, read> source: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> destination: array<vec2f>;

fn edge() -> u32 { return model.halite.grid.x; }

fn read_cell(i: u32) -> Cell {
    let first = 3u * i;
    return Cell(source[first], source[first + 1u], source[first + 2u]);
}

fn write_cell(i: u32, cell: Cell) {
    let first = 3u * i;
    destination[first] = cell.halite;
    destination[first + 1u] = cell.calcite;
    destination[first + 2u] = cell.fluorite;
}

fn solids(cell: Cell) -> vec3f {
    return vec3f(cell.halite.y, cell.calcite.y, cell.fluorite.y);
}

fn dissolved(cell: Cell) -> vec3f {
    return vec3f(cell.halite.x, cell.calcite.x, cell.fluorite.x);
}

fn total(solid: vec3f) -> f32 {
    return solid.x + solid.y + solid.z;
}

fn uniform_liquid(cell: Cell, amount: vec3f) -> bool {
    return total(solids(cell)) == 0.0 && all(dissolved(cell) == amount);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let neighbors = array(west, east, down, up, back, front);
    let center_solid = solids(center);
    let occupied = total(center_solid);
    let liquid = pore_fraction(occupied);
    let amount = dissolved(center);
    if (occupied == 0.0 && uniform_liquid(west, amount) && uniform_liquid(east, amount) &&
        uniform_liquid(down, amount) && uniform_liquid(up, amount) &&
        uniform_liquid(back, amount) && uniform_liquid(front, amount)) {
        // Identical liquid neighbors have zero flux and supply no attachment surface.
        write_cell(index(p), center);
        return;
    }
    let level = amount * (1.0 / liquid);
    var support = center_solid;
    var flux = vec3f(0.0);
    for (var j = 0u; j < 6u; j++) {
        let solid = solids(neighbors[j]);
        let other = pore_fraction(total(solid));
        flux += min(liquid, other) * (dissolved(neighbors[j]) * (1.0 / other) - level);
        support = max(support, solid);
    }
    let diffusion = vec3f(model.halite.kinetics.x, model.calcite.kinetics.x, model.fluorite.kinetics.x);
    let saturation = vec3f(model.halite.kinetics.y, model.calcite.kinetics.y, model.fluorite.kinetics.y);
    let transported = amount + diffusion * flux;
    let available = max(transported - liquid * saturation, vec3f(0.0));
    let h = requested(model.halite, center_solid.x,
        array(west.halite.y, east.halite.y, down.halite.y, up.halite.y, back.halite.y, front.halite.y),
        available.x, support.x, model.min_gradients.x);
    let c = requested(model.calcite, center_solid.y,
        array(west.calcite.y, east.calcite.y, down.calcite.y, up.calcite.y, back.calcite.y, front.calcite.y),
        available.y, support.y, model.min_gradients.y);
    let f = requested(model.fluorite, center_solid.z,
        array(west.fluorite.y, east.fluorite.y, down.fluorite.y, up.fluorite.y, back.fluorite.y, front.fluorite.y),
        available.z, support.z, model.min_gradients.z);
    let demand = vec3f(h, c, f);
    let attached = demand * attachment_scale(max(1.0 - occupied, 0.0), total(demand));
    let remaining = transported - attached;
    let grown = center_solid + attached;
    write_cell(index(p), Cell(vec2f(remaining.x, grown.x), vec2f(remaining.y, grown.y), vec2f(remaining.z, grown.z)));
}
