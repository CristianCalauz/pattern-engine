# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. It will let visitors grow a crystal, inspect how it uses dissolved material, and measure how different GPU implementations perform on the same workload.

## Current baseline

The local WebGPU lab grows cubic halite and rhombohedral calcite separately or together. The single-mineral experiments have single-seed and pair layouts with a controlled growth comparison. The mixed chamber has one seed per mineral and two independently conserved inventories that share the available liquid and solid space. Its cutaway switches between dissolved fields, and an inventory check reads the live GPU volume. The native benchmark and browser use the same WGSL growth kernels. The native mixed tuning sweep compares 91 variants on fresh or grown fields. The earlier 2D Gray–Scott prototype is available under `/prototype/`. See the [README](../README.md) for build and verification commands.

## First milestone

Grow a single halite crystal from a seed in a 3D volume of salt solution. A qualitative model will track diffusion in the liquid and direction-dependent attachment at the crystal surface. The viewer should let visitors orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for the GPU solver and renderer. The desktop benchmark and the browser lab share the solver kernels.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Planned work

**Test concentration reuse.** Stage both dissolved concentrations once per cached voxel and let neighboring threads reuse them. Compare the reduction in arithmetic with the additional workgroup memory. Use fresh and grown fields to check where this helps before expanding the chamber to more materials.

**Investigate dense growth.** Find where the CPU and GPU fields first diverge in the 49³ high-concentration case and check which update rule causes the difference.

Deployment is deferred during local development.
