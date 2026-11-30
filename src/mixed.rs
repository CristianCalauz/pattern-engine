use bytemuck::{Pod, Zeroable};

use crate::{
    benchmark::{FIELD_TOLERANCE, MASS_TOLERANCE},
    gpu::{ComputeKernel, Field, Gpu},
    model::{Mineral, Model, step_cells},
};

pub const DEFAULT_LEVELS: [f32; 2] = [0.64, 0.64];
pub(crate) const HALITE_MIN_GRADIENT: f32 = 1.25;
#[cfg(not(target_arch = "wasm32"))]
pub const DENSE_CASE: (u32, f32, [f32; 2]) = (49, 41.0, [0.90, 0.88]);
#[cfg(not(target_arch = "wasm32"))]
pub const TRACE_STEPS: u32 = 160;

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct MixedCell {
    pub halite_dissolved: f32,
    pub halite_solid: f32,
    pub calcite_dissolved: f32,
    pub calcite_solid: f32,
}

impl MixedCell {
    fn liquid(self) -> f32 {
        liquid_fraction(self.halite_solid + self.calcite_solid)
    }
}

pub(crate) fn liquid_fraction(solid: f32) -> f32 {
    // Leave residual transport through a fully occupied voxel.
    1.0 - 0.92 * solid
}

