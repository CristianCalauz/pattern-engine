use web_time::Instant;

use crate::chamber::{self, ChamberCell, ChamberModel};
use crate::gpu::{ComputeKernel, Field, Gpu, Timer};
use crate::mixed::{self, Inventory, MixedCell, MixedModel};
use crate::model::{
    Cell, DEFAULT_SALT, DEFAULT_TURN, Mineral, Model, advance_cpu, inventory, max_difference,
};

pub const STEPS: u32 = 24;
pub const SAMPLES: usize = 5;
pub const GROWN_STEPS: u32 = 96;
pub const FIELD_TOLERANCE: f32 = 2e-4;
pub const MASS_TOLERANCE: f64 = 2e-6;

#[derive(Clone, Copy)]
pub enum StartingField {
    Fresh,
    Grown,
}

#[derive(Debug)]
pub struct Benchmark {
    pub size: u32,
    pub cpu: Measurement,
    pub direct: Measurement,
    pub tiled: Measurement,
}

#[derive(Debug)]
pub struct Measurement {
    pub median_ms: f64,
    pub span_ms: (f64, f64),
    pub gpu_ms: Option<f64>,
    pub gpu_span_ms: Option<(f64, f64)>,
    pub max_error: f32,
    pub mass_drift: f64,
}

impl Measurement {
    pub fn valid(&self) -> bool {
        self.max_error <= FIELD_TOLERANCE && self.mass_drift.abs() <= MASS_TOLERANCE
    }
}

fn summarize(wall: &mut [f64], gpu: &mut [f64], max_error: f32, mass_drift: f64) -> Measurement {
    wall.sort_by(f64::total_cmp);
    gpu.sort_by(f64::total_cmp);
    let has_gpu_times = gpu.len() == wall.len();
    Measurement {
        median_ms: wall[wall.len() / 2],
        span_ms: (wall[0], wall[wall.len() - 1]),
        gpu_ms: has_gpu_times.then(|| gpu[gpu.len() / 2]),
        gpu_span_ms: has_gpu_times.then(|| (gpu[0], gpu[gpu.len() - 1])),
        max_error,
        mass_drift,
    }
}

#[cfg(target_arch = "wasm32")]
async fn yield_to_browser() {
    let task = js_sys::Promise::new(&mut |resolve, _reject| {
        if web_sys::window().is_some_and(|window| {
            window
                .set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, 0)
                .is_ok()
        }) {
            return;
        }
        let _ = resolve.call0(&wasm_bindgen::JsValue::UNDEFINED);
    });
    let _ = wasm_bindgen_futures::JsFuture::from(task).await;
}

pub async fn run(
    gpu: &Gpu,
    size: u32,
    mineral: Mineral,
    start: StartingField,
) -> Result<Benchmark, String> {
    let model = Model::for_mineral(size, DEFAULT_TURN, mineral)?;
    let initial = model.seed(DEFAULT_SALT)?;
    let total = inventory(&initial);
    run_case(
        gpu,
        Field::new(gpu, model),
        initial,
        start,
        [&gpu.direct, &gpu.tiled],
        |source, scratch, steps| advance_cpu(model, source, scratch, steps),
        |reference, output| {
            Ok((
                max_difference(reference, output),
                inventory(output) / total - 1.0,
            ))
        },
    )
    .await
}

pub async fn run_mixed(
    gpu: &Gpu,
    size: u32,
    kernels: &[ComputeKernel; 2],
    start: StartingField,
) -> Result<Benchmark, String> {
    let model = MixedModel::new(size, DEFAULT_TURN)?;
    let initial = model.seed(mixed::DEFAULT_LEVELS)?;
    let totals = mixed::inventories(&initial);
    run_case(
        gpu,
        Field::from_model::<MixedCell>(gpu, size, &model),
        initial,
        start,
        [&kernels[0], &kernels[1]],
        |source, scratch, steps| model.advance(source, scratch, steps),
        |reference, output| validate_mixed(totals, reference, output),
    )
    .await
}

