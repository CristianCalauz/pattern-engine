use std::borrow::Cow;

use web_sys::HtmlCanvasElement;

use super::LayerProfile;
use crate::gpu::{self, Gpu, entry};

pub(crate) struct ProfileChart {
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
    scale: wgpu::ComputePipeline,
    draw: wgpu::RenderPipeline,
    maxima: wgpu::Buffer,
    bindings: ProfileChartBindings,
}

pub(crate) struct ProfileChartBindings {
    scale_group: wgpu::BindGroup,
    draw_group: wgpu::BindGroup,
    instances: u32,
}

impl ProfileChartBindings {
    fn new(
        device: &wgpu::Device,
        scale: &wgpu::ComputePipeline,
        draw: &wgpu::RenderPipeline,
        maxima: &wgpu::Buffer,
        counts: &LayerProfile,
        flow: &LayerProfile,
    ) -> Self {
        let group = |layout: &wgpu::BindGroupLayout, binding| {
            device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Paired height profile chart data"),
                layout,
                entries: &[
                    entry(0, &counts.output),
                    entry(1, &flow.output),
                    entry(binding, maxima),
                ],
            })
        };
        Self {
            scale_group: group(&scale.get_bind_group_layout(0), 2),
            draw_group: group(&draw.get_bind_group_layout(0), 3),
            instances: 6 + (counts.output.size() + flow.output.size()) as u32 / 4,
        }
    }
}

impl ProfileChart {
    pub(crate) async fn new(
        host: &wgpu::Instance,
        gpu: &Gpu,
        canvas: HtmlCanvasElement,
        counts: &LayerProfile,
        flow: &LayerProfile,
    ) -> Result<Self, String> {
        let (width, height) = (canvas.width().max(1), canvas.height().max(1));
        let surface = host
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
            .map_err(|error| error.to_string())?;
        let config = surface
            .get_default_config(&gpu.adapter, width, height)
            .ok_or_else(|| "The GPU cannot present the profile chart.".to_string())?;
        let device = &gpu.device;
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        surface.configure(device, &config);
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Draw paired height profiles"),
            source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(include_str!(
                "../shaders/profile_chart.wgsl"
            ))),
        });
        let maxima = gpu::buffer(
            device,
            "Profile chart peaks",
            8,
            wgpu::BufferUsages::STORAGE,
        );
        let scale = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("Reduce profile chart peaks"),
            module: &shader,
            entry_point: Some("reduce_scale"),
            layout: None,
            compilation_options: Default::default(),
            cache: None,
        });
        let draw = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("Draw paired height profile bars"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &shader,
                entry_point: Some("bars"),
                buffers: &[],
                compilation_options: Default::default(),
            },
            fragment: Some(wgpu::FragmentState {
                module: &shader,
                entry_point: Some("color"),
                targets: &[Some(wgpu::ColorTargetState {
                    format: config.format,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
                compilation_options: Default::default(),
            }),
            primitive: Default::default(),
            depth_stencil: None,
            multisample: Default::default(),
            multiview_mask: None,
            cache: None,
        });
        let bindings = ProfileChartBindings::new(device, &scale, &draw, &maxima, counts, flow);
        if let Some(error) = scope.pop().await {
            return Err(error.to_string());
        }
        Ok(Self {
            surface,
            config,
            scale,
            draw,
            maxima,
            bindings,
        })
    }

    pub(crate) fn profile_bindings(
        &self,
        device: &wgpu::Device,
        counts: &LayerProfile,
        flow: &LayerProfile,
    ) -> ProfileChartBindings {
        ProfileChartBindings::new(device, &self.scale, &self.draw, &self.maxima, counts, flow)
    }

    pub(crate) fn set_profile_bindings(&mut self, bindings: ProfileChartBindings) {
        self.bindings = bindings;
    }

    pub(crate) fn acquire(
        &mut self,
        gpu: &Gpu,
        width: u32,
        height: u32,
    ) -> Result<wgpu::SurfaceTexture, String> {
        if self.config.width != width || self.config.height != height {
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&gpu.device, &self.config);
        }
        for _ in 0..2 {
            match self.surface.get_current_texture() {
                wgpu::CurrentSurfaceTexture::Success(texture)
                | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => return Ok(texture),
                wgpu::CurrentSurfaceTexture::Outdated => {
                    self.surface.configure(&gpu.device, &self.config)
                }
                state => {
                    return Err(format!(
                        "The profile chart surface is unavailable. {state:?}"
                    ));
                }
            }
        }
        Err("The profile chart surface could not be resized.".into())
    }

    pub(crate) fn encode(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        texture: &wgpu::Texture,
        timestamp_writes: Option<wgpu::RenderPassTimestampWrites<'_>>,
    ) {
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("Reduce profile chart peaks"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.scale);
            pass.set_bind_group(0, &self.bindings.scale_group, &[]);
            pass.dispatch_workgroups(1, 1, 1);
        }
        let target = texture.create_view(&Default::default());
        let attachments = [Some(wgpu::RenderPassColorAttachment {
            view: &target,
            resolve_target: None,
            depth_slice: None,
            ops: wgpu::Operations {
                load: wgpu::LoadOp::Clear(wgpu::Color {
                    r: 17.0 / 255.0,
                    g: 31.0 / 255.0,
                    b: 25.0 / 255.0,
                    a: 1.0,
                }),
                store: wgpu::StoreOp::Store,
            },
        })];
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Draw paired height profiles"),
            color_attachments: &attachments,
            timestamp_writes,
            ..Default::default()
        });
        pass.set_pipeline(&self.draw);
        pass.set_bind_group(0, &self.bindings.draw_group, &[]);
        pass.draw(0..6, 0..self.bindings.instances);
    }
}
