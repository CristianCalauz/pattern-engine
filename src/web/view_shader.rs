use std::borrow::Cow;
use wasm_bindgen::JsValue;

use super::{VIEW_FIELD_SHADER, VIEW_SHADER, js};

pub(super) const REFINEMENT_CACHE_SHADER: &str =
    include_str!("../shaders/view_refinement_cache.wgsl");
pub(super) const REFINEMENT_START: &str = "            var near = max(start, t - delta);";

#[derive(Clone, Copy)]
pub(super) enum ViewShader {
    Original,
    Nearest,
    Trilinear,
    Indexed,
    CameraBasis,
    VertexCamera,
    ShadingCorners,
    ShadingCornersFixed,
    RefinementCache,
}

type ViewUniforms = [f32; 12];
type CameraUniforms = [f32; 28];

impl ViewShader {
    pub(super) fn parse(mode: &str) -> Result<Self, JsValue> {
        match mode {
            "original" => Ok(Self::Original),
            "nearest" => Ok(Self::Nearest),
            "trilinear" => Ok(Self::Trilinear),
            "indexed" => Ok(Self::Indexed),
            "camera-basis" => Ok(Self::CameraBasis),
            "vertex-camera" => Ok(Self::VertexCamera),
            "shading-corners" => Ok(Self::ShadingCorners),
            "shading-corners-fixed" => Ok(Self::ShadingCornersFixed),
            "refinement-cache" => Ok(Self::RefinementCache),
            _ => Err(js(
                "Expected original, nearest, trilinear, indexed, camera-basis, vertex-camera, shading-corners, shading-corners-fixed, or refinement-cache view shader.",
            )),
        }
    }

    pub(super) fn source(self) -> Result<String, JsValue> {
        let view = match self {
            Self::Original => Cow::Borrowed(VIEW_SHADER),
            Self::Nearest => {
                const DECLARATION: &str = "    var t = start;";
                const CONDITION: &str = "        if (nearest(p) >= 0.08";
                if VIEW_SHADER.matches(DECLARATION).count() != 1
                    || VIEW_SHADER.matches(CONDITION).count() != 1
                {
                    return Err(js("Could not locate the original ray march."));
                }
                Cow::Owned(VIEW_SHADER
                    .replace(DECLARATION, "    var t = start;\n    var previous_voxel = 0xffffffffu;\n    var nearest_solid = 0.0;")
                    .replace(CONDITION,
                        "        let voxel = cell_index(vec3i(round(grid_point(p))));\n\
                        if (voxel != previous_voxel) {\n\
                            previous_voxel = voxel;\n\
                            nearest_solid = solid(field_cell(voxel));\n\
                        }\n\
                        if (nearest_solid >= 0.08"))
            }
            Self::Trilinear | Self::Indexed => {
                let (prelude, sampling) = VIEW_SHADER
                    .split_once("fn sample_field(")
                    .ok_or_else(|| js("Could not locate trilinear sampling."))?;
                let (_, remainder) = sampling
                    .split_once("fn paired_amounts(")
                    .ok_or_else(|| js("Could not locate the end of trilinear sampling."))?;
                let variant = if matches!(self, Self::Indexed) {
                    include_str!("../shaders/view_corner_offsets.wgsl")
                } else {
                    include_str!("../shaders/view_clamped_corners.wgsl")
                };
                Cow::Owned(format!("{prelude}{variant}\nfn paired_amounts({remainder}"))
            }
            Self::CameraBasis => return camera_source(),
            Self::VertexCamera => Cow::Owned(vertex_camera_source()?),
            Self::ShadingCorners | Self::ShadingCornersFixed => Cow::Owned(shading_corner_source(
                matches!(self, Self::ShadingCornersFixed),
            )?),
            Self::RefinementCache => Cow::Owned(refinement_cache_source()?),
        };
        Ok(format!("{VIEW_FIELD_SHADER}\n{view}"))
    }

    pub(super) fn uniform_size(self) -> u64 {
        if matches!(self, Self::CameraBasis) {
            size_of::<CameraUniforms>() as u64
        } else {
            size_of::<ViewUniforms>() as u64
        }
    }

