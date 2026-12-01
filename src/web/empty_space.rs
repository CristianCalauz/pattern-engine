use std::borrow::Cow;
use wasm_bindgen::prelude::*;

use crate::attachment_profile;
use crate::gpu::{self, Field, Gpu, buffer_binding, entry};

use super::{
    VIEW_FIELD_SHADER, VIEW_SHADER, ViewShader, js, view_pipeline, view_uniforms, volume_binding,
};

const BLOCK_EDGE: u32 = 8;
const FORMAT: wgpu::TextureFormat = wgpu::TextureFormat::Rgba8Unorm;
const QUERY_BYTES: u64 = 6 * size_of::<u64>() as u64;
const DIFFERENCE_BYTES: u64 = 2 * size_of::<u32>() as u64;
const BLOCK_INDEX_SHADER: &str = include_str!("../shaders/empty_space_index.wgsl");
const STATE_MARKER: &str = "// Empty-space experiment state.";
const GUARD_MARKER: &str = "// Empty-space experiment guard.";

#[wasm_bindgen]
pub struct WasmEmptySpaceSample {
    pub baseline_ms: f64,
    pub blocks_ms: f64,
    pub skip_render_ms: f64,
    pub skip_total_ms: f64,
    pub changed_pixels: u32,
    pub max_byte_error: u32,
    pub rebuilt_blocks: bool,
}

pub(super) struct EmptySpaceComparison {
    size: [u32; 2],
    view: wgpu::Buffer,
    view_shader: ViewShader,
    query: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    readback: wgpu::Buffer,
    differences: wgpu::Buffer,
    baseline: wgpu::RenderPipeline,
    candidate: ComparisonRenderer,
    targets: [wgpu::TextureView; 2],
    baseline_groups: [wgpu::BindGroup; 2],
    compare: wgpu::ComputePipeline,
    compare_group: wgpu::BindGroup,
    cached_revision: Option<u64>,
}

enum ComparisonRenderer {
    Blocks(EmptySpaceRenderer),
    Shader(wgpu::RenderPipeline),
}

pub(super) struct EmptySpaceRenderer {
    pipeline: wgpu::RenderPipeline,
    groups: [wgpu::BindGroup; 2],
    build_blocks: wgpu::ComputePipeline,
    block_groups: [wgpu::BindGroup; 2],
}

fn shader(device: &wgpu::Device, label: &str, source: Cow<'_, str>) -> wgpu::ShaderModule {
    device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some(label),
        source: wgpu::ShaderSource::Wgsl(source),
    })
}

fn compute(device: &wgpu::Device, label: &str, source: Cow<'_, str>) -> wgpu::ComputePipeline {
    device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some(label),
        layout: None,
        module: &shader(device, label, source),
        entry_point: Some(label),
        compilation_options: Default::default(),
        cache: None,
    })
}

impl EmptySpaceRenderer {
    pub(super) fn new(
        gpu: &Gpu,
        view: &wgpu::Buffer,
        field: &Field,
        format: wgpu::TextureFormat,
    ) -> Result<Self, JsValue> {
        if VIEW_SHADER.matches(STATE_MARKER).count() != 1
            || VIEW_SHADER.matches(GUARD_MARKER).count() != 1
        {
            return Err(js(
                "The original ray marcher is missing its empty-space comparison markers.",
            ));
        }
        let device = &gpu.device;
        let blocks = gpu::buffer(
            device,
            "Occupied chamber blocks",
            u64::from(field.size.div_ceil(BLOCK_EDGE)).pow(3) * 4,
            wgpu::BufferUsages::STORAGE,
        );
        let skip_source = VIEW_SHADER
            .replace(STATE_MARKER, "var empty_until = -1.0;")
            .replace(
                GUARD_MARKER,
                "if (t >= empty_until) { empty_until = empty_block_exit(ray, p); }\n\
                if (t < empty_until) { t += delta; continue; }",
            );
        let skip_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Cutaway with occupied blocks"),
            entries: &[
                buffer_binding(
                    0,
                    wgpu::ShaderStages::FRAGMENT,
                    wgpu::BufferBindingType::Uniform,
                ),
                buffer_binding(
                    1,
                    wgpu::ShaderStages::FRAGMENT,
                    wgpu::BufferBindingType::Storage { read_only: true },
                ),
                buffer_binding(
                    2,
                    wgpu::ShaderStages::FRAGMENT,
                    wgpu::BufferBindingType::Storage { read_only: true },
                ),
            ],
        });
        let skip_shader = shader(
            device,
            "Cutaway with empty-space skipping",
            Cow::Owned(format!(
                "{VIEW_FIELD_SHADER}\n{skip_source}\n{BLOCK_INDEX_SHADER}\n{}",
                include_str!("../shaders/view_empty_space.wgsl")
            )),
        );
        let pipeline = view_pipeline(
            device,
            &[Some(&skip_layout)],
            &skip_shader,
            format,
            "crystal",
        );
        let build_blocks = compute(
            device,
            "build_blocks",
            Cow::Owned(format!(
                "{VIEW_FIELD_SHADER}\n{BLOCK_INDEX_SHADER}\n{}",
                include_str!("../shaders/empty_space_blocks.wgsl")
            )),
        );
        let scene_groups = |layout| {
            std::array::from_fn(|i| {
                device.create_bind_group(&wgpu::BindGroupDescriptor {
                    label: Some("Field and occupied blocks"),
                    layout,
                    entries: &[
                        entry(0, view),
                        entry(1, &field.buffers[i]),
                        entry(2, &blocks),
                    ],
                })
            })
        };
        let groups = scene_groups(&skip_layout);
        let block_groups = scene_groups(&build_blocks.get_bind_group_layout(0));
        Ok(Self {
            pipeline,
            groups,
            build_blocks,
            block_groups,
        })
    }

    pub(super) fn encode_blocks(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        field: &Field,
        timestamp_writes: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some("Mark occupied chamber blocks"),
            timestamp_writes,
        });
        pass.set_pipeline(&self.build_blocks);
        pass.set_bind_group(0, &self.block_groups[field.index], &[]);
        let blocks = field.size.div_ceil(BLOCK_EDGE);
        pass.dispatch_workgroups(blocks, blocks, blocks);
    }

    pub(super) fn bindings(&self, field: &Field) -> (&wgpu::RenderPipeline, &wgpu::BindGroup) {
        (&self.pipeline, &self.groups[field.index])
    }
}

