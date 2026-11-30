use std::borrow::Cow;

use super::VIEW_FIELD_SHADER;
#[cfg(not(target_arch = "wasm32"))]
use super::decode;
#[cfg(not(target_arch = "wasm32"))]
use crate::gpu::Gpu;
use crate::gpu::{self, buffer_binding, entry};

const TILE_X: u32 = 32;
const TILE_Z: u32 = 2;

pub(super) struct FusedProfile {
    tile_pass: wgpu::ComputePipeline,
    merge_pass: wgpu::ComputePipeline,
    buffers: wgpu::BindGroup,
    output: wgpu::Buffer,
    #[cfg(not(target_arch = "wasm32"))]
    readback: wgpu::Buffer,
    tiles: [u32; 3],
}

impl FusedProfile {
    pub(super) fn new(
        device: &wgpu::Device,
        input_layout: &wgpu::BindGroupLayout,
        edge: u32,
    ) -> Self {
        let tiles = [edge.div_ceil(TILE_X), edge, edge.div_ceil(TILE_Z)];
        let partials = gpu::buffer(
            device,
            "Fused tile totals",
            u64::from(tiles.iter().product::<u32>()) * size_of::<[u32; 2]>() as u64,
            wgpu::BufferUsages::STORAGE,
        );
        let bytes = u64::from(2 * edge + 1) * size_of::<u32>() as u64;
        let output = gpu::buffer(
            device,
            "Fused count and flow",
            bytes,
            wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        );
        #[cfg(not(target_arch = "wasm32"))]
        let readback = gpu::buffer(
            device,
            "Fused count and flow readback",
            bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let storage = wgpu::BufferBindingType::Storage { read_only: false };
        let output_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Fused profile output"),
            entries: &[
                buffer_binding(0, wgpu::ShaderStages::COMPUTE, storage),
                buffer_binding(1, wgpu::ShaderStages::COMPUTE, storage),
            ],
        });
        let buffers = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Fused profile buffers"),
            layout: &output_layout,
            entries: &[entry(0, &partials), entry(1, &output)],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Fused layer profiles"),
            bind_group_layouts: &[Some(input_layout), Some(&output_layout)],
            immediate_size: 0,
        });
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Fused layer profiles"),
            source: wgpu::ShaderSource::Wgsl(Cow::Owned(format!(
                "{VIEW_FIELD_SHADER}\n{}",
                include_str!("../shaders/fused_layer_profiles.wgsl")
            ))),
        });
        let compile = |name| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(name),
                layout: Some(&layout),
                module: &module,
                entry_point: Some(name),
                compilation_options: wgpu::PipelineCompilationOptions {
                    constants: &[
                        ("PROFILE_TILE_X", f64::from(TILE_X)),
                        ("PROFILE_TILE_Z", f64::from(TILE_Z)),
                    ],
                    ..Default::default()
                },
                cache: None,
            })
        };
        Self {
            tile_pass: compile("profile_fused_tiles"),
            merge_pass: compile("profile_merge_tiles"),
            buffers,
            output,
            #[cfg(not(target_arch = "wasm32"))]
            readback,
            tiles,
        }
    }

    pub(super) fn encode(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        field: &wgpu::BindGroup,
        timestamps: [Option<wgpu::ComputePassTimestampWrites<'_>>; 2],
    ) {
        let passes = [
            (&self.tile_pass, self.tiles, "Vote and sum Y flow per tile"),
            (
                &self.merge_pass,
                [1, self.tiles[1], 1],
                "Merge tiles by layer",
            ),
        ];
        for ((pipeline, [x, y, z], label), writes) in passes.into_iter().zip(timestamps) {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some(label),
                timestamp_writes: writes,
            });
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, field, &[]);
            pass.set_bind_group(1, &self.buffers, &[]);
            pass.dispatch_workgroups(x, y, z);
        }
    }

    pub(super) fn copy_to(&self, encoder: &mut wgpu::CommandEncoder, target: &wgpu::Buffer) {
        encoder.copy_buffer_to_buffer(&self.output, 0, target, 0, self.output.size());
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(super) fn stage_sample(&self, encoder: &mut wgpu::CommandEncoder) {
        self.copy_to(encoder, &self.readback);
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(super) async fn read(&self, gpu: &Gpu) -> Result<(Vec<u32>, Vec<f32>), String> {
        let bytes = gpu.map_bytes(&self.readback).await?;
        let count_bytes = self.tiles[1] as usize * size_of::<u32>();
        let (counts, flows) = bytes.split_at(count_bytes);
        Ok((decode(counts), decode(flows)))
    }
}