    pub(super) fn view_stages(self) -> wgpu::ShaderStages {
        let stages = wgpu::ShaderStages::FRAGMENT | wgpu::ShaderStages::COMPUTE;
        if matches!(self, Self::VertexCamera) {
            stages | wgpu::ShaderStages::VERTEX
        } else {
            stages
        }
    }

    pub(super) fn write_uniforms(
        self,
        queue: &wgpu::Queue,
        buffer: &wgpu::Buffer,
        uniforms: &ViewUniforms,
    ) {
        if matches!(self, Self::CameraBasis) {
            let mut combined = CameraUniforms::default();
            combined[..uniforms.len()].copy_from_slice(uniforms);
            combined[uniforms.len()..].copy_from_slice(camera_basis(uniforms).as_flattened());
            queue.write_buffer(buffer, 0, bytemuck::cast_slice(&combined));
        } else {
            queue.write_buffer(buffer, 0, bytemuck::cast_slice(uniforms));
        }
    }
}

fn refinement_cache_source() -> Result<String, JsValue> {
    const HIT: &str =
        "            return vec4f(shade(camera + direction * (0.5 * (near + far)), direction), 1);";
    let (march, refinement) = VIEW_SHADER
        .split_once(REFINEMENT_START)
        .ok_or_else(|| js("Could not locate the hit-refinement loop."))?;
    let (_, remainder) = refinement
        .split_once(HIT)
        .ok_or_else(|| js("Could not locate the refined surface sample."))?;
    Ok(format!(
        "{REFINEMENT_CACHE_SHADER}\n{march}            let refined = refine_cached(camera, direction, max(start, t - delta), t);\n\
         return vec4f(shade(camera + direction * refined, direction), 1);{remainder}"
    ))
}

fn shading_corner_source(fixed: bool) -> Result<String, JsValue> {
    let (before, shade) = VIEW_SHADER
        .split_once("fn shade(p: vec3f, direction: vec3f) -> vec3f {")
        .ok_or_else(|| js("Could not locate surface shading."))?;
    let (_, lighting) = shade
        .split_once("    let normal = normalize(gradient - direction * 0.0001);")
        .ok_or_else(|| js("Could not locate the original surface normal."))?;
    const MATERIAL: &str = "let parts = proportions(sample_field(p));";
    if lighting.matches(MATERIAL).count() != 1 {
        return Err(js("Could not locate the original material sample."));
    }
    let lighting = lighting.replace(MATERIAL, "let parts = proportions(samples.material);");
    let loop_source = include_str!("../shaders/view_shading_corners.wgsl");
    let samples = if fixed {
        const SHADING: &str = "struct ShadingSamples {";
        let (_, shading) = loop_source
            .split_once(SHADING)
            .ok_or_else(|| js("Could not locate the shared shading samples."))?;
        let mut shading = shading.to_owned();
        for (axis, index) in [('x', 0), ('y', 1), ('z', 2)] {
            for sign in ['-', '+'] {
                let original =
                    format!("shading_sample(grid_point(p {sign} {axis}), q, {index}u, base)");
                let fixed = format!("shading_sample_{axis}(grid_point(p {sign} {axis}), q, base)");
                if shading.matches(&original).count() != 1 {
                    return Err(js("Could not locate a shading offset sample."));
                }
                shading = shading.replace(&original, &fixed);
            }
        }
        let planes = include_str!("../shaders/view_shading_corners_fixed.wgsl");
        Cow::Owned(format!("{planes}\n{SHADING}{shading}"))
    } else {
        Cow::Borrowed(loop_source)
    };
    Ok(format!(
        "{before}{samples}\nfn shade(p: vec3f, direction: vec3f) -> vec3f {{\n\
         let samples = shading_samples(p);\n\
         let normal = normalize(samples.gradient - direction * 0.0001);{lighting}"
    ))
}

