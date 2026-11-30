# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. It will let visitors grow a crystal, inspect how it uses dissolved material, and measure how different GPU implementations perform on the same workload.

## Current baseline

The existing 2D Gray–Scott prototype demonstrates a CPU reference, direct and shared-memory GPU kernels, and a browser benchmark that checks both GPU outputs. It provides a reference for the 3D project's compute and measurement workflow. See the [README](../README.md) for the prototype commands and measurements.

## First milestone

Grow a single halite crystal from a seed in a 3D volume of salt solution. A qualitative model will track diffusion in the liquid and direction-dependent attachment at the crystal surface. The viewer should let visitors orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for shared GPU compute and rendering shaders.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Planned work

1. **Validate the growth model.** Specify how dissolved salt moves and how the advancing crystal consumes it. Start with a small CPU reference and verify salt conservation in a closed volume. Check how the modeled facets respond when the seed is rotated relative to the grid.
2. **Run the same solver on desktop and web.** Use a direct WGSL kernel first. Verify its output against the CPU reference and use the simulation field to drive the 3D viewer in a WebGPU-capable browser.
3. **Measure 3D memory reuse.** Compare direct reads with workgroup tiling on the RTX 5070 Ti across several grid sizes. Record the adapter and backend, wall time, GPU timings where available, and numerical error. Measure rendering separately so changes in the camera or viewer do not affect the solver comparison.
4. **Extend the material model.** Add several halite seeds that share one concentration field, then add a second mineral with a different crystal structure. Model coexistence in one solution once we have a defensible chemistry model for the selected materials.

Deployment is deferred during local development.
