use std::borrow::Cow;

use crate::{
    benchmark::MASS_TOLERANCE,
    chamber::inventories,
    gpu::{ComputeKernel, Field, Gpu},
    mixed::{self, Inventory, liquid_fraction},
    model::{Cell, Model, SeedLayout, inventory},
};

pub const STEPS: u32 = 120;

#[derive(Clone, Copy)]
pub struct Trial {
    pub solid_gain: f64,
    pub salt_drift: f64,
}

pub fn initial_fields(
    model: Model,
    salt: f32,
    layout: SeedLayout,
) -> Result<[Vec<Cell>; 2], String> {
    Ok([
        model.isolated_left_seed(salt, layout)?,
        model.seed_layout(salt, layout)?,
    ])
}

fn left_solid(field: &[Cell], size: u32) -> f64 {
    let n = size as usize;
    field
        .chunks_exact(n)
        .map(|row| {
            let half: f64 = row[..n / 2].iter().map(|cell| f64::from(cell.solid)).sum();
            // Split the center plane equally for an odd grid size.
            half + f64::from(row[n / 2].solid) * 0.5 * (n % 2) as f64
        })
        .sum()
}

pub fn measure(model: Model, initial: &[Cell], result: &[Cell]) -> Result<Trial, String> {
    if initial.len() != model.cell_count() || result.len() != model.cell_count() {
        return Err("The growth trial returned an incomplete field.".into());
    }
    let solid_gain = left_solid(result, model.size()) - left_solid(initial, model.size());
    let salt_drift = inventory(result) / inventory(initial) - 1.0;
    if !solid_gain.is_finite()
        || solid_gain < 0.0
        || !salt_drift.is_finite()
        || salt_drift.abs() > MASS_TOLERANCE
    {
        return Err("The growth trial failed its inventory check.".into());
    }
    Ok(Trial {
        solid_gain,
        salt_drift,
    })
}

pub async fn evolve_gpu(
    gpu: &Gpu,
    field: &mut Field,
    kernel: &ComputeKernel,
    model: Model,
    initial: &[Cell],
) -> Result<Vec<Cell>, String> {
    field.reset(gpu, model, initial);
    finish_trial(gpu, field, kernel).await
}

async fn finish_trial<C: bytemuck::Pod>(
    gpu: &Gpu,
    field: &mut Field,
    kernel: &ComputeKernel,
) -> Result<Vec<C>, String> {
    let mut encoder = gpu.encoder("Compare crystal growth");
    field.encode(&mut encoder, kernel, STEPS, None);
    gpu.queue.submit([encoder.finish()]);
    field.read_as(gpu).await
}

pub async fn compare(
    gpu: &Gpu,
    model: Model,
    salt: f32,
    layout: SeedLayout,
) -> Result<[Trial; 2], String> {
    let [alone, pair] = initial_fields(model, salt, layout)?;
    let mut field = Field::new(gpu, model);
    let alone_trial = measure(
        model,
        &alone,
        &evolve_gpu(gpu, &mut field, gpu.direct(), model, &alone).await?,
    )?;
    let pair_trial = measure(
        model,
        &pair,
        &evolve_gpu(gpu, &mut field, gpu.direct(), model, &pair).await?,
    )?;
    Ok([alone_trial, pair_trial])
}

pub type SharedAudit<const N: usize> =
    fn([Inventory; N], &[[Cell; N]]) -> Result<([Inventory; N], [f64; N]), String>;

pub fn audit_mixed(
    initial: [Inventory; 2],
    field: &[[Cell; 2]],
) -> Result<([Inventory; 2], [f64; 2]), String> {
    mixed::measure(initial, bytemuck::cast_slice(field))
}

