use std::borrow::Cow;

use wasm_bindgen::JsValue;

use crate::gpu::{self, Field, Gpu};

use super::view_shader::{REFINEMENT_CACHE_SHADER, REFINEMENT_START};
use super::{VIEW_FIELD_SHADER, VIEW_SHADER, js, view_pipeline, view_uniforms, volume_binding};

pub(super) const COARSE_MASK: u32 = (1 << 9) - 1;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum RayMarchMode {
    Samples,
    ShadingFootprint,
    RefinementFootprint,
}

pub(super) struct RayMarchDiagnostic {
    pub(super) size: [u32; 2],
    pub(super) mode: RayMarchMode,
    view: wgpu::Buffer,
    target: wgpu::Texture,
    readback: wgpu::Buffer,
    row_bytes: u32,
    pipeline: wgpu::RenderPipeline,
    groups: [wgpu::BindGroup; 2],
}

fn diagnostic_shader(mode: RayMarchMode) -> Result<String, JsValue> {
    const CRYSTAL: &str =
        "@fragment fn crystal(@builtin(position) pixel: vec4f) -> @location(0) vec4f {";
    const SAMPLE: &str = "// Empty-space experiment guard.";
    let (prelude, crystal) = VIEW_SHADER
        .split_once(CRYSTAL)
        .ok_or_else(|| js("Could not locate the original crystal fragment."))?;
    let (body, _) = crystal
        .split_once("@fragment fn difference(")
        .ok_or_else(|| js("Could not locate the end of the crystal fragment."))?;
    let shading = prelude
        .split_once("fn shade(")
        .and_then(|(_, shader)| shader.split_once("struct ChamberRay"))
        .ok_or_else(|| js("Could not locate the surface shading samples."))?
        .0;
    if body.matches(SAMPLE).count() != 1
        || body.matches("return vec4f(").count() != 5
        || body.matches("return vec4f(shade(").count() != 1
        || shading.matches("sample_field(").count() != 7
    {
        return Err(js(
            "The ray-march diagnostic needs the original sample and return points.",
        ));
    }
    // Coarse, cut plane, detection, refinement, and shading occupy 9, 1, 9, 3, and 3 bits.
    let body = match mode {
        RayMarchMode::Samples => Cow::Owned(count_sample_sites(body)?),
        RayMarchMode::ShadingFootprint => Cow::Borrowed(body),
        RayMarchMode::RefinementFootprint => {
            const SAMPLE: &str = "sample_field(camera + direction * mid)";
            if body.matches(REFINEMENT_START).count() != 1 || body.matches(SAMPLE).count() != 1 {
                return Err(js("Could not locate the refinement sample."));
            }
            Cow::Owned(body.replace(REFINEMENT_START, &format!(
                "{REFINEMENT_START}\n            var previous_refinement_cell = vec3i(0);"
            )).replace(
                SAMPLE, "measure_refinement_sample(camera + direction * mid, j, &previous_refinement_cell, &sample_count)",
            ))
        }
    };
    let helpers = match mode {
        RayMarchMode::Samples => {
            "fn counted_sample(p: vec3f, count: ptr<function, u32>, shift: u32) -> vec4f {\n\
            *count += 1u << shift;\n    return sample_field(p);\n}"
        }
        RayMarchMode::ShadingFootprint => include_str!("../shaders/view_shading_footprint.wgsl"),
        RayMarchMode::RefinementFootprint => {
            include_str!("../shaders/view_refinement_footprint.wgsl")
        }
    };
    let cache = if mode == RayMarchMode::RefinementFootprint {
        REFINEMENT_CACHE_SHADER
    } else {
        ""
    };
    let mut source = format!(
        "{VIEW_FIELD_SHADER}\n{prelude}\n{cache}\n{helpers}\n\
         @fragment fn count_ray_samples(@builtin(position) pixel: vec4f) -> @location(0) u32 {{\n    var sample_count = 0u;\n"
    );
    for line in body.lines() {
        if let Some((prefix, value)) = line.split_once("return vec4f(") {
            let (value, suffix) = value
                .rsplit_once(';')
                .ok_or_else(|| js("Could not find the end of the fragment return."))?;
            let hit = value.strip_prefix("shade(");
            source.push_str(prefix);
            match mode {
                RayMarchMode::Samples => {
                    if hit.is_some() {
                        source.push_str("sample_count += 7u << 22u;\n            ");
                    }
                    source.push_str("return sample_count;");
                }
                RayMarchMode::ShadingFootprint => {
                    if let Some(hit) = hit {
                        let p = hit
                            .strip_suffix(", direction), 1)")
                            .ok_or_else(|| js("Could not locate the refined hit position."))?;
                        source.push_str(&format!("return shading_footprint({p});"));
                    } else {
                        source.push_str("return 0u;");
                    }
                }
                RayMarchMode::RefinementFootprint => {
                    if hit.is_some() {
                        source.push_str("return refinement_footprint(camera, direction, max(start, t - delta), t, 0.5 * (near + far), sample_count);");
                    } else {
                        source.push_str("return 0u;");
                    }
                }
            }
            source.push_str(suffix);
        } else if line.trim() == SAMPLE && mode == RayMarchMode::Samples {
            source.push_str("        sample_count += 1u;");
        } else {
            source.push_str(line);
        }
        source.push('\n');
    }
    Ok(source)
}

