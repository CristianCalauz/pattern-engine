# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. It will let visitors grow a crystal, inspect how it uses dissolved material, and measure how different GPU implementations perform on the same workload.

## Current baseline

The first 3D milestone runs in a local WebGPU browser and a native benchmark. Both use the same WGSL growth kernels. The lab shows a single halite crystal with orbit, cutaway, and an ion lattice view. The native tuning sweep measured workgroup shapes and halo loaders across Vulkan and Direct3D 12. Its results informed the defaults used by both builds. The earlier 2D Gray–Scott prototype is available under `/prototype/`. See the [README](../README.md) for build and verification commands.

## First milestone

Grow a single halite crystal from a seed in a 3D volume of salt solution. A qualitative model will track diffusion in the liquid and direction-dependent attachment at the crystal surface. The viewer should let visitors orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for the GPU solver and renderer. The desktop benchmark and the browser lab share the solver kernels.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Planned work

1. **Grow multiple seeds.** Give several halite seeds one shared concentration field. Check whether nearby crystals grow differently from isolated ones while preserving the closed chamber's salt balance.
2. **Add a second mineral.** Choose a material with visibly different crystal symmetry and verify its growth rules independently.
3. **Model coexistence.** Define a chemistry model for the selected materials and use it to simulate different minerals growing in the same solution.

Deployment is deferred during local development.
