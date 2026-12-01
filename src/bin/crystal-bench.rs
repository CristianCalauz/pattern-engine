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
    use pattern_engine::{attachment_profile, benchmark, chamber, gpu, mixed, model};

    let arguments: Vec<_> = std::env::args().skip(1).collect();
    if arguments.iter().any(|arg| arg == "--help" || arg == "-h") {
        println!(
            "Usage: crystal-bench [--calcite | --fluorite] [--check | --competition | [--tune] [GRID_SIZE ...]]\n       crystal-bench --beryl [--check | [--tune] [GRID_SIZE ...]]\n       crystal-bench --mixed [--check | --competition | --trace | [--tune [--grown]] [GRID_SIZE ...]]\n       crystal-bench --halite-beryl [--check | --competition | [--tune [--grown]] [GRID_SIZE ...]]\n       crystal-bench --halite-beryl --boundary [GRID_SIZE ...]\n       crystal-bench --halite-beryl --dispatch-padding\n       crystal-bench --halite-beryl --direct-boundary [GRID_SIZE ...]\n       crystal-bench --chamber [--check | --competition | --dispatch-padding | [--tune [--grown]] [GRID_SIZE ...]]\n       crystal-bench --chamber --direct-boundary [GRID_SIZE ...]\n       crystal-bench --chamber --startup\n       crystal-bench --chamber --startup-direct [GRID_SIZE ...]\n       crystal-bench --fuse [--check | [--grown] [GRID_SIZE ...]]\n       crystal-bench --attachment-profile [--nearby-pair] [GRID_SIZE ...]\n       crystal-bench --transport-profile [--nearby-pair] [GRID_SIZE ...]\nGrid sizes must be in {}..={}. Default: 33 64 96 128, plus 160 for --tune. With --boundary or --direct-boundary the default is 63 64 65. With --startup-direct, pass grids to prepare the deferred pipelines and benchmark those fields. With --nearby-pair or --transport-profile the default is 64. The default mineral is halite.",
            model::MIN_SIZE,
            model::MAX_SIZE
        );
        println!(
            "       crystal-bench --halite-beryl --fixed-x-slab [--start-step=0|96|120] (104³, default step 96)"
        );
        println!(
            "       crystal-bench --halite-beryl --fixed-x-slab-widths [--start-step=0|96|120] (adds the 40-layer slab)"
        );
        return Ok(());
    }
    let mixed_pair = match arguments.first().map(String::as_str) {
        Some("--mixed") => Some(mixed::MixedPair::HaliteCalcite),
        Some("--halite-beryl") => Some(mixed::MixedPair::HaliteBeryl),
        _ => None,
    };
    let shared = mixed_pair.is_some();
    let three = arguments.first().is_some_and(|arg| arg == "--chamber");
    if arguments == ["--chamber", "--startup"] {
        return run_chamber_startup().await;
    }
    let (mineral, args) = match arguments.first().map(String::as_str) {
        Some("--calcite") => (model::Mineral::Calcite, &arguments[1..]),
        Some("--fluorite") => (model::Mineral::Fluorite, &arguments[1..]),
        Some("--beryl") => (model::Mineral::Beryl, &arguments[1..]),
        _ if shared || three => (model::Mineral::Halite, &arguments[1..]),
        _ => (model::Mineral::Halite, arguments.as_slice()),
    };
    let check = args == ["--check"];
    let trace = mixed_pair == Some(mixed::MixedPair::HaliteCalcite) && args == ["--trace"];
    let competition = args == ["--competition"];
    if competition && mineral == model::Mineral::Beryl {
        return Err("Beryl uses a single seed.".into());
    }
    let halite_beryl = mixed_pair == Some(mixed::MixedPair::HaliteBeryl);
    let x_slab_mode = args.first().map(String::as_str);
    let fixed_x_slab = if halite_beryl
        && matches!(
            x_slab_mode,
            Some("--fixed-x-slab" | "--fixed-x-slab-widths")
        ) {
        let starting_step = match &args[1..] {
                [] => Some(benchmark::GROWN_STEPS),
                [arg] => arg
                    .strip_prefix("--start-step=")
                    .and_then(|step| step.parse::<u32>().ok()),
                _ => None,
            }
            .filter(|step| benchmark::X_SLAB_START_STEPS.contains(step))
            .ok_or("Use --fixed-x-slab or --fixed-x-slab-widths with an optional --start-step=0, 96, or 120.")?;
        Some((starting_step, x_slab_mode == Some("--fixed-x-slab-widths")))
    } else {
        None
    };
    let dispatch_padding = (three || halite_beryl) && args == ["--dispatch-padding"];
    let direct_boundary =
        (three || halite_beryl) && args.first().is_some_and(|arg| arg == "--direct-boundary");
    let mixed_boundary = halite_beryl && args.first().is_some_and(|arg| arg == "--boundary");
    let direct_startup = three && args.first().is_some_and(|arg| arg == "--startup-direct");
    let tuning = args.first().is_some_and(|arg| arg == "--tune");
    let fused = !shared && !three && args.first().is_some_and(|arg| arg == "--fuse");
    let height_profile = args
        .first()
        .is_some_and(|arg| arg == "--attachment-profile");
    let transport_profile = args.first().is_some_and(|arg| arg == "--transport-profile");
    let profile = height_profile || transport_profile;
    let nearby_pair = profile && args.get(1).is_some_and(|arg| arg == "--nearby-pair");
    if profile && (shared || three || mineral != model::Mineral::Halite) {
        return Err("The layer profile benchmarks use halite.".into());
    }
    if fused && !matches!(mineral, model::Mineral::Halite) {
        return Err("The two-step experiment uses halite.".into());
    }
    let fused_check = fused && args == ["--fuse", "--check"];
    let grown =
        (fused || ((shared || three) && tuning)) && args.get(1).is_some_and(|arg| arg == "--grown");
    let prefix = usize::from(
        tuning
            || fused
            || profile
            || dispatch_padding
            || direct_boundary
            || mixed_boundary
            || direct_startup,
    );
    let grid_args = if fixed_x_slab.is_some() {
        &[]
    } else {
        &args[prefix + usize::from(grown || nearby_pair)..]
    };
    let grids = if check || fused_check || trace || competition || grid_args.is_empty() {
        if tuning {
            vec![33, 64, 96, 128, 160]
        } else if direct_boundary || mixed_boundary {
            vec![63, 64, 65]
        } else if direct_startup {
            Vec::new()
        } else if nearby_pair || transport_profile {
            vec![64]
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
                model::Model::for_mineral(n, model::DEFAULT_TURN, mineral)?;
                Ok::<_, String>(n)
            })
            .collect::<Result<Vec<_>, _>>()?
    };
    if (three && direct_boundary) || direct_startup {
        return run_direct_boundary(&grids, direct_startup).await;
    }
    let host = gpu::instance();
    let optional_features = if height_profile {
        wgpu::Features::SUBGROUP
    } else {
        wgpu::Features::empty()
    };
    let gpu = gpu::Gpu::open_with_optional_features(&host, None, optional_features).await?;
    let adapter = gpu.adapter.get_info();
    println!(
        "{}\nDriver {} {}",
        gpu.label(),
        adapter.driver,
        adapter.driver_info
    );
    if three {
        println!("Minerals Halite + Calcite + Fluorite");
    } else if let Some(pair) = mixed_pair {
        println!("Minerals Halite + {}", pair.second().name());
    } else {
        println!("Mineral {}", mineral.name());
    }
    if fused {
        return run_fusion(&gpu, &grids, fused_check, grown).await;
    }
    if profile {
        let layout = if nearby_pair {
            model::SeedLayout::ClosePair
        } else {
            model::SeedLayout::Single
        };
        return if transport_profile {
            attachment_profile::benchmark_transport(&gpu, &grids, layout).await
        } else {
            attachment_profile::benchmark(&gpu, &grids, layout).await
        };
    }
    if tuning {
        if three {
            return run_chamber_tuning(&gpu, &grids, grown).await;
        }
        return run_tuning(&gpu, &grids, mineral, mixed_pair, grown).await;
    }
    if dispatch_padding {
        return run_dispatch_padding(&gpu, mixed_pair).await;
    }
    if mixed_boundary {
        return run_mixed_boundary(&gpu, &grids).await;
    }
    if let Some((starting_step, include_40)) = fixed_x_slab {
        let report = benchmark::measure_mixed_x_slab(&gpu, starting_step, include_40).await?;
        return print_boundary_reports(
            &[benchmark::X_SLAB_EDGE],
            &[report],
            &mixed::DEFAULT_LEVELS,
        );
    }
    if direct_boundary {
        let reports = benchmark::measure_mixed_boundary(&gpu, &grids).await?;
        return print_boundary_reports(&grids, &reports, &mixed::DEFAULT_LEVELS);
    }
    let mixed_kernels = if shared {
        Some(gpu.mixed_kernels().await?)
    } else {
        None
    };
    let chamber_kernels = if three {
        Some(gpu.chamber_kernels().await?)
    } else {
        None
    };
    if competition {
        if let Some(kernels) = chamber_kernels.as_ref().or(mixed_kernels.as_ref()) {
            return run_shared_competition(&gpu, kernels, mixed_pair).await;
        }
        return run_competition(&gpu, mineral).await;
    }
    if trace {
        let kernels = mixed_kernels.as_ref().expect("trace uses the mixed solver");
        let (edge, angle, levels) = mixed::DENSE_CASE;
        println!("{edge}³ · {angle}° · initial dissolved levels {levels:?}");
        for (label, original) in [
            ("Original attachment", true),
            ("Current mixed model", false),
        ] {
            println!("\n{label}");
            let (first, last_error, [halite, calcite]) =
                mixed::trace_dense(&gpu, &kernels[0], original).await?;
            if let Some(first) = first {
                println!(
                    "First difference above {:.1e} at step {} · voxel {:?} · {} · field error {:.3e}",
                    benchmark::FIELD_TOLERANCE,
                    first.step,
                    first.voxel,
                    first.component,
                    first.field_error,
                );
                println!(
                    "One-step CPU replay from the same GPU input had a maximum difference of {:.3e}.",
                    first.same_input_error
                );
            } else {
                println!("All steps stayed within the CPU–GPU field tolerance.");
            }
            println!(
                "After {} steps · field error {last_error:.3e} · halite drift {halite:.3e} · calcite drift {calcite:.3e}",
                mixed::TRACE_STEPS,
            );
        }
        return Ok(());
    }
    if check {
        if let Some(kernels) = &chamber_kernels {
            for (size, angle, steps, levels) in [
                (12, 0.0, 1, chamber::DEFAULT_LEVELS),
                (17, 33.0, 22, [0.64, 0.64, 0.0]),
                (32, 45.0, 63, [0.0, 0.44, 0.85]),
                (33, 27.0, 90, [0.85, 0.0, 0.85]),
                (49, 41.0, 160, [0.90, 0.88, 0.90]),
                (64, 18.0, 120, chamber::DEFAULT_LEVELS),
                (64, 18.0, 160, [0.90; 3]),
                (64, 37.0, 160, [0.86, 0.90, 0.80]),
            ] {
                let ([direct, tiled], [h, c, f]) = chamber::verify(
                    &gpu,
                    chamber::ChamberModel::new(size, angle)?,
                    kernels,
                    levels,
                    steps,
                )
                .await?;
                println!(
                    "{size}³ / {angle}° / {steps} steps · direct {direct:.3e}, tiled {tiled:.3e} · halite drift {h:.3e}, calcite drift {c:.3e}, fluorite drift {f:.3e}"
                );
            }
            return Ok(());
        }
        if let Some((kernels, pair)) = mixed_kernels.as_ref().zip(mixed_pair) {
            let (dense_edge, dense_angle, dense_levels) = mixed::DENSE_CASE;
            let cached = gpu
                .compile_variants(
                    &[
                        (gpu::Kernel::TiledCached, [16, 4, 4]),
                        (gpu::Kernel::TiledConcentrations, [16, 4, 4]),
                    ],
                    Some(gpu::MixedTransport::Original),
                )
                .await?;
            let cached = cached
                .try_into()
                .ok()
                .expect("one pipeline per cache layout");
            for (size, angle, steps, levels) in [
                (12, 0.0, 1, mixed::DEFAULT_LEVELS),
                (17, 33.0, 13, [0.64, 0.0]),
                (32, 45.0, 50, [0.0, 0.90]),
                (33, 18.0, 81, mixed::DEFAULT_LEVELS),
                (dense_edge, dense_angle, mixed::TRACE_STEPS, dense_levels),
                (49, 33.0, 160, [0.90, 0.0]),
                (49, 45.0, 160, [0.90, 0.90]),
                (64, 18.0, 120, mixed::DEFAULT_LEVELS),
                (64, 18.0, 200, [0.90, 0.90]),
            ] {
                let model = mixed::MixedModel::for_pair(size, angle, pair)?;
                let ([direct, tiled], [halite, other]) =
                    mixed::verify(&gpu, model, kernels, levels, steps).await?;
                let ([raw_cache, concentrations], [halite_cache, other_cache]) =
                    mixed::verify(&gpu, model, &cached, levels, steps).await?;
                let halite = halite.max(halite_cache);
                let other = other.max(other_cache);
                println!(
                    "{size}³ / {angle}° / {steps} steps: direct {direct:.3e}, tiled {tiled:.3e}, raw cache {raw_cache:.3e}, concentrations {concentrations:.3e}, halite drift {halite:.3e}, {} drift {other:.3e}",
                    pair.second().name()
                );
            }
            return Ok(());
        }
        let cases = [(12, 0.0, 1), (17, 33.0, 13), (32, 45.0, 50), (33, 18.0, 81)];
        let live_beryl = (mineral == model::Mineral::Beryl).then_some((64, 18.0, 120));
        for (size, angle, steps) in cases.into_iter().chain(live_beryl) {
            let (direct, tiled, drift) =
                benchmark::verify(&gpu, size, angle, steps, mineral).await?;
            println!(
                "{size}³ / {angle}° / {steps} steps: direct {direct:.3e}, tiled {tiled:.3e}, inventory drift {drift:.3e}"
            );
        }
        return Ok(());
    }
    println!(
        "{} steps · median of {} samples · one warm-up per path",
        benchmark::STEPS,
        benchmark::SAMPLES
    );
    let [direct, tiled] = mixed_kernels
        .as_ref()
        .or(chamber_kernels.as_ref())
        .map_or([gpu.direct(), gpu.tiled()], |kernels| {
            [&kernels[0], &kernels[1]]
        });
    println!(
        "Direct workgroup {} · tiled workgroup {}",
        direct.workgroup_label(),
        tiled.workgroup_label()
    );
    for grid in grids {
        let start = benchmark::StartingField::Fresh;
        let results = if let Some(kernels) = &chamber_kernels {
            benchmark::run_chamber(&gpu, grid, kernels.each_ref(), start).await?
        } else if let Some((kernels, pair)) = mixed_kernels.as_ref().zip(mixed_pair) {
            benchmark::run_mixed(&gpu, grid, kernels.each_ref(), start, pair).await?
        } else {
            benchmark::run(&gpu, grid, mineral, start).await?
        };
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
                "{label:10} {:>8.3} ms [{:.3}–{:.3}] · pass {:>10} · error {:.2e} · inventory drift {:.2e}",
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
async fn run_fusion(
    gpu: &pattern_engine::gpu::Gpu,
    grids: &[u32],
    check: bool,
    grown: bool,
) -> Result<(), String> {
    use pattern_engine::benchmark::{self, StartingField};

    let fused = gpu.fused_kernels().await?;
    if check {
        println!("Checking rectangular, masked, and row loaders at both fused workgroup sizes");
        for (size, angle, steps, wall) in [
            (12, 0.0, 2, true),
            (16, 18.0, 2, true),
            (17, 27.0, 6, true),
            (32, 18.0, 24, false),
            (33, 37.0, 24, true),
            (64, 18.0, 24, false),
        ] {
            let (cpu, direct, drift) =
                benchmark::verify_fused(gpu, &fused, size, angle, steps, wall).await?;
            let field = if wall { "wall growth" } else { "center seed" };
            println!(
                "{size}³ / {angle}° / {steps} steps / {field}: CPU {cpu:.3e}, direct {direct:.3e}, inventory drift {drift:.3e}"
            );
        }
        return Ok(());
    }

    let kernels: Vec<_> = [gpu.direct(), gpu.tiled()]
        .into_iter()
        .chain(&fused)
        .collect();
    let start = if grown {
        println!(
            "Starting field: pre-grown after {} scalar steps",
            benchmark::GROWN_STEPS
        );
        StartingField::Grown
    } else {
        println!("Starting field: fresh seed");
        StartingField::Fresh
    };
    println!(
        "{} growth steps · median of {} samples · one warm-up per path\nThe fused paths use {} dispatches. Reads are explicit input loads per voxel update in a full workgroup.",
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES,
        benchmark::STEPS / 2,
    );
    for &grid in grids {
        let (results, direct_error, activity) =
            benchmark::tune_fusion(gpu, grid, &kernels, start).await?;
        print_tuning_grid(grid, &kernels, &results, 38)?;
        println!("Maximum field difference against direct GPU: {direct_error:.3e}");
        let voxels = u64::from(grid).pow(3);
        let updates = voxels * u64::from(benchmark::STEPS);
        println!(
            "Scalar attachment activity · first step {}/{voxels} voxels ({:.3}%) · sample {}/{updates} updates ({:.3}%)",
            activity.first_active_voxels,
            100.0 * activity.first_active_voxels as f64 / voxels as f64,
            activity.active_updates,
            100.0 * activity.active_updates as f64 / updates as f64,
        );
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_competition(
    gpu: &pattern_engine::gpu::Gpu,
    mineral: pattern_engine::model::Mineral,
) -> Result<(), String> {
    use pattern_engine::{
        benchmark::FIELD_TOLERANCE,
        competition,
        gpu::Field,
        model::{Cell, DEFAULT_SALT, DEFAULT_TURN, Model, SeedLayout, advance_cpu, max_difference},
    };

    let model = Model::for_mineral(64, DEFAULT_TURN, mineral)?;
    println!(
        "64³ · {} steps · left-half solid material gained",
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
            for kernel in [gpu.direct(), gpu.tiled()] {
                let output =
                    competition::evolve_gpu(gpu, &mut field, kernel, model, &initial).await?;
                field_error = field_error.max(max_difference(&reference, &output));
                let trial = competition::measure(model, &initial, &output)?;
                salt_drift = salt_drift.max(trial.salt_drift.abs());
            }
        }
        if field_error > FIELD_TOLERANCE {
            return Err(format!(
                "{label} CPU–GPU field validation failed with error {field_error:.3e}."
            ));
        }
        let change = 100.0 * (gains[1] / gains[0] - 1.0);
        println!(
            "{label:12} isolated {:.3} · paired {:.3} · change {change:+.2}% · field error {field_error:.2e} · inventory drift {salt_drift:.2e}",
            gains[0], gains[1]
        );
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_shared_competition(
    gpu: &pattern_engine::gpu::Gpu,
    kernels: &[pattern_engine::gpu::ComputeKernel; 2],
    pair: Option<pattern_engine::mixed::MixedPair>,
) -> Result<(), String> {
    use pattern_engine::{benchmark, chamber, competition, mixed, model::DEFAULT_TURN};

    const EDGE: u32 = 64;
    let steps = competition::STEPS;
    println!("{EDGE}³ · {steps} steps · solid material gained on the direct GPU path");
    if let Some(pair) = pair {
        let model = mixed::MixedModel::for_pair(EDGE, DEFAULT_TURN, pair)?;
        let initial = model.seed(mixed::DEFAULT_LEVELS)?;
        let cells = bytemuck::cast_slice(&initial);
        let (trials, error) = competition::verify_shared(
            gpu,
            kernels,
            &model,
            EDGE,
            cells,
            competition::audit_mixed,
            |input| {
                let mut field: Vec<_> = bytemuck::cast_slice::<_, mixed::MixedCell>(input).to_vec();
                model.advance(
                    &mut field,
                    &mut vec![Default::default(); input.len()],
                    steps,
                );
                field.into_iter().map(bytemuck::cast).collect()
            },
        )
        .await?;
        print_shared_trials(["Halite", pair.second().name()], &trials, error);
        if pair == mixed::MixedPair::HaliteBeryl {
            println!(
                "Matched {EDGE}³ costs · {} steps from step {} · {} samples per path",
                benchmark::STEPS,
                benchmark::GROWN_STEPS,
                benchmark::SAMPLES,
            );
            for (label, input) in ["Shared", "Halite alone", "Beryl alone"]
                .into_iter()
                .zip(competition::shared_inputs(cells))
            {
                let report = benchmark::run_mixed_field(
                    gpu,
                    model,
                    bytemuck::cast_slice(&input).to_vec(),
                    kernels.each_ref(),
                    benchmark::StartingField::Grown,
                )
                .await?;
                for (path, row) in [("direct", report.direct), ("tiled", report.tiled)] {
                    if !row.valid() {
                        return Err(format!("{label} {path} timing failed field validation."));
                    }
                    let span = row.gpu_ms.zip(row.gpu_span_ms).map_or_else(
                        || "unavailable".into(),
                        |(median, (min, max))| format!("{median:.4} ms [{min:.4}–{max:.4}]"),
                    );
                    println!(
                        "{label:12} {path:6} · GPU {span} · wall {:.4} ms [{:.4}–{:.4}] · error {:.2e} · drift {:.2e}",
                        row.median_ms, row.span_ms.0, row.span_ms.1, row.max_error, row.mass_drift,
                    );
                }
            }
        }
    } else {
        let model = chamber::ChamberModel::new(EDGE, DEFAULT_TURN)?;
        let initial = model.seed(chamber::DEFAULT_LEVELS)?;
        let (trials, error) = competition::verify_shared(
            gpu,
            kernels,
            &model,
            EDGE,
            &initial,
            chamber::measure,
            |input| {
                let mut field = input.to_vec();
                model.advance(
                    &mut field,
                    &mut vec![Default::default(); input.len()],
                    steps,
                );
                field
            },
        )
        .await?;
        print_shared_trials(["Halite", "Calcite", "Fluorite"], &trials, error);
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn print_shared_trials<const N: usize>(
    names: [&str; N],
    trials: &[[pattern_engine::competition::Trial; N]],
    error: f32,
) {
    for (i, name) in names.into_iter().enumerate() {
        let alone = trials[i + 1][i];
        let shared = trials[0][i];
        let change = if alone.solid_gain > 1e-6 {
            format!(
                "{:+.2}%",
                100.0 * (shared.solid_gain / alone.solid_gain - 1.0)
            )
        } else {
            "—".into()
        };
        println!(
            "{name:8} alone {:.3} · shared {:.3} · change {change} · drift alone {:.2e}, shared {:.2e}",
            alone.solid_gain,
            shared.solid_gain,
            alone.salt_drift.abs(),
            shared.salt_drift.abs()
        );
    }
    println!("CPU–GPU field error across both kernels {error:.2e}");
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_tuning(
    gpu: &pattern_engine::gpu::Gpu,
    grids: &[u32],
    mineral: pattern_engine::model::Mineral,
    mixed_pair: Option<pattern_engine::mixed::MixedPair>,
    grown: bool,
) -> Result<(), String> {
    use pattern_engine::{
        benchmark,
        gpu::{BASE_WORKGROUP, Kernel, MixedTransport},
    };
    let shared = mixed_pair.is_some();

    let mut shapes = vec![
        BASE_WORKGROUP,
        [16, 4, 2],
        [32, 2, 2],
        [8, 8, 4],
        [16, 4, 4],
    ];
    if shared {
        shapes.extend([[16, 2, 2], [32, 2, 1]]);
    }
    let variants: Vec<_> = [
        Kernel::Direct,
        Kernel::Tiled,
        Kernel::TiledStriped,
        Kernel::TiledBox,
    ]
    .into_iter()
    .flat_map(|kind| shapes.iter().map(move |&shape| (kind, shape)))
    .collect();
    let variant_count = if shared {
        variants.len() * 3 + 3 * shapes.len()
    } else {
        variants.len()
    };
    println!("Preparing {variant_count} GPU variants…");
    let standard = gpu
        .compile_variants(&variants, shared.then_some(MixedTransport::Original))
        .await?;
    let compiled = if shared {
        let shortcut = gpu
            .compile_variants(&variants, Some(MixedTransport::LiquidShortcut))
            .await?;
        let ratio = gpu
            .compile_variants(&variants, Some(MixedTransport::FaceRatio))
            .await?;
        let mut compiled: Vec<_> = standard
            .into_iter()
            .zip(shortcut)
            .zip(ratio)
            .flat_map(|((original, shortcut), ratio)| [original, shortcut, ratio])
            .collect();
        let additional: Vec<_> = [
            Kernel::DirectOffsets,
            Kernel::TiledCached,
            Kernel::TiledConcentrations,
        ]
        .into_iter()
        .flat_map(|kind| shapes.iter().map(move |&shape| (kind, shape)))
        .collect();
        compiled.extend(
            gpu.compile_variants(&additional, Some(MixedTransport::Original))
                .await?,
        );
        compiled
    } else {
        standard
    };
    let kernels: Vec<_> = compiled.iter().collect();
    println!(
        "{} steps per sample · {} timed samples per variant · one warm-up",
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES
    );
    println!("Reads per voxel are explicit requests in a full workgroup, before caches.");
    if shared {
        println!(
            "Mixed suffixes identify the all-liquid shortcut and the shared face-ratio transport formula."
        );
        if grown {
            println!(
                "Each sample starts after {} CPU growth steps.",
                benchmark::GROWN_STEPS
            );
        }
    }
    for &grid in grids {
        let results = if let Some(pair) = mixed_pair {
            benchmark::tune_mixed(gpu, grid, &kernels, grown, pair).await?
        } else {
            benchmark::tune(gpu, grid, mineral, &kernels).await?
        };
        print_tuning_grid(grid, &kernels, &results, if shared { 35 } else { 24 })?;
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn mixed_boundary_kernels(
    gpu: &pattern_engine::gpu::Gpu,
) -> Result<Vec<pattern_engine::gpu::ComputeKernel>, String> {
    use pattern_engine::gpu::{Kernel, MixedTransport, TILED_WORKGROUP};

    let mut kernels = Vec::from(gpu.mixed_kernels().await?);
    let variants = [
        (Kernel::Direct, TILED_WORKGROUP),
        (Kernel::TiledCached, TILED_WORKGROUP),
        (Kernel::TiledConcentrations, TILED_WORKGROUP),
    ];
    kernels.extend(
        gpu.compile_variants(&variants, Some(MixedTransport::Original))
            .await?,
    );
    Ok(kernels)
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_mixed_boundary(gpu: &pattern_engine::gpu::Gpu, grids: &[u32]) -> Result<(), String> {
    use pattern_engine::{
        benchmark,
        mixed::{DEFAULT_LEVELS, MixedPair},
        model::DEFAULT_TURN,
    };

    let compiled = mixed_boundary_kernels(gpu).await?;
    let kernels: Vec<_> = compiled.iter().collect();
    println!(
        "{DEFAULT_TURN}° rotation · dissolved levels {DEFAULT_LEVELS:?} · start at step {}\n{} steps per sample · {} timed samples per path · one warm-up",
        benchmark::GROWN_STEPS,
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES,
    );
    println!("Reads count requests in a full workgroup before caching.");
    for &grid in grids {
        let results =
            benchmark::tune_mixed(gpu, grid, &kernels, true, MixedPair::HaliteBeryl).await?;
        print_tuning_grid(grid, &kernels, &results, 34)?;
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_dispatch_padding(
    gpu: &pattern_engine::gpu::Gpu,
    pair: Option<pattern_engine::mixed::MixedPair>,
) -> Result<(), String> {
    use pattern_engine::{benchmark, chamber, mixed, model::DEFAULT_TURN};

    let (levels, labels, reports) = if let Some(pair) = pair {
        let compiled = mixed_boundary_kernels(gpu).await?;
        let kernels: Vec<_> = compiled.iter().collect();
        let labels = compiled
            .iter()
            .map(|kernel| kernel.loader_label())
            .collect();
        (
            &mixed::DEFAULT_LEVELS[..],
            labels,
            benchmark::measure_mixed_dispatch_padding(gpu, &kernels, pair).await?,
        )
    } else {
        let kernels = gpu.chamber_kernels().await?;
        (
            &chamber::DEFAULT_LEVELS[..],
            vec!["Direct", "Tiled"],
            benchmark::measure_chamber_dispatch_padding(gpu, &kernels).await?,
        )
    };
    println!(
        "{}³ field at step {} · same seeds, {DEFAULT_TURN}° rotation and dissolved levels {levels:?}\n{} steps · {} samples and one warm-up per path",
        benchmark::PADDING_GRID,
        benchmark::GROWN_STEPS,
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES,
    );
    println!(
        "Path | Workgroup | Coverage edge | Grid of groups | Groups | Wall ms [min, max] | GPU pass ms [min, max] | CPU error | Inventory drift"
    );
    for (report, name) in reports
        .iter()
        .zip(labels.into_iter().flat_map(|label| [label; 2]))
    {
        let sample = &report.timing;
        let Some((median, (min, max))) = sample.gpu_ms.zip(sample.gpu_span_ms) else {
            return Err("The dispatch padding control requires GPU pass timestamps.".into());
        };
        let [x, y, z] = report.workgroups;
        println!(
            "{name} | {} | {} | {x}×{y}×{z} | {} | {:.6} [{:.6}, {:.6}] | {median:.6} [{min:.6}, {max:.6}] | {:.3e} | {:.3e}",
            report.workgroup,
            report.coverage_edge,
            x * y * z,
            sample.median_ms,
            sample.span_ms.0,
            sample.span_ms.1,
            sample.max_error,
            sample.mass_drift,
        );
    }
    println!(
        "CPU and inventory validation passed. Each padded field matched its normal dispatch byte for byte."
    );
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_chamber_startup() -> Result<(), String> {
    let mut phases = Vec::with_capacity(15);
    let adapter = pattern_engine::gpu::Gpu::profile_chamber_startup(|phase, elapsed| {
        phases.push((phase, elapsed.as_secs_f64() * 1000.0));
    })
    .await?;
    println!(
        "{} · {:?}\nDriver {} {}",
        adapter.name, adapter.backend, adapter.driver, adapter.driver_info
    );
    println!("Phase | Host wall ms");
    for (phase, ms) in phases {
        println!("{phase} | {ms:.6}");
    }
    println!("All growth pipelines passed validation.");
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_direct_boundary(grids: &[u32], profile_startup: bool) -> Result<(), String> {
    use pattern_engine::benchmark;
    use pattern_engine::gpu::DirectChamber;

    let mut startup = Vec::with_capacity(9);
    let mut session = DirectChamber::open(|phase, elapsed| {
        startup.push((phase, elapsed.as_secs_f64() * 1000.0));
    })
    .await?;
    let adapter = session.adapter_info();
    println!(
        "{} · {:?}\nDriver {} {}",
        adapter.name, adapter.backend, adapter.driver, adapter.driver_info
    );
    println!("Minerals Halite + Calcite + Fluorite");
    if profile_startup {
        println!("Direct chamber startup | Host wall ms");
        for (phase, ms) in startup {
            println!("{phase} | {ms:.6}");
        }
        println!("Direct chamber pipeline passed validation.");
    }
    if grids.is_empty() {
        return Ok(());
    }
    let mut deferred = Vec::with_capacity(6);
    let reports = benchmark::measure_direct_chamber(&mut session, grids, |phase, elapsed| {
        deferred.push((phase, elapsed.as_secs_f64() * 1000.0));
    })
    .await?;
    if profile_startup {
        println!("Deferred benchmark pipelines | Host wall ms");
        for (phase, ms) in deferred {
            println!("{phase} | {ms:.6}");
        }
        println!("Deferred benchmark pipelines passed validation.");
    }
    print_boundary_reports(grids, &reports, &pattern_engine::chamber::DEFAULT_LEVELS)
}

#[cfg(not(target_arch = "wasm32"))]
fn print_boundary_reports(
    grids: &[u32],
    reports: &[pattern_engine::benchmark::BoundaryBenchmark],
    levels: &[f32],
) -> Result<(), String> {
    use pattern_engine::benchmark;

    let starting_step = reports
        .first()
        .and_then(|report| report.wider_x.first())
        .map_or(benchmark::GROWN_STEPS, |wider| wider.starting_step);
    println!(
        "Step {} start · {}° rotation · dissolved levels {levels:?}\n{} steps · {} samples and one warm-up per path",
        starting_step,
        pattern_engine::model::DEFAULT_TURN,
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES,
    );
    for (&grid, report) in grids.iter().zip(reports) {
        let [x, y, z] = report.interior_groups;
        println!(
            "{grid}³ | interior {x}×{y}×{z} groups | boundary {} voxels | {} groups at {}",
            report.boundary_voxels, report.boundary_groups, report.boundary_workgroup,
        );
        println!(
            "Path | Wall ms [min, max] | GPU pass ms [min, max] | CPU error | Inventory drift"
        );
        for (sample, name) in report.comparisons.iter().zip(["Direct", "Tiled", "Split"]) {
            print_boundary_measurement(name, sample)?;
        }
        println!(
            "Coverage, CPU and inventory validation passed | split vs tiled error {:.3e} | byte match {}",
            report.split_to_tiled_error, report.split_matches_tiled,
        );
        for wider in &report.wider_x {
            let [x, y, z] = wider.interior_groups;
            let (region, path) = if wider.reserved_x_tiles == 1 {
                ("wider X", "Wider split")
            } else {
                ("40-layer X", "40-layer split")
            };
            println!(
                "{grid}³ {region} | interior {x}×{y}×{z} groups | boundary {} voxels | {} groups at {}",
                wider.boundary_voxels, wider.boundary_groups, report.boundary_workgroup,
            );
            print_boundary_measurement(path, &wider.measurement)?;
            println!(
                "Coverage, CPU and inventory validation passed | split vs tiled error {:.3e} | byte match {}",
                wider.split_to_tiled_error, wider.split_matches_tiled,
            );
        }
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn print_boundary_measurement(
    name: &str,
    sample: &pattern_engine::benchmark::Measurement,
) -> Result<(), String> {
    let Some((median, (min, max))) = sample.gpu_ms.zip(sample.gpu_span_ms) else {
        return Err("The direct boundary benchmark requires GPU pass timestamps.".into());
    };
    println!(
        "{name} | {:.6} [{:.6}, {:.6}] | {median:.6} [{min:.6}, {max:.6}] | {:.3e} | {:.3e}",
        sample.median_ms, sample.span_ms.0, sample.span_ms.1, sample.max_error, sample.mass_drift,
    );
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
async fn run_chamber_tuning(
    gpu: &pattern_engine::gpu::Gpu,
    grids: &[u32],
    grown: bool,
) -> Result<(), String> {
    use pattern_engine::{
        benchmark,
        gpu::{BASE_WORKGROUP, ChamberVariant as V, Kernel},
    };

    let shapes = [
        BASE_WORKGROUP,
        [16, 2, 2],
        [16, 4, 2],
        [32, 2, 2],
        [8, 8, 4],
        [16, 4, 4],
    ];
    let mut variants: Vec<_> = [Kernel::Direct, Kernel::TiledStriped]
        .into_iter()
        .flat_map(|kind| {
            shapes
                .iter()
                .map(move |&shape| (kind, shape, V::FaceExchange))
        })
        .collect();
    for variant in [
        V::InverseRoot,
        V::LiquidDiffusion,
        V::SpeciesPlanes,
        V::NoCopy,
        V::InlineTransport,
        V::InlineState,
    ] {
        variants.push((Kernel::Direct, [32, 2, 2], variant));
        variants.push((Kernel::TiledStriped, [16, 4, 4], variant));
    }
    variants.push((Kernel::DirectOffsets, [32, 2, 2], V::FaceExchange));
    variants.push((Kernel::DirectOffsets, [16, 4, 2], V::FaceExchange));

    println!("Preparing {} GPU variants…", variants.len());
    let compiled = gpu.compile_chamber_variants(&variants).await?;
    let kernels: Vec<_> = compiled.iter().collect();
    println!(
        "{} steps per sample · {} timed samples per variant · one warm-up",
        benchmark::STEPS,
        benchmark::TUNING_SAMPLES
    );
    println!("Reads per voxel are explicit requests in a full workgroup, before caches.");
    if grown {
        println!(
            "Each sample starts after {} CPU growth steps.",
            benchmark::GROWN_STEPS
        );
    }
    for &grid in grids {
        let results = benchmark::tune_chamber(gpu, grid, &kernels, grown).await?;
        print_tuning_grid(grid, &kernels, &results, 43)?;
    }
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
fn print_tuning_grid(
    grid: u32,
    kernels: &[&pattern_engine::gpu::ComputeKernel],
    results: &[pattern_engine::benchmark::Measurement],
    label_width: usize,
) -> Result<(), String> {
    println!(
        "\n{grid}³ · {} voxel updates per sample",
        u64::from(grid).pow(3) * u64::from(pattern_engine::benchmark::STEPS)
    );
    println!(
        "{:<label_width$} {:>6}   {:>24}   {:>24}   {:>8}   {:>10}",
        "Kernel and workgroup",
        "Reads",
        "Wall ms [range]",
        "GPU pass ms [range]",
        "Error",
        "Inventory drift"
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
            "{label:<label_width$} {:>6.2}   {wall:>24}   {pass:>24}   {:>8.2e}   {:>10.2e}",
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
    Ok(())
}
