use web_time::Instant;

use super::fused::FusedProfile;
use super::{LayerProfile, Reduction, SAMPLES, WARMUPS, benchmark_field, field_layout, summary};
use crate::{
    benchmark::GROWN_STEPS,
    gpu::{Gpu, Timer},
    model::{Cell, DEFAULT_SALT, DEFAULT_TURN, Model, SeedLayout, advance_cpu},
};

#[derive(Clone, Copy, Default)]
struct Interface {
    flow: f64,
    absolute_flow: f64,
}

fn scalar_profile(model: Model, cells: &[Cell]) -> Vec<Interface> {
    let size = model.size() as usize;
    let mut interfaces = vec![Interface::default(); size + 1];
    for slab in cells.chunks_exact(size * size) {
        for (plane, rows) in slab.windows(2 * size).step_by(size).enumerate() {
            let (lower, upper) = rows.split_at(size);
            for (a, b) in lower.iter().zip(upper) {
                let mobility = 1.0 - f64::from(a.solid.max(b.solid));
                let flux = f64::from(model.diffusion())
                    * mobility
                    * (f64::from(a.dissolved) - f64::from(b.dissolved));
                interfaces[plane + 1].flow += flux;
                interfaces[plane + 1].absolute_flow += flux.abs();
            }
        }
    }
    interfaces
}

fn verify(expected: &[Interface], measured: &[f32]) -> Result<f64, String> {
    if expected.len() != measured.len() {
        return Err(format!(
            "Transport returned {} interfaces; scalar returned {}",
            measured.len(),
            expected.len()
        ));
    }
    let mut max_error: f64 = 0.0;
    for (plane, (&value, target)) in measured.iter().zip(expected).enumerate() {
        let error = (f64::from(value) - target.flow).abs();
        // Bound rounding by total exchange, including planes with cancellation.
        let tolerance = if target.absolute_flow == 0.0 {
            0.0
        } else {
            (2e-6 * target.absolute_flow).max(1e-7)
        };
        if !error.is_finite() || error > tolerance {
            return Err(format!(
                "Interface {plane}: GPU {value}, scalar {:.9e}; tolerance {tolerance:.2e}",
                target.flow
            ));
        }
        max_error = max_error.max(error);
    }
    Ok(max_error)
}

#[derive(Clone, Copy)]
enum ProfileRun<'a> {
    Separate {
        counts: Option<&'a LayerProfile>,
        flow: Option<&'a LayerProfile>,
        copies_last: bool,
    },
    Fused(&'a FusedProfile),
}

fn timestamps(
    timer: Option<&Timer>,
    first: bool,
    last: bool,
) -> Option<wgpu::ComputePassTimestampWrites<'_>> {
    timer.map(|timer| {
        let mut writes = timer.writes();
        if !first {
            writes.beginning_of_pass_write_index = None;
        }
        if !last {
            writes.end_of_pass_write_index = None;
        }
        writes
    })
}

fn verify_counts(expected: &[u32], actual: &[u32]) -> Result<(), String> {
    if expected.len() != actual.len() {
        return Err(format!(
            "Attachment returned {} layers; scalar returned {}",
            actual.len(),
            expected.len()
        ));
    }
    for (layer, (&gpu, &scalar)) in actual.iter().zip(expected).enumerate() {
        if gpu != scalar {
            return Err(format!("Layer {layer}: GPU count {gpu}, scalar {scalar}"));
        }
    }
    Ok(())
}

