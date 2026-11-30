use bytemuck::{Pod, Zeroable};

use crate::{
    benchmark::{FIELD_TOLERANCE, MASS_TOLERANCE},
    gpu::{ComputeKernel, Field, Gpu},
    mixed::{HALITE_MIN_GRADIENT, Inventory, attachment_scale, liquid_fraction},
    model::{Cell, FLUORITE_MIN_GRADIENT, Mineral, Model, step_cells},
};

pub type ChamberCell = [Cell; 3];
pub const DEFAULT_LEVELS: [f32; 3] = [0.64, 0.64, 0.64];
const ATTACHMENT_RATE_SCALE: f32 = 0.75;

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct ChamberModel {
    phases: [Model; 3],
    min_gradients: [f32; 4],
}

impl ChamberModel {
    pub fn new(edge: u32, rotation: f32) -> Result<Self, String> {
        Ok(Self {
            phases: [
                Model::for_mineral(edge, rotation, Mineral::Halite)?,
                Model::for_mineral(edge, rotation, Mineral::Calcite)?,
                Model::for_mineral(edge, rotation, Mineral::Fluorite)?,
            ]
            .map(|phase| phase.with_attachment_scale(ATTACHMENT_RATE_SCALE)),
            min_gradients: [HALITE_MIN_GRADIENT, 0.0, FLUORITE_MIN_GRADIENT, 0.0],
        })
    }

    pub fn size(self) -> u32 {
        self.phases[0].size()
    }

    pub fn seed(self, levels: [f32; 3]) -> Result<Vec<ChamberCell>, String> {
        let edge = self.size() as f32;
        let left =
            self.phases[0].seed_at(levels[0], &[[-0.20 * edge, -0.10 * edge]], 0.073 * edge)?;
        let right =
            self.phases[1].seed_at(levels[1], &[[0.20 * edge, -0.10 * edge]], 0.083 * edge)?;
        let front = self.phases[2].seed_at(levels[2], &[[0.0, 0.23 * edge]], 0.060 * edge)?;
        Ok(left
            .into_iter()
            .zip(right)
            .zip(front)
            .map(|((h, c), f)| {
                let solids = [h.solid, c.solid, f.solid];
                let occupied: f32 = solids.into_iter().sum();
                let liquid = liquid_fraction(occupied.min(1.0));
                let scale = occupied.max(1.0);
                std::array::from_fn(|i| Cell {
                    dissolved: levels[i] * liquid,
                    solid: solids[i] / scale,
                })
            })
            .collect())
    }

    pub fn advance(self, field: &mut Vec<ChamberCell>, scratch: &mut Vec<ChamberCell>, steps: u32) {
        for _ in 0..steps {
            step_cells(self.size(), field, scratch, |center, neighbors| {
                self.update(center, neighbors)
            });
            std::mem::swap(field, scratch);
        }
    }

    fn update(&self, center: ChamberCell, neighbors: [ChamberCell; 6]) -> ChamberCell {
        let occupied = solid(&center);
        let liquid = liquid_fraction(occupied);
        let inverse = 1.0 / liquid;
        let levels = center.map(|phase| phase.dissolved * inverse);
        let mut flux = [0.0; 3];
        let mut support = center.map(|phase| phase.solid);
        for neighbor in neighbors {
            let other_liquid = liquid_fraction(solid(&neighbor));
            let mobility = liquid.min(other_liquid);
            let other_inverse = 1.0 / other_liquid;
            for i in 0..3 {
                flux[i] += mobility * (neighbor[i].dissolved * other_inverse - levels[i]);
                support[i] = support[i].max(neighbor[i].solid);
            }
        }
        let transported: [f32; 3] =
            std::array::from_fn(|i| center[i].dissolved + self.phases[i].diffusion() * flux[i]);
        let requested: [f32; 3] = std::array::from_fn(|i| {
            let phase = self.phases[i];
            phase.requested(
                center[i].solid,
                neighbors.map(|neighbor| neighbor[i].solid),
                (transported[i] - phase.saturation() * liquid).max(0.0),
                support[i],
                self.min_gradients[i],
            )
        });
        let scale = attachment_scale((1.0 - occupied).max(0.0), requested.into_iter().sum());
        std::array::from_fn(|i| {
            let attached = requested[i] * scale;
            Cell {
                dissolved: transported[i] - attached,
                solid: center[i].solid + attached,
            }
        })
    }
}

