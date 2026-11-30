# Pattern Engine Roadmap

Pattern Engine is a portfolio project about parallel computing and efficiency. Its goal is to make a GPU workload visible through a live reaction–diffusion simulation and let visitors measure what changes when the computation reuses data in workgroup memory.

## Current baseline

- Interactive Gray–Scott simulation with three presets, adjustable reaction rates, a brush and a CPU fallback.
- Single-threaded CPU reference and two WebGPU kernels that apply the same nine-point stencil. The benchmark reports wall time and checks the GPU output against the CPU for both concentration channels.
- Local preview, hardware verification and an initial set of reference measurements. See the [README](../README.md) for commands and baseline results.

## Planned work

1. **Measure scaling and variability.** Repeat the benchmark across the available grid sizes on the RTX 5070 Ti. Record the hardware, browser and driver, along with median wall time, spread across runs, and GPU-pass time when available. Keep the numerical error alongside those measurements. This is the next step because the faster kernel changed between the two measured grid sizes in the initial reference run.
2. **Test one tiling change at a time.** Compare the existing 16 × 16 workgroup with another shape or halo-loading strategy. Keep the initial field and step count fixed. Check the output on full and partial workgroups before comparing timing, then use the measurements to decide whether to keep the change.
3. **Write the portfolio case study.** Use a simulation image and the measurements to explain the stencil, the memory reuse, and what the observed results say about where time goes. Include the numerical check and enough context to reproduce the comparison.

The site can be served locally during development. Deployment is deferred.
