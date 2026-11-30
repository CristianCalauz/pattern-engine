override PROFILE_TILE_X: u32 = 32u;
override PROFILE_TILE_Z: u32 = 2u;
override PROFILE_TILE_LANES = PROFILE_TILE_X * PROFILE_TILE_Z;

struct TileTotal {
    votes: u32,
    flow: f32,
}

@group(1) @binding(0) var<storage, read_write> tiles: array<TileTotal>;
@group(1) @binding(1) var<storage, read_write> profiles: array<u32>;
var<workgroup> tile_work: array<TileTotal, PROFILE_TILE_LANES>;

fn reduce_profile_tile(lane: u32, subtotal: TileTotal) {
    tile_work[lane] = subtotal;
    for (var stride = PROFILE_TILE_LANES / 2u; stride > 0u; stride /= 2u) {
        workgroupBarrier();
        if (lane < stride) {
            let neighbor = tile_work[lane + stride];
            tile_work[lane].votes += neighbor.votes;
            tile_work[lane].flow += neighbor.flow;
        }
    }
}

fn tile_grid(edge: u32) -> vec2u {
    let tile = vec2u(PROFILE_TILE_X, PROFILE_TILE_Z);
    return (vec2u(edge) + tile - 1u) / tile;
}

@compute @workgroup_size(PROFILE_TILE_X, 1, PROFILE_TILE_Z)
fn profile_fused_tiles(
    @builtin(global_invocation_id) id: vec3u,
    @builtin(workgroup_id) group: vec3u,
    @builtin(local_invocation_index) lane: u32,
) {
    let edge = u32(view.angle.z);
    var subtotal = TileTotal(0u, 0.0);
    if (id.x < edge && id.z < edge) {
        let position = vec3i(id);
        let center = halite_voxel(cell_index(position));
        let neighbors = attachment_neighbors(attachment_face_indices(position));
        let voxel = classify_attachment(center, neighbors, view.material.zw);
        subtotal.votes = select(0u, 1u, voxel.eligible);
        // The Y− neighbor is already loaded. This voxel owns the face below it.
        subtotal.flow = face_flux(center, neighbors[2]);
    }
    reduce_profile_tile(lane, subtotal);
    if (lane == 0u) {
        let grid = tile_grid(edge);
        let index = (group.y * grid.y + group.z) * grid.x + group.x;
        tiles[index] = tile_work[0];
    }
}

@compute @workgroup_size(PROFILE_TILE_LANES)
fn profile_merge_tiles(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let edge = u32(view.angle.z);
    let grid = tile_grid(edge);
    let tiles_per_layer = grid.x * grid.y;
    let first = group.y * tiles_per_layer;
    var subtotal = TileTotal(0u, 0.0);
    for (var offset = lane; offset < tiles_per_layer; offset += PROFILE_TILE_LANES) {
        let tile = tiles[first + offset];
        subtotal.votes += tile.votes;
        subtotal.flow += tile.flow;
    }
    reduce_profile_tile(lane, subtotal);
    if (lane == 0u) {
        profiles[group.y] = tile_work[0].votes;
        // Counts precede flow in the copied buffer. The top wall has no owning voxel.
        profiles[edge + group.y] = bitcast<u32>(view.material.z * tile_work[0].flow);
        if (group.y == 0u) { profiles[2u * edge] = 0u; }
    }
}
