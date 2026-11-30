# Pattern Engine

Pattern Engine is a parallel computing portfolio project focused on 3D crystal growth. The current prototype is an interactive 2D Gray–Scott reaction–diffusion lab and stencil benchmark. Its WebGPU path keeps the simulation state in GPU memory between compute and render passes. A smaller CPU simulation runs in a worker if WebGPU is unavailable.

See the [roadmap](docs/roadmap.md) for planned work and the [development log](docs/development-log.md) for the decisions and measurements behind it. Keep these files with the code changes they describe so the project history records how the implementation and the plan evolved.

## Run locally

The contents of `dist/` are the full website. Serve that directory over HTTPS or localhost with any static server. With Deno installed, run the following command from this directory and open `http://127.0.0.1:8080`.

```sh
deno run --allow-net=127.0.0.1:8080 --allow-read=dist serve.js
```

Open the **Benchmark** section to compare CPU, direct WebGPU and tiled WebGPU performance. Use a hardware-accelerated browser with WebGPU available for the compute comparison.

## How it works

- `dist/model.js` is the scalar reference. Each step reads the previous field, applies the nine-point Laplacian, then updates two concentrations using Gray–Scott kinetics. The boundaries wrap in both dimensions.
- `dist/shaders.js` contains both WGSL compute kernels. The direct kernel requests all nine samples per cell. The tiled kernel stages 16 × 16 cells plus 68 halo cells in 2,592 bytes of workgroup memory and synchronizes the workgroup before consuming them. Threads outside a partial tile still reach the barrier.
- `dist/webgpu.js` alternates the two storage buffers between reads and writes. The renderer shades the current buffer directly using a gradient of the V concentration. The initial PNG is a deterministic simulation frame.
- `dist/benchmark.js` times 48 identical steps for all implementations. It runs one warm-up and reports the median of five samples. The CPU timing runs inside its worker. GPU wall time covers submit through completion, with separate compute-pass timestamp measurements where available. Setup, rendering and field readback happen outside the timed sections. Each GPU field is compared against the CPU result across both channels.

The 7.1× figure describes the ratio of explicit global source reads for a full workgroup. Cache behavior, staging costs, and synchronization can change the measured result. Try different grid sizes to see how performance scales.

## Reference measurements

One Chrome 158 run on a Ryzen 7 9800X3D and RTX 5070 Ti produced these median wall times. Each row used 48 steps and five measured batches.

| Grid | CPU scalar | GPU direct | GPU tiled |
| --- | ---: | ---: | ---: |
| 512 × 512 | 105.60 ms | 3.30 ms | 3.40 ms |
| 1,000 × 1,000 | 362.50 ms | 3.30 ms | 3.20 ms |

Both kernels passed the `1e-4` validation threshold on both grids, with a maximum concentration error of `1.43e-6`. The difference between the GPU kernels was small in this run and changed direction with grid size.

## Verify the kernels

The hardware check compares both GPU kernels with the scalar reference on full, partial and sub-tile grids. Each check also exercises a brush stroke that wraps around two grid edges. Add `--benchmark` for a headless run of the same 512 × 512 benchmark.

```sh
deno run --allow-read=dist verify.js --benchmark
```

[John E. Pearson, *Complex Patterns in a Simple System*](https://arxiv.org/abs/patt-sol/9304003)
