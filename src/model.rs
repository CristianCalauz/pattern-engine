//! A qualitative, closed-volume model of seeded halite growth.
//!
//! Each voxel has two salt inventories in the same units. Pairwise diffusion
//! moves dissolved salt between neighboring voxels. Attachment converts local
//! dissolved salt into solid salt. The lattice orientation controls the rate
//! of attachment through an approximation of the solid-surface normal.

use bytemuck::{Pod, Zeroable};

pub const MIN_SIZE: u32 = 12;
pub const MAX_SIZE: u32 = 160;
pub const DEFAULT_SALT: f32 = 0.64;
pub const DEFAULT_TURN: f32 = 18.0;

#[derive(Clone, Copy, Debug)]
pub enum SeedLayout {
    Single,
    ClosePair,
    WidePair,
}

impl SeedLayout {
    fn pair_offset(self, size: u32) -> Option<f32> {
        let spacing = match self {
            Self::Single => return None,
            Self::ClosePair => 0.15,
            Self::WidePair => 0.28,
        };
        Some((size as f32 * spacing).round())
    }
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Pod, Zeroable)]
pub struct Cell {
    pub dissolved: f32,
    pub solid: f32,
}

#[repr(C)]
#[derive(Clone, Copy, Debug, Pod, Zeroable)]
pub struct Model {
    grid: [u32; 4],
    // Diffusion, equilibrium, attachment and orientation sensitivity.
    kinetics: [f32; 4],
    // Cosine and sine of the lattice's rotation around the vertical axis.
    orientation: [f32; 4],
}

impl Model {
    pub fn new(size: u32, degrees: f32) -> Result<Self, String> {
        if !(MIN_SIZE..=MAX_SIZE).contains(&size) || !degrees.is_finite() {
            return Err(format!(
                "Use a grid edge between {MIN_SIZE} and {MAX_SIZE} and a finite rotation."
            ));
        }
        let (sin, cos) = degrees.to_radians().sin_cos();
        Ok(Self {
            grid: [size, 0, 0, 0],
            kinetics: [0.15, 0.13, 0.30, 2.7],
            orientation: [cos, sin, 0.0, 0.0],
        })
    }

    pub fn size(self) -> u32 {
        self.grid[0]
    }

    pub fn cell_count(self) -> usize {
        (self.size() as usize).pow(3)
    }

    pub fn seed(self, dissolved: f32) -> Result<Vec<Cell>, String> {
        self.seed_at(dissolved, &[0.0], self.size() as f32 * 0.16)
    }

    pub fn seed_layout(self, dissolved: f32, layout: SeedLayout) -> Result<Vec<Cell>, String> {
        match layout.pair_offset(self.size()) {
            Some(offset) => self.seed_at(dissolved, &[-offset, offset], self.size() as f32 * 0.09),
            None => self.seed(dissolved),
        }
    }

    pub(crate) fn isolated_left_seed(
        self,
        dissolved: f32,
        layout: SeedLayout,
    ) -> Result<Vec<Cell>, String> {
        let offset = layout
            .pair_offset(self.size())
            .ok_or("Select a pair layout for comparison.")?;
        self.seed_at(dissolved, &[-offset], self.size() as f32 * 0.09)
    }

