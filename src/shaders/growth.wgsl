struct Cell {
    dissolved: f32,
    solid: f32,
}

@group(0) @binding(0) var<uniform> model: Model;
@group(0) @binding(1) var<storage, read> source: array<Cell>;
@group(0) @binding(2) var<storage, read_write> destination: array<Cell>;

fn edge() -> u32 { return model.grid.x; }

fn read_cell(i: u32) -> Cell { return source[i]; }

fn next_cell(center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) -> Cell {
    let neighbors = array(west, east, down, up, back, front);
    var flux = 0.0;
    var support = center.solid;
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let mobility = 1.0 - max(center.solid, neighbor.solid);
        flux += mobility * (neighbor.dissolved - center.dissolved);
        support = max(support, neighbor.solid);
    }
    let dissolved = center.dissolved + model.kinetics.x * flux;
    let available = max(dissolved - model.kinetics.y, 0.0);
    let nearby = array(west.solid, east.solid, down.solid, up.solid, back.solid, front.solid);
    let min_gradient = select(0.0, 1.25, model.grid.y == 2u);
    let attached = min(requested(model, center.solid, nearby, available, support, min_gradient), 1.0 - center.solid);
    return Cell(dissolved - attached, center.solid + attached);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    destination[index(p)] = next_cell(center, west, east, down, up, back, front);
}
