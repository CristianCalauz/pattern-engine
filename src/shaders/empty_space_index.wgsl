fn block_index(block: vec3u, edge: u32) -> u32 {
    let blocks = (edge + 7u) / 8u;
    return (block.z * blocks + block.y) * blocks + block.x;
}
