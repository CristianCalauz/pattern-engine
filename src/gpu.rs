#[cfg(target_arch = "wasm32")]
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::{borrow::Cow, mem::size_of};

use futures_channel::oneshot;
use wgpu::util::{BufferInitDescriptor, DeviceExt};

use crate::model::{Cell, Model};

pub const BASE_WORKGROUP: [u32; 3] = [8, 4, 4];
const DIRECT_WORKGROUP: [u32; 3] = [32, 2, 2];
pub const TILED_WORKGROUP: [u32; 3] = [16, 4, 4];
const BOUNDARY_WORKGROUP: [u32; 3] = [128, 1, 1];
const SINGLE_SHADER: &str = concat!(
    include_str!("shaders/attachment.wgsl"),
    "\n",
    include_str!("shaders/single_transport.wgsl"),
    "\n",
    include_str!("shaders/growth.wgsl"),
    "\n",
    include_str!("shaders/growth_dispatch.wgsl")
);
const MIXED_SHADER: &str = concat!(
    include_str!("shaders/attachment.wgsl"),
    "\n",
    include_str!("shaders/chamber_transport.wgsl"),
    "\n",
    include_str!("shaders/mixed_growth.wgsl"),
    "\n",
    include_str!("shaders/growth_dispatch.wgsl"),
    "\n",
    include_str!("shaders/mixed_cached.wgsl")
);
const CHAMBER_SHADER: &str = concat!(
    include_str!("shaders/attachment.wgsl"),
    "\n",
    include_str!("shaders/chamber_transport.wgsl"),
    "\n",
    include_str!("shaders/chamber_growth.wgsl"),
    "\n",
    include_str!("shaders/growth_dispatch.wgsl")
);

#[derive(Debug, Clone, Copy)]
pub enum Kernel {
    Direct,
    #[cfg(not(target_arch = "wasm32"))]
    DirectOffsets,
    DirectBoundary,
    Tiled,
    TiledStriped,
    #[cfg(not(target_arch = "wasm32"))]
    TiledCached,
    #[cfg(not(target_arch = "wasm32"))]
    TiledConcentrations,
    #[cfg(not(target_arch = "wasm32"))]
    TiledBox,
    #[cfg(not(target_arch = "wasm32"))]
    FusedPair,
}

#[repr(u32)]
#[derive(Clone, Copy)]
pub enum MixedTransport {
    Original = 0,
    LiquidShortcut = 1,
    FaceRatio = 2,
}

#[cfg(not(target_arch = "wasm32"))]
#[repr(u32)]
#[derive(Clone, Copy)]
pub enum ChamberVariant {
    FaceExchange = 0,
    InverseRoot = 1,
    LiquidDiffusion = 2,
    SpeciesPlanes = 3,
    NoCopy = 4,
    InlineTransport = 5,
    InlineState = 6,
}

#[derive(Clone, Copy)]
enum ShaderVariant {
    Default,
    #[cfg(not(target_arch = "wasm32"))]
    ReducedHalo,
    #[cfg(not(target_arch = "wasm32"))]
    RowHalo,
    #[cfg(not(target_arch = "wasm32"))]
    Mixed(MixedTransport),
    #[cfg(not(target_arch = "wasm32"))]
    Chamber(ChamberVariant),
}

impl Kernel {
    fn entry(self) -> &'static str {
        match self {
            Self::Direct => "direct",
            #[cfg(not(target_arch = "wasm32"))]
            Self::DirectOffsets => "direct_offsets",
            Self::DirectBoundary => "direct_boundary",
            Self::Tiled => "tiled",
            Self::TiledStriped => "tiled_striped",
            #[cfg(not(target_arch = "wasm32"))]
            Self::TiledCached => "tiled_cached",
            #[cfg(not(target_arch = "wasm32"))]
            Self::TiledConcentrations => "tiled_concentrations",
            #[cfg(not(target_arch = "wasm32"))]
            Self::TiledBox => "tiled_box",
            #[cfg(not(target_arch = "wasm32"))]
            Self::FusedPair => "fused_pair",
        }
    }
}

pub struct ComputeKernel {
    pipeline: wgpu::ComputePipeline,
    workgroup: [u32; 3],
    #[cfg(not(target_arch = "wasm32"))]
    kind: Kernel,
    #[cfg(not(target_arch = "wasm32"))]
    variant: ShaderVariant,
}

impl ComputeKernel {
    fn steps_per_dispatch(&self) -> u32 {
        #[cfg(not(target_arch = "wasm32"))]
        if matches!(self.kind, Kernel::FusedPair) {
            return 2;
        }
        1
    }

    pub fn workgroup_label(&self) -> String {
        workgroup_label(self.workgroup)
    }