fn vertex_camera_source() -> Result<String, JsValue> {
    let (before_ray, ray) = VIEW_SHADER
        .split_once("fn chamber_ray(pixel: vec2f) -> ChamberRay {")
        .ok_or_else(|| js("Could not locate the original ray function."))?;
    let (screen, orbit) = ray
        .split_once("    let yaw =")
        .ok_or_else(|| js("Could not locate the orbit camera setup."))?;
    let (orbit, direction) = orbit
        .split_once("    let direction =")
        .ok_or_else(|| js("Could not locate the per-pixel ray direction."))?;
    let vertex = include_str!("../shaders/view_vertex_camera.wgsl");
    let (prelude, before_ray) = before_ray
        .split_once("@vertex fn triangle(")
        .ok_or_else(|| js("Could not locate the fullscreen triangle."))?;
    let (_, before_ray) = before_ray
        .split_once("fn field_cell(")
        .ok_or_else(|| js("Could not locate the field sampling functions."))?;
    const FRAGMENT_INPUT: &str = "(@builtin(position) pixel: vec4f) -> @location(0) vec4f {";
    const FRAGMENT_RAY: &str = "let ray = chamber_ray(pixel.xy);";
    if direction.matches(FRAGMENT_INPUT).count() != 2
        || direction.matches(FRAGMENT_RAY).count() != 2
    {
        return Err(js(
            "Could not locate the crystal and difference fragment inputs.",
        ));
    }
    let fragments = direction
        .replace(
            FRAGMENT_INPUT,
            "(input: CameraVertex) -> @location(0) vec4f {\n    let pixel = input.pixel;",
        )
        .replace(
            FRAGMENT_RAY,
            "let ray = chamber_ray_with_basis(pixel.xy, input.camera, input.forward, input.right, input.up);",
        );
    Ok(format!(
        "{prelude}{vertex}\nfn field_cell({before_ray}\n\
         fn orbit_camera() -> OrbitCamera {{\n    let yaw ={orbit}\
         return OrbitCamera(camera, forward, right, up);\n}}\n\n\
         fn chamber_ray_with_basis(pixel: vec2f, camera: vec3f, forward: vec3f, right: vec3f, up: vec3f) -> ChamberRay {{{screen}\
         let direction ={fragments}"
    ))
}

fn camera_source() -> Result<String, JsValue> {
    let (field_prelude, fields) = VIEW_FIELD_SHADER
        .split_once("struct View {")
        .ok_or_else(|| js("Could not locate the view uniforms."))?;
    let (fields, remainder) = fields
        .split_once('}')
        .ok_or_else(|| js("Could not locate the end of the view uniforms."))?;
    let (prelude, ray) = VIEW_SHADER
        .split_once("    let yaw = view.viewport.w;")
        .ok_or_else(|| js("Could not locate the ray camera setup."))?;
    let (_, ray_math) = ray
        .split_once("    let sign_safe =")
        .ok_or_else(|| js("Could not locate the end of the ray camera setup."))?;
    Ok(format!(
        "{field_prelude}struct View {{{fields}    camera: vec4f,\n    forward: vec4f,\n    right: vec4f,\n    up: vec4f,\n}}{remainder}\n\
         {prelude}    let camera = view.camera.xyz;\n\
         let direction = normalize(view.forward.xyz + uv.x * view.right.xyz - uv.y * view.up.xyz);\n\n\
         let sign_safe ={ray_math}"
    ))
}

fn camera_basis(uniforms: &ViewUniforms) -> [[f32; 4]; 4] {
    let [_, _, distance, yaw, pitch, ..] = *uniforms;
    let (sin_yaw, cos_yaw) = yaw.sin_cos();
    let (sin_pitch, cos_pitch) = pitch.sin_cos();
    let position =
        [sin_yaw * cos_pitch, sin_pitch, cos_yaw * cos_pitch].map(|axis| axis * distance);
    let forward = normalize(position.map(|axis| -axis));
    let [x, y, z] = forward;
    let right = normalize([-z, 0.0, x]);
    let up = [-right[2] * y, right[2] * x - right[0] * z, right[0] * y];
    [position, forward, right, up].map(|[x, y, z]| [x, y, z, 0.0])
}

fn normalize([x, y, z]: [f32; 3]) -> [f32; 3] {
    let length = (x * x + y * y + z * z).sqrt();
    [x / length, y / length, z / length]
}