    fn seed_at(self, dissolved: f32, offsets: &[f32], half: f32) -> Result<Vec<Cell>, String> {
        if !(0.0..=0.90).contains(&dissolved) {
            return Err("Initial dissolved salt must be between 0 and 0.90.".into());
        }
        let n = self.size() as usize;
        let center = (n as f32 - 1.0) * 0.5;
        let bevel = (half * 0.16).max(0.65);
        let [cos, sin, ..] = self.orientation;
        let mut field = Vec::with_capacity(self.cell_count());
        for z in 0..n {
            for y in 0..n {
                for x in 0..n {
                    let dy = y as f32 - center;
                    let dz = z as f32 - center;
                    let mut solid: f32 = 0.0;
                    for offset in offsets {
                        let dx = x as f32 - center - offset;
                        let qx = (cos * dx + sin * dz).abs() - (half - bevel);
                        let qy = dy.abs() - (half - bevel);
                        let qz = (-sin * dx + cos * dz).abs() - (half - bevel);
                        let outside = length([qx.max(0.0), qy.max(0.0), qz.max(0.0)]);
                        let inside = qx.max(qy).max(qz).min(0.0);
                        solid = solid.max((0.5 + bevel - (inside + outside)).clamp(0.0, 1.0));
                    }
                    field.push(Cell {
                        dissolved: dissolved * (1.0 - solid),
                        solid,
                    });
                }
            }
        }
        Ok(field)
    }

    pub fn step(self, source: &[Cell], destination: &mut [Cell]) {
        let n = self.size() as usize;
        let plane = n * n;
        assert_eq!(source.len(), self.cell_count());
        assert_eq!(destination.len(), source.len());

        for z in 0..n {
            let back = z.saturating_sub(1) * plane;
            let front = (z + 1).min(n - 1) * plane;
            for y in 0..n {
                let row = z * plane + y * n;
                let below = z * plane + y.saturating_sub(1) * n;
                let above = z * plane + (y + 1).min(n - 1) * n;
                for x in 0..n {
                    let i = row + x;
                    destination[i] = self.update(
                        source[i],
                        source[row + x.saturating_sub(1)],
                        source[row + (x + 1).min(n - 1)],
                        source[below + x],
                        source[above + x],
                        source[back + y * n + x],
                        source[front + y * n + x],
                    );
                }
            }
        }
    }

    fn update(
        self,
        center: Cell,
        west: Cell,
        east: Cell,
        down: Cell,
        up: Cell,
        back: Cell,
        front: Cell,
    ) -> Cell {
        let [diffusion, saturation, rate, _] = self.kinetics;
        let neighbors = [west, east, down, up, back, front];
        let mut flux = 0.0;
        let mut support = center.solid;
        for neighbor in neighbors {
            let mobility = 1.0 - center.solid.max(neighbor.solid);
            flux += mobility * (neighbor.dissolved - center.dissolved);
            support = support.max(neighbor.solid);
        }
        let dissolved = center.dissolved + diffusion * flux;
        let available = (dissolved - saturation).max(0.0);
        let contact = ((support - 0.08) / 0.92).max(0.0);
        let mut attached = 0.0;
        if available > 0.0 && contact > 0.0 && center.solid < 1.0 {
            let normal = [
                west.solid - east.solid,
                down.solid - up.solid,
                back.solid - front.solid,
            ];
            let requested = rate * available * contact * self.attachment_factor(normal);
            attached = requested.min(available).min(1.0 - center.solid);
        }
        Cell {
            dissolved: dissolved - attached,
            solid: center.solid + attached,
        }
    }

    fn attachment_factor(self, normal: [f32; 3]) -> f32 {
        let magnitude = length(normal);
        if magnitude < 1e-6 {
            return 1.0;
        }
        let [x, y, z] = normal;
        let [cos, sin, ..] = self.orientation;
        let nearest_axis = (cos * x + sin * z)
            .abs()
            .max(y.abs())
            .max((-sin * x + cos * z).abs())
            / magnitude;
        1.0 + self.kinetics[3] * (1.0 - nearest_axis).max(0.0)
    }
}

fn length([x, y, z]: [f32; 3]) -> f32 {
    (x * x + y * y + z * z).sqrt()
}

pub fn advance_cpu(model: Model, source: &mut Vec<Cell>, scratch: &mut Vec<Cell>, steps: u32) {
    for _ in 0..steps {
        model.step(source, scratch);
        std::mem::swap(source, scratch);
    }
}

pub fn inventory(field: &[Cell]) -> f64 {
    field
        .iter()
        .map(|cell| f64::from(cell.dissolved) + f64::from(cell.solid))
        .sum()
}

