# Pattern Engine Development Log

Add a dated entry when a change, benchmark, or decision moves the project forward. Record what prompted the work, what changed, and what the checks or measurements showed. Keep prior results so changes in direction are easy to follow. Update the [roadmap](roadmap.md) when priorities change.

## 2026-11-30

### From the gravity simulator to a GPU stencil

The previous portfolio project explored efficiency through a gravity simulation. For Pattern Engine, the goal was to show a different kind of optimization. In Gray–Scott reaction–diffusion, each cell reads a small, fixed neighborhood from the previous step. Cells update independently within a step, and neighboring updates can reuse many of the same reads. The evolving field also gives visitors a direct way to see and interact with the computation.

Implemented a scalar JavaScript reference and two WebGPU kernels. The direct kernel fetches all nine inputs per cell. The tiled kernel shares a 16 × 16 tile and a one-cell halo across each workgroup. A correctness case emerged at the boundary. Threads beyond the grid still have to load safe values and reach the barrier, even though they write no output. The hardware check covers full tiles, partial tiles, grids smaller than a tile, and a brush stroke that wraps around two edges.

The first default parameters produced sparse spots. Trying several seeded parameter pairs led to the current labyrinth preset, which fills the viewport with ridges. WebGPU computes and shades the live field on the device. Chrome testing also verified the mobile layout and the CPU fallback with WebGPU disabled.

In one Chrome 158 reference run on the RTX 5070 Ti, the 512 × 512 workload took 105.60 ms on one CPU thread, 3.30 ms with the direct GPU kernel, and 3.40 ms with tiling. The tiled kernel was slightly faster at 1,000 × 1,000 in the same run. Both GPU paths passed the numerical check at both sizes. The difference was small enough that repeated measurements across grid sizes became the next step. The [README](../README.md#reference-measurements) records the baseline numbers.

### Local version control

Established the prototype and documentation as the first local Git baseline on `main`. The project will track plans and development findings alongside the code while deployment is deferred.

### 3D crystal growth and the Rust stack

The lab shifted from general reaction–diffusion patterns to mineral growth because crystal structure gives us a way to connect the simulation rules to the shapes visitors see. We chose to model both growth and rendering in 3D. Halite is the first material. Its faceted growth gives us a visible starting point, and a single seed in solution gives us a small enough scenario to check diffusion, attachment, and salt balance.

Chose Rust, `wgpu`, and WGSL so the same GPU kernels can run in a native benchmark and in a live browser demo. We can compare native and browser measurements while developing one solver. The next milestone is the CPU reference for one growing crystal, followed by a direct GPU implementation we can test against it. The [roadmap](roadmap.md) records the scope and how it can expand to more crystals and materials.
