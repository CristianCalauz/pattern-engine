//! A qualitative, closed-volume model of seeded mineral growth.
//!
//! Each voxel has dissolved and solid inventories in the same units. Pairwise
//! diffusion moves dissolved material between neighboring voxels. Attachment
//! transfers it to the solid. The crystal's facet directions control the rate
//! of attachment through an approximation of the solid-surface normal.

use bytemuck::{Pod, Zeroable};

pub const MIN_SIZE: u32 = 12;
pub const MAX_SIZE: u32 = 160;
pub const DEFAULT_SALT: f32 = 0.64;
pub const DEFAULT_TURN: f32 = 18.0;
pub(crate) const FACET_MIN_GRADIENT: f32 = 1.25;
const ATTACHMENT_MIN_SUPPORT: f32 = 0.08;

#[repr(u32)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mineral {
    Halite = 0,
    Calcite = 1,
    Fluorite = 2,
    Beryl = 3,
}

impl Mineral {
    pub fn name(self) -> &'static str {
        match self {
            Self::Halite => "Halite",
            Self::Calcite => "Calcite",
            Self::Fluorite => "Fluorite",
            Self::Beryl => "Beryl",
        }
    }

    pub fn facet_normals(self, degrees: f32) -> Vec<[f32; 3]> {
        let radians = degrees.to_radians();
        let (sin, cos) = radians.sin_cos();
        match self {
            Self::Halite => vec![[cos, 0.0, sin], [0.0, 1.0, 0.0], [-sin, 0.0, cos]],
            Self::Calcite => {
                // {10-14} in the hexagonal setting. The basal reciprocal length
                // is 2/(sqrt(3)*a), with axial component l/c.
                let basal = 2.0 / (3.0_f32.sqrt() * 4.991);
                let axial = 4.0 / 17.066;
                let scale = basal.hypot(axial);
                (0..3)
                    .map(|i| {
                        let (sin, cos) =
                            (radians + i as f32 * std::f32::consts::TAU / 3.0).sin_cos();
                        [basal * cos / scale, axial / scale, basal * sin / scale]
                    })
                    .collect()
            }
            Self::Fluorite => {
                // Four body diagonals represent the eight opposite {111} planes.
                let scale = 1.0 / 3.0_f32.sqrt();
                [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)]
                    .into_iter()
                    .map(|(x, z)| {
                        [
                            (cos * x - sin * z) * scale,
                            scale,
                            (sin * x + cos * z) * scale,
                        ]
                    })
                    .collect()
            }
            Self::Beryl => {
                // Six prism faces spaced 60° apart, plus two basal planes.
                (0..3)
                    .map(|i| {
                        let (sin, cos) =
                            (radians + i as f32 * std::f32::consts::FRAC_PI_3).sin_cos();
                        [cos, 0.0, sin]
                    })
                    .chain([[0.0, 1.0, 0.0]])
                    .collect()
            }
        }
    }
}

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
    // Grid edge, material index, reserved X tile bands, and uniform padding.
    grid: [u32; 4],
    // Diffusion, equilibrium, attachment and orientation sensitivity.
    kinetics: [f32; 4],
    // Each unit normal represents a pair of opposite faces.
    facets: [[f32; 4]; 4],
}

impl Model {
    pub fn new(size: u32, degrees: f32) -> Result<Self, String> {
        Self::for_mineral(size, degrees, Mineral::Halite)
    }

    pub fn for_mineral(size: u32, degrees: f32, mineral: Mineral) -> Result<Self, String> {
        if !(MIN_SIZE..=MAX_SIZE).contains(&size) || !degrees.is_finite() {
            return Err(format!(
                "Use a grid edge between {MIN_SIZE} and {MAX_SIZE} and a finite rotation."
            ));
        }
        let kinetics = match mineral {
            Mineral::Halite => [0.15, 0.13, 0.30, 2.7],
            Mineral::Calcite => [0.15, 0.13, 0.24, 1.3],
            Mineral::Fluorite => [0.15, 0.13, 0.27, 1.75],
            Mineral::Beryl => [0.15, 0.13, 0.09, 2.4],
        };
        let mut facets = [[0.0; 4]; 4];
        for (plane, [x, y, z]) in facets.iter_mut().zip(mineral.facet_normals(degrees)) {
            *plane = [x, y, z, 0.0];
        }
        Ok(Self {
            grid: [size, mineral as u32, 0, 0],
            kinetics,
            facets,
        })
    }