    pub(crate) fn workgroups(&self, edge: u32) -> [u32; 3] {
        self.workgroup.map(|span| edge.div_ceil(span))
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn loader_label(&self) -> &'static str {
        match self.kind {
            Kernel::Direct => "Direct",
            Kernel::DirectOffsets => "Direct offsets",
            Kernel::DirectBoundary => "Direct boundary",
            Kernel::Tiled => "Tiled faces",
            Kernel::TiledStriped => "Tiled striped",
            Kernel::TiledCached => "Tiled cached",
            Kernel::TiledConcentrations => "Tiled concentrations",
            Kernel::TiledBox => "Tiled box",
            Kernel::FusedPair => "Fused pair",
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn label(&self) -> String {
        let suffix = match self.variant {
            ShaderVariant::ReducedHalo => " / reduced halo",
            ShaderVariant::RowHalo => " / row halo",
            ShaderVariant::Mixed(MixedTransport::LiquidShortcut) => " / liquid",
            ShaderVariant::Mixed(MixedTransport::FaceRatio) => " / face ratio",
            ShaderVariant::Chamber(ChamberVariant::InverseRoot) => " / inverse root",
            ShaderVariant::Chamber(ChamberVariant::LiquidDiffusion) => " / liquid diffusion",
            ShaderVariant::Chamber(ChamberVariant::SpeciesPlanes) => " / species planes",
            ShaderVariant::Chamber(ChamberVariant::NoCopy) => " / no copy",
            ShaderVariant::Chamber(ChamberVariant::InlineTransport) => " / inline transport",
            ShaderVariant::Chamber(ChamberVariant::InlineState) => " / inline state",
            _ => "",
        };
        format!("{} {}{suffix}", self.loader_label(), self.workgroup_label())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn uses_species_planes(&self) -> bool {
        matches!(
            self.variant,
            ShaderVariant::Chamber(ChamberVariant::SpeciesPlanes)
        )
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub fn reads_per_cell(&self) -> f64 {
        let [x, y, z] = self.workgroup;
        let cells = x * y * z;
        let reads = match self.kind {
            Kernel::Direct | Kernel::DirectOffsets | Kernel::DirectBoundary => 7 * cells,
            Kernel::Tiled
            | Kernel::TiledStriped
            | Kernel::TiledCached
            | Kernel::TiledConcentrations => cells + 2 * (x * y + x * z + y * z),
            Kernel::TiledBox => (x + 2) * (y + 2) * (z + 2),
            Kernel::FusedPair
                if matches!(
                    self.variant,
                    ShaderVariant::ReducedHalo | ShaderVariant::RowHalo
                ) =>
            {
                // Two layers on each face and a one-cell strip on each edge.
                cells + 4 * (x * y + x * z + y * z) + 4 * (x + y + z)
            }
            Kernel::FusedPair => (x + 4) * (y + 4) * (z + 4),
        };
        f64::from(reads) / f64::from(cells * self.steps_per_dispatch())
    }
}

pub struct Gpu {
    pub device: wgpu::Device,
    pub queue: wgpu::Queue,
    pub adapter: wgpu::Adapter,
    single: Option<GrowthKernels>,
    layout: wgpu::BindGroupLayout,
    #[cfg(target_arch = "wasm32")]
    lost: Arc<AtomicBool>,
    pipeline_layout: wgpu::PipelineLayout,
}

enum SingleStartup {
    Eager,
    #[cfg(target_arch = "wasm32")]
    Direct,
    #[cfg(not(target_arch = "wasm32"))]
    Skip,
}

pub(crate) struct GrowthKernels {
    pub(crate) direct: ComputeKernel,
    tiled: Option<ComputeKernel>,
    module: wgpu::ShaderModule,
}

#[cfg(target_arch = "wasm32")]
pub(crate) struct TiledPreparation {
    pub host_ms: f64,
    pub reused: bool,
}

impl GrowthKernels {
    fn into_pair(self) -> [ComputeKernel; 2] {
        [self.direct, self.tiled.expect("tiled pipeline requested")]
    }

    fn tiled(&self) -> &ComputeKernel {
        self.tiled.as_ref().expect("validated tiled pipeline")
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn prepared_tiled(&self) -> Option<&ComputeKernel> {
        self.tiled.as_ref()
    }

    async fn prepare_tiled(
        &mut self,
        device: &wgpu::Device,
        layout: &wgpu::PipelineLayout,
        timing: &mut StartupTiming<'_>,
    ) -> Result<(), String> {
        if self.tiled.is_some() {
            return Ok(());
        }
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let tiled = timing.measure("chamber-tiled", || {
            compile_tiled(device, layout, &self.module)
        });
        let start = timing.start();
        if let Some(error) = scope.pop().await {
            return Err(format!("Tiled growth shader validation failed. {error}"));
        }
        timing.record("chamber-tiled-validation", start);
        self.tiled = Some(tiled);
        Ok(())
    }

    #[cfg(target_arch = "wasm32")]
    async fn prepare_tiled_for_lab(
        &mut self,
        device: &wgpu::Device,
        layout: &wgpu::PipelineLayout,
        measure: bool,
    ) -> Result<Option<TiledPreparation>, String> {
        let started = measure.then(|| (web_time::Instant::now(), self.tiled.is_some()));
        self.prepare_tiled(device, layout, &mut StartupTiming(None))
            .await?;
        Ok(started.map(|(at, reused)| TiledPreparation {
            host_ms: at.elapsed().as_secs_f64() * 1000.0,
            reused,
        }))
    }
}

fn workgroup_label([x, y, z]: [u32; 3]) -> String {
    format!("{x}×{y}×{z}")
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn tiled_workgroup_label() -> String {
    workgroup_label(TILED_WORKGROUP)
}

fn compile_tiled(
    device: &wgpu::Device,
    layout: &wgpu::PipelineLayout,
    module: &wgpu::ShaderModule,
) -> ComputeKernel {
    compile(
        device,
        module,
        layout,
        Kernel::TiledStriped,
        TILED_WORKGROUP,
        ShaderVariant::Default,
    )
}

pub fn instance() -> wgpu::Instance {
    #[cfg(not(target_arch = "wasm32"))]
    let desc = wgpu::InstanceDescriptor::new_without_display_handle_from_env();
    #[cfg(target_arch = "wasm32")]
    let desc = wgpu::InstanceDescriptor::new_without_display_handle();
    wgpu::Instance::new(desc)
}

pub(crate) fn buffer_binding(
    binding: u32,
    visibility: wgpu::ShaderStages,
    ty: wgpu::BufferBindingType,
) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Buffer {
            ty,
            has_dynamic_offset: false,
            min_binding_size: None,
        },
        count: None,
    }
}

pub(crate) fn entry(binding: u32, buffer: &wgpu::Buffer) -> wgpu::BindGroupEntry<'_> {
    wgpu::BindGroupEntry {
        binding,
        resource: buffer.as_entire_binding(),
    }
}

pub(crate) fn buffer(
    device: &wgpu::Device,
    label: &str,
    size: u64,
    usage: wgpu::BufferUsages,
) -> wgpu::Buffer {
    device.create_buffer(&wgpu::BufferDescriptor {
        label: Some(label),
        size,
        usage,
        mapped_at_creation: false,
    })
}

fn compile(
    device: &wgpu::Device,
    module: &wgpu::ShaderModule,
    layout: &wgpu::PipelineLayout,
    kind: Kernel,
    workgroup: [u32; 3],
    variant: ShaderVariant,
) -> ComputeKernel {
    let [x, y, z] = workgroup;
    let mut constants = vec![
        ("X", f64::from(x)),
        ("Y", f64::from(y)),
        ("Z", f64::from(z)),
    ];
    let specialization: Option<(&str, f64)> = match variant {
        ShaderVariant::Default => None,
        #[cfg(not(target_arch = "wasm32"))]
        ShaderVariant::ReducedHalo => Some(("HALO_LOADER", 1.0)),
        #[cfg(not(target_arch = "wasm32"))]
        ShaderVariant::RowHalo => Some(("HALO_LOADER", 2.0)),
        #[cfg(not(target_arch = "wasm32"))]
        ShaderVariant::Mixed(transport) => Some(("MIXED_TRANSPORT", f64::from(transport as u32))),
        #[cfg(not(target_arch = "wasm32"))]
        ShaderVariant::Chamber(variant) => Some(("CHAMBER_VARIANT", f64::from(variant as u32))),
    };
    constants.extend(specialization);
    if matches!(kind, Kernel::DirectBoundary) {
        constants.extend(
            ["INTERIOR_TILE_X", "INTERIOR_TILE_Y", "INTERIOR_TILE_Z"]
                .into_iter()
                .zip(TILED_WORKGROUP.map(f64::from)),
        );
    }
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some(kind.entry()),
        layout: Some(layout),
        module,
        entry_point: Some(kind.entry()),
        compilation_options: wgpu::PipelineCompilationOptions {
            constants: &constants,
            ..Default::default()
        },
        cache: None,
    });
    ComputeKernel {
        pipeline,
        workgroup,
        #[cfg(not(target_arch = "wasm32"))]
        kind,
        #[cfg(not(target_arch = "wasm32"))]
        variant,
    }
}

type StartupReporter<'a> = dyn FnMut(&'static str, std::time::Duration) + Send + 'a;

