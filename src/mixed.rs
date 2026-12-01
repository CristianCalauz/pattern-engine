use bytemuck::{Pod, Zeroable};

use crate::{
    benchmark::{FIELD_TOLERANCE, MASS_TOLERANCE},
    gpu::{ComputeKernel, Field, Gpu},
    model::{FACET_MIN_GRADIENT, Mineral, Model, step_cells},
};

pub const DEFAULT_LEVELS: [f32; 2] = [0.64, 0.64];
pub(crate) const HALITE_MIN_GRADIENT: f32 = 1.25;
#[cfg(not(target_arch = "wasm32"))]
pub const DENSE_CASE: (u32, f32, [f32; 2]) = (49, 41.0, [0.90, 0.88]);
#[cfg(not(target_arch = "wasm32"))]
pub const TRACE_STEPS: u32 = 160;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MixedPair {
    HaliteCalcite,
    HaliteBeryl,
}

impl MixedPair {
    pub fn second(self) -> Mineral {
        match self {
            Self::HaliteCalcite => Mineral::Calcite,
            Self::HaliteBeryl => Mineral::Beryl,
        }
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct MixedCell {
    pub halite_dissolved: f32,
    pub halite_solid: f32,
    pub second_dissolved: f32,
    pub second_solid: f32,
}

impl MixedCell {
    fn liquid(self) -> f32 {
        liquid_fraction(self.halite_solid + self.second_solid)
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
    second: Model,
    halite_min_gradient: f32,
    second_min_gradient: f32,
    _padding: [f32; 2],
}

impl MixedModel {
    pub fn new(size: u32, rotation: f32) -> Result<Self, String> {
        Self::for_pair(size, rotation, MixedPair::HaliteCalcite)
    }

    pub fn for_pair(size: u32, rotation: f32, pair: MixedPair) -> Result<Self, String> {
        Ok(Self {
            halite: Model::for_mineral(size, rotation, Mineral::Halite)?,
            second: Model::for_mineral(size, rotation, pair.second())?,
            halite_min_gradient: HALITE_MIN_GRADIENT,
            second_min_gradient: if pair == MixedPair::HaliteBeryl {
                FACET_MIN_GRADIENT
            } else {
                0.0
            },
            _padding: [0.0; 2],
        })
    }

    pub fn size(self) -> u32 {
        self.halite.size()
    }

    pub(crate) fn with_reserved_x_tiles(mut self, count: u32) -> Self {
        self.halite = self.halite.with_reserved_x_tiles(count);
        self
    }

    pub fn seed(self, [halite, second]: [f32; 2]) -> Result<Vec<MixedCell>, String> {
        let edge = self.size() as f32;
        let offset = (edge * 0.17).round();
        let left = self
            .halite
            .seed_at(halite, &[[-offset, 0.0]], edge * 0.075)?;
        let second_half = if self.second.mineral() == Mineral::Beryl {
            self.second.seed_half_width()
        } else {
            edge * 0.09
        };
        let right = self.second.seed_at(second, &[[offset, 0.0]], second_half)?;
        Ok(left
            .into_iter()
            .zip(right)
            .map(|(h, other)| {
                let total = (h.solid + other.solid).max(1.0);
                let mut cell = MixedCell {
                    halite_solid: h.solid / total,
                    second_solid: other.solid / total,
                    ..MixedCell::default()
                };
                let liquid = cell.liquid();
                cell.halite_dissolved = halite * liquid;
                cell.second_dissolved = second * liquid;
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
        let second_level = center.second_dissolved / liquid;
        let mut halite_flux = 0.0;
        let mut second_flux = 0.0;
        let mut halite_support = center.halite_solid;
        let mut second_support = center.second_solid;
        for neighbor in neighbors {
            let other_liquid = neighbor.liquid();
            let mobility = liquid.min(other_liquid);
            halite_flux += mobility * (neighbor.halite_dissolved / other_liquid - halite_level);
            second_flux += mobility * (neighbor.second_dissolved / other_liquid - second_level);
            halite_support = halite_support.max(neighbor.halite_solid);
            second_support = second_support.max(neighbor.second_solid);
        }
        let halite = center.halite_dissolved + self.halite.diffusion() * halite_flux;
        let second = center.second_dissolved + self.second.diffusion() * second_flux;
        let capacity = (1.0 - (center.halite_solid + center.second_solid)).max(0.0);
        let h = self.halite.requested(
            center.halite_solid,
            neighbors.map(|cell| cell.halite_solid),
            (halite - self.halite.saturation() * liquid).max(0.0),
            halite_support,
            self.halite_min_gradient,
        );
        let other = self.second.requested(
            center.second_solid,
            neighbors.map(|cell| cell.second_solid),
            (second - self.second.saturation() * liquid).max(0.0),
            second_support,
            self.second_min_gradient,
        );
        let scale = attachment_scale(capacity, h + other);
        let halite_attached = h * scale;
        let second_attached = other * scale;
        MixedCell {
            halite_dissolved: halite - halite_attached,
            halite_solid: center.halite_solid + halite_attached,
            second_dissolved: second - second_attached,
            second_solid: center.second_solid + second_attached,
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
        result[1].dissolved += f64::from(cell.second_dissolved);
        result[1].solid += f64::from(cell.second_solid);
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
            || cell.halite_solid + cell.second_solid > 1.0 + 2.0 * f32::EPSILON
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
            "Mixed inventory drift exceeds tolerance. Halite {:.3e}, second mineral {:.3e}.",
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
                        .any(|cell| cell.halite_solid > 0.05 && cell.second_solid > 0.05)
                );
            }
        }
    }

    #[test]
    fn shared_beryl_and_halite_grow_only_from_their_own_supply() {
        let model = MixedModel::for_pair(33, 18.0, MixedPair::HaliteBeryl).unwrap();
        for levels in [DEFAULT_LEVELS, [0.64, 0.0], [0.0, 0.64]] {
            let mut field = model.seed(levels).unwrap();
            let start = inventories(&field);
            let mut scratch = vec![MixedCell::default(); field.len()];
            model.advance(&mut field, &mut scratch, 120);
            let (end, _) = measure(start, &field).unwrap();
            for i in 0..2 {
                if levels[i] == 0.0 {
                    assert_eq!(end[i].solid, start[i].solid);
                    assert_eq!(end[i].dissolved, 0.0);
                } else {
                    assert!(end[i].solid > start[i].solid);
                }
            }
        }
    }

    #[test]
    fn both_requests_share_the_last_available_solid_space() {
        let model = MixedModel::new(24, 18.0).unwrap();
        let center = MixedCell {
            halite_solid: 0.49,
            second_solid: 0.49,
            halite_dissolved: 0.20,
            second_dissolved: 0.20,
        };
        let after = model.update(center, [center; 6]);
        assert!(after.halite_solid > center.halite_solid);
        assert!(after.second_solid > center.second_solid);
        assert!((after.halite_solid + after.second_solid - 1.0).abs() < f32::EPSILON);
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
        neighbor.second_solid = 1.0;
        neighbor.halite_dissolved *= neighbor.liquid();
        let restricted = model.update(center, [neighbor, center, center, center, center, center]);
        assert!(restricted.halite_dissolved > 0.0);
        assert!(restricted.halite_dissolved < 0.10 * open.halite_dissolved);
    }
}
