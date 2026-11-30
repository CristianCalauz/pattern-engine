use web_time::Instant;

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
        if let Some(error) = scope.pop().await {
            return Err(format!("A layer profile could not compile. {error}"));
        }
        verify_fixtures(gpu, model, &volume, &field, &transport, &mut scratch).await?;

        let paths = [
            ("Attachment count", Some(&counts), None),
            ("Transport", None, Some(&transport)),
            ("Both", Some(&counts), Some(&transport)),
        ];
        for (stage, steps) in [("Fresh", 0), ("Pre-grown", GROWN_STEPS)] {
            advance_cpu(model, &mut cells, &mut scratch, steps);
            let expected_flow = scalar_profile(model, &cells);
            let (expected_counts, _) = model.attachment_profile(&cells);
            gpu.queue
                .write_buffer(&volume, 0, bytemuck::cast_slice(&cells));
            gpu.queue.submit([]);
            gpu.finish().await?;
            let mut samples: [Vec<_>; 3] = std::array::from_fn(|_| Vec::with_capacity(SAMPLES));
            let mut max_error: f64 = 0.0;
            for round in 0..WARMUPS + SAMPLES {
                for offset in 0..paths.len() {
                    let index = (round + offset) % paths.len();
                    let (label, count, flow) = paths[index];
                    let mut encoder = gpu.encoder("Benchmark layer profiles");
                    if let Some(profile) = count {
                        let stamps = timer.as_ref().map(|timer| {
                            let mut writes = timer.writes();
                            if flow.is_some() {
                                writes.end_of_pass_write_index = None;
                            }
                            writes
                        });
                        profile.encode(&mut encoder, &field, stamps);
                        profile.encode_copy(&mut encoder);
                    }
                    if let Some(profile) = flow {
                        let stamps = timer.as_ref().map(|timer| {
                            let mut writes = timer.writes();
                            if count.is_some() {
                                writes.beginning_of_pass_write_index = None;
                            }
                            writes
                        });
                        profile.encode(&mut encoder, &field, stamps);
                        profile.encode_copy(&mut encoder);
                    }
                    let commands = encoder.finish();
                    let start = Instant::now();
                    gpu.queue.submit([commands]);
                    gpu.finish().await?;
                    let wall_us = start.elapsed().as_secs_f64() * 1e6;
                    if let Some(profile) = count {
                        if profile.read::<u32>(gpu).await? != expected_counts {
                            return Err(format!("{size}³ {stage} {label}: layer counts differ"));
                        }
                    }
                    if let Some(profile) = flow {
                        let error = verify(&expected_flow, &profile.read(gpu).await?)
                            .map_err(|error| format!("{size}³ {stage} {label}: {error}"))?;
                        max_error = max_error.max(error);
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
                "\n{size}³ · {stage} at step {steps} · {} interfaces · both walls exactly zero · max error {max_error:.3e}",
                expected_flow.len()
            );
            for ((label, count, flow), samples) in paths.iter().zip(samples) {
                let bytes = 4
                    * (u32::from(count.is_some()) * size + u32::from(flow.is_some()) * (size + 1));
                println!(
                    "  {label:<17} GPU span {:<25} submit/complete {:<26} {bytes} B copied",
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
    transport: &LayerProfile,
    cells: &mut [Cell],
) -> Result<(), String> {
    let size = model.size() as usize;
    let interface = size / 2;
    for (label, contrast) in [("upward", 0.25), ("downward", -0.25), ("uniform", 0.0)] {
        for (i, cell) in cells.iter_mut().enumerate() {
            let lower = (i / size) % size < interface;
            *cell = Cell {
                dissolved: if lower {
                    0.5 + contrast
                } else {
                    0.5 - contrast
                },
                solid: if i % size % 7 == 0 { 1.0 } else { 0.5 },
            };
        }
        gpu.queue
            .write_buffer(volume, 0, bytemuck::cast_slice(cells));
        let mut encoder = gpu.encoder("Verify layer transport");
        transport.encode(&mut encoder, field, None);
        transport.encode_copy(&mut encoder);
        gpu.queue.submit([encoder.finish()]);
        let actual = transport.read::<f32>(gpu).await?;
        let error = verify(&scalar_profile(model, cells), &actual)
            .map_err(|error| format!("{size}³ {label} fixture: {error}"))?;
        let open_columns = (size - size.div_ceil(7)) * size;
        let expected = f64::from(model.diffusion()) * contrast as f64 * open_columns as f64;
        if (f64::from(actual[interface]) - expected).abs() > (expected.abs() * 2e-6) {
            return Err(format!(
                "{size}³ {label} fixture has the wrong interface total"
            ));
        }
        println!("{size}³ · {label} fixture · max error {error:.3e}");
    }
    Ok(())
}
