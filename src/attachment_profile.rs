use std::borrow::Cow;
#[cfg(target_arch = "wasm32")]
use std::{cell::Cell, rc::Rc};

#[cfg(not(target_arch = "wasm32"))]
use crate::gpu::Gpu;
use crate::gpu::{self, buffer_binding, entry};

#[cfg(target_arch = "wasm32")]
pub(crate) mod browser;
#[cfg(target_arch = "wasm32")]
pub(crate) mod chart;
mod fused;
#[cfg(not(target_arch = "wasm32"))]
mod transport;
mod validation;
#[cfg(not(target_arch = "wasm32"))]
pub use transport::benchmark_transport;

const WARMUPS: usize = 3;
const SAMPLES: usize = 21;

pub(crate) const VIEW_FIELD_SHADER: &str = concat!(
    include_str!("shaders/attachment.wgsl"),
    "\n",
    include_str!("shaders/single_transport.wgsl"),
    "\n",
    include_str!("shaders/view_field.wgsl")
);

pub(crate) fn field_layout(
    device: &wgpu::Device,
    stages: wgpu::ShaderStages,
) -> wgpu::BindGroupLayout {
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("Crystal view buffers"),
        entries: &[
            buffer_binding(0, stages, wgpu::BufferBindingType::Uniform),
            buffer_binding(
                1,
                stages,
                wgpu::BufferBindingType::Storage { read_only: true },
            ),
        ],
    })
}

#[derive(Clone, Copy)]
pub(crate) enum Reduction {
    Transport,
    #[cfg(not(target_arch = "wasm32"))]
    Tiled(u32, ProfileDiffusion),
    Rectangular {
        tile: [u32; 2],
        cache_neighbors: bool,
    },
    #[cfg(not(target_arch = "wasm32"))]
    Subgroups {
        tile: [u32; 2],
        merge_in_workgroup: bool,
    },
    #[cfg(not(target_arch = "wasm32"))]
    ByLayer,
}

#[derive(Clone, Copy)]
#[repr(u8)]
pub(crate) enum ProfileDiffusion {
    AllCells = 0,
    #[cfg(not(target_arch = "wasm32"))]
    CheckSupport = 1,
    #[cfg(not(target_arch = "wasm32"))]
    DeferDissolvedLoads = 2,
}

pub(crate) struct LayerProfile {
    pipeline: wgpu::ComputePipeline,
    output: wgpu::Buffer,
    output_group: wgpu::BindGroup,
    #[cfg(not(target_arch = "wasm32"))]
    readback: wgpu::Buffer,
    #[cfg(target_arch = "wasm32")]
    readback: ProfileReadback,
    groups: [u32; 3],
    clear_output: bool,
    pass_label: &'static str,
}

#[cfg(target_arch = "wasm32")]
#[derive(Clone, Copy, PartialEq, Eq)]
enum ReadbackState {
    Idle,
    Submitted,
    Mapping,
}

