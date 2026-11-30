struct View {
    viewport: vec4f, // width, height, orbit distance, yaw
    angle: vec4f,    // pitch, cutaway channel (0 for surface), grid size, slice position
    material: vec4f, // mode and scale, or probe diffusion and saturation. Last pair holds pixel or transport data.
}

const PROFILE_SAMPLES = 64u;
const ATTACHMENT_CUT = 4.0;

@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> field: array<vec2f>;
@group(1) @binding(0) var<storage, read> isolated_field: array<vec2f>;
@group(1) @binding(1) var<storage, read_write> attachment_sample: array<vec4f>;
@group(2) @binding(0) var<storage, read_write> samples: array<vec4f>;
@group(2) @binding(1) var<uniform> endpoints: vec4f; // start X/Z, end X/Z

@vertex fn triangle(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    let corners = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    return vec4f(corners[index], 0, 1);
}

fn cell_index(q: vec3i) -> u32 {
    let size = i32(view.angle.z);
    let p = vec3u(clamp(q, vec3i(0), vec3i(size - 1)));
    let n = u32(size);
    return (p.z * n + p.y) * n + p.x;
}

fn field_cell(index: u32) -> vec4f {
    let mode = u32(view.material.x);
    if (mode >= 3u) {
        let stride = mode - 1u;
        let halite = field[stride * index];
        let calcite = field[stride * index + 1u];
        var fluorite = vec2f(0.0);
        if (stride == 3u) { fluorite = field[stride * index + 2u]; }
        let amounts = vec3f(halite.x, calcite.x, fluorite.x);
        let channel = u32(max(view.angle.y - 1.0, 0.0));
        return vec4f(halite.y, calcite.y, fluorite.y, amounts[channel]);
    }
    let data = field[index];
    var composition = vec3f(0.0);
    composition[mode] = data.y;
    return vec4f(composition, data.x);
}

fn at(q: vec3i) -> vec4f {
    return field_cell(cell_index(q));
}

fn solid(data: vec4f) -> f32 {
    return data.x + data.y + data.z;
}

fn liquid_fraction(occupancy: f32) -> f32 {
    return 1.0 - 0.92 * occupancy;
}

fn proportions(data: vec4f) -> vec3f {
    return data.xyz / max(solid(data), 1e-6);
}

fn phase_color(parts: vec3f, halite: vec3f, calcite: vec3f, fluorite: vec3f) -> vec3f {
    return parts.x * halite + parts.y * calcite + parts.z * fluorite;
}

fn grid_point(p: vec3f) -> vec3f {
    return (p * 0.5 + 0.5) * view.angle.z - 0.5;
}

fn halite_voxel(q: vec3i) -> SingleCell {
    let data = field[cell_index(q)];
    return SingleCell(data.x, data.y);
}

struct AttachmentVoxel {
    index: vec3i,
    dissolved: f32,
    support: f32,
    solid: f32,
    eligible: bool,
}

fn attachment_at(p: vec3f, coefficients: vec2f) -> AttachmentVoxel {
    let q = clamp(vec3i(floor(grid_point(p) + 0.5)), vec3i(0), vec3i(i32(view.angle.z) - 1));
    let center = halite_voxel(q);
    let transport = diffuse_and_support(center, array(
        halite_voxel(q - vec3i(1, 0, 0)), halite_voxel(q + vec3i(1, 0, 0)),
        halite_voxel(q - vec3i(0, 1, 0)), halite_voxel(q + vec3i(0, 1, 0)),
        halite_voxel(q - vec3i(0, 0, 1)), halite_voxel(q + vec3i(0, 0, 1)),
    ), coefficients.x);
    let available = max(transport.x - coefficients.y, 0.0);
    let eligible = reaches_attachment(center.solid, available, attachment_contact(transport.y));
    return AttachmentVoxel(q, transport.x, transport.y, center.solid, eligible);
}

fn attachment_color(p: vec3f) -> vec3f {
    let voxel = attachment_at(p, view.material.zw);
    if (voxel.eligible) {
        return vec3f(0.34, 0.87, 0.66);
    }
    return select(vec3f(0.05, 0.11, 0.10), vec3f(0.70, 0.43, 0.24), voxel.solid >= 0.38);
}

fn nearest(p: vec3f) -> f32 {
    return solid(at(vec3i(round(grid_point(p)))));
}

fn trilinear(corners: array<vec4f, 8>, f: vec3f) -> vec4f {
    let ab = mix(corners[0], corners[1], f.x);
    let cd = mix(corners[2], corners[3], f.x);
    let ef = mix(corners[4], corners[5], f.x);
    let gh = mix(corners[6], corners[7], f.x);
    return mix(mix(ab, cd, f.y), mix(ef, gh, f.y), f.z);
}

