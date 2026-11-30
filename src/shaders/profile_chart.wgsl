@group(0) @binding(0) var<storage, read> counts: array<u32>;
@group(0) @binding(1) var<storage, read> flows: array<f32>;
@group(0) @binding(2) var<storage, read_write> maxima: vec2<f32>;
@group(0) @binding(3) var<storage, read> scale: vec2<f32>;

const LANES = 64u;
const GUIDE_ROWS = array<f32, 6>(0.12, 0.29, 0.46, 0.60, 0.77, 0.94);
const X_START = 0.045;
const X_SPAN = 0.94;
const COUNT_FLOOR = 0.46;
const FLOW_ZERO = 0.77;
const MINT = vec3<f32>(130, 213, 168) / 255.0;
const AMBER = vec3<f32>(238, 193, 138) / 255.0;
var<workgroup> peaks: array<vec2<f32>, LANES>;

@compute @workgroup_size(64)
fn reduce_scale(@builtin(local_invocation_index) lane: u32) {
    var peak = vec2<f32>(0.0);
    for (var i = lane; i < arrayLength(&flows); i += LANES) {
        if i < arrayLength(&counts) {
            peak.x = max(peak.x, f32(counts[i]));
        }
        peak.y = max(peak.y, abs(flows[i]));
    }
    peaks[lane] = peak;
    workgroupBarrier();
    for (var stride = LANES / 2u; stride > 0u; stride /= 2u) {
        if lane < stride {
            peaks[lane] = max(peaks[lane], peaks[lane + stride]);
        }
        workgroupBarrier();
    }
    if lane == 0u {
        maxima = peaks[0];
    }
}

struct Vertex {
    @builtin(position) position: vec4<f32>,
    @location(0) color: vec3<f32>,
}

fn rectangle(vertex: u32, left_top: vec2<f32>, right_bottom: vec2<f32>, color: vec3<f32>) -> Vertex {
    let corners = array<vec2<f32>, 6>(
        vec2<f32>(0, 0), vec2<f32>(0, 1), vec2<f32>(1, 0),
        vec2<f32>(1, 0), vec2<f32>(0, 1), vec2<f32>(1, 1),
    );
    let xy = mix(left_top, right_bottom, corners[vertex]);
    return Vertex(vec4<f32>(2.0 * xy.x - 1.0, 1.0 - 2.0 * xy.y, 0.0, 1.0), color);
}

@vertex
fn bars(@builtin(vertex_index) vertex: u32, @builtin(instance_index) instance: u32) -> Vertex {
    let guide_count = 6u;
    let layers = arrayLength(&counts);
    if instance < guide_count {
        let y = GUIDE_ROWS[instance];
        let color = select(vec3<f32>(52, 70, 61), vec3<f32>(104, 126, 112), instance == 4u) / 255.0;
        return rectangle(vertex, vec2<f32>(X_START, y - 0.002), vec2<f32>(X_START + X_SPAN, y + 0.002), color);
    }
    let index = instance - guide_count;
    if index < layers {
        let slot = X_SPAN / f32(layers);
        let x = X_START + slot * f32(index);
        let height = 0.34 * f32(counts[index]) / max(scale.x, 1.0);
        return rectangle(vertex, vec2<f32>(x + 0.09 * slot, COUNT_FLOOR - height),
            vec2<f32>(x + 0.91 * slot, COUNT_FLOOR), MINT);
    }
    let boundary = index - layers;
    let slot = X_SPAN / f32(arrayLength(&flows));
    let x = X_START + slot * f32(boundary);
    let flow = flows[boundary];
    let height = select(0.0, 0.17 * abs(flow) / max(scale.y, 1e-30), scale.y > 0.0);
    let y = select(FLOW_ZERO + height, FLOW_ZERO - height, flow > 0.0);
    return rectangle(vertex, vec2<f32>(x + 0.09 * slot, min(y, FLOW_ZERO)),
        vec2<f32>(x + 0.91 * slot, max(y, FLOW_ZERO)), select(AMBER, MINT, flow > 0.0));
}

@fragment
fn color(vertex: Vertex) -> @location(0) vec4<f32> {
    return vec4<f32>(vertex.color, 1.0);
}
