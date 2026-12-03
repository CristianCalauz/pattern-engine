use std::borrow::Cow;

use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;
use web_sys::{HtmlCanvasElement, Performance};

mod empty_space;
mod frame_timestamps;
mod ray_march;
mod view_shader;
use empty_space::{EmptySpaceComparison, EmptySpaceRenderer, WasmEmptySpaceSample};
use frame_timestamps::FrameTimestamps;
use ray_march::{RayMarchDiagnostic, RayMarchMode};
use view_shader::ViewShader;

use crate::{
    attachment_profile::browser::WasmPairedProfileAdapter,
    attachment_profile::chart::ProfileChart,
    attachment_profile::{self, LayerProfile, PairedProfileReadback, Reduction, VIEW_FIELD_SHADER},
    benchmark,
    chamber::{self, ChamberCell, ChamberModel},
    competition,
    gpu::{
        self, ComputeKernel, Field, Gpu, GrowthKernels, TiledPreparation, buffer_binding, entry,
    },
    mixed::{self, Inventory, MixedCell, MixedModel, MixedPair},
    model::{DEFAULT_SALT, DEFAULT_TURN, Mineral, Model, SeedLayout},
};

const SIZE: u32 = 64;
const VIEW_SHADER: &str = include_str!("shaders/view.wgsl");
const MAX_STEPS_PER_SUBMISSION: u32 = 128;
const ATTACHMENT_CUT: u32 = 4;
const PROBE_BYTES: u64 = std::mem::size_of::<[f32; 8]>() as u64;
const ATTACHMENT_PROBE_FLOATS: usize = 20;
const ATTACHMENT_PROBE_BYTES: u64 = std::mem::size_of::<[f32; ATTACHMENT_PROBE_FLOATS]>() as u64;
const PROFILE_SAMPLES: usize = 64;
const PROFILE_BYTES: u64 = std::mem::size_of::<[[f32; 4]; PROFILE_SAMPLES]>() as u64;

fn js(error: impl ToString) -> JsValue {
    JsValue::from_str(&error.to_string())
}

fn seed_layout(name: &str) -> Result<SeedLayout, JsValue> {
    match name {
        "single" => Ok(SeedLayout::Single),
        "near" => Ok(SeedLayout::ClosePair),
        "wide" => Ok(SeedLayout::WidePair),
        _ => Err(js("Unknown seed layout.")),
    }
}

fn selected_mineral(name: &str) -> Result<Mineral, JsValue> {
    match name {
        "halite" => Ok(Mineral::Halite),
        "calcite" => Ok(Mineral::Calcite),
        "fluorite" => Ok(Mineral::Fluorite),
        "beryl" => Ok(Mineral::Beryl),
        _ => Err(js("Unknown mineral.")),
    }
}

fn mixed_pair(name: &str) -> MixedPair {
    if name == "halite-beryl" {
        MixedPair::HaliteBeryl
    } else {
        MixedPair::HaliteCalcite
    }
}

#[wasm_bindgen]
pub fn calcite_facet_normals() -> Vec<f32> {
    Mineral::Calcite
        .facet_normals(0.0)
        .into_iter()
        .flatten()
        .collect()
}

#[wasm_bindgen]
pub fn shared_trial_grid_edge() -> u32 {
    SIZE
}

#[wasm_bindgen]
pub fn shared_trial_steps() -> u32 {
    competition::STEPS
}

#[wasm_bindgen]
pub fn profile_sample_count() -> usize {
    PROFILE_SAMPLES
}

#[wasm_bindgen]
pub struct WasmBenchmarkProtocol {
    pub steps: u32,
    pub grown_steps: u32,
    pub sample_count: usize,
    pub split_sample_count: usize,
    pub rotation_degrees: f32,
    pub field_tolerance: f32,
    pub inventory_tolerance: f64,
}

#[wasm_bindgen]
pub fn benchmark_protocol() -> WasmBenchmarkProtocol {
    WasmBenchmarkProtocol {
        steps: benchmark::STEPS,
        grown_steps: benchmark::GROWN_STEPS,
        sample_count: benchmark::SAMPLES,
        split_sample_count: benchmark::TUNING_SAMPLES,
        rotation_degrees: DEFAULT_TURN,
        field_tolerance: benchmark::FIELD_TOLERANCE,
        inventory_tolerance: benchmark::MASS_TOLERANCE,
    }
}

#[wasm_bindgen]
pub fn benchmark_seed_levels(experiment: &str) -> Result<Vec<f32>, JsValue> {
    match experiment {
        "mixed" | "halite-beryl" => Ok(mixed::DEFAULT_LEVELS.to_vec()),
        "chamber" => Ok(chamber::DEFAULT_LEVELS.to_vec()),
        name => {
            selected_mineral(name)?;
            Ok(vec![DEFAULT_SALT])
        }
    }
}

enum Experiment {
    Single(Mineral),
    Mixed(MixedPair),
    Chamber,
}

#[wasm_bindgen]
pub struct Lab {
    host: wgpu::Instance,
    surface: wgpu::Surface<'static>,
    gpu: Gpu,
    single: Scene,
    halite_override: Option<Scene>,
    halite_transport: [f32; 2],
    mixed: Scene,
    mixed_growth: GrowthKernels,
    mixed_boundary: Option<ComputeKernel>,
    mixed_initial: [Inventory; 2],
    chamber: Scene,
    chamber_growth: GrowthKernels,
    chamber_boundary: Option<ComputeKernel>,
    chamber_initial: [Inventory; 3],
    chamber_model: ChamberModel,
    experiment: Experiment,
    config: wgpu::SurfaceConfiguration,
    pipeline: wgpu::RenderPipeline,
    difference_pipeline: wgpu::RenderPipeline,
    render_layout: wgpu::BindGroupLayout,
    reference_layout: wgpu::BindGroupLayout,
    view: wgpu::Buffer,
    view_shader: ViewShader,
    probe: SliceSampler,
    attachment_probe: SliceSampler,
    attachment_profile: LayerProfile,
    transport_profile: LayerProfile,
    paired_readback: PairedProfileReadback,
    profile_chart: Option<ProfileChart>,
    live_profile_chart: Option<ProfileChart>,
    profile: SliceSampler,
    profile_endpoints: wgpu::Buffer,
    trials: Option<TrialViews>,
    performance: Option<Performance>,
    frame_submitted_ms: Option<f64>,
    frame_timestamps: Option<FrameTimestamps>,
    frame_timestamp_slot: Option<u32>,
    empty_space_comparison: Option<EmptySpaceComparison>,
    ray_march_diagnostic: Option<RayMarchDiagnostic>,
    live_empty_space: Option<EmptySpaceRenderer>,
}

struct Scene {
    field: Field,
    groups: [wgpu::BindGroup; 2],
}

impl Scene {
    fn new(gpu: &Gpu, layout: &wgpu::BindGroupLayout, view: &wgpu::Buffer, field: Field) -> Self {
        let groups =
            std::array::from_fn(|i| volume_binding(&gpu.device, layout, view, &field.buffers[i]));
        Self { field, groups }
    }

    fn active_group(&self) -> &wgpu::BindGroup {
        &self.groups[self.field.index]
    }
}

fn halite_profiles(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    size: u32,
) -> (LayerProfile, LayerProfile, PairedProfileReadback) {
    let attachment = LayerProfile::new(
        device,
        layout,
        size,
        Reduction::Rectangular {
            tile: [32, 2],
            cache_neighbors: false,
        },
    );
    let transport = LayerProfile::new(device, layout, size, Reduction::Transport);
    let readback = PairedProfileReadback::new(device, &attachment, &transport);
    (attachment, transport, readback)
}

struct TrialViews {
    mode: u32,
    beryl_palette: bool,
    groups: Vec<wgpu::BindGroup>,
    references: Vec<wgpu::BindGroup>,
}

struct SliceSampler {
    pipeline: wgpu::ComputePipeline,
    output: wgpu::Buffer,
    readback: wgpu::Buffer,
    group: wgpu::BindGroup,
}

impl SliceSampler {
    fn new(
        device: &wgpu::Device,
        inputs: &[&wgpu::BindGroupLayout],
        shader: &wgpu::ShaderModule,
        kernel: &str,
        bytes: u64,
        output_binding: u32,
        endpoints: Option<&wgpu::Buffer>,
    ) -> Self {
        let mut entries = vec![buffer_binding(
            output_binding,
            wgpu::ShaderStages::COMPUTE,
            wgpu::BufferBindingType::Storage { read_only: false },
        )];
        if endpoints.is_some() {
            entries.push(buffer_binding(
                1,
                wgpu::ShaderStages::COMPUTE,
                wgpu::BufferBindingType::Uniform,
            ));
        }
        let result_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some(kernel),
            entries: &entries,
        });
        let mut groups: Vec<_> = inputs.iter().copied().map(Some).collect();
        groups.push(Some(&result_layout));
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some(kernel),
            bind_group_layouts: &groups,
            immediate_size: 0,
        });
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some(kernel),
            layout: Some(&layout),
            module: shader,
            entry_point: Some(kernel),
            compilation_options: Default::default(),
            cache: None,
        });
        let output = gpu::buffer(
            device,
            "Slice sample output",
            bytes,
            wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        );
        let readback = gpu::buffer(
            device,
            "Slice sample readback",
            bytes,
            wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        );
        let mut buffers = vec![entry(output_binding, &output)];
        if let Some(endpoints) = endpoints {
            buffers.push(entry(1, endpoints));
        }
        let group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some(kernel),
            layout: &result_layout,
            entries: &buffers,
        });
        Self {
            pipeline,
            output,
            readback,
            group,
        }
    }

    async fn sample(&self, gpu: &Gpu, inputs: &[&wgpu::BindGroup]) -> Result<Vec<u8>, JsValue> {
        let mut encoder = gpu.encoder("Sample chamber slice");
        {
            let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
                label: Some("Sample the cutaway"),
                timestamp_writes: None,
            });
            pass.set_pipeline(&self.pipeline);
            for (index, &group) in inputs.iter().enumerate() {
                pass.set_bind_group(index as u32, group, &[]);
            }
            pass.set_bind_group(inputs.len() as u32, &self.group, &[]);
            pass.dispatch_workgroups(1, 1, 1);
        }
        encoder.copy_buffer_to_buffer(&self.output, 0, &self.readback, 0, self.output.size());
        gpu.queue.submit([encoder.finish()]);
        gpu.map_bytes(&self.readback).await.map_err(js)
    }
}

fn view_uniforms(
    [width, height]: [u32; 2],
    size: u32,
    [yaw, pitch, distance]: [f32; 3],
    channel: u32,
    slice: f32,
    material: [f32; 4],
) -> [f32; 12] {
    [
        width as f32,
        height as f32,
        distance,
        yaw,
        pitch,
        channel as f32,
        size as f32,
        slice,
        material[0],
        material[1],
        material[2],
        material[3],
    ]
}