pub(crate) fn attachment_scale(capacity: f32, requested: f32) -> f32 {
    if requested > capacity {
        capacity / requested
    } else {
        1.0
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct MixedModel {
    halite: Model,
    calcite: Model,
    halite_min_gradient: f32,
    _padding: [f32; 3],
}

impl MixedModel {
    pub fn new(size: u32, rotation: f32) -> Result<Self, String> {
        Ok(Self {
            halite: Model::for_mineral(size, rotation, Mineral::Halite)?,
            calcite: Model::for_mineral(size, rotation, Mineral::Calcite)?,
            halite_min_gradient: HALITE_MIN_GRADIENT,
            _padding: [0.0; 3],
        })
    }

    pub fn size(self) -> u32 {
        self.halite.size()
    }

    pub fn seed(self, [halite, calcite]: [f32; 2]) -> Result<Vec<MixedCell>, String> {
        let edge = self.size() as f32;
        let offset = (edge * 0.17).round();
        let left = self
            .halite
            .seed_at(halite, &[[-offset, 0.0]], edge * 0.075)?;
        let right = self
            .calcite
            .seed_at(calcite, &[[offset, 0.0]], edge * 0.09)?;
        Ok(left
            .into_iter()
            .zip(right)
            .map(|(h, c)| {
                let total = (h.solid + c.solid).max(1.0);
                let mut cell = MixedCell {
                    halite_solid: h.solid / total,
                    calcite_solid: c.solid / total,
                    ..MixedCell::default()
                };
                let liquid = cell.liquid();
                cell.halite_dissolved = halite * liquid;
                cell.calcite_dissolved = calcite * liquid;
                cell
            })
            .collect())
    }

    pub fn advance(self, source: &mut Vec<MixedCell>, scratch: &mut Vec<MixedCell>, steps: u32) {
        for _ in 0..steps {
            step_cells(self.size(), source, scratch, |center, neighbors| {
                self.update(center, neighbors)
            });
            std::mem::swap(source, scratch);
        }
    }

    fn update(&self, center: MixedCell, neighbors: [MixedCell; 6]) -> MixedCell {
        let liquid = center.liquid();
        let halite_level = center.halite_dissolved / liquid;
        let calcite_level = center.calcite_dissolved / liquid;
        let mut halite_flux = 0.0;
        let mut calcite_flux = 0.0;
        let mut halite_support = center.halite_solid;
        let mut calcite_support = center.calcite_solid;
        for neighbor in neighbors {
            let other_liquid = neighbor.liquid();
            let mobility = liquid.min(other_liquid);
            halite_flux += mobility * (neighbor.halite_dissolved / other_liquid - halite_level);
            calcite_flux += mobility * (neighbor.calcite_dissolved / other_liquid - calcite_level);
            halite_support = halite_support.max(neighbor.halite_solid);
            calcite_support = calcite_support.max(neighbor.calcite_solid);
        }
        let halite = center.halite_dissolved + self.halite.diffusion() * halite_flux;
        let calcite = center.calcite_dissolved + self.calcite.diffusion() * calcite_flux;
        let capacity = (1.0 - (center.halite_solid + center.calcite_solid)).max(0.0);
        let h = self.halite.requested(
            center.halite_solid,
            neighbors.map(|cell| cell.halite_solid),
            (halite - self.halite.saturation() * liquid).max(0.0),
            halite_support,
            self.halite_min_gradient,
        );
        let c = self.calcite.requested(
            center.calcite_solid,
            neighbors.map(|cell| cell.calcite_solid),
            (calcite - self.calcite.saturation() * liquid).max(0.0),
            calcite_support,
            0.0,
        );
        let scale = attachment_scale(capacity, h + c);
        let halite_attached = h * scale;
        let calcite_attached = c * scale;
        MixedCell {
            halite_dissolved: halite - halite_attached,
            halite_solid: center.halite_solid + halite_attached,
            calcite_dissolved: calcite - calcite_attached,
            calcite_solid: center.calcite_solid + calcite_attached,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub struct Inventory {
    pub dissolved: f64,
    pub solid: f64,
}

impl Inventory {
    pub fn relative_drift(self, initial: Self) -> f64 {
        let start = initial.dissolved + initial.solid;
        let end = self.dissolved + self.solid;
        (end - start) / start.max(f64::MIN_POSITIVE)
    }
}

pub fn inventories(field: &[MixedCell]) -> [Inventory; 2] {
    let mut result = [Inventory::default(); 2];
    for cell in field {
        result[0].dissolved += f64::from(cell.halite_dissolved);
        result[0].solid += f64::from(cell.halite_solid);
        result[1].dissolved += f64::from(cell.calcite_dissolved);
        result[1].solid += f64::from(cell.calcite_solid);
    }
    result
}

pub fn measure(
    initial: [Inventory; 2],
    field: &[MixedCell],
) -> Result<([Inventory; 2], [f64; 2]), String> {
    for cell in field {
        let amounts: [f32; 4] = bytemuck::cast(*cell);
        if amounts.iter().any(|x| !x.is_finite() || *x < 0.0)
            || cell.halite_solid + cell.calcite_solid > 1.0 + 2.0 * f32::EPSILON
        {
            return Err(
                "A mixed voxel has an invalid inventory or exceeds its solid capacity.".into(),
            );
        }
    }
    let current = inventories(field);
    let drift = std::array::from_fn(|i| current[i].relative_drift(initial[i]));
    if drift.iter().any(|d| d.abs() > MASS_TOLERANCE) {
        return Err(format!(
            "Mixed inventory drift exceeds tolerance. Halite {:.3e}, calcite {:.3e}.",
            drift[0], drift[1]
        ));
    }
    Ok((current, drift))
}

pub fn max_difference(reference: &[MixedCell], output: &[MixedCell]) -> f32 {
    assert_eq!(reference.len(), output.len());
    bytemuck::cast_slice::<_, f32>(reference)
        .iter()
        .zip(bytemuck::cast_slice::<_, f32>(output))
        .map(|(a, b)| (a - b).abs())
        .fold(0.0, f32::max)
}

pub async fn verify(
    gpu: &Gpu,
    model: MixedModel,
    kernels: &[ComputeKernel; 2],
    levels: [f32; 2],
    steps: u32,
) -> Result<([f32; 2], [f64; 2]), String> {
    let initial = model.seed(levels)?;
    let totals = inventories(&initial);
    let mut reference = initial.clone();
    model.advance(
        &mut reference,
        &mut vec![MixedCell::default(); initial.len()],
        steps,
    );
    let (_, mut drift) = measure(totals, &reference)?;
    let mut field = Field::from_model::<MixedCell>(gpu, model.size(), &model);
    let mut errors = [0.0; 2];
    for (i, kernel) in kernels.iter().enumerate() {
        field.upload(gpu, &initial);
        let mut encoder = gpu.encoder("Verify mixed stencil");
        field.encode(&mut encoder, kernel, steps, None);
        gpu.queue.submit([encoder.finish()]);
        let output = field.read_as(gpu).await?;
        let (_, current_drift) = measure(totals, &output)?;
        errors[i] = max_difference(&reference, &output);
        drift = std::array::from_fn(|j| drift[j].abs().max(current_drift[j].abs()));
    }
    if errors.iter().any(|error| *error > FIELD_TOLERANCE) {
        return Err(format!(
            "Mixed CPU–GPU field validation failed at {}³ after {steps} steps with levels {levels:?}. Field errors {errors:?}, inventory drifts {drift:?}.",
            model.size()
        ));
    }
    Ok((errors, drift))
}

#[cfg(not(target_arch = "wasm32"))]
pub struct TraceMismatch {
    pub step: u32,
    pub voxel: [usize; 3],
    pub component: &'static str,
    pub field_error: f32,
    pub same_input_error: f32,
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn trace_dense(
    gpu: &Gpu,
    kernel: &ComputeKernel,
    original_attachment: bool,
) -> Result<(Option<TraceMismatch>, f32, [f64; 2]), String> {
    let (edge, angle, levels) = DENSE_CASE;
    let mut model = MixedModel::new(edge, angle)?;
    if original_attachment {
        model.halite_min_gradient = 0.0;
    }
    let mut reference = model.seed(levels)?;
    let totals = inventories(&reference);
    let mut prior_gpu = reference.clone();
    let mut scratch = vec![MixedCell::default(); reference.len()];
    let mut field = Field::from_model::<MixedCell>(gpu, edge, &model);
    field.upload(gpu, &reference);
    let mut first = None;
    let mut final_error = 0.0;
    let n = edge as usize;
    for step in 1..=TRACE_STEPS {
        model.advance(&mut reference, &mut scratch, 1);
        let mut encoder = gpu.encoder("Trace dense growth");
        field.encode(&mut encoder, kernel, 1, None);
        gpu.queue.submit([encoder.finish()]);
        let next: Vec<MixedCell> = field.read_as(gpu).await?;
        final_error = max_difference(&reference, &next);
        if first.is_none() && final_error > FIELD_TOLERANCE {
            let position = bytemuck::cast_slice::<_, f32>(&reference)
                .iter()
                .zip(bytemuck::cast_slice::<_, f32>(&next))
                .position(|(a, b)| (a - b).abs() == final_error)
                .expect("the difference was computed from these fields");
            let voxel = position / 4;
            model.advance(&mut prior_gpu, &mut scratch, 1);
            first = Some(TraceMismatch {
                step,
                voxel: [voxel % n, (voxel / n) % n, voxel / (n * n)],
                component: [
                    "dissolved halite",
                    "solid halite",
                    "dissolved calcite",
                    "solid calcite",
                ][position % 4],
                field_error: final_error,
                same_input_error: max_difference(&prior_gpu, &next),
            });
        }
        prior_gpu = next;
    }
    measure(totals, &reference)?;
    let (_, drift) = measure(totals, &prior_gpu)?;
    Ok((first, final_error, drift))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_chamber_balances_each_mineral_and_grows_from_its_own_solute() {
        let model = MixedModel::new(25, 27.0).unwrap();
        for levels in [DEFAULT_LEVELS, [0.64, 0.0], [0.0, 0.64]] {
            let mut field = model.seed(levels).unwrap();
            let start = inventories(&field);
            let mut scratch = vec![MixedCell::default(); field.len()];
            model.advance(&mut field, &mut scratch, 100);
            let (end, _) = measure(start, &field).unwrap();
            for i in 0..2 {
                if levels[i] == 0.0 {
                    assert_eq!(start[i].solid, end[i].solid);
                } else {
                    assert!(end[i].solid > 1.3 * start[i].solid);
                }
            }
            if levels == DEFAULT_LEVELS {
                assert!(
                    field
                        .iter()
                        .any(|cell| cell.halite_solid > 0.05 && cell.calcite_solid > 0.05)
                );
            }
        }
    }

    #[test]
    fn both_requests_share_the_last_available_solid_space() {
        let model = MixedModel::new(24, 18.0).unwrap();
        let center = MixedCell {
            halite_solid: 0.49,
            calcite_solid: 0.49,
            halite_dissolved: 0.20,
            calcite_dissolved: 0.20,
        };
        let after = model.update(center, [center; 6]);
        assert!(after.halite_solid > center.halite_solid);
        assert!(after.calcite_solid > center.calcite_solid);
        assert!((after.halite_solid + after.calcite_solid - 1.0).abs() < f32::EPSILON);
        measure(inventories(&[center]), &[after]).unwrap();
    }

    #[test]
    fn calcite_restricts_halite_transport_across_a_shared_face() {
        let model = MixedModel::new(24, 18.0).unwrap();
        let center = MixedCell::default();
        let mut neighbor = MixedCell {
            halite_dissolved: 0.64,
            ..center
        };
        let open = model.update(center, [neighbor, center, center, center, center, center]);
        neighbor.calcite_solid = 1.0;
        neighbor.halite_dissolved *= neighbor.liquid();
        let restricted = model.update(center, [neighbor, center, center, center, center, center]);
        assert!(restricted.halite_dissolved > 0.0);
        assert!(restricted.halite_dissolved < 0.10 * open.halite_dissolved);
    }
}
