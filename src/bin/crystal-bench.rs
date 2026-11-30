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
            "Usage: crystal-bench [--check | --competition | [--tune] [GRID_SIZE ...]]\nGrid sizes must be in {}..={}. Default: 33 64 96 128, plus 160 for --tune.",
            model::MIN_SIZE,
            model::MAX_SIZE
        );
        return Ok(());
    }
    let check = args.as_slice() == ["--check"];
    let competition = args.as_slice() == ["--competition"];
    let tuning = args.first().is_some_and(|arg| arg == "--tune");
    let grid_args = if tuning { &args[1..] } else { &args };
    let grids = if check || competition || grid_args.is_empty() {
        if tuning {
            vec![33, 64, 96, 128, 160]
        } else {
            vec![33, 64, 96, 128]
        }
    } else {
        grid_args
            .iter()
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
    if competition {
        return run_competition(&gpu).await;
    }
    if check {
        for (size, angle, steps) in [(12, 0.0, 1), (17, 33.0, 13), (32, 45.0, 50), (33, 18.0, 81)] {
            let (direct, tiled, drift) = benchmark::verify(&gpu, size, angle, steps).await?;
            println!(
                "{size}³ / {angle}° / {steps} steps: direct {direct:.3e}, tiled {tiled:.3e}, salt drift {drift:.3e}"
            );
        }
        return Ok(());
    }
    if tuning {
        return run_tuning(&gpu, &grids).await;
    }
    println!(
        "{} steps · median of {} samples · one warm-up per path",
        benchmark::STEPS,
        benchmark::SAMPLES
    );
    println!(
        "Direct workgroup {} · tiled workgroup {}",
        gpu.direct.workgroup_label(),
        gpu.tiled.workgroup_label()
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

#[cfg(not(target_arch = "wasm32"))]
async fn run_competition(gpu: &pattern_engine::gpu::Gpu) -> Result<(), String> {
    use pattern_engine::{
        benchmark::FIELD_TOLERANCE,
        competition,
        gpu::Field,
        model::{Cell, DEFAULT_SALT, DEFAULT_TURN, Model, SeedLayout, advance_cpu, max_difference},
    };

    let model = Model::new(64, DEFAULT_TURN)?;
    println!(
        "64³ · {} steps · left-half solid salt gained",
        competition::STEPS
    );
    let mut scratch = vec![Cell::default(); model.cell_count()];
    let mut field = Field::new(gpu, model);
    for (layout, label) in [
        (SeedLayout::ClosePair, "Nearby pair"),
        (SeedLayout::WidePair, "Wide pair"),
    ] {
        let mut gains = [0.0; 2];
        let mut field_error: f32 = 0.0;
        let mut salt_drift: f64 = 0.0;
        for (index, initial) in competition::initial_fields(model, DEFAULT_SALT, layout)?
            .into_iter()
            .enumerate()
        {
            let mut reference = initial.clone();
            advance_cpu(model, &mut reference, &mut scratch, competition::STEPS);
            let trial = competition::measure(model, &initial, &reference)?;
            gains[index] = trial.solid_gain;
            salt_drift = salt_drift.max(trial.salt_drift.abs());
            for kernel in [&gpu.direct, &gpu.tiled] {
                let output =
                    competition::evolve_gpu(gpu, &mut field, kernel, model, &initial).await?;
                field_error = field_error.max(max_difference(&reference, &output));
                let trial = competition::measure(model, &initial, &output)?;
                salt_drift = salt_drift.max(trial.salt_drift.abs());
            }
        }
        if field_error > FIELD_TOLERANCE {
            return Err(format!("{label} CPU–GPU field validation failed."));
        }
        let change = 100.0 * (gains[1] / gains[0] - 1.0);
        println!(
            "{label:12} isolated {:.3} · paired {:.3} · change {change:+.2}% · field error {field_error:.2e} · salt drift {salt_drift:.2e}",
            gains[0], gains[1]
        );
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_tuning(gpu: &pattern_engine::gpu::Gpu, grids: &[u32]) -> Result<(), String> {
    use pattern_engine::{
        benchmark,
        gpu::{BASE_WORKGROUP, Kernel},
    };

    let shapes = [
        BASE_WORKGROUP,
        [16, 4, 2],
        [32, 2, 2],
        [8, 8, 4],
        [16, 4, 4],
    ];
    let mut variants = Vec::new();
    for kind in [
        Kernel::Direct,
        Kernel::Tiled,
        Kernel::TiledStriped,
        Kernel::TiledBox,
    ] {
        for shape in shapes {
            variants.push(gpu.compile_variant(kind, shape).await?);
        }
    }
    let kernels: Vec<_> = variants.iter().collect();
    println!(
        "{} steps per sample · {} timed samples per variant · one warm-up",
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES
    );
    println!("Reads per voxel are explicit requests in a full workgroup, before caches.");
    for &grid in grids {
        let results = benchmark::tune(gpu, grid, &kernels).await?;
        println!(
            "\n{grid}³ · {} voxel updates per sample",
            u64::from(grid).pow(3) * u64::from(benchmark::STEPS)
        );
        println!(
            "{:<24} {:>6}   {:>24}   {:>24}   {:>8}   {:>10}",
            "Kernel and workgroup",
            "Reads",
            "Wall ms [range]",
            "GPU pass ms [range]",
            "Error",
            "Salt drift"
        );
        for (kernel, sample) in kernels.iter().zip(results) {
            let label = kernel.label();
            let wall = format!(
                "{:.3} [{:.3}–{:.3}]",
                sample.median_ms, sample.span_ms.0, sample.span_ms.1
            );
            let pass = match (sample.gpu_ms, sample.gpu_span_ms) {
                (Some(ms), Some((min, max))) => format!("{ms:.3} [{min:.3}–{max:.3}]"),
                _ => "—".into(),
            };
            println!(
                "{label:<24} {:>6.2}   {wall:>24}   {pass:>24}   {:>8.2e}   {:>10.2e}",
                kernel.reads_per_cell(),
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
