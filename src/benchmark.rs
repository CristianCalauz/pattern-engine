use web_time::{Duration, Instant};

use crate::chamber::{self, ChamberCell, ChamberModel};
#[cfg(not(target_arch = "wasm32"))]
use crate::gpu::DirectChamber;
use crate::gpu::{ChamberPartition, ComputeKernel, Field, Gpu, Timer};
use crate::mixed::{self, Inventory, MixedCell, MixedModel, MixedPair};
use crate::model::{
    Cell, DEFAULT_SALT, DEFAULT_TURN, Mineral, Model, advance_cpu, inventory, max_difference,
};

pub const STEPS: u32 = 24;
pub const SAMPLES: usize = 5;
pub const GROWN_STEPS: u32 = 96;
pub const X_SLAB_EDGE: u32 = 104;
#[cfg(target_arch = "wasm32")]
pub(crate) const X_SLAB_SHORT_SUBMISSION: u32 = 6;
#[cfg(target_arch = "wasm32")]
pub(crate) const X_SLAB_HALF_SUBMISSION: u32 = STEPS / 2;
pub const X_SLAB_START_STEPS: [u32; 3] = [0, GROWN_STEPS, 120];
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

pub(crate) async fn grow_benchmark_field<C>(
    field: &mut Vec<C>,
    scratch: &mut Vec<C>,
    starting_step: u32,
    advance: impl Fn(&mut Vec<C>, &mut Vec<C>, u32),
) {
    const BATCH_STEPS: u32 = 4;
    for step in (0..starting_step).step_by(BATCH_STEPS as usize) {
        #[cfg(target_arch = "wasm32")]
        yield_to_browser().await;
        advance(field, scratch, (starting_step - step).min(BATCH_STEPS));
    }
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
        [gpu.direct(), gpu.tiled()],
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
    kernels: [&ComputeKernel; 2],
    start: StartingField,
    pair: MixedPair,
) -> Result<Benchmark, String> {
    let model = MixedModel::for_pair(size, DEFAULT_TURN, pair)?;
    let initial = model.seed(mixed::DEFAULT_LEVELS)?;
    run_mixed_field(gpu, model, initial, kernels, start).await
}

pub async fn run_mixed_field(
    gpu: &Gpu,
    model: MixedModel,
    initial: Vec<MixedCell>,
    kernels: [&ComputeKernel; 2],
    start: StartingField,
) -> Result<Benchmark, String> {
    let totals = mixed::inventories(&initial);
    run_case(
        gpu,
        Field::from_model::<MixedCell>(gpu, model.size(), &model),
        initial,
        start,
        kernels,
        |source, scratch, steps| model.advance(source, scratch, steps),
        |reference, output| validate_mixed(totals, reference, output),
    )
    .await
}

pub async fn run_chamber(
    gpu: &Gpu,
    size: u32,
    kernels: [&ComputeKernel; 2],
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
        kernels,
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
        grow_benchmark_field(&mut initial, &mut scratch, GROWN_STEPS, &advance).await;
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

pub const TUNING_SAMPLES: usize = 11;
#[cfg(target_arch = "wasm32")]
pub(crate) const CALIBRATION_SAMPLES: usize = 3;

pub const PADDING_GRID: u32 = 64;
pub const PADDING_COVERAGE: u32 = 65;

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

    measure_dispatch_padding(
        gpu,
        Field::from_model::<ChamberCell>(gpu, PADDING_GRID, &model),
        &initial,
        &kernels.each_ref(),
        |output| validate_chamber(totals, &reference, output),
    )
    .await
}

pub async fn measure_mixed_dispatch_padding(
    gpu: &Gpu,
    kernels: &[&ComputeKernel],
    pair: MixedPair,
) -> Result<Vec<PaddingMeasurement>, String> {
    let model = MixedModel::for_pair(PADDING_GRID, DEFAULT_TURN, pair)?;
    let mut initial = model.seed(mixed::DEFAULT_LEVELS)?;
    let totals = mixed::inventories(&initial);
    let mut scratch = vec![MixedCell::default(); initial.len()];
    grow_benchmark_field(
        &mut initial,
        &mut scratch,
        GROWN_STEPS,
        |field, scratch, steps| {
            model.advance(field, scratch, steps);
        },
    )
    .await;
    mixed::measure(totals, &initial)?;
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    mixed::measure(totals, &reference)?;

    measure_dispatch_padding(
        gpu,
        Field::from_model::<MixedCell>(gpu, PADDING_GRID, &model),
        &initial,
        kernels,
        |output| validate_mixed(totals, &reference, output),
    )
    .await
}