fn sample_field(p: vec3f) -> vec4f {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    return trilinear(array(
        at(q), at(q + vec3i(1, 0, 0)), at(q + vec3i(0, 1, 0)), at(q + vec3i(1, 1, 0)),
        at(q + vec3i(0, 0, 1)), at(q + vec3i(1, 0, 1)), at(q + vec3i(0, 1, 1)), at(q + vec3i(1, 1, 1)),
    ), fract(cell));
}

fn paired_amounts(q: vec3i) -> vec4f {
    let index = cell_index(q);
    let chamber = field_cell(index);
    let stride = u32(view.material.x) - 1u;
    let mineral = u32(view.angle.y) - 1u;
    // Each matching control contains just the selected mineral.
    let alone = isolated_field[stride * index + mineral];
    return vec4f(chamber.w, solid(chamber), alone);
}

fn sample_trials(p: vec3f) -> vec4f {
    let cell = grid_point(p);
    let q = vec3i(floor(cell));
    let data = trilinear(array(
        paired_amounts(q), paired_amounts(q + vec3i(1, 0, 0)),
        paired_amounts(q + vec3i(0, 1, 0)), paired_amounts(q + vec3i(1, 1, 0)),
        paired_amounts(q + vec3i(0, 0, 1)), paired_amounts(q + vec3i(1, 0, 1)),
        paired_amounts(q + vec3i(0, 1, 1)), paired_amounts(q + vec3i(1, 1, 1)),
    ), fract(cell));
    let shared_liquid = liquid_fraction(data.y);
    let isolated_liquid = liquid_fraction(data.w);
    return vec4f(data.x / shared_liquid, data.z / isolated_liquid, shared_liquid, isolated_liquid);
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
    let parts = proportions(sample_field(p));
    let deep = phase_color(parts, vec3f(0.51, 0.30, 0.16), vec3f(0.31, 0.49, 0.66), vec3f(0.36, 0.17, 0.52));
    let pale = phase_color(parts, vec3f(0.87, 0.69, 0.47), vec3f(0.71, 0.86, 0.98), vec3f(0.77, 0.56, 0.96));
    let highlight = phase_color(parts, vec3f(0.95, 0.79, 0.55), vec3f(0.81, 0.94, 1.0), vec3f(0.92, 0.76, 1.0));
    let stone = mix(deep, pale, diffuse);
    return stone * (0.50 + 0.38 * diffuse + 0.05 * bands) +
        vec3f(0.20, 0.34, 0.36) * bounce + highlight * pow(reflection, 14.0) * 0.38 +
        vec3f(0.28, 0.60, 0.55) * rim * 0.37;
}

struct ChamberRay {
    uv: vec2f,
    camera: vec3f,
    direction: vec3f,
    inverse: vec3f,
    entry: f32,
    exit: f32,
}

fn chamber_ray(pixel: vec2f) -> ChamberRay {
    let uv = (pixel - 0.5 * view.viewport.xy) / view.viewport.y;
    let yaw = view.viewport.w;
    let pitch = view.angle.x;
    let camera = view.viewport.z * vec3f(sin(yaw) * cos(pitch), sin(pitch), cos(yaw) * cos(pitch));
    let forward = normalize(-camera);
    let right = normalize(cross(forward, vec3f(0, 1, 0)));
    let up = cross(right, forward);
    let direction = normalize(forward + uv.x * right - uv.y * up);

    let sign_safe = select(vec3f(-1.0), vec3f(1.0), direction >= vec3f(0));
    let inverse = sign_safe / max(abs(direction), vec3f(1e-5));
    let a = (-vec3f(1) - camera) * inverse;
    let b = (vec3f(1) - camera) * inverse;
    let lo = min(a, b);
    let hi = max(a, b);
    let entry = max(0.0, max(max(lo.x, lo.y), lo.z));
    let exit = min(min(hi.x, hi.y), hi.z);
    return ChamberRay(uv, camera, direction, inverse, entry, exit);
}

fn slice_distance(ray: ChamberRay) -> f32 {
    return (view.angle.w - ray.camera.y) * ray.inverse.y;
}

fn hits_slice(ray: ChamberRay, distance: f32) -> bool {
    return distance > ray.entry && distance < ray.exit;
}

fn background(pixel: vec2f, uv: vec2f) -> vec3f {
    let mote = fract(sin(dot(floor(pixel), vec2f(12.9898, 78.233))) * 43758.5453);
    let color = mix(vec3f(0.019, 0.047, 0.045), vec3f(0.089, 0.165, 0.138), exp(-4.2 * dot(uv, uv)));
    return color + (mote - 0.5) * 0.026;
}

