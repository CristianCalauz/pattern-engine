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

const ORIGINAL = 0u;
const LIQUID_SHORTCUT = 1u;
const FACE_RATIO = 2u;
override MIXED_TRANSPORT = ORIGINAL;

fn edge() -> u32 { return model.halite.grid.x; }

fn occupied(cell: Cell) -> f32 {
    return cell.halite_solid + cell.calcite_solid;
}

fn liquid_fraction(cell: Cell) -> f32 {
    return 1.0 - 0.92 * occupied(cell);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let dissolved = vec2f(center.halite_dissolved, center.calcite_dissolved);
    let diffusion = vec2f(model.halite.kinetics.x, model.calcite.kinetics.x);
    let neighbors = array(west, east, down, up, back, front);
    if (MIXED_TRANSPORT == LIQUID_SHORTCUT &&
        max(max(occupied(west), occupied(east)), max(occupied(down), occupied(up))) == 0.0 &&
        max(max(occupied(back), occupied(front)), occupied(center)) == 0.0) {
        // Liquid fractions and face weights are one throughout the stencil.
        var flux = vec2f(0.0);
        for (var i = 0u; i < 6u; i++) {
            let neighbor = neighbors[i];
            flux += vec2f(neighbor.halite_dissolved, neighbor.calcite_dissolved) - dissolved;
        }
        let transported = dissolved + diffusion * flux;
        destination[index(p)] = Cell(transported.x, 0.0, transported.y, 0.0);
        return;
    }
    let liquid = liquid_fraction(center);
    var level = vec2f(0.0);
    if (MIXED_TRANSPORT != FACE_RATIO) { level = dissolved / liquid; }
    var flux = vec2f(0.0);
    var support = vec2f(center.halite_solid, center.calcite_solid);
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let other_liquid = liquid_fraction(neighbor);
        let other = vec2f(neighbor.halite_dissolved, neighbor.calcite_dissolved);
        let mobility = min(liquid, other_liquid);
        if (MIXED_TRANSPORT == FACE_RATIO) {
            // The smaller liquid fraction cancels one of the denominators.
            // Both minerals use the same ratio for this face.
            let inverse = 1.0 / max(liquid, other_liquid);
            let ratio = mobility * inverse;
            let weights = select(vec2f(1.0, ratio), vec2f(ratio, 1.0), liquid < other_liquid);
            flux += other * weights.x - dissolved * weights.y;
        } else {
            flux += mobility * (other / other_liquid - level);
        }
        support = max(support, vec2f(neighbor.halite_solid, neighbor.calcite_solid));
    }
    let transported = dissolved + diffusion * flux;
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