struct StartupTiming<'a>(Option<&'a mut StartupReporter<'a>>);

impl StartupTiming<'_> {
    fn start(&self) -> Option<web_time::Instant> {
        self.0.as_ref().map(|_| web_time::Instant::now())
    }

    fn record(&mut self, phase: &'static str, start: Option<web_time::Instant>) {
        if let (Some(report), Some(start)) = (&mut self.0, start) {
            report(phase, start.elapsed());
        }
    }

    fn measure<T>(&mut self, phase: &'static str, work: impl FnOnce() -> T) -> T {
        let start = self.start();
        let result = work();
        self.record(phase, start);
        result
    }
}

impl Gpu {
    pub async fn open(
        instance: &wgpu::Instance,
        surface: Option<&wgpu::Surface<'_>>,
    ) -> Result<Self, String> {
        Self::open_with_optional_features(instance, surface, wgpu::Features::empty()).await
    }

    pub async fn open_with_optional_features(
        instance: &wgpu::Instance,
        surface: Option<&wgpu::Surface<'_>>,
        optional_features: wgpu::Features,
    ) -> Result<Self, String> {
        Self::open_timed(
            instance,
            surface,
            optional_features,
            SingleStartup::Eager,
            &mut StartupTiming(None),
        )
        .await
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) async fn open_for_lab(
        instance: &wgpu::Instance,
        surface: &wgpu::Surface<'_>,
    ) -> Result<Self, String> {
        Self::open_timed(
            instance,
            Some(surface),
            wgpu::Features::empty(),
            SingleStartup::Direct,
            &mut StartupTiming(None),
        )
        .await
    }

