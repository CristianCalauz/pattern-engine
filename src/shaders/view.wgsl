struct View {
    viewport: vec4f, // width, height, orbit distance, yaw
    angle: vec4f,    // pitch, cutaway channel (0 for surface), grid size, slice position
    material: vec4f, // mineral index and padding
}

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> field: array<vec2f>;

@vertex fn triangle(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corners = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    return vec4f(corners[index], 0, 1);
}

fn at(q: vec3i) -> vec4f {
    let size = i32(view.angle.z);
    let p = vec3u(clamp(q, vec3i(0), vec3i(size - 1)));
    let n = u32(size);
    let index = (p.z * n + p.y) * n + p.x;
    if (view.material.x == 2.0) { return vec4f(field[2u * index], field[2u * index + 1u]); }
    return vec4f(field[index], vec2f(0.0));
}

fn solid(data: vec4f) -> f32 {
    return data.y + data.w;
}

fn calcite_fraction(data: vec4f) -> f32 {
    if (view.material.x == 2.0) {
        return data.w / max(solid(data), 1e-6);
    }
    return view.material.x;
}

fn grid_point(p: vec3f) -> vec3f {
    return (p * 0.5 + 0.5) * view.angle.z - 0.5;
}

fn nearest(p: vec3f) -> f32 {
    return solid(at(vec3i(round(grid_point(p)))));
}

fn sample_field(p: vec3f) -> vec4f {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    let f = fract(cell);
    let ab = mix(at(q), at(q + vec3i(1, 0, 0)), f.x);
    let cd = mix(at(q + vec3i(0, 1, 0)), at(q + vec3i(1, 1, 0)), f.x);
    let ef = mix(at(q + vec3i(0, 0, 1)), at(q + vec3i(1, 0, 1)), f.x);
    let gh = mix(at(q + vec3i(0, 1, 1)), at(q + vec3i(1, 1, 1)), f.x);
    return mix(mix(ab, cd, f.y), mix(ef, gh, f.y), f.z);
}

fn capsule(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    let offset = p - a;
    let axis = b - a;
    return length(offset - axis * clamp(dot(offset, axis) / dot(axis, axis), 0.0, 1.0));
}

fn shade(p: vec3f, direction: vec3f) -> vec3f {
    let e = 1.7 / view.angle.z;
    let x = vec3f(e, 0, 0);
    let y = vec3f(0, e, 0);
    let z = vec3f(0, 0, e);
    let gradient = vec3f(
        solid(sample_field(p - x)) - solid(sample_field(p + x)),
        solid(sample_field(p - y)) - solid(sample_field(p + y)),
        solid(sample_field(p - z)) - solid(sample_field(p + z)));
    let normal = normalize(gradient - direction * 0.0001);
    let key = normalize(vec3f(-0.47, 0.78, 0.51));
    let fill = normalize(vec3f(0.7, 0.24, -0.6));
    let diffuse = max(dot(normal, key), 0.0);
    let bounce = max(dot(normal, fill), 0.0);
    let reflection = max(dot(normal, normalize(key - direction)), 0.0);
    let rim = pow(1.0 - clamp(dot(normal, -direction), 0.0, 1.0), 3.0);
    let bands = 0.5 + 0.5 * sin(45.0 * (abs(p.y) + 0.17 * p.x - 0.1 * p.z));
    let calcite = calcite_fraction(sample_field(p));
    let deep = mix(vec3f(0.51, 0.30, 0.16), vec3f(0.31, 0.49, 0.66), calcite);
    let pale = mix(vec3f(0.87, 0.69, 0.47), vec3f(0.71, 0.86, 0.98), calcite);
    let highlight = mix(vec3f(0.95, 0.79, 0.55), vec3f(0.81, 0.94, 1.0), calcite);
    let stone = mix(deep, pale, diffuse);
    return stone * (0.50 + 0.38 * diffuse + 0.05 * bands) +
        vec3f(0.20, 0.34, 0.36) * bounce + highlight * pow(reflection, 14.0) * 0.38 +
        vec3f(0.28, 0.60, 0.55) * rim * 0.37;
}

