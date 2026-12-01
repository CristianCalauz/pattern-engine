@group(0) @binding(0) var original: texture_2d<f32>;
@group(0) @binding(1) var candidate: texture_2d<f32>;

struct Difference {
    pixels: atomic<u32>,
    max_byte_error: atomic<u32>,
}

@group(0) @binding(2) var<storage, read_write> result: Difference;

@compute @workgroup_size(8, 8)
fn compare_pixels(@builtin(global_invocation_id) pixel: vec3u) {
    if (any(pixel.xy >= textureDimensions(original))) { return; }
    let p = vec2i(pixel.xy);
    let bytes = vec4u(round(abs(textureLoad(original, p, 0) - textureLoad(candidate, p, 0)) * 255.0));
    let worst = max(max(bytes.x, bytes.y), max(bytes.z, bytes.w));
    if (worst > 0u) {
        atomicAdd(&result.pixels, 1u);
        atomicMax(&result.max_byte_error, worst);
    }
}