pub fn shared_inputs<const N: usize>(
    shared: &[[Cell; N]],
) -> impl Iterator<Item = Cow<'_, [[Cell; N]]>> {
    let isolated = inventories(shared)
        .into_iter()
        .enumerate()
        .map(move |(i, inventory)| {
            // Removing the other seeds opens pores. Rebalance the same dissolved inventory
            // across the new pore volume so the control starts at a uniform concentration.
            let pores: f64 = shared
                .iter()
                .map(|voxel| f64::from(liquid_fraction(voxel[i].solid)))
                .sum();
            let concentration = inventory.dissolved / pores;
            let field = shared
                .iter()
                .map(|voxel| {
                    let solid = voxel[i].solid;
                    let dissolved = (concentration * f64::from(liquid_fraction(solid))) as f32;
                    let mut cell = [Cell::default(); N];
                    cell[i] = Cell { dissolved, solid };
                    cell
                })
                .collect();
            Cow::Owned(field)
        });
    std::iter::once(Cow::Borrowed(shared)).chain(isolated)
}

pub fn shared_gains<const N: usize>(
    initial: [Inventory; N],
    output: &[[Cell; N]],
    audit: SharedAudit<N>,
) -> Result<[Trial; N], String> {
    let (current, drift) = audit(initial, output)?;
    Ok(std::array::from_fn(|i| Trial {
        solid_gain: current[i].solid - initial[i].solid,
        salt_drift: drift[i],
    }))
}

pub async fn evolve_shared<const N: usize>(
    gpu: &Gpu,
    field: &mut Field,
    kernel: &ComputeKernel,
    initial: &[[Cell; N]],
) -> Result<Vec<[Cell; N]>, String>
where
    [Cell; N]: bytemuck::Pod,
{
    field.upload(gpu, initial);
    finish_trial(gpu, field, kernel).await
}

#[cfg(target_arch = "wasm32")]
pub struct SharedTrial<const N: usize> {
    pub minerals: [Trial; N],
    pub buffer: wgpu::Buffer,
}

#[cfg(target_arch = "wasm32")]
pub async fn compare_shared<const N: usize>(
    gpu: &Gpu,
    kernel: &ComputeKernel,
    model: &impl bytemuck::Pod,
    edge: u32,
    initial: &[[Cell; N]],
    audit: SharedAudit<N>,
) -> Result<Vec<SharedTrial<N>>, String>
where
    [Cell; N]: bytemuck::Pod,
{
    let mut trials = Vec::with_capacity(N + 1);
    for input in shared_inputs(initial) {
        let mut field = Field::from_model::<[Cell; N]>(gpu, edge, model);
        let output = evolve_shared(gpu, &mut field, kernel, &input).await?;
        trials.push(SharedTrial {
            minerals: shared_gains(inventories(&input), &output, audit)?,
            buffer: field.buffers[field.index].clone(),
        });
    }
    Ok(trials)
}