@fragment fn crystal(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let uv = (pixel.xy - 0.5 * view.viewport.xy) / view.viewport.y;
    let yaw = view.viewport.w;
    let pitch = view.angle.x;
    let camera = view.viewport.z * vec3f(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch));
    let forward = normalize(-camera);
    let right = normalize(cross(forward, vec3f(0, 1, 0)));
    let up = cross(right, forward);
    let direction = normalize(forward + uv.x * right - uv.y * up);

    let mote = fract(sin(dot(floor(pixel.xy), vec2f(12.9898, 78.233))) * 43758.5453);
    var color = mix(vec3f(0.019, 0.047, 0.045), vec3f(0.089, 0.165, 0.138), exp(-4.2 * dot(uv, uv)));
    color += (mote - 0.5) * 0.026;
    let sign_safe = select(vec3f(-1.0), vec3f(1.0), direction >= vec3f(0));
    let inverse = sign_safe / max(abs(direction), vec3f(1e-5));
    let a = (-vec3f(1) - camera) * inverse;
    let b = (vec3f(1) - camera) * inverse;
    let lo = min(a, b);
    let hi = max(a, b);
    let entry = max(0.0, max(max(lo.x, lo.y), lo.z));
    let exit = min(min(hi.x, hi.y), hi.z);
    if (entry >= exit) { return vec4f(color, 1); }

    var start = entry;
    var limit = exit;
    let cut = view.angle.y > 0.5;
    let cut_at = (view.angle.w - camera.y) * inverse.y;
    let cut_visible = cut && cut_at > entry && cut_at < exit;
    if (cut) {
        if (direction.y < 0.0) { start = max(start, cut_at); }
        else { limit = min(limit, cut_at); }
    }
    if (cut_visible) {
        let p = camera + direction * cut_at;
        let data = sample_field(p);
        var dissolved = data.x;
        if (view.material.x == 2.0) {
            dissolved = select(data.x, data.z, view.angle.y == 2.0) / (1.0 - 0.92 * solid(data));
        }
        let amount = clamp(dissolved / 0.90, 0.0, 1.0);
        let low = vec3f(0.12, 0.13, 0.32);
        let high = vec3f(0.27, 0.78, 0.58);
        let contour = 0.04 * smoothstep(0.80, 1.0, cos(amount * 80.0));
        color = mix(low, high, amount) * 0.79 + contour;
        if (solid(data) >= 0.38) {
            let calcite = calcite_fraction(data);
            let inside = mix(vec3f(0.59, 0.34, 0.17), vec3f(0.28, 0.52, 0.67), calcite);
            let edge = mix(vec3f(0.98, 0.84, 0.57), vec3f(0.78, 0.92, 1.0), calcite);
            return vec4f(mix(inside, edge, solid(data)), 1);
        }
    }

    let delta = 1.45 / view.angle.z;
    var t = start;
    for (var i = 0u; i < 340u && t <= limit; i++) {
        let p = camera + direction * t;
        if (nearest(p) >= 0.08 && solid(sample_field(p)) >= 0.38) {
            var near = max(start, t - delta);
            var far = t;
            for (var j = 0u; j < 7u; j++) {
                let mid = 0.5 * (near + far);
                if (solid(sample_field(camera + direction * mid)) > 0.38) { far = mid; }
                else { near = mid; }
            }
            return vec4f(shade(camera + direction * (0.5 * (near + far)), direction), 1);
        }
        t += delta;
    }

    // A depth cue for the vessel under the crystal.
    let floor_t = (-0.97 - camera.y) * inverse.y;
    if (!cut_visible && floor_t >= entry && floor_t <= exit) {
        let p = camera + direction * floor_t;
        let p2 = p.xz;
        let glow = exp(-6.8 * dot(p2, p2));
        let axes = min(capsule(p2, vec2f(-0.72, 0.0), vec2f(0.72, 0.0)),
                       capsule(p2, vec2f(0.0, -0.72), vec2f(0.0, 0.72)));
        let target_ring = abs(length(p2) - 0.64);
        color += vec3f(0.12, 0.26, 0.18) * (0.45 * glow + 0.3 * (1.0 - smoothstep(0.002, 0.009, min(axes, target_ring))));
    }
    return vec4f(color, 1);
}
