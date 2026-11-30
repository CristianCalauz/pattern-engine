use web_time::Instant;

use crate::gpu::{Field, Gpu, Kernel, Timer};
use crate::model::{
    Cell, DEFAULT_SALT, DEFAULT_TURN, Model, advance_cpu, inventory, max_difference,
};

pub const STEPS: u32 = 24;
pub const SAMPLES: usize = 5;
pub const FIELD_TOLERANCE: f32 = 2e-4;
pub const MASS_TOLERANCE: f64 = 2e-6;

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
    let gpu_ms = (gpu.len() == wall.len()).then(|| gpu[gpu.len() / 2]);
    Measurement {
        median_ms: wall[wall.len() / 2],
        span_ms: (wall[0], wall[wall.len() - 1]),
        gpu_ms,
        max_error,
        mass_drift,
    }
}

#[cfg(target_arch = "wasm32")]
async fn yield_before_cpu_sample() {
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

pub async fn run(gpu: &Gpu, size: u32) -> Result<Benchmark, String> {
    let model = Model::new(size, DEFAULT_TURN)?;
    let initial = model.seed(DEFAULT_SALT)?;
    let total = inventory(&initial);
    let mut reference = initial.clone();
    let mut scratch = vec![Cell::default(); initial.len()];
    let mut timings = [0.0; SAMPLES];
    advance_cpu(model, &mut reference, &mut scratch, STEPS);
    for ms in &mut timings {
        #[cfg(target_arch = "wasm32")]
        yield_before_cpu_sample().await;
        reference.copy_from_slice(&initial);
        let start = Instant::now();
        advance_cpu(model, &mut reference, &mut scratch, STEPS);
        *ms = start.elapsed().as_secs_f64() * 1000.0;
    }
    let cpu = summarize(
        &mut timings,
        &mut [],
        0.0,
        inventory(&reference) / total - 1.0,
    );

    let mut field = Field::new(gpu, model);
    let timer = Timer::new(gpu);
    let mut timings = [[0.0; SAMPLES]; 2];
    let mut gpu_timings = [Vec::new(), Vec::new()];
    let mut differences = [0.0; 2];
    let mut drifts = [0.0; 2];
    for sample in 0..=SAMPLES {
        // Swap kernel order on odd samples to reduce ordering and clock bias.
        for order in 0..2 {
            let i = (order + sample) % 2;
            let kernel = [Kernel::Direct, Kernel::Tiled][i];
            field.reset(gpu, model, &initial);
            gpu.queue.submit([]);
            gpu.finish().await?;
            let mut encoder = gpu.encoder("Measure growth");
            field.encode(
                gpu,
                &mut encoder,
                kernel,
                STEPS,
                timer.as_ref().map(Timer::writes),
            );
            let commands = encoder.finish();
            let start = Instant::now();
            gpu.queue.submit([commands]);
            gpu.finish().await?;
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            if sample > 0 {
                timings[i][sample - 1] = elapsed;
                if let Some(timer) = &timer
                    && let Some(ms) = timer.read_ms(gpu).await?
                {
                    gpu_timings[i].push(ms);
                }
            }
            if sample == SAMPLES {
                let result = field.read(gpu).await?;
                differences[i] = max_difference(&reference, &result);
                drifts[i] = inventory(&result) / total - 1.0;
            }
        }
    }
    let [direct, tiled] = std::array::from_fn(|i| {
        summarize(
            &mut timings[i],
            &mut gpu_timings[i],
            differences[i],
            drifts[i],
        )
    });
    Ok(Benchmark {
        size,
        cpu,
        direct,
        tiled,
    })
}

pub async fn verify(
    gpu: &Gpu,
    size: u32,
    angle: f32,
    steps: u32,
) -> Result<(f32, f32, f64), String> {
    let model = Model::new(size, angle)?;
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
    for (index, kernel) in [Kernel::Direct, Kernel::Tiled].into_iter().enumerate() {
        field.reset(gpu, model, &initial);
        let mut encoder = gpu.encoder("Verify stencil output");
        field.encode(gpu, &mut encoder, kernel, steps, None);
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