#[cfg(not(target_arch = "wasm32"))]
pub async fn verify_shared<const N: usize>(
    gpu: &Gpu,
    kernels: &[ComputeKernel; 2],
    model: &impl bytemuck::Pod,
    edge: u32,
    initial: &[[Cell; N]],
    audit: SharedAudit<N>,
    cpu_output: impl Fn(&[[Cell; N]]) -> Vec<[Cell; N]>,
) -> Result<(Vec<[Trial; N]>, f32), String>
where
    [Cell; N]: bytemuck::Pod,
{
    use crate::{benchmark::FIELD_TOLERANCE, model::max_difference};

    let mut trials = Vec::with_capacity(N + 1);
    let mut max_error: f32 = 0.0;
    let mut field = Field::from_model::<[Cell; N]>(gpu, edge, model);
    for (i, input) in shared_inputs(initial).enumerate() {
        let totals = inventories(&input);
        let reference = cpu_output(&input);
        shared_gains(totals, &reference, audit)?;
        for (index, kernel) in kernels.iter().enumerate() {
            let output = evolve_shared(gpu, &mut field, kernel, &input).await?;
            let error = max_difference(
                bytemuck::cast_slice(&reference),
                bytemuck::cast_slice(&output),
            );
            if error > FIELD_TOLERANCE {
                return Err(format!(
                    "Shared growth trial {i} exceeded the field tolerance with error {error:.3e}."
                ));
            }
            let gains = shared_gains(totals, &output, audit)?;
            if index == 0 {
                trials.push(gains);
            }
            max_error = max_error.max(error);
        }
    }
    Ok((trials, max_error))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{DEFAULT_SALT, DEFAULT_TURN, advance_cpu, max_difference};

    #[test]
    fn comparison_starts_with_the_same_left_seed() {
        let model = Model::new(49, 39.0).unwrap();
        for layout in [SeedLayout::ClosePair, SeedLayout::WidePair] {
            let [alone, pair] = initial_fields(model, DEFAULT_SALT, layout).unwrap();
            assert_eq!(left_solid(&alone, 49), left_solid(&pair, 49));
            for (a, b) in alone.chunks_exact(49).zip(pair.chunks_exact(49)) {
                assert_eq!(max_difference(&a[..25], &b[..25]), 0.0);
            }
        }
    }

    #[test]
    fn close_seeds_compete_more_than_wide_seeds() {
        let model = Model::new(40, DEFAULT_TURN).unwrap();
        let mut scratch = vec![Cell::default(); model.cell_count()];
        let mut gains = Vec::new();
        for layout in [SeedLayout::ClosePair, SeedLayout::WidePair] {
            let (alone, pair) = {
                let [alone, pair] = initial_fields(model, DEFAULT_SALT, layout).unwrap();
                let run = |initial: Vec<Cell>, buffer: &mut Vec<Cell>| {
                    let mut result = initial.clone();
                    advance_cpu(model, &mut result, buffer, STEPS);
                    measure(model, &initial, &result).unwrap().solid_gain
                };
                (run(alone, &mut scratch), run(pair, &mut scratch))
            };
            assert!(alone > 1.0 && pair > 1.0);
            gains.push((alone - pair) / alone);
        }
        assert!(
            gains[0] > gains[1] + 0.005,
            "relative growth changes: {gains:?}"
        );
    }

    #[test]
    fn isolated_controls_match_seed_and_dissolved_inventory() {
        fn check<const N: usize>(field: &[[Cell; N]]) {
            let original = inventories(field);
            for (i, input) in shared_inputs(field).skip(1).enumerate() {
                let inventory = inventories(&input);
                assert_eq!(original[i].solid, inventory[i].solid);
                assert!(
                    (inventory[i].dissolved - original[i].dissolved).abs()
                        <= 1e-7 * original[i].dissolved
                );
                let first = input[0][i].dissolved / liquid_fraction(input[0][i].solid);
                for (start, control) in field.iter().zip(input.iter()) {
                    assert_eq!(start[i].solid, control[i].solid);
                    let concentration = control[i].dissolved / liquid_fraction(control[i].solid);
                    assert!((first - concentration).abs() <= 2.0 * f32::EPSILON);
                    assert!(control.iter().enumerate().all(|(j, cell)| j == i
                        || (cell.dissolved == 0.0 && cell.solid == 0.0)));
                }
            }
        }

        let mixed = mixed::MixedModel::new(33, 27.0)
            .unwrap()
            .seed([0.85, 0.60])
            .unwrap();
        check(bytemuck::cast_slice::<_, [Cell; 2]>(&mixed));
        let beryl = mixed::MixedModel::for_pair(64, 18.0, mixed::MixedPair::HaliteBeryl)
            .unwrap()
            .seed(mixed::DEFAULT_LEVELS)
            .unwrap();
        check(bytemuck::cast_slice::<_, [Cell; 2]>(&beryl));
        let chamber = crate::chamber::ChamberModel::new(49, 41.0)
            .unwrap()
            .seed([0.90, 0.88, 0.0])
            .unwrap();
        check(&chamber);
    }
}