fn probe_pixel(dimensions: [u32; 2], coordinates: [f32; 2]) -> Option<[f32; 2]> {
    coordinates
        .iter()
        .all(|value| (0.0..=1.0).contains(value))
        .then(|| {
            std::array::from_fn(|i| {
                let size = dimensions[i] as f32;
                (coordinates[i] * size).floor().min(size - 1.0) + 0.5
            })
        })
}

fn volume_binding(
    device: &wgpu::Device,
    layout: &wgpu::BindGroupLayout,
    view: &wgpu::Buffer,
    volume: &wgpu::Buffer,
) -> wgpu::BindGroup {
    device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Crystal volume view"),
        layout,
        entries: &[entry(0, view), entry(1, volume)],
    })
}

fn view_pipeline(
    device: &wgpu::Device,
    layouts: &[Option<&wgpu::BindGroupLayout>],
    shader: &wgpu::ShaderModule,
    format: wgpu::TextureFormat,
    fragment: &str,
) -> wgpu::RenderPipeline {
    let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some(fragment),
        bind_group_layouts: layouts,
        immediate_size: 0,
    });
    device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some(fragment),
        layout: Some(&layout),
        vertex: wgpu::VertexState {
            module: shader,
            entry_point: Some("triangle"),
            buffers: &[],
            compilation_options: Default::default(),
        },
        fragment: Some(wgpu::FragmentState {
            module: shader,
            entry_point: Some(fragment),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: None,
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    })
}

#[wasm_bindgen]
pub async fn create_lab(
    canvas: HtmlCanvasElement,
    salt: f32,
    rotation: f32,
    layout_name: String,
    mineral: String,
    second_level: f32,
    fluorite_level: f32,
    size: Option<u32>,
    view_reads: Option<String>,
) -> Result<Lab, JsValue> {
    let size = size.unwrap_or(SIZE);
    let view_shader = ViewShader::parse(view_reads.as_deref().unwrap_or("original"))?;
    let view_source = view_shader.source()?;
    let halite = Model::new(size, rotation).map_err(js)?;
    let (width, height) = (canvas.width().max(1), canvas.height().max(1));
    let host = gpu::instance();
    let surface = host
        .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
        .map_err(js)?;
    let gpu = Gpu::open_for_lab(&host, &surface).await.map_err(js)?;
    let [mixed_growth, chamber_growth] = gpu.shared_direct_kernels().await.map_err(js)?;
    let field = Field::new(&gpu, halite);
    let mixed_field =
        Field::from_model::<MixedCell>(&gpu, size, &MixedModel::new(size, rotation).map_err(js)?);
    let chamber_model = ChamberModel::new(size, rotation).map_err(js)?;
    let chamber_field = Field::from_model::<ChamberCell>(&gpu, size, &chamber_model);

    let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let config = surface
        .get_default_config(&gpu.adapter, width, height)
        .ok_or_else(|| js("The GPU cannot present to this canvas."))?;
    surface.configure(&gpu.device, &config);
    let view = gpu.device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Orbit camera and cutaway"),
        size: view_shader.uniform_size(),
        usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let view_stages = wgpu::ShaderStages::FRAGMENT | wgpu::ShaderStages::COMPUTE;
    let layout = attachment_profile::field_layout(&gpu.device, view_shader.view_stages());
    let scene = |field| Scene::new(&gpu, &layout, &view, field);
    let single = scene(field);
    let mixed = scene(mixed_field);
    let chamber = scene(chamber_field);
    let reference_layout = gpu
        .device
        .create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Isolated trial field"),
            entries: &[buffer_binding(
                0,
                view_stages,
                wgpu::BufferBindingType::Storage { read_only: true },
            )],
        });
    let shader = gpu
        .device
        .create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Crystal ray marcher"),
            source: wgpu::ShaderSource::Wgsl(Cow::Owned(view_source)),
        });
    let pipeline = view_pipeline(
        &gpu.device,
        &[Some(&layout)],
        &shader,
        config.format,
        "crystal",
    );
    let difference_pipeline = view_pipeline(
        &gpu.device,
        &[Some(&layout), Some(&reference_layout)],
        &shader,
        config.format,
        "difference",
    );
    let probe = SliceSampler::new(
        &gpu.device,
        &[&layout, &reference_layout],
        &shader,
        "probe_difference",
        PROBE_BYTES,
        0,
        None,
    );
    let attachment_probe = SliceSampler::new(
        &gpu.device,
        &[&layout],
        &shader,
        "probe_attachment",
        ATTACHMENT_PROBE_BYTES,
        1,
        None,
    );
    let (attachment_profile, transport_profile, paired_readback) =
        halite_profiles(&gpu.device, &layout, size);
    let profile_endpoints = gpu::buffer(
        &gpu.device,
        "Line profile endpoints",
        16,
        wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
    );
    let profile = SliceSampler::new(
        &gpu.device,
        &[&layout, &reference_layout],
        &shader,
        "profile_difference",
        PROFILE_BYTES,
        0,
        Some(&profile_endpoints),
    );
    if let Some(error) = scope.pop().await {
        return Err(js(error));
    }
    let mut lab = Lab {
        host,
        surface,
        gpu,
        single,
        halite_override: None,
        halite_transport: [halite.diffusion(), halite.saturation()],
        mixed,
        mixed_growth,
        mixed_boundary: None,
        mixed_initial: [Inventory::default(); 2],
        chamber,
        chamber_growth,
        chamber_boundary: None,
        chamber_initial: [Inventory::default(); 3],
        chamber_model,
        experiment: Experiment::Single(Mineral::Halite),
        config,
        pipeline,
        difference_pipeline,
        render_layout: layout,
        reference_layout,
        view,
        view_shader,
        probe,
        attachment_probe,
        attachment_profile,
        transport_profile,
        paired_readback,
        profile_chart: None,
        live_profile_chart: None,
        profile,
        profile_endpoints,
        trials: None,
        performance: web_sys::window().and_then(|window| window.performance()),
        frame_submitted_ms: None,
        frame_timestamps: None,
        frame_timestamp_slot: None,
        empty_space_comparison: None,
        ray_march_diagnostic: None,
        live_empty_space: None,
    };
    lab.reset(
        salt,
        rotation,
        &layout_name,
        &mineral,
        second_level,
        fluorite_level,
    )?;
    Ok(lab)
}

#[wasm_bindgen]
impl Lab {
    pub fn adapter(&self) -> String {
        self.gpu.label()
    }

    pub fn paired_profile_adapter(&self) -> WasmPairedProfileAdapter {
        WasmPairedProfileAdapter::new(&self.gpu)
    }

    pub fn grid_edge(&self) -> u32 {
        if matches!(self.experiment, Experiment::Single(Mineral::Halite)) {
            self.halite_grid_edge()
        } else {
            self.single.field.size
        }
    }

    pub fn halite_grid_edge(&self) -> u32 {
        self.halite_scene().field.size
    }

    pub async fn set_halite_grid(
        &mut self,
        size: u32,
        salt: f32,
        rotation: f32,
        layout: String,
    ) -> Result<(), JsValue> {
        let model = Model::new(size, rotation).map_err(js)?;
        let initial = model.seed_layout(salt, seed_layout(&layout)?).map_err(js)?;
        let device = &self.gpu.device;
        let memory = device.push_error_scope(wgpu::ErrorFilter::OutOfMemory);
        let validation = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let mut field = Field::new(&self.gpu, model);
        field.upload(&self.gpu, &initial);
        drop(initial);
        let scene = Scene::new(&self.gpu, &self.render_layout, &self.view, field);
        let (attachment, transport, readback) = halite_profiles(device, &self.render_layout, size);
        let bindings = [&self.profile_chart, &self.live_profile_chart].map(|chart| {
            chart
                .as_ref()
                .map(|chart| chart.profile_bindings(device, &attachment, &transport))
        });
        self.gpu.queue.submit([]);
        let validation = validation.pop();
        let memory = memory.pop();
        self.gpu.finish().await.map_err(js)?;
        if let Some(error) = validation.await.or(memory.await) {
            return Err(js(error));
        }

        if size == self.single.field.size {
            self.single = scene;
            self.halite_override = None;
        } else {
            self.halite_override = Some(scene);
        }
        self.attachment_profile = attachment;
        self.transport_profile = transport;
        self.paired_readback = readback;
        for (chart, bindings) in [&mut self.profile_chart, &mut self.live_profile_chart]
            .into_iter()
            .zip(bindings)
        {
            if let Some((chart, bindings)) = chart.as_mut().zip(bindings) {
                chart.set_profile_bindings(bindings);
            }
        }
        self.halite_transport = [model.diffusion(), model.saturation()];
        self.experiment = Experiment::Single(Mineral::Halite);
        self.trials = None;
        Ok(())
    }

    pub fn direct_workgroup(&self) -> String {
        self.gpu.direct().workgroup_label()
    }

    pub fn tiled_workgroup(&self) -> String {
        gpu::tiled_workgroup_label()
    }

    pub fn reset(
        &mut self,
        salt: f32,
        rotation: f32,
        layout: &str,
        mineral: &str,
        second_level: f32,
        fluorite_level: f32,
    ) -> Result<(), JsValue> {
        let size = self.single.field.size;
        self.experiment = match mineral {
            "mixed" | "halite-beryl" => {
                let pair = mixed_pair(mineral);
                let model = MixedModel::for_pair(size, rotation, pair).map_err(js)?;
                let initial = model.seed([salt, second_level]).map_err(js)?;
                self.mixed_initial = mixed::inventories(&initial);
                self.mixed.field.set_model(&self.gpu, &model);
                self.mixed.field.upload(&self.gpu, &initial);
                Experiment::Mixed(pair)
            }
            "chamber" => {
                let model = ChamberModel::new(size, rotation).map_err(js)?;
                let initial = model
                    .seed([salt, second_level, fluorite_level])
                    .map_err(js)?;
                self.chamber_initial = chamber::inventories(&initial);
                self.chamber_model = model;
                self.chamber.field.set_model(&self.gpu, &model);
                self.chamber.field.upload(&self.gpu, &initial);
                Experiment::Chamber
            }
            _ => {
                let mineral = selected_mineral(mineral)?;
                let scene = if mineral == Mineral::Halite {
                    self.halite_override.as_mut().unwrap_or(&mut self.single)
                } else {
                    &mut self.single
                };
                let model = Model::for_mineral(scene.field.size, rotation, mineral).map_err(js)?;
                scene.field.reset(
                    &self.gpu,
                    model,
                    &model.seed_layout(salt, seed_layout(layout)?).map_err(js)?,
                );
                Experiment::Single(mineral)
            }
        };
        self.trials = None;
        Ok(())
    }

    pub fn resize(&mut self, width: u32, height: u32) {
        let (width, height) = (width.max(1), height.max(1));
        if (width, height) != (self.config.width, self.config.height) {
            self.config.width = width;
            self.config.height = height;
            self.surface.configure(&self.gpu.device, &self.config);
        }
    }

    pub fn advance_halite(&mut self, steps: u32) -> Result<js_sys::Promise, JsValue> {
        if !matches!(self.experiment, Experiment::Single(Mineral::Halite)) {
            return Err(js(
                "Select the live halite chamber to advance the saved field.",
            ));
        }
        advance_playback_field(
            &self.gpu,
            &mut self
                .halite_override
                .as_mut()
                .unwrap_or(&mut self.single)
                .field,
            self.gpu.direct(),
            steps,
        )
    }

