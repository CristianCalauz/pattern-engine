#[cfg(not(target_arch = "wasm32"))]
fn main() -> std::process::ExitCode {
    if let Err(error) = pollster::block_on(run()) {
        eprintln!("{error}");
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}

#[cfg(target_arch = "wasm32")]
fn main() {}

#[cfg(not(target_arch = "wasm32"))]
async fn run() -> Result<(), String> {
    use pattern_engine::{benchmark, gpu, model};

    let args: Vec<_> = std::env::args().skip(1).collect();
    if args.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!(
            "Usage: crystal-bench [--check | GRID_SIZE ...]\nGrid sizes must be in {}..={}. Default: 33 64 96 128.",
            model::MIN_SIZE,
            model::MAX_SIZE
        );
        return Ok(());
    }
    let check = args.as_slice() == ["--check"];
    let grids = if check || args.is_empty() {
        vec![33, 64, 96, 128]
    } else {
        args.iter()
            .map(|arg| {
                let n = arg
                    .parse::<u32>()
                    .map_err(|_| format!("Unknown grid size {arg}. Use --help."))?;
                model::Model::new(n, model::DEFAULT_TURN)?;
                Ok::<_, String>(n)
            })
            .collect::<Result<Vec<_>, _>>()?
    };
    let host = gpu::instance();
    let gpu = gpu::Gpu::open(&host, None).await?;
    let adapter = gpu.adapter.get_info();
    println!(
        "{}\nDriver {} {}",
        gpu.label(),
        adapter.driver,
        adapter.driver_info
    );
    if check {
        for (size, angle, steps) in [(12, 0.0, 1), (17, 33.0, 13), (32, 45.0, 50), (33, 18.0, 81)] {
            let (direct, tiled, drift) = benchmark::verify(&gpu, size, angle, steps).await?;
            println!(
                "{size}³ / {angle}° / {steps} steps: direct {direct:.3e}, tiled {tiled:.3e}, salt drift {drift:.3e}"
            );
        }
        return Ok(());
    }
    println!(
        "{} steps · median of {} samples · one warm-up per path",
        benchmark::STEPS,
        benchmark::SAMPLES
    );
    for grid in grids {
        let results = benchmark::run(&gpu, grid).await?;
        println!(
            "\n{}³ · {} voxel updates per sample",
            results.size,
            u64::from(grid).pow(3) * u64::from(benchmark::STEPS)
        );
        for (label, sample) in [
            ("CPU scalar", results.cpu),
            ("GPU direct", results.direct),
            ("GPU tiled", results.tiled),
        ] {
            let pass = sample
                .gpu_ms
                .map(|ms| format!("{ms:.3} ms"))
                .unwrap_or_else(|| "—".into());
            println!(
                "{label:10} {:>8.3} ms [{:.3}–{:.3}] · pass {:>10} · error {:.2e} · salt drift {:.2e}",
                sample.median_ms,
                sample.span_ms.0,
                sample.span_ms.1,
                pass,
                sample.max_error,
                sample.mass_drift
            );
            if !sample.valid() {
                return Err(format!(
                    "Numerical validation failed for {label} at {grid}³."
                ));
            }
        }
    }
    Ok(())
}
