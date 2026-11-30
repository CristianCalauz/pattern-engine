# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. It will let visitors grow a crystal, inspect how it uses dissolved material, and measure how different GPU implementations perform on the same workload.

## Current baseline

The local WebGPU lab grows cubic halite and rhombohedral calcite separately or together. The single-mineral experiments have single-seed and pair layouts with a controlled growth comparison. The mixed chamber has one seed per mineral and two independently conserved inventories that share the available liquid and solid space. It damps halite’s directional enhancement where the solid gradient is weak. Its cutaway switches between dissolved fields, and an inventory check reads the live GPU volume. The native benchmark and browser use the same WGSL growth kernels. The native mixed tuning sweep compares 105 variants on fresh or grown fields, including two ways to cache dissolved concentrations. The earlier 2D Gray–Scott prototype is available under `/prototype/`. See the [README](../README.md) for build and verification commands.

## First milestone

Grow a single halite crystal from a seed in a 3D volume of salt solution. A qualitative model will track diffusion in the liquid and direction-dependent attachment at the crystal surface. The viewer should let visitors orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for the GPU solver and renderer. The desktop benchmark and the browser lab share the solver kernels.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Planned work

**Add a third mineral.** Choose a mineral with a documented habit distinct from cubic halite and rhombohedral calcite. Extend the shared stencil and renderer to account for its solute, solid, and facet directions. Check the three independent balances and measure the performance cost of the wider state.

Deployment is deferred during local development.
