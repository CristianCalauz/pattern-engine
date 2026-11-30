use crate::model::{Cell, Model};

#[derive(Clone, Copy, Default)]
pub(super) struct Interface {
    pub(super) flow: f64,
    pub(super) absolute_flow: f64,
}

pub(super) fn scalar_profile(model: Model, cells: &[Cell]) -> Vec<Interface> {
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

pub(super) fn verify_flow(expected: &[Interface], measured: &[f32]) -> Result<f64, String> {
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

pub(super) fn verify_counts(expected: &[u32], actual: &[u32]) -> Result<(), String> {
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