fn solid(cell: &ChamberCell) -> f32 {
    cell[0].solid + cell[1].solid + cell[2].solid
}

pub fn inventories<const N: usize>(field: &[[Cell; N]]) -> [Inventory; N] {
    let mut totals = [Inventory::default(); N];
    for cell in field {
        for (phase, total) in cell.iter().zip(&mut totals) {
            total.dissolved += f64::from(phase.dissolved);
            total.solid += f64::from(phase.solid);
        }
    }
    totals
}

pub fn measure(
    initial: [Inventory; 3],
    field: &[ChamberCell],
) -> Result<([Inventory; 3], [f64; 3]), String> {
    for cell in field {
        if solid(cell) > 1.0 + 2.0 * f32::EPSILON
            || cell.iter().any(|p| {
                !p.dissolved.is_finite()
                    || p.dissolved < 0.0
                    || !p.solid.is_finite()
                    || p.solid < 0.0
            })
        {
            return Err(
                "A chamber voxel contains an invalid inventory or exceeds its solid capacity."
                    .into(),
            );
        }
    }
    let current = inventories(field);
    let drift = std::array::from_fn(|i| current[i].relative_drift(initial[i]));
    if drift.iter().any(|d| d.abs() > MASS_TOLERANCE) {
        return Err(format!(
            "Chamber inventory drift exceeds tolerance. Halite {:.3e}, calcite {:.3e}, fluorite {:.3e}.",
            drift[0], drift[1], drift[2]
        ));
    }
    Ok((current, drift))
}

pub fn max_difference(reference: &[ChamberCell], output: &[ChamberCell]) -> f32 {
    crate::model::max_difference(
        bytemuck::cast_slice(reference),
        bytemuck::cast_slice(output),
    )
}

pub async fn verify(
    gpu: &Gpu,
    model: ChamberModel,
    kernels: &[ComputeKernel; 2],
    levels: [f32; 3],
    steps: u32,
) -> Result<([f32; 2], [f64; 3]), String> {
    let initial = model.seed(levels)?;
    let totals = inventories(&initial);
    let mut reference = initial.clone();
    model.advance(
        &mut reference,
        &mut vec![ChamberCell::default(); initial.len()],
        steps,
    );
    let (_, mut drift) = measure(totals, &reference)?;
    let mut errors = [0.0; 2];
    let mut field = Field::from_model::<ChamberCell>(gpu, model.size(), &model);
    for (i, kernel) in kernels.iter().enumerate() {
        field.upload(gpu, &initial);
        let mut encoder = gpu.encoder("Verify three-mineral growth");
        field.encode(&mut encoder, kernel, steps, None);
        gpu.queue.submit([encoder.finish()]);
        let output = field.read_as(gpu).await?;
        let (_, current) = measure(totals, &output)?;
        errors[i] = max_difference(&reference, &output);
        drift = std::array::from_fn(|i| drift[i].abs().max(current[i].abs()));
    }
    if errors.iter().any(|d| *d > FIELD_TOLERANCE) {
        return Err(format!(
            "Chamber CPU–GPU validation failed at {}³ after {steps} steps. Errors {errors:?}.",
            model.size()
        ));
    }
    Ok((errors, drift))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_minerals_balance_and_only_attach_from_their_own_solute() {
        let model = ChamberModel::new(29, 29.0).unwrap();
        for levels in [DEFAULT_LEVELS, [0.64, 0.64, 0.0]] {
            let mut field = model.seed(levels).unwrap();
            let start = inventories(&field);
            let mut scratch = vec![ChamberCell::default(); field.len()];
            model.advance(&mut field, &mut scratch, 100);
            let (end, _) = measure(start, &field).unwrap();
            for i in 0..3 {
                if levels[i] == 0.0 {
                    assert_eq!(end[i].solid, start[i].solid);
                } else {
                    assert!(end[i].solid > 1.3 * start[i].solid);
                }
            }
        }
    }

    #[test]
    fn three_phases_share_the_last_available_solid_space() {
        let model = ChamberModel::new(24, 18.0).unwrap();
        let center = [Cell {
            dissolved: 0.20,
            solid: 0.33,
        }; 3];
        let output = model.update(center, [center; 6]);
        assert!(
            output
                .iter()
                .zip(center)
                .all(|(end, start)| end.solid > start.solid)
        );
        assert!((solid(&output) - 1.0).abs() < 2.0 * f32::EPSILON);
        measure(inventories(&[center]), &[output]).unwrap();
    }
}
