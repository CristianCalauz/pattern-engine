struct OrbitCamera {
    camera: vec3f,
    forward: vec3f,
    right: vec3f,
    up: vec3f,
}

struct CameraVertex {
    @builtin(position) pixel: vec4f,
    @location(0) @interpolate(flat) camera: vec3f,
    @location(1) @interpolate(flat) forward: vec3f,
    @location(2) @interpolate(flat) right: vec3f,
    @location(3) @interpolate(flat) up: vec3f,
}

@vertex fn triangle(@builtin(vertex_index) index: u32) -> CameraVertex {
    let corners = array(vec2f(-1, -1), vec2f(3, -1), vec2f(-1, 3));
    let basis = orbit_camera();
    return CameraVertex(vec4f(corners[index], 0, 1), basis.camera, basis.forward, basis.right, basis.up);
}

fn chamber_ray(pixel: vec2f) -> ChamberRay {
    let basis = orbit_camera();
    return chamber_ray_with_basis(pixel, basis.camera, basis.forward, basis.right, basis.up);
}