impl ProfileRun<'_> {
    fn encode(
        self,
        encoder: &mut wgpu::CommandEncoder,
        field: &wgpu::BindGroup,
        timer: Option<&Timer>,
    ) {
        match self {
            Self::Separate {
                counts,
                flow,
                copies_last,
            } => {
                if let Some(profile) = counts {
                    profile.encode(encoder, field, timestamps(timer, true, flow.is_none()));
                    if !copies_last {
                        profile.encode_copy(encoder);
                    }
                }
                if let Some(profile) = flow {
                    profile.encode(encoder, field, timestamps(timer, counts.is_none(), true));
                }
                if copies_last && let Some(profile) = counts {
                    profile.encode_copy(encoder);
                }
                if let Some(profile) = flow {
                    profile.encode_copy(encoder);
                }
            }
            Self::Fused(profile) => profile.encode(
                encoder,
                field,
                [
                    timestamps(timer, true, false),
                    timestamps(timer, false, true),
                ],
            ),
        }
    }

    async fn validate(
        self,
        gpu: &Gpu,
        expected_counts: &[u32],
        expected_flow: &[Interface],
    ) -> Result<Option<f64>, String> {
        match self {
            Self::Separate { counts, flow, .. } => {
                if let Some(profile) = counts {
                    verify_counts(expected_counts, &profile.read(gpu).await?)?;
                }
                match flow {
                    Some(profile) => verify(expected_flow, &profile.read(gpu).await?).map(Some),
                    None => Ok(None),
                }
            }
            Self::Fused(profile) => {
                let (counts, flow) = profile.read(gpu).await?;
                verify_counts(expected_counts, &counts)?;
                verify(expected_flow, &flow).map(Some)
            }
        }
    }

    fn bytes(self, size: u32) -> u32 {
        let words = match self {
            Self::Separate { counts, flow, .. } => {
                u32::from(counts.is_some()) * size + u32::from(flow.is_some()) * (size + 1)
            }
            Self::Fused(_) => 2 * size + 1,
        };
        words * 4
    }
}

pub async fn benchmark_transport(
    gpu: &Gpu,
    sizes: &[u32],
    layout: SeedLayout,
) -> Result<(), String> {
    let input_layout = field_layout(&gpu.device, wgpu::ShaderStages::COMPUTE);
    let timer = Timer::new(gpu);
    println!(
        "\nHorizontal transport · {layout:?} · {DEFAULT_TURN}° · dissolved {DEFAULT_SALT}\n\
         {WARMUPS} warm-ups and {SAMPLES} samples per configuration · µs as median [min, max]"
    );
    for &size in sizes {
        let model = Model::new(size, DEFAULT_TURN)?;
        let mut cells = model.seed_layout(DEFAULT_SALT, layout)?;
        let mut scratch = cells.clone();
        let (volume, field) = benchmark_field(gpu, &input_layout, model);
        let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
        let counts = LayerProfile::new(
            &gpu.device,
            &input_layout,
            size,
            Reduction::Rectangular {
                tile: [32, 2],
                cache_neighbors: false,
            },
        );
        let transport = LayerProfile::new(&gpu.device, &input_layout, size, Reduction::Transport);
        let fused = FusedProfile::new(&gpu.device, &input_layout, size);
        if let Some(error) = scope.pop().await {
            return Err(format!("A layer profile could not compile. {error}"));
        }
        let flow_only = (
            "Transport",
            ProfileRun::Separate {
                counts: None,
                flow: Some(&transport),
                copies_last: false,
            },
        );
        let fused_tiles = ("Fused tiles", ProfileRun::Fused(&fused));
        let paths = [
            (
                "Attachment count",
                ProfileRun::Separate {
                    counts: Some(&counts),
                    flow: None,
                    copies_last: false,
                },
            ),
            flow_only,
            (
                "Both",
                ProfileRun::Separate {
                    counts: Some(&counts),
                    flow: Some(&transport),
                    copies_last: false,
                },
            ),
            (
                "Both, copies last",
                ProfileRun::Separate {
                    counts: Some(&counts),
                    flow: Some(&transport),
                    copies_last: true,
                },
            ),
            fused_tiles,
        ];
        verify_fixtures(
            gpu,
            model,
            &volume,
            &field,
            [flow_only, fused_tiles],
            &mut scratch,
        )
        .await?;
        for (stage, steps) in [("Fresh", 0), ("Pre-grown", GROWN_STEPS)] {
            advance_cpu(model, &mut cells, &mut scratch, steps);
            let expected_flow = scalar_profile(model, &cells);
            let (expected_counts, _) = model.attachment_profile(&cells);
            gpu.queue
                .write_buffer(&volume, 0, bytemuck::cast_slice(&cells));
            gpu.queue.submit([]);
            gpu.finish().await?;
            let mut samples = paths.map(|_| Vec::with_capacity(SAMPLES));
            let mut max_errors = paths.map(|_| None::<f64>);
            for round in 0..WARMUPS + SAMPLES {
                for offset in 0..paths.len() {
                    let index = (round + offset) % paths.len();
                    let (label, run) = paths[index];
                    let mut encoder = gpu.encoder("Benchmark layer profiles");
                    run.encode(&mut encoder, &field, timer.as_ref());
                    let commands = encoder.finish();
                    let start = Instant::now();
                    gpu.queue.submit([commands]);
                    gpu.finish().await?;
                    let wall_us = start.elapsed().as_secs_f64() * 1e6;
                    let error = run
                        .validate(gpu, &expected_counts, &expected_flow)
                        .await
                        .map_err(|error| format!("{size}³ {stage} {label}: {error}"))?;
                    if let Some(error) = error {
                        max_errors[index] = Some(max_errors[index].unwrap_or(0.0).max(error));
                    }
                    let gpu_us = match &timer {
                        Some(timer) => timer.read_ms(gpu).await?.map(|ms| 1e3 * ms),
                        None => None,
                    };
                    if round >= WARMUPS {
                        samples[index].push((gpu_us, wall_us));
                    }
                }
            }
            println!(
                "\n{size}³ · {stage} at step {steps} · {} interfaces · both walls exactly zero",
                expected_flow.len()
            );
            for (((label, run), samples), error) in paths.into_iter().zip(samples).zip(max_errors) {
                let bytes = run.bytes(size);
                let accuracy = error.map_or_else(String::new, |error| {
                    format!(" · max flow error {error:.3e}")
                });
                println!(
                    "  {label:<17} GPU span {:<25} submit/complete {:<26} {bytes} B copied{accuracy}",
                    summary(samples.iter().filter_map(|(gpu_us, _)| *gpu_us)),
                    summary(samples.iter().map(|(_, wall_us)| *wall_us))
                );
            }
        }
    }
    Ok(())
}