    pub fn advance_chamber(&mut self, steps: u32) -> Result<js_sys::Promise, JsValue> {
        if !matches!(self.experiment, Experiment::Chamber) {
            return Err(js("Select the three-mineral chamber to advance growth."));
        }
        advance_playback_field(
            &self.gpu,
            &mut self.chamber.field,
            &self.chamber_growth.direct,
            steps,
        )
    }

    pub fn advance_chamber_with_dispatch(
        &mut self,
        steps: u32,
        dispatch: &str,
    ) -> Result<js_sys::Promise, JsValue> {
        if dispatch == "direct" {
            return self.advance_chamber(steps);
        }
        if !matches!(self.experiment, Experiment::Chamber) {
            return Err(js("Select the three-mineral chamber to advance growth."));
        }
        if !matches!(dispatch, "tiled" | "split") {
            return Err(js("Expected direct, tiled, or split chamber dispatch."));
        }
        let tiled = self
            .chamber_growth
            .prepared_tiled()
            .ok_or_else(|| js("Calibrate the chamber to prepare the tiled pipeline."))?;
        if dispatch == "tiled" {
            return advance_playback_field(&self.gpu, &mut self.chamber.field, tiled, steps);
        }
        let boundary = self
            .chamber_boundary
            .as_ref()
            .ok_or_else(|| js("Calibrate the chamber to prepare the split boundary pipeline."))?;
        let partition = gpu::ChamberPartition::new(self.chamber.field.size);
        submit_playback_steps(&self.gpu, steps, |encoder| {
            self.chamber.field.encode_chamber_partition(
                encoder,
                [tiled, boundary],
                partition,
                None,
                steps,
                None,
            );
        })
    }

    pub async fn prepare_chamber_frame_tiling(&mut self) -> Result<(), JsValue> {
        self.gpu
            .prepare_growth_pair(&mut self.chamber_growth, false)
            .await
            .map_err(js)?;
        Ok(())
    }