pub async fn run_chamber(
    gpu: &Gpu,
    size: u32,
    kernels: &[ComputeKernel; 2],
    start: StartingField,
) -> Result<Benchmark, String> {
    let model = ChamberModel::new(size, DEFAULT_TURN)?;
    let initial = model.seed(chamber::DEFAULT_LEVELS)?;
    let totals = chamber::inventories(&initial);
    run_case(
        gpu,
        Field::from_model::<ChamberCell>(gpu, size, &model),
        initial,
        start,
        [&kernels[0], &kernels[1]],
        |source, scratch, steps| model.advance(source, scratch, steps),
        |reference, output| validate_chamber(totals, reference, output),
    )
    .await
}

fn validate_chamber(
    totals: [Inventory; 3],
    reference: &[ChamberCell],
    output: &[ChamberCell],
) -> Result<(f32, f64), String> {
    let (_, drift) = chamber::measure(totals, output)?;
    Ok((
        chamber::max_difference(reference, output),
        drift.into_iter().map(f64::abs).fold(0.0, f64::max),
    ))
}

fn validate_mixed(
    totals: [Inventory; 2],
    reference: &[MixedCell],
    output: &[MixedCell],
) -> Result<(f32, f64), String> {
    let (_, drift) = mixed::measure(totals, output)?;
    Ok((
        mixed::max_difference(reference, output),
        drift[0].abs().max(drift[1].abs()),
    ))
}

async fn run_case<C: bytemuck::Pod + Default>(
    gpu: &Gpu,
    field: Field,
    mut initial: Vec<C>,
    start: StartingField,
    kernels: [&ComputeKernel; 2],
    advance: impl Fn(&mut Vec<C>, &mut Vec<C>, u32),
    validate: impl Fn(&[C], &[C]) -> Result<(f32, f64), String>,
) -> Result<Benchmark, String> {
    let size = field.size;
    let mut scratch = vec![C::default(); initial.len()];
    if matches!(start, StartingField::Grown) {
        // Give the browser a chance to repaint during untimed preparation.
        const BATCH_STEPS: u32 = 4;
        for step in (0..GROWN_STEPS).step_by(BATCH_STEPS as usize) {
            #[cfg(target_arch = "wasm32")]
            yield_to_browser().await;
            advance(
                &mut initial,
                &mut scratch,
                (GROWN_STEPS - step).min(BATCH_STEPS),
            );
        }
        let (error, drift) = validate(&initial, &initial)?;
        if error > FIELD_TOLERANCE || !drift.is_finite() || drift.abs() > MASS_TOLERANCE {
            return Err("The pre-grown field failed inventory validation.".into());
        }
    }

    let mut reference = initial.clone();
    let mut timings = [0.0; SAMPLES];
    advance(&mut reference, &mut scratch, STEPS);
    for ms in &mut timings {
        #[cfg(target_arch = "wasm32")]
        yield_to_browser().await;
        reference.copy_from_slice(&initial);
        let start = Instant::now();
        advance(&mut reference, &mut scratch, STEPS);
        *ms = start.elapsed().as_secs_f64() * 1000.0;
    }
    let (_, drift) = validate(&reference, &reference)?;
    let cpu = summarize(&mut timings, &mut [], 0.0, drift);

    let [direct, tiled]: [Measurement; 2] = measure_kernels(
        gpu,
        field,
        |_| &initial,
        &kernels,
        SAMPLES,
        |_, output| validate(&reference, output),
    )
    .await?
    .try_into()
    .expect("one result per kernel");
    Ok(Benchmark {
        size,
        cpu,
        direct,
        tiled,
    })
}

#[cfg(not(target_arch = "wasm32"))]
pub const TUNING_SAMPLES: usize = 11;

#[cfg(not(target_arch = "wasm32"))]
pub const PADDING_GRID: u32 = 64;
#[cfg(not(target_arch = "wasm32"))]
pub const PADDING_COVERAGE: u32 = 65;

