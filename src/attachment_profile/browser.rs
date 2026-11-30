use wasm_bindgen::prelude::*;
use web_time::Instant;

use super::{
    LayerProfile, SAMPLES, WARMUPS, decode,
    fused::FusedProfile,
    validation::{scalar_profile, verify_counts, verify_flow},
};
use crate::{
    gpu::{self, Gpu, Timer},
    model::{Cell, Model},
};

#[wasm_bindgen(getter_with_clone)]
pub struct WasmPairedProfileAdapter {
    pub name: String,
    pub backend: String,
    pub timestamp_query_enabled: bool,
}

impl WasmPairedProfileAdapter {
    pub(crate) fn new(gpu: &Gpu) -> Self {
        let info = gpu.adapter.get_info();
        Self {
            name: info.name,
            backend: format!("{:?}", info.backend),
            timestamp_query_enabled: gpu
                .device
                .features()
                .contains(wgpu::Features::TIMESTAMP_QUERY),
        }
    }
}

#[wasm_bindgen(getter_with_clone)]
pub struct WasmPairedProfileMeasurement {
    pub field_sha256: Option<String>,
    pub sample_count: usize,
    pub warmup_count: usize,
    pub packed_readback_bytes: u32,
    pub min_ms: f64,
    pub median_ms: f64,
    pub max_ms: f64,
    pub min_gpu_us: Option<f64>,
    pub median_gpu_us: Option<f64>,
    pub max_gpu_us: Option<f64>,
    pub max_flow_error: f64,
}

pub(crate) async fn field_sha256(cells: &[Cell]) -> Option<String> {
    let crypto = web_sys::window()?.crypto().ok()?;
    let digest = crypto
        .subtle()
        .digest_with_str_and_u8_array("SHA-256", bytemuck::cast_slice(cells))
        .ok()?;
    let digest = wasm_bindgen_futures::JsFuture::from(digest).await.ok()?;
    let bytes: [u8; 32] = js_sys::Uint8Array::new(&digest).to_vec().try_into().ok()?;
    Some(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

#[derive(Default)]
struct Samples {
    wall: Vec<f64>,
    gpu: Vec<f64>,
    max_error: f64,
}

fn range(samples: &mut [f64]) -> [f64; 3] {
    samples.sort_by(f64::total_cmp);
    [
        samples[0],
        samples[samples.len() / 2],
        samples[samples.len() - 1],
    ]
}

pub(crate) async fn measure(
    gpu: &Gpu,
    layout: &wgpu::BindGroupLayout,
    field: &wgpu::BindGroup,
    model: Model,
    cells: &[Cell],
    counts: &LayerProfile,
    flow: &LayerProfile,
) -> Result<[WasmPairedProfileMeasurement; 2], String> {
    let (expected_counts, _) = model.attachment_profile(cells);
    let expected_flow = scalar_profile(model, cells);
    let scope = gpu.device.push_error_scope(wgpu::ErrorFilter::Validation);
    let fused = FusedProfile::new(&gpu.device, layout, model.size());
    let timer = Timer::paired(gpu);
    let count_bytes = counts.output.size();
    let staging = gpu::buffer(
        &gpu.device,
        "Paired benchmark readback",
        count_bytes + flow.output.size(),
        wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
    );
    if let Some(error) = scope.pop().await {
        return Err(format!(
            "The paired profile benchmark could not start. {error}"
        ));
    }

    let mut histories: [Samples; 2] = std::array::from_fn(|_| Samples::default());
    for round in 0..WARMUPS + SAMPLES {
        for offset in 0..histories.len() {
            let index = (round + offset) % histories.len();
            let history = &mut histories[index];
            let timed = round >= WARMUPS;
            let writes = |pass| {
                timer
                    .as_ref()
                    .filter(|_| timed)
                    .map(|timer| timer.pass_writes(pass))
            };
            let mut encoder = gpu.encoder("Benchmark paired profiles");
            let label = if index == 0 {
                counts.encode(&mut encoder, field, writes(0));
                flow.encode(&mut encoder, field, writes(1));
                counts.copy_to(&mut encoder, &staging, 0);
                flow.copy_to(&mut encoder, &staging, count_bytes);
                "Separate passes"
            } else {
                // Match the clear that precedes the separate profile timestamps.
                encoder.clear_buffer(&counts.output, 0, None);
                fused.encode(&mut encoder, field, [writes(0), writes(1)]);
                fused.copy_to(&mut encoder, &staging);
                "Fused tile and merge"
            };
            let commands = encoder.finish();
            let start = Instant::now();
            gpu.queue.submit([commands]);
            let bytes = gpu.map_bytes(&staging).await?;
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;

            let (layer_bytes, interface_bytes) = bytes.split_at(count_bytes as usize);
            verify_counts(&expected_counts, &decode(layer_bytes))
                .map_err(|error| format!("{label}: {error}"))?;
            let error = verify_flow(&expected_flow, &decode(interface_bytes))
                .map_err(|error| format!("{label}: {error}"))?;
            history.max_error = history.max_error.max(error);
            if timed {
                history.wall.push(elapsed);
                if let Some(timer) = &timer
                    && let Some(us) = timer.read_pair_us(gpu).await?
                {
                    history.gpu.push(us);
                }
            }
        }
    }

    // A comparison needs a usable GPU span for every timed sample of both paths.
    let gpu_complete = histories.iter().all(|history| history.gpu.len() == SAMPLES);
    Ok(histories.map(|mut history| {
        let [min_ms, median_ms, max_ms] = range(&mut history.wall);
        let [min_gpu_us, median_gpu_us, max_gpu_us] = if gpu_complete {
            range(&mut history.gpu).map(Some)
        } else {
            [None; 3]
        };
        WasmPairedProfileMeasurement {
            field_sha256: None,
            sample_count: SAMPLES,
            warmup_count: WARMUPS,
            packed_readback_bytes: staging.size() as u32,
            min_ms,
            median_ms,
            max_ms,
            min_gpu_us,
            median_gpu_us,
            max_gpu_us,
            max_flow_error: history.max_error,
        }
    }))
}