impl EmptySpaceComparison {
    pub(super) fn new(
        gpu: &Gpu,
        layout: &wgpu::BindGroupLayout,
        field: &Field,
        size: [u32; 2],
        view_reads: Option<ViewShader>,
    ) -> Result<Self, JsValue> {
        let device = &gpu.device;
        let view_shader = view_reads.unwrap_or(ViewShader::Original);
        let vertex_layout = matches!(view_shader, ViewShader::VertexCamera)
            .then(|| attachment_profile::field_layout(device, view_shader.view_stages()));
        let layout = vertex_layout.as_ref().unwrap_or(layout);
        let view = gpu::buffer(
            device,
            "Comparison view",
            view_shader.uniform_size(),
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let candidate = if let Some(variant) = view_reads {
            let source = variant.source()?;
            ComparisonRenderer::Shader(view_pipeline(
                device,
                &[Some(layout)],
                &shader(device, "Comparison ray marcher", Cow::Owned(source)),
                FORMAT,
                "crystal",
            ))
        } else {
            ComparisonRenderer::Blocks(EmptySpaceRenderer::new(gpu, &view, field, FORMAT)?)
        };
        let view_source = format!("{VIEW_FIELD_SHADER}\n{VIEW_SHADER}");
        let baseline = view_pipeline(
            device,
            &[Some(layout)],
            &shader(device, "Original cutaway", Cow::Borrowed(&view_source)),
            FORMAT,
            "crystal",
        );
        let baseline_groups =
            std::array::from_fn(|i| volume_binding(device, layout, &view, &field.buffers[i]));
        let targets = std::array::from_fn(|_| {
            device
                .create_texture(&wgpu::TextureDescriptor {
                    label: Some("Offscreen cutaway"),
                    size: wgpu::Extent3d {
                        width: size[0],
                        height: size[1],
                        depth_or_array_layers: 1,
                    },
                    mip_level_count: 1,
                    sample_count: 1,
                    dimension: wgpu::TextureDimension::D2,
                    format: FORMAT,
                    usage: wgpu::TextureUsages::RENDER_ATTACHMENT
                        | wgpu::TextureUsages::TEXTURE_BINDING,
                    view_formats: &[],
                })
                .create_view(&Default::default())
        });
        let differences = gpu::buffer(
            device,
            "Pixel difference counts",
            DIFFERENCE_BYTES,
            wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC,
        );
        let compare = compute(
            device,
            "compare_pixels",
            Cow::Borrowed(include_str!("../shaders/compare_cutaway_pixels.wgsl")),
        );
        let compare_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Both offscreen cutaways"),
            layout: &compare.get_bind_group_layout(0),
            entries: &[
                wgpu::BindGroupEntry {
                    binding: 0,
                    resource: wgpu::BindingResource::TextureView(&targets[0]),
                },
                wgpu::BindGroupEntry {
                    binding: 1,
                    resource: wgpu::BindingResource::TextureView(&targets[1]),
                },
                entry(2, &differences),
            ],
        });

