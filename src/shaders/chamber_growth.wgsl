// A voxel's dissolved/solid pairs. The default buffer stores them together.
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

const INVERSE_ROOT = 1u;
const LIQUID_DIFFUSION = 2u;
const SPECIES_PLANES = 3u;
const NO_COPY = 4u;
const INLINE_TRANSPORT = 5u;
const INLINE_STATE = 6u;
override CHAMBER_VARIANT = 0u;

fn edge() -> u32 { return model.halite.grid.x; }
fn reserved_x_tiles() -> u32 { return 0u; }

fn pair_indices(i: u32) -> vec3u {
    if (CHAMBER_VARIANT == SPECIES_PLANES) {
        let cells = edge() * edge() * edge();
        return vec3u(i, i + cells, i + 2u * cells);
    }
    let first = 3u * i;
    return vec3u(first, first + 1u, first + 2u);
}

fn read_cell(i: u32) -> Cell {
    let pairs = pair_indices(i);
    return Cell(source[pairs.x], source[pairs.y], source[pairs.z]);
}

fn write_cell(i: u32, cell: Cell) {
    let pairs = pair_indices(i);
    destination[pairs.x] = cell.halite;
    destination[pairs.y] = cell.calcite;
    destination[pairs.z] = cell.fluorite;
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

fn reciprocal(liquid: f32) -> f32 {
    if (CHAMBER_VARIANT == INVERSE_ROOT) {
        // Pores are bounded away from zero, so this is 1 / liquid in real arithmetic.
        return inverseSqrt(liquid * liquid);
    }
    return 1.0 / liquid;
}

struct Transport {
    flux: vec3f,
    support: vec3f,
}

// Keep this as a separate WGSL function. The native sweep compares it against
// the same arithmetic written inline, which is much slower on the tested Vulkan driver.
fn exchange(state: Transport, neighbor: Cell, liquid: f32, level: vec3f) -> Transport {
    let solid = solids(neighbor);
    let other = pore_fraction(total(solid));
    let flux = min(liquid, other) * (dissolved(neighbor) * reciprocal(other) - level);
    return Transport(state.flux + flux, max(state.support, solid));
}

fn update(p: vec3u, center: Cell, west: Cell, east: Cell, down: Cell, up: Cell, back: Cell, front: Cell) {
    let neighbors = array(west, east, down, up, back, front);
    let center_solid = solids(center);
    let occupied = total(center_solid);
    let liquid = pore_fraction(occupied);
    let amount = dissolved(center);
    if (CHAMBER_VARIANT != NO_COPY && occupied == 0.0 && uniform_liquid(west, amount) && uniform_liquid(east, amount) &&
        uniform_liquid(down, amount) && uniform_liquid(up, amount) &&
        uniform_liquid(back, amount) && uniform_liquid(front, amount)) {
        // Identical liquid neighbors have zero flux and supply no attachment surface.
        write_cell(index(p), center);
        return;
    }
    let diffusion = vec3f(model.halite.kinetics.x, model.calcite.kinetics.x, model.fluorite.kinetics.x);
    if (CHAMBER_VARIANT == LIQUID_DIFFUSION && occupied == 0.0 &&
        total(solids(west)) == 0.0 && total(solids(east)) == 0.0 &&
        total(solids(down)) == 0.0 && total(solids(up)) == 0.0 &&
        total(solids(back)) == 0.0 && total(solids(front)) == 0.0) {
        // A stencil of liquid cells has unit pore fractions and zero attachment.
        var liquid_flux = vec3f(0.0);
        for (var j = 0u; j < 6u; j++) {
            liquid_flux += dissolved(neighbors[j]) - amount;
        }
        let result = amount + diffusion * liquid_flux;
        write_cell(index(p), Cell(vec2f(result.x, 0.0), vec2f(result.y, 0.0), vec2f(result.z, 0.0)));
        return;
    }
    let level = amount * reciprocal(liquid);
    var state = Transport(vec3f(0.0), center_solid);
    if (CHAMBER_VARIANT == INLINE_TRANSPORT) {
        var support = center_solid;
        var flux = vec3f(0.0);
        for (var j = 0u; j < 6u; j++) {
            let solid = solids(neighbors[j]);
            let other = pore_fraction(total(solid));
            flux += min(liquid, other) * (dissolved(neighbors[j]) * reciprocal(other) - level);
            support = max(support, solid);
        }
        state = Transport(flux, support);
    } else if (CHAMBER_VARIANT == INLINE_STATE) {
        for (var j = 0u; j < 6u; j++) {
            let solid = solids(neighbors[j]);
            let other = pore_fraction(total(solid));
            let flux = min(liquid, other) * (dissolved(neighbors[j]) * reciprocal(other) - level);
            state = Transport(state.flux + flux, max(state.support, solid));
        }
    } else {
        for (var j = 0u; j < 6u; j++) {
            state = exchange(state, neighbors[j], liquid, level);
        }
    }
    let saturation = vec3f(model.halite.kinetics.y, model.calcite.kinetics.y, model.fluorite.kinetics.y);
    let transported = amount + diffusion * state.flux;
    let available = max(transported - liquid * saturation, vec3f(0.0));
    let h = requested(model.halite, center_solid.x,
        array(west.halite.y, east.halite.y, down.halite.y, up.halite.y, back.halite.y, front.halite.y),
        available.x, state.support.x, model.min_gradients.x);
    let c = requested(model.calcite, center_solid.y,
        array(west.calcite.y, east.calcite.y, down.calcite.y, up.calcite.y, back.calcite.y, front.calcite.y),
        available.y, state.support.y, model.min_gradients.y);
    let f = requested(model.fluorite, center_solid.z,
        array(west.fluorite.y, east.fluorite.y, down.fluorite.y, up.fluorite.y, back.fluorite.y, front.fluorite.y),
        available.z, state.support.z, model.min_gradients.z);
    let demand = vec3f(h, c, f);
    let attached = demand * attachment_scale(max(1.0 - occupied, 0.0), total(demand));
    let remaining = transported - attached;
    let grown = center_solid + attached;
    write_cell(index(p), Cell(vec2f(remaining.x, grown.x), vec2f(remaining.y, grown.y), vec2f(remaining.z, grown.z)));
}