pub fn max_difference(reference: &[Cell], actual: &[Cell]) -> f32 {
    if reference.len() != actual.len() {
        return f32::INFINITY;
    }
    reference.iter().zip(actual).fold(0.0, |max, (a, b)| {
        let dissolved = (a.dissolved - b.dissolved).abs();
        let solid = (a.solid - b.solid).abs();
        if dissolved.is_finite() && solid.is_finite() {
            max.max(dissolved).max(solid)
        } else {
            f32::INFINITY
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closed_bath_conserves_inventory_and_grows() {
        for angle in [0.0, 33.0, 45.0] {
            let model = Model::new(27, angle).unwrap();
            let mut field = model.seed(DEFAULT_SALT).unwrap();
            let mut scratch = vec![Cell::default(); field.len()];
            let start = inventory(&field);
            let initial_solid: f32 = field.iter().map(|cell| cell.solid).sum();
            advance_cpu(model, &mut field, &mut scratch, 100);
            let final_solid: f32 = field.iter().map(|cell| cell.solid).sum();
            assert!(final_solid > initial_solid * 1.3);
            assert!((inventory(&field) / start - 1.0).abs() < 1e-6);
            assert!(
                field
                    .iter()
                    .all(|cell| cell.dissolved >= 0.0 && (0.0..=1.0).contains(&cell.solid))
            );
        }
    }

    #[test]
    fn rotation_moves_the_slow_facet_direction() {
        let axes = Model::new(24, 0.0).unwrap();
        let rotated = Model::new(24, 45.0).unwrap();
        let grid_axis = [1.0, 0.0, 0.0];
        let grid_diagonal = [1.0, 0.0, 1.0];
        assert!(axes.attachment_factor(grid_axis) < axes.attachment_factor(grid_diagonal));
        assert!(rotated.attachment_factor(grid_diagonal) < rotated.attachment_factor(grid_axis));
    }

    #[test]
    fn the_grown_crystal_follows_the_seed_orientation() {
        fn horizontal_extent(field: &[Cell], n: usize, direction: [f32; 2]) -> f32 {
            let mid = (n as f32 - 1.0) * 0.5;
            let y = n / 2;
            let mut extent: f32 = 0.0;
            for z in 0..n {
                for x in 0..n {
                    let dx = x as f32 - mid;
                    let dz = z as f32 - mid;
                    let across = -direction[1] * dx + direction[0] * dz;
                    let along = direction[0] * dx + direction[1] * dz;
                    if across.abs() <= 1.3 && field[(z * n + y) * n + x].solid >= 0.38 {
                        extent = extent.max(along);
                    }
                }
            }
            extent
        }

        for (angle, expected) in [(0.0, 1.0), (45.0, -1.0)] {
            let model = Model::new(49, angle).unwrap();
            let mut field = model.seed(DEFAULT_SALT).unwrap();
            let mut scratch = vec![Cell::default(); field.len()];
            advance_cpu(model, &mut field, &mut scratch, 86);
            let axis = horizontal_extent(&field, 49, [1.0, 0.0]);
            let diagonal = horizontal_extent(&field, 49, [std::f32::consts::FRAC_1_SQRT_2; 2]);
            assert!(
                (diagonal - axis) * expected > 1.0,
                "{angle}°: axis {axis}, diagonal {diagonal}"
            );
        }
    }

    #[test]
    fn undersaturated_solution_cannot_attach() {
        let model = Model::new(18, 24.0).unwrap();
        let initial = model.seed(0.10).unwrap();
        let mut field = initial.clone();
        let mut scratch = vec![Cell::default(); field.len()];
        advance_cpu(model, &mut field, &mut scratch, 40);
        assert!(
            field
                .iter()
                .zip(initial)
                .all(|(end, start)| end.solid == start.solid)
        );
    }
}