impl LayerProfile {
    pub(crate) fn new(
        device: &wgpu::Device,
        input_layout: &wgpu::BindGroupLayout,
        size: u32,
        reduction: Reduction,
    ) -> Self {
        let (kernel, [tile_x, tile_z], binding, groups, diffusion) = match reduction {
            Reduction::Transport => (
                "profile_layer_transport",
                [256, 1],
                2,
                [1, size + 1, 1],
                ProfileDiffusion::AllCells,
            ),
            #[cfg(not(target_arch = "wasm32"))]
            Reduction::Tiled(lanes, diffusion) => (
                "profile_attachment",
                [lanes, 1],
                0,
                [(size * size).div_ceil(lanes), size, 1],
                diffusion,
            ),
            Reduction::Rectangular {
                tile: [x, z],
                cache_neighbors,
            } => (
                if cache_neighbors {
                    "profile_attachment_rect_cached"
                } else {
                    "profile_attachment_rect"
                },
                [x, z],
                0,
                [size.div_ceil(x), size, size.div_ceil(z)],
                ProfileDiffusion::AllCells,
            ),
            #[cfg(not(target_arch = "wasm32"))]
            Reduction::Subgroups {
                tile: [x, z],
                merge_in_workgroup,
            } => (
                if merge_in_workgroup {
                    "profile_attachment_subgroup_tile"
                } else {
                    "profile_attachment_subgroup_direct"
                },
                [x, z],
                0,
                [size.div_ceil(x), size, size.div_ceil(z)],
                ProfileDiffusion::AllCells,
            ),
            #[cfg(not(target_arch = "wasm32"))]
            Reduction::ByLayer => (
                "profile_attachment_by_layer",
                [256, 1],
                1,
                [1, size, 1],
                ProfileDiffusion::AllCells,
            ),
        };
        let lanes = tile_x * tile_z;
        debug_assert!(
            lanes.is_power_of_two(),
            "the reduction halves at each stride"
        );
        #[cfg(not(target_arch = "wasm32"))]
        let subgroup_source = if matches!(reduction, Reduction::Subgroups { .. }) {
            include_str!("shaders/attachment_subgroups.wgsl")
        } else {
            ""
        };
        #[cfg(target_arch = "wasm32")]
        let subgroup_source = "";
        let transport = matches!(reduction, Reduction::Transport);
        let (source, pass_label, output_label, readback_label) = if transport {
            (
                include_str!("shaders/transport_profile.wgsl"),
                "Sum dissolved material across layer interfaces",
                "Layer transport totals",
                "Transport profile readback",
            )
        } else {
            (
                include_str!("shaders/attachment_profile.wgsl"),
                "Count eligible voxels by height",
                "Attachment counts",
                "Attachment profile readback",
            )
        };
        let shader = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some(pass_label),
            source: wgpu::ShaderSource::Wgsl(Cow::Owned(format!(
                "{VIEW_FIELD_SHADER}\n{source}\n{subgroup_source}",
            ))),
        });
        let output_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
            label: Some("Attachment profile output"),
            entries: &[buffer_binding(
                binding,
                wgpu::ShaderStages::COMPUTE,
                wgpu::BufferBindingType::Storage { read_only: false },
            )],
        });
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some(kernel),
            bind_group_layouts: &[Some(input_layout), Some(&output_layout)],
            immediate_size: 0,
        });
        let constants = [
            ("ATTACHMENT_COUNT_LANES", f64::from(lanes)),
            ("ATTACHMENT_TILE_X", f64::from(tile_x)),
            ("ATTACHMENT_TILE_Z", f64::from(tile_z)),
            ("PROFILE_DIFFUSION", f64::from(diffusion as u8)),
        ];
        let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some(kernel),
            layout: Some(&layout),
            module: &shader,
            entry_point: Some(kernel),
            compilation_options: wgpu::PipelineCompilationOptions {
                constants: if transport { &[] } else { &constants },
                ..Default::default()
            },
            cache: None,
        });
        let bytes = u64::from(size + u32::from(transport)) * size_of::<u32>() as u64;
        let output = gpu::buffer(
            device,
            output_label,
            bytes,
            wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::COPY_DST,
        );
        let output_group = device.create_bind_group(&wgpu::BindGroupDescriptor {
            label: Some("Attachment profile output"),
            layout: &output_layout,
            entries: &[entry(binding, &output)],
        });
        #[cfg(not(target_arch = "wasm32"))]
        let readback = gpu::buffer(
            device,
            readback_label,
            bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        #[cfg(target_arch = "wasm32")]
        let readback = ProfileReadback::new(device, readback_label, bytes);
        Self {
            pipeline,
            output,
            output_group,
            readback,
            groups,
            clear_output: binding == 0,
            pass_label,
        }
    }

    pub(crate) fn encode(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        field: &wgpu::BindGroup,
        timestamp_writes: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        if self.clear_output {
            encoder.clear_buffer(&self.output, 0, None);
        }
        let mut pass = encoder.begin_compute_pass(&wgpu::ComputePassDescriptor {
            label: Some(self.pass_label),
            timestamp_writes,
        });
        pass.set_pipeline(&self.pipeline);
        pass.set_bind_group(0, field, &[]);
        pass.set_bind_group(1, &self.output_group, &[]);
        let [x, y, z] = self.groups;
        pass.dispatch_workgroups(x, y, z);
    }

    fn copy_to(&self, encoder: &mut wgpu::CommandEncoder, target: &wgpu::Buffer, offset: u64) {
        encoder.copy_buffer_to_buffer(&self.output, 0, target, offset, self.output.size());
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn encode_copy(&self, encoder: &mut wgpu::CommandEncoder) {
        self.copy_to(encoder, &self.readback, 0);
    }

    #[cfg(not(target_arch = "wasm32"))]
    async fn read<T: bytemuck::Pod>(&self, gpu: &Gpu) -> Result<Vec<T>, String> {
        gpu.map_bytes(&self.readback)
            .await
            .map(|bytes| decode(&bytes))
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn available(&self) -> bool {
        self.readback.available()
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn stage_sample(&self, encoder: &mut wgpu::CommandEncoder) {
        self.copy_to(encoder, &self.readback.buffer, 0);
        self.readback.mark_submitted();
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn read<T: bytemuck::Pod>(
        &self,
    ) -> Result<impl Future<Output = Result<Vec<T>, String>> + use<T>, &'static str> {
        let read = self.readback.read()?;
        Ok(async move { read.await.map(|bytes| decode(&bytes)) })
    }
}

#[cfg(target_arch = "wasm32")]
struct ProfileReadback {
    buffer: wgpu::Buffer,
    state: Rc<Cell<ReadbackState>>,
}

#[cfg(target_arch = "wasm32")]
impl ProfileReadback {
    fn new(device: &wgpu::Device, label: &str, bytes: u64) -> Self {
        Self {
            buffer: gpu::buffer(
                device,
                label,
                bytes,
                wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            ),
            state: Rc::new(Cell::new(ReadbackState::Idle)),
        }
    }

    fn available(&self) -> bool {
        self.state.get() == ReadbackState::Idle
    }

    fn mark_submitted(&self) {
        self.state.set(ReadbackState::Submitted);
    }

    fn read(&self) -> Result<impl Future<Output = Result<Vec<u8>, String>> + use<>, &'static str> {
        if self.state.get() != ReadbackState::Submitted {
            return Err("No new layer profile has been submitted.");
        }
        // The map owns its handle so frame submission can keep borrowing the lab mutably.
        let buffer = self.buffer.clone();
        let state = Rc::clone(&self.state);
        state.set(ReadbackState::Mapping);
        Ok(async move {
            let mapped = gpu::map_readback(&buffer).await;
            state.set(ReadbackState::Idle);
            mapped
        })
    }
}

#[cfg(target_arch = "wasm32")]
pub(crate) struct PairedProfileReadback {
    readback: ProfileReadback,
    count_bytes: u64,
}

#[cfg(target_arch = "wasm32")]
impl PairedProfileReadback {
    pub(crate) fn new(device: &wgpu::Device, counts: &LayerProfile, flow: &LayerProfile) -> Self {
        let count_bytes = counts.output.size();
        Self {
            readback: ProfileReadback::new(
                device,
                "Paired profile readback",
                count_bytes + flow.output.size(),
            ),
            count_bytes,
        }
    }

    pub(crate) fn available(&self) -> bool {
        self.readback.available()
    }

    pub(crate) fn stage_sample(
        &self,
        encoder: &mut wgpu::CommandEncoder,
        counts: &LayerProfile,
        flow: &LayerProfile,
    ) {
        counts.copy_to(encoder, &self.readback.buffer, 0);
        flow.copy_to(encoder, &self.readback.buffer, self.count_bytes);
        self.readback.mark_submitted();
    }

    pub(crate) fn read(
        &self,
    ) -> Result<impl Future<Output = Result<(Vec<u32>, Vec<f32>), String>> + use<>, &'static str>
    {
        let read = self.readback.read()?;
        let count_bytes = self.count_bytes as usize;
        Ok(async move {
            let bytes = read.await?;
            let (counts, flow) = bytes.split_at(count_bytes);
            Ok((decode(counts), decode(flow)))
        })
    }
}

fn decode<T: bytemuck::Pod>(bytes: &[u8]) -> Vec<T> {
    bytes
        .chunks_exact(size_of::<T>())
        .map(bytemuck::pod_read_unaligned)
        .collect()
}

#[cfg(not(target_arch = "wasm32"))]
fn benchmark_field(
    gpu: &Gpu,
    layout: &wgpu::BindGroupLayout,
    model: crate::model::Model,
) -> (wgpu::Buffer, wgpu::BindGroup) {
    let volume = gpu::buffer(
        &gpu.device,
        "Benchmark halite snapshot",
        (model.cell_count() * size_of::<crate::model::Cell>()) as u64,
        wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::STORAGE,
    );
    // The benchmark uses the live view uniform layout.
    let mut params = [0.0f32; 12];
    params[6] = model.size() as f32;
    params[10..12].copy_from_slice(&[model.diffusion(), model.saturation()]);
    let uniforms = gpu::buffer(
        &gpu.device,
        "Attachment benchmark parameters",
        size_of_val(&params) as u64,
        wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::UNIFORM,
    );
    gpu.queue
        .write_buffer(&uniforms, 0, bytemuck::cast_slice(&params));
    let field = gpu.device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Attachment benchmark field"),
        layout,
        entries: &[entry(0, &uniforms), entry(1, &volume)],
    });
    (volume, field)
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn benchmark(
    gpu: &Gpu,
    sizes: &[u32],
    layout: crate::model::SeedLayout,
) -> Result<(), String> {
    use crate::benchmark::GROWN_STEPS;
    use crate::gpu::Timer;
    use crate::model::{DEFAULT_SALT, DEFAULT_TURN, Model, SeedLayout, advance_cpu};

    let input_layout = field_layout(&gpu.device, wgpu::ShaderStages::COMPUTE);
    let timer = Timer::new(gpu);
    let layout_name = match layout {
        SeedLayout::Single => "single halite seed",
        SeedLayout::ClosePair => "nearby halite pair",
        SeedLayout::WidePair => "wide halite pair",
    };
    println!(
        "\nAttachment height reduction · {layout_name} · {DEFAULT_TURN}° · dissolved {DEFAULT_SALT}\n\
         {WARMUPS} warm-ups and {SAMPLES} samples per kernel · times in µs as median [min, max]"
    );
    let mut kernels = KERNELS.to_vec();
    if gpu.device.features().contains(wgpu::Features::SUBGROUP) {
        let adapter = gpu.adapter.get_info();
        println!(
            "Subgroups enabled · adapter reports {}–{} lanes",
            adapter.subgroup_min_size, adapter.subgroup_max_size
        );
        kernels.extend(SUBGROUP_KERNELS);
    } else {
        println!("Subgroup timings unavailable on this device");
    }
    for &size in sizes {
        let model = Model::new(size, DEFAULT_TURN)?;
        let mut cells = model.seed_layout(DEFAULT_SALT, layout)?;
        let mut scratch = cells.clone();
        let (volume, field) = benchmark_field(gpu, &input_layout, model);
        let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let reductions: Vec<_> = kernels
            .iter()
            .map(|&(kind, _)| LayerProfile::new(&gpu.device, &input_layout, size, kind))
            .collect();
        if let Some(error) = scope.pop().await {
            return Err(format!(
                "An attachment reduction could not compile. {error}"
            ));
        }

        let subgroup_reductions = &reductions[KERNELS.len()..];
        if !subgroup_reductions.is_empty() {
            verify_subgroup_counts(
                gpu,
                &field,
                &volume,
                subgroup_reductions,
                &mut scratch,
                size,
            )
            .await?;
        }

        for (stage, steps) in [("Fresh", 0), ("Pre-grown", GROWN_STEPS)] {
            advance_cpu(model, &mut cells, &mut scratch, steps);
            let (expected, skipped) = model.attachment_profile(&cells);
            gpu.queue
                .write_buffer(&volume, 0, bytemuck::cast_slice(&cells));
            gpu.queue.submit([]);
            gpu.finish().await?;
            let mut samples: Vec<_> = kernels
                .iter()
                .map(|_| Vec::with_capacity(SAMPLES))
                .collect();
            for round in 0..WARMUPS + SAMPLES {
                // Rotate the order while profiling the same immutable snapshot.
                for offset in 0..kernels.len() {
                    let index = (round + offset) % kernels.len();
                    let profile = &reductions[index];
                    let (counts, sample) = measure(gpu, &field, profile, timer.as_ref()).await?;
                    if let Some(layer) = expected
                        .iter()
                        .zip(&counts)
                        .position(|(cpu, gpu)| cpu != gpu)
                    {
                        return Err(format!(
                            "{size}³ {stage}, {} layer {layer}: GPU {}, scalar {}",
                            kernels[index].1, counts[layer], expected[layer]
                        ));
                    }
                    if round >= WARMUPS {
                        samples[index].push(sample);
                    }
                }
            }
            println!(
                "\n{size}³ · {stage} at step {steps} · {} exact layer counts · {} eligible · {} B readback",
                expected.len(),
                expected.iter().sum::<u32>(),
                size * size_of::<u32>() as u32
            );
            println!(
                "  Scalar capacity and support gate · {skipped} / {} voxels ({:.2}%) skip diffusion",
                cells.len(),
                100.0 * skipped as f64 / cells.len() as f64
            );
            for ((_, label), samples) in kernels.iter().zip(samples) {
                println!(
                    "  {label:<19} GPU pass {:<23} dispatch wall {:<26} readback {}",
                    summary(samples.iter().filter_map(|sample| sample.pass_us)),
                    summary(samples.iter().map(|sample| sample.dispatch_us)),
                    summary(samples.iter().map(|sample| sample.readback_us))
                );
            }
        }
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
const KERNELS: [(Reduction, &str); 12] = [
    (
        Reduction::Tiled(32, ProfileDiffusion::AllCells),
        "Tiled (32)",
    ),
    (
        Reduction::Tiled(64, ProfileDiffusion::AllCells),
        "Tiled (64)",
    ),
    (
        Reduction::Rectangular {
            tile: [32, 2],
            cache_neighbors: false,
        },
        "Rect (32x2)",
    ),
    (
        Reduction::Rectangular {
            tile: [32, 2],
            cache_neighbors: true,
        },
        "Cached (32x2)",
    ),
    (
        Reduction::Rectangular {
            tile: [16, 4],
            cache_neighbors: false,
        },
        "Rect (16x4)",
    ),
    (
        Reduction::Rectangular {
            tile: [16, 4],
            cache_neighbors: true,
        },
        "Cached (16x4)",
    ),
    (
        Reduction::Rectangular {
            tile: [8, 8],
            cache_neighbors: false,
        },
        "Rect (8x8)",
    ),
    (
        Reduction::Tiled(128, ProfileDiffusion::AllCells),
        "Tiled (128)",
    ),
    (
        Reduction::Tiled(256, ProfileDiffusion::AllCells),
        "Tiled (256)",
    ),
    (
        Reduction::Tiled(64, ProfileDiffusion::CheckSupport),
        "Tiled gated (64)",
    ),
    (
        Reduction::Tiled(64, ProfileDiffusion::DeferDissolvedLoads),
        "Tiled staged (64)",
    ),
    (Reduction::ByLayer, "One layer (256)"),
];

#[cfg(not(target_arch = "wasm32"))]
const SUBGROUP_KERNELS: [(Reduction, &str); 2] = [
    (
        Reduction::Subgroups {
            tile: [32, 2],
            merge_in_workgroup: true,
        },
        "Subgroup tile",
    ),
    (
        Reduction::Subgroups {
            tile: [32, 2],
            merge_in_workgroup: false,
        },
        "Subgroup direct",
    ),
];

#[cfg(not(target_arch = "wasm32"))]
async fn verify_subgroup_counts(
    gpu: &Gpu,
    field: &wgpu::BindGroup,
    volume: &wgpu::Buffer,
    profiles: &[LayerProfile],
    scratch: &mut [crate::model::Cell],
    size: u32,
) -> Result<(), String> {
    use crate::model::Cell;

    // Every valid lane contributes in the first case. The second checks that counters clear.
    for (solid, expected) in [(0.5, size * size), (0.0, 0)] {
        scratch.fill(Cell {
            dissolved: 0.64,
            solid,
        });
        gpu.queue
            .write_buffer(volume, 0, bytemuck::cast_slice(scratch));
        for ((_, label), profile) in SUBGROUP_KERNELS.iter().zip(profiles) {
            let (counts, _) = measure(gpu, field, profile, None).await?;
            if let Some(layer) = counts.iter().position(|&count| count != expected) {
                return Err(format!(
                    "{size}³ {label} uniform layer {layer}: GPU {}, expected {expected}",
                    counts[layer]
                ));
            }
        }
    }
    println!("{size}³ · subgroup fixtures matched fully eligible and inactive layers");
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
struct Sample {
    pass_us: Option<f64>,
    dispatch_us: f64,
    readback_us: f64,
}

#[cfg(not(target_arch = "wasm32"))]
async fn measure(
    gpu: &Gpu,
    field: &wgpu::BindGroup,
    profile: &LayerProfile,
    timer: Option<&gpu::Timer>,
) -> Result<(Vec<u32>, Sample), String> {
    use web_time::Instant;

    let mut encoder = gpu.encoder("Benchmark attachment dispatch");
    profile.encode(&mut encoder, field, timer.map(gpu::Timer::writes));
    let dispatch = encoder.finish();
    let start = Instant::now();
    gpu.queue.submit([dispatch]);
    gpu.finish().await?;
    let dispatch_us = start.elapsed().as_secs_f64() * 1e6;

    let mut encoder = gpu.encoder("Benchmark attachment readback");
    profile.encode_copy(&mut encoder);
    let copy = encoder.finish();
    let start = Instant::now();
    gpu.queue.submit([copy]);
    let counts = profile.read(gpu).await?;
    let readback_us = start.elapsed().as_secs_f64() * 1e6;

    let pass_us = match timer {
        Some(timer) => timer.read_ms(gpu).await?.map(|time| time * 1e3),
        None => None,
    };
    Ok((
        counts,
        Sample {
            pass_us,
            dispatch_us,
            readback_us,
        },
    ))
}

#[cfg(not(target_arch = "wasm32"))]
fn summary(times: impl Iterator<Item = f64>) -> String {
    let mut times: Vec<_> = times.collect();
    if times.is_empty() {
        return "unavailable".into();
    }
    times.sort_by(f64::total_cmp);
    let mid = times.len() / 2;
    let median = (times[mid] + times[(times.len() - 1) / 2]) / 2.0;
    format!(
        "{median:.2} [{:.2}, {:.2}]",
        times[0],
        times[times.len() - 1]
    )
}