    pub(crate) fn mineral(&self) -> Mineral {
        match self.grid[1] {
            1 => Mineral::Calcite,
            2 => Mineral::Fluorite,
            3 => Mineral::Beryl,
            _ => Mineral::Halite,
        }
    }

    pub fn size(self) -> u32 {
        self.grid[0]
    }

    pub(crate) fn with_reserved_x_tiles(mut self, count: u32) -> Self {
        self.grid[2] = count;
        self
    }

    pub fn cell_count(self) -> usize {
        (self.size() as usize).pow(3)
    }

    pub fn seed(self, dissolved: f32) -> Result<Vec<Cell>, String> {
        self.seed_at(dissolved, &[[0.0, 0.0]], self.seed_half_width())
    }

    pub(crate) fn seed_half_width(self) -> f32 {
        let fraction = match self.mineral() {
            Mineral::Halite => 0.16,
            Mineral::Calcite => 0.13,
            Mineral::Fluorite => 0.12,
            Mineral::Beryl => 0.105,
        };
        self.size() as f32 * fraction
    }

    pub fn seed_layout(self, dissolved: f32, layout: SeedLayout) -> Result<Vec<Cell>, String> {
        match layout.pair_offset(self.size()) {
            Some(offset) => self.seed_at(
                dissolved,
                &[[-offset, 0.0], [offset, 0.0]],
                self.pair_half_width()?,
            ),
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
        self.seed_at(dissolved, &[[-offset, 0.0]], self.pair_half_width()?)
    }

    fn pair_half_width(self) -> Result<f32, String> {
        let fraction = match self.mineral() {
            Mineral::Halite => 0.09,
            Mineral::Calcite => 0.065,
            Mineral::Fluorite => 0.058,
            Mineral::Beryl => return Err("Beryl uses a single seed.".into()),
        };
        Ok(self.size() as f32 * fraction)
    }

    fn projections(&self, [x, y, z]: [f32; 3]) -> [f32; 4] {
        if self.mineral() == Mineral::Halite {
            let [cos, _, sin, _] = self.facets[0];
            [cos * x + sin * z, y, -sin * x + cos * z, 0.0]
        } else {
            self.facets.map(|[a, b, c, _]| a * x + b * y + c * z)
        }
    }

    pub(crate) fn seed_at(
        self,
        dissolved: f32,
        offsets: &[[f32; 2]],
        half: f32,
    ) -> Result<Vec<Cell>, String> {
        if !(0.0..=0.90).contains(&dissolved) {
            return Err("Initial dissolved level must be between 0 and 0.90.".into());
        }
        let n = self.size() as usize;
        let center = (n as f32 - 1.0) * 0.5;
        let bevel = (half * 0.16).max(0.65);
        let is_halite = self.mineral() == Mineral::Halite;
        let basal_scale = if self.mineral() == Mineral::Beryl {
            1.0 / 1.8
        } else {
            1.0
        };
        let mut field = Vec::with_capacity(self.cell_count());
        for z in 0..n {
            for y in 0..n {
                for x in 0..n {
                    let dy = y as f32 - center;
                    let dz = z as f32 - center;
                    let mut solid: f32 = 0.0;
                    for &[offset_x, offset_z] in offsets {
                        let dx = x as f32 - center - offset_x;
                        let [x_plane, y_plane, z_plane, fourth] =
                            self.projections([dx, dy, dz - offset_z]).map(f32::abs);
                        let fill = if is_halite {
                            let [qx, qy, qz] =
                                [x_plane, y_plane, z_plane].map(|plane| plane - (half - bevel));
                            let outside = length([qx.max(0.0), qy.max(0.0), qz.max(0.0)]);
                            let inside = qx.max(qy).max(qz).min(0.0);
                            0.5 + bevel - (inside + outside)
                        } else {
                            0.5 + half - x_plane.max(y_plane).max(z_plane).max(fourth * basal_scale)
                        };
                        solid = solid.max(fill.clamp(0.0, 1.0));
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
        step_cells(self.size(), source, destination, |center, neighbors| {
            self.update(center, neighbors).0
        });
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn step_with_attachment_count(
        self,
        source: &[Cell],
        destination: &mut [Cell],
    ) -> usize {
        let mut count = 0;
        step_cells(self.size(), source, destination, |center, neighbors| {
            let (cell, active) = self.update(center, neighbors);
            count += usize::from(active);
            cell
        });
        count
    }

    pub(crate) fn attachment_profile(self, source: &[Cell]) -> (Vec<u32>, usize) {
        let edge = self.size() as usize;
        let mut counts = vec![0; edge];
        let mut skipped = 0;
        visit_cells(self.size(), source, |index, center, neighbors| {
            counts[(index / edge) % edge] += u32::from(self.update(center, neighbors).1);
            let supported = center.solid > ATTACHMENT_MIN_SUPPORT
                || neighbors
                    .iter()
                    .any(|cell| cell.solid > ATTACHMENT_MIN_SUPPORT);
            skipped += usize::from(center.solid >= 1.0 || !supported);
        });
        (counts, skipped)
    }

    fn update(&self, center: Cell, neighbors: [Cell; 6]) -> (Cell, bool) {
        let mut flux = 0.0;
        let mut support = center.solid;
        for neighbor in neighbors {
            let mobility = 1.0 - center.solid.max(neighbor.solid);
            flux += mobility * (neighbor.dissolved - center.dissolved);
            support = support.max(neighbor.solid);
        }
        let dissolved = center.dissolved + self.diffusion() * flux;
        let available = (dissolved - self.saturation()).max(0.0);
        let min_gradient = if matches!(self.mineral(), Mineral::Fluorite | Mineral::Beryl) {
            FACET_MIN_GRADIENT
        } else {
            0.0
        };
        let request = self.attachment_request(
            center.solid,
            neighbors.map(|cell| cell.solid),
            available,
            support,
            min_gradient,
        );
        let attached = request.unwrap_or(0.0).min(1.0 - center.solid);
        (
            Cell {
                dissolved: dissolved - attached,
                solid: center.solid + attached,
            },
            request.is_some(),
        )
    }

    pub(crate) fn diffusion(&self) -> f32 {
        self.kinetics[0]
    }

    pub(crate) fn saturation(&self) -> f32 {
        self.kinetics[1]
    }

    pub(crate) fn with_attachment_scale(mut self, scale: f32) -> Self {
        self.kinetics[2] *= scale;
        self
    }

    pub(crate) fn requested(
        &self,
        solid: f32,
        neighbors: [f32; 6],
        available: f32,
        support: f32,
        min_gradient: f32,
    ) -> f32 {
        self.attachment_request(solid, neighbors, available, support, min_gradient)
            .unwrap_or(0.0)
    }

    fn attachment_request(
        &self,
        solid: f32,
        neighbors: [f32; 6],
        available: f32,
        support: f32,
        min_gradient: f32,
    ) -> Option<f32> {
        let contact = ((support - ATTACHMENT_MIN_SUPPORT) / 0.92).max(0.0);
        if available <= 0.0 || contact <= 0.0 || solid >= 1.0 {
            return None;
        }
        let [west, east, down, up, back, front] = neighbors;
        let normal = [west - east, down - up, back - front];
        let contact = if self.mineral() == Mineral::Calcite {
            // A tilted face has more backing than a narrow projection.
            let backing: f32 = neighbors.into_iter().sum();
            contact * (backing / 3.0).min(1.0)
        } else {
            contact
        };
        let requested =
            self.kinetics[2] * available * contact * self.attachment_factor(normal, min_gradient);
        Some(requested.min(available))
    }

    fn attachment_factor(&self, normal: [f32; 3], min_gradient: f32) -> f32 {
        let magnitude = length(normal);
        if magnitude < 1e-6 {
            return 1.0;
        }
        let [a, b, c, d] = self.projections(normal).map(f32::abs);
        let peak = a.max(b).max(c).max(d);
        // Weak gradients give an unreliable direction. Fade their directional
        // enhancement toward zero without changing the rate at a sharp front.
        let misalignment = if magnitude < min_gradient {
            (magnitude - peak) / min_gradient
        } else {
            1.0 - peak / magnitude
        };
        let factor = 1.0 + self.kinetics[3] * misalignment.max(0.0);
        if self.mineral() == Mineral::Beryl {
            // Basal faces advance faster than prism walls in this qualitative model.
            factor * (1.0 + 0.45 * (normal[1].abs() / magnitude))
        } else {
            factor
        }
    }
}

fn length([x, y, z]: [f32; 3]) -> f32 {
    (x * x + y * y + z * z).sqrt()
}

pub(crate) fn step_cells<C: Copy>(
    size: u32,
    source: &[C],
    destination: &mut [C],
    mut update: impl FnMut(C, [C; 6]) -> C,
) {
    assert_eq!(destination.len(), source.len());
    visit_cells(size, source, |index, center, neighbors| {
        destination[index] = update(center, neighbors);
    });
}

fn visit_cells<C: Copy>(size: u32, source: &[C], mut visit: impl FnMut(usize, C, [C; 6])) {
    let n = size as usize;
    let plane = n * n;
    assert_eq!(source.len(), plane * n);
    for z in 0..n {
        let back = z.saturating_sub(1) * plane;
        let front = (z + 1).min(n - 1) * plane;
        for y in 0..n {
            let row = z * plane + y * n;
            let below = z * plane + y.saturating_sub(1) * n;
            let above = z * plane + (y + 1).min(n - 1) * n;
            for x in 0..n {
                let i = row + x;
                visit(
                    i,
                    source[i],
                    [
                        source[row + x.saturating_sub(1)],
                        source[row + (x + 1).min(n - 1)],
                        source[below + x],
                        source[above + x],
                        source[back + y * n + x],
                        source[front + y * n + x],
                    ],
                );
            }
        }
    }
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
        assert!(
            axes.attachment_factor(grid_axis, 0.0) < axes.attachment_factor(grid_diagonal, 0.0)
        );
        assert!(
            rotated.attachment_factor(grid_diagonal, 0.0)
                < rotated.attachment_factor(grid_axis, 0.0)
        );
    }

    #[test]
    fn damping_weak_gradients_preserves_directional_growth_at_sharp_faces() {
        let halite = Model::new(24, 0.0).unwrap();
        let weak_diagonal = [0.05, 0.05, 0.0];
        let sharp_diagonal = [0.8, 0.8, 0.0];
        let weak_enhancement = halite.attachment_factor(weak_diagonal, 1.0) - 1.0;
        assert!((weak_enhancement - 2.7 * (length(weak_diagonal) - 0.05)).abs() < 1e-6);
        assert_eq!(halite.attachment_factor([0.05, 0.0, 0.0], 1.0), 1.0);
        assert_eq!(halite.attachment_factor([0.0; 3], 1.0), 1.0);
        assert_eq!(
            halite.attachment_factor(sharp_diagonal, 1.0),
            halite.attachment_factor(sharp_diagonal, 0.0),
        );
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

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn attachment_count_requires_dissolved_supply_support_and_space() {
        let model = Model::new(12, 18.0).unwrap();
        let mut output = vec![Cell::default(); model.cell_count()];
        for (dissolved, solid, expected) in [
            (0.64, 0.0, 0),
            (0.64, 0.08, 0),
            (model.saturation(), 0.25, 0),
            (0.64, 1.0, 0),
            (0.64, 0.25, model.cell_count()),
        ] {
            let field = vec![Cell { dissolved, solid }; model.cell_count()];
            assert_eq!(
                model.step_with_attachment_count(&field, &mut output),
                expected
            );
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    #[test]
    fn attachment_count_uses_diffused_supply_and_reflecting_faces() {
        let model = Model::new(12, 18.0).unwrap();
        let mut field = vec![
            Cell {
                dissolved: 0.64,
                solid: 0.0
            };
            model.cell_count()
        ];
        // Three face neighbors supply this initially unsaturated corner cell.
        field[0] = Cell {
            dissolved: 0.0,
            solid: 0.5,
        };
        let mut counted = vec![Cell::default(); field.len()];
        let mut reference = counted.clone();
        model.step(&field, &mut reference);
        assert_eq!(model.step_with_attachment_count(&field, &mut counted), 4);
        assert!(counted[0].solid > field[0].solid);
        assert_eq!(max_difference(&reference, &counted), 0.0);
    }

    #[test]
    fn calcite_uses_tilted_rhombohedral_facets() {
        let facets = Mineral::Calcite.facet_normals(18.0);
        for i in 0..facets.len() {
            let normal = facets[i];
            let adjacent = facets[(i + 1) % facets.len()];
            let dot: f32 = normal.into_iter().zip(adjacent).map(|(a, b)| a * b).sum();
            assert!((length(normal) - 1.0).abs() < 1e-6);
            assert!((dot.acos().to_degrees() - 74.94).abs() < 0.02);
        }
        let model = Model::for_mineral(32, 18.0, Mineral::Calcite).unwrap();
        assert!(
            model.attachment_factor(facets[0], 0.0) < model.attachment_factor([0.0, 1.0, 0.0], 0.0)
        );
    }

    #[test]
    fn fluorite_seed_uses_all_four_pairs_of_octahedral_faces() {
        let normals = Mineral::Fluorite.facet_normals(23.0);
        assert_eq!(normals.len(), 4);
        for (i, normal) in normals.iter().enumerate() {
            assert!((length(*normal) - 1.0).abs() < 1e-6);
            for other in &normals[..i] {
                let alignment: f32 = normal.iter().zip(other).map(|(x, y)| x * y).sum();
                assert!((alignment.abs() - 1.0 / 3.0).abs() < 1e-6);
            }
        }
        let edge = 49;
        let model = Model::for_mineral(edge, 0.0, Mineral::Fluorite).unwrap();
        let field = model.seed(DEFAULT_SALT).unwrap();
        let sample = |x, y, z| field[((z * edge + y) * edge + x) as usize].solid;
        assert!(sample(32, 24, 24) > 0.9);
        assert_eq!(sample(32, 32, 24), 0.0);
    }

    #[test]
    fn beryl_seed_has_six_side_faces_and_two_flat_ends() {
        let normals = Mineral::Beryl.facet_normals(23.0);
        assert_eq!(normals.len(), 4);
        assert_eq!(normals[3], [0.0, 1.0, 0.0]);
        for (index, normal) in normals[..3].iter().enumerate() {
            assert!((length(*normal) - 1.0).abs() < 1e-6);
            assert_eq!(normal[1], 0.0);
            for other in &normals[..index] {
                let dot: f32 = normal.iter().zip(other).map(|(a, b)| a * b).sum();
                assert!((dot.abs() - 0.5).abs() < 1e-6);
            }
        }
        let model = Model::for_mineral(49, 0.0, Mineral::Beryl).unwrap();
        let field = model.seed(DEFAULT_SALT).unwrap();
        let solid = |x, y, z| field[(((z + 24) * 49 + y + 24) * 49 + x + 24) as usize].solid;
        assert!(solid(5, 0, 0) > 0.6);
        assert_eq!(solid(5, 0, 4), 0.0);
        assert!(solid(0, 8, 0) > 0.9);
        assert_eq!(solid(0, 11, 0), 0.0);
        assert!(
            model
                .seed_layout(DEFAULT_SALT, SeedLayout::ClosePair)
                .is_err()
        );
        assert!(
            model.attachment_factor([0.0, 1.0, 0.0], FACET_MIN_GRADIENT)
                > model.attachment_factor([1.0, 0.0, 0.0], FACET_MIN_GRADIENT)
        );
    }

    #[test]
    fn isolated_beryl_grows_axially_and_conserves_inventory() {
        let edge = 64;
        let model = Model::for_mineral(edge, 18.0, Mineral::Beryl).unwrap();
        let mut field = model.seed(DEFAULT_SALT).unwrap();
        let start = inventory(&field);
        let initial_solid: f32 = field.iter().map(|cell| cell.solid).sum();
        let mut scratch = vec![Cell::default(); field.len()];
        advance_cpu(model, &mut field, &mut scratch, 120);
        let solid: f32 = field.iter().map(|cell| cell.solid).sum();
        assert!(solid > initial_solid * 1.3);
        assert!((inventory(&field) / start - 1.0).abs() < 1e-6);
        assert!(
            field
                .iter()
                .all(|cell| (0.0..=1.0).contains(&cell.solid)
                    && (0.0..=1.0).contains(&cell.dissolved))
        );
        let mut lo = [edge as usize; 3];
        let mut hi = [0; 3];
        let edge = edge as usize;
        for (index, _) in field
            .iter()
            .enumerate()
            .filter(|(_, cell)| cell.solid >= 0.38)
        {
            let position = [index % edge, (index / edge) % edge, index / (edge * edge)];
            for axis in 0..3 {
                lo[axis] = lo[axis].min(position[axis]);
                hi[axis] = hi[axis].max(position[axis]);
            }
        }
        let [x, y, z] = std::array::from_fn(|axis| hi[axis] - lo[axis] + 1);
        assert!(
            lo[1] > 0 && hi[1] < edge - 1 && y as f32 > 1.3 * x.max(z) as f32,
            "grown extents {x} × {y} × {z}"
        );
    }

    #[test]
    fn calcite_seed_grows_without_material_loss() {
        let model = Model::for_mineral(35, 33.0, Mineral::Calcite).unwrap();
        for layout in [
            SeedLayout::Single,
            SeedLayout::ClosePair,
            SeedLayout::WidePair,
        ] {
            let mut field = model.seed_layout(DEFAULT_SALT, layout).unwrap();
            let mut scratch = vec![Cell::default(); field.len()];
            let start = inventory(&field);
            let initial_solid: f32 = field.iter().map(|cell| cell.solid).sum();
            advance_cpu(model, &mut field, &mut scratch, 75);
            let final_solid: f32 = field.iter().map(|cell| cell.solid).sum();
            assert!(final_solid > initial_solid * 1.3);
            assert!((inventory(&field) / start - 1.0).abs() < 1e-6);
        }
    }
}