async fn measure_dispatch_padding<C: bytemuck::Pod>(
    gpu: &Gpu,
    mut field: Field,
    initial: &[C],
    kernels: &[&ComputeKernel],
    validate: impl Fn(&[C]) -> Result<(f32, f64), String>,
) -> Result<Vec<PaddingMeasurement>, String> {
    let paths: Vec<_> = kernels
        .iter()
        .flat_map(|&kernel| [PADDING_GRID, PADDING_COVERAGE].map(|coverage| (kernel, coverage)))
        .collect();
    let dispatches: Vec<_> = paths
        .iter()
        .map(|&(kernel, coverage_edge)| GrowthDispatch::Kernel {
            kernel,
            coverage_edge,
        })
        .collect();
    let mut normal_output = Vec::new();
    let timings = measure_dispatches(
        gpu,
        &mut field,
        |_| SampleSource::Host(initial),
        &dispatches,
        Sampling::standard(TUNING_SAMPLES),
        |i, output| {
            let (kernel, coverage_edge) = paths[i];
            if coverage_edge == PADDING_GRID {
                normal_output.clear();
                normal_output.extend_from_slice(output);
            } else if bytemuck::cast_slice::<_, u8>(output)
                != bytemuck::cast_slice::<_, u8>(&normal_output)
            {
                return Err(format!(
                    "Padding changed the {} field for kernel {}.",
                    kernel.workgroup_label(),
                    i / 2 + 1,
                ));
            }
            let (error, drift) = validate(output)?;
            if error > FIELD_TOLERANCE {
                return Err(format!(
                    "CPU validation failed at coverage {} with error {error:.3e}.",
                    coverage_edge
                ));
            }
            Ok((error, drift))
        },
    )
    .await?;
    Ok(paths
        .iter()
        .zip(timings.measurements)
        .map(|(&(kernel, coverage_edge), timing)| PaddingMeasurement {
            workgroup: kernel.workgroup_label(),
            coverage_edge,
            workgroups: kernel.workgroups(coverage_edge),
            timing,
        })
        .collect())
}

pub struct BoundaryBenchmark {
    pub interior_groups: [u32; 3],
    pub boundary_groups: u32,
    pub boundary_voxels: u32,
    pub boundary_workgroup: String,
    pub comparisons: [Measurement; 3],
    pub split_to_tiled_error: f32,
    pub split_matches_tiled: bool,
    pub wider_x: Vec<WiderXBoundary>,
    pub timings: BoundaryTimings,
    #[cfg(target_arch = "wasm32")]
    pub(crate) fixture: Option<BoundaryFixtureFields>,
    #[cfg(target_arch = "wasm32")]
    pub(crate) confirmation: Option<BoundaryConfirmation>,
}

pub struct WiderXBoundary {
    pub starting_step: u32,
    pub reserved_x_tiles: u32,
    pub interior_groups: [u32; 3],
    pub boundary_groups: u32,
    pub boundary_voxels: u32,
    pub split_to_tiled_error: f32,
    pub split_matches_tiled: bool,
    pub measurement: Measurement,
}

pub(crate) struct XSlabComparison {
    pub starting_step: u32,
    pub include_40: bool,
    pub sample_count: usize,
    pub steps_per_submission: u32,
}

pub(crate) struct MixedBoundaryFixture {
    model: MixedModel,
    initial: Vec<MixedCell>,
    reference: Vec<MixedCell>,
    totals: [Inventory; 2],
    pub(crate) field_preparation: Duration,
    pub(crate) scalar_reference: Duration,
    #[cfg(target_arch = "wasm32")]
    pub(crate) gpu_readback: Duration,
}

struct MixedBoundaryPlan {
    partition: ChamberPartition,
    wider: Vec<(u32, ChamberPartition, [wgpu::BindGroup; 2])>,
}

impl MixedBoundaryPlan {
    fn new(gpu: &Gpu, field: &Field, model: MixedModel, reserved_bands: u32) -> Self {
        let size = model.size();
        let wider = (1..=reserved_bands)
            .map(|reserved| {
                (
                    reserved,
                    ChamberPartition::with_reserved_x_tiles(size, reserved),
                    field.growth_groups_with_model(gpu, &model.with_reserved_x_tiles(reserved)),
                )
            })
            .collect();
        Self {
            partition: ChamberPartition::new(size),
            wider,
        }
    }

    fn dispatches<'a>(
        &'a self,
        size: u32,
        kernels: [&'a ComputeKernel; 3],
    ) -> Vec<GrowthDispatch<'a>> {
        let mut dispatches = Vec::from(GrowthDispatch::boundary_paths(
            size,
            kernels,
            self.partition,
        ));
        dispatches.extend(self.wider.iter().map(|(_, partition, groups)| {
            GrowthDispatch::ChamberPartition {
                tiled: kernels[1],
                boundary: kernels[2],
                partition: *partition,
                groups: Some(groups),
            }
        }));
        dispatches
    }
}

pub(crate) enum BoundaryPreparation {
    Scalar,
    #[cfg(target_arch = "wasm32")]
    CompareScalar,
    #[cfg(target_arch = "wasm32")]
    CompareGpu,
    #[cfg(target_arch = "wasm32")]
    ProbeOrder {
        warmup_rounds: usize,
        previous_growth: bool,
    },
    #[cfg(target_arch = "wasm32")]
    Confirm {
        baseline: usize,
        minimum_lead: f64,
    },
}

#[cfg(target_arch = "wasm32")]
pub(crate) struct BoundaryFixtureFields {
    pub initial: Vec<ChamberCell>,
    pub reference: Vec<ChamberCell>,
}

