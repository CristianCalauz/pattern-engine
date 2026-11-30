# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. It will let visitors grow a crystal, inspect how it uses dissolved material, and measure how different GPU implementations perform on the same workload.

## Current baseline

The local WebGPU lab grows cubic halite and rhombohedral calcite in separate experiments. Each supports a single seed and two pair layouts with a shared dissolved field for that mineral. The cutaway shows depletion, and the growth comparison measures each pair against a matching isolated seed. The native benchmark and browser use the same WGSL growth kernels. The earlier 2D Gray–Scott prototype is available under `/prototype/`. See the [README](../README.md) for build and verification commands.

## First milestone

Grow a single halite crystal from a seed in a 3D volume of salt solution. A qualitative model will track diffusion in the liquid and direction-dependent attachment at the crystal surface. The viewer should let visitors orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for the GPU solver and renderer. The desktop benchmark and the browser lab share the solver kernels.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Planned work

**Model coexistence.** Define how the halite and calcite solute inventories and saturation conditions interact in a shared solution. Check each inventory before using the model to grow both minerals in one chamber.

Deployment is deferred during local development.