async fn verify_fixtures(
    gpu: &Gpu,
    model: Model,
    volume: &wgpu::Buffer,
    field: &wgpu::BindGroup,
    runs: [(&str, ProfileRun<'_>); 2],
    cells: &mut [Cell],
) -> Result<(), String> {
    let size = model.size() as usize;
    let interface = size / 2;
    for (label, supply, contrast, cancelling) in [
        ("upward", 0.5, 0.25, false),
        ("downward", 0.5, -0.25, false),
        ("cancelling", 0.5, 0.25, true),
        ("inactive", model.saturation(), 0.0, false),
    ] {
        for (i, cell) in cells.iter_mut().enumerate() {
            let x = i % size;
            let lower = (i / size) % size < interface;
            let column = if cancelling { x / 2 } else { x };
            let blocked = column % 7 == 0 || (cancelling && size % 2 != 0 && x == size - 1);
            let exchange = if cancelling && x % 2 != 0 {
                -contrast
            } else {
                contrast
            };
            *cell = Cell {
                dissolved: if lower {
                    supply + exchange
                } else {
                    supply - exchange
                },
                solid: if blocked { 1.0 } else { 0.5 },
            };
        }
        let expected_flow = scalar_profile(model, cells);
        let (expected_counts, _) = model.attachment_profile(cells);
        let open_columns = (size - size.div_ceil(7)) * size;
        let expected = if cancelling {
            0.0
        } else {
            f64::from(model.diffusion()) * f64::from(contrast) * open_columns as f64
        };
        if (expected_flow[interface].flow - expected).abs() > expected.abs() * 1e-12
            || (cancelling && expected_flow[interface].absolute_flow == 0.0)
            || (label == "inactive" && expected_counts.iter().any(|&count| count != 0))
        {
            return Err(format!(
                "{size}³ {label} fixture has the wrong scalar result"
            ));
        }
        gpu.queue
            .write_buffer(volume, 0, bytemuck::cast_slice(cells));
        for (path, run) in runs {
            let mut encoder = gpu.encoder("Verify layer transport");
            run.encode(&mut encoder, field, None);
            gpu.queue.submit([encoder.finish()]);
            let error = run
                .validate(gpu, &expected_counts, &expected_flow)
                .await
                .map_err(|error| format!("{size}³ {label} fixture, {path}: {error}"))?;
            if let Some(error) = error {
                println!("{size}³ · {label} fixture · {path} · max error {error:.3e}");
            }
        }
    }
    Ok(())
}