    async fn open_timed(
        instance: &wgpu::Instance,
        surface: Option<&wgpu::Surface<'_>>,
        optional_features: wgpu::Features,
        single_startup: SingleStartup,
        timing: &mut StartupTiming<'_>,
    ) -> Result<Self, String> {
        let start = timing.start();
        let adapter = select_adapter(instance, surface).await?;
        timing.record("adapter", start);
        let start = timing.start();
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("Pattern Engine"),
                required_features: adapter.features()
                    & (wgpu::Features::TIMESTAMP_QUERY | optional_features),
                ..Default::default()
            })
            .await
            .map_err(|error| error.to_string())?;
        timing.record("device", start);
        #[cfg(target_arch = "wasm32")]
        let lost = {
            let lost = Arc::new(AtomicBool::new(false));
            let signal = Arc::clone(&lost);
            device.set_device_lost_callback(move |_, _| signal.store(true, Ordering::Relaxed));
            lost
        };
        let start = timing.start();
        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        let build_single = match single_startup {
            #[cfg(not(target_arch = "wasm32"))]
            SingleStartup::Skip => false,
            _ => true,
        };
        let module = build_single.then(|| {
            device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Single-mineral diffusion and attachment"),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(SINGLE_SHADER)),
            })
        });
        let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Growth buffers"),
            entries: &[
                buffer_binding(
                    0,
                    wgpu::ShaderStages::COMPUTE,
                    wgpu::BufferBindingType::Uniform,
                ),
                buffer_binding(
                    1,
                    wgpu::ShaderStages::COMPUTE,
                    wgpu::BufferBindingType::Storage { read_only: true },
                ),
                buffer_binding(
                    2,
                    wgpu::ShaderStages::COMPUTE,
                    wgpu::BufferBindingType::Storage { read_only: false },
                ),
            ],
        });
        let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("Growth layout"),
            bind_group_layouts: &[Some(&layout)],
            immediate_size: 0,
        });
        timing.record(
            if build_single {
                "halite-setup"
            } else {
                "growth-layout"
            },
            start,
        );
        let single = module.map(|module| {
            let direct = timing.measure("halite-direct", || {
                compile(
                    &device,
                    &module,
                    &pipeline_layout,
                    Kernel::Direct,
                    DIRECT_WORKGROUP,
                    ShaderVariant::Default,
                )
            });
            let tiled = matches!(single_startup, SingleStartup::Eager).then(|| {
                timing.measure("halite-tiled", || {
                    compile_tiled(&device, &pipeline_layout, &module)
                })
            });
            GrowthKernels {
                direct,
                tiled,
                module,
            }
        });
        let start = timing.start();
        if let Some(error) = scope.pop().await {
            return Err(format!("Growth shader validation failed. {error}"));
        }
        timing.record(
            if build_single {
                "halite-validation"
            } else {
                "layout-validation"
            },
            start,
        );
        Ok(Self {
            device,
            queue,
            adapter,
            layout,
            #[cfg(target_arch = "wasm32")]
            lost,
            single,
            pipeline_layout,
        })
    }

    fn single_growth(&self) -> &GrowthKernels {
        self.single
            .as_ref()
            .expect("single-mineral pipelines requested at startup")
    }

    pub fn direct(&self) -> &ComputeKernel {
        &self.single_growth().direct
    }

    pub fn tiled(&self) -> &ComputeKernel {
        self.single_growth().tiled()
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) async fn shared_direct_kernels(&self) -> Result<[GrowthKernels; 2], String> {
        let mut timing = StartupTiming(None);
        let mixed = self
            .shared_growth("Two-mineral growth", MIXED_SHADER, false, &mut timing)
            .await?;
        let chamber = self
            .shared_growth("Three-mineral growth", CHAMBER_SHADER, false, &mut timing)
            .await?;
        Ok([mixed, chamber])
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) async fn prepare_single_tiled(
        &mut self,
        measure: bool,
    ) -> Result<Option<TiledPreparation>, String> {
        self.single
            .as_mut()
            .expect("single-mineral pipelines requested at startup")
            .prepare_tiled_for_lab(&self.device, &self.pipeline_layout, measure)
            .await
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) async fn prepare_growth_pair<'a>(
        &self,
        growth: &'a mut GrowthKernels,
        measure: bool,
    ) -> Result<([&'a ComputeKernel; 2], Option<TiledPreparation>), String> {
        let preparation = growth
            .prepare_tiled_for_lab(&self.device, &self.pipeline_layout, measure)
            .await?;
        Ok(([&growth.direct, growth.tiled()], preparation))
    }

    pub async fn mixed_kernels(&self) -> Result<[ComputeKernel; 2], String> {
        Ok(self
            .shared_growth(
                "Two-mineral growth",
                MIXED_SHADER,
                true,
                &mut StartupTiming(None),
            )
            .await?
            .into_pair())
    }

    pub async fn chamber_kernels(&self) -> Result<[ComputeKernel; 2], String> {
        Ok(self
            .shared_growth(
                "Three-mineral growth",
                CHAMBER_SHADER,
                true,
                &mut StartupTiming(None),
            )
            .await?
            .into_pair())
    }

    pub(crate) async fn chamber_boundary_kernel(&self) -> Result<ComputeKernel, String> {
        self.chamber_boundary_kernel_timed(&mut StartupTiming(None))
            .await
    }

    pub(crate) async fn mixed_boundary_kernel(&self) -> Result<ComputeKernel, String> {
        self.boundary_kernel_timed(
            MIXED_SHADER,
            "Direct two-mineral boundary",
            &mut StartupTiming(None),
        )
        .await
    }

    async fn chamber_boundary_kernel_timed(
        &self,
        timing: &mut StartupTiming<'_>,
    ) -> Result<ComputeKernel, String> {
        self.boundary_kernel_timed(CHAMBER_SHADER, "Direct chamber boundary", timing)
            .await
    }

    async fn boundary_kernel_timed(
        &self,
        shader: &str,
        label: &str,
        timing: &mut StartupTiming<'_>,
    ) -> Result<ComputeKernel, String> {
        let start = timing.start();
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(label),
                source: wgpu::ShaderSource::Wgsl(Cow::Owned(format!(
                    "{shader}\n{}",
                    include_str!("shaders/chamber_boundary.wgsl")
                ))),
            });
        timing.record("boundary-module", start);
        let boundary = timing.measure("chamber-boundary", || {
            compile(
                &self.device,
                &module,
                &self.pipeline_layout,
                Kernel::DirectBoundary,
                BOUNDARY_WORKGROUP,
                ShaderVariant::Default,
            )
        });
        let start = timing.start();
        if let Some(error) = scope.pop().await {
            return Err(format!("Boundary shader validation failed. {error}"));
        }
        timing.record("boundary-validation", start);
        Ok(boundary)
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn profile_chamber_startup(
        mut report: impl FnMut(&'static str, std::time::Duration) + Send,
    ) -> Result<wgpu::AdapterInfo, String> {
        let mut timing = StartupTiming(Some(&mut report));
        let total = timing.start();
        let host = timing.measure("instance", instance);
        let gpu = Self::open_timed(
            &host,
            None,
            wgpu::Features::empty(),
            SingleStartup::Eager,
            &mut timing,
        )
        .await?;
        let _chamber = gpu
            .shared_growth("Three-mineral growth", CHAMBER_SHADER, true, &mut timing)
            .await?;
        let _boundary = gpu.chamber_boundary_kernel_timed(&mut timing).await?;
        timing.record("total", total);
        Ok(gpu.adapter.get_info())
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn fused_kernels(&self) -> Result<[ComputeKernel; 6], String> {
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Two-step halite growth"),
                source: wgpu::ShaderSource::Wgsl(Cow::Owned(format!(
                    "{SINGLE_SHADER}\n{}",
                    include_str!("shaders/fused_growth.wgsl")
                ))),
            });
        let kernels = [
            (BASE_WORKGROUP, ShaderVariant::Default),
            (BASE_WORKGROUP, ShaderVariant::ReducedHalo),
            (BASE_WORKGROUP, ShaderVariant::RowHalo),
            (TILED_WORKGROUP, ShaderVariant::Default),
            (TILED_WORKGROUP, ShaderVariant::ReducedHalo),
            (TILED_WORKGROUP, ShaderVariant::RowHalo),
        ]
        .map(|(workgroup, variant)| {
            compile(
                &self.device,
                &module,
                &self.pipeline_layout,
                Kernel::FusedPair,
                workgroup,
                variant,
            )
        });
        if let Some(error) = scope.pop().await {
            return Err(format!("Two-step shader validation failed. {error}"));
        }
        Ok(kernels)
    }

    async fn shared_growth(
        &self,
        label: &str,
        shader: &'static str,
        build_tiled: bool,
        timing: &mut StartupTiming<'_>,
    ) -> Result<GrowthKernels, String> {
        let start = timing.start();
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(label),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(shader)),
            });
        timing.record("chamber-module", start);
        let direct = timing.measure("chamber-direct", || {
            compile(
                &self.device,
                &module,
                &self.pipeline_layout,
                Kernel::Direct,
                DIRECT_WORKGROUP,
                ShaderVariant::Default,
            )
        });
        let tiled = build_tiled.then(|| {
            timing.measure("chamber-tiled", || {
                compile_tiled(&self.device, &self.pipeline_layout, &module)
            })
        });
        let start = timing.start();
        if let Some(error) = scope.pop().await {
            return Err(format!("{label} shader validation failed. {error}"));
        }
        timing.record("chamber-validation", start);
        Ok(GrowthKernels {
            direct,
            tiled,
            module,
        })
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn mixed_module(&self) -> wgpu::ShaderModule {
        self.device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Shared-chamber diffusion and attachment"),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(MIXED_SHADER)),
            })
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn compile_variants(
        &self,
        variants: &[(Kernel, [u32; 3])],
        mixed_transport: Option<MixedTransport>,
    ) -> Result<Vec<ComputeKernel>, String> {
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let mixed = mixed_transport.map(|_| self.mixed_module());
        let module = mixed.as_ref().unwrap_or(&self.single_growth().module);
        let kernels: Vec<_> = variants
            .iter()
            .map(|&(kind, workgroup)| {
                compile(
                    &self.device,
                    module,
                    &self.pipeline_layout,
                    kind,
                    workgroup,
                    mixed_transport.map_or(ShaderVariant::Default, ShaderVariant::Mixed),
                )
            })
            .collect();
        if let Some(error) = scope.pop().await {
            return Err(format!("A tuning kernel could not compile. {error}"));
        }
        Ok(kernels)
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub async fn compile_chamber_variants(
        &self,
        variants: &[(Kernel, [u32; 3], ChamberVariant)],
    ) -> Result<Vec<ComputeKernel>, String> {
        let scope = self.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let module = self
            .device
            .create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some("Three-mineral tuning"),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(CHAMBER_SHADER)),
            });
        let kernels = variants
            .iter()
            .map(|&(kind, workgroup, variant)| {
                compile(
                    &self.device,
                    &module,
                    &self.pipeline_layout,
                    kind,
                    workgroup,
                    ShaderVariant::Chamber(variant),
                )
            })
            .collect();
        if let Some(error) = scope.pop().await {
            return Err(format!(
                "A chamber tuning kernel could not compile. {error}"
            ));
        }
        Ok(kernels)
    }

    pub fn label(&self) -> String {
        let adapter = self.adapter.get_info();
        let name = if adapter.name.is_empty() {
            "GPU adapter"
        } else {
            &adapter.name
        };
        format!("{name} · {:?}", adapter.backend)
    }

    pub async fn finish(&self) -> Result<(), String> {
        #[cfg(not(target_arch = "wasm32"))]
        return self.poll();
        #[cfg(target_arch = "wasm32")]
        return self.submitted_work().await;
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn submitted_work(&self) -> impl Future<Output = Result<(), String>> + use<> {
        let (sender, receiver) = oneshot::channel();
        let lost = Arc::clone(&self.lost);
        self.queue.on_submitted_work_done(move || {
            let _ = sender.send(());
        });
        async move {
            receiver.await.map_err(|error| error.to_string())?;
            if lost.load(Ordering::Relaxed) {
                return Err("The graphics device disconnected.".into());
            }
            Ok(())
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn poll(&self) -> Result<(), String> {
        self.device
            .poll(wgpu::PollType::Wait {
                submission_index: None,
                timeout: Some(std::time::Duration::from_secs(30)),
            })
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    pub(crate) async fn map_bytes(&self, buffer: &wgpu::Buffer) -> Result<Vec<u8>, String> {
        let mapping = map_readback(buffer);
        #[cfg(not(target_arch = "wasm32"))]
        self.poll()?;
        mapping.await
    }

    pub fn encoder(&self, label: &str) -> wgpu::CommandEncoder {
        self.device
            .create_command_encoder(&wgpu::CommandEncoderDescriptor { label: Some(label) })
    }
}

pub(crate) fn map_readback(
    buffer: &wgpu::Buffer,
) -> impl Future<Output = Result<Vec<u8>, String>> + '_ {
    let slice = buffer.slice(..);
    let (sender, receiver) = oneshot::channel();
    slice.map_async(wgpu::MapMode::Read, move |result| {
        let _ = sender.send(result);
    });
    async move {
        receiver
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        let bytes = slice
            .get_mapped_range()
            .map(|range| range.to_vec())
            .map_err(|error| error.to_string());
        buffer.unmap();
        bytes
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub struct DirectChamber {
    growth: GrowthKernels,
    boundary: Option<ComputeKernel>,
    gpu: Gpu,
    _host: wgpu::Instance,
}

#[cfg(not(target_arch = "wasm32"))]
impl DirectChamber {
    pub async fn open(
        mut report: impl FnMut(&'static str, std::time::Duration) + Send,
    ) -> Result<Self, String> {
        let mut timing = StartupTiming(Some(&mut report));
        let total = timing.start();
        let host = timing.measure("instance", instance);
        let gpu = Gpu::open_timed(
            &host,
            None,
            wgpu::Features::empty(),
            SingleStartup::Skip,
            &mut timing,
        )
        .await?;
        let growth = gpu
            .shared_growth("Three-mineral growth", CHAMBER_SHADER, false, &mut timing)
            .await?;
        timing.record("total", total);
        Ok(Self {
            growth,
            boundary: None,
            gpu,
            _host: host,
        })
    }

    pub fn adapter_info(&self) -> wgpu::AdapterInfo {
        self.gpu.adapter.get_info()
    }

    pub(crate) async fn benchmark_resources(
        &mut self,
        mut report: impl FnMut(&'static str, std::time::Duration) + Send,
    ) -> Result<(&Gpu, [&ComputeKernel; 3]), String> {
        let mut timing = StartupTiming(Some(&mut report));
        let total = timing.start();
        self.growth
            .prepare_tiled(&self.gpu.device, &self.gpu.pipeline_layout, &mut timing)
            .await?;
        if self.boundary.is_none() {
            self.boundary = Some(self.gpu.chamber_boundary_kernel_timed(&mut timing).await?);
        }
        timing.record("total", total);
        Ok((
            &self.gpu,
            [
                &self.growth.direct,
                self.growth.tiled(),
                self.boundary.as_ref().expect("validated boundary pipeline"),
            ],
        ))
    }
}

async fn select_adapter(
    instance: &wgpu::Instance,
    surface: Option<&wgpu::Surface<'_>>,
) -> Result<wgpu::Adapter, String> {
    #[cfg(not(target_arch = "wasm32"))]
    if let Some(name) = std::env::var_os("WGPU_ADAPTER_NAME") {
        let name = name
            .to_str()
            .map(str::trim)
            .filter(|name| !name.is_empty())
            .ok_or("WGPU_ADAPTER_NAME must be a nonempty adapter name.")?;
        let needle = name.to_lowercase();
        let mut matches = instance
            .enumerate_adapters(wgpu::Backends::all())
            .await
            .into_iter()
            .filter(|adapter| {
                surface.is_none_or(|surface| adapter.is_surface_supported(surface))
                    && adapter.get_info().name.to_lowercase().contains(&needle)
            });
        return match (matches.next(), matches.next()) {
            (Some(adapter), None) => Ok(adapter),
            (Some(_), Some(_)) => Err(format!(
                "Multiple adapters match {name:?}. Set WGPU_BACKEND and use a more specific adapter name."
            )),
            _ => Err(format!(
                "No adapter matches {name:?} on the enabled backends."
            )),
        };
    }

    instance
        .request_adapter(&wgpu::RequestAdapterOptions {
            power_preference: if cfg!(target_arch = "wasm32") {
                wgpu::PowerPreference::None
            } else {
                wgpu::PowerPreference::HighPerformance
            },
            force_fallback_adapter: false,
            compatible_surface: surface,
            ..Default::default()
        })
        .await
        .map_err(|error| format!("Could not find a WebGPU-capable adapter. {error}"))
}

pub struct Field {
    pub(crate) buffers: [wgpu::Buffer; 2],
    pub(crate) index: usize,
    // Even growth batches and uploads can change the contents at the same buffer index.
    pub(crate) revision: u64,
    pub(crate) size: u32,
    model: wgpu::Buffer,
    groups: [wgpu::BindGroup; 2],
    bytes: u64,
}

#[derive(Clone, Copy)]
pub(crate) struct ChamberPartition {
    pub(crate) interior_groups: [u32; 3],
    pub(crate) boundary_voxels: u32,
}

impl ChamberPartition {
    pub(crate) fn new(edge: u32) -> Self {
        Self::with_reserved_x_tiles(edge, 0)
    }

    pub(crate) fn with_reserved_x_tiles(edge: u32, count: u32) -> Self {
        let mut interior_groups = TILED_WORKGROUP.map(|span| edge / span);
        interior_groups[0] -= count;
        let [x, y, z] = TILED_WORKGROUP;
        let interior_voxels = interior_groups.iter().product::<u32>() * x * y * z;
        Self {
            interior_groups,
            boundary_voxels: edge.pow(3) - interior_voxels,
        }
    }

    pub(crate) fn boundary_groups(self) -> u32 {
        self.boundary_voxels.div_ceil(BOUNDARY_WORKGROUP[0])
    }
}

impl Field {
    pub fn new(gpu: &Gpu, model: Model) -> Self {
        Self::from_model::<Cell>(gpu, model.size(), &model)
    }

    pub(crate) fn from_model<C: bytemuck::Pod>(
        gpu: &Gpu,
        size: u32,
        model: &impl bytemuck::Pod,
    ) -> Self {
        let bytes = ((size as usize).pow(3) * size_of::<C>()) as u64;
        let usage = wgpu::BufferUsages::STORAGE
            | wgpu::BufferUsages::COPY_SRC
            | wgpu::BufferUsages::COPY_DST;
        let buffers = [
            buffer(&gpu.device, "Volume A", bytes, usage),
            buffer(&gpu.device, "Volume B", bytes, usage),
        ];
        let uniform = gpu.device.create_buffer_init(&BufferInitDescriptor {
            label: Some("Growth parameters"),
            contents: bytemuck::bytes_of(model),
            usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
        });
        let groups = Self::growth_groups(gpu, &uniform, &buffers);
        Self {
            buffers,
            index: 0,
            revision: 0,
            size,
            groups,
            model: uniform,
            bytes,
        }
    }

    fn growth_groups(
        gpu: &Gpu,
        uniform: &wgpu::Buffer,
        buffers: &[wgpu::Buffer; 2],
    ) -> [wgpu::BindGroup; 2] {
        std::array::from_fn(|i| {
            gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("Growth buffer swap"),
                layout: &gpu.layout,
                entries: &[
                    entry(0, uniform),
                    entry(1, &buffers[i]),
                    entry(2, &buffers[1 - i]),
                ],
            })
        })
    }

    pub(crate) fn growth_groups_with_model(
        &self,
        gpu: &Gpu,
        model: &impl bytemuck::Pod,
    ) -> [wgpu::BindGroup; 2] {
        assert_eq!(self.model.size(), size_of_val(model) as u64);
        let uniform = gpu.device.create_buffer_init(&BufferInitDescriptor {
            label: Some("Alternate growth parameters"),
            contents: bytemuck::bytes_of(model),
            usage: wgpu::BufferUsages::UNIFORM,
        });
        Self::growth_groups(gpu, &uniform, &self.buffers)
    }

    pub fn reset(&mut self, gpu: &Gpu, model: Model, initial: &[Cell]) {
        assert_eq!(self.size, model.size());
        self.set_model(gpu, &model);
        self.upload(gpu, initial);
    }

    pub(crate) fn set_model(&mut self, gpu: &Gpu, model: &impl bytemuck::Pod) {
        assert_eq!(self.model.size(), size_of_val(model) as u64);
        gpu.queue
            .write_buffer(&self.model, 0, bytemuck::bytes_of(model));
    }

    pub(crate) fn upload(&mut self, gpu: &Gpu, initial: &[impl bytemuck::Pod]) {
        assert_eq!(self.bytes as usize, size_of_val(initial));
        self.index = 0;
        self.revision = self.revision.wrapping_add(1);
        gpu.queue
            .write_buffer(&self.buffers[0], 0, bytemuck::cast_slice(initial));
    }

    pub(crate) fn restore_snapshot(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        source: &wgpu::Buffer,
    ) {
        self.index = 0;
        self.revision = self.revision.wrapping_add(1);
        encoder.copy_buffer_to_buffer(source, 0, &self.buffers[0], 0, self.bytes);
    }

    pub fn encode(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        kernel: &ComputeKernel,
        steps: u32,
        timestamps: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        self.encode_for_edge(encoder, kernel, self.size, steps, timestamps);
    }

    pub(crate) fn encode_for_edge(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        kernel: &ComputeKernel,
        coverage_edge: u32,
        steps: u32,
        timestamps: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        if steps == 0 {
            return;
        }
        assert!(coverage_edge >= self.size, "dispatch must cover the field");
        let stride = kernel.steps_per_dispatch();
        assert_eq!(steps % stride, 0, "growth steps must fill each dispatch");
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some("Grow crystal"),
            timestamp_writes: timestamps,
        });
        pass.set_pipeline(&kernel.pipeline);
        let [x, y, z] = kernel.workgroups(coverage_edge);
        for _ in 0..steps / stride {
            pass.set_bind_group(0, &self.groups[self.index], &[]);
            pass.dispatch_workgroups(x, y, z);
            self.index = 1 - self.index;
        }
        self.revision = self.revision.wrapping_add(1);
    }

    pub async fn read(&self, gpu: &Gpu) -> Result<Vec<Cell>, String> {
        self.read_as(gpu).await
    }

    pub(crate) fn encode_chamber_partition(
        &mut self,
        encoder: &mut wgpu::CommandEncoder,
        [tiled, boundary]: [&ComputeKernel; 2],
        partition: ChamberPartition,
        groups: Option<&[wgpu::BindGroup; 2]>,
        steps: u32,
        timestamps: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        if steps == 0 {
            return;
        }
        let [x, y, z] = partition.interior_groups;
        let boundary_groups = partition.boundary_groups();
        if boundary_groups == 0 {
            self.encode(encoder, tiled, steps, timestamps);
            return;
        }
        let groups = groups.unwrap_or(&self.groups);
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some("Grow chamber interior and boundary"),
            timestamp_writes: timestamps,
        });
        for _ in 0..steps {
            // Both dispatches read the previous field and write disjoint regions.
            pass.set_bind_group(0, &groups[self.index], &[]);
            if x != 0 && y != 0 && z != 0 {
                pass.set_pipeline(&tiled.pipeline);
                pass.dispatch_workgroups(x, y, z);
            }
            pass.set_pipeline(&boundary.pipeline);
            pass.dispatch_workgroups(boundary_groups, 1, 1);
            self.index = 1 - self.index;
        }
        self.revision = self.revision.wrapping_add(1);
    }

    pub(crate) async fn read_as<C: bytemuck::Pod>(&self, gpu: &Gpu) -> Result<Vec<C>, String> {
        self.read_with_snapshot(gpu, None).await
    }

    pub(crate) async fn snapshot_as<C: bytemuck::Pod>(
        &self,
        gpu: &Gpu,
    ) -> Result<(wgpu::Buffer, Vec<C>), String> {
        let snapshot = buffer(
            &gpu.device,
            "Calibration snapshot",
            self.bytes,
            wgpu::BufferUsages::COPY_SRC | wgpu::BufferUsages::COPY_DST,
        );
        let cells = self.read_with_snapshot(gpu, Some(&snapshot)).await?;
        Ok((snapshot, cells))
    }

    async fn read_with_snapshot<C: bytemuck::Pod>(
        &self,
        gpu: &Gpu,
        snapshot: Option<&wgpu::Buffer>,
    ) -> Result<Vec<C>, String> {
        assert_eq!(
            self.bytes as usize,
            (self.size as usize).pow(3) * size_of::<C>()
        );
        let out = buffer(
            &gpu.device,
            "Volume readback",
            self.bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let mut encoder = gpu.encoder("Check GPU field");
        let source = &self.buffers[self.index];
        if let Some(snapshot) = snapshot {
            encoder.copy_buffer_to_buffer(source, 0, snapshot, 0, self.bytes);
        }
        encoder.copy_buffer_to_buffer(snapshot.unwrap_or(source), 0, &out, 0, self.bytes);
        gpu.queue.submit([encoder.finish()]);
        let bytes = gpu.map_bytes(&out).await?;
        let cells = bytes
            .chunks_exact(size_of::<C>())
            .map(bytemuck::pod_read_unaligned)
            .collect();
        Ok(cells)
    }
}

pub struct Timer {
    query: wgpu::QuerySet,
    resolve: wgpu::Buffer,
    readback: wgpu::Buffer,
}

impl Timer {
    pub fn new(gpu: &Gpu) -> Option<Self> {
        Self::for_passes(gpu, 1)
    }

    pub(crate) fn for_passes(gpu: &Gpu, passes: u32) -> Option<Self> {
        Self::with_queries(gpu, 2 * passes)
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn paired(gpu: &Gpu) -> Option<Self> {
        Self::with_queries(gpu, 4)
    }

    fn with_queries(gpu: &Gpu, count: u32) -> Option<Self> {
        if !gpu
            .device
            .features()
            .contains(wgpu::Features::TIMESTAMP_QUERY)
        {
            return None;
        }
        let query = gpu.device.create_query_set(&wgpu::QuerySetDescriptor {
            label: Some("Compute pass timestamps"),
            ty: wgpu::QueryType::Timestamp,
            count,
        });
        let bytes = u64::from(count) * 8;
        let resolve = buffer(
            &gpu.device,
            "Timestamp resolve",
            bytes,
            wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
        );
        let readback = buffer(
            &gpu.device,
            "Timestamp readback",
            bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        Some(Self {
            query,
            resolve,
            readback,
        })
    }

    pub fn writes(&self) -> wgpu::ComputePassTimestampWrites<'_> {
        self.pass_writes(0)
    }

    pub(crate) fn pass_writes(&self, pass: u32) -> wgpu::ComputePassTimestampWrites<'_> {
        wgpu::ComputePassTimestampWrites {
            query_set: &self.query,
            beginning_of_pass_write_index: Some(2 * pass),
            end_of_pass_write_index: Some(2 * pass + 1),
        }
    }

    async fn read_queries(&self, gpu: &Gpu) -> Result<Vec<u8>, String> {
        let mut encoder = gpu.encoder("Resolve GPU timestamp");
        encoder.resolve_query_set(&self.query, 0..self.query.count(), &self.resolve, 0);
        encoder.copy_buffer_to_buffer(&self.resolve, 0, &self.readback, 0, self.resolve.size());
        gpu.queue.submit([encoder.finish()]);
        gpu.map_bytes(&self.readback).await
    }

    pub async fn read_ms(&self, gpu: &Gpu) -> Result<Option<f64>, String> {
        let bytes = self.read_queries(gpu).await?;
        let mut elapsed_ticks = 0u128;
        for pass in bytes.chunks_exact(16) {
            let first = u64::from_le_bytes(pass[0..8].try_into().unwrap());
            let last = u64::from_le_bytes(pass[8..16].try_into().unwrap());
            let Some(ticks) = last.checked_sub(first).filter(|ticks| *ticks > 0) else {
                return Ok(None);
            };
            elapsed_ticks += u128::from(ticks);
        }
        Ok(Some(
            elapsed_ticks as f64 * f64::from(gpu.queue.get_timestamp_period()) / 1e6,
        ))
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) async fn read_pair_us(&self, gpu: &Gpu) -> Result<Option<f64>, String> {
        let bytes = self.read_queries(gpu).await?;
        let [start, first_end, second_start, end] = std::array::from_fn(|i| {
            u64::from_le_bytes(bytes[i * 8..(i + 1) * 8].try_into().unwrap())
        });
        if start >= first_end || first_end > second_start || second_start >= end {
            return Ok(None);
        }
        Ok(Some(
            (end - start) as f64 * f64::from(gpu.queue.get_timestamp_period()) / 1e3,
        ))
    }
}