fn count_sample_sites(body: &str) -> Result<String, JsValue> {
    let mut body = body.to_owned();
    for (original, counted) in [
        (
            "let data = sample_field(p);",
            "let data = counted_sample(p, &sample_count, 9u);",
        ),
        (
            "solid(sample_field(p)) >= 0.38",
            "solid(counted_sample(p, &sample_count, 10u)) >= 0.38",
        ),
        (
            "sample_field(camera + direction * mid)",
            "counted_sample(camera + direction * mid, &sample_count, 19u)",
        ),
    ] {
        if body.matches(original).count() != 1 {
            return Err(js("Could not locate a trilinear sample site."));
        }
        body = body.replace(original, counted);
    }
    Ok(body)
}

impl RayMarchDiagnostic {
    pub(super) async fn new(
        gpu: &Gpu,
        layout: &wgpu::BindGroupLayout,
        field: &Field,
        size: [u32; 2],
        mode: RayMarchMode,
    ) -> Result<Self, JsValue> {
        let device = &gpu.device;
        let [width, height] = size;
        let limits = device.limits();
        let align = wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        if width == 0 || height == 0 || width.max(height) > limits.max_texture_dimension_2d {
            return Err(js(
                "Use supported framebuffer dimensions for the diagnostic.",
            ));
        }
        let row_bytes = (width * 4).div_ceil(align) * align;
        let bytes = u64::from(row_bytes) * u64::from(height);
        if bytes > limits.max_buffer_size {
            return Err(js(
                "The diagnostic framebuffer exceeds the readback buffer limit.",
            ));
        }
        let source = diagnostic_shader(mode)?;
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let view = gpu::buffer(
            device,
            "Ray-march diagnostic view",
            size_of::<[f32; 12]>() as u64,
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Ray-march sample count"),
            source: wgpu::ShaderSource::Wgsl(Cow::Owned(source)),
        });
        let format = wgpu::TextureFormat::R32Uint;
        let pipeline = view_pipeline(
            device,
            &[Some(layout)],
            &shader,
            format,
            "count_ray_samples",
        );
        let target = device.create_texture(&wgpu::TextureDescriptor {
            label: Some("Per-pixel ray-march counts"),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
            view_formats: &[],
        });
        let readback = gpu::buffer(
            device,
            "Ray-march count readback",
            bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let groups =
            std::array::from_fn(|i| volume_binding(device, layout, &view, &field.buffers[i]));
        if let Some(error) = scope.pop().await {
            return Err(js(error));
        }
        Ok(Self {
            size,
            mode,
            view,
            target,
            readback,
            row_bytes,
            pipeline,
            groups,
        })
    }

    pub(super) async fn capture(
        &mut self,
        gpu: &Gpu,
        field: &Field,
        camera: [f32; 3],
        channel: u32,
        slice: f32,
    ) -> Result<Vec<u32>, JsValue> {
        let uniforms = view_uniforms(
            self.size,
            field.size,
            camera,
            channel,
            slice,
            [4.0, 0.0, 0.0, 0.0],
        );
        gpu.queue
            .write_buffer(&self.view, 0, bytemuck::cast_slice(&uniforms));
        let mut encoder = gpu.encoder("Capture ray-march samples");
        let target = self.target.create_view(&Default::default());
        {
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Count ray-march samples"),
                color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                    view: &target,
                    depth_slice: None,
                    resolve_target: None,
                    ops: wgpu::Operations {
                        load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                        store: wgpu::StoreOp::Store,
                    },
                })],
                ..Default::default()
            });
            pass.set_pipeline(&self.pipeline);
            pass.set_bind_group(0, &self.groups[field.index], &[]);
            pass.draw(0..3, 0..1);
        }
        encoder.copy_texture_to_buffer(
            self.target.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &self.readback,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(self.row_bytes),
                    rows_per_image: None,
                },
            },
            self.target.size(),
        );
        gpu.queue.submit([encoder.finish()]);
        let bytes = gpu.map_bytes(&self.readback).await.map_err(js)?;
        Ok(bytes
            .chunks_exact(self.row_bytes as usize)
            .flat_map(|row| row[..self.size[0] as usize * 4].chunks_exact(4))
            .map(|value| u32::from_le_bytes(value.try_into().unwrap()))
            .collect())
    }
}