#[cfg(not(target_arch = "wasm32"))]
pub struct PaddingMeasurement {
    pub workgroup: String,
    pub coverage_edge: u32,
    pub workgroups: [u32; 3],
    pub timing: Measurement,
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn measure_chamber_dispatch_padding(
    gpu: &Gpu,
    kernels: &[ComputeKernel; 2],
) -> Result<Vec<PaddingMeasurement>, String> {
    let model = ChamberModel::new(PADDING_GRID, DEFAULT_TURN)?;
    let mut initial = model.seed(chamber::DEFAULT_LEVELS)?;
    let totals = chamber::inventories(&initial);
    let mut scratch = vec![ChamberCell::default(); initial.len()];
    model.advance(&mut initial, &mut scratch, GROWN_STEPS);
    chamber::measure(totals, &initial)?;
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    chamber::measure(totals, &reference)?;

    let paths: Vec<_> = kernels
        .iter()
        .flat_map(|kernel| {
            [PADDING_GRID, PADDING_COVERAGE].map(|coverage_edge| GrowthDispatch {
                kernel,
                coverage_edge,
            })
        })
        .collect();
    let mut normal_output = Vec::new();
    let timings = measure_dispatches(
        gpu,
        Field::from_model::<ChamberCell>(gpu, PADDING_GRID, &model),
        |_| &initial,
        &paths,
        TUNING_SAMPLES,
        |i, output| {
            let path = &paths[i];
            if path.coverage_edge == PADDING_GRID {
                normal_output.clear();
                normal_output.extend_from_slice(output);
            } else if bytemuck::cast_slice::<_, u8>(output)
                != bytemuck::cast_slice::<_, u8>(&normal_output)
            {
                return Err(format!(
                    "Padding changed the {} field.",
                    path.kernel.workgroup_label()
                ));
            }
            let (error, drift) = validate_chamber(totals, &reference, output)?;
            if error > FIELD_TOLERANCE {
                return Err(format!(
                    "CPU validation failed at coverage {} with error {error:.3e}.",
                    path.coverage_edge
                ));
            }
            Ok((error, drift))
        },
    )
    .await?;
    Ok(paths
        .iter()
        .zip(timings)
        .map(|(path, timing)| PaddingMeasurement {
            workgroup: path.kernel.workgroup_label(),
            coverage_edge: path.coverage_edge,
            workgroups: path.kernel.workgroups(path.coverage_edge),
            timing,
        })
        .collect())
}

#[cfg(not(target_arch = "wasm32"))]
#[derive(Default)]
pub struct AttachmentActivity {
    pub first_active_voxels: usize,
    pub active_updates: u64,
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn tune_chamber(
    gpu: &Gpu,
    size: u32,
    kernels: &[&ComputeKernel],
    grown: bool,
) -> Result<Vec<Measurement>, String> {
    let model = ChamberModel::new(size, DEFAULT_TURN)?;
    let mut initial = model.seed(chamber::DEFAULT_LEVELS)?;
    let totals = chamber::inventories(&initial);
    let mut scratch = vec![ChamberCell::default(); initial.len()];
    if grown {
        model.advance(&mut initial, &mut scratch, GROWN_STEPS);
        chamber::measure(totals, &initial)?;
    }
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    chamber::measure(totals, &reference)?;

    // Transfer the same logical field for every kernel. Packing and readback
    // validation happen outside the timed passes.
    let packed: Vec<Cell> = (0..3)
        .flat_map(|phase| initial.iter().map(move |cell| cell[phase]))
        .collect();
    let planes: &[ChamberCell] = bytemuck::cast_slice(&packed);
    let count = initial.len();
    measure_kernels(
        gpu,
        Field::from_model::<ChamberCell>(gpu, size, &model),
        |kernel| {
            if kernel.uses_species_planes() {
                planes
            } else {
                &initial
            }
        },
        kernels,
        TUNING_SAMPLES,
        |kernel, output| {
            if kernel.uses_species_planes() {
                let data: &[Cell] = bytemuck::cast_slice(output);
                let field: Vec<_> = (0..count)
                    .map(|i| [data[i], data[i + count], data[i + 2 * count]])
                    .collect();
                validate_chamber(totals, &reference, &field)
            } else {
                validate_chamber(totals, &reference, output)
            }
        },
    )
    .await
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn tune_mixed(
    gpu: &Gpu,
    size: u32,
    kernels: &[&ComputeKernel],
    grown: bool,
) -> Result<Vec<Measurement>, String> {
    let model = MixedModel::new(size, DEFAULT_TURN)?;
    let mut initial = model.seed(mixed::DEFAULT_LEVELS)?;
    let totals = mixed::inventories(&initial);
    let mut scratch = vec![MixedCell::default(); initial.len()];
    if grown {
        model.advance(&mut initial, &mut scratch, GROWN_STEPS);
        mixed::measure(totals, &initial)?;
    }
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    mixed::measure(totals, &reference)?;
    measure_kernels(
        gpu,
        Field::from_model::<MixedCell>(gpu, size, &model),
        |_| &initial,
        kernels,
        TUNING_SAMPLES,
        |_, output| validate_mixed(totals, &reference, output),
    )
    .await
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn tune(
    gpu: &Gpu,
    size: u32,
    mineral: Mineral,
    kernels: &[&ComputeKernel],
) -> Result<Vec<Measurement>, String> {
    tune_single(
        gpu,
        size,
        mineral,
        kernels,
        StartingField::Fresh,
        None,
        |_, _| Ok(()),
    )
    .await
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn tune_fusion(
    gpu: &Gpu,
    size: u32,
    kernels: &[&ComputeKernel],
    start: StartingField,
) -> Result<(Vec<Measurement>, f32, AttachmentActivity), String> {
    if !kernels
        .first()
        .is_some_and(|&kernel| std::ptr::eq(kernel, &gpu.direct))
    {
        return Err("Fusion validation needs the direct kernel as its first path.".into());
    }

    let mut direct: Option<Vec<Cell>> = None;
    let mut max_direct_error = 0.0_f32;
    let mut activity = AttachmentActivity::default();
    let measurements = tune_single(
        gpu,
        size,
        Mineral::Halite,
        kernels,
        start,
        Some(&mut activity),
        |kernel, field| {
            if let Some(baseline) = direct.as_deref() {
                let error = max_difference(baseline, field);
                if error > FIELD_TOLERANCE {
                    return Err(format!(
                        "{} disagreed with the direct GPU field at {size}³ by {error:.3e}.",
                        kernel.label()
                    ));
                }
                max_direct_error = max_direct_error.max(error);
            } else {
                direct = Some(field.to_vec());
            }
            Ok(())
        },
    )
    .await?;
    Ok((measurements, max_direct_error, activity))
}

#[cfg(not(target_arch = "wasm32"))]
async fn tune_single(
    gpu: &Gpu,
    size: u32,
    mineral: Mineral,
    kernels: &[&ComputeKernel],
    start: StartingField,
    activity: Option<&mut AttachmentActivity>,
    mut validate_gpu: impl FnMut(&ComputeKernel, &[Cell]) -> Result<(), String>,
) -> Result<Vec<Measurement>, String> {
    let model = Model::for_mineral(size, DEFAULT_TURN, mineral)?;
    let mut initial = model.seed(DEFAULT_SALT)?;
    let total = inventory(&initial);
    let mut scratch = vec![Cell::default(); initial.len()];
    if matches!(start, StartingField::Grown) {
        advance_cpu(model, &mut initial, &mut scratch, GROWN_STEPS);
        let drift = inventory(&initial) / total - 1.0;
        if !drift.is_finite() || drift.abs() > MASS_TOLERANCE {
            return Err(format!(
                "Pre-grown field failed inventory validation at {size}³."
            ));
        }
    }
    let mut reference = initial.clone();
    if let Some(activity) = activity {
        for step in 0..STEPS {
            let active = model.step_with_attachment_count(&reference, &mut scratch);
            if step == 0 {
                activity.first_active_voxels = active;
            }
            activity.active_updates += active as u64;
            std::mem::swap(&mut reference, &mut scratch);
        }
    } else {
        advance_cpu(model, &mut reference, &mut scratch, STEPS);
    }
    drop(scratch);
    let drift = inventory(&reference) / total - 1.0;
    if !drift.is_finite() || drift.abs() > MASS_TOLERANCE {
        return Err(format!(
            "CPU reference failed inventory validation at {size}³."
        ));
    }
    measure_kernels(
        gpu,
        Field::new(gpu, model),
        |_| &initial,
        kernels,
        TUNING_SAMPLES,
        |kernel, output| {
            validate_gpu(kernel, output)?;
            Ok((
                max_difference(&reference, output),
                inventory(output) / total - 1.0,
            ))
        },
    )
    .await
}

async fn measure_kernels<'a, C: bytemuck::Pod>(
    gpu: &Gpu,
    field: Field,
    input: impl Fn(&ComputeKernel) -> &'a [C],
    kernels: &[&ComputeKernel],
    sample_count: usize,
    mut validate: impl FnMut(&ComputeKernel, &[C]) -> Result<(f32, f64), String>,
) -> Result<Vec<Measurement>, String> {
    let dispatches: Vec<_> = kernels
        .iter()
        .map(|&kernel| GrowthDispatch {
            kernel,
            coverage_edge: field.size,
        })
        .collect();
    measure_dispatches(gpu, field, input, &dispatches, sample_count, |i, output| {
        validate(kernels[i], output)
    })
    .await
}

struct GrowthDispatch<'a> {
    kernel: &'a ComputeKernel,
    coverage_edge: u32,
}

async fn measure_dispatches<'a, C: bytemuck::Pod>(
    gpu: &Gpu,
    mut field: Field,
    input: impl Fn(&ComputeKernel) -> &'a [C],
    dispatches: &[GrowthDispatch<'_>],
    sample_count: usize,
    mut validate: impl FnMut(usize, &[C]) -> Result<(f32, f64), String>,
) -> Result<Vec<Measurement>, String> {
    let timer = Timer::new(gpu);
    let count = dispatches.len();
    let mut timings = vec![Vec::with_capacity(sample_count); count];
    let mut gpu_timings = vec![Vec::with_capacity(sample_count); count];
    for sample in 0..=sample_count {
        // Rotate the first kernel so each path runs at different points in the round.
        let offset = if count > sample_count {
            sample * count / (sample_count + 1)
        } else {
            sample
        };
        for order in 0..count {
            let i = (order + offset) % count;
            let dispatch = &dispatches[i];
            field.upload(gpu, input(dispatch.kernel));
            gpu.queue.submit([]);
            gpu.finish().await?;
            let mut encoder = gpu.encoder("Measure growth");
            field.encode_for_edge(
                &mut encoder,
                dispatch.kernel,
                dispatch.coverage_edge,
                STEPS,
                timer.as_ref().map(Timer::writes),
            );
            let commands = encoder.finish();
            let start = Instant::now();
            gpu.queue.submit([commands]);
            gpu.finish().await?;
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            if sample > 0 {
                timings[i].push(elapsed);
                if let Some(timer) = &timer
                    && let Some(ms) = timer.read_ms(gpu).await?
                {
                    gpu_timings[i].push(ms);
                }
            }
        }
    }
    // Compare every kernel on a separate run after the timed samples.
    let mut results = Vec::with_capacity(count);
    for (i, dispatch) in dispatches.iter().enumerate() {
        field.upload(gpu, input(dispatch.kernel));
        let mut encoder = gpu.encoder("Validate timed kernel");
        field.encode_for_edge(
            &mut encoder,
            dispatch.kernel,
            dispatch.coverage_edge,
            STEPS,
            None,
        );
        gpu.queue.submit([encoder.finish()]);
        let output = field.read_as(gpu).await?;
        let (error, drift) = validate(i, &output)?;
        results.push(summarize(
            &mut timings[i],
            &mut gpu_timings[i],
            error,
            drift,
        ));
    }
    Ok(results)
}

pub async fn verify(
    gpu: &Gpu,
    size: u32,
    angle: f32,
    steps: u32,
    mineral: Mineral,
) -> Result<(f32, f32, f64), String> {
    let model = Model::for_mineral(size, angle, mineral)?;
    let initial = model.seed(DEFAULT_SALT)?;
    let total = inventory(&initial);
    let mut reference = initial.clone();
    advance_cpu(
        model,
        &mut reference,
        &mut vec![Cell::default(); initial.len()],
        steps,
    );
    let mut field = Field::new(gpu, model);
    let mut errors = [0.0; 2];
    let mut drift = (inventory(&reference) / total - 1.0).abs();
    for (index, kernel) in [&gpu.direct, &gpu.tiled].into_iter().enumerate() {
        field.reset(gpu, model, &initial);
        let mut encoder = gpu.encoder("Verify stencil output");
        field.encode(&mut encoder, kernel, steps, None);
        gpu.queue.submit([encoder.finish()]);
        let output = field.read(gpu).await?;
        errors[index] = max_difference(&reference, &output);
        drift = drift.max((inventory(&output) / total - 1.0).abs());
    }
    if errors.iter().any(|error| *error > FIELD_TOLERANCE) || drift > MASS_TOLERANCE {
        return Err(format!(
            "Validation failed for {size}³, {angle}° and {steps} steps. Errors {errors:?}, mass drift {drift:.3e}."
        ));
    }
    Ok((errors[0], errors[1], drift))
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn verify_fused(
    gpu: &Gpu,
    kernels: &[ComputeKernel],
    size: u32,
    angle: f32,
    steps: u32,
    wall_growth: bool,
) -> Result<(f32, f32, f64), String> {
    let model = Model::for_mineral(size, angle, Mineral::Halite)?;
    let mut initial = model.seed(DEFAULT_SALT)?;
    if wall_growth {
        let n = size as usize;
        for (i, cell) in initial.iter_mut().enumerate() {
            let [x, y, z] = [i % n, i / n % n, i / (n * n)];
            if [x, y, z].into_iter().any(|p| p == 0 || p == n - 1) {
                // Give the reflecting walls an asymmetric growing field.
                cell.dissolved = 0.18 + 0.02 * ((x + 3 * y + 7 * z) % 17) as f32;
                cell.solid = 0.11 + 0.035 * ((5 * x + y + 3 * z) % 13) as f32;
            }
        }
    }
    let total = inventory(&initial);
    let mut reference = initial.clone();
    advance_cpu(
        model,
        &mut reference,
        &mut vec![Cell::default(); initial.len()],
        steps,
    );

    let mut field = Field::new(gpu, model);
    let mut solve = async |kernel: &ComputeKernel| {
        field.upload(gpu, &initial);
        let mut encoder = gpu.encoder("Check two-step halite");
        field.encode(&mut encoder, kernel, steps, None);
        gpu.queue.submit([encoder.finish()]);
        field.read(gpu).await
    };
    let direct = solve(&gpu.direct).await?;
    let mut cpu_error = max_difference(&reference, &direct);
    let mut direct_error = 0.0_f32;
    let mut drift = (inventory(&reference) / total - 1.0)
        .abs()
        .max((inventory(&direct) / total - 1.0).abs());
    for kernel in kernels {
        let output = solve(kernel).await?;
        cpu_error = cpu_error.max(max_difference(&reference, &output));
        direct_error = direct_error.max(max_difference(&direct, &output));
        drift = drift.max((inventory(&output) / total - 1.0).abs());
    }
    if cpu_error > FIELD_TOLERANCE || direct_error > FIELD_TOLERANCE || drift > MASS_TOLERANCE {
        return Err(format!(
            "Two-step validation failed for {size}³, {angle}° and {steps} steps. CPU error {cpu_error:.3e}, direct error {direct_error:.3e}, inventory drift {drift:.3e}."
        ));
    }
    Ok((cpu_error, direct_error, drift))
}
