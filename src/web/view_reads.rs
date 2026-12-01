use wasm_bindgen::JsValue;

use super::{VIEW_SHADER, js};

#[derive(Clone, Copy)]
pub(super) enum ViewReads {
    Original,
    Nearest,
    Trilinear,
    Indexed,
}

impl ViewReads {
    pub(super) fn parse(mode: &str) -> Result<Self, JsValue> {
        match mode {
            "original" => Ok(Self::Original),
            "nearest" => Ok(Self::Nearest),
            "trilinear" => Ok(Self::Trilinear),
            "indexed" => Ok(Self::Indexed),
            _ => Err(js(
                "Expected original, nearest, trilinear, or indexed field reads.",
            )),
        }
    }

    pub(super) fn shader(self) -> Result<String, JsValue> {
        match self {
            Self::Original => Ok(VIEW_SHADER.to_owned()),
            Self::Nearest => {
                const DECLARATION: &str = "    var t = start;";
                const CONDITION: &str = "        if (nearest(p) >= 0.08";
                if VIEW_SHADER.matches(DECLARATION).count() != 1
                    || VIEW_SHADER.matches(CONDITION).count() != 1
                {
                    return Err(js("Could not locate the original ray march."));
                }
                Ok(VIEW_SHADER
                    .replace(DECLARATION, "    var t = start;\n    var previous_voxel = 0xffffffffu;\n    var nearest_solid = 0.0;")
                    .replace(CONDITION,
                        "        let voxel = cell_index(vec3i(round(grid_point(p))));\n\
                        if (voxel != previous_voxel) {\n\
                            previous_voxel = voxel;\n\
                            nearest_solid = solid(field_cell(voxel));\n\
                        }\n\
                        if (nearest_solid >= 0.08"))
            }
            Self::Trilinear | Self::Indexed => {
                let (prelude, sampling) = VIEW_SHADER
                    .split_once("fn sample_field(")
                    .ok_or_else(|| js("Could not locate trilinear sampling."))?;
                let (_, remainder) = sampling
                    .split_once("fn paired_amounts(")
                    .ok_or_else(|| js("Could not locate the end of trilinear sampling."))?;
                let variant = if matches!(self, Self::Indexed) {
                    include_str!("../shaders/view_corner_offsets.wgsl")
                } else {
                    include_str!("../shaders/view_clamped_corners.wgsl")
                };
                Ok(format!("{prelude}{variant}\nfn paired_amounts({remainder}"))
            }
        }
    }
}
