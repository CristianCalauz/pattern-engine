# Pattern Engine Development Log

Add a dated entry when a change, benchmark, or decision moves the project forward. Record what prompted the work, what changed, and what the checks or measurements showed. Keep prior results so changes in direction are easy to follow. Update the [roadmap](roadmap.md) when priorities change.

## 2026-11-30

### From the gravity simulator to a GPU stencil

The previous portfolio project explored efficiency through a gravity simulation. For Pattern Engine, the goal was to show a different kind of optimization. In Gray–Scott reaction–diffusion, each cell reads a small, fixed neighborhood from the previous step. Cells update independently within a step, and neighboring updates can reuse many of the same reads. The evolving field also gives visitors a direct way to see and interact with the computation.

Implemented a scalar JavaScript reference and two WebGPU kernels. The direct kernel fetches all nine inputs per cell. The tiled kernel shares a 16 × 16 tile and a one-cell halo across each workgroup. A correctness case emerged at the boundary. Threads beyond the grid still have to load safe values and reach the barrier, even though they write no output. The hardware check covers full tiles, partial tiles, grids smaller than a tile, and a brush stroke that wraps around two edges.

The first default parameters produced sparse spots. Trying several seeded parameter pairs led to the current labyrinth preset, which fills the viewport with ridges. WebGPU computes and shades the live field on the device. Chrome testing also verified the mobile layout and the CPU fallback with WebGPU disabled.

In one Chrome 158 reference run on the RTX 5070 Ti, the 512 × 512 workload took 105.60 ms on one CPU thread, 3.30 ms with the direct GPU kernel, and 3.40 ms with tiling. The tiled kernel was slightly faster at 1,000 × 1,000 in the same run. Both GPU paths passed the numerical check at both sizes. The difference was small enough that repeated measurements across grid sizes became the next step. The [README](../README.md#2d-reference-measurements) records the baseline numbers.

### Local version control

Established the prototype and documentation as the first local Git baseline on `main`. The project will track plans and development findings alongside the code while deployment is deferred.

### 3D crystal growth and the Rust stack

The lab shifted from general reaction–diffusion patterns to mineral growth because crystal structure gives us a way to connect the simulation rules to the shapes visitors see. We chose to model both growth and rendering in 3D. Halite is the first material. Its faceted growth gives us a visible starting point, and a single seed in solution gives us a small enough scenario to check diffusion, attachment, and salt balance.

Chose Rust, `wgpu`, and WGSL so the same GPU kernels can run in a native benchmark and in a live browser demo. We can compare native and browser measurements while developing one solver. The next milestone is the CPU reference for one growing crystal, followed by a direct GPU implementation we can test against it. The [roadmap](roadmap.md) records the scope and how it can expand to more crystals and materials.

### First 3D halite build

Implemented a closed growth chamber with two salt inventories per voxel. Diffusion exchanges dissolved material through the faces between cells. Attachment converts dissolved salt to solid and uses the lattice orientation to set the local rate. In the CPU checks, rotating the seed by 45° changed which directions the grown crystal extended furthest. The viewer renders the solid field on the GPU and exposes the dissolved field through a movable cutaway.

Both WGSL kernels passed the native comparison on grid edges 12, 17, 32, and 33, covering full and partial workgroups. Across those checks, the maximum field difference versus the CPU was `8.23e-6` and the maximum relative salt drift was `6.41e-8`.

One five-sample reference run used 24 steps per sample on the RTX 5070 Ti with Vulkan and NVIDIA driver 610.88. The entries below are median wall times in milliseconds.

| Grid | Rust CPU | GPU direct | GPU tiled |
| --- | ---: | ---: | ---: |
| 33³ | 5.924 | 0.130 | 0.125 |
| 64³ | 42.037 | 0.188 | 0.239 |
| 96³ | 139.208 | 0.462 | 0.519 |
| 128³ | 426.750 | 0.792 | 1.008 |

The direct kernel led on the larger grids even though tiling reduced the explicit reads in a full workgroup from 896 to 288. The 33³ wall times were close and the lead changed between runs. The next performance question is whether a different tile shape or load pattern can offset the synchronization and staging costs.

Chrome ran the WebAssembly build and validated all three browser benchmark sizes. An illustrative 64³ run gave 92.50 ms on the CPU, 3.00 ms for direct GPU reads, and 4.00 ms for tiling. At 96³, tiling had a lower browser wall time and a higher GPU pass time in the same session. Both measurements are shown so the browser-side wait and the time spent in the compute pass can be interpreted separately. The browser checks also covered orbit controls, growth playback, reset with a rotated seed, cutaway and slice controls, mobile layout, and the captured-frame fallback.