@fragment fn crystal(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let ray = chamber_ray(pixel.xy);
    let camera = ray.camera;
    let direction = ray.direction;
    let inverse = ray.inverse;
    let entry = ray.entry;
    let exit = ray.exit;
    var color = background(pixel.xy, ray.uv);
    if (entry >= exit) { return vec4f(color, 1); }

    var start = entry;
    var limit = exit;
    let cut = view.angle.y > 0.5;
    let cut_at = slice_distance(ray);
    let cut_visible = cut && hits_slice(ray, cut_at);
    if (cut) {
        if (direction.y < 0.0) { start = max(start, cut_at); }
        else { limit = min(limit, cut_at); }
    }
    if (cut_visible) {
        let p = camera + direction * cut_at;
        if (view.angle.y == ATTACHMENT_CUT && view.material.x == 0.0) {
            return vec4f(attachment_color(p), 1);
        }
        let data = sample_field(p);
        var dissolved = data.w;
        if (view.material.x >= 3.0) {
            dissolved /= liquid_fraction(solid(data));
        }
        let amount = clamp(dissolved / 0.90, 0.0, 1.0);
        let low = vec3f(0.12, 0.13, 0.32);
        let high = vec3f(0.27, 0.78, 0.58);
        let contour = 0.04 * smoothstep(0.80, 1.0, cos(amount * 80.0));
        color = mix(low, high, amount) * 0.79 + contour;
        if (solid(data) >= 0.38) {
            let parts = proportions(data);
            let inside = phase_color(parts, vec3f(0.59, 0.34, 0.17), vec3f(0.28, 0.52, 0.67), vec3f(0.43, 0.23, 0.62));
            let edge = phase_color(parts, vec3f(0.98, 0.84, 0.57), vec3f(0.78, 0.92, 1.0), vec3f(0.89, 0.64, 1.0));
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

@fragment fn difference(@builtin(position) pixel: vec4f) -> @location(0) vec4f {
    let ray = chamber_ray(pixel.xy);
    let slice = slice_distance(ray);
    if (!hits_slice(ray, slice)) {
        return vec4f(background(pixel.xy, ray.uv), 1);
    }
    let p = ray.camera + ray.direction * slice;
    let values = sample_trials(p);
    let scaled = clamp((values.x - values.y) / view.material.y, -1.0, 1.0);
    let less = vec3f(116, 191, 255) / 255.0;
    let zero = vec3f(37, 53, 48) / 255.0;
    let more = vec3f(255, 185, 113) / 255.0;
    let color = mix(zero, select(less, more, scaled >= 0.0), abs(scaled));
    let border = smoothstep(0.985, 1.0, max(abs(p.x), abs(p.z)));
    return vec4f(mix(color, vec3f(0.38, 0.48, 0.43), border), 1);
}

@compute @workgroup_size(1)
fn probe_attachment() {
    let ray = chamber_ray(view.material.zw);
    let slice = slice_distance(ray);
    if (!hits_slice(ray, slice)) {
        attachment_sample[0] = vec4f(0.0);
        attachment_sample[1] = vec4f(0.0);
        attachment_sample[2] = vec4f(0.0);
        return;
    }
    let voxel = attachment_at(ray.camera + ray.direction * slice, view.material.xy);
    attachment_sample[0] = vec4f(voxel.dissolved, voxel.support, 1.0 - voxel.solid, 1.0);
    attachment_sample[1] = vec4f(vec3f(voxel.index), select(0.0, 1.0, voxel.eligible));
    attachment_sample[2] = vec4f(view.material.y, ATTACHMENT_MIN_SUPPORT, 0.0, 0.0);
}

@compute @workgroup_size(1)
fn probe_difference() {
    let ray = chamber_ray(view.material.zw);
    let slice = slice_distance(ray);
    if (!hits_slice(ray, slice)) {
        samples[0] = vec4f(0.0);
        samples[1] = vec4f(0.0);
        return;
    }
    let point = ray.camera + ray.direction * slice;
    let values = sample_trials(point);
    samples[0] = vec4f(values.xy, values.x - values.y, 1.0);
    samples[1] = vec4f(values.zw, point.xz);
}

@compute @workgroup_size(PROFILE_SAMPLES)
fn profile_difference(@builtin(local_invocation_index) i: u32) {
    let step = f32(i) / f32(PROFILE_SAMPLES - 1u);
    let point = mix(endpoints.xy, endpoints.zw, step);
    let values = sample_trials(vec3f(point.x, view.angle.w, point.y));
    samples[i] = vec4f(step * distance(endpoints.xy, endpoints.zw), values.xy, values.x - values.y);
}
