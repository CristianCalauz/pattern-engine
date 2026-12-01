use wasm_bindgen::JsValue;
use wasm_bindgen_futures::future_to_promise;

use crate::gpu::{self, Gpu};

const STRIDE: u64 = wgpu::QUERY_RESOLVE_BUFFER_ALIGNMENT;
const TIMESTAMP_PAIR_BYTES: usize = 16;

pub(super) struct FrameTimestamps {
    queries: wgpu::QuerySet,
    resolved: wgpu::Buffer,
    capacity: u32,
    used: u32,
    pub(super) separate_passes: bool,
}

impl FrameTimestamps {
    pub(super) fn supported(gpu: &Gpu) -> bool {
        gpu.device
            .features()
            .contains(wgpu::Features::TIMESTAMP_QUERY)
    }

    pub(super) fn new(gpu: &Gpu, capacity: u32, separate_passes: bool) -> Option<Self> {
        let bytes = u64::from(capacity) * STRIDE;
        if !Self::supported(gpu) || capacity == 0 || bytes > gpu.device.limits().max_buffer_size {
            return None;
        }
        Some(Self {
            queries: gpu.device.create_query_set(&wgpu::QuerySetDescriptor {
                label: Some("Traced slice frame timestamps"),
                ty: wgpu::QueryType::Timestamp,
                count: if separate_passes { 4 } else { 2 },
            }),
            resolved: gpu::buffer(
                &gpu.device,
                "Traced slice frame timestamp slots",
                bytes,
                wgpu::BufferUsages::QUERY_RESOLVE | wgpu::BufferUsages::COPY_SRC,
            ),
            capacity,
            used: 0,
            separate_passes,
        })
    }

    pub(super) fn available(&self) -> bool {
        self.used < self.capacity
    }

    pub(super) fn compute_writes(
        &self,
        begin: bool,
        end: bool,
    ) -> Option<wgpu::ComputePassTimestampWrites<'_>> {
        (begin || end).then_some(wgpu::ComputePassTimestampWrites {
            query_set: &self.queries,
            beginning_of_pass_write_index: begin.then_some(0),
            end_of_pass_write_index: end.then_some(1),
        })
    }

    pub(super) fn render_writes(
        &self,
        begin: bool,
        end: bool,
    ) -> Option<wgpu::RenderPassTimestampWrites<'_>> {
        let start = if self.separate_passes { 2 } else { 0 };
        (begin || end).then_some(wgpu::RenderPassTimestampWrites {
            query_set: &self.queries,
            beginning_of_pass_write_index: begin.then_some(start),
            end_of_pass_write_index: end.then_some(start + 1),
        })
    }

    pub(super) fn resolve(&mut self, encoder: &mut wgpu::CommandEncoder) -> u32 {
        let slot = self.used;
        encoder.resolve_query_set(
            &self.queries,
            0..self.queries.count(),
            &self.resolved,
            u64::from(slot) * STRIDE,
        );
        self.used += 1;
        slot
    }

    pub(super) fn read(self, gpu: &Gpu) -> js_sys::Promise {
        if self.used == 0 {
            return js_sys::Promise::resolve(&JsValue::from(
                js_sys::Float64Array::new_with_length(0),
            ));
        }
        let query_bytes = self.queries.count() as usize * size_of::<u64>();
        let bytes = u64::from(self.used - 1) * STRIDE + query_bytes as u64;
        let separate_passes = self.separate_passes;
        let readback = gpu::buffer(
            &gpu.device,
            "Traced slice frame timestamp readback",
            bytes,
            wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        );
        let mut encoder = gpu.encoder("Read the captured frame timestamps");
        encoder.copy_buffer_to_buffer(&self.resolved, 0, &readback, 0, bytes);
        gpu.queue.submit([encoder.finish()]);
        let period = f64::from(gpu.queue.get_timestamp_period());
        future_to_promise(async move {
            let bytes = gpu::map_readback(&readback)
                .await
                .map_err(|error| JsValue::from_str(&error))?;
            let durations: Vec<_> = bytes
                .chunks(STRIDE as usize)
                .flat_map(|slot| slot[..query_bytes].chunks_exact(TIMESTAMP_PAIR_BYTES))
                .map(|slot| {
                    let start = u64::from_le_bytes(slot[..8].try_into().unwrap());
                    let end = u64::from_le_bytes(slot[8..16].try_into().unwrap());
                    end.checked_sub(start)
                        .filter(|ticks| start != 0 && (*ticks > 0 || separate_passes))
                        .map_or(f64::NAN, |ticks| ticks as f64 * period / 1e6)
                })
                .collect();
            Ok(js_sys::Float64Array::from(durations.as_slice()).into())
        })
    }
}