        Ok(Self {
            size,
            view,
            view_shader,
            baseline,
            candidate,
            targets,
            baseline_groups,
            compare,
            compare_group,
            differences,
            cached_revision: None,
            query: device.create_query_set(&wgpu::QuerySetDescriptor {
                label: Some("Cutaway comparison timestamps"),
                ty: wgpu::QueryType::Timestamp,
                count: 6,
            }),
            resolve: gpu::buffer(
                device,
                "Cutaway timestamp resolve",
                QUERY_BYTES,
                wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
            ),
            readback: gpu::buffer(
                device,
                "Cutaway comparison readback",
                QUERY_BYTES + DIFFERENCE_BYTES,
                wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            ),
        })
    }

    fn draw(&self, encoder: &mut wgpu::CommandEncoder, field: &Field, skip: bool, start: u32) {
        let baseline_group = &self.baseline_groups[field.index];
        let (pipeline, group) = match (&self.candidate, skip) {
            (ComparisonRenderer::Blocks(renderer), true) => renderer.bindings(field),
            (ComparisonRenderer::Shader(pipeline), true) => (pipeline, baseline_group),
            (_, false) => (&self.baseline, baseline_group),
        };
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some(if skip {
                "Draw candidate cutaway"
            } else {
                "Draw original cutaway"
            }),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &self.targets[usize::from(skip)],
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            timestamp_writes: Some(wgpu::RenderPassTimestampWrites {
                query_set: &self.query,
                beginning_of_pass_write_index: Some(start),
                end_of_pass_write_index: Some(start + 1),
            }),
            ..Default::default()
        });
        pass.set_pipeline(pipeline);
        pass.set_bind_group(0, group, &[]);
        pass.draw(0..3, 0..1);
    }

    fn draw_skipping(&self, encoder: &mut wgpu::CommandEncoder, field: &Field, rebuild: bool) {
        if let (ComparisonRenderer::Blocks(renderer), true) = (&self.candidate, rebuild) {
            renderer.encode_blocks(
                encoder,
                field,
                Some(wgpu::ComputePassTimestampWrites {
                    query_set: &self.query,
                    beginning_of_pass_write_index: Some(2),
                    end_of_pass_write_index: Some(3),
                }),
            );
        }
        self.draw(encoder, field, true, if rebuild { 4 } else { 2 });
    }

    pub(super) async fn measure(
        &mut self,
        gpu: &Gpu,
        field: &Field,
        camera: [f32; 3],
        channel: u32,
        slice: f32,
        skip_first: bool,
        reuse_blocks: bool,
    ) -> Result<WasmEmptySpaceSample, JsValue> {
        let rebuild = matches!(self.candidate, ComparisonRenderer::Blocks(_))
            && (!reuse_blocks || self.cached_revision != Some(field.revision));
        // A failed render or readback leaves the map invalid for the next comparison.
        self.cached_revision = None;
        let view = view_uniforms(
            self.size,
            field.size,
            camera,
            channel,
            slice,
            [4.0, 0.0, 0.0, 0.0],
        );
        self.view_shader
            .write_uniforms(&gpu.queue, &self.view, &view);
        let mut encoder = gpu.encoder("Measure two cutaways of the same chamber field");
        if skip_first {
            self.draw_skipping(&mut encoder, field, rebuild);
            self.draw(&mut encoder, field, false, 0);
        } else {
            self.draw(&mut encoder, field, false, 0);
            self.draw_skipping(&mut encoder, field, rebuild);
        }
        encoder.clear_buffer(&self.differences, 0, None);
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("Compare rendered pixels"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.compare);
            pass.set_bind_group(0, &self.compare_group, &[]);
            let [width, height] = self.size;
            pass.dispatch_workgroups(width.div_ceil(8), height.div_ceil(8), 1);
        }
        let count = if rebuild { 6 } else { 4 };
        encoder.resolve_query_set(&self.query, 0..count, &self.resolve, 0);
        encoder.copy_buffer_to_buffer(&self.resolve, 0, &self.readback, 0, u64::from(count) * 8);
        encoder.copy_buffer_to_buffer(
            &self.differences,
            0,
            &self.readback,
            QUERY_BYTES,
            DIFFERENCE_BYTES,
        );
        gpu.queue.submit([encoder.finish()]);
        let bytes = gpu.map_bytes(&self.readback).await.map_err(js)?;
        let tick = |i: usize| u64::from_le_bytes(bytes[i * 8..i * 8 + 8].try_into().unwrap());
        let elapsed = |start, end| {
            let a = tick(start);
            let b = tick(end);
            if a == 0 || b <= a {
                return Err(js("The GPU did not return a positive pass timing."));
            }
            Ok((b - a) as f64 * f64::from(gpu.queue.get_timestamp_period()) / 1e6)
        };
        let sample = WasmEmptySpaceSample {
            baseline_ms: elapsed(0, 1)?,
            blocks_ms: if rebuild { elapsed(2, 3)? } else { 0.0 },
            skip_render_ms: if rebuild {
                elapsed(4, 5)?
            } else {
                elapsed(2, 3)?
            },
            skip_total_ms: elapsed(2, count as usize - 1)?,
            changed_pixels: u32::from_le_bytes(bytes[48..52].try_into().unwrap()),
            max_byte_error: u32::from_le_bytes(bytes[52..56].try_into().unwrap()),
            rebuilt_blocks: rebuild,
        };
        self.cached_revision = Some(field.revision);
        Ok(sample)
    }
}
