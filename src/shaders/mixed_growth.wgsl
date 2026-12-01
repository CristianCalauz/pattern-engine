struct Cell {
    halite_dissolved: f32,
    halite_solid: f32,
    second_dissolved: f32,
    second_solid: f32,
}

struct Chamber {
    halite: Model,
    second: Model,
    attachment: vec4f, // Minimum gradients for halite and the second mineral.
}

@group(0) @binding(0) var<uniform> model: Chamber;
@group(0) @binding(1) var<storage, read> source: array<Cell>;
@group(0) @binding(2) var<storage, read_write> destination: array<Cell>;

const ORIGINAL = 0u;
const LIQUID_SHORTCUT = 1u;
const FACE_RATIO = 2u;
override MIXED_TRANSPORT = ORIGINAL;

fn edge() -> u32 { return model.halite.grid.x; }
fn reserved_x_tiles() -> u32 { return model.halite.grid.z; }

fn read_cell(i: u32) -> Cell { return source[i]; }

fn occupied(cell: Cell) -> f32 {
    return cell.halite_solid + cell.second_solid;
}

fn solid_amounts(cell: Cell) -> vec2f {
    return vec2f(cell.halite_solid, cell.second_solid);
}

fn dissolved_amounts(cell: Cell) -> vec2f {
    return vec2f(cell.halite_dissolved, cell.second_dissolved);
}

fn liquid_fraction(solid: vec2f) -> f32 {
    return pore_fraction(solid.x + solid.y);
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let dissolved = dissolved_amounts(center);
    let diffusion = vec2f(model.halite.kinetics.x, model.second.kinetics.x);
    let neighbors = array(west, east, down, up, back, front);
    if (MIXED_TRANSPORT == LIQUID_SHORTCUT &&
        max(max(occupied(west), occupied(east)), max(occupied(down), occupied(up))) == 0.0 &&
        max(max(occupied(back), occupied(front)), occupied(center)) == 0.0) {
        // Liquid fractions and face weights are one throughout the stencil.
        var flux = vec2f(0.0);
        for (var i = 0u; i < 6u; i++) {
            let neighbor = neighbors[i];
            flux += dissolved_amounts(neighbor) - dissolved;
        }
        let transported = dissolved + diffusion * flux;
        destination[index(p)] = Cell(transported.x, 0.0, transported.y, 0.0);
        return;
    }
    let liquid = liquid_fraction(solid_amounts(center));
    var level = vec2f(0.0);
    if (MIXED_TRANSPORT != FACE_RATIO) { level = dissolved / liquid; }
    var flux = vec2f(0.0);
    var support = solid_amounts(center);
    for (var i = 0u; i < 6u; i++) {
        let neighbor = neighbors[i];
        let other_liquid = liquid_fraction(solid_amounts(neighbor));
        let other = dissolved_amounts(neighbor);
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
        support = max(support, solid_amounts(neighbor));
    }
    let solids = array(solid_amounts(west), solid_amounts(east), solid_amounts(down), solid_amounts(up), solid_amounts(back), solid_amounts(front));
    grow(p, center, solids, liquid, dissolved + diffusion * flux, support);
}

fn grow(p: vec3u, center: Cell, solids: array<vec2f, 6>, liquid: f32, transported: vec2f, support: vec2f) {
    let available = max(transported - liquid * vec2f(model.halite.kinetics.y, model.second.kinetics.y), vec2f(0.0));
    let h = requested(model.halite, center.halite_solid,
        array(solids[0].x, solids[1].x, solids[2].x, solids[3].x, solids[4].x, solids[5].x),
        available.x, support.x, model.attachment.x);
    let other = requested(model.second, center.second_solid,
        array(solids[0].y, solids[1].y, solids[2].y, solids[3].y, solids[4].y, solids[5].y),
        available.y, support.y, model.attachment.y);
    let capacity = max(1.0 - (center.halite_solid + center.second_solid), 0.0);
    let attached = attachment_scale(capacity, h + other) * vec2f(h, other);
    destination[index(p)] = Cell(
        transported.x - attached.x, center.halite_solid + attached.x,
        transported.y - attached.y, center.second_solid + attached.y);
}