    pub fn frame(
        &mut self,
        steps: u32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        cut_mode: u32,
        slice: f32,
        trial: Option<u32>,
        difference_scale: Option<f32>,
        attachment: Option<bool>,
        measure_attachment: Option<bool>,
        measure_transport: Option<bool>,
        pack_profiles: Option<bool>,
        chart_width: Option<u32>,
        chart_height: Option<u32>,
        track_submission: Option<bool>,
        timestamp_frame: Option<bool>,
        tiled_chamber: Option<bool>,
        skip_empty_blocks: Option<bool>,
    ) -> Result<bool, JsValue> {
        self.frame_submitted_ms = None;
        self.frame_timestamp_slot = None;
        let skip = if skip_empty_blocks.unwrap_or(false) {
            if !matches!(self.experiment, Experiment::Chamber)
                || !(1..=3).contains(&cut_mode)
                || trial.is_some()
                || difference_scale.is_some()
            {
                return Err(js(
                    "Empty-space skipping requires the live three-mineral cutaway.",
                ));
            }
            Some(
                self.live_empty_space
                    .as_ref()
                    .ok_or_else(|| js("Prepare the live empty-space renderer first."))?,
            )
        } else {
            None
        };
        let starts_with_growth = steps > 0 && difference_scale.is_none() && trial.is_none();
        let chamber_kernel = if tiled_chamber.unwrap_or(false) && starts_with_growth {
            if !matches!(self.experiment, Experiment::Chamber) {
                return Err(js("Tiled frames require the three-mineral chamber."));
            }
            self.chamber_growth
                .prepared_tiled()
                .ok_or_else(|| js("Prepare the chamber tiled pipeline before drawing growth."))?
        } else {
            &self.chamber_growth.direct
        };
        let measure_attachment = measure_attachment.unwrap_or(false);
        let measure_transport = measure_transport.unwrap_or(false);
        let pack_profiles =
            measure_attachment && measure_transport && pack_profiles.unwrap_or(false);
        let chart_size = chart_width.zip(chart_height).filter(|_| {
            measure_attachment
                && measure_transport
                && !pack_profiles
                && attachment.unwrap_or(false)
                && cut_mode != 0
                && trial.is_none()
                && difference_scale.is_none()
                && matches!(self.experiment, Experiment::Single(Mineral::Halite))
        });
        if pack_profiles && !self.paired_readback.available() {
            return Err(js("The paired profile readback is still in use."));
        }
        if chart_size.is_none()
            && !pack_profiles
            && measure_attachment
            && !self.attachment_profile.available()
        {
            return Err(js("The attachment profile readback is still in use."));
        }
        if chart_size.is_none()
            && !pack_profiles
            && measure_transport
            && !self.transport_profile.available()
        {
            return Err(js("The transport profile readback is still in use."));
        }
        let texture = match self.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(texture)
            | wgpu::CurrentSurfaceTexture::Suboptimal(texture) => texture,
            wgpu::CurrentSurfaceTexture::Outdated => {
                self.surface.configure(&self.gpu.device, &self.config);
                return Ok(false);
            }
            wgpu::CurrentSurfaceTexture::Timeout | wgpu::CurrentSurfaceTexture::Occluded => {
                return Ok(false);
            }
            other => {
                return Err(js(format!(
                    "The canvas GPU surface stopped responding. {other:?}"
                )));
            }
        };
        // Acquire both targets before advancing the field or marking any readback pending.
        let chart_target = if let Some((width, height)) = chart_size {
            let chart = self
                .live_profile_chart
                .as_mut()
                .ok_or_else(|| js("Live profile chart: no render surface"))?;
            let target = chart
                .acquire(&self.gpu, width.max(1), height.max(1))
                .map_err(|error| js(format!("Live profile chart: {error}")))?;
            Some(target)
        } else {
            None
        };
        let target = texture.texture.create_view(&Default::default());
        let mut encoder = self.gpu.encoder("Simulate and present minerals");
        let timer = self.frame_timestamps.as_ref().filter(|timer| {
            timestamp_frame.unwrap_or(false)
                && timer.available()
                && (!timer.separate_passes
                    || (starts_with_growth && matches!(self.experiment, Experiment::Chamber)))
        });
        let size = self.grid_edge();
        let (mode, group, reference, skip_bindings) = if let Some(scale) = difference_scale {
            if !scale.is_finite() || scale <= 0.0 {
                return Err(js("The concentration difference scale must be positive."));
            }
            let (mode, group, reference) = self.difference_fields(cut_mode)?;
            (mode, group, Some(reference), None)
        } else if let Some(index) = trial {
            self.trials
                .as_ref()
                .and_then(|trials| {
                    trials
                        .groups
                        .get(index as usize)
                        .map(|group| (trials.mode, group, None, None))
                })
                .ok_or_else(|| js("This growth trial is unavailable."))?
        } else {
            let (scene, kernel, mode) = match self.experiment {
                Experiment::Single(Mineral::Halite) => (
                    self.halite_override.as_mut().unwrap_or(&mut self.single),
                    self.gpu.direct(),
                    Mineral::Halite as u32,
                ),
                Experiment::Single(Mineral::Beryl) => (&mut self.single, self.gpu.direct(), 0),
                Experiment::Single(mineral) => {
                    (&mut self.single, self.gpu.direct(), mineral as u32)
                }
                Experiment::Mixed(_) => (&mut self.mixed, &self.mixed_growth.direct, 3),
                Experiment::Chamber => (&mut self.chamber, chamber_kernel, 4),
            };
            scene.field.encode(
                &mut encoder,
                kernel,
                steps.min(MAX_STEPS_PER_SUBMISSION),
                timer.and_then(|timer| timer.compute_writes(true, timer.separate_passes)),
            );
            let bindings = skip.map(|renderer| {
                renderer.encode_blocks(&mut encoder, &scene.field, None);
                renderer.bindings(&scene.field)
            });
            (mode, scene.active_group(), None, bindings)
        };
        let attachment = attachment.unwrap_or(false)
            && matches!(self.experiment, Experiment::Single(Mineral::Halite))
            && trial.is_none()
            && reference.is_none()
            && cut_mode != 0;
        let samples_profiles = attachment && (measure_attachment || measure_transport);
        let [diffusion, saturation] = if attachment {
            self.halite_transport
        } else {
            [0.0; 2]
        };
        let beryl_palette = if trial.is_some() || difference_scale.is_some() {
            self.trials.as_ref().is_some_and(|view| view.beryl_palette)
        } else {
            matches!(
                self.experiment,
                Experiment::Single(Mineral::Beryl) | Experiment::Mixed(MixedPair::HaliteBeryl)
            )
        };
        let uniforms = view_uniforms(
            [self.config.width, self.config.height],
            size,
            [yaw, pitch, distance],
            if attachment { ATTACHMENT_CUT } else { cut_mode },
            slice,
            [
                mode as f32,
                difference_scale.unwrap_or(0.0),
                if beryl_palette { 1.0 } else { diffusion },
                saturation,
            ],
        );
        self.view_shader
            .write_uniforms(&self.gpu.queue, &self.view, &uniforms);
        {
            let attachments = [Some(wgpu::RenderPassColorAttachment {
                view: &target,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })];
            let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                label: Some("Draw the crystal and solution"),
                color_attachments: &attachments,
                timestamp_writes: timer.and_then(|timer| {
                    timer.render_writes(
                        timer.separate_passes || !starts_with_growth,
                        !samples_profiles,
                    )
                }),
                ..Default::default()
            });
            let (pipeline, draw_group) = skip_bindings.unwrap_or((
                if reference.is_some() {
                    &self.difference_pipeline
                } else {
                    &self.pipeline
                },
                group,
            ));
            pass.set_pipeline(pipeline);
            pass.set_bind_group(0, draw_group, &[]);
            if let Some(reference) = reference {
                pass.set_bind_group(1, reference, &[]);
            }
            pass.draw(0..3, 0..1);
        }
        if attachment {
            // Keep the two compute passes adjacent when both profiles are sampled.
            if measure_attachment {
                self.attachment_profile.encode(
                    &mut encoder,
                    group,
                    timer.and_then(|timer| {
                        timer.compute_writes(false, !measure_transport && chart_target.is_none())
                    }),
                );
            }
            if measure_transport {
                self.transport_profile.encode(
                    &mut encoder,
                    group,
                    timer.and_then(|timer| timer.compute_writes(false, chart_target.is_none())),
                );
            }
            if let Some((chart, target)) =
                self.live_profile_chart.as_ref().zip(chart_target.as_ref())
            {
                chart.encode(
                    &mut encoder,
                    &target.texture,
                    timer.and_then(|timer| timer.render_writes(false, true)),
                );
            } else if pack_profiles {
                self.paired_readback.stage_sample(
                    &mut encoder,
                    &self.attachment_profile,
                    &self.transport_profile,
                );
            } else {
                if measure_attachment {
                    self.attachment_profile.stage_sample(&mut encoder);
                }
                if measure_transport {
                    self.transport_profile.stage_sample(&mut encoder);
                }
            }
        }
        if timer.is_some() {
            self.frame_timestamp_slot = self
                .frame_timestamps
                .as_mut()
                .map(|timer| timer.resolve(&mut encoder));
        }
        self.gpu.queue.submit([encoder.finish()]);
        if track_submission.unwrap_or(false) {
            self.frame_submitted_ms = self.performance.as_ref().map(Performance::now);
        }
        self.gpu.queue.present(texture);
        if let Some(target) = chart_target {
            self.gpu.queue.present(target);
        }
        Ok(true)
    }

    pub fn frame_submitted_ms(&self) -> Option<f64> {
        self.frame_submitted_ms
    }

    pub fn frame_timestamps_supported(&self) -> bool {
        FrameTimestamps::supported(&self.gpu)
    }

    /// Prepare the alternative cutaway used by the live playback benchmark.
    pub async fn prepare_live_empty_space(&mut self) -> Result<(), JsValue> {
        if !matches!(self.experiment, Experiment::Chamber) {
            return Err(js(
                "Select the three-mineral chamber before preparing empty-space skipping.",
            ));
        }
        if self.live_empty_space.is_some() {
            return Ok(());
        }
        let scope = self
            .gpu
            .device
            .push_error_scope(wgpu::ErrorFilter::Validation);
        let renderer = EmptySpaceRenderer::new(
            &self.gpu,
            &self.view,
            &self.chamber.field,
            self.config.format,
        );
        if let Some(error) = scope.pop().await {
            return Err(js(error));
        }
        self.live_empty_space = Some(renderer?);
        Ok(())
    }

    pub async fn prepare_empty_space_comparison(
        &mut self,
        width: u32,
        height: u32,
        view_reads: Option<String>,
    ) -> Result<(), JsValue> {
        if !matches!(self.experiment, Experiment::Chamber) || !self.frame_timestamps_supported() {
            return Err(js(
                "Empty-space comparisons require a three-mineral chamber and GPU timestamps.",
            ));
        }
        let limit = self.gpu.device.limits().max_texture_dimension_2d;
        if width == 0 || height == 0 || width > limit || height > limit {
            return Err(js(
                "The comparison requires supported framebuffer dimensions.",
            ));
        }
        let view_reads = view_reads.as_deref().map(ViewShader::parse).transpose()?;
        let scope = self
            .gpu
            .device
            .push_error_scope(wgpu::ErrorFilter::Validation);
        let comparison = EmptySpaceComparison::new(
            &self.gpu,
            &self.render_layout,
            &self.chamber.field,
            [width, height],
            view_reads,
        );
        if let Some(error) = scope.pop().await {
            return Err(js(error));
        }
        self.empty_space_comparison = Some(comparison?);
        Ok(())
    }

    pub async fn compare_empty_space_frame(
        &mut self,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
        skip_first: bool,
        reuse_blocks: Option<bool>,
    ) -> Result<WasmEmptySpaceSample, JsValue> {
        if !matches!(self.experiment, Experiment::Chamber)
            || ![yaw, pitch, distance, slice]
                .into_iter()
                .all(f32::is_finite)
            || distance <= 0.0
            || channel > 3
            || !(-1.0..=1.0).contains(&slice)
        {
            return Err(js(
                "The comparison requires a chamber and a valid camera and cutaway.",
            ));
        }
        let comparison = self
            .empty_space_comparison
            .as_mut()
            .ok_or_else(|| js("Prepare the empty-space comparison first."))?;
        comparison
            .measure(
                &self.gpu,
                &self.chamber.field,
                [yaw, pitch, distance],
                channel,
                slice,
                skip_first,
                reuse_blocks.unwrap_or(false),
            )
            .await
    }

    pub async fn capture_ray_march(
        &mut self,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<u16>, JsValue> {
        Ok(self
            .capture_ray_march_breakdown(width, height, yaw, pitch, distance, channel, slice)
            .await?
            .into_iter()
            .map(|packed| (packed & ray_march::COARSE_MASK) as u16)
            .collect())
    }

    pub async fn capture_ray_march_breakdown(
        &mut self,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<u32>, JsValue> {
        self.capture_diagnostic(
            [width, height],
            [yaw, pitch, distance],
            channel,
            slice,
            RayMarchMode::Samples,
        )
        .await
    }

    pub async fn capture_shading_footprint(
        &mut self,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<u32>, JsValue> {
        self.capture_diagnostic(
            [width, height],
            [yaw, pitch, distance],
            channel,
            slice,
            RayMarchMode::ShadingFootprint,
        )
        .await
    }

    pub async fn capture_refinement_footprint(
        &mut self,
        width: u32,
        height: u32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<u32>, JsValue> {
        self.capture_diagnostic(
            [width, height],
            [yaw, pitch, distance],
            channel,
            slice,
            RayMarchMode::RefinementFootprint,
        )
        .await
    }

    pub fn begin_frame_timestamps(&mut self, capacity: u32) -> bool {
        self.frame_timestamps = FrameTimestamps::new(&self.gpu, capacity, false);
        self.frame_timestamps.is_some()
    }

    /// Read two elapsed times per slot, in growth then render order, for chamber growth frames.
    pub fn begin_chamber_pass_timestamps(&mut self, capacity: u32) -> bool {
        if !matches!(self.experiment, Experiment::Chamber) {
            return false;
        }
        self.frame_timestamps = FrameTimestamps::new(&self.gpu, capacity, true);
        self.frame_timestamps.is_some()
    }

    pub fn frame_timestamp_slot(&self) -> Option<u32> {
        self.frame_timestamp_slot
    }

    pub fn read_frame_timestamps(&mut self) -> Option<js_sys::Promise> {
        self.frame_timestamps
            .take()
            .map(|timer| timer.read(&self.gpu))
    }

    pub fn discard_frame_timestamps(&mut self) {
        self.frame_timestamps = None;
    }

    pub fn wait_for_frame(&self) -> js_sys::Promise {
        let work = self.gpu.submitted_work();
        future_to_promise(async move { work.await.map(|()| JsValue::UNDEFINED).map_err(js) })
    }

    pub fn read_attachment_profile(&self) -> Result<js_sys::Promise, JsValue> {
        let read = self.attachment_profile.read::<u32>().map_err(js)?;
        Ok(future_to_promise(async move {
            let counts = read.await.map_err(js)?;
            Ok(js_sys::Uint32Array::from(counts.as_slice()).into())
        }))
    }

    pub fn read_transport_profile(&self) -> Result<js_sys::Promise, JsValue> {
        let read = self.transport_profile.read::<f32>().map_err(js)?;
        Ok(future_to_promise(async move {
            let flow = read.await.map_err(js)?;
            Ok(js_sys::Float32Array::from(flow.as_slice()).into())
        }))
    }

    pub fn read_paired_profiles(&self) -> Result<js_sys::Promise, JsValue> {
        let read = self.paired_readback.read().map_err(js)?;
        Ok(future_to_promise(async move {
            let (counts, flow) = read.await.map_err(js)?;
            let pair = js_sys::Array::new();
            pair.push(&js_sys::Uint32Array::from(counts.as_slice()));
            pair.push(&js_sys::Float32Array::from(flow.as_slice()));
            Ok(pair.into())
        }))
    }

    pub async fn prepare_profile_chart(
        &mut self,
        canvas: HtmlCanvasElement,
        live: Option<bool>,
    ) -> Result<(), JsValue> {
        let chart = if live.unwrap_or(false) {
            &mut self.live_profile_chart
        } else {
            &mut self.profile_chart
        };
        if chart.is_none() {
            *chart = Some(
                ProfileChart::new(
                    &self.host,
                    &self.gpu,
                    canvas,
                    &self.attachment_profile,
                    &self.transport_profile,
                )
                .await
                .map_err(js)?,
            );
        }
        Ok(())
    }

    pub fn submit_profile_chart(
        &mut self,
        width: u32,
        height: u32,
        resident: bool,
    ) -> Result<(), JsValue> {
        if !matches!(self.experiment, Experiment::Single(Mineral::Halite)) {
            return Err(js("Select the live halite chamber to draw its profiles."));
        }
        if !resident && !self.paired_readback.available() {
            return Err(js("The paired profile readback is still in use."));
        }
        let uniforms = self.halite_profile_uniforms();
        let mut encoder = self.gpu.encoder("Update paired profile chart");
        let field = self.halite_scene().active_group();
        self.attachment_profile.encode(&mut encoder, field, None);
        self.transport_profile.encode(&mut encoder, field, None);
        let texture = if resident {
            let chart = self
                .profile_chart
                .as_mut()
                .ok_or_else(|| js("The GPU profile chart is unavailable."))?;
            let texture = chart
                .acquire(&self.gpu, width.max(1), height.max(1))
                .map_err(js)?;
            chart.encode(&mut encoder, &texture.texture, None);
            Some(texture)
        } else {
            self.paired_readback.stage_sample(
                &mut encoder,
                &self.attachment_profile,
                &self.transport_profile,
            );
            None
        };
        self.gpu
            .queue
            .write_buffer(&self.view, 0, bytemuck::cast_slice(&uniforms));
        self.gpu.queue.submit([encoder.finish()]);
        if let Some(texture) = texture {
            self.gpu.queue.present(texture);
        }
        Ok(())
    }

    pub async fn probe_attachment(
        &mut self,
        x: f32,
        y: f32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        slice: f32,
    ) -> Result<Vec<f32>, JsValue> {
        if !matches!(self.experiment, Experiment::Single(Mineral::Halite)) {
            return Err(js("Select the live halite chamber to probe attachment."));
        }
        let dimensions = [self.config.width, self.config.height];
        let Some([pixel_x, pixel_y]) = probe_pixel(dimensions, [x, y]) else {
            return Ok(Vec::new());
        };
        if !(-1.0..=1.0).contains(&slice) {
            return Ok(Vec::new());
        }
        let [diffusion, saturation] = self.halite_transport;
        let uniforms = view_uniforms(
            dimensions,
            self.grid_edge(),
            [yaw, pitch, distance],
            ATTACHMENT_CUT,
            slice,
            [diffusion, saturation, pixel_x, pixel_y],
        );
        self.view_shader
            .write_uniforms(&self.gpu.queue, &self.view, &uniforms);
        let field = self.halite_scene().active_group();
        let bytes = self.attachment_probe.sample(&self.gpu, &[field]).await?;
        let [
            dissolved,
            support,
            room,
            hit,
            x,
            y,
            z,
            eligible,
            saturation,
            minimum_support,
            initial_dissolved,
            _,
            west,
            east,
            down,
            up,
            back,
            front,
            reflecting,
            _,
        ]: [f32; ATTACHMENT_PROBE_FLOATS] = bytemuck::pod_read_unaligned(&bytes);
        Ok(if hit == 1.0 {
            vec![
                dissolved,
                support,
                room,
                x,
                y,
                z,
                eligible,
                saturation,
                minimum_support,
                initial_dissolved,
                west,
                east,
                down,
                up,
                back,
                front,
                reflecting,
            ]
        } else {
            Vec::new()
        })
    }

    pub async fn probe_difference(
        &mut self,
        x: f32,
        y: f32,
        yaw: f32,
        pitch: f32,
        distance: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<f32>, JsValue> {
        let dimensions = [self.config.width, self.config.height];
        let Some([pixel_x, pixel_y]) = probe_pixel(dimensions, [x, y]) else {
            return Ok(Vec::new());
        };
        let (mode, shared, isolated) = self.difference_fields(channel)?;
        let uniforms = view_uniforms(
            dimensions,
            self.grid_edge(),
            [yaw, pitch, distance],
            channel,
            slice,
            [mode as f32, 0.0, pixel_x, pixel_y],
        );
        self.view_shader
            .write_uniforms(&self.gpu.queue, &self.view, &uniforms);
        let bytes = self.probe.sample(&self.gpu, &[shared, isolated]).await?;
        let [
            shared,
            alone,
            difference,
            hit,
            shared_liquid,
            alone_liquid,
            x,
            z,
        ]: [f32; 8] = bytemuck::pod_read_unaligned(&bytes);
        Ok(if hit == 1.0 {
            vec![shared, alone, difference, shared_liquid, alone_liquid, x, z]
        } else {
            Vec::new()
        })
    }

    pub async fn profile_difference(
        &mut self,
        x0: f32,
        z0: f32,
        x1: f32,
        z1: f32,
        channel: u32,
        slice: f32,
    ) -> Result<Vec<f32>, JsValue> {
        let endpoints = [x0, z0, x1, z1];
        // Ray intersections can round a few ulps outside the chamber bounds.
        if !endpoints
            .into_iter()
            .all(|value| (-1.000_001..=1.000_001).contains(&value))
            || !(-1.0..=1.0).contains(&slice)
            || (x1 - x0).hypot(z1 - z0) < 1e-5
        {
            return Err(js("Choose two distinct points on the slice."));
        }
        let (mode, shared, isolated) = self.difference_fields(channel)?;
        let uniforms = view_uniforms(
            [self.config.width, self.config.height],
            self.grid_edge(),
            [0.0; 3],
            channel,
            slice,
            [mode as f32, 0.0, 0.0, 0.0],
        );
        self.gpu
            .queue
            .write_buffer(&self.view, 0, bytemuck::cast_slice(&uniforms));
        self.gpu
            .queue
            .write_buffer(&self.profile_endpoints, 0, bytemuck::cast_slice(&endpoints));
        let bytes = self.profile.sample(&self.gpu, &[shared, isolated]).await?;
        Ok(bytes
            .chunks_exact(std::mem::size_of::<f32>())
            .map(bytemuck::pod_read_unaligned)
            .collect())
    }

    pub async fn benchmark(
        &mut self,
        size: u32,
        mineral: String,
        grown: Option<bool>,
    ) -> Result<js_sys::Array, JsValue> {
        let (report, _) = self.benchmark_report(size, &mineral, grown, false).await?;
        Ok(benchmark_measurements([
            report.cpu,
            report.direct,
            report.tiled,
        ]))
    }

    pub async fn benchmark_with_pipeline_timing(
        &mut self,
        size: u32,
        mineral: String,
        grown: Option<bool>,
    ) -> Result<WasmGrowthBenchmark, JsValue> {
        let (report, preparation) = self.benchmark_report(size, &mineral, grown, true).await?;
        let preparation = preparation.expect("pipeline timing requested");
        Ok(WasmGrowthBenchmark {
            tiled_preparation_ms: preparation.host_ms,
            tiled_pipeline_reused: preparation.reused,
            measurements: benchmark_measurements([report.cpu, report.direct, report.tiled]),
        })
    }

    pub async fn benchmark_halite_beryl_padding(
        &mut self,
    ) -> Result<WasmPaddingBenchmark, JsValue> {
        let (kernels, _) = self
            .gpu
            .prepare_growth_pair(&mut self.mixed_growth, false)
            .await
            .map_err(js)?;
        let rows =
            benchmark::measure_mixed_dispatch_padding(&self.gpu, &kernels, MixedPair::HaliteBeryl)
                .await
                .map_err(js)?;
        let measurements = js_sys::Array::new();
        for row in rows {
            measurements.push(
                &WasmPaddingMeasurement {
                    coverage_edge: row.coverage_edge,
                    workgroup: row.workgroup,
                    workgroups: row.workgroups,
                    sample: row.timing.into(),
                }
                .into(),
            );
        }
        Ok(WasmPaddingBenchmark {
            field_edge: benchmark::PADDING_GRID,
            sample_count: benchmark::TUNING_SAMPLES,
            padded_field_byte_match: true,
            measurements,
        })
    }

    pub async fn benchmark_chamber_split(
        &mut self,
        size: u32,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        self.measure_chamber_split(
            size,
            benchmark::TUNING_SAMPLES,
            benchmark::BoundaryPreparation::Scalar,
            None,
        )
        .await
    }

    pub async fn benchmark_halite_beryl_split(
        &mut self,
        size: u32,
        compare_x_slab: Option<bool>,
        starting_step: Option<u32>,
        include_40: Option<bool>,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let compare_x_slab = compare_x_slab.unwrap_or(false);
        let include_40 = include_40.unwrap_or(false);
        if (starting_step.is_some() || include_40) && !compare_x_slab {
            return Err(js(
                "Select the fixed X-slab benchmark to vary its width or starting step.",
            ));
        }
        self.measure_halite_beryl_split(
            size,
            compare_x_slab.then(|| benchmark::XSlabComparison {
                starting_step: starting_step.unwrap_or(benchmark::GROWN_STEPS),
                include_40,
                sample_count: benchmark::TUNING_SAMPLES,
                steps_per_submission: benchmark::STEPS,
            }),
            None,
        )
        .await
    }

    pub async fn calibrate_halite_beryl_x_slab(
        &mut self,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        self.measure_halite_beryl_split(benchmark::X_SLAB_EDGE, Some(X_SLAB_PROBE), None)
            .await
    }

    pub async fn prepare_halite_beryl_x_slab_fixture(
        &self,
        starting_step: Option<u32>,
        gpu_preparation: Option<bool>,
    ) -> Result<WasmXSlabFixture, JsValue> {
        let starting_step = starting_step.unwrap_or(X_SLAB_PROBE.starting_step);
        if !matches!(starting_step, 0 | 120 | 240) {
            return Err(js("Prepare the calibration field at step 0, 120, or 240."));
        }
        let gpu_growth = gpu_preparation
            .unwrap_or(false)
            .then_some((&self.gpu, &self.mixed_growth.direct));
        let fields = benchmark::prepare_mixed_boundary_fixture(
            benchmark::X_SLAB_EDGE,
            starting_step,
            gpu_growth,
        )
        .await
        .map_err(js)?;
        Ok(WasmXSlabFixture {
            field_preparation_ms: fields.field_preparation.as_secs_f64() * 1000.0,
            scalar_reference_ms: fields.scalar_reference.as_secs_f64() * 1000.0,
            gpu_readback_ms: fields.gpu_readback.as_secs_f64() * 1000.0,
            fields,
            starting_step,
            snapshot: None,
        })
    }

    pub fn compare_halite_beryl_x_slab_preparation(
        &self,
        scalar: &WasmXSlabFixture,
        gpu: &WasmXSlabFixture,
    ) -> Result<WasmXSlabPreparationProof, JsValue> {
        if scalar.starting_step != gpu.starting_step {
            return Err(js("Compare preparations from the same starting step."));
        }
        let (starting_field_error, rust_reference_error, scalar_drift, gpu_drift) =
            benchmark::compare_mixed_boundary_fixtures(&scalar.fields, &gpu.fields).map_err(js)?;
        Ok(WasmXSlabPreparationProof {
            starting_field_error,
            rust_reference_error,
            scalar_halite_drift: scalar_drift[0],
            scalar_beryl_drift: scalar_drift[1],
            gpu_halite_drift: gpu_drift[0],
            gpu_beryl_drift: gpu_drift[1],
        })
    }

    pub async fn upload_halite_beryl_x_slab_snapshot(
        &self,
        fixture: &mut WasmXSlabFixture,
    ) -> Result<(), JsValue> {
        let buffer = benchmark::upload_mixed_boundary_snapshot(&self.gpu, &fixture.fields, None)
            .await
            .map_err(js)?;
        fixture.snapshot = Some((self.gpu.device.clone(), buffer));
        Ok(())
    }

    pub async fn replace_halite_beryl_x_slab_snapshot(
        &self,
        previous: &mut WasmXSlabFixture,
        next: &mut WasmXSlabFixture,
    ) -> Result<(), JsValue> {
        if next.snapshot.is_some() {
            return Err(js("The destination fixture already has a snapshot."));
        }
        let Some((owner, buffer)) = previous
            .snapshot
            .take_if(|(owner, _)| owner == &self.gpu.device)
        else {
            return Err(js("The source fixture has no snapshot on this GPU."));
        };
        // Remove the source association before uploading so a failed upload cannot expose stale bytes.
        let buffer =
            benchmark::upload_mixed_boundary_snapshot(&self.gpu, &next.fields, Some(buffer))
                .await
                .map_err(js)?;
        next.snapshot = Some((owner, buffer));
        Ok(())
    }

    pub async fn calibrate_prepared_halite_beryl_x_slab(
        &mut self,
        fixture: &WasmXSlabFixture,
        use_snapshot: Option<bool>,
        sample_count: Option<usize>,
        steps_per_submission: Option<u32>,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let sample_count = sample_count.unwrap_or(X_SLAB_PROBE.sample_count);
        if !matches!(
            sample_count,
            benchmark::CALIBRATION_SAMPLES | 5 | benchmark::TUNING_SAMPLES
        ) {
            return Err(js(
                "Use 3, 5, or 11 samples for the prepared X-slab benchmark.",
            ));
        }
        self.measure_halite_beryl_split(
            benchmark::X_SLAB_EDGE,
            Some(benchmark::XSlabComparison {
                starting_step: fixture.starting_step,
                sample_count,
                steps_per_submission: x_slab_submission_steps(steps_per_submission)?,
                ..X_SLAB_PROBE
            }),
            Some((
                &fixture.fields,
                fixture.snapshot_for(&self.gpu.device, use_snapshot)?,
            )),
        )
        .await
    }

    pub async fn verify_halite_beryl_x_slab_reuse(
        &mut self,
        cached: &WasmXSlabFixture,
        rebuilt: &WasmXSlabFixture,
        use_snapshot: Option<bool>,
        steps_per_submission: Option<u32>,
    ) -> Result<WasmXSlabReuseProof, JsValue> {
        let steps_per_submission = x_slab_submission_steps(steps_per_submission)?;
        let snapshot = cached.snapshot_for(&self.gpu.device, use_snapshot)?;
        let ([direct, tiled], _) = self
            .gpu
            .prepare_growth_pair(&mut self.mixed_growth, false)
            .await
            .map_err(js)?;
        if self.mixed_boundary.is_none() {
            self.mixed_boundary = Some(self.gpu.mixed_boundary_kernel().await.map_err(js)?);
        }
        let boundary = self
            .mixed_boundary
            .as_ref()
            .expect("validated boundary pipeline");
        let (field_bytes, reference_bytes, paths_compared) =
            benchmark::verify_reused_mixed_boundary(
                &self.gpu,
                [direct, tiled, boundary],
                &cached.fields,
                &rebuilt.fields,
                snapshot,
                steps_per_submission,
            )
            .await
            .map_err(js)?;
        Ok(WasmXSlabReuseProof {
            field_bytes,
            reference_bytes,
            snapshot_bytes: snapshot.map_or(0, |buffer| buffer.size() as usize),
            paths_compared,
            steps_per_submission,
        })
    }

    async fn measure_halite_beryl_split(
        &mut self,
        size: u32,
        x_slab: Option<benchmark::XSlabComparison>,
        fixture: Option<(&benchmark::MixedBoundaryFixture, Option<&wgpu::Buffer>)>,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let sample_count = x_slab
            .as_ref()
            .map_or(benchmark::TUNING_SAMPLES, |options| options.sample_count);
        let steps_per_submission = x_slab
            .as_ref()
            .map_or(benchmark::STEPS, |options| options.steps_per_submission);
        let started = web_time::Instant::now();
        self.gpu.finish().await.map_err(js)?;
        let queue_drain_ms = started.elapsed().as_secs_f64() * 1000.0;
        let ([direct, tiled], tiled_preparation) = self
            .gpu
            .prepare_growth_pair(&mut self.mixed_growth, true)
            .await
            .map_err(js)?;
        let started = web_time::Instant::now();
        let boundary_reused = self.mixed_boundary.is_some();
        if !boundary_reused {
            self.mixed_boundary = Some(self.gpu.mixed_boundary_kernel().await.map_err(js)?);
        }
        let boundary_ms = started.elapsed().as_secs_f64() * 1000.0;
        let boundary = self
            .mixed_boundary
            .as_ref()
            .expect("validated boundary pipeline");
        let kernels = [direct, tiled, boundary];
        let report = match fixture {
            Some((fixture, snapshot)) => {
                benchmark::measure_prepared_mixed_boundary(
                    &self.gpu, kernels, fixture, x_slab, snapshot,
                )
                .await
            }
            None => benchmark::measure_mixed_boundary_field(&self.gpu, kernels, size, x_slab).await,
        }
        .map_err(js)?;
        Ok(WasmChamberSplitBenchmark {
            steps_per_submission,
            ..WasmChamberSplitBenchmark::from_report(
                report,
                sample_count,
                tiled_preparation.expect("pipeline timing requested"),
                boundary_ms,
                boundary_reused,
                queue_drain_ms,
            )
        })
    }

    pub async fn calibrate_chamber_dispatch(
        &mut self,
        size: u32,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        self.measure_chamber_split(
            size,
            benchmark::CALIBRATION_SAMPLES,
            benchmark::BoundaryPreparation::Scalar,
            None,
        )
        .await
    }

    pub async fn calibrate_chamber_fixture(
        &mut self,
        size: u32,
        gpu_grown: bool,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let preparation = if gpu_grown {
            benchmark::BoundaryPreparation::CompareGpu
        } else {
            benchmark::BoundaryPreparation::CompareScalar
        };
        self.measure_chamber_split(size, benchmark::CALIBRATION_SAMPLES, preparation, None)
            .await
    }

    pub async fn calibrate_chamber_order(
        &mut self,
        warmup_rounds: usize,
        previous_growth: bool,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        if !matches!(warmup_rounds, 1 | 4) {
            return Err(js(
                "Use one or four warm-up rounds for the probe order study.",
            ));
        }
        self.measure_chamber_split(
            33,
            benchmark::CALIBRATION_SAMPLES,
            benchmark::BoundaryPreparation::ProbeOrder {
                warmup_rounds,
                previous_growth,
            },
            None,
        )
        .await
    }

    pub async fn calibrate_chamber_samples(
        &mut self,
        sample_count: usize,
        size: Option<u32>,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        if !matches!(
            sample_count,
            benchmark::CALIBRATION_SAMPLES | benchmark::TUNING_SAMPLES
        ) {
            return Err(js("Use three or eleven timed samples for this comparison."));
        }
        self.measure_chamber_split(
            size.unwrap_or(33),
            sample_count,
            benchmark::BoundaryPreparation::CompareScalar,
            None,
        )
        .await
    }

    pub async fn calibrate_chamber_confirmation(
        &mut self,
        baseline: String,
        minimum_lead: f64,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let baseline = match baseline.as_str() {
            "direct" => 0,
            "tiled" => 1,
            "split" => 2,
            _ => return Err(js("Expected a measured baseline dispatch path.")),
        };
        if !minimum_lead.is_finite() || minimum_lead <= 0.0 || minimum_lead >= 1.0 {
            return Err(js("Expected a confirmation lead between zero and one."));
        }
        self.measure_chamber_split(
            33,
            benchmark::CALIBRATION_SAMPLES,
            benchmark::BoundaryPreparation::Confirm {
                baseline,
                minimum_lead,
            },
            None,
        )
        .await
    }

    pub async fn prepare_calibration_source(
        &self,
        size: u32,
    ) -> Result<WasmCalibrationSource, JsValue> {
        let model = ChamberModel::new(size, DEFAULT_TURN).map_err(js)?;
        let mut initial = model.seed(chamber::DEFAULT_LEVELS).map_err(js)?;
        let totals = chamber::inventories(&initial);
        let mut scratch = vec![ChamberCell::default(); initial.len()];
        benchmark::grow_benchmark_field(
            &mut initial,
            &mut scratch,
            benchmark::GROWN_STEPS,
            |field, scratch, steps| {
                model.advance(field, scratch, steps);
            },
        )
        .await;
        chamber::measure(totals, &initial).map_err(js)?;
        let mut field = Field::from_model::<ChamberCell>(&self.gpu, size, &model);
        field.upload(&self.gpu, &initial);
        self.gpu.queue.submit([]);
        self.gpu.finish().await.map_err(js)?;
        Ok(WasmCalibrationSource {
            device: self.gpu.device.clone(),
            field,
            totals,
        })
    }

    pub async fn calibrate_resident_chamber(
        &mut self,
        source: &WasmCalibrationSource,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        if self.gpu.device != source.device {
            return Err(js("Calibration source belongs to a different GPU device."));
        }
        self.measure_chamber_split(
            source.field.size,
            benchmark::CALIBRATION_SAMPLES,
            benchmark::BoundaryPreparation::CompareScalar,
            Some(ChamberProbeSource::Prepared(source)),
        )
        .await
    }

    pub async fn calibration_source_sha256(
        &self,
        source: &WasmCalibrationSource,
    ) -> Result<String, JsValue> {
        if self.gpu.device != source.device {
            return Err(js("Calibration source belongs to a different GPU device."));
        }
        let cells = source
            .field
            .read_as::<ChamberCell>(&self.gpu)
            .await
            .map_err(js)?;
        attachment_profile::browser::field_sha256(bytemuck::cast_slice(&cells))
            .await
            .ok_or_else(|| js("Could not fingerprint the resident calibration source."))
    }

    pub async fn calibrate_paused_chamber(
        &mut self,
        sample_count: usize,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        if !matches!(self.experiment, Experiment::Chamber) {
            return Err(js(
                "Select the three-mineral chamber to calibrate its paused field.",
            ));
        }
        if !matches!(
            sample_count,
            benchmark::CALIBRATION_SAMPLES | benchmark::TUNING_SAMPLES
        ) {
            return Err(js("Use three or eleven timed samples for this comparison."));
        }
        self.measure_chamber_split(
            self.chamber.field.size,
            sample_count,
            benchmark::BoundaryPreparation::CompareScalar,
            Some(ChamberProbeSource::Paused),
        )
        .await
    }

    pub async fn chamber_calibration_state(&self) -> Result<WasmChamberCalibrationState, JsValue> {
        if !matches!(self.experiment, Experiment::Chamber) {
            return Err(js(
                "Select the three-mineral chamber to inspect its paused field.",
            ));
        }
        let cells = self
            .chamber
            .field
            .read_as::<ChamberCell>(&self.gpu)
            .await
            .map_err(js)?;
        let (inventory, drift) = chamber::measure(self.chamber_initial, &cells).map_err(js)?;
        // The inventory check permits floating-point rounding at the solid capacity.
        let solid_fraction =
            (inventory.iter().map(|phase| phase.solid).sum::<f64>() / cells.len() as f64).min(1.0);
        let fingerprint = attachment_profile::browser::field_sha256(bytemuck::cast_slice(&cells))
            .await
            .ok_or_else(|| js("Could not fingerprint the paused chamber."))?;
        Ok(WasmChamberCalibrationState {
            solid_fraction,
            fingerprint,
            max_inventory_drift: drift.into_iter().map(f64::abs).fold(0.0, f64::max),
            cells,
        })
    }

    async fn measure_chamber_split(
        &mut self,
        size: u32,
        sample_count: usize,
        preparation: benchmark::BoundaryPreparation,
        source: Option<ChamberProbeSource<'_>>,
    ) -> Result<WasmChamberSplitBenchmark, JsValue> {
        let (model, resident) = match source {
            Some(ChamberProbeSource::Paused) => (
                self.chamber_model,
                Some((&self.chamber.field, self.chamber_initial)),
            ),
            Some(ChamberProbeSource::Prepared(source)) => (
                ChamberModel::new(size, DEFAULT_TURN).map_err(js)?,
                Some((&source.field, source.totals)),
            ),
            None => (ChamberModel::new(size, DEFAULT_TURN).map_err(js)?, None),
        };
        let started = web_time::Instant::now();
        self.gpu.finish().await.map_err(js)?;
        let queue_drain_ms = started.elapsed().as_secs_f64() * 1000.0;
        let ([direct, tiled], tiled_preparation) = self
            .gpu
            .prepare_growth_pair(&mut self.chamber_growth, true)
            .await
            .map_err(js)?;
        let started = web_time::Instant::now();
        let boundary_reused = self.chamber_boundary.is_some();
        if !boundary_reused {
            self.chamber_boundary = Some(self.gpu.chamber_boundary_kernel().await.map_err(js)?);
        }
        let boundary_ms = started.elapsed().as_secs_f64() * 1000.0;
        let boundary = self
            .chamber_boundary
            .as_ref()
            .expect("validated boundary pipeline");
        let report = benchmark::measure_boundary_field(
            &self.gpu,
            [direct, tiled, boundary],
            model,
            sample_count,
            preparation,
            resident,
        )
        .await
        .map_err(js)?;
        Ok(WasmChamberSplitBenchmark::from_report(
            report,
            sample_count,
            tiled_preparation.expect("pipeline timing requested"),
            boundary_ms,
            boundary_reused,
            queue_drain_ms,
        ))
    }

    async fn benchmark_report(
        &mut self,
        size: u32,
        mineral: &str,
        grown: Option<bool>,
        measure: bool,
    ) -> Result<(benchmark::Benchmark, Option<TiledPreparation>), JsValue> {
        self.gpu.finish().await.map_err(js)?;
        let start = if grown.unwrap_or(false) {
            benchmark::StartingField::Grown
        } else {
            benchmark::StartingField::Fresh
        };
        let (report, preparation) = match mineral {
            "mixed" | "halite-beryl" => {
                let (kernels, preparation) = self
                    .gpu
                    .prepare_growth_pair(&mut self.mixed_growth, measure)
                    .await
                    .map_err(js)?;
                (
                    benchmark::run_mixed(&self.gpu, size, kernels, start, mixed_pair(mineral))
                        .await,
                    preparation,
                )
            }
            "chamber" => {
                let (kernels, preparation) = self
                    .gpu
                    .prepare_growth_pair(&mut self.chamber_growth, measure)
                    .await
                    .map_err(js)?;
                (
                    benchmark::run_chamber(&self.gpu, size, kernels, start).await,
                    preparation,
                )
            }
            _ => {
                let mineral = selected_mineral(mineral)?;
                let preparation = self.gpu.prepare_single_tiled(measure).await.map_err(js)?;
                (
                    benchmark::run(&self.gpu, size, mineral, start).await,
                    preparation,
                )
            }
        };
        Ok((report.map_err(js)?, preparation))
    }

    pub async fn benchmark_paired_profiles(&self, rotation: f32) -> Result<js_sys::Array, JsValue> {
        if !matches!(self.experiment, Experiment::Single(Mineral::Halite)) {
            return Err(js(
                "Select the live halite chamber to compare layer profiles.",
            ));
        }
        self.gpu.finish().await.map_err(js)?;
        let model = Model::new(self.grid_edge(), rotation).map_err(js)?;
        let halite = &self.halite_scene().field;
        let cells = halite.read(&self.gpu).await.map_err(js)?;
        let view = gpu::buffer(
            &self.gpu.device,
            "Paired benchmark view",
            self.view.size(),
            wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        );
        let uniforms = self.halite_profile_uniforms();
        self.gpu
            .queue
            .write_buffer(&view, 0, bytemuck::cast_slice(&uniforms));
        self.gpu.queue.submit([]);
        self.gpu.finish().await.map_err(js)?;
        let field = volume_binding(
            &self.gpu.device,
            &self.render_layout,
            &view,
            &halite.buffers[halite.index],
        );
        let measurements = attachment_profile::browser::measure(
            &self.gpu,
            &self.render_layout,
            &field,
            model,
            &cells,
            &self.attachment_profile,
            &self.transport_profile,
        )
        .await
        .map_err(js)?;
        let field_sha256 = attachment_profile::browser::field_sha256(&cells).await;
        let result = js_sys::Array::new();
        for mut measurement in measurements {
            measurement.field_sha256.clone_from(&field_sha256);
            result.push(&measurement.into());
        }
        Ok(result)
    }

    pub async fn mixed_inventory(&self) -> Result<Vec<f64>, JsValue> {
        match self.experiment {
            Experiment::Single(_) => Err(js("Select a shared chamber to check its inventories.")),
            Experiment::Mixed(_) => {
                let field = self.mixed.field.read_as(&self.gpu).await.map_err(js)?;
                let (current, drift) = mixed::measure(self.mixed_initial, &field).map_err(js)?;
                Ok(inventory_rows(self.mixed_initial, current, drift))
            }
            Experiment::Chamber => {
                let field = self.chamber.field.read_as(&self.gpu).await.map_err(js)?;
                let (current, drift) =
                    chamber::measure(self.chamber_initial, &field).map_err(js)?;
                Ok(inventory_rows(self.chamber_initial, current, drift))
            }
        }
    }

    pub async fn compare_growth(
        &self,
        salt: f32,
        rotation: f32,
        layout: String,
        mineral: String,
    ) -> Result<WasmCompetition, JsValue> {
        self.gpu.finish().await.map_err(js)?;
        let model = Model::for_mineral(self.grid_edge(), rotation, selected_mineral(&mineral)?)
            .map_err(js)?;
        let [alone, pair] = competition::compare(&self.gpu, model, salt, seed_layout(&layout)?)
            .await
            .map_err(js)?;
        Ok(WasmCompetition {
            alone: alone.solid_gain,
            paired: pair.solid_gain,
            salt_drift: alone.salt_drift.abs().max(pair.salt_drift.abs()),
        })
    }

    pub async fn compare_shared_growth(
        &mut self,
        salt: f32,
        rotation: f32,
        mineral: String,
        second_level: f32,
        fluorite: f32,
    ) -> Result<Vec<f64>, JsValue> {
        self.gpu.finish().await.map_err(js)?;
        let size = self.grid_edge();
        match mineral.as_str() {
            "mixed" | "halite-beryl" => {
                let pair = mixed_pair(&mineral);
                let model = MixedModel::for_pair(size, rotation, pair).map_err(js)?;
                let initial = model.seed([salt, second_level]).map_err(js)?;
                let trials = competition::compare_shared(
                    &self.gpu,
                    &self.mixed_growth.direct,
                    &model,
                    size,
                    bytemuck::cast_slice(&initial),
                    competition::audit_mixed,
                )
                .await
                .map_err(js)?;
                Ok(self.install_trials(3, pair == MixedPair::HaliteBeryl, &trials))
            }
            "chamber" => {
                let model = ChamberModel::new(size, rotation).map_err(js)?;
                let initial = model.seed([salt, second_level, fluorite]).map_err(js)?;
                let trials = competition::compare_shared(
                    &self.gpu,
                    &self.chamber_growth.direct,
                    &model,
                    size,
                    &initial,
                    chamber::measure,
                )
                .await
                .map_err(js)?;
                Ok(self.install_trials(4, false, &trials))
            }
            _ => Err(js("Select a shared chamber to compare minerals.")),
        }
    }
}

impl Lab {
    async fn capture_diagnostic(
        &mut self,
        size: [u32; 2],
        camera: [f32; 3],
        channel: u32,
        slice: f32,
        mode: RayMarchMode,
    ) -> Result<Vec<u32>, JsValue> {
        if !matches!(self.experiment, Experiment::Chamber)
            || !camera.into_iter().all(f32::is_finite)
            || camera[2] <= 0.0
            || channel > 3
            || !(-1.0..=1.0).contains(&slice)
        {
            return Err(js(
                "The ray-march diagnostic requires a chamber and a valid view.",
            ));
        }
        if self
            .ray_march_diagnostic
            .as_ref()
            .map(|target| (target.size, target.mode))
            != Some((size, mode))
        {
            self.ray_march_diagnostic = Some(
                RayMarchDiagnostic::new(
                    &self.gpu,
                    &self.render_layout,
                    &self.chamber.field,
                    size,
                    mode,
                )
                .await?,
            );
        }
        self.ray_march_diagnostic
            .as_mut()
            .unwrap()
            .capture(&self.gpu, &self.chamber.field, camera, channel, slice)
            .await
    }

    fn halite_scene(&self) -> &Scene {
        self.halite_override.as_ref().unwrap_or(&self.single)
    }

    fn halite_profile_uniforms(&self) -> [f32; 12] {
        let [diffusion, saturation] = self.halite_transport;
        view_uniforms(
            [1, 1],
            self.grid_edge(),
            [0.0; 3],
            ATTACHMENT_CUT,
            0.0,
            [0.0, 0.0, diffusion, saturation],
        )
    }

    fn difference_fields(
        &self,
        channel: u32,
    ) -> Result<(u32, &wgpu::BindGroup, &wgpu::BindGroup), JsValue> {
        self.trials
            .as_ref()
            .and_then(|trials| {
                let index = channel.checked_sub(1)? as usize;
                let reference = trials.references.get(index)?;
                Some((trials.mode, &trials.groups[0], reference))
            })
            .ok_or_else(|| js("No matching isolated trial is available for this mineral."))
    }

    fn install_trials<const N: usize>(
        &mut self,
        mode: u32,
        beryl_palette: bool,
        trials: &[competition::SharedTrial<N>],
    ) -> Vec<f64> {
        let rows = trials[0]
            .minerals
            .iter()
            .zip(&trials[1..])
            .enumerate()
            .flat_map(|(i, (shared, control))| {
                let alone = control.minerals[i];
                [
                    alone.solid_gain,
                    shared.solid_gain,
                    alone.salt_drift,
                    shared.salt_drift,
                ]
            })
            .collect();
        let groups = trials
            .iter()
            .map(|trial| {
                volume_binding(
                    &self.gpu.device,
                    &self.render_layout,
                    &self.view,
                    &trial.buffer,
                )
            })
            .collect();
        let references = trials[1..]
            .iter()
            .map(|trial| {
                self.gpu
                    .device
                    .create_bind_group(&wgpu::BindGroupDescriptor {
                        label: Some("Matching isolated field"),
                        layout: &self.reference_layout,
                        entries: &[entry(0, &trial.buffer)],
                    })
            })
            .collect();
        self.trials = Some(TrialViews {
            mode,
            beryl_palette,
            groups,
            references,
        });
        rows
    }
}

fn inventory_rows<const N: usize>(
    initial: [Inventory; N],
    current: [Inventory; N],
    drift: [f64; N],
) -> Vec<f64> {
    (0..N)
        .flat_map(|i| {
            [
                current[i].dissolved,
                current[i].solid,
                current[i].solid - initial[i].solid,
                drift[i],
            ]
        })
        .collect()
}

#[wasm_bindgen]
pub struct WasmCompetition {
    pub alone: f64,
    pub paired: f64,
    pub salt_drift: f64,
}

fn benchmark_measurements(samples: [benchmark::Measurement; 3]) -> js_sys::Array {
    let list = js_sys::Array::new();
    for sample in samples {
        list.push(&WasmMeasurement::from(sample).into());
    }
    list
}

fn advance_playback_field(
    gpu: &Gpu,
    field: &mut Field,
    kernel: &ComputeKernel,
    steps: u32,
) -> Result<js_sys::Promise, JsValue> {
    submit_playback_steps(gpu, steps, |encoder| {
        field.encode(encoder, kernel, steps, None)
    })
}

fn submit_playback_steps(
    gpu: &Gpu,
    steps: u32,
    encode: impl FnOnce(&mut wgpu::CommandEncoder),
) -> Result<js_sys::Promise, JsValue> {
    if !(1..=MAX_STEPS_PER_SUBMISSION).contains(&steps) {
        return Err(js(format!(
            "Submit between 1 and {MAX_STEPS_PER_SUBMISSION} growth steps."
        )));
    }
    let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let mut encoder = gpu.encoder("Advance playback field");
    encode(&mut encoder);
    gpu.queue.submit([encoder.finish()]);
    let validation = scope.pop();
    let submitted = gpu.submitted_work();
    Ok(future_to_promise(async move {
        submitted.await.map_err(js)?;
        if let Some(error) = validation.await {
            return Err(js(error));
        }
        Ok(JsValue::UNDEFINED)
    }))
}

enum ChamberProbeSource<'a> {
    Prepared(&'a WasmCalibrationSource),
    Paused,
}

#[wasm_bindgen]
pub struct WasmCalibrationSource {
    device: wgpu::Device,
    field: Field,
    totals: [Inventory; 3],
}

const X_SLAB_PROBE: benchmark::XSlabComparison = benchmark::XSlabComparison {
    starting_step: 120,
    include_40: true,
    sample_count: benchmark::CALIBRATION_SAMPLES,
    steps_per_submission: benchmark::STEPS,
};

fn x_slab_submission_steps(steps: Option<u32>) -> Result<u32, JsValue> {
    match steps.unwrap_or(benchmark::STEPS) {
        steps @ (benchmark::X_SLAB_SHORT_SUBMISSION
        | benchmark::X_SLAB_HALF_SUBMISSION
        | benchmark::STEPS) => Ok(steps),
        _ => Err(js("Submit six, 12, or 24 growth steps at a time.")),
    }
}

#[wasm_bindgen]
pub struct WasmXSlabFixture {
    fields: benchmark::MixedBoundaryFixture,
    starting_step: u32,
    snapshot: Option<(wgpu::Device, wgpu::Buffer)>,
    pub field_preparation_ms: f64,
    pub scalar_reference_ms: f64,
    pub gpu_readback_ms: f64,
}

#[wasm_bindgen]
impl WasmXSlabFixture {
    pub fn snapshot_bytes(&self) -> usize {
        self.snapshot
            .as_ref()
            .map_or(0, |(_, buffer)| buffer.size() as usize)
    }
}

impl WasmXSlabFixture {
    fn snapshot_for(
        &self,
        device: &wgpu::Device,
        requested: Option<bool>,
    ) -> Result<Option<&wgpu::Buffer>, JsValue> {
        if !requested.unwrap_or(false) {
            return Ok(None);
        }
        match self.snapshot.as_ref() {
            Some((owner, buffer)) if owner == device => Ok(Some(buffer)),
            _ => Err(js("The fixture has no snapshot on this GPU.")),
        }
    }
}

#[wasm_bindgen]
pub struct WasmXSlabPreparationProof {
    pub starting_field_error: f32,
    pub rust_reference_error: f32,
    pub scalar_halite_drift: f64,
    pub scalar_beryl_drift: f64,
    pub gpu_halite_drift: f64,
    pub gpu_beryl_drift: f64,
}

#[wasm_bindgen]
pub struct WasmXSlabReuseProof {
    pub field_bytes: usize,
    pub reference_bytes: usize,
    pub snapshot_bytes: usize,
    pub paths_compared: usize,
    pub steps_per_submission: u32,
}

#[wasm_bindgen]
pub struct WasmChamberCalibrationState {
    pub solid_fraction: f64,
    pub max_inventory_drift: f64,
    fingerprint: String,
    cells: Vec<ChamberCell>,
}

#[wasm_bindgen]
impl WasmChamberCalibrationState {
    pub fn field_sha256(&self) -> String {
        self.fingerprint.clone()
    }

    pub fn max_difference(&self, reference: &Self) -> Result<f32, JsValue> {
        if self.cells.len() != reference.cells.len() {
            return Err(js(
                "Final field comparison requires matching chamber grids.",
            ));
        }
        Ok(chamber::max_difference(&self.cells, &reference.cells))
    }
}

#[wasm_bindgen]
pub struct WasmChamberSplitBenchmark {
    pub boundary_groups: u32,
    pub boundary_voxels: u32,
    pub split_to_tiled_error: f32,
    pub split_matches_tiled: bool,
    pub tiled_preparation_ms: f64,
    pub tiled_pipeline_reused: bool,
    pub boundary_preparation_ms: f64,
    pub boundary_pipeline_reused: bool,
    pub queue_drain_ms: f64,
    pub field_preparation_ms: f64,
    pub scalar_reference_ms: f64,
    pub coverage_ms: f64,
    pub sampling_ms: f64,
    pub validation_ms: f64,
    pub steps_per_submission: u32,
    sample_count: usize,
    interior_groups: [u32; 3],
    boundary_workgroup: String,
    measurements: js_sys::Array,
    wider_x: Vec<WasmWiderXBoundary>,
    fixture: Option<benchmark::BoundaryFixtureFields>,
    confirmation: Option<benchmark::BoundaryConfirmation>,
}

#[wasm_bindgen]
impl WasmChamberSplitBenchmark {
    pub fn interior_groups(&self) -> Vec<u32> {
        self.interior_groups.to_vec()
    }

    pub fn boundary_workgroup(&self) -> String {
        self.boundary_workgroup.clone()
    }

    pub fn sample_count(&self) -> usize {
        self.sample_count
    }

    pub fn compare_calibration_fields(&self, other: &Self) -> Result<Vec<f32>, JsValue> {
        let (Some(first), Some(second)) = (&self.fixture, &other.fixture) else {
            return Err(js(
                "Calibration field comparison requires two fixture probes.",
            ));
        };
        if first.initial.len() != second.initial.len() {
            return Err(js("Calibration field comparison requires matching grids."));
        }
        Ok(vec![
            chamber::max_difference(&first.initial, &second.initial),
            chamber::max_difference(&first.reference, &second.reference),
        ])
    }

    pub async fn calibration_field_sha256(&self) -> Result<String, JsValue> {
        let fixture = self
            .fixture
            .as_ref()
            .ok_or_else(|| js("Calibration field fingerprint requires a fixture probe."))?;
        attachment_profile::browser::field_sha256(bytemuck::cast_slice(&fixture.initial))
            .await
            .ok_or_else(|| js("Could not fingerprint the calibration field."))
    }

    pub fn measurements(&self) -> js_sys::Array {
        self.measurements.clone()
    }

    pub fn take_wider_x(&mut self, reserved_x_tiles: Option<u32>) -> Option<WasmWiderXBoundary> {
        let reserved_x_tiles = reserved_x_tiles.unwrap_or(1);
        let index = self
            .wider_x
            .iter()
            .position(|report| report.reserved_x_tiles == reserved_x_tiles)?;
        Some(self.wider_x.remove(index))
    }

    pub fn confirmation_wall_ms(&self) -> Option<f64> {
        self.confirmation
            .as_ref()
            .map(|report| report.wall.as_secs_f64() * 1000.0)
    }

    pub fn confirmation_measurements(&mut self) -> Option<js_sys::Array> {
        self.confirmation
            .take()
            .map(|report| benchmark_measurements(report.comparisons))
    }
}

impl WasmChamberSplitBenchmark {
    fn from_report(
        report: benchmark::BoundaryBenchmark,
        sample_count: usize,
        tiled_preparation: TiledPreparation,
        boundary_ms: f64,
        boundary_reused: bool,
        queue_drain_ms: f64,
    ) -> Self {
        Self {
            boundary_groups: report.boundary_groups,
            boundary_voxels: report.boundary_voxels,
            split_to_tiled_error: report.split_to_tiled_error,
            split_matches_tiled: report.split_matches_tiled,
            tiled_preparation_ms: tiled_preparation.host_ms,
            tiled_pipeline_reused: tiled_preparation.reused,
            boundary_preparation_ms: boundary_ms,
            boundary_pipeline_reused: boundary_reused,
            queue_drain_ms,
            field_preparation_ms: report.timings.field_preparation.as_secs_f64() * 1000.0,
            scalar_reference_ms: report.timings.scalar_reference.as_secs_f64() * 1000.0,
            coverage_ms: report.timings.coverage.as_secs_f64() * 1000.0,
            sampling_ms: report.timings.sampling.as_secs_f64() * 1000.0,
            validation_ms: report.timings.validation.as_secs_f64() * 1000.0,
            steps_per_submission: benchmark::STEPS,
            sample_count,
            interior_groups: report.interior_groups,
            boundary_workgroup: report.boundary_workgroup,
            measurements: benchmark_measurements(report.comparisons),
            wider_x: report
                .wider_x
                .into_iter()
                .map(|report| WasmWiderXBoundary {
                    starting_step: report.starting_step,
                    reserved_x_tiles: report.reserved_x_tiles,
                    interior_groups: report.interior_groups,
                    boundary_groups: report.boundary_groups,
                    boundary_voxels: report.boundary_voxels,
                    split_to_tiled_error: report.split_to_tiled_error,
                    split_matches_tiled: report.split_matches_tiled,
                    sample: report.measurement.into(),
                })
                .collect(),
            fixture: report.fixture,
            confirmation: report.confirmation,
        }
    }
}

#[wasm_bindgen]
pub struct WasmWiderXBoundary {
    interior_groups: [u32; 3],
    reserved_x_tiles: u32,
    pub starting_step: u32,
    pub boundary_groups: u32,
    pub boundary_voxels: u32,
    pub split_to_tiled_error: f32,
    pub split_matches_tiled: bool,
    sample: WasmMeasurement,
}

#[wasm_bindgen]
impl WasmWiderXBoundary {
    pub fn interior_groups(&self) -> Vec<u32> {
        self.interior_groups.to_vec()
    }

    pub fn timing(&self) -> WasmMeasurement {
        self.sample
    }
}

#[wasm_bindgen]
pub struct WasmGrowthBenchmark {
    pub tiled_preparation_ms: f64,
    pub tiled_pipeline_reused: bool,
    measurements: js_sys::Array,
}

#[wasm_bindgen]
impl WasmGrowthBenchmark {
    pub fn measurements(&self) -> js_sys::Array {
        self.measurements.clone()
    }
}

#[wasm_bindgen]
pub struct WasmPaddingBenchmark {
    pub field_edge: u32,
    pub sample_count: usize,
    pub padded_field_byte_match: bool,
    measurements: js_sys::Array,
}

#[wasm_bindgen]
impl WasmPaddingBenchmark {
    pub fn measurements(&self) -> js_sys::Array {
        self.measurements.clone()
    }
}

#[wasm_bindgen]
pub struct WasmPaddingMeasurement {
    pub coverage_edge: u32,
    workgroup: String,
    workgroups: [u32; 3],
    sample: WasmMeasurement,
}

#[wasm_bindgen]
impl WasmPaddingMeasurement {
    pub fn workgroup(&self) -> String {
        self.workgroup.clone()
    }

    pub fn workgroups(&self) -> Vec<u32> {
        self.workgroups.to_vec()
    }

    pub fn timing(&self) -> WasmMeasurement {
        self.sample
    }
}

#[wasm_bindgen]
#[derive(Clone, Copy)]
pub struct WasmMeasurement {
    pub median_ms: f64,
    pub min_ms: f64,
    pub max_ms: f64,
    pub pass_ms: Option<f64>,
    pub min_pass_ms: Option<f64>,
    pub max_pass_ms: Option<f64>,
    pub max_error: f32,
    pub salt_drift: f64,
    pub valid: bool,
}

impl From<benchmark::Measurement> for WasmMeasurement {
    fn from(sample: benchmark::Measurement) -> Self {
        Self {
            median_ms: sample.median_ms,
            min_ms: sample.span_ms.0,
            max_ms: sample.span_ms.1,
            pass_ms: sample.gpu_ms,
            min_pass_ms: sample.gpu_span_ms.map(|(min, _)| min),
            max_pass_ms: sample.gpu_span_ms.map(|(_, max)| max),
            max_error: sample.max_error,
            salt_drift: sample.mass_drift,
            valid: sample.valid(),
        }
    }
}
