pub mod benchmark;
pub mod gpu;
pub mod model;

#[cfg(target_arch = "wasm32")]
mod web;
