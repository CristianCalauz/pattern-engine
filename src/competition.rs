use crate::{
    benchmark::MASS_TOLERANCE,
    gpu::{ComputeKernel, Field, Gpu},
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
        return Err("The growth trial failed its salt-balance check.".into());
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
    let mut encoder = gpu.encoder("Compare crystal growth");
    field.encode(&mut encoder, kernel, STEPS, None);
    gpu.queue.submit([encoder.finish()]);
    field.read(gpu).await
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
        &evolve_gpu(gpu, &mut field, &gpu.direct, model, &alone).await?,
    )?;
    let pair_trial = measure(
        model,
        &pair,
        &evolve_gpu(gpu, &mut field, &gpu.direct, model, &pair).await?,
    )?;
    Ok([alone_trial, pair_trial])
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
}