#[cfg(target_arch = "wasm32")]
pub(crate) struct BoundaryConfirmation {
    pub comparisons: [Measurement; 3],
    pub wall: Duration,
}

pub struct BoundaryTimings {
    pub field_preparation: Duration,
    pub scalar_reference: Duration,
    pub coverage: Duration,
    pub sampling: Duration,
    pub validation: Duration,
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn measure_chamber_boundary(
    gpu: &Gpu,
    grids: &[u32],
) -> Result<Vec<BoundaryBenchmark>, String> {
    let [direct, tiled] = gpu.chamber_kernels().await?;
    let boundary = gpu.chamber_boundary_kernel().await?;
    measure_boundary_fields(gpu, [&direct, &tiled, &boundary], grids).await
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn measure_mixed_boundary(
    gpu: &Gpu,
    grids: &[u32],
) -> Result<Vec<BoundaryBenchmark>, String> {
    let [direct, tiled] = gpu.mixed_kernels().await?;
    let boundary = gpu.mixed_boundary_kernel().await?;
    let kernels = [&direct, &tiled, &boundary];
    let mut reports = Vec::with_capacity(grids.len());
    for &size in grids {
        reports.push(measure_mixed_boundary_field(gpu, kernels, size, None).await?);
    }
    Ok(reports)
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn measure_mixed_x_slab(
    gpu: &Gpu,
    starting_step: u32,
    include_40: bool,
) -> Result<BoundaryBenchmark, String> {
    let [direct, tiled] = gpu.mixed_kernels().await?;
    let boundary = gpu.mixed_boundary_kernel().await?;
    measure_mixed_boundary_field(
        gpu,
        [&direct, &tiled, &boundary],
        X_SLAB_EDGE,
        Some(XSlabComparison {
            starting_step,
            include_40,
            sample_count: TUNING_SAMPLES,
            steps_per_submission: STEPS,
        }),
    )
    .await
}

pub(crate) async fn measure_mixed_boundary_field(
    gpu: &Gpu,
    kernels: [&ComputeKernel; 3],
    size: u32,
    x_slab: Option<XSlabComparison>,
) -> Result<BoundaryBenchmark, String> {
    let starting_step = x_slab
        .as_ref()
        .map_or(GROWN_STEPS, |options| options.starting_step);
    if x_slab.is_some() && (size != X_SLAB_EDGE || !X_SLAB_START_STEPS.contains(&starting_step)) {
        return Err(format!(
            "The fixed X-slab benchmark uses the {X_SLAB_EDGE}³ field at step 0, 96, or 120."
        ));
    }
    let fixture = prepare_mixed_boundary_fixture(size, starting_step, None).await?;
    let mut report = measure_prepared_mixed_boundary(gpu, kernels, &fixture, x_slab, None).await?;
    report.timings.field_preparation = fixture.field_preparation;
    report.timings.scalar_reference = fixture.scalar_reference;
    Ok(report)
}

pub(crate) async fn prepare_mixed_boundary_fixture(
    size: u32,
    starting_step: u32,
    gpu_growth: Option<(&Gpu, &ComputeKernel)>,
) -> Result<MixedBoundaryFixture, String> {
    let started = Instant::now();
    let model = MixedModel::for_pair(size, DEFAULT_TURN, MixedPair::HaliteBeryl)?;
    let mut initial = model.seed(mixed::DEFAULT_LEVELS)?;
    let totals = mixed::inventories(&initial);
    let mut scratch = vec![MixedCell::default(); initial.len()];
    #[cfg(target_arch = "wasm32")]
    let mut gpu_readback = Duration::ZERO;
    if let Some((gpu, kernel)) = gpu_growth {
        let mut field = Field::from_model::<MixedCell>(gpu, size, &model);
        field.upload(gpu, &initial);
        for step in (0..starting_step).step_by(STEPS as usize) {
            let mut encoder = gpu.encoder("Prepare mixed calibration field");
            field.encode(
                &mut encoder,
                kernel,
                (starting_step - step).min(STEPS),
                None,
            );
            gpu.queue.submit([encoder.finish()]);
            gpu.finish().await?;
        }
        #[cfg(target_arch = "wasm32")]
        let read_started = Instant::now();
        initial = field.read_as(gpu).await?;
        #[cfg(target_arch = "wasm32")]
        {
            gpu_readback = read_started.elapsed();
        }
    } else {
        grow_benchmark_field(
            &mut initial,
            &mut scratch,
            starting_step,
            |field, scratch, steps| {
                model.advance(field, scratch, steps);
            },
        )
        .await;
    }
    mixed::measure(totals, &initial)?;
    let field_prepared = Instant::now();
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    mixed::measure(totals, &reference)?;
    Ok(MixedBoundaryFixture {
        model,
        initial,
        reference,
        totals,
        field_preparation: field_prepared - started,
        scalar_reference: field_prepared.elapsed(),
        #[cfg(target_arch = "wasm32")]
        gpu_readback,
    })
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn compare_mixed_boundary_fixtures(
    scalar: &MixedBoundaryFixture,
    gpu: &MixedBoundaryFixture,
) -> Result<(f32, f32, [f64; 2], [f64; 2]), String> {
    let (_, scalar_drift) = mixed::measure(scalar.totals, &scalar.initial)?;
    let (_, gpu_drift) = mixed::measure(scalar.totals, &gpu.initial)?;
    let start_error = mixed::max_difference(&scalar.initial, &gpu.initial);
    let reference_error = mixed::max_difference(&scalar.reference, &gpu.reference);
    if start_error > FIELD_TOLERANCE || reference_error > FIELD_TOLERANCE {
        return Err(format!(
            "GPU preparation exceeded the field tolerance. Starting field {start_error:.3e}, Rust reference {reference_error:.3e}."
        ));
    }
    Ok((start_error, reference_error, scalar_drift, gpu_drift))
}

pub(crate) async fn measure_prepared_mixed_boundary(
    gpu: &Gpu,
    kernels: [&ComputeKernel; 3],
    fixture: &MixedBoundaryFixture,
    x_slab: Option<XSlabComparison>,
    snapshot: Option<&wgpu::Buffer>,
) -> Result<BoundaryBenchmark, String> {
    let compare_x_slab = x_slab.is_some();
    let starting_step = x_slab
        .as_ref()
        .map_or(GROWN_STEPS, |options| options.starting_step);
    let sampling = x_slab.as_ref().map_or_else(
        || Sampling::standard(TUNING_SAMPLES),
        |options| Sampling {
            steps_per_submission: options.steps_per_submission,
            ..Sampling::standard(options.sample_count)
        },
    );
    let reserved_bands = x_slab.map_or(0, |options| 1 + u32::from(options.include_40));
    let MixedBoundaryFixture {
        model,
        initial,
        reference,
        totals,
        ..
    } = fixture;
    let size = model.size();
    let coverage_started = Instant::now();
    let mut field = Field::from_model::<MixedCell>(gpu, size, model);
    let plan = MixedBoundaryPlan::new(gpu, &field, *model, reserved_bands);
    let dispatches = plan.dispatches(size, kernels);
    let partition = plan.partition;
    let input = snapshot.map_or(
        SampleSource::Host(initial.as_slice()),
        SampleSource::Snapshot,
    );
    let mut scratch = vec![MixedCell::default(); initial.len()];
    let mut one_step = initial.clone();
    model.advance(&mut one_step, &mut scratch, 1);
    scratch.fill(bytemuck::cast([f32::NAN; 4]));
    for dispatch in &dispatches[2..] {
        let covered = check_split_coverage(gpu, &mut field, input, dispatch, &scratch).await?;
        let (coverage_error, _) = validate_mixed(*totals, &one_step, &covered)
            .map_err(|error| format!("{size}³ boundary coverage failed: {error}"))?;
        if coverage_error > FIELD_TOLERANCE {
            return Err(format!(
                "{size}³ boundary coverage disagrees with Rust by {coverage_error:.3e}."
            ));
        }
    }
    drop((one_step, scratch));
    let coverage_checked = Instant::now();

    let mut tiled_field = Vec::new();
    let mut split_checks = vec![(0.0, false); dispatches.len() - 2];
    let DispatchMeasurements {
        mut measurements,
        sampling,
        validation,
    } = measure_dispatches(
        gpu,
        &mut field,
        |_| input,
        &dispatches,
        sampling,
        |index, output| {
            let (error, drift) = validate_mixed(*totals, reference, output)?;
            if error > FIELD_TOLERANCE {
                return Err(format!(
                    "CPU validation failed on {size}³ with error {error:.3e}."
                ));
            }
            if index == 1 {
                tiled_field.extend_from_slice(output);
            } else if index >= 2 {
                let partition = if index == 2 {
                    partition
                } else {
                    plan.wider[index - 3].1
                };
                let error = mixed::max_difference(&tiled_field, output);
                let matches = compare_split_output(size, partition, &tiled_field, output, error)?;
                if compare_x_slab && !matches {
                    return Err(format!(
                        "Fixed X-slab path {index} differs from full tiling."
                    ));
                }
                split_checks[index - 2] = (error, matches);
            }
            Ok((error, drift))
        },
    )
    .await?;

    let (split_to_tiled_error, split_matches_tiled) = split_checks[0];
    let wider_x = plan
        .wider
        .iter()
        .zip(split_checks.into_iter().skip(1))
        .zip(measurements.drain(3..))
        .map(
            |(((reserved, wider, _), (error, matches)), measurement)| WiderXBoundary {
                starting_step,
                reserved_x_tiles: *reserved,
                interior_groups: wider.interior_groups,
                boundary_groups: wider.boundary_groups(),
                boundary_voxels: wider.boundary_voxels,
                split_to_tiled_error: error,
                split_matches_tiled: matches,
                measurement,
            },
        )
        .collect();
    Ok(BoundaryBenchmark {
        interior_groups: partition.interior_groups,
        boundary_groups: partition.boundary_groups(),
        boundary_voxels: partition.boundary_voxels,
        boundary_workgroup: kernels[2].workgroup_label(),
        comparisons: measurements.try_into().expect("one measurement per path"),
        split_to_tiled_error,
        split_matches_tiled,
        wider_x,
        timings: BoundaryTimings {
            field_preparation: Duration::ZERO,
            scalar_reference: Duration::ZERO,
            coverage: coverage_checked - coverage_started,
            sampling,
            validation,
        },
        #[cfg(target_arch = "wasm32")]
        fixture: None,
        #[cfg(target_arch = "wasm32")]
        confirmation: None,
    })
}

#[cfg(target_arch = "wasm32")]
pub(crate) async fn upload_mixed_boundary_snapshot(
    gpu: &Gpu,
    fixture: &MixedBoundaryFixture,
    existing: Option<wgpu::Buffer>,
) -> Result<wgpu::Buffer, String> {
    gpu.finish().await?;
    let bytes = bytemuck::cast_slice(&fixture.initial);
    let size = bytes.len() as u64;
    // Keep the snapshot on the same storage-buffer path as the growth fields.
    // Radeon WebGPU reads reproduced corruption with copy-only usage.
    let snapshot = existing.unwrap_or_else(|| {
        crate::gpu::buffer(
            &gpu.device,
            "Halite–beryl calibration snapshot",
            size,
            wgpu::BufferUsages::STORAGE
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::COPY_DST,
        )
    });
    if snapshot.size() != size {
        return Err("The snapshot size differs from the starting field.".into());
    }
    gpu.queue.write_buffer(&snapshot, 0, bytes);
    gpu.queue.submit([]);
    gpu.finish().await?;
    Ok(snapshot)
}

#[cfg(target_arch = "wasm32")]
pub(crate) async fn verify_reused_mixed_boundary(
    gpu: &Gpu,
    kernels: [&ComputeKernel; 3],
    cached: &MixedBoundaryFixture,
    rebuilt: &MixedBoundaryFixture,
    snapshot: Option<&wgpu::Buffer>,
    steps_per_submission: u32,
) -> Result<(usize, usize, usize), String> {
    let bytes = bytemuck::cast_slice::<MixedCell, u8>;
    if bytes(&cached.initial) != bytes(&rebuilt.initial)
        || bytes(&cached.reference) != bytes(&rebuilt.reference)
    {
        return Err(
            "The cached starting field or scalar reference differs from the rebuild.".into(),
        );
    }
    let size = cached.model.size();
    let mut field = Field::from_model::<MixedCell>(gpu, size, &cached.model);
    let plan = MixedBoundaryPlan::new(gpu, &field, cached.model, 2);
    let dispatches = plan.dispatches(size, kernels);
    let cached_input = snapshot.map_or(
        SampleSource::Host(cached.initial.as_slice()),
        SampleSource::Snapshot,
    );
    let rebuilt_input = SampleSource::Host(rebuilt.initial.as_slice());
    for input in [cached_input, rebuilt_input] {
        input.restore(gpu, &mut field, None);
        let restored = field.read_as::<MixedCell>(gpu).await?;
        if bytes(&restored) != bytes(&rebuilt.initial) {
            return Err("The GPU restored different starting bytes.".into());
        }
    }
    for (index, dispatch) in dispatches.iter().enumerate() {
        let expected =
            read_dispatch_output(gpu, &mut field, rebuilt_input, dispatch, STEPS).await?;
        let actual = read_dispatch_output(
            gpu,
            &mut field,
            cached_input,
            dispatch,
            steps_per_submission,
        )
        .await?;
        if bytes(&actual) != bytes(&expected) {
            return Err(format!(
                "Cached X slab path {index} differs from the host-upload result."
            ));
        }
    }
    Ok((
        size_of_val(cached.initial.as_slice()),
        size_of_val(cached.reference.as_slice()),
        dispatches.len(),
    ))
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn measure_direct_chamber(
    chamber: &mut DirectChamber,
    grids: &[u32],
    report: impl FnMut(&'static str, std::time::Duration) + Send,
) -> Result<Vec<BoundaryBenchmark>, String> {
    let (gpu, kernels) = chamber.benchmark_resources(report).await?;
    measure_boundary_fields(gpu, kernels, grids).await
}

#[cfg(not(target_arch = "wasm32"))]
async fn measure_boundary_fields(
    gpu: &Gpu,
    kernels: [&ComputeKernel; 3],
    grids: &[u32],
) -> Result<Vec<BoundaryBenchmark>, String> {
    let mut reports = Vec::with_capacity(grids.len());
    for &size in grids {
        reports.push(
            measure_boundary_field(
                gpu,
                kernels,
                ChamberModel::new(size, DEFAULT_TURN)?,
                TUNING_SAMPLES,
                BoundaryPreparation::Scalar,
                None,
            )
            .await?,
        );
    }
    Ok(reports)
}

pub(crate) async fn measure_boundary_field(
    gpu: &Gpu,
    [direct, tiled, boundary]: [&ComputeKernel; 3],
    model: ChamberModel,
    sample_count: usize,
    preparation: BoundaryPreparation,
    resident: Option<(&Field, [Inventory; 3])>,
) -> Result<BoundaryBenchmark, String> {
    let started = Instant::now();
    let size = model.size();
    let (mut initial, totals, snapshot) = if let Some((source, totals)) = resident {
        let (snapshot, cells) = source.snapshot_as(gpu).await?;
        (cells, totals, Some(snapshot))
    } else {
        let cells = model.seed(chamber::DEFAULT_LEVELS)?;
        let totals = chamber::inventories(&cells);
        (cells, totals, None)
    };
    let mut scratch = vec![ChamberCell::default(); initial.len()];
    let prepared_field = match preparation {
        _ if snapshot.is_some() => None,
        #[cfg(target_arch = "wasm32")]
        BoundaryPreparation::CompareGpu => {
            let mut field = Field::from_model::<ChamberCell>(gpu, size, &model);
            field.upload(gpu, &initial);
            let mut encoder = gpu.encoder("Prepare calibration field");
            field.encode(&mut encoder, direct, GROWN_STEPS, None);
            gpu.queue.submit([encoder.finish()]);
            initial = field.read_as(gpu).await?;
            Some(field)
        }
        _ => {
            grow_benchmark_field(
                &mut initial,
                &mut scratch,
                GROWN_STEPS,
                |field, scratch, steps| {
                    model.advance(field, scratch, steps);
                },
            )
            .await;
            None
        }
    };
    chamber::measure(totals, &initial)?;
    let field_prepared = Instant::now();
    let mut reference = initial.clone();
    model.advance(&mut reference, &mut scratch, STEPS);
    chamber::measure(totals, &reference)?;
    let reference_ready = Instant::now();

    let partition = ChamberPartition::new(size);
    let dispatches = GrowthDispatch::boundary_paths(size, [direct, tiled, boundary], partition);
    let mut field =
        prepared_field.unwrap_or_else(|| Field::from_model::<ChamberCell>(gpu, size, &model));
    // An unwritten voxel must be detectable even in uniform liquid.
    scratch.fill(
        [Cell {
            dissolved: f32::NAN,
            solid: f32::NAN,
        }; 3],
    );
    let input = |_: &ComputeKernel| match &snapshot {
        Some(snapshot) => SampleSource::Snapshot(snapshot),
        None => SampleSource::Host(initial.as_slice()),
    };
    let covered =
        check_split_coverage(gpu, &mut field, input(tiled), &dispatches[2], &scratch).await?;
    chamber::measure(totals, &covered)
        .map_err(|error| format!("{size}³ boundary coverage failed: {error}"))?;
    drop(covered);
    drop(scratch);
    let coverage_checked = Instant::now();

    let mut tiled_field = Vec::new();
    let mut split_to_tiled_error = 0.0_f32;
    let mut split_matches_tiled = true;
    let mut validate = |i, output: &[ChamberCell]| {
        let (error, drift) = validate_chamber(totals, &reference, output)?;
        if error > FIELD_TOLERANCE {
            return Err(format!(
                "CPU validation failed on {size}³ with error {error:.3e}."
            ));
        }
        match i {
            1 => {
                tiled_field.clear();
                tiled_field.extend_from_slice(output);
            }
            2 => {
                let error = chamber::max_difference(&tiled_field, output);
                let matches = compare_split_output(size, partition, &tiled_field, output, error)?;
                split_to_tiled_error = split_to_tiled_error.max(error);
                split_matches_tiled &= matches;
            }
            _ => {}
        }
        Ok((error, drift))
    };
    let sampling = match preparation {
        #[cfg(target_arch = "wasm32")]
        BoundaryPreparation::ProbeOrder {
            warmup_rounds,
            previous_growth,
        } => {
            if previous_growth {
                field.upload(gpu, &initial);
                let mut encoder = gpu.encoder("Run growth before the calibration probe");
                field.encode(&mut encoder, direct, GROWN_STEPS, None);
                gpu.queue.submit([encoder.finish()]);
            }
            // Sample uploads restore the same starting bytes after this queue control.
            gpu.finish().await?;
            Sampling {
                warmup: warmup_rounds,
                ..Sampling::standard(sample_count)
            }
        }
        _ => Sampling::standard(sample_count),
    };
    let dispatch_timings =
        measure_dispatches(gpu, &mut field, input, &dispatches, sampling, &mut validate).await?;
    #[cfg(target_arch = "wasm32")]
    let confirmation = if let BoundaryPreparation::Confirm {
        baseline,
        minimum_lead,
    } = preparation
    {
        let timings = dispatch_timings
            .measurements
            .iter()
            .map(|measurement| {
                measurement
                    .gpu_ms
                    .filter(|ms| ms.is_finite() && *ms > 0.0)
                    .ok_or_else(|| "Confirmation requires validated GPU pass timings.".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        let reference = timings[baseline];
        let fastest = timings.into_iter().fold(reference, f64::min);
        if (reference - fastest) / reference >= minimum_lead {
            let started = Instant::now();
            let repeat = measure_dispatches(
                gpu,
                &mut field,
                input,
                &dispatches,
                Sampling::standard(sample_count),
                &mut validate,
            )
            .await?;
            Some(BoundaryConfirmation {
                comparisons: repeat
                    .measurements
                    .try_into()
                    .expect("one measurement per path"),
                wall: started.elapsed(),
            })
        } else {
            None
        }
    } else {
        None
    };
    Ok(BoundaryBenchmark {
        wider_x: Vec::new(),
        interior_groups: partition.interior_groups,
        boundary_groups: partition.boundary_groups(),
        boundary_voxels: partition.boundary_voxels,
        boundary_workgroup: boundary.workgroup_label(),
        comparisons: dispatch_timings
            .measurements
            .try_into()
            .expect("one measurement per path"),
        split_to_tiled_error,
        split_matches_tiled,
        timings: BoundaryTimings {
            field_preparation: field_prepared - started,
            scalar_reference: reference_ready - field_prepared,
            coverage: coverage_checked - reference_ready,
            sampling: dispatch_timings.sampling,
            validation: dispatch_timings.validation,
        },
        #[cfg(target_arch = "wasm32")]
        fixture: (!matches!(preparation, BoundaryPreparation::Scalar))
            .then_some(BoundaryFixtureFields { initial, reference }),
        #[cfg(target_arch = "wasm32")]
        confirmation,
    })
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
    pair: MixedPair,
) -> Result<Vec<Measurement>, String> {
    let model = MixedModel::for_pair(size, DEFAULT_TURN, pair)?;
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
        .is_some_and(|&kernel| std::ptr::eq(kernel, gpu.direct()))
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
    mut field: Field,
    input: impl Fn(&ComputeKernel) -> &'a [C],
    kernels: &[&ComputeKernel],
    sample_count: usize,
    mut validate: impl FnMut(&ComputeKernel, &[C]) -> Result<(f32, f64), String>,
) -> Result<Vec<Measurement>, String> {
    let dispatches: Vec<_> = kernels
        .iter()
        .map(|&kernel| GrowthDispatch::Kernel {
            kernel,
            coverage_edge: field.size,
        })
        .collect();
    let timings = measure_dispatches(
        gpu,
        &mut field,
        |kernel| SampleSource::Host(input(kernel)),
        &dispatches,
        Sampling::standard(sample_count),
        |i, output| validate(kernels[i], output),
    )
    .await?;
    Ok(timings.measurements)
}

enum GrowthDispatch<'a> {
    Kernel {
        kernel: &'a ComputeKernel,
        coverage_edge: u32,
    },
    ChamberPartition {
        tiled: &'a ComputeKernel,
        boundary: &'a ComputeKernel,
        partition: ChamberPartition,
        groups: Option<&'a [wgpu::BindGroup; 2]>,
    },
}

impl<'a> GrowthDispatch<'a> {
    fn boundary_paths(
        size: u32,
        [direct, tiled, boundary]: [&'a ComputeKernel; 3],
        partition: ChamberPartition,
    ) -> [Self; 3] {
        [
            Self::Kernel {
                kernel: direct,
                coverage_edge: size,
            },
            Self::Kernel {
                kernel: tiled,
                coverage_edge: size,
            },
            Self::ChamberPartition {
                tiled,
                boundary,
                partition,
                groups: None,
            },
        ]
    }

    fn input_kernel(&self) -> &'a ComputeKernel {
        match self {
            Self::Kernel { kernel, .. } => kernel,
            Self::ChamberPartition { tiled, .. } => tiled,
        }
    }

    fn encode(
        &self,
        field: &mut Field,
        encoder: &mut wgpu::CommandEncoder,
        steps: u32,
        timestamps: Option<wgpu::ComputePassTimestampWrites<'_>>,
    ) {
        match *self {
            Self::Kernel {
                kernel,
                coverage_edge,
            } => field.encode_for_edge(encoder, kernel, coverage_edge, steps, timestamps),
            Self::ChamberPartition {
                tiled,
                boundary,
                partition,
                groups,
            } => field.encode_chamber_partition(
                encoder,
                [tiled, boundary],
                partition,
                groups,
                steps,
                timestamps,
            ),
        }
    }

    async fn submit_sample(
        &self,
        gpu: &Gpu,
        field: &mut Field,
        mut encoder: wgpu::CommandEncoder,
        steps_per_submission: u32,
        timer: Option<&Timer>,
    ) -> Result<Instant, String> {
        self.encode(
            field,
            &mut encoder,
            steps_per_submission,
            timer.map(Timer::writes),
        );
        let commands = encoder.finish();
        let started = Instant::now();
        gpu.queue.submit([commands]);
        for pass in 1..STEPS / steps_per_submission {
            gpu.finish().await?;
            let mut encoder = gpu.encoder("Continue growth sample");
            self.encode(
                field,
                &mut encoder,
                steps_per_submission,
                timer.map(|timer| timer.pass_writes(pass)),
            );
            gpu.queue.submit([encoder.finish()]);
        }
        Ok(started)
    }
}

struct DispatchMeasurements {
    measurements: Vec<Measurement>,
    sampling: Duration,
    validation: Duration,
}

struct Sampling {
    warmup: usize,
    samples: usize,
    steps_per_submission: u32,
}

impl Sampling {
    fn standard(samples: usize) -> Self {
        Self {
            warmup: 1,
            samples,
            steps_per_submission: STEPS,
        }
    }
}

#[derive(Clone, Copy)]
enum SampleSource<'a, C> {
    Host(&'a [C]),
    Snapshot(&'a wgpu::Buffer),
}

impl<C: bytemuck::Pod> SampleSource<'_, C> {
    fn restore(self, gpu: &Gpu, field: &mut Field, encoder: Option<&mut wgpu::CommandEncoder>) {
        match (self, encoder) {
            (Self::Host(cells), encoder) => {
                field.upload(gpu, cells);
                if encoder.is_none() {
                    gpu.queue.submit([]);
                }
            }
            (Self::Snapshot(snapshot), Some(encoder)) => field.restore_snapshot(encoder, snapshot),
            (Self::Snapshot(snapshot), None) => {
                let mut encoder = gpu.encoder("Restore calibration snapshot");
                field.restore_snapshot(&mut encoder, snapshot);
                gpu.queue.submit([encoder.finish()]);
            }
        }
    }
}

async fn check_split_coverage<C: bytemuck::Pod>(
    gpu: &Gpu,
    field: &mut Field,
    input: SampleSource<'_, C>,
    dispatch: &GrowthDispatch<'_>,
    sentinel: &[C],
) -> Result<Vec<C>, String> {
    gpu.queue
        .write_buffer(&field.buffers[1], 0, bytemuck::cast_slice(sentinel));
    let mut encoder = gpu.encoder("Check chamber partition coverage");
    input.restore(gpu, field, Some(&mut encoder));
    dispatch.encode(field, &mut encoder, 1, None);
    gpu.queue.submit([encoder.finish()]);
    field.read_as(gpu).await
}

fn compare_split_output<C: bytemuck::Pod>(
    size: u32,
    partition: ChamberPartition,
    tiled: &[C],
    split: &[C],
    error: f32,
) -> Result<bool, String> {
    let matches = bytemuck::cast_slice::<_, u8>(tiled) == bytemuck::cast_slice::<_, u8>(split);
    if error > FIELD_TOLERANCE || (partition.boundary_voxels == 0 && !matches) {
        return Err(format!(
            "Split growth disagrees with tiled growth on {size}³ by {error:.3e}."
        ));
    }
    Ok(matches)
}

async fn measure_dispatches<'a, C: bytemuck::Pod>(
    gpu: &Gpu,
    field: &mut Field,
    input: impl Fn(&ComputeKernel) -> SampleSource<'a, C>,
    dispatches: &[GrowthDispatch<'_>],
    Sampling {
        warmup,
        samples,
        steps_per_submission,
    }: Sampling,
    mut validate: impl FnMut(usize, &[C]) -> Result<(f32, f64), String>,
) -> Result<DispatchMeasurements, String> {
    let started = Instant::now();
    let timer = Timer::for_passes(gpu, STEPS / steps_per_submission);
    let count = dispatches.len();
    let mut timings = vec![Vec::with_capacity(samples); count];
    let mut gpu_timings = vec![Vec::with_capacity(samples); count];
    for sample in 0..warmup + samples {
        // Rotate the first kernel so each path runs at different points in the round.
        let offset = if count > samples {
            sample * count / (samples + 1)
        } else {
            sample
        };
        for order in 0..count {
            let i = (order + offset) % count;
            let dispatch = &dispatches[i];
            input(dispatch.input_kernel()).restore(gpu, field, None);
            gpu.finish().await?;
            let start = dispatch
                .submit_sample(
                    gpu,
                    field,
                    gpu.encoder("Measure growth"),
                    steps_per_submission,
                    timer.as_ref(),
                )
                .await?;
            gpu.finish().await?;
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            if sample >= warmup {
                timings[i].push(elapsed);
                if let Some(timer) = &timer
                    && let Some(ms) = timer.read_ms(gpu).await?
                {
                    gpu_timings[i].push(ms);
                }
            }
        }
    }
    let samples_completed = Instant::now();
    // Compare every kernel on a separate run after the timed samples.
    let mut results = Vec::with_capacity(count);
    for (i, dispatch) in dispatches.iter().enumerate() {
        let output = read_dispatch_output(
            gpu,
            field,
            input(dispatch.input_kernel()),
            dispatch,
            steps_per_submission,
        )
        .await?;
        let (error, drift) = validate(i, &output)?;
        results.push(summarize(
            &mut timings[i],
            &mut gpu_timings[i],
            error,
            drift,
        ));
    }
    Ok(DispatchMeasurements {
        measurements: results,
        sampling: samples_completed - started,
        validation: samples_completed.elapsed(),
    })
}

async fn read_dispatch_output<C: bytemuck::Pod>(
    gpu: &Gpu,
    field: &mut Field,
    input: SampleSource<'_, C>,
    dispatch: &GrowthDispatch<'_>,
    steps_per_submission: u32,
) -> Result<Vec<C>, String> {
    let mut encoder = gpu.encoder("Validate timed kernel");
    input.restore(gpu, field, Some(&mut encoder));
    dispatch
        .submit_sample(gpu, field, encoder, steps_per_submission, None)
        .await?;
    field.read_as(gpu).await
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
    for (index, kernel) in [gpu.direct(), gpu.tiled()].into_iter().enumerate() {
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
    let direct = solve(gpu.direct()).await?;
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
