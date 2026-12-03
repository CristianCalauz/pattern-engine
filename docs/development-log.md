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

### 3D workgroup and halo tuning

Specialized the same WGSL solver at pipeline creation to compare five workgroup shapes. For each shape the native `--tune` sweep measures direct reads, the original loader with edge lanes loading face neighbors, the new loader that assigns adjacent lanes consecutive face cells, and a loader that stages the whole padded box. The box includes unused edges and corners. Matching shapes isolate the effect of the loader. All 20 variants passed the CPU and salt-balance checks at grid edges 33, 64, 96, 128, and 160. The worst field error across the sweeps was `4.32e-7` and the worst relative salt drift was `1.18e-8`.

Two Vulkan sweeps on the RTX 5070 Ti used 24 steps and 11 measured samples per variant after a warm-up. These are the median GPU pass times from the second sweep in milliseconds.

| Grid | Direct 8 × 4 × 4 | Direct 32 × 2 × 2 | Edge lanes 8 × 4 × 4 | Edge lanes 16 × 4 × 4 | Consecutive face cells 16 × 4 × 4 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 33³ | 0.045 | 0.041 | 0.056 | 0.052 | 0.046 |
| 64³ | 0.120 | 0.084 | 0.148 | 0.117 | 0.107 |
| 96³ | 0.340 | 0.210 | 0.421 | 0.312 | 0.275 |
| 128³ | 0.689 | 0.479 | 0.902 | 0.690 | 0.601 |
| 160³ | 2.098 | 1.656 | 2.459 | 2.138 | 2.024 |

The 32 × 2 × 2 direct kernel led on Vulkan at 64³ through 160³ in both sweeps. At 128³, changing the halo loader at the same 16 × 4 × 4 shape reduced tiled pass time from 0.690 to 0.601 ms. The full workgroup requests the same 544 cells with either face loader, so the request count alone misses the difference. Direct reads still had the lowest pass time.

A Direct3D 12 sweep with DXC showed a smaller direct-kernel gain at 128³, from 0.816 to 0.806 ms, and a regression at 33³, from 0.041 to 0.047 ms. The new tiled path reduced 128³ pass time from 1.493 to 1.273 ms versus the original tiled default. The legacy Direct3D shader compiler took too long to compile the sweep, so this comparison used DXC from the Windows SDK. These measurements led to the 32 × 2 × 2 direct live kernel and the 16 × 4 × 4 tiled benchmark path.

The shipped defaults passed the native checks on both backends and the Chrome checks at 33³, 64³, and 96³. In the 96³ Chrome sample, both GPU paths had 3.90 ms median wall time at the displayed precision. GPU pass times were 0.20 ms for direct and 0.33 ms for tiled. The browser benchmark now reports each workgroup shape beside its timing.

### Neighboring crystals in one chamber

Added centered single-seed, nearby pair, and wide pair layouts. Both halite seeds share the dissolved salt field and the selected lattice rotation. Seeding changes the initial field, so both GPU kernels can use the same diffusion and attachment update as the single-seed benchmark. The nearby pair opens by default with the two growing surfaces visible.

To isolate the effect of a neighbor, the comparison runs the same left seed at the same position with and without a right seed. Both runs use a 64³ grid, 120 steps, the same starting dissolved salt level, and the same rotation. The added seed displaces liquid on the right. We measure the change in solid salt in the fixed left half, which stays well-defined when the surfaces meet. Each run checks its own closed-volume salt inventory.

At the default salt level of `0.64` and rotation of `18°`, the CPU reference measured the following gains in model units. The matching isolated controls account for the change in seed position between layouts.

| Layout | Distance between centers | Isolated | Paired | Change |
| --- | ---: | ---: | ---: | ---: |
| Nearby pair | 20 voxels | 29,462.254 | 28,996.436 | −1.58% |
| Wide pair | 36 voxels | 30,726.401 | 30,496.068 | −0.75% |

Both native GPU kernels passed the field comparison with a maximum error of `1.42e-5` and a maximum relative salt drift of `4.80e-8` on Vulkan. Chrome reproduced the proximity effect and showed zero growth in both trials at a salt level of `0.08`. The comparison and the performance benchmark use separate runs, so changing the seed layout leaves the single-seed benchmark comparable to prior results.

### Calcite as a second mineral

Chose calcite for its oblique `{104}` faces and threefold symmetry. The solver derives three tilted normals from measured hexagonal-setting lattice lengths of 4.991 Å and 17.066 Å. The normals are rotated 120° apart around the vertical axis, and each represents a pair of opposing faces. The seed and the attachment rule use the same directions. The viewer draws the idealized rhombohedron from the Rust normals and uses a blue tint to distinguish the calcite experiment. [Calcite growth study](https://pmc.ncbi.nlm.nih.gov/articles/PMC5638089/) · [Single-crystal diffraction data](https://pmc.ncbi.nlm.nih.gov/articles/PMC1863445/)

The first calcite rule amplified narrow tips. The revised rule uses a smaller directional rate difference and gives calcite attachment more weight where neighboring voxels provide a broader solid surface. This is a qualitative rule with dimensionless kinetics. The calcite trial tracks an effective dissolved CaCO₃ inventory, and halite retains its original attachment rule.

The native calcite checks passed on the RTX 5070 Ti with Vulkan. Across four single-seed checks and both 120-step pair comparisons, the maximum CPU–GPU field error was `1.01e-6` and the maximum relative inventory drift was `1.05e-7`. In the default 64³ calcite trials, the nearby pair gained 2.54% less solid in the left half than its isolated control. The wide pair gained 0.01% less. The halite pair checks reproduced their earlier −1.58% and −0.75% results.

The Direct3D 12 checks also passed. Chrome verified both minerals at all three browser benchmark sizes and ran the calcite pair comparison. Switching minerals resets the chamber and restores each mineral’s seed layout for that session.

### Halite and calcite in a shared chamber

Brine measurements from Great Inagua found that calcium carbonate and halite began precipitating at different stages of seawater concentration. We represented each mineral with a separate effective dissolved inventory and let the growing solids interact through the geometry of the shared chamber. The saturation thresholds are dimensionless. Quantitative brine speciation would require ion activities and corrections for solution nonideality. [Great Inagua brine study](https://cris.huji.ac.il/en/publications/the-evaporation-path-of-seawater-and-the-coprecipitation-of-brsup/) · [USGS PHREEQC documentation](https://water.usgs.gov/water-resources/software/PHREEQC/documentation/phreeqc3-html/phreeqc3-2.htm)

Both species diffuse across a face using the smaller of the two voxels’ effective liquid fractions. As the crystals meet, attachment requests divide the remaining solid capacity in proportion to their requested amounts. Each 16-byte mixed voxel stores dissolved and solid values for both minerals. The 8-byte single-mineral fields still use the original transport equation. Both formats share the WGSL dispatch and halo loaders. The viewer colors the surface by local solid composition and displays either dissolved field in its cutaway.

The first browser frame after growth showed the halite front obscuring most of the calcite. The mixed preset now starts with a smaller halite seed, a larger calcite seed, and slightly more space between them so both habits are visible as they approach. The CPU checks cover actual contact, simultaneous attachment into a nearly full voxel, reduced halite transport through a calcite-occupied voxel, and growth with either feedstock absent.

Both native GPU kernels passed five mixed checks on Vulkan and Direct3D 12 with DXC. The cases covered edges 12 through 64, up to 120 steps, and two runs with a dissolved inventory set to zero. Across both backends, the largest CPU–GPU difference in any of the four fields was `9.89e-6`. The largest relative drift in either mineral’s inventory was `1.44e-8`.

The table records median wall times in milliseconds from a five-sample Vulkan run on the RTX 5070 Ti with driver 610.88. Each sample advanced 24 steps. GPU wall time includes submission and completion. GPU pass times measure the commands that execute on the device.

| Grid | Rust scalar CPU | GPU direct wall | GPU tiled wall | GPU direct pass | GPU tiled pass |
| --- | ---: | ---: | ---: | ---: | ---: |
| 33³ | 16.660 | 0.136 | 0.122 | 0.074 | 0.064 |
| 64³ | 134.458 | 0.246 | 0.255 | 0.187 | 0.193 |
| 96³ | 480.607 | 0.635 | 0.690 | 0.549 | 0.601 |
| 128³ | 1310.551 | 1.784 | 1.976 | 1.682 | 1.875 |

The tiled kernel led at 33³, while the direct kernel led on the larger grids in this run. The mixed stencil doubled the bytes per cell and added concentration and attachment work, so the balance between fewer storage reads and local staging needs its own workgroup sweep.

Chrome validated all three browser benchmark sizes in each experiment. At step 66 of the default mixed run, the inventory readback showed 11,881.38 model units of new solid halite and 3,188.68 of new solid calcite. Relative drifts were `1.13e-9` and `5.15e-10`. Setting dissolved calcite to zero left its seed unchanged while halite continued growing. Browser checks also covered both cutaway channels, switching back to the single-mineral experiments, the mobile layout, and the captured preview fallback.

### Tuning the mixed stencil

The mixed grid stores 16 bytes per voxel and calculates two concentrations and two attachment requests. We measured seven workgroup shapes, including two 64-thread shapes, with direct reads and the three existing halo loaders. WGSL pipeline constants let us compare the same loader and workgroup with three transport formulas. The all-liquid shortcut uses the ordinary seven-cell diffusion stencil where neither mineral has any solid in the neighborhood. The face-ratio formula cancels the smaller effective liquid fraction out of one side of the original flux and uses the same ratio for both minerals. [WGSL pipeline constants](https://www.w3.org/TR/WGSL/#override-decls)

Each sweep rotates the starting kernel and interleaves the three formulas at each workgroup shape. Each variant has a warm-up and 11 samples of 24 steps. A separate run checks all four voxel values against the scalar CPU and verifies both mineral inventories. The fresh sweep starts from the same seeds for each sample. The grown sweep starts at step 96, using a field computed once by the CPU outside the measurement.

The arithmetic experiments led to a third comparison. The original direct loader clamps each three-dimensional neighbor coordinate before computing its buffer index. The linear addressing variant computes the center index once and adds or subtracts the X, row, or plane stride. At a wall the relevant stride becomes zero, so reads still reproduce the no-flux boundary. Both versions request the same seven input voxels and run the same transport and attachment formulas.

The final Vulkan sweep on the RTX 5070 Ti checked 91 variants at five fresh grid sizes and three grown sizes. The largest discrepancy from the CPU was `6.85e-7`, and the largest relative drift in either mineral was `8.27e-9`. The table shows median GPU pass times in milliseconds for the fresh field.

| Grid | Direct 32 × 2 × 2 | Direct offsets 32 × 2 × 2 | Tiled striped 16 × 4 × 4 | Lowest measured median |
| --- | ---: | ---: | ---: | --- |
| 33³ | 0.074 | 0.070 | 0.064 | 0.056, direct offsets 16 × 2 × 2 and tiled striped 16 × 4 × 2 |
| 64³ | 0.187 | 0.191 | 0.193 | 0.186, direct 32 × 2 × 1 with the liquid shortcut |
| 96³ | 0.552 | 0.554 | 0.609 | 0.552, direct 32 × 2 × 2 and direct offsets 32 × 2 × 1 |
| 128³ | 1.604 | 1.606 | 1.765 | 1.604, direct 32 × 2 × 2 |
| 160³ | 4.354 | 4.231 | 4.088 | 4.079, direct offsets 32 × 2 × 1 |

At 33³, the 16 × 2 × 2 direct offsets kernel cut pass time by about 24% relative to the current direct default. The workgroup size and addressing both changed in that comparison. At 64³, 96³, and 128³, the current direct kernel stayed within 0.002 ms of the best median in both fresh and grown workloads. At 160³, the fastest pass and the direct default had overlapping sample ranges. The live and standard benchmark defaults keep their existing workgroups.

The all-liquid shortcut made small gains on some shapes and lost time on others. In the 64³ arithmetic sweep, the face-ratio variant at 32 × 2 × 2 took 2.679 ms versus 0.188 ms for the original transport on Vulkan. The same comparison on Direct3D 12 with DXC was 0.205 versus 0.199 ms. A separate Vulkan sweep using direct ratio division showed a similar gap to the reciprocal form. Numerical validation passed in both cases. The instruction-level cause remains unmeasured.

A separate high-concentration test used a 49³ chamber, 41° rotation, and dissolved levels of 0.90 halite and 0.88 calcite. On Vulkan, the original direct and tiled kernels both had a maximum CPU–GPU difference of `3.97e-5` at step 60, `1.79e-3` at step 96, and `1.93e-3` at step 160. At step 96 the larger inventory drift was `1.39e-8`. The standard check now includes the 60-step case. The longer runs exceeded the existing `2e-4` field tolerance and remain a numerical investigation.

The 11 Rust tests passed. The standard mixed checks passed on Vulkan and Direct3D 12, including the 60-step high-concentration case. The single-mineral checks and halite tuning command also passed on Vulkan. Chrome verified the rebuilt WebAssembly lab and all three browser benchmark sizes for each experiment.

### Tracing dense growth and reusing concentrations

The 49³ Vulkan trace crossed the `2e-4` tolerance at step 69, with a maximum difference of `2.36e-4`. The largest difference was at voxel `[3, 26, 9]` in the dissolved calcite field. Nearby halite solids had already diverged, changing the liquid fraction and therefore both transport rates. Replaying that step in Rust from the exact prior GPU field gave a maximum difference of `3.58e-7` across the chamber.

Direct3D 12 with DXC crossed the tolerance at step 70 and had the same `3.58e-7` replay error. Both backends reached about `1.93e-3` maximum field difference after 160 steps. At that point the largest relative drift in either mineral was `5.76e-8`.

We also ran 159 CPU steps from the GPU's first-step result. The first CPU and GPU outputs differed by `1.19e-7`, and the two CPU trajectories eventually differed by `1.08e-3`. When we disabled directional enhancement for halite in this control, the final CPU–GPU difference was `4.53e-6`. Disabling it for calcite left a `1.93e-3` difference. These controls identify halite's directional attachment as the main amplifier in this setup. The production model keeps that attachment rule and the original tolerance. `--mixed --trace` reproduces the trajectory check and the same-input replay. [WGSL floating-point evaluation](https://www.w3.org/TR/WGSL/#floating-point-evaluation)

The cache experiment compared variants that use the same striped halo and the same transport and attachment equations. One adds two concentrations to each staged voxel. The other stages the two concentrations and two solid amounts and keeps the center's original dissolved amounts in the thread updating it. A full 16 × 4 × 4 group stages 544 cells. Either cache evaluates 544 vector concentration divisions at the source level, down from 1,792 for the original tiled update. The workgroup arrays reserve 15,552 bytes for the first cache and 10,368 bytes for the original and the second cache, including the unused corners of the padded tile.

These are fresh-field median GPU pass times in milliseconds from the 105-variant Vulkan sweep on the RTX 5070 Ti. Each row compares the same 16 × 4 × 4 workgroup across all three layouts for 24 steps.

| Grid | Original striped tile | Tile with added concentrations | Tile with concentrations replacing dissolved amounts |
| --- | ---: | ---: | ---: |
| 33³ | 0.064 | 0.068 | 0.066 |
| 64³ | 0.193 | 0.222 | 0.203 |
| 96³ | 0.607 | 0.707 | 0.637 |
| 128³ | 1.846 | 1.952 | 1.838 |
| 160³ | 4.184 | 4.482 | 4.371 |

Replacing dissolved amounts recovers most of the time lost by the larger cache at 64³. The 128³ ranges overlap, and the original striped loader has the lower median at the other sizes in the matched comparison. The best 160³ cached variant used 8 × 8 × 4 workgroups and measured 4.015 ms, versus 4.075 ms for the same shape with the original striped loader. Those sample ranges also overlap. The live solver and standard benchmark keep their existing kernels, and the native tuning command includes both cache layouts.

On the 64³ field prepared with 96 CPU steps, the same three tiled configurations took 0.194, 0.223, and 0.199 ms. The final 840 variant and workload combinations passed field and inventory validation. The largest field difference was `6.85e-7` and the largest relative inventory drift was `8.27e-9`. Both caches also passed the standard mixed checks on Vulkan and Direct3D 12, including partial workgroups, a zero-solute case for each mineral, and the 60-step high-concentration case.

All 11 Rust tests passed. Chrome verified the rebuilt lab, all nine browser benchmark runs across the three experiments and grid sizes, the mixed cutaway and inventory report, and the mobile and fallback views.

### Damping weak halite gradients

Normalizing the solid gradient previously gave an almost flat neighborhood as much directional weight as a sharp growth front. The new mixed halite rule scales the enhancement by the smaller of one and the gradient magnitude divided by a threshold. In terms of magnitude `g` and the largest absolute projection `a` onto a halite facet normal, the directional contribution is `max(g − a, 0) / max(g, 1.25)`. As the gradient weakens, the directional contribution tends to zero and the base attachment rate takes over. The calcite and separate single-mineral experiments continue to use their existing attachment rules. The threshold is a numerical parameter for this qualitative stencil, distinct from the experimental supersaturation at which halite growth changes habit. [Hopper Growth of Salt Crystals](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

We compared eight candidate workloads on Vulkan and Direct3D 12, including default and high concentrations, four rotated 49³ cases, a zero-calcite case, and a 200-step 64³ run. A threshold of 0.75 passed the original dense case on Vulkan and exceeded tolerance on Direct3D 12. A threshold of 1.0 passed that case on both backends and reached `2.17e-4` at 45° on Direct3D 12. We chose 1.25, the smallest value in the cross-backend sweep that passed all eight cases. In the default 64³ field at step 66, the old and new halite voxel sets had 76% overlap by intersection over union at a solid threshold of 0.38. Total solid halite fell from about 12,762 to 10,013 model units. Calcite’s total increased from about 4,876 to 4,907.

The side-by-side dense trace now stays within the `2e-4` field tolerance through all 160 steps with the updated rule. The last-step comparison is shown below.

| Backend | Original maximum voxel difference | Updated maximum voxel difference |
| --- | ---: | ---: |
| Vulkan | 1.935e-3 | 4.864e-5 |
| Direct3D 12 with DXC | 1.927e-3 | 8.130e-5 |

The expanded mixed check ran four kernels on both backends, including the 160-step 49³ case and a 200-step 64³ case at dissolved levels of 0.90 for both minerals. The worst field difference was `8.67e-5` and the largest relative inventory drift was `6.33e-8`. All 105 tuning variants passed at 64³ on Vulkan. Median direct and tiled GPU pass times were 0.187 and 0.192 ms over five samples of 24 steps at 64³, close to the previous Vulkan baseline. The 12 Rust tests and the separate halite and calcite GPU checks passed.

The updated Chrome render still shows distinct gold and blue crystal faces at the contact between the two minerals. We regenerated the mixed preview from that run. Chrome validated all nine browser benchmarks, both cutaway channels, and the mobile and fallback views. At step 160 in a separate 64³ run at 41° with levels of 0.90 and 0.88, the browser’s inventory report measured relative drift of `2.25e-8` for halite and `8.40e-9` for calcite.

### Fluorite and the three-mineral chamber

We chose fluorite for its octahedral habit. Four body diagonals of the cubic lattice give the eight `{111}` face normals in opposing pairs. The seed is the intersection of those eight half-spaces, and the solver attaches most slowly along the same normals. A violet palette distinguishes fluorite in the renderer. A new preset places one seed of each mineral in a triangle, with independent dissolved-level sliders and cutaway channels. [Fluorite habit experiments](https://www.sciencedirect.com/science/article/abs/pii/S0022024898011488) · [Handbook of Mineralogy](https://www.handbookofmineralogy.org/pdfs/fluorite.pdf)

The three effective solutes compete through a common liquid fraction and a common limit on solid volume. A voxel with simultaneous requests divides its remaining capacity in proportion to the three requests, transferring the assigned amount from each mineral’s own dissolved field. Real fluorite and calcite chemistry can depend on calcium and carbonate activities. The chamber uses geometric competition and separately conserved, dimensionless amounts. [Fluorite and calcium carbonate experiments](https://www.mdpi.com/2075-4701/10/8/988)

The 24-byte state stores three dissolved and solid pairs. The two-mineral state still uses 16 bytes per voxel. The three-mineral tiled kernel shares the same striped halo loader and the same 16 × 4 × 4 workgroup as the two-mineral tiled kernel. Its padded tile occupies 15,552 bytes of workgroup memory. [WebGPU limits](https://www.w3.org/TR/webgpu/#limits)

Initial high-concentration runs exceeded the `2e-4` CPU–GPU field tolerance in some 160-step cases even though the three inventories balanced. We tested gradient damping and attachment rates at several orientations on Vulkan and Direct3D 12. The adopted preset uses a minimum normal magnitude of 1.25 for halite and fluorite, and uses 75% of each mineral’s individual attachment rate. Slower attachment reduces the rate at which the three phases close liquid pathways in dense neighborhoods.

Both GPU kernels passed all eight three-mineral checks on Vulkan and Direct3D 12, including partial workgroups, zero dissolved supply for each mineral in turn, and dense 160-step runs. Across both backends the largest absolute field difference was `1.19e-4` and the largest relative inventory drift was `3.55e-8`. The 15 Rust tests passed, including octahedral seed geometry and a voxel where three requests share the last available solid capacity.

Standalone fluorite uses the same 1.25 gradient threshold. An undamped nearby pair diverged beyond the field tolerance over 120 steps. With damping, the worst Vulkan field difference across the pair trials was `7.12e-6`. The left seed gained 1.57% less solid with a nearby neighbor and 0.32% less with a wide pair than in its matching isolated trial.

Early Vulkan prototypes spent about 6.4 ms in the direct GPU pass at 64³. Explicit phase requests, a shared reciprocal, and pair-addressed storage each left that timing close to 6.4 ms in preliminary runs. The final shader copies a voxel when it and its six neighbors are liquid with exactly equal concentrations. Those neighborhoods have zero flux and zero attachment. With that path and the final preset, the table shows median GPU pass times in milliseconds for 24 steps over five measured samples on the RTX 5070 Ti. The presets include different seed arrangements and the third transport and attachment calculation.

| Grid | Two minerals direct | Two minerals tiled | Three minerals direct | Three minerals tiled |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 0.074 | 0.064 | 0.639 | 0.674 |
| 64³ | 0.187 | 0.191 | 1.645 | 1.727 |
| 96³ | 0.559 | 0.600 | 4.117 | 3.542 |
| 128³ | 1.619 | 1.783 | 6.978 | 6.330 |

In that 64³ three-mineral benchmark, the scalar CPU took 308.704 ms and the direct GPU wall time was 1.724 ms. The direct GPU pass took about 8.8 times as long as the two-mineral pass at that size on Vulkan. The 50% increase in bytes per voxel is one change in the workload, alongside the additional arithmetic and different occupied regions.

On Direct3D 12 with DXC at 64³, the direct GPU pass took 0.200 ms for two minerals and 0.220 ms for three. The tiled passes took 0.384 ms and 0.514 ms. The same three-mineral shader therefore gave a much smaller penalty on Direct3D 12. The cause of the Vulkan gap remains open.

Chrome passed all 15 benchmark combinations across five experiments and three grid sizes. It reproduced the fluorite pair result, showed zero new fluorite growth when its dissolved supply was set to zero, and balanced all three inventories through step 162 with all dissolved levels at 0.90. The largest relative drift in that browser snapshot was `6.03e-9`. We captured fresh fluorite and three-mineral previews from the live renderer. Chrome also verified the cutaway controls, mobile layout, and preview fallback. The final Chrome session timed the 64³ two-mineral scalar reference at 286.4 ms, above 178.7 ms in the earlier session. Those sessions were separate, and the reference timing needs a matched comparison to establish the effect of the model changes.

### Profiling the three-mineral stencil

The native `--chamber --tune` sweep compares direct and striped workgroups, linear neighbor offsets, species-major storage, reciprocal arithmetic, liquid shortcuts, and three forms of the transport loop. On the RTX 5070 Ti with NVIDIA driver 610.88, we ran Vulkan and Direct3D 12 with DXC at the same four grid edges from 33 to 128. Each variant ran 24 steps per sample from an identical fresh field or a field pre-grown for 96 scalar CPU steps. We warmed each kernel once and rotated the order across 11 timed samples. CPU preparation, storage packing, transfers, and readback were outside the GPU pass measurement.

With the original inline loop at 64³ on Vulkan, removing the uniform-liquid copy path increased fresh direct time from 1.649 to 6.464 ms. Adding a diffusion-only branch for nonuniform liquid neighborhoods reduced grown direct time from 6.615 to 5.199 ms in that sweep. Changing the workgroup shape, packing each mineral into a separate plane, and using `inverseSqrt(p * p)` in place of `1 / p` left most of the Vulkan gap in place.

During an unrolling experiment, both the six explicit calls and the loop calling the same helper ran in about 0.21 ms on the grown 64³ field. A follow-up compared three forms of the loop in the same sweep. The default calls `exchange` at each face and carries a `Transport` value with the running flux and support. The two inline controls perform the same arithmetic in the loop, one with separate variables and the other with the same `Transport` struct. Both controls reproduced the Vulkan slowdown. The measurements isolate the source-level difference to the function boundary. Identifying the GPU instructions or stalls responsible requires a shader profile with hardware counters. [NVIDIA Nsight Graphics Shader Profiler](https://docs.nvidia.com/nsight-graphics/UserGuide/shader-profiler.html)

The table compares median GPU pass time in milliseconds for the 32 × 2 × 2 direct workgroup. Inline uses separate flux and support variables, matching the original loop.

| Grid | Starting field | Vulkan inline | Vulkan helper | Direct3D 12 inline | Direct3D 12 helper |
| --- | --- | ---: | ---: | ---: | ---: |
| 33³ | Fresh | 0.643 | 0.066 | 0.087 | 0.091 |
| 33³ | Grown | 1.158 | 0.066 | 0.090 | 0.096 |
| 64³ | Fresh | 1.671 | 0.195 | 0.221 | 0.219 |
| 64³ | Grown | 6.297 | 0.205 | 0.272 | 0.266 |
| 96³ | Fresh | 3.750 | 0.604 | 0.641 | 0.639 |
| 96³ | Grown | 14.897 | 0.615 | 0.755 | 0.738 |
| 128³ | Fresh | 6.619 | 3.146 | 3.289 | 3.126 |
| 128³ | Grown | 23.897 | 3.288 | 3.413 | 3.108 |

At grown 64³, the Vulkan direct pass was 30.7 times faster and the measured submit-to-completion time fell from 6.385 to 0.275 ms. The striped 16 × 4 × 4 pass fell from 6.199 to 0.267 ms on Vulkan and moved from 0.580 to 0.578 ms on Direct3D 12. At 128³, the helper raised the Direct3D 12 striped pass from 3.629 to 3.847 ms fresh and from 3.842 to 3.998 ms grown. We use the helper for both shipped kernels and keep the 24-byte interleaved storage and existing workgroup shapes. This keeps the renderer and solver on the same storage layout.

All 416 combinations in the matched sweep met the field and inventory checks. Across both backends, four grid edges, two starting fields, and 26 variants, the largest field difference was `1.43e-6` and the largest relative inventory drift was `2.44e-8`. A separate grown 160³ Vulkan sweep also passed all 26 variants. The direct GPU pass there fell from 32.892 to 6.306 ms.

Both shipped kernels passed all eight chamber stress cases on Vulkan and Direct3D 12. These include zero supply for each mineral, partial workgroups, and dense 160-step runs. The largest field difference was `1.19e-4` and the largest relative inventory drift was `3.55e-8`. All 15 Rust tests, the individual-mineral and mixed GPU checks on Vulkan, and the 105-variant mixed sweep at 33³ also passed.

Chrome passed all 15 benchmarks across the five experiments, the cutaway controls, growth comparisons, mobile layout, and preview fallback. The live three-mineral audit balanced all three inventories through step 160 at dissolved levels of 0.90, with a maximum relative drift of `6.05e-9`. The fresh 64³ chamber reported GPU pass medians of 0.20 ms direct and 0.26 ms tiled in that browser session.

### Fresh and pre-grown workloads in the browser

The browser benchmark now has two starting fields for all five experiments. The fresh case starts from the seeded field. The pre-grown case advances that field for 96 scalar CPU steps at the same initial dissolved levels and orientation. Rust checks the pre-grown field against the original inventory and reuses it for the CPU warm-up and samples, both GPU kernels, and the untimed GPU readback checks. Preparation yields to the browser every four steps and sits outside the 24-step timing window.

Visitors can run each workload separately. When both have been measured for an experiment and grid edge, the lab shows the reports side by side on desktop and stacked on narrow screens. The cards share a wall-time scale and report GPU pass timestamps when the adapter provides them. Each card displays its validation result, the maximum CPU–GPU field difference, and the largest relative drift across its mineral inventories. Measurements stay in memory for the current page session, so switching between grids restores the matching results. The benchmark uses its own fields and pauses live simulation work while measuring.

Chrome WebGPU passed all 30 combinations of five experiments, three grid edges, and two starting fields. The largest CPU–GPU field difference was `8.34e-7`, and the largest relative inventory drift was `5.41e-8`. The browser checks confirmed that the live step counter stayed fixed during timing, switching grids and experiments restored the matching reports, and the cards stacked on mobile. The 15 Rust tests and native Vulkan benchmark smoke checks for the single-, two-, and three-mineral paths also passed.

### Matched growth trials for shared chambers

The shared experiment starts all seeds together. Each isolated control copies its mineral’s solid field from the shared input and removes the other mineral fields. The isolated chamber then has more pore volume. Dividing the shared trial’s initial dissolved inventory by that volume gives a uniform starting concentration for the control. This matches total supply and keeps the initial seed shape, position, orientation, chamber dimensions, and attachment model the same. The control can start at a slightly lower concentration because the same amount occupies more liquid space.

The browser runs the three or four fields for 120 steps with the existing direct WGSL kernel. It checks all mineral inventories on readback and retains one final GPU buffer per trial for the viewer. Selecting a stored field binds that buffer to the renderer and displays step 120. The camera, slice, and concentration scale carry over so the same mineral can be inspected in both fields. The live simulation resumes from its own field when selected again.

At 64³, 18° rotation, and initial dissolved levels of 0.64, the direct GPU runs produced the following solid gains in model units. The percentages are specific to these settings and the modeled pore and attachment rules.

| Chamber | Mineral | Alone | Shared | Change |
| --- | --- | ---: | ---: | ---: |
| Two minerals | Halite | 26,165.415 | 30,133.637 | +15.17% |
| Two minerals | Calcite | 6,582.934 | 5,537.570 | −15.88% |
| Three minerals | Halite | 15,098.589 | 16,606.759 | +9.99% |
| Three minerals | Calcite | 4,482.279 | 4,424.013 | −1.30% |
| Three minerals | Fluorite | 8,103.912 | 8,789.975 | +8.47% |

Vulkan and Direct3D 12 reproduced the displayed solid gains. Both shipped kernels passed the CPU field checks for every trial on both backends. The largest field difference was `3.73e-6`, and the largest reported direct GPU inventory drift was `2.94e-8`. The 16 Rust tests passed, including a check that isolated controls match the seed voxel by voxel, conserve the matched dissolved supply, and keep the inactive fields empty.

Chrome reproduced both default comparisons, showed zero solid gain in both fluorite trials with zero dissolved fluorite, and passed the inventory checks at 41° and dissolved levels of 0.90, 0.88, and 0.90. Fluorite gained 18.36% less in the shared field at those settings. The cutaway checks captured distinct isolated and shared fields at the same camera and slice. The live inventory and step stayed independent of the frozen view. Growth comparisons, 15 browser benchmarks, preview fallback, and trial cards at 390 and 320 pixels also passed.

### Mapping concentration differences on the GPU

The **Map difference** action opens the selected mineral’s `shared − alone` cutaway. A separate fragment pipeline reads the stored shared field and its matching isolated field. It finds the same world-space point in both volumes, interpolates the dissolved amount and solid fraction for each, divides each amount by its own effective liquid fraction `1 − 0.92s`, and subtracts. The map covers the full slice and includes the modeled residual pore volume in occupied voxels.

The difference pipeline binds the existing trial buffers. Changing the mineral, slice, camera, or range takes a draw with no extra simulation dispatch, CPU readback, or intermediate volume. The ordinary renderer continues to bind one field. The display uses a slate midpoint for zero, blue for lower concentration in the shared trial, and amber for higher. The symmetric ranges of ±0.03, ±0.10, and ±0.30 keep zero in the same place and saturate at both ends.

Six Chrome WebGPU pixel fixtures compared the actual shader against a scalar calculation, including equal concentrations in different pore volumes, both signs at half scale, clipping at both ends, and interpolation across unequal voxel occupancies. The rendered RGB channels agreed within one 8-bit value. In the lab, both chamber layouts passed the difference-map checks for mineral selection, range changes, slice motion, returning to the live chamber, and the legend at 390 and 320 pixels.

The same six cases run from `verify-difference.js` and passed with Deno’s Vulkan and Direct3D 12 backends selected separately. All 16 Rust tests and the Chrome checks for stored trials, 15 browser benchmarks, and the preview fallback also passed. [Deno WebGPU backend selection](https://github.com/denoland/deno/blob/main/ext/webgpu/lib.rs#L265-L275)

### Reading the difference slice at a point

Clicking or tapping the difference map places a marker and reads the shared and isolated concentrations, their signed difference, and both local effective liquid fractions. The browser maps the selection to the center of a canvas pixel. A one-invocation compute pipeline uses the same WGSL ray intersection and trilinear sampling functions as the difference fragment shader. It reads the two stored trial volumes and copies a 32-byte record containing the values, X and Z coordinates, and a hit flag into a reusable readback buffer.

The browser keeps one probe in flight and presents the latest selected point. Orbiting, zooming, resizing, moving the slice, or changing the mineral clears the old marker and sample. Adjusting the color range keeps the same sample. This matters for saturated colors. In one 64³ Chrome run, the center calcite probe in the two-mineral chamber reported 1.459107 shared, 0.154257 alone, and a signed difference of +1.304850 at local effective liquid fractions of 8.00% and 9.57%.

The offscreen Deno check now compares the probe as well as the map pixels with a scalar calculation. Seven fixtures cover both chamber layouts, a probe away from the center, positive and negative values, and unequal pore volumes. A separate miss reuses a previously written output buffer and checks that the result clears. On Vulkan and Direct3D 12 the largest probe difference from the reference was `1.05e-7`. All 16 Rust tests passed.

Chrome passed mouse and keyboard selection in the two-mineral chamber, keyboard selection in the three-mineral chamber, and touch selection at 390 and 320 pixels. The checks also covered rapid keyboard moves, an inventory audit queued after a probe, missed clicks, range changes that preserved the result, and slice or camera changes that cleared it. The existing difference-map controls, 15 browser benchmark combinations, and preview fallback passed again.

### Measuring concentration along a line

The **Line profile** tool uses the same ray intersection as the point probe to locate A and B on the slice. A single 64-invocation workgroup then samples both frozen trials at evenly spaced world-space positions between them, including both endpoints. Each invocation writes distance from A, the two concentrations, and their signed difference. The GPU reuses the stored trial buffers and returns 1,024 bytes for the whole profile.

The concentration and signed-difference plots share a distance axis. The line samples use the same interpolation and liquid-fraction correction as the map, and the plot uses the measured values even when the map’s display range is saturated. The browser preserves endpoint order during rapid picks, keeps profiles when the color range changes, and clears them when the selected mineral, slice, or view geometry changes.

The Deno verifier compares all 64 samples in each of seven fixtures against the scalar reference. The largest difference across Vulkan and Direct3D 12 was `1.28e-7`. The diagonal test line and an input with different concentrations across vertical layers exercise distance, interpolation, and slice height. The point-probe and rendered pixel checks and all 16 Rust tests also passed.

Chrome verified that both endpoints matched the point probe to the displayed precision. In the 64³ two-mineral calcite trial, the sampled line measured 0.843 chamber units, with a difference of +0.741872 at A and +0.010022 at B. The browser checks covered outside and repeated endpoints, rapid keyboard picks followed by a live inventory check, touch at 390 and 320 pixels, and a flat profile with zero dissolved fluorite. The earlier probe, difference map, 15 browser benchmarks, and preview fallback passed again.

### Downloading a line profile with its trial settings

The **Download JSON** button saves the completed line as a `pattern-engine-line-profile` document with schema version 1. The browser captures the preset, rotation, and initial dissolved levels when the matched trials run. WebAssembly supplies the solver’s grid edge and step count. The profile records the selected mineral, normalized slice Y, and A and B locations in chamber coordinates so replay can use the same world-space line.

The export serializes the original 64 GPU sample records in A-to-B order. Each record contains distance from A, both concentrations, and the signed difference. It keeps the floating-point sample precision independently of the chart’s rounded readout and color range. The browser creates the download from the existing profile data and ties it to the selected line.

Chrome downloaded a non-default two-mineral calcite profile on desktop and a three-mineral profile with zero dissolved fluorite from a 320-pixel touch viewport. Fresh GPU labs replayed each file from its recipe and reproduced all 64 sample records exactly on this machine. A second desktop download was byte-for-byte identical after changing the color range and chart selection. The download became available after point B and disappeared when the slice changed.

The 16 Rust tests and the existing Chrome checks for line profiles, point probes, growth trials, and browser benchmarks also passed.

### Replaying a saved line profile in the lab

**Replay JSON** reads a local version 1 export. The file reader checks the preset, solver, grid edge, step count, saved settings, endpoints, units, and numeric sample records before changing the live chamber. The replay applies the saved settings and uses the regular matched-trial and line-sampling paths. A raised camera frames the saved slice, with A and B projected from their recorded chamber coordinates.

The chart and its download use the recomputed samples. The error report compares each saved value with the corresponding rerun value and reports the maximum absolute error for each of the two concentrations, their signed difference, and distance. The file reader preserves the original numeric precision for this comparison.

Chrome reproduced all 64 samples from a previously exported calcite profile exactly. When the saved sample values were edited, replay reported the expected maxima of `0.125` for distance, `0.25` for shared concentration, `0.05` for isolated concentration, and `0.375` for the signed difference. A three-mineral replay at 320 pixels showed both fluorite traces at zero. Malformed files and unsupported versions preserved the current view. All four file-format tests, all 16 Rust tests, and the existing browser checks for exports, line profiles, growth trials, and benchmarks passed.

### Comparing browser timings across grid sizes

**Scaling by grid size** reads the existing benchmark cache for the active experiment and starting field. The three grids share a zero-based time axis. Bars encode medians and whiskers span the five samples. Unmeasured grids stay empty. The GPU pass view uses its own time scale for the direct and tiled kernels. The WebAssembly bridge now passes through the minimum and maximum GPU durations that the native benchmark already calculates. A kernel appears in the GPU pass view when all five samples returned usable timestamps.

In one local Chrome run with a fresh halite seed, scalar CPU wall time rose from 10.40 ms at 33³ to 62.50 ms at 64³ and 286.40 ms at 96³. Direct GPU wall time was 3.00, 3.20, and 3.90 ms. At 96³, the direct compute pass had a 0.26 ms median and a 0.20–0.33 ms range. The tiled pass had a 0.33 ms median and a 0.26–0.39 ms range. The 33³ grid supplied wall timings only in this run. The two timing views let the smaller differences between the kernels remain visible alongside the larger CPU-to-GPU wall-time comparison.

Chrome checked that chart values match the per-grid reports, switching experiments and starting fields restores the corresponding cached timings, and wall time works with adapter timestamps disabled. The chart fits 390- and 320-pixel viewports, and its timing toggle works from the keyboard. All 15 existing browser grid and experiment combinations passed validation, along with 16 Rust tests and four profile file tests.

### Running the browser scaling sweep

**Run scaling sweep** measures 33³, 64³, and 96³ in order for the chosen experiment and starting field. It uses the same Rust benchmark as a single-grid run. The live simulation and other GPU jobs wait until the sweep finishes, so rendering and analysis jobs stay outside the timing windows. Progress names the current grid and whether its starting field needs preparation.

Each validated result updates the chart immediately and becomes available in its grid’s detailed report. A failed validation keeps the earlier cache entry and the sweep continues to the next grid. If a measurement throws an error, the sweep stops at that grid and keeps the validated entries already recorded. The status reports the number of grids validated during that sweep.

Chrome completed a fresh halite sweep and a pre-grown three-mineral sweep at 320 pixels. It saw each new chart group before the next measurement finished and confirmed the sweep kept the selected grid and live simulation step. An injected validation failure at 64³ preserved the earlier result for that grid while 33³ and 96³ updated. A separate interruption at 64³ kept the completed 33³ result, and a subsequent single-grid run filled 64³.

All 15 existing single-grid benchmark combinations, the scaling-chart regression checks, 16 Rust tests, and four profile file tests passed.

### Saving browser benchmark measurements

**Download benchmark JSON** writes a version 1 file from the same cache as the scaling chart. It includes the chosen experiment and starting field, the supported grid sizes, and a row for each measured size. Each row records when it was measured, its voxel updates per sample, and the CPU, GPU direct, and GPU tiled summaries at their stored precision. Each summary includes validation and separates elapsed wall time from optional compute-pass timestamps.

The WebAssembly bridge supplies the seed levels, rotation, step counts, sample count, and validation limits from the Rust benchmark constants. The export keeps each grid’s measurement time, so a file can identify measurements retained across partial or interrupted sweeps. Single-grid reports marked invalid remain marked invalid in the file.

Chrome downloaded a full fresh halite sweep on desktop and a partial pre-grown three-mineral report by touch at 320 pixels. Every stored timing and validation value matched the corresponding WebAssembly result. Changing the selected grid or timing view produced a byte-identical export. With adapter timestamps disabled, the download stored `null` for GPU pass time while preserving wall time.

All 15 single-grid browser benchmark combinations, the scaling sweep and profile download regressions, 16 Rust tests, and six file-format tests passed.

### Comparing saved and local benchmarks

**Compare saved JSON** reads a version 1 export and checks its recipe, timing ranges, validation flags, and grid metadata. The saved recipe looks up the corresponding local cache, independently of the current lab selection. Each new benchmark result can update the comparison. Missing grids stay marked until they are measured, and clearing the comparison keeps the benchmark cache.

The comparison checks seed settings, sample protocol, runtime method, and validation limits before pairing grids. Both grid runs must have passed validation, and each solver must use the same workgroup size in both runs. The displayed change subtracts the saved median from the local median using the stored precision. GPU pass rows report the difference when both runs have usable timestamps. A malformed file leaves the previous comparison available.

Chrome opened the previously downloaded halite file with calcite selected, then compared one grid after a local single run and all three after a sweep. All nine wall-time comparisons and four timestamp pairs matched the stored medians and local WebAssembly results. Edited files exercised a different sample count, a different workgroup size, a failed grid, and a missing timestamp. The 320-pixel layout fit the viewport, and clearing the comparison preserved the local chart data.

All 15 single-grid browser benchmark combinations, the export and sweep regressions, 16 Rust tests, and nine file-format and comparison tests passed.

### Computing two halite steps in one dispatch

The native `--fuse` experiment runs one 24-step batch with four kernel variants. The two fused variants combine pairs of steps with one buffer swap per dispatch. Each group stages a rectangular input tile with a two-cell halo, computes the intermediate centers and face neighbors in workgroup memory, then runs the existing stencil again. Near a reflecting wall the intermediate halo uses the updated boundary cell. Threads outside the grid load inputs and synchronize before the bounds check for the final write.

The 16 × 4 × 4 variant stages 1,280 input cells and caches 544 intermediate results for 256 outputs. Its arrays use 15,424 bytes of workgroup storage. That gives 2.50 explicit input reads per voxel update before caching, versus 7.00 for direct and 2.125 for the single-step striped tile. It also evaluates 800 cell updates per full workgroup, including overlapping intermediate halo work, for 512 logical updates. The fused path writes only the second step to global storage.

Both fused shapes matched the direct solver exactly in six fixtures on Vulkan and Direct3D 12. The fixtures include full and partial workgroups, 2 through 24 steps, and asymmetric growth at reflecting walls. The maximum field difference against the CPU was `4.17e-7` and the maximum relative inventory drift was `1.19e-8`.

The table shows median GPU pass times in milliseconds from the second Vulkan sweep on the RTX 5070 Ti with NVIDIA 610.88. Each path starts from the same fresh seed snapshot for 11 timed samples and one warm-up.

| Grid | Direct 32 × 2 × 2 | Tiled 16 × 4 × 4 | Fused 8 × 4 × 4 | Fused 16 × 4 × 4 |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 0.041 | 0.047 | 0.042 | 0.042 |
| 64³ | 0.085 | 0.107 | 0.132 | 0.114 |
| 96³ | 0.215 | 0.277 | 0.393 | 0.331 |
| 128³ | 0.487 | 0.605 | 0.888 | 0.750 |
| 160³ | 1.589 | 2.034 | 2.024 | 1.741 |

At 128³, the direct and 16 × 4 × 4 fused passes took 0.802 ms and 1.868 ms on Direct3D 12 with DXC. The 160³ Vulkan result varied across sweeps. The wider fused shape led direct in the first sweep at 2.439 ms against 2.793 ms, then trailed it on the repeat. The fused kernels are available as a native experiment. The next test will cut the input load to the two-step stencil’s footprint.

The native single-mineral regressions, all 16 Rust tests, and all nine file-format and comparison tests passed. The rebuilt WebAssembly lab passed 15 Chrome benchmark combinations and the saved benchmark comparison checks.

### Reducing the two-step halo load

A two-step update needs the output tile and every input within two face-neighbor moves of it. The reduced loader computes each cell’s Manhattan distance to the tile and fetches the cells at distance two or less. The active region contains the tile, two layers on each face, and one-cell strips along edges. Each workgroup shape uses the same padded workgroup arrays for its rectangular and reduced loaders, with a pipeline override selecting which inputs to fetch.

The 8 × 4 × 4 variant goes from 768 to 512 explicit loads per full workgroup, or 3.00 to 2.00 per voxel update. The 16 × 4 × 4 variant goes from 1,280 to 928 loads, a 27.5% reduction, or 2.50 to 1.8125 per update. These are shader input counts before caching. For partial workgroups the first step still clamps out-of-bounds centers to the chamber wall. Clamping moves those centers closer to the tile, so their face neighbors remain in the loaded footprint.

All four fused variants matched direct GPU output exactly across the six fixtures on Vulkan and Direct3D 12. The maximum CPU-to-GPU field difference was `4.17e-7`, and the maximum relative inventory drift was `1.19e-8`.

The table shows median GPU pass times in milliseconds from the second Vulkan sweep on the RTX 5070 Ti. Each sample advances the same fresh seed by 24 steps, with 11 timed samples and one warm-up per path.

| Grid | Direct 32 × 2 × 2 | Rectangular 16 × 4 × 4 | Reduced 16 × 4 × 4 |
| --- | ---: | ---: | ---: |
| 33³ | 0.041 | 0.041 | 0.043 |
| 64³ | 0.084 | 0.114 | 0.118 |
| 96³ | 0.214 | 0.331 | 0.350 |
| 128³ | 0.484 | 0.749 | 0.794 |
| 160³ | 1.578 | 1.742 | 1.782 |

The 16 × 4 × 4 reduced loader had a longer median pass than the rectangular loader at all five grid sizes in both Vulkan sweeps. On Direct3D 12 at 128³ the rectangular pass took 1.869 ms and the reduced pass took 1.906 ms. The 8 × 4 × 4 Vulkan repeat showed a 0.001 ms improvement at 64³ within the overlapping sample ranges. The reduced loader still visits every padded coordinate and tests its distance before fetching. An exact row loader will test whether assigning lanes directly to the needed cells improves timing.

The native halite regression, all 16 Rust tests, nine file-format and comparison tests, and 15 Chrome benchmark combinations passed.

### Loading the two-step halo by row

The row loader enumerates 52 X spans for each workgroup shape. It lists the central Z planes first, followed by the adjacent and outer planes. For each span, the Y and Z distance from the tile sets how far the row extends in X. Groups of adjacent X lanes load contiguous cells in that span. An independent enumeration matched the masked footprint exactly, with 512 distinct cells for 8 × 4 × 4 and 928 for 16 × 4 × 4.

All six fused variants produced zero field difference from the direct GPU solver across the six fixtures on Vulkan and Direct3D 12. The fixtures include reflecting walls and partial workgroups. The maximum CPU-to-GPU field difference was `4.17e-7` and the largest relative inventory drift was `1.19e-8`.

These are median GPU pass times in milliseconds from the second Vulkan sweep on the RTX 5070 Ti. Each path starts with the same fresh seed and runs 24 growth steps per sample for 11 samples after a warm-up.

| Grid | Direct 32 × 2 × 2 | Rectangular 16 × 4 × 4 | Masked 16 × 4 × 4 | Row 16 × 4 × 4 |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 0.042 | 0.041 | 0.043 | 0.046 |
| 64³ | 0.085 | 0.114 | 0.120 | 0.128 |
| 96³ | 0.214 | 0.331 | 0.352 | 0.380 |
| 128³ | 0.484 | 0.749 | 0.798 | 0.862 |
| 160³ | 1.577 | 1.742 | 1.783 | 1.879 |

The 16 × 4 × 4 row loader trailed the masked loader at all five sizes in both Vulkan sweeps. At 128³ on Direct3D 12, the row pass took 1.973 ms and the masked pass took 1.905 ms. At 160³ on the same backend, the row loader led the masked loader at 3.954 ms versus 4.056 ms, with the rectangular loader at 3.887 ms and direct at 1.832 ms. The next experiment uses a pre-grown field to test whether the amount of active growth changes the ranking.

The native halite regression, all 16 Rust tests, nine file-format and comparison tests, and 15 Chrome benchmark combinations passed.

### Benchmarking fusion on pre-grown halite

`--fuse --grown` prepares a 96-step scalar field from the default halite seed at each grid size. It checks the prepared inventory against the original seed and restores the same snapshot before each warm-up and timed sample. The timer measures the next 24 growth steps. A separate untimed pass checks the dissolved and solid fields against the scalar reference and checks inventory against the original seed. Validation also retains the direct GPU result and reports the largest field difference from it across the tiled and fused kernels.

Fresh and pre-grown sweeps used the same eight kernels, with one warm-up and 11 timed samples per path. On Vulkan and Direct3D 12, every tiled and fused output had zero field difference from its direct GPU reference. The largest pre-grown error against the CPU was `4.77e-7` and the largest relative inventory drift was `3.71e-8`.

The paired Vulkan repeat on the RTX 5070 Ti produced the following median GPU pass times in milliseconds. Each entry reads fresh seed → pre-grown.

| Grid | Direct 32 × 2 × 2 | Tiled 16 × 4 × 4 | Rectangular fused 16 × 4 × 4 | Row fused 16 × 4 × 4 |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 0.041 → 0.044 | 0.047 → 0.048 | 0.041 → 0.046 | 0.047 → 0.051 |
| 64³ | 0.086 → 0.086 | 0.108 → 0.114 | 0.114 → 0.128 | 0.128 → 0.143 |
| 96³ | 0.215 → 0.218 | 0.277 → 0.283 | 0.331 → 0.349 | 0.380 → 0.399 |
| 128³ | 0.486 → 0.492 | 0.604 → 0.617 | 0.748 → 0.774 | 0.860 → 0.888 |
| 160³ | 1.677 → 1.672 | 2.028 → 2.040 | 1.921 → 1.929 | 1.893 → 1.891 |

Direct had the lowest reported pre-grown median at every grid size in both Vulkan sweeps and on Direct3D 12, with a tie at 33³ in the Vulkan repeat. At 128³ on Direct3D 12, the direct median went from 0.802 to 0.824 ms and the 16 × 4 × 4 rectangular fused median went from 1.868 to 1.884 ms. The next experiment will count the cells that reach the attachment calculation in each starting field.

The native fusion fixtures, 20 standard tuning variants and 26 pre-grown chamber tuning variants at 33³, 16 Rust tests, and nine file-format and comparison tests passed. Chrome passed all 15 benchmark combinations and the mobile fresh and pre-grown checks.

### Measuring attachment activity

The fusion benchmark counts attachment activity during the same untimed scalar pass that produces its reference field. A voxel counts when its dissolved supply after diffusion exceeds saturation, its local solid support exceeds 0.08, and its solid fraction leaves room for growth. The counter reads the attachment branch directly. Each logical update contributes once, including updates for which lattice orientation gives little directional enhancement.

These counts start at scalar step 0 for fresh seeds and step 96 for pre-grown fields. The sample share is the total active updates divided by grid volume times 24. Each entry reads fresh → pre-grown.

| Grid | Active voxels on first step | Active updates over 24 steps | Share of sample updates |
| --- | ---: | ---: | ---: |
| 33³ | 1,248 → 30,720 | 93,206 → 774,392 | 10.807% → 89.786% |
| 64³ | 4,232 → 87,144 | 278,672 → 2,470,344 | 4.429% → 39.265% |
| 96³ | 9,720 → 145,672 | 587,888 → 4,076,502 | 2.769% → 19.198% |
| 128³ | 16,896 → 222,656 | 1,009,152 → 6,127,408 | 2.005% → 12.174% |
| 160³ | 26,520 → 308,648 | 1,557,552 → 8,388,696 | 1.584% → 8.533% |

At 128³ the active share rose from 2.005% to 12.174%. On the RTX 5070 Ti with Vulkan, the median direct GPU pass rose from 0.485 to 0.494 ms and the 16 × 4 × 4 rectangular fused pass rose from 0.749 to 0.773 ms. At 33³, nearly nine in ten pre-grown updates reached attachment and the direct median was 0.044 ms, up from 0.041 ms. The counts describe logical scalar updates. GPU workgroups distribute those updates across lanes, and fused kernels repeat some intermediate halo work. The next experiment will show where the attachment conditions hold in the chamber.

All five grid sizes produced identical scalar counts across Vulkan and Direct3D 12 and in the repeated pre-grown sweep. Both backends reported zero field difference from direct GPU for every tiled and fused variant. The new scalar fixtures cover the support and saturation thresholds, full solid cells, diffusion into an initially undersaturated reflecting corner, and numerical equality with the ordinary scalar step.

All 18 Rust tests, nine file-format and comparison tests, and the native fusion and shared-chamber checks passed. Chrome passed all 15 benchmark combinations and the mobile fresh and pre-grown checks.

### Showing attachment activity in the halite cutaway

The halite viewer now offers **Attachment** beside **Surface** and **Cutaway**. It classifies the nearest voxel at each visible point on the selected slice. Mint marks eligibility, gold shows the solid cross-section in ineligible cells, and dark teal marks inactive solution. Playback, pause, restart, and slice height operate on the live field.

The fragment shader reads the current storage buffer and its six face neighbors. It shares the WGSL diffusion and support calculation with the single-mineral growth shader and the eligibility test with the attachment solver. The renderer uses the halite model’s coefficients and the same clamped neighbors at chamber walls. It evaluates the prediction during rendering without reading the field back to the CPU.

Nine offscreen pixel fixtures cover the support and saturation thresholds, a full solid cell, inward and outward diffusion, reflecting boundaries, and a change to an adjacent slice. The fixtures passed on Vulkan and Direct3D 12 alongside the difference, point probe, and line profile checks.

Chrome verified that the highlighted region changes with slice height and playback, disappears in an undersaturated chamber, and returns after restarting with dissolved supply. The control passed touch checks at 390 and 320 pixels, and switching to calcite restored the dissolved cutaway. All 18 Rust tests, nine file-format tests, native solver checks, 15 Chrome benchmark combinations, and saved-profile replay checks passed.

### Probing a voxel in the attachment view

Click or tap a point on the halite attachment slice to read the nearest voxel. The compute probe and the fragment shader use the same ray, voxel lookup, and attachment conditions. The one-invocation probe reads the current field and transfers 48 bytes with dissolved supply after diffusion, maximum local solid support, free solid capacity, voxel indices, and eligibility. The readout labels each condition and includes the sampled simulation step during playback.

The probe uses the existing point-sampling queue, including keyboard selection and coalescing rapid moves. Switching views, moving the camera, changing slice height, or restarting clears the selection. The GPU clears its output on a miss, and the UI discards a result if the selection changes while the readback is in progress.

The nine offscreen fixtures now check probe values and pixel colors together on Vulkan and Direct3D 12. The largest difference from the scalar values was `1.49e-8`. The checks include a reflecting wall and a miss after a successful read. Chrome sampled an eligible voxel at step 64 with dissolved supply `0.395018`, solid support `44.299%`, and room to grow `81.905%`. The browser checks also covered undersaturation, a sample that kept its step label during growth, rapid keyboard moves, a slice change during a pending read, and touch at 390 and 320 pixels.

All 18 Rust tests, nine file-format tests, native fusion checks on both backends, 15 Chrome benchmark combinations, and the browser line-profile and replay checks passed.

### Counting eligible voxels on a slice

The halite attachment view now shows the eligible count and percentage for the entire selected layer. A compute dispatch in the measured frame assigns one invocation per voxel. Workgroups of 64 sum their votes in shared memory and each nonempty group adds its subtotal to the same counter. The 64³ lab needs 64 workgroups and transfers one 4-byte integer per reading. The count refreshes at most four times per second during playback and follows the final step when paused. Changing height or restarting discards any pending reading for the previous slice or field.

The renderer, probe, and counter derive their layer directly from the slider. This avoids rounding the reconstructed ray intersection onto different layers when the slider sits at a voxel boundary. Direct3D 12 testing with DXC also reproduced an existing cutoff error where a voxel at exactly 8% support could be marked eligible. Testing the support value before computing the contact weight restored the strict inequality.

The GPU matched the scalar count exactly for five heights at steps 0, 24, and 65 on both 64³ and 33³ fields, plus full and undersaturated slices on each grid. The odd grid leaves one valid lane in its final workgroup. Vulkan and Direct3D 12 with DXC produced the same counts. The older FXC compiler also failed to compile the pre-change render fixture. Chrome showed 1,324 of 4,096 eligible voxels at the default mid-slice and step 64. The upper slice at 80% and the undersaturated restart both reached zero. Browser checks covered a slice change during a pending read, playback, exact paused-step counts, and layouts at 390 and 320 pixels.

The nine file-format tests, all 15 Chrome benchmark combinations, and browser point, line, and replay checks passed. The native Rust suite could not be rebuilt with the local Windows linker. The WebAssembly release build and offscreen tests exercised the updated solver shader.

### Profiling attachment across chamber height

The live halite view charts the eligible share of every horizontal layer. Select a layer from the chart with a mouse, touch, or keyboard and the cutaway follows it. Moving the existing height slider updates the chart selection. A pinned profile retains its sampled step and exact counts while the live bars evolve. Restarts and changes to the starting conditions clear the reference.

The GPU extends the slice reduction to a two-dimensional dispatch. The first dimension distributes contiguous cells within an X–Z layer, and the second selects the Y layer. Each workgroup sums 64 votes and adds its subtotal to the counter for its own layer. A 64³ field uses 4,096 workgroups and transfers 64 integers, or 256 bytes. The same snapshot supplies the entire chart and the selected-layer reading. Moving the cutaway while paused reuses it without another readback.

Vulkan and Direct3D 12 with DXC matched all 485 scalar layer counts across the 64³ and 33³ fixtures at steps 0, 24, and 65 and on fully eligible and undersaturated fields. Chrome pinned the default halite profile at step 64 and compared it with step 100. On layer 32, the count rose from 1,324 to 1,868 eligible voxels. Browser checks covered both edge layers, layer selection during an in-flight readback, keyboard navigation, touch at 390 and 320 pixels, and reference retention when switching views within the same run.

The WebAssembly release build, 11 Deno tests, all 15 Chrome benchmark combinations, and the browser point, line, and replay regressions passed.

### Benchmarking the attachment height reductions

The native `--attachment-profile` benchmark compares the live tiled reduction with a second kernel that assigns one workgroup to each layer. The tiled kernel uses 64 lanes and adds each nonempty tile's sum to that layer's counter. The per-layer kernel uses 256 lanes that each visit a strided sequence of cells. The workgroup writes one total per layer, including zero, so this path needs neither global atomics nor a counter clear. Both kernels share the stencil and the workgroup sum.

The benchmark uploads one immutable halite field per case. The fresh field is a single seed at 18° in 0.64 dissolved solution. The pre-grown field comes from 96 scalar growth steps. After three warm-ups, each kernel runs 21 samples with alternating order. The GPU timestamp covers the compute pass. Dispatch wall time includes submission, the tiled counter clear, and the wait for completion. The readback clock starts with a separate copy submission and stops once the counts are mapped and decoded. Timestamp resolution and scalar validation run outside the sample clocks. [wgpu timestamp units](https://wgpu.rs/doc/wgpu/enum.QueryType.html#variant.Timestamp)

Each cell pairs the tiled and per-layer GPU pass medians in µs from the first sweep on the RTX 5070 Ti. Vulkan used NVIDIA driver 610.88. Direct3D 12 used driver 32.0.16.1088 and DXC.

| Grid edge | Vulkan fresh | Vulkan pre-grown | Direct3D 12 fresh | Direct3D 12 pre-grown |
| ---: | ---: | ---: | ---: | ---: |
| 33 | 4.64 / 4.93 | 4.54 / 5.22 | 2.43 / 3.90 | 2.43 / 3.90 |
| 64 | 6.75 / 7.07 | 6.53 / 7.17 | 8.35 / 11.78 | 8.35 / 11.74 |
| 96 | 14.66 / 13.47 | 15.17 / 13.44 | 20.70 / 24.32 | 20.80 / 24.48 |
| 128 | 27.23 / 21.98 | 29.18 / 21.95 | 45.95 / 60.22 | 46.02 / 60.22 |

The repeat sweep preserved the ordering at every size and stage. At 128³ pre-grown, one workgroup per layer took 25% less GPU pass time on Vulkan, while tiling took 24% less on Direct3D 12. Tiling had the shorter GPU pass at the live lab's 64³ size on both backends and remains the default there. Across both sweeps, the median copy-and-map time for the 132–512 byte profiles ranged from 59.1 to 119.7 µs. It exceeded the corresponding GPU pass median in every case.

The first Direct3D 12 sweep exposed a discrepancy near saturation at 33³ pre-grown. On layer 13 the tiled shader counted 916 eligible voxels and the scalar model counted 912. The shared viewer predicate now compares the diffused amount directly to saturation, keeping that decision independent of the subtraction used to compute available material. Both kernels matched the scalar count exactly at every layer on both backends after the change. The offscreen fixtures exercise both reducers on fresh, grown, fully eligible, and undersaturated fields.

The 12³, 17³, and 160³ cases also matched on both backends. The bundled LLVM linker restored the native Windows build. All 18 Rust tests, 11 Deno tests, native fusion checks on both backends, and 15 Chrome benchmark combinations passed. The browser checks also passed for the attachment chart, point probe, line profile, and replay.

### Overlapping profile readback with playback

The growth frame and attachment profile now have separate completion promises. The profile copies its counts into a single reusable staging buffer, and its WebAssembly future owns a buffer handle while the map is pending. The frame registers its queue completion fence before the profile map starts. Playback remains paced by frame completion. While the staging slot is occupied the chart keeps its latest sample, and the next profile waits for the slot to be unmapped. [WebGPU promise ordering](https://gpuweb.github.io/gpuweb/#promise-ordering)

Each read carries its sampled step and identifies the chamber that submitted it. Restarting or switching views invalidates that result. Pausing requests a profile at the final step as soon as the staging slot is free. In a Chrome test the staging buffer stayed mapped from step 72 through step 86, a point probe finished during that hold, and the chart caught up at paused step 90. A separate restart drew the undersaturated chamber before the old read completed and only displayed the new zero count.

The Chrome comparison used the 64³ halite attachment view with the default seed pair. Each row reports the range across two 6.5-second runs. The previous build was commit `04b3ebe`. One submitted growth frame advances two steps. Frame completion was measured from the WebAssembly frame call to the scene-step update. Profile latency used the same start and ended when the chart showed that sample's step. The delayed runs added 180 ms to the attachment map promise after the browser had mapped its staging buffer.

| Build and map delay | Growth frames | 95th-percentile growth frame gap | Median completion of a sampled frame | Median profile latency |
| --- | ---: | ---: | ---: | ---: |
| Previous, normal | 131 | 50.7–51.6 ms | 3.90–5.10 ms | 3.90–5.10 ms |
| Separate readback, normal | 131 | 51.1–51.2 ms | 3.25–3.40 ms | 3.35–3.90 ms |
| Previous, 180 ms delay | 58–60 | 201.6–202.8 ms | 184.7–186.4 ms | 184.7–186.4 ms |
| Separate readback, 180 ms delay | 126–130 | 51.2–54.2 ms | 2.35–3.80 ms | 184.4–187.8 ms |

The normal runs had the same growth cadence and delivered 24–25 profile maps each. Under the injected delay, playback continued at close to its normal cadence while the profile took about 185 ms to arrive. One delayed run with separate readback had a 149.6 ms frame gap, above its 54.2 ms 95th percentile.

The release build, 18 Rust tests, 11 Deno tests, native height and fusion checks, and offscreen shader fixtures passed. Chrome passed the mapped-buffer test, existing chart and probe checks, line-profile replay, and all 15 benchmark combinations.

### Skipping diffusion in the attachment reduction

The native profile benchmark now includes two 64-lane reductions that gate diffusion on solid geometry. Both reject a full voxel first, then require support above 0.08 from the center or a face neighbor. The gated version loads each neighboring pair of solid and dissolved values before testing support. The staged version reads neighboring solid values first and fetches the dissolved values after the gate passes. Both use the shared transport stencil, including the reflecting faces and the strict comparison of diffused supply to saturation.

The scalar model reports how many voxels fail the geometry gate. The GPU still dispatches the same tiles and performs their workgroup reductions. The reported percentages describe eligible skips at individual voxels. The benchmark uses the same fresh and step-96 fields, three warm-ups, 21 timed samples, and a rotating kernel order. All layer counts remain exact.

GPU pass medians in µs on the RTX 5070 Ti for the first sweep. Each timing cell lists baseline, gated, and staged tiled reductions in that order. Direct3D 12 used DXC.

| Grid | Field | Diffusion skipped | Vulkan | Direct3D 12 |
| ---: | --- | ---: | ---: | ---: |
| 33³ | Fresh | 96.43% | 4.54 / 4.45 / 4.54 | 2.43 / 2.24 / 2.34 |
| 33³ | Pre-grown | 14.44% | 4.61 / 4.74 / 4.80 | 2.43 / 2.59 / 2.62 |
| 64³ | Fresh | 98.21% | 6.82 / 7.20 / 6.98 | 8.32 / 7.58 / 7.33 |
| 64³ | Pre-grown | 62.40% | 6.94 / 6.88 / 6.78 | 8.35 / 8.48 / 8.77 |
| 96³ | Fresh | 98.84% | 14.40 / 14.98 / 14.82 | 20.64 / 18.34 / 16.64 |
| 96³ | Pre-grown | 81.49% | 14.82 / 14.82 / 15.07 | 20.67 / 19.36 / 18.50 |
| 128³ | Fresh | 99.14% | 27.30 / 29.38 / 29.47 | 45.95 / 40.74 / 36.64 |
| 128³ | Pre-grown | 88.29% | 28.99 / 29.02 / 29.44 | 45.95 / 41.50 / 38.37 |

The repeat Direct3D 12 sweep gave the same 128³ staged medians of 36.64 and 38.37 µs, about 20% and 16% shorter than the corresponding baseline passes. The Vulkan results stayed close at 64³ and favored the baseline on the fresh 128³ field. Direct3D 12 also favored the baseline at 64³ after 96 steps. The live profile keeps the baseline tiled reduction, and the native benchmark retains both variants.

The offscreen verifier now checks 970 scalar layer counts per variant on each backend. The fixtures include full voxels, unsupported liquid, exact support and saturation thresholds, and a reflecting-wall voxel that starts undersaturated and becomes eligible after diffusion. The 12³, 17³, and 160³ native cases also matched on both backends.

The WebAssembly release build, 18 Rust tests, 11 Deno tests, and native fusion checks passed. Chrome passed the attachment chart and point probe, mapped-buffer playback, line-profile and replay checks, and all 15 benchmark combinations.

### Tuning tile width for the attachment profile

The native profile benchmark specializes the same WGSL stencil and reduction at 32, 64, 128, and 256 lanes. It rounds the number of tiles per layer up and gives overhang lanes a zero vote. At 64³ the four widths dispatch 8,192, 4,096, 2,048, and 1,024 workgroups respectively. Each tile with an eligible voxel publishes one subtotal. At that size, doubling the width halves the number of groups and adds one round to the shared-memory reduction. The same rotating run measures the 64-lane diffusion variants and the 256-lane per-layer reducer.

The single-seed sweep kept the established protocol of three warm-ups and 21 measured samples. Each cell lists median GPU pass times in µs for 32, 64, 128, and 256 lanes, in that order. These are the first sweeps on the RTX 5070 Ti.

| Grid | Field | Vulkan | Direct3D 12 with DXC |
| ---: | --- | ---: | ---: |
| 33³ | Fresh | 4.70 / 4.74 / 4.86 / 4.83 | 2.27 / 2.40 / 2.50 / 2.69 |
| 33³ | Pre-grown | 4.48 / 4.51 / 4.61 / 4.83 | 2.27 / 2.46 / 2.50 / 2.69 |
| 64³ | Fresh | 6.94 / 6.85 / 6.75 / 6.62 | 7.97 / 8.32 / 8.38 / 8.70 |
| 64³ | Pre-grown | 8.32 / 6.56 / 6.59 / 6.78 | 8.00 / 8.32 / 8.38 / 8.70 |
| 96³ | Fresh | 18.91 / 13.98 / 14.37 / 15.10 | 21.54 / 20.70 / 21.25 / 22.66 |
| 96³ | Pre-grown | 17.06 / 15.07 / 14.34 / 15.10 | 21.60 / 20.77 / 21.28 / 22.69 |
| 128³ | Fresh | 43.55 / 27.52 / 28.70 / 31.33 | 48.03 / 46.11 / 47.42 / 50.66 |
| 128³ | Pre-grown | 43.68 / 29.25 / 29.50 / 31.58 | 48.03 / 45.95 / 47.36 / 50.50 |

The repeat sweeps confirmed the narrow 32-lane advantage on 64³ Direct3D 12 and the large penalty at 128³ Vulkan. On 64³ Vulkan, 128 or 256 lanes led the two fresh sweeps by small margins, while 64 lanes led both pre-grown single-seed sweeps.

The new `--nearby-pair` option runs the browser’s default seed layout at 18° and dissolved level 0.64, with 64³ as the default size. It uses step 0 and a snapshot after 96 scalar steps. The table shows the range of GPU pass medians in µs across two sweeps.

| 64³ nearby pair | 32 lanes | 64 lanes | 128 lanes | 256 lanes |
| --- | ---: | ---: | ---: | ---: |
| Vulkan fresh | 6.85–6.98 | 6.88 | 6.62–6.85 | 6.78–6.82 |
| Vulkan pre-grown | 7.07–8.26 | 6.82–7.01 | 6.72–6.91 | 6.88–6.91 |
| Direct3D 12 fresh | 7.97 | 8.32–8.35 | 8.35–8.38 | 8.70 |
| Direct3D 12 pre-grown | 8.00–8.03 | 8.38–8.42 | 8.38 | 8.74 |

The browser keeps 64 lanes. The nearby-pair runs gave 32 lanes a roughly 0.4 µs advantage on Direct3D 12 and favored 64 lanes over 32 on the pre-grown Vulkan field. All tile widths copy the same 256 bytes at 64³, and their nearby-pair readback medians ranged from about 51 to 88 µs.

All seven configurations matched the scalar profile on both backends for the standard sweep and nearby-pair runs. The offscreen verifier checks 970 layer counts per configuration and backend, including odd widths and reflecting-wall inflow.

The 12³, 17³, and 160³ grids, a custom 17³ nearby-pair run, and the native fusion checks passed on both backends. The WebAssembly release build, 18 Rust tests, 11 Deno tests, and all 15 Chrome benchmark combinations passed. The browser also passed playback during readback, chart and point probe checks, line profiles, and replay.

### Comparing attachment tile layouts

The native profile benchmark now measures 32 × 2, 16 × 4, and 8 × 8 rectangles in the X–Z plane. Each uses 64 lanes, the same diffusion stencil, and the same workgroup sum as the flattened 64-lane stripe. The rectangle dispatch assigns X and Z coordinates directly, with independent bounds checks. Padding votes zero and all lanes participate in the sum. At 64³ all four paths dispatch 4,096 workgroups. At 33³ a 32 × 2 rectangle needs 34 workgroups per layer, while the stripe needs 18.

GPU pass medians in µs on the RTX 5070 Ti for the first single-seed sweep. Each cell lists the flat stripe, 32 × 2, 16 × 4, and 8 × 8 layouts, in that order. Direct3D 12 used DXC. Both backends repeated the sweep with fresh and step-96 fields.

| Grid | Field | Vulkan | Direct3D 12 |
| ---: | --- | ---: | ---: |
| 33³ | Fresh | 4.64 / 4.48 / 4.67 / 4.61 | 2.53 / 3.07 / 2.82 / 2.78 |
| 33³ | Pre-grown | 4.67 / 4.51 / 4.58 / 4.80 | 2.50 / 3.17 / 2.98 / 2.78 |
| 64³ | Fresh | 6.66 / 6.59 / 6.53 / 6.82 | 8.45 / 8.26 / 8.22 / 8.38 |
| 64³ | Pre-grown | 6.94 / 6.78 / 6.82 / 6.69 | 8.48 / 8.19 / 8.35 / 8.38 |
| 96³ | Fresh | 14.56 / 12.99 / 13.06 / 14.53 | 20.77 / 20.29 / 20.29 / 20.96 |
| 96³ | Pre-grown | 15.07 / 13.31 / 13.15 / 14.82 | 20.80 / 20.29 / 20.29 / 20.93 |
| 128³ | Fresh | 27.46 / 27.33 / 27.23 / 29.06 | 46.14 / 45.15 / 45.12 / 47.30 |
| 128³ | Pre-grown | 29.34 / 27.39 / 27.33 / 29.34 | 46.18 / 45.15 / 45.12 / 47.30 |

The 64³ nearby-pair runs used the browser’s seed layout and the same native timing protocol. Values are the ranges of GPU pass medians in µs across two sweeps.

| 64³ nearby pair | Flat stripe | 32 × 2 | 16 × 4 | 8 × 8 |
| --- | ---: | ---: | ---: | ---: |
| Vulkan fresh | 6.72–7.01 | 6.72–6.91 | 6.78–6.94 | 6.85–7.01 |
| Vulkan pre-grown | 6.82–6.91 | 6.59–6.82 | 6.82–6.88 | 6.75–6.82 |
| Direct3D 12 fresh | 8.38–8.45 | 8.10–8.16 | 8.13–8.16 | 8.35 |
| Direct3D 12 pre-grown | 8.38–8.42 | 8.16–8.19 | 8.16–8.19 | 8.32–8.38 |

The browser now uses 32 × 2. It tied or improved on the stripe in each nearby-pair run by up to 0.29 µs per GPU pass. On the Vulkan single-seed repeat, the pre-grown stripe took 6.75 µs and the rectangle took 6.85 µs. On 33³ Direct3D 12, the stripe led the rectangles on both fields in both sweeps. The native benchmark retains every layout.

The offscreen fixture places two empty voxels on different layers. Five contributing faces raise the wall voxel to 0.15 dissolved supply and four raise the corner voxel to 0.12, putting them on opposite sides of the 0.13 threshold. The corner sits in the last tile on both axes. All ten configurations matched the scalar counts on both backends, including the partial tiles at 33³ and the native cases at 12³, 17³, and 160³.

Chrome confirmed the selected rectangle dispatched 2 × 64 × 32 workgroups and preserved the attachment chart and playback while a readback stayed mapped. The WebAssembly release build, 18 Rust tests, 11 Deno tests, native fusion regressions, and all 15 Chrome benchmark combinations passed. Chrome also passed the point probe, line profiles, and replay.

### Caching attachment face neighbors

The native benchmark now stages the X–Z plane and its four border strips in workgroup memory for 32 × 2 and 16 × 4 tiles. Lanes outside a partial tile fill clamped cells so adjacent valid lanes see the correct reflected neighbor. The workgroup synchronizes before reading the cached plane. Each valid lane then loads its two Y neighbors directly and applies the shared six-face stencil in the same order.

A full 64-lane direct tile issues 448 explicit storage reads, seven per voxel. The 32 × 2 cache issues 260 reads from storage, including 68 border reads and 128 Y-neighbor reads. The 16 × 4 cache issues 232 reads. These are counts of individual shader loads. The GPU pass also includes shared-memory accesses and synchronization.

The native sweeps used fresh and step-96 scalar fields, three warm-ups, and 21 recorded samples per configuration on the RTX 5070 Ti. Values below are the ranges of GPU pass medians in µs across two 64³ nearby-pair sweeps. Direct3D 12 used DXC.

| 64³ nearby pair | 32 × 2 direct | 32 × 2 cached | 16 × 4 direct | 16 × 4 cached |
| --- | ---: | ---: | ---: | ---: |
| Vulkan fresh | 6.78–6.94 | 6.98–7.01 | 6.66–6.78 | 6.62–7.14 |
| Vulkan pre-grown | 6.66 | 6.88 | 6.75–6.85 | 6.66–6.88 |
| Direct3D 12 fresh | 8.19 | 11.36–11.46 | 8.22–8.26 | 10.88 |
| Direct3D 12 pre-grown | 8.22–8.26 | 11.39 | 8.19–8.26 | 10.94–10.98 |

The 32 × 2 cache issued 42% fewer explicit storage reads per full tile. Its nearby-pair passes took 38–40% longer on Direct3D 12 and 0.07–0.22 µs longer on Vulkan. The 16 × 4 result varied on Vulkan and took longer in all four nearby-pair comparisons on Direct3D 12. The browser uses the direct 32 × 2 layout.

The single-seed sweeps also covered 33³, 64³, 96³, and 128³. For 128³ pre-grown, the first 32 × 2 comparison went from 27.36 to 33.60 µs on Vulkan and from 44.96 to 71.01 µs on Direct3D 12. Repeat sweeps confirmed the longer cached passes at 96³ and 128³ on both backends.

The offscreen verifier now checks 1,067 layer counts per configuration and backend. Its seam fixture places a lone support voxel at X = 32 and Z = 2, where adjacent cells need data from another tile. At 33³ this source also lies on a reflecting face in a partial tile. All twelve configurations matched the scalar counts.

The native 12³, 17³, and 160³ cases and fusion checks passed on both backends. The WebAssembly release build, 18 Rust tests, 11 Deno tests, and all 15 Chrome benchmark combinations passed. Chrome also confirmed the direct 32 × 2 dispatch, attachment playback during readback, point and line probes, and replay.

### Reducing attachment votes with subgroups

The native benchmark compares three reductions with identical 32 × 2 tiles and the same per-voxel eligibility calculation. The workgroup tree has six explicit workgroup barriers and publishes one global atomic add per nonzero tile. Both new paths use `subgroupAdd` to sum votes and `subgroupBroadcastFirst` on the workgroup-local index to choose a writer. Lanes beyond a partial tile contribute zero and still reach both calls. The broadcast also avoids the multidimensional workgroup restriction on `subgroup_invocation_id` in the pinned Naga version. The shader is compiled only when the native benchmark enables the adapter’s subgroup feature. [WGSL subgroup built-ins](https://www.w3.org/TR/WGSL/#subgroup-builtin-functions) · [`wgpu` subgroup feature](https://wgpu.rs/doc/wgpu/struct.Features.html#associatedconstant.SUBGROUP)

The tile variant adds each nonzero subgroup subtotal to a workgroup-local atomic. One explicit workgroup barrier precedes the global add. The direct variant issues a global add per nonzero subgroup and has no explicit workgroup barrier. On the RTX 5070 Ti, two 32-lane subgroups cover a full tile, so a tile with eligible voxels in both subgroups can issue two global adds.

The table reports GPU pass medians in µs across two runs per backend and seed layout on the RTX 5070 Ti. Each run measured 21 samples after three warm-ups per kernel, rotating the order between rounds. Direct3D 12 used DXC. Pre-grown fields used 96 scalar simulation steps.

| 64³ field | Backend | Workgroup tree | Subgroup tile | Subgroup direct |
| --- | --- | ---: | ---: | ---: |
| Nearby pair, fresh | Vulkan | 6.69–6.91 | 6.46–6.69 | 6.21–6.34 |
| Nearby pair, pre-grown | Vulkan | 6.56–6.72 | 6.50–6.66 | 6.59–6.62 |
| Nearby pair, fresh | Direct3D 12 | 8.10–8.19 | 6.94–6.98 | 6.78–6.82 |
| Nearby pair, pre-grown | Direct3D 12 | 8.16 | 6.98 | 6.85 |
| Single seed, fresh | Vulkan | 6.66–6.88 | 6.46–6.59 | 6.43–6.66 |
| Single seed, pre-grown | Vulkan | 6.69–6.94 | 6.40–6.69 | 6.56–6.75 |
| Single seed, fresh | Direct3D 12 | 8.16 | 6.91 | 6.82 |
| Single seed, pre-grown | Direct3D 12 | 8.16 | 6.94 | 5.70–5.76 |

The direct subgroup sum shortened Direct3D 12 GPU passes by 16–17% for the nearby pair and 29–30% for the pre-grown single seed. On Vulkan it shortened the fresh nearby-pair pass by 5–10%. The two pre-grown pair runs were 0.10 µs faster and 0.03 µs slower, respectively for the repeat and initial run. For the pair, median copy-and-map time across these three paths ranged from 49.8 to 81.8 µs for 256 bytes. The browser keeps the workgroup tree while the subgroup paths are evaluated in browser WebGPU.

Every timed sample matched all scalar layer counts. The 64³ nearby pair had 2,688 fresh and 84,188 pre-grown eligible voxels. The single seed had 4,232 and 87,144. Untimed fields with every voxel eligible and then every voxel inactive also produced the expected counts in both subgroup kernels. The fixtures exercised partial tiles at 12³, 17³, and 33³ and full tiles up to 160³ on both backends.

Direct3D 12 with FXC exposed no subgroup support and ran the twelve portable kernels with exact counts on both 64³ pair fields. The WebAssembly release build, 18 Rust tests, 11 Deno tests, and offscreen shader and native fusion checks on both backends passed. Chrome confirmed the portable 32 × 2 dispatch, uninterrupted playback during a pending readback, attachment chart and probe, line profiles and replay, and all 15 benchmark combinations.

### Measuring subgroups in Chrome

Chrome 158.0.8127.37 exposed 32-lane subgroups on the RTX 5070 Ti through Direct3D 12. The local benchmark requests the browser's `subgroups` feature when the adapter advertises it. The WebGPU backend in the pinned `wgpu` 30.0.2 omits that feature from its mapping, so the benchmark requests it with the browser API and substitutes the subgroup pipeline inside a disposable Chrome session. Both variants use the lab's field, bindings, and 32 × 2 dispatch. The normal lab continues to use the workgroup tree. [WebGPU subgroup feature](https://www.w3.org/TR/webgpu/#subgroups) · [wgpu subgroup tracking issue](https://github.com/gfx-rs/wgpu/issues/5555)

The live lab prepared the fresh and step-96 fields at 18° and an initial dissolved level of 0.64. The benchmark copied each paused field once and evaluated its attachment conditions with the offscreen verifier's scalar stencil. Every sample matched all 64 layer counts in both the isolated compute pass and the live chart path. The nearby pair had 2,688 and 84,188 eligible voxels. The single seed had 4,232 and 87,144.

Each run alternated the order of the variants for three warm-ups and 21 measured samples. GPU timestamps bracketed the isolated compute pass. The live readback timer began at the frame call and stopped when the 256-byte WebAssembly read returned to JavaScript. The chart timer continued until a mutation observer saw the sampled step after the chart update. Three runs used Chrome's developer flag for detailed GPU timestamps, since Chrome's default timestamp quantization exceeds the pass duration. Three runs used standard browser settings for the live latency figures. The table shows ranges of the resulting medians. [Chrome timestamp precision](https://developer.chrome.com/docs/web-platform/webgpu/developer-features#disable_timestamp_queries_quantization)

| 64³ field | GPU pass, µs tree / subgroup | Readback, ms tree / subgroup | Chart update, ms tree / subgroup |
| --- | ---: | ---: | ---: |
| Nearby pair, fresh | 5.92–5.98 / 5.41–5.47 | 2.10–2.40 / 1.70–2.40 | 2.60–3.10 / 2.00–2.90 |
| Nearby pair, step 96 | 5.95–5.98 / 5.63–5.70 | 1.60–1.80 / 1.50–2.20 | 2.00–2.20 / 1.70–2.70 |
| Single seed, fresh | 5.98 / 5.06–5.09 | 1.70–1.90 / 1.90–2.10 | 2.10–2.40 / 2.30–2.40 |
| Single seed, step 96 | 5.95–5.98 / 5.92 | 1.30–2.00 / 1.30–2.00 | 1.60–2.40 / 1.60–2.30 |

The largest GPU pass savings were on the fresh single seed, about 0.9 µs or 15–16%. Readback and chart update times varied by tenths of a millisecond between runs. The nearby pair at step 96 showed both faster and slower chart updates with subgroups. These measurements support keeping subgroups in the benchmark while retaining the workgroup tree in the live lab.

All 11 Deno tests and the offscreen verifier passed on Vulkan and Direct3D 12. Uninstrumented Chrome passed the attachment chart, point probe, playback during profile readback, and all 15 solver benchmark combinations.

### Showing the attachment reduction benchmark in the lab

**Compare reductions** opens a disclosure below the live viewer. Its four 64³ halite fields use the recorded Chrome results, labeled with the RTX 5070 Ti and Direct3D 12 backend. Selecting a field updates the eligible voxel total and the two timing charts. The GPU pass and chart update each use a separate zero-based scale that stays fixed as the field changes. The solid bar reaches the lowest run median and the fainter end reaches the highest.

The worked example gives both kernels the same 32 × 2 tile with five eligible voxels. The workgroup tree writes one sum of five after six workgroup barriers. The direct subgroup kernel adds three and two to the same layer with zero workgroup barriers. The recorded benchmark remains accessible when the viewer falls back to its still image.

Chrome checked all four workloads against the six recorded comparison runs and preserved the pinned live profile while switching fields. Keyboard navigation moved focus from the live chart link to the disclosure. The comparison fit a 360 px viewport and rendered with WebGPU disabled. All 11 Deno tests and 15 solver benchmark combinations passed, along with the live height profile, probe, and playback during readback.

### Breaking down diffusion at a voxel

The attachment probe shows the dissolved amount before diffusion and the signed exchange across each of the six faces. Both the solver and probe use the same WGSL face flux, which multiplies the difference in dissolved amount by the modeled open fraction of the face. The solver applies the diffusion coefficient after summing the fluxes. The probe applies that coefficient to each flux for the displayed contributions. The UI sizes the bars relative to the selected voxel’s largest face exchange.

The shader marks a reflecting face when the clamped neighbor index equals the center index. The probe still dispatches one invocation and copies one readback buffer, which grew from 48 to 80 bytes. A miss clears the entire record.

The offscreen verifier checked each face against the scalar calculation on Vulkan and Direct3D 12. The top and bottom reflecting faces returned exactly zero while the same voxels lost material through their five other faces. Two mixed-sign cases ended about `1.1 × 10⁻⁶` above and below saturation and agreed with the attachment colors and eligibility result. Starting with the GPU’s dissolved amount before diffusion and adding all six GPU contributions reconstructed its reported supply to within `1.5 × 10⁻⁸` in every fixture. The check uses the raw values before display rounding.

Chrome checked a live top wall, the signed values and bar directions, stale probe handling, and keyboard, mouse, and touch sampling. The readout fit at 320 px and 390 px. The Wasm build, 18 Rust tests, 11 Deno tests, both native fusion and attachment checks, and all 15 Chrome solver benchmark combinations passed. Chrome also passed the attachment profile, recorded comparison, and line profile and replay checks.

### Measuring transport across horizontal layers

The transport shader assigns one 256-lane workgroup to each horizontal interface. Each lane sums the signed flux from a strided set of X–Z columns using the solver’s shared `face_flux` helper. A workgroup tree merges the lane totals before one writer applies the diffusion coefficient. Interior faces are counted once, with upward flow positive. The two wall workgroups write exact zeros. [WGSL workgroup synchronization](https://www.w3.org/TR/WGSL/#workgroupbarrier-builtin)

The scalar reference accumulates the signed flux and the sum of absolute face fluxes in double precision. The latter sets the error tolerance even when positive and negative contributions cancel. Test fields drive upward and downward flow across a single interface while fully occupied columns block exchange. A uniform dissolved field exercised zero transport after the nonzero cases. Every timed sample matched the scalar reference on 12³, 17³, 33³, 64³, 96³, 128³, and 160³ grids on Vulkan and Direct3D 12. The largest seeded-field error was `1.571e-6` at 64³ and `4.402e-6` across all tested sizes. Both walls were exactly zero, and the attachment counts matched every layer.

The RTX 5070 Ti comparisons rotated the order of three workloads over three warm-ups and 21 timed samples each. Each row shows the range of GPU timestamp medians from two runs at 64³. The paired span starts at the beginning of attachment counting and ends after transport, with the attachment staging copy between them. The submit-to-complete measurement also includes the final staging copy. CPU mapping and verification run after those measurements. Direct3D 12 used DXC.

| 64³ field | Backend | Attachment count, µs | Transport, µs | Both, µs |
| --- | --- | ---: | ---: | ---: |
| Nearby pair, fresh | Vulkan | 6.85–7.17 | 6.98–7.10 | 19.10–20.77 |
| Nearby pair, step 96 | Vulkan | 6.75–6.94 | 6.98–7.04 | 19.42–20.03 |
| Nearby pair, fresh | Direct3D 12 | 7.49–7.62 | 4.74–4.77 | 14.34–14.69 |
| Nearby pair, step 96 | Direct3D 12 | 7.55–7.62 | 4.80 | 14.27–14.40 |
| Single seed, fresh | Vulkan | 6.75–6.91 | 6.91–7.01 | 18.91–19.14 |
| Single seed, step 96 | Vulkan | 6.62–6.72 | 6.82–6.94 | 19.68–19.78 |
| Single seed, fresh | Direct3D 12 | 7.65–7.68 | 4.80–4.83 | 14.34–14.50 |
| Single seed, step 96 | Direct3D 12 | 7.55 | 4.74–4.83 | 14.40–14.53 |

Adding transport to the attachment count increased the GPU span by approximately 7 µs on Direct3D 12 and 12–14 µs on Vulkan. The standalone transport pass took 4.7–7.1 µs. The added 260 bytes of staging data bring the paired sample to 516 bytes.

Chrome checked all 65 interfaces against a scalar calculation from the same live GPU field at step 64. The largest error was `7.51e-7`. The chart marks the two faces surrounding the selected layer, and the bottom and top readings showed zero. During a held transport map, playback advanced and the two charts then caught up to the paused step together. The chart fit a 360 px viewport. Switching transport off stopped the extra dispatch.

The Wasm build, 18 Rust tests, 11 Deno tests, native subgroup checks, and offscreen checks on both backends passed. Chrome passed the existing attachment chart, probe, recorded comparison, replay, and 15 solver benchmark combinations.

### Sharing field loads between the height profiles

The fused benchmark loads the center and six neighbors for each valid voxel in a 32 × 2 tile. The same center and Y− sample give the signed flux at the interface below that voxel. A workgroup tree accumulates the integer vote and floating-point flux together. The first pass writes one eight-byte record per tile. A second pass sums the records by layer, applies the diffusion coefficient, and packs the 64 counts and 65 interface totals into one 516-byte readback at 64³. The bottom face reflects through the clamped neighbor. The merge writes the top wall explicitly.

The fused kernel eliminates the standalone transport pass’s two explicit field loads per interior vertical face. At 64³ that is 516,096 fewer field loads, about 22% of the separate paths’ explicit loads. It introduces 32 KiB of tile totals that the merge reads from storage. These counts describe shader accesses before caching and compiler optimization.

The native benchmark compares fusion with both separate-pass schedules. The original schedule stages the counts between the passes. The second schedule issues both copies after the transport pass. All three copy 516 bytes. GPU timestamps cover the first compute pass through the final compute pass, including any intervening copy. The submit-to-complete timing also covers copies after the last pass. Each table cell is the range of medians across two 64³ runs on the RTX 5070 Ti, with three warm-ups and 21 timed samples per configuration. Direct3D 12 used DXC.

| 64³ field | Backend | Separate, interleaved copy (µs) | Separate, copies last (µs) | Fused tiles (µs) |
| --- | --- | ---: | ---: | ---: |
| Nearby pair, fresh | Vulkan | 19.01 | 15.68–15.94 | 13.38–13.76 |
| Nearby pair, step 96 | Vulkan | 18.85–18.88 | 15.78–15.81 | 14.05–14.59 |
| Nearby pair, fresh | Direct3D 12 | 14.24–14.34 | 10.82 | 12.19–12.54 |
| Nearby pair, step 96 | Direct3D 12 | 14.34–14.40 | 10.78 | 12.26–12.29 |
| Single seed, fresh | Vulkan | 19.01–19.07 | 15.71–15.97 | 13.41–13.63 |
| Single seed, step 96 | Vulkan | 18.85–19.14 | 15.84–15.97 | 13.12–14.40 |
| Single seed, fresh | Direct3D 12 | 14.27–14.37 | 10.72–10.75 | 12.42–12.54 |
| Single seed, step 96 | Direct3D 12 | 14.27–14.30 | 10.75–10.78 | 12.13–12.29 |

Deferring the copies moved the count copy outside the timestamp window and shortened the measured GPU span by 2.9–3.7 µs. The full submit-to-complete medians were shorter in 13 of 16 paired runs with the two copies last. With the same copy placement, fusion shortened the Vulkan GPU span by 8–17% and lengthened the Direct3D 12 span by 13–17%. The 160³ Direct3D 12 comparison was within 0.26 µs. Fusion is available in the native benchmark. The live lab uses the separate dispatches while copy ordering awaits browser measurements.

The scalar check matched every fused attachment count and validated signed totals at every interface. At 64³ the largest absolute fused flow error was `1.571e-6`. The bounds sweep covered 12³, 17³, 33³, 65³, 96³, 128³, and 160³, including partial X–Z tiles and layers with more than 64 tiles. Both walls stayed at exact zero. The synthetic fields exercised upward and downward flow, cancelling columns with positive and negative transfers, and zero attachment and exchange at saturation after active cases.

The Wasm build, 18 Rust tests, 11 Deno tests, and the existing native attachment benchmark passed. Chrome passed the paired transport chart, attachment readback, point probe, recorded comparison, and all 15 solver benchmark combinations.

### Moving both staging copies after the compute passes

The live halite frame encodes the attachment and transport passes together, then copies their outputs into the two staging buffers. Both maps resolve independently, and the charts update together when their shared sample is ready. The attachment-only path uses one pass and one copy. The paired readback is still 516 bytes.

The browser benchmark’s `--copy-order` mode runs the actual lab in a temporary Chrome session. It checks that both passes bind the same field and records the command order produced by Wasm. It then replays either the interleaved count copy or both copies at the end using the same buffers and copy sizes. On each paused field, the benchmark copies the field once for scalar verification. It checks every timed sample’s 64 attachment counts and 65 transport values and checks that the selected layer’s labels match the same sample. Both reflecting walls were exactly zero. The largest absolute transport error was `2.478e-6`.

Chrome 158.0.8127.37 ran on the RTX 5070 Ti through Direct3D 12. Each run alternated the two orders for three warm-ups and 21 measured samples on each field at 18° and initial dissolved level 0.64. The GPU span starts with attachment counting and ends after transport. Three runs used Chrome’s developer flag for detailed timestamps. Three standard-browser runs measured the frame call to completion of both reads and to the paired chart update. The table gives the ranges of run medians. [Chrome timestamp precision](https://developer.chrome.com/docs/web-platform/webgpu/developer-features#disable_timestamp_queries_quantization)

| 64³ field | GPU span, µs interleaved / copies last | Both reads, ms interleaved / copies last | Charts updated, ms interleaved / copies last |
| --- | ---: | ---: | ---: |
| Nearby pair, fresh | 11.30–11.68 / 9.34–9.66 | 1.70–2.50 / 1.80–2.50 | 2.50–3.30 / 2.50–3.40 |
| Nearby pair, step 96 | 11.39–11.46 / 9.57–9.66 | 1.50–1.80 / 1.50–1.60 | 2.00–2.40 / 2.00–2.20 |
| Single seed, fresh | 11.33–11.55 / 9.18–9.41 | 1.30–2.00 / 1.50–1.90 | 1.90–2.60 / 2.00–2.50 |
| Single seed, step 96 | 11.90–12.61 / 9.92–10.50 | 2.40–4.90 / 1.90–4.90 | 3.10–5.40 / 2.70–5.60 |

The new order moved the count copy past the final timestamp and shortened the measured span by 1.73–2.14 µs. The standard-browser read and chart timings varied in both directions. The live lab uses both copies after the compute passes.

A separate Chrome playback test held the transport mapping while growth advanced to step 80 with both charts still showing step 64. After releasing the map, both charts caught up to the paused step. The Wasm build, 18 Rust tests, 11 Deno tests, the original Chrome subgroup benchmark, and all 15 Chrome solver benchmark combinations passed.

### Mapping the paired profiles once

The live paired profile copies the 256-byte attachment array to offset 0 and the 260-byte transport array to offset 256 of a single staging buffer. Both copies follow the existing compute passes. One map returns the full 516 bytes, which Rust splits into unsigned counts and signed floating-point transport values. The attachment-only view continues to map its 256-byte buffer. The browser comparison can still exercise the separate staging buffers. [WebGPU buffer mapping](https://www.w3.org/TR/webgpu/#buffer-mapping)

The `--staging-maps` benchmark runs both Wasm paths with the same compute passes and copy order. It checks the copy ranges and observes one actual `mapAsync` call for the packed buffer or one call per separate buffer. The map interval begins at the first request and ends when the final mapping promise resolves. The readback and chart intervals start with the frame call. Readback ends when JavaScript has both typed arrays, and chart timing ends after the paired chart update.

Three runs used standard Chrome 158.0.8127.37 on the RTX 5070 Ti. The benchmark alternated one and two maps, with three warm-ups and 21 measured samples per configuration. Each cell shows the range of run medians in milliseconds, with two maps first. On every 64³ field, the two paths returned identical signed flow values. All 64 counts were exact, the largest flow error against the scalar reference was `2.478e-6`, and both wall totals were exactly zero.

| 64³ field | Map interval, ms two / one | Readback, ms two / one | Chart update, ms two / one |
| --- | ---: | ---: | ---: |
| Nearby pair, fresh | 1.4–2.8 / 1.5–2.8 | 1.9–3.7 / 1.9–3.5 | 2.6–4.8 / 2.6–4.9 |
| Nearby pair, step 96 | 1.2–2.2 / 1.2–2.0 | 1.5–2.8 / 1.5–2.5 | 2.1–3.8 / 2.1–3.5 |
| Single seed, fresh | 1.1–2.6 / 1.2–2.4 | 1.4–3.5 / 1.5–2.9 | 1.9–4.5 / 2.1–3.9 |
| Single seed, step 96 | 2.0–3.7 / 1.6–2.2 | 2.7–4.1 / 1.9–2.6 | 3.7–4.6 / 2.6–3.6 |

The pre-grown single seed’s paired chart update was 0.1–2.0 ms faster in the three runs. The other fields showed a mix of smaller gains, ties, and slower updates. The live lab uses one map and returns both arrays in the same Wasm promise.

A Chrome playback test held the actual 516-byte staging buffer mapped while growth advanced to step 82. Both charts stayed on step 64 during the hold and caught up together when the map was released. A second held mapping crossed a restart. The charts waited for the fresh step-0 pair and discarded the older sample. The test also checked the 256-byte attachment-only path and the transport chart on a 360 px viewport.

The Wasm build, 18 Rust tests, 11 Deno tests, native transport benchmarks on Vulkan and Direct3D 12, and all 15 Chrome solver benchmark combinations passed. Both earlier Chrome benchmarks, subgroup and copy order, verified their four workloads.

### Benchmarking fused profiles in Chrome

The `--fused-profiles` browser benchmark loads the WGSL used by the native benchmark and runs its tile and merge passes inside an instrumented live frame. The tile pass reuses the field loads for attachment and signed vertical transport. The merge writes 64 layer counts followed by 65 interface totals. The separate path fills the same 516-byte staging buffer with two copies. The fused path fills it with one copy. Both use the lab’s single map and paired chart update.

Each sample checks the live field binding, dispatch and copy sequence, and mapped range. All 64 layer counts matched the scalar reference exactly. The signed totals matched at all 65 interfaces within the benchmark tolerance, with a maximum absolute error of `2.478e-6` and exact zero at both walls. The attachment and transport labels matched the returned sample.

Chrome 158.0.8127.37 ran on an RTX 5070 Ti with Direct3D 12. Each configuration had three warm-ups and 21 timed samples per run, alternating between the two paths. Three sessions used Chrome’s developer timestamp setting. Three standard sessions measured the elapsed time from the frame call to the paired chart update. The GPU span starts at the first compute pass and ends at the second. The count clear and staging copies fall outside that interval. [Chrome timestamp precision](https://developer.chrome.com/docs/web-platform/webgpu/developer-features#disable_timestamp_queries_quantization)

An early fused run skipped the lab’s count clear and reported a zero duration for the tile pass. The recorded runs kept the lab’s existing clear before both paths and verified that each compute pass had a positive duration. The fused tile and merge pass medians ranged from 7.33–7.97 µs and 1.44–1.47 µs, respectively.

| 64³ field | GPU span, µs separate / fused | Map interval, ms separate / fused | Chart update, ms separate / fused |
| --- | ---: | ---: | ---: |
| Nearby pair, fresh | 11.68–11.94 / 9.06–9.22 | 1.40–1.80 / 1.30–1.90 | 2.50–3.40 / 2.60–3.40 |
| Nearby pair, step 96 | 11.52–12.13 / 8.99–9.15 | 1.50–2.70 / 1.40–2.30 | 2.50–4.00 / 2.60–3.80 |
| Single seed, fresh | 11.74–12.54 / 9.15–9.22 | 1.30–1.80 / 1.40–1.70 | 2.20–3.00 / 2.40–2.90 |
| Single seed, step 96 | 11.87–13.66 / 8.86–10.05 | 1.60–2.20 / 1.70–2.20 | 2.80–3.90 / 3.00–3.70 |

Each cell shows the range of run medians. The fused GPU span was 22–27% shorter in paired runs. Standard-browser chart medians ranged from 0.7 ms faster to 0.3 ms slower with fusion. The live lab continues to use the separate passes because the browser chart timings varied in both directions and the earlier native Direct3D 12 tests favored separate passes at 64³. [Native fused profile comparison](#sharing-field-loads-between-the-height-profiles)

All 11 Deno tests passed. Chrome verified all four fields in the subgroup, copy-order, and staging-map benchmarks, plus live chart playback, restart handling, and all 15 solver benchmark combinations.

### Showing the paired profile results in the lab

**Compare profile passes** opens the recorded benchmark from the transport chart. Its disclosure also opens directly beneath the viewer without WebGPU. The field selector switches between single-seed and nearby-pair halite at steps 0 and 96. Every selection shows the recorded compute span and chart update ranges on separate fixed scales, along with exact attachment counts, signed transport validation, and the largest absolute flow error for that field.

The stencil diagram marks the center and −Y neighbor. Attachment uses these cells as part of the seven-cell stencil, and the fused pass reuses them to calculate the lower face’s signed flow. The diagram sits beside the separate and fused dispatch sequences. Both paths use a single 516-byte staging map.

Chrome matched every displayed timing range and error against the six recorded reports. Keyboard navigation, the 360 px layout, and a direct link with WebGPU disabled passed. The original attachment reduction panel, the live paired staging readback and chart updates, and all 11 Deno tests also passed.

### Measuring paired profile scaling in Chrome

The fused-profile benchmark accepts `--grid=EDGE` when it opens the disposable browser lab. The selected edge determines the field and staging buffer sizes and is passed to the shaders through a view uniform. The benchmark seeds each layout, pauses growth at the target step, and copies the paused field for the scalar reference before collecting samples. It checks that every timed pass reads the same GPU field with zero growth steps, that its dispatch matches the grid, and that the attachment chart reports the correct number of voxels per layer.

The two paths each map `8 × edge + 4` bytes for the unsigned layer counts and signed interface totals. At 33³ and 65³, partial tiles at the X and Z boundaries contain unused lanes. The jump from 64³ to 65³ raises the per-layer dispatch from 64 to 99 tiles. At 96³ each tile is full, and the fused merge loops across 144 tile totals per layer with 64 lanes.

Chrome 158.0.8127.37 ran on the RTX 5070 Ti with Direct3D 12. Each grid had three GPU timestamp runs and three standard-browser chart latency runs. Each run alternated the two paths, with three warm-ups and 21 timed samples per path and field. Initial dissolved level was 0.64 and seed rotation was 18°. The table shows ranges of run medians. The GPU span covers both compute passes, and chart latency includes the staging map and both chart updates.

| Grid | Halite field | GPU span, µs separate / fused | Chart update, ms separate / fused | Max absolute flow error |
| --- | --- | ---: | ---: | ---: |
| 33³ | Nearby pair, step 0 | 6.69–6.85 / 4.96–5.02 | 2.80–4.00 / 2.50–3.10 | 8.905e-9 |
| 33³ | Nearby pair, step 96 | 6.66–7.94 / 4.96–5.63 | 2.50–3.10 / 2.40–3.10 | 2.843e-7 |
| 33³ | Single seed, step 0 | 6.75–7.01 / 4.99–5.38 | 2.00–3.30 / 2.10–3.40 | 5.434e-8 |
| 33³ | Single seed, step 96 | 7.10–10.27 / 4.86–5.09 | 2.70–3.30 / 2.70–3.70 | 2.078e-7 |
| 64³ | Nearby pair, step 0 | 11.26–12.00 / 9.09–9.15 | 2.50–3.30 / 2.50–3.30 | 5.239e-7 |
| 64³ | Nearby pair, step 96 | 11.46–12.10 / 8.99–9.25 | 2.00–3.30 / 2.10–4.60 | 2.478e-6 |
| 64³ | Single seed, step 0 | 11.49–12.42 / 8.90–9.15 | 1.90–2.80 / 1.80–2.60 | 6.045e-7 |
| 64³ | Single seed, step 96 | 12.80–16.96 / 10.78–13.09 | 2.90–4.70 / 2.90–3.50 | 8.502e-7 |
| 65³ | Nearby pair, step 0 | 14.34–14.72 / 12.10 | 2.50–3.40 / 2.40–3.20 | 4.011e-8 |
| 65³ | Nearby pair, step 96 | 14.21–14.43 / 12.10–12.19 | 2.20–3.60 / 1.80–3.30 | 3.373e-6 |
| 65³ | Single seed, step 0 | 14.27–14.50 / 11.94–12.35 | 2.00–3.70 / 2.00–3.00 | 3.053e-8 |
| 65³ | Single seed, step 96 | 14.82–17.73 / 12.10–15.36 | 2.00–4.30 / 1.90–4.20 | 1.243e-6 |
| 96³ | Nearby pair, step 0 | 24.74–25.15 / 21.70–21.76 | 2.50–2.90 / 2.30–2.50 | 8.685e-7 |
| 96³ | Nearby pair, step 96 | 25.15–25.25 / 21.79–21.89 | 2.00–3.10 / 1.80–3.20 | 2.237e-6 |
| 96³ | Single seed, step 0 | 24.93–32.54 / 22.14–35.36 | 1.90–3.50 / 1.90–3.00 | 1.238e-6 |
| 96³ | Single seed, step 96 | 24.83–32.96 / 21.79–27.78 | 2.20–3.10 / 2.20–3.10 | 1.586e-6 |

Fusion shortened the GPU span in 46 of 48 matched run and field comparisons. The median paired reduction was 28.2% at 33³, 22.3% at 64³, 15.6% at 65³, and 13.3% at 96³. The two slower measurements were a grown single seed at 64³ and a fresh single seed at 96³. Standard-browser chart medians ranged from 1.2 ms faster to 1.3 ms slower. Both WGSL paths matched every attachment layer count exactly and passed the scalar flow check at every interface. Both reflecting walls stayed at zero.

The Wasm build and all 11 Deno tests passed. Standard Chrome validated both profiles at the supported bounds of 12³ and 160³. The four existing browser benchmark modes validated at the default 64³, and the live staging, saved profile replay, and 15 solver benchmark combinations passed.

### Showing profile scaling in the lab

The paired profile benchmark now has independent grid and field controls. All 16 combinations use the values from the same Chrome scaling sweep, including the updated 64³ measurements. The GPU span uses a fixed 0–40 µs scale, and the chart update uses 0–5 ms, so the same bar length has the same meaning across fields and grid sizes. Each field shows the exact layer count validation, the number of flow interfaces checked, and the maximum absolute flow error.

The dispatch card shows X and Z workgroups per layer and the size of the packed staging map. Compare 64³ and 65³ to see the jump from 64 to 99 tiles per layer. The two rows of 32 lanes show where the corner tile falls inside the field. The 64³ and 96³ corner tiles use all 64 lanes. At 33³ and 65³, only one lane in the corner tile is inside the field.

Chrome verified the timings, validation, and dispatch geometry for all 16 combinations against the 24 scaling reports. Keyboard navigation, layouts down to 320 px, and the recorded panel with WebGPU disabled passed. The existing attachment reduction panel, live paired staging, and all 11 Deno tests also passed.

### Running the paired profile comparison on the current GPU

**Run profile benchmark** pauses the halite chamber and waits for pending frame, probe, and chart work. Rust reads the current field once to calculate the scalar reference. Both GPU paths bind that same field and use one packed staging buffer, with two copies after the separate passes and one copy after the fused merge. They alternate order across three warm-ups and 21 timed samples per path. The fused shaders compile before sampling, and every sample checks exact layer counts and signed interface totals, including zero flux at both reflecting walls.

The live result identifies the sampled step, grid, seed layout, and adapter. Its wall metric starts at submission and ends when the packed readback is available in Rust. When the browser provides ordered, positive timestamps for both passes in all samples, the panel also shows the span covering those passes. Timestamp resolution and scalar checks sit outside the wall clock interval. The recorded comparison uses its original chart-update metric and remains accessible with WebGPU disabled.

Standard Chrome showed submit-to-readback timings, and Chrome with detailed timestamps also showed both GPU spans. Browser instrumentation checked the two dispatches and one 516-byte map for every sample, including the warm-ups. A deliberately corrupted count suppressed the result, and a retry just after changing the seed layout measured the new step-0 field. Playback, the 360 px layout, the recorded-panel fallback, the existing paired chart checks, and all 15 solver benchmark combinations passed.

The Wasm build, all 11 Deno tests, and all four fields in the existing 65³ Chrome command passed. The installed Windows linkers blocked the native regression build before it could run the tests.

### Exporting a live paired profile run

**Download run JSON** saves a validated `pattern-engine-paired-profile-benchmark` version 1 file. The benchmark captures the step and the settings last applied to the field, including any reset pending when the run starts. The same record drives the results panel and the file. Changing the growth controls after a run leaves that record tied to its measured field. Starting a new run clears the download until both paths pass validation again.

The file records exact medians and sample ranges for submit-to-readback time in milliseconds and GPU compute span in microseconds. It also records the warm-up and sample counts, packed byte count, adapter name when exposed, WebGPU backend, and whether the device enabled timestamp queries. A missing adapter name or unavailable GPU span is stored as `null`. Validation records the exact layer and interface counts checked, both zero wall flows, and each path’s maximum absolute flow error.

Chrome checked actual downloads at 64³ with standard settings and 65³ with detailed timestamp settings. The files matched the values returned by Wasm, including absent spans in the standard run. A mobile download after a reset matched the original file byte for byte. A failed run disabled the download, and a retry exported the new seed settings. The Wasm build, all 13 Deno tests, and Chrome regressions for live validation, recorded scaling, solver export, and profile replay passed.

### Comparing saved paired profile runs

**Load saved run** opens the version 1 export in the paired profile panel. The parser checks the reported scalar validation, both implementation IDs, and finite, ordered timing ranges. It accepts a pair of GPU spans or a pair of explicit nulls. A malformed file leaves the previous saved run in place. **Clear comparison** removes the imported baseline.

The comparison matches the grid, seed layout, step, dissolved level, rotation, timing scopes, sample counts, packed bytes, and runtime. It identifies field differences by name. Each path shows the saved median, local median, and signed local-minus-saved change. Submit-to-readback deltas use milliseconds, GPU deltas use microseconds when both runs have usable spans, and both are calculated before rounding for display. Adapter labels remain visible for cross-device comparisons.

Chrome compared a saved 65³ run with fresh timings in standard and detailed timestamp sessions. The browser checks covered missing timestamps, invalid validation records, field and protocol mismatches, clearing during a pending file read, and loading a file with WebGPU disabled. The 360 px layout, existing solver comparison, paired profile export, recorded scaling panel, and all 17 Deno tests passed.

### Restoring a saved halite workload

**Restore saved field** applies the saved halite seed layout, dissolved level, and rotation to the live chamber. The action is available on a matching grid with live WebGPU and seed settings that the controls can represent exactly. It resets from the seed, advances to the saved step, and leaves the chamber paused. The imported baseline and any completed measurements retain their own settings until the next benchmark.

The restore uses the live growth kernel in compute-only submissions of up to 24 steps. Each batch waits for GPU completion and checks validation before its steps count toward progress. Batches run while the viewer is offscreen. A final smaller batch reaches odd or uneven targets exactly, and a step-0 restore submits no growth. Cancellation leaves the last confirmed step intact. If a batch fails after submission, the next frame or benchmark reseeds the field.

On the RTX 5070 Ti in Chrome, a restored 65³ field at step 257 produced the same SHA-256 digest of its voxel bytes as a separately seeded live run advanced through 128, 128, and 1 steps. Chrome also verified a restore from calcite, step zero before the first render, grid and slider mismatches, cancellation before reseeding and after a batch, failed-batch reseeding, device loss, and the 360 px layout. The Wasm build, all 17 Deno tests, saved comparison and export, live paired staging, profile replay, and all 15 solver benchmark combinations passed.

### Fingerprinting the sampled halite field

The live benchmark hashes the voxel data already copied from the GPU for scalar validation. The digest covers interleaved dissolved and solid values as little-endian 32-bit floats, with X varying fastest, then Y, then Z. The browser computes SHA-256 after the timed work. The digest adds no GPU dispatch or readback.

The results panel shows the fingerprint and the version 1 export stores it as `field_sha256`, a 64-character lowercase hexadecimal string. An unavailable digest is recorded as `null`, and older exports can omit the field. A comparison with matching seed settings and timing protocol still shows both timing paths. It reports sampled bytes as matching, different, or unavailable separately.

Chrome matched the displayed and exported fingerprint against a separate SHA-256 calculation of the raw 65³ GPU readback. Restoring the same seed reproduced the fingerprint. Advancing the GPU field in the test while keeping the report recipe fixed produced a different fingerprint and the comparison flagged it. The test also confirmed one volume read, hashing after the last profile sample, compatibility with old exports, and a null fingerprint when Web Crypto rejected the digest. The Wasm build, all 18 Deno tests, and the existing Chrome export, comparison, restoration, and live validation checks passed.

### Measuring matched fields for the portfolio case study

The local case-study page pairs a rendered 65³ halite field with compute and readback charts, a 32 × 2 corner tile diagram, and downloadable reports. The archive includes four setup runs used as restore recipes and 40 measured repeats. Each grid used two nearby halite seeds, a 0.64 dissolved level, an 18° rotation, and 96 growth steps. Every repeat restored the saved recipe, passed exact layer count and scalar signed-flow checks, and reproduced the saved SHA-256 of the voxel bytes. [Case study](../crystal-web/paired-profile-study.html) · [Report archive](../crystal-web/paired-profile-study-data.json)

Runs used headless Chrome 158.0.8127.37 on Windows and a GeForce RTX 5070 Ti. Each grid had five runs in standard Chrome and five runs with `--enable-webgpu-developer-features`. The compute chart uses the detailed sessions and the readback chart uses the standard sessions. Each path had three warm-ups and 21 timed samples per run. The ranges below are over the five run medians. The archive preserves the original within-run sample ranges and the collection order.

| Grid | Separate GPU span (µs) | Fused GPU span (µs) | Separate readback (ms) | Fused readback (ms) |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 6.336 [6.208–6.656] | 5.088 [4.896–6.944] | 3.0 [3.0–3.1] | 3.0 [3.0–3.0] |
| 64³ | 13.120 [12.160–13.184] | 9.120 [9.088–9.600] | 3.0 [3.0–3.1] | 3.0 [2.9–3.0] |
| 65³ | 15.040 [12.416–17.696] | 12.064 [12.000–12.352] | 3.0 [2.9–3.0] | 3.0 [2.5–3.0] |
| 96³ | 24.160 [23.744–24.384] | 22.112 [21.696–22.208] | 3.0 [2.9–3.1] | 3.0 [2.9–3.1] |

At 64³, the median paired GPU reduction was 30.5%, with 22.9–31.1% across repeats. Fusion shortened the compute median in 19 of 20 detailed runs. The grid edge increase from 64 to 65 grows the dispatch from 64 to 99 tiles per layer, while in-bounds lane share drops to 66.7%. The fused median rises 32.3%, and the packed readback grows from 516 to 524 bytes. Standard Chrome reported 3.0 ms as the median of run medians for both paths at every grid size. These measurements cover two profiling passes on one adapter and browser. The readback interval includes submission, compute, copies, and mapping.

To repeat the case on the default 64³ live grid, download its saved run from the case study. In the lab choose **Load saved run**, **Restore saved field**, and **Run profile benchmark**. Confirm that the comparison reports matching sampled voxel bytes. For custom grids, use the local dev harness hook `globalThis.profileBenchmarkGridEdge` before app startup, as the existing Chrome runner does with `Page.addScriptToEvaluateOnNewDocument`. Use the saved run for that edge and record which Chrome timing mode you measured. [Chrome benchmark runner](../benchmark-attachment-browser.js)

The local preview verified chart values against the archive, layout at 1280, 768, 360, and 320 px, keyboard access to the saved runs, and both JSON download formats. The links between the lab and case study worked with WebGPU disabled. All 18 Deno tests passed.

### Repeating the study on integrated Radeon graphics

Windows exposed an RDNA 2 Radeon integrated GPU on the Ryzen 7 9800X3D. The isolated Chrome session selected it through the DXGI adapter LUID using `--use-angle=d3d11` and `--use-adapter-luid=HIGH,LOW`. The live WebGPU adapter reported Direct3D 12 and AMD driver `32.0.21042.62`. The ANGLE flag selects the GL path used to pick the browser GPU. The adapter LUID is local to Windows and should be read again when repeating the experiment. [Chromium adapter selection](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/ui/gl/gl_display.cc) · [Radeon archive](../crystal-web/paired-profile-study-radeon.json)

Chrome 158.0.8127.37 restored the GeForce recipes before each Radeon repeat. All 40 Radeon runs passed scalar validation. Each grid had a stable Radeon fingerprint across five detailed timestamp runs and five standard runs. As in the GeForce study, the timing table shows the median and low-to-high range of the five run medians for each mode.

| Grid | Separate GPU span (µs) | Fused GPU span (µs) | Separate readback (ms) | Fused readback (ms) |
| --- | ---: | ---: | ---: | ---: |
| 33³ | 202.36 [202.32–207.76] | 183.04 [179.96–186.12] | 3.0 [3.0–3.2] | 3.0 [3.0–3.1] |
| 64³ | 783.48 [762.44–793.52] | 585.00 [582.84–599.44] | 3.0 [3.0–3.1] | 3.1 [3.0–3.5] |
| 65³ | 954.18 [693.36–1001.60] | 770.80 [662.35–797.49] | 3.1 [3.0–3.9] | 3.0 [3.0–3.8] |
| 96³ | 2010.64 [1845.66–2163.82] | 1458.58 [1434.89–1585.35] | 4.0 [4.0–4.9] | 3.9 [3.1–4.2] |

The fused compute median was shorter in every detailed Radeon run. The median paired reduction ranged from 9.6% at 33³ to 24.7% at 64³. From 64³ to 65³ the fused span increased 31.8%, close to the 32.3% increase on the GeForce. The widest Radeon compute range was on the 65³ separate path. At 96³, the Radeon profiles took 2.01 ms and 1.46 ms on the GPU, with submit-to-readback medians of 4.0 ms and 3.9 ms in standard Chrome. Readback ranges overlapped at every grid size.

The adapters produced different SHA-256 fingerprints at all four sizes. Separate diagnostic runs captured the interleaved little-endian `f32` voxel data for each restored field. All eight diagnostic hashes matched their timing series. We compared the absolute difference in each channel at each voxel, and computed RMS over the full volume. The Radeon archive contains both fingerprints, changed-value counts, maxima, and RMS differences.

| Grid | Largest dissolved difference | Largest solid difference |
| --- | ---: | ---: |
| 33³ | 1.34 × 10⁻⁶ | 3.49 × 10⁻⁶ |
| 64³ | 1.70 × 10⁻⁶ | 4.11 × 10⁻⁶ |
| 65³ | 2.01 × 10⁻⁶ | 1.23 × 10⁻⁵ |
| 96³ | 1.91 × 10⁻⁶ | 2.82 × 10⁻⁵ |

Each timing pair profiled a byte-identical field on its own adapter. The cross-adapter timings come from the same growth recipes with the voxel differences above. The case study adds an adapter selector, the field difference table, and downloads for both series. Each adapter view has zero-based timing axes sized to its measured ranges. [Case study](../crystal-web/paired-profile-study.html)

Chrome verified both sets of chart values, the voxel table, keyboard selection, both archives, and an individual Radeon report download with WebGPU disabled. The page fit the 1280, 768, 360, and 320 px layouts. All 18 Deno tests passed.

### Timing the queue and packed readback

The new Chrome runner uses the lab’s paired-profile benchmark and the saved fingerprint for each adapter. It records the direct schedule from queue submission through access to the mapped staging range. In the deferred schedule, it calls `onSubmittedWorkDone()` before requesting the map, records when the callback arrives, and then measures access to the mapped range. WebGPU orders a completion callback after maps that were already requested on the queue, so the deferred schedule gives the queue and map distinct observation points. The queue interval includes GPU work, staging copies, and delivery of the browser callback. [Benchmark runner](../benchmark-profile-breakdown.js) · [WebGPU promise ordering](https://www.w3.org/TR/webgpu/#promise-ordering)

Each adapter and grid used five runs with each map schedule in standard headless Chrome 158.0.8127.37. The first schedule alternated each repeat. Each run restored its saved step-96 field, reproduced the fingerprint, and passed scalar validation in all 21 timed samples per path after three warm-ups. Each sample copied to one `8 × edge + 4`-byte staging buffer and mapped it once. The 3,360 retained samples record the JavaScript timings and each run’s Wasm median. The largest difference between the JavaScript and Wasm total medians was 0.2 ms. [Sample archive](../crystal-web/paired-profile-breakdown-data.json)

Values below are medians of five run medians in milliseconds, with separate and fused passes shown in that order. Each column has its own median, including the measured deferred total.

| Adapter | Grid | Direct total | Queue callback | Map after callback | Deferred total |
| --- | --- | ---: | ---: | ---: | ---: |
| GeForce | 33³ | 2.9 / 3.0 | 3.0 / 3.0 | 0.1 / 0.1 | 3.1 / 3.1 |
| GeForce | 64³ | 2.9 / 2.6 | 2.9 / 2.9 | 0.2 / 0.2 | 3.0 / 3.0 |
| GeForce | 65³ | 2.9 / 2.9 | 2.9 / 2.9 | 0.2 / 0.2 | 3.1 / 3.1 |
| GeForce | 96³ | 3.0 / 3.0 | 3.0 / 3.0 | 0.1 / 0.1 | 3.2 / 3.1 |
| Radeon | 33³ | 3.1 / 3.0 | 3.0 / 3.0 | 0.2 / 0.1 | 3.2 / 3.2 |
| Radeon | 64³ | 3.0 / 3.0 | 3.0 / 3.0 | 0.1 / 0.1 | 3.2 / 3.1 |
| Radeon | 65³ | 3.0 / 3.0 | 3.0 / 3.0 | 0.1 / 0.1 | 3.1 / 3.2 |
| Radeon | 96³ | 4.5 / 3.9 | 4.0 / 3.8 | 0.2 / 0.2 | 4.4 / 3.9 |

The deferred queue callback accounted for most of the elapsed time in every case. At 96³ on Radeon, immediate readback medians were 4.5 ms for separate passes and 3.9 ms for fusion. The run-median ranges overlapped at 4.0–4.8 ms and 3.1–4.3 ms. The 64³ GeForce run medians also varied widely, from 0.9 to 3.4 ms for separate passes and 0.5 to 2.7 ms for fusion. A control submission with the same completion and map schedule can help estimate the browser’s timing floor.

Chrome verified the readback tables for both adapters, keyboard selection, the sample archive download, and the existing charts and lab link with WebGPU disabled. The page fit desktop and mobile widths down to 320 px. The original Chrome fused-profile runner passed at 65³ with standard timing settings, and all 18 Deno tests passed.

### Measuring empty and copy-only submissions

The readback runner’s `--controls` option compares three controls with the full profile paths in the same Chrome session. All five use the lab’s device, queue, and staging size for that grid. Each sample submits one command buffer. The empty submission maps a prefilled staging buffer. The one-copy control copies a packed source buffer. The two-copy control uses separate sources sized like the layer counts and interface totals and copies both into their usual ranges of the packed buffer.

The new runs used the same four saved workloads on each GPU with standard headless Chrome 158.0.8127.37. The runner alternated which mapping schedule ran first and whether the controls ran before or after profiling. It rotated the three controls within each sample round. Both copy controls alternated their byte patterns so a stale buffer would fail validation, and the two-copy control used a distinct pattern for each range. All controls verified every mapped byte. The full profile runs reproduced their saved field fingerprints and passed their scalar checks. [Runner](../benchmark-profile-breakdown.js) · [Archive of 8,400 timed samples](../crystal-web/paired-profile-completion-data.json)

Submission-to-mapped-access times below are in milliseconds, using immediate mapping and the median of five run medians.

| Adapter | Grid | Empty | One staging copy | Two staging copies | Separate passes | Fused tile + merge |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| GeForce | 33³ | 0.2 | 2.9 | 3.0 | 3.0 | 3.0 |
| GeForce | 64³ | 0.2 | 2.9 | 2.9 | 3.0 | 3.0 |
| GeForce | 65³ | 0.2 | 2.8 | 3.0 | 3.0 | 3.0 |
| GeForce | 96³ | 0.2 | 2.9 | 3.0 | 3.0 | 3.0 |
| Radeon | 33³ | 0.2 | 2.9 | 3.0 | 3.0 | 3.0 |
| Radeon | 64³ | 0.2 | 3.0 | 3.0 | 3.0 | 3.1 |
| Radeon | 65³ | 0.2 | 3.0 | 3.0 | 3.0 | 3.0 |
| Radeon | 96³ | 0.2 | 2.9 | 3.0 | 4.6 | 3.9 |

In the deferred schedule, the empty queue callback arrived in a median of 0.1–0.2 ms. Copy-only callbacks took 2.7–2.9 ms, and mapping afterward took 0.1 ms. These intervals include browser queue and callback scheduling. Two copies tracked one copy closely at the 268–772-byte staging sizes. At 96³ on Radeon, the separate and fused profiles had immediate run-median ranges of 4.5–4.9 ms and 3.7–4.0 ms in this batch. The copy-only baseline stayed near 3 ms on that grid. [Control chart and queue phases](../crystal-web/paired-profile-study.html#completion)

Chrome verified the control charts for both adapters, keyboard selection of the adapter and grid, the deferred timing table, and the complete sample download with WebGPU disabled. The page fit desktop and mobile layouts down to 320 px. The original two-path output and the new three-control output passed browser checks. All 18 Deno tests passed.

### Drawing the profile chart on the GPU

**Compare chart paths** in the paired-profile benchmark pauses the halite field and draws the same normalized attachment and signed-flow bars in two canvases. The readback path uses the existing two profile dispatches, two copies into one staging buffer, one map, and a Canvas2D draw. The GPU-resident path uses the same two profile dispatches, then reduces both profile peaks in one 64-lane workgroup. One instanced draw reads the count and flow storage buffers directly and emits a rectangle per layer or interface. Both charts scale the attachment counts and signed flow independently to their observed peaks. [Chart shader](../src/shaders/profile_chart.wgsl) · [Live comparison](../crystal-web/index.html#resident-chart)

The comparison alternates paths over three warm-ups and 21 measured updates per path. Each update starts in an animation frame callback. Chart readiness ends after Canvas2D issues its draw or the GPU queue reports completion. The second clock stops at the first following animation frame callback, which tracks the browser’s frame cadence. The comparison excludes a new growth step, the chamber’s ray marcher, and first-use chart setup. [HTML animation frames](https://html.spec.whatwg.org/multipage/imagebitmap-and-animations.html#animation-frames)

Three runs per adapter and grid restored the nearby halite seeds at step 96, with 0.64 initial dissolved level and 18° rotation. Both adapters used standard headless Chrome 158.0.8127.37 at 787 × 242 chart pixels. The table shows medians of the three run medians in milliseconds. Brackets show the range of run medians for chart readiness. [Archive of 504 timed updates](../crystal-web/profile-chart-study-data.json)

| Adapter | Grid | Packed chart ready | GPU chart ready | Following callback, packed / GPU |
| --- | --- | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 64³ | 3.6 [2.3–3.9] | 1.7 [1.5–2.2] | 16.7 / 16.6 |
| GeForce RTX 5070 Ti | 96³ | 3.8 [3.7–3.9] | 1.7 [1.6–1.7] | 16.7 / 16.6 |
| Integrated Radeon | 64³ | 4.2 [3.8–4.3] | 4.6 [4.3–4.6] | 16.7 / 16.6 |
| Integrated Radeon | 96³ | 6.0 [5.9–6.2] | 6.3 [6.0–6.3] | 16.7 / 16.6 |

The GPU chart cut the GeForce readiness median by 2.1 ms at 96³. The Radeon readiness medians were 0.3–0.4 ms longer with the GPU chart. The following callback stayed near one frame interval for both paths. The chart renderer and the adapter’s scheduling are both part of these end-to-end comparisons.

Separate Chrome verification runs traced 24 direct renders without staging copies or maps and 24 packed updates with two copies and one map each per workload. Comparing screenshots from the two canvases found at most one pixel of bar-height difference at the sample centers for attachment and both flow directions. Switching chart renderers retained the rendered image, and a subsequent paired profile benchmark reproduced the saved fingerprint on every workload. [Rendered chart and timing comparison](../crystal-web/paired-profile-study.html#resident-render)

The live comparison fit the 360 px layout and rendered after resizing. The case-study chart, sample download, and link to the live comparison worked with WebGPU disabled at desktop and mobile widths down to 320 px. The release Wasm build, all 18 Deno tests, and the original Chrome staging-map validation passed.

### Comparing live profile charts during growth

The Halite **Attachment** cutaway now offers **Interactive**, **Live packed readback**, and **Live GPU-resident** in its chart selector. The two live renderers share the same normalized bars, two layer-profile compute passes, and 250 ms sampling interval. The resident option adds the chart draw to the same command encoder as the growth and cutaway frame, then presents both canvases. The packed option maps one staging buffer and draws the bars in Canvas2D. The layer interaction and pinned counts are available in **Interactive** mode. Switching chart paths discards a pending display result from the other path. Pausing refreshes the chart at the final step. [Live profiles](../crystal-web/index.html#lab)

The Chrome playback runner restores the saved 64³ or 96³ recipe for every six-second window. The saved workloads use nearby halite seeds, 0.64 initial dissolved level, 18° rotation, and step 96. The order of the renderer pair alternates between repeats. Each renderer starts with an already populated chart at the restored step. The runner changes the slice 30 times per window and records the queue completion of the first cutaway frame using each requested slice. It counts chart updates when their sampled step appears below the chart. The measurement covers input through GPU completion of the cutaway frame. [Playback runner](../benchmark-live-profile-chart.js)

Each adapter and grid used three windows per path in standard headless Chrome 158.0.8127.37 with a 1280 × 1024 viewport and an 815 × 242 chart. All 720 slice inputs reached a completed cutaway frame. Values below show packed readback followed by GPU-resident. Chart updates and growth rates are medians of the three windows. The cutaway column shows the median of the per-window 95th percentiles, with the range of those percentiles in brackets. [Playback telemetry](../crystal-web/live-profile-playback-data.json)

| Adapter | Grid | Chart updates/s | Growth steps/s | Cutaway p95 (ms) |
| --- | --- | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 64³ | 3.50 / 3.50 | 39.99 / 39.98 | 21.9 [20.1–24.6] / 20.5 [20.0–22.6] |
| GeForce RTX 5070 Ti | 96³ | 3.67 / 3.67 | 40.00 / 40.00 | 19.4 [18.9–19.6] / 19.3 [19.2–22.8] |
| Integrated Radeon | 64³ | 3.67 / 3.67 | 40.00 / 40.00 | 23.8 [23.6–23.8] / 24.0 [23.3–24.2] |
| Integrated Radeon | 96³ | 3.67 / 3.67 | 40.00 / 40.00 | 27.0 [26.3–28.1] / 28.6 [28.0–29.3] |

Both paths reached about 40 growth steps per second and similar chart update rates at the current sampling interval. The cutaway p95 ranges overlapped for all four cases. On the 96³ Radeon workload, the cutaway median moved from 20.1 to 19.5 ms, and its p95 moved from 27.0 to 28.6 ms. The live benchmark measures the shared growth and cutaway workload as well as completion of the chart work. [Case-study playback results](../crystal-web/paired-profile-study.html#profile-playback)

Live Chrome tests on both GPUs checked the packed copies and map, the resident draw in the frame submission, movement of the slice, and the final step after pausing. The live chart fit a 360 px viewport. The case-study table and archive worked down to 320 px with WebGPU disabled. The release WebAssembly build, all 18 Deno tests, the legacy staging-map benchmark, and the paused chart comparison passed.

### Varying the live chart sample interval

The two live chart modes now offer 125, 250, and 500 ms sample intervals. A change recalculates the next chart deadline from the last requested sample. The 250 ms setting remains the default. Changing the interval while paused keeps the displayed sample.

The playback runner accepts `--interval=125|250|500` for a single interval and `--sweep-intervals` for all three. Across six-second windows, it rotates the interval order between repeats and alternates which renderer goes first. Each window begins with a fully drawn chart on the saved 96³ halite field at step 96. The viewport and scripted sequence of 30 slice inputs are the same as in the earlier playback experiment. Each input record also marks whether its completed frame included a chart sample. [Playback runner](../benchmark-live-profile-chart.js) · [Statistics](../live-profile-metrics.js)

The sweep ran three windows per interval and renderer on each GPU, for 36 windows and 1,080 slice inputs. Values show packed readback followed by GPU-resident. Update rates are medians of the windows. Cutaway latency uses the nearest-rank 95th percentile of completed inputs per window. The table reports the median and range of those window percentiles. [Interval comparison](../crystal-web/paired-profile-study.html#profile-intervals) · [Recorded samples](../crystal-web/live-profile-interval-data.json)

| Adapter | Interval | Updates/s | Cutaway p95 (ms) | Completed inputs |
| --- | ---: | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 125 ms | 6.67 / 6.67 | 20.2 [19.7–22.0] / 20.8 [19.8–22.2] | 90 / 90 |
| GeForce RTX 5070 Ti | 250 ms | 3.50 / 3.67 | 20.8 [20.6–21.2] / 20.0 [19.3–22.4] | 90 / 90 |
| GeForce RTX 5070 Ti | 500 ms | 1.83 / 1.83 | 22.2 [19.4–23.3] / 19.1 [18.5–21.9] | 90 / 90 |
| Integrated Radeon | 125 ms | 6.67 / 6.67 | 27.8 [26.0–32.5] / 26.1 [24.5–27.2] | 90 / 90 |
| Integrated Radeon | 250 ms | 3.67 / 3.67 | 26.5 [24.9–27.9] / 25.0 [24.4–28.8] | 90 / 90 |
| Integrated Radeon | 500 ms | 1.83 / 1.83 | 27.4 [27.4–151.0] / 26.0 [25.6–27.2] | 81 / 90 |

Median growth was about 40 steps/s at each interval on both renderers. At 125 ms, both rendered about 40 charts per six-second window. The scheduler samples on eligible growth frames. The 125 ms setting completed 6.67 updates/s against its nominal rate of eight per second.

The third Radeon packed-readback window at 500 ms completed eight charts and about 23.65 growth steps/s. Its longest gap between completed frames was 1.72 s, and nine slice inputs had no matching completed frame. Slice inputs continued during that gap. The frame clock includes queue work and delivery of the completion callback.

The separate Radeon 500 ms repeat added three windows per renderer. All 180 slice inputs completed, and the largest gap between completed frames was 70 ms. Its cutaway p95 medians were 31.3 ms for packed readback and 27.9 ms for GPU-resident, with ranges of 27.6–37.8 ms and 25.8–29.4 ms. The download contains both batches, including the original stalled window.

Chrome verified interval changes during playback on both renderers, keyboard selection, the paused chart, and the transition back to the interactive chart. The live controls fit a 360 px viewport. The case-study charts and complete archive worked at desktop and mobile widths down to 320 px with WebGPU disabled. The default runner still measured both renderers at 250 ms, and all 20 Deno tests passed.

### Batching growth during chart playback

**Steps per submission** in the Halite chamber sets the playback batch to two, four, or eight steps. The control applies to the next eligible growth submission, using the same 40 ms scheduling threshold. The two-step option is the default. Changing the control during pause keeps the current growth step.

The Chrome runner accepts `--batch=2|4|8` and `--sweep-batches`. The growth-batch sweep holds the chart interval at 250 ms. Each six-second window begins with the chart populated on the restored 96³ halite field at step 96, using nearby seeds, a 0.64 initial dissolved level, and an 18° rotation. The runner alternates renderer order and rotates the batch order across repeats. It sends the same 30 slice inputs in each window. [Playback runner](../benchmark-live-profile-chart.js)

The report counts completed simulation steps and completed growth submissions per second. Cutaway latency is measured from each slice input to the first completed frame using the requested slice. Larger batches advance the field further in the same wall-clock window. The timings therefore include the changing halite field and the frame work under each setting.

Each adapter ran three windows per batch size and renderer, for 36 windows in standard headless Chrome 158.0.8127.37. All 1,080 slice inputs reached a completed frame. Values show packed readback followed by GPU-resident. Throughput is the median across windows. The latency column gives the median and range of the window p95 values. [Growth-batch charts](../crystal-web/paired-profile-study.html#growth-batches) · [Playback telemetry](../crystal-web/live-profile-batch-data.json)

| Adapter | Steps per submission | Growth steps/s | Cutaway p95 (ms) |
| --- | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 2 | 40.00 / 40.00 | 20.6 [19.6–21.8] / 20.4 [19.4–21.5] |
| GeForce RTX 5070 Ti | 4 | 79.98 / 80.00 | 21.5 [20.5–22.3] / 20.2 [20.1–21.3] |
| GeForce RTX 5070 Ti | 8 | 159.99 / 159.99 | 19.6 [19.1–22.0] / 19.1 [19.0–20.8] |
| Integrated Radeon | 2 | 39.99 / 40.00 | 26.9 [26.8–26.9] / 28.0 [28.0–29.4] |
| Integrated Radeon | 4 | 80.00 / 80.00 | 30.9 [29.5–31.2] / 29.9 [29.3–30.1] |
| Integrated Radeon | 8 | 159.95 / 159.90 | 38.9 [37.6–39.0] / 39.5 [38.4–40.0] |

Growth submission medians stayed near 20/s, and chart medians stayed near 3.7 updates/s. The larger batches advanced more simulation steps in each completed submission. The GeForce cutaway ranges overlapped between the two-step and eight-step cases. On Radeon they separated, with an increase of about 12 ms in p95 for packed readback and 11.5 ms for the resident chart.

All three batch sizes produced identical voxel bytes within each adapter at step 144. The SHA-256 fingerprint began with `37996355acf1` on the GeForce and `009dae3bd8cf` on Radeon. Chrome verified changing the batch during playback, holding the paused field, keyboard controls, and 360 px lab layout. The case-study charts and downloads worked down to 320 px with WebGPU disabled. The existing interval command still used the two-step default, and all 21 Deno tests passed.

### Scaling playback to larger grids

The 128³ and 160³ grids have 2.10 million and 4.10 million voxels, up from 0.88 million at 96³. The benchmark repeats the two-, four-, and eight-step playback sweep on the GeForce RTX 5070 Ti and integrated Radeon. Each window restores the nearby halite seeds at step 96 with a 0.64 initial dissolved level and 18° rotation. The chart interval stays at 250 ms. Both renderers run three six-second windows per grid, adapter, and batch size in standard headless Chrome 158.0.8127.37. The runner sends the same 30 slice inputs in each window. [Grid comparison](../crystal-web/paired-profile-study.html#large-grids) · [Larger-grid telemetry](../crystal-web/live-profile-grid-data.json) · [96³ baseline](../crystal-web/live-profile-batch-data.json)

All 2,160 slice inputs across 72 larger-grid windows reached a matching completed frame. Values below give the median across windows for packed readback followed by GPU-resident rendering. Cutaway p95 is computed within each window.

| Adapter and grid | Batch steps | Growth submissions/s | Growth steps/s | Cutaway p95 (ms) |
| --- | ---: | ---: | ---: | ---: |
| GeForce · 128³ | 2 | 20.00 / 20.00 | 40.0 / 40.0 | 20.7 / 21.6 |
| GeForce · 128³ | 4 | 20.00 / 20.00 | 80.0 / 80.0 | 19.8 / 20.7 |
| GeForce · 128³ | 8 | 20.00 / 20.00 | 160.0 / 160.0 | 22.4 / 20.5 |
| GeForce · 160³ | 2 | 20.00 / 20.00 | 40.0 / 40.0 | 19.9 / 21.4 |
| GeForce · 160³ | 4 | 20.00 / 20.00 | 80.0 / 80.0 | 20.7 / 21.5 |
| GeForce · 160³ | 8 | 19.99 / 20.00 | 160.0 / 160.0 | 22.8 / 22.4 |
| Radeon · 128³ | 2 | 19.99 / 20.00 | 40.0 / 40.0 | 41.2 / 37.7 |
| Radeon · 128³ | 4 | 20.00 / 20.00 | 80.0 / 80.0 | 39.4 / 40.0 |
| Radeon · 128³ | 8 | 19.83 / 19.83 | 158.6 / 158.6 | 85.6 / 86.5 |
| Radeon · 160³ | 2 | 19.99 / 19.99 | 40.0 / 40.0 | 43.0 / 43.4 |
| Radeon · 160³ | 4 | 19.50 / 19.46 | 78.0 / 77.8 | 88.0 / 87.8 |
| Radeon · 160³ | 8 | 12.16 / 12.33 | 97.3 / 98.7 | 149.5 / 147.4 |

The GeForce sustained about 20 completed submissions/s through 160³ for every batch size. On Radeon at 128³, eight-step cutaway p95 more than doubled from the 96³ baseline while submissions stayed near 19.8/s. At 160³, moving from four to eight steps brought only 25–27% more growth steps/s, while cutaway p95 rose from about 88 ms to 147–150 ms. Chart updates fell from about 3.67/s to 3.50/s with packed readback and 3.33/s with the resident chart. Both renderers showed the slowdown.

The larger-grid archive includes four exported recipes with their field fingerprints, validation, and seed settings. To replay the 160³ GeForce workload, extract its recipe from the archive and pass `saved-run.json` to `benchmark-live-profile-chart.js` with `--sweep-batches`. Use the adapter and Chrome arguments appropriate to the replay machine. [Runner command](../README.md#compare-chart-renderers)

```sh
deno eval "const { cases } = JSON.parse(await Deno.readTextFile('crystal-web/live-profile-grid-data.json')); const row = cases.find(c => c.id === 'geforce' && c.starting_workload.grid_edge === 160); await Deno.writeTextFile('saved-run.json', JSON.stringify(row.saved_run, null, 2))"
```

All four restored fields reproduced their SHA-256 fingerprints on their original adapters. Chrome verified both chart controls by keyboard, matched the chart values to the archives, and loaded the comparison at widths down to 320 px with WebGPU disabled. All 21 Deno tests passed.

### Timing the work inside playback frames

The `--frame-timings` option puts timestamp queries at the start and end of the existing WebGPU passes from the lab’s playback frame. The disposable Chrome session enables WebGPU developer features for timestamp precision. It resolves and maps the queries after each six-second window. The normal playback command and the lab keep their existing scheduling. [WebGPU timestamp queries](https://www.w3.org/TR/webgpu/#timestamp-query) · [Chrome timestamp precision](https://developer.chrome.com/docs/web-platform/webgpu/developer-features#disable_timestamp_queries_quantization)

The Radeon trace restores the 160³ step-96 nearby Halite field before each window. It measures the two-, four-, and eight-step batches with the 250 ms chart interval under both renderers. The 18 instrumented windows captured 2,068 completed frames, 5,123 GPU pass durations, and all 540 slice inputs. Each value below is a median of three window medians. The GPU columns use frames with chart samples. The last two columns time the start of the frame call through its completion callback. [Interactive breakdown](../crystal-web/paired-profile-study.html#playback-phases) · [Raw samples, recipe, and control](../crystal-web/live-profile-phase-data.json)

| Renderer | Steps | Growth GPU (ms) | Cutaway GPU (ms) | Profile GPU (ms) | Chart GPU (ms) | Growth frame (ms) | Growth + chart frame (ms) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Packed readback | 2 | 14.13 | 5.83 | 5.25 | — | 21.2 | 29.0 |
| Packed readback | 4 | 28.13 | 5.92 | 6.03 | — | 35.3 | 45.3 |
| Packed readback | 8 | 57.56 | 4.78 | 6.64 | — | 64.5 | 75.0 |
| GPU-resident | 2 | 14.42 | 3.53 | 8.18 | 0.02 | 21.8 | 31.0 |
| GPU-resident | 4 | 27.97 | 3.25 | 8.66 | 0.02 | 35.1 | 45.2 |
| GPU-resident | 8 | 56.84 | 2.62 | 9.34 | 0.02 | 64.6 | 74.9 |

The eight-step growth pass took roughly four times as long as the two-step pass. Profile compute covers the attachment-count and dissolved-flow passes. The resident chart column covers peak reduction and drawing. The packed path separately recorded 191 completed readbacks. Its eight-step median of 74.4 ms ran from the read request to the mapped data promise and overlapped the frame. The GPU pass times and frame completion times measure different intervals.

At two and four steps, some slice inputs drew frames with no growth or chart work. Their median completion took 5.3–5.9 ms. With eight steps, every completed frame advanced growth. Across the six eight-step windows, the input at each window’s p95 waited 57–84 ms for the matching frame to begin. The previous frame accounted for 41–69 ms of that wait, and the matching frame then took 65–80 ms to complete.

A separate standard Chrome control replayed the eight-step setting in three windows per renderer. Its cutaway p95 medians were 144.7 ms for packed readback and 149.2 ms for GPU-resident. The instrumented sweep measured 147.0 ms and 143.3 ms, respectively.

Chrome verified the case-study charts against the archive in all six settings. Both controls worked by keyboard, and the charts and downloads loaded down to 320 px with WebGPU disabled. All 22 Deno tests passed.

### Adapting Halite growth batches

The Halite control adds **Adaptive** alongside the fixed two-, four-, and eight-step choices. Adaptive starts at two steps and keeps separate histories for ordinary frames and frames that update a profile chart. It measures each growth frame from the start of the lab call through its completion callback. Three consecutive frames at or below 24 ms double the batch, up to eight steps. A frame above 40 ms halves it, down to two steps, and defers another promotion attempt for 24 growth frames in that history. Restoring the field or changing the view, chart renderer, or batch setting clears the timing history.

When a slice changes and the expected frame time exceeds 18 ms, the lab can redraw the slice before submitting more growth and chart work. A redraw can defer at most one eligible growth submission before growth resumes. The fixed two-step setting remains the initial control value.

The comparison restored a 160³ Halite field with nearby seeds, 0.64 initial dissolved level, and 18° rotation at step 96. Both renderers ran the fixed batches and adaptive mode for three six-second windows each, with a 250 ms chart interval and the same 30 slice inputs in each window. The runner rotates the batch order and alternates the renderer order across repeats. Both adapters ran in standard headless Chrome 158.0.8127.37. The adaptive controller started from an empty timing history in each window. [Adaptive charts](../crystal-web/paired-profile-study.html#adaptive-batches) · [Playback samples and saved recipes](../crystal-web/live-profile-adaptive-data.json)

All 1,440 slice inputs reached a matching frame across the 48 windows. The table gives medians across windows for packed readback followed by GPU-resident rendering. Cutaway p95 is computed separately in each window.

| Adapter | Batch setting | Growth steps/s | Cutaway p95 (ms) |
| --- | --- | ---: | ---: |
| GeForce | 2 | 39.9 / 40.0 | 19.9 / 20.0 |
| GeForce | 4 | 80.0 / 80.0 | 22.1 / 21.9 |
| GeForce | 8 | 160.0 / 160.0 | 22.2 / 22.3 |
| GeForce | Adaptive | 150.0 / 150.0 | 22.6 / 22.5 |
| Radeon | 2 | 40.0 / 40.0 | 48.2 / 41.2 |
| Radeon | 4 | 78.7 / 78.0 | 88.7 / 86.7 |
| Radeon | 8 | 100.0 / 100.0 | 138.9 / 146.7 |
| Radeon | Adaptive | 41.3 / 48.3 | 41.8 / 42.5 |

On GeForce, eight-step batches accounted for 90% of adaptive growth submissions on both renderers. Adaptive reached 94% of fixed eight-step throughput across the six-second windows, including the initial promotion period. The adaptive cutaway p95 medians stayed within 0.4 ms of fixed eight-step playback.

On Radeon, adaptive used two- and four-step batches and drew 178 of 180 slices on frames devoted to the cutaway. It sustained about 19.3 growth submissions/s on both renderer paths. The GPU-resident adaptive cutaway p95 ranged from 42.1 to 56.5 ms across windows. The controller favored responsiveness on this workload, with throughput close to the fixed two-step batch.

Adaptive and fixed two-step playback produced identical field fingerprints at step 220 on GeForce and step 216 on Radeon. Chrome verified the live control by keyboard, the adaptive status after a field restore, and the 360 px lab layout. The case-study charts and downloads worked down to 320 px with WebGPU disabled. All 26 Deno tests passed.

### Selecting larger Halite grids

The **Halite grid** control offers 64³, 96³, 128³, and 160³. Each selection shows the voxel count and starts a fresh field with the current seed layout, dissolved level, and rotation. The viewport badge follows the active field. Changing experiments keeps the selected Halite size available when returning to Halite.

Rust allocates the new Halite buffers and layer profiles on the current WebGPU device. It binds the new layer outputs to the existing chart pipelines and commits the field after allocation and queue checks. Grid changes clear pinned profiles and adaptive timing history. The other mineral experiments use the chamber’s original grid.

**Load saved run** previews the recorded workload. **Restore saved field** switches to its recorded grid when needed and grows the seed to the saved step. Recipes from earlier studies can supply another supported grid such as 65³, which appears in the selector while that field is active. The larger-grid study offers individual 128³ and 160³ recipe downloads for the selected adapter. [Playback scaling charts](../crystal-web/paired-profile-study.html#large-grids)

Chrome verified all four presets, keyboard selection, both GPU chart views, and adaptive growth after a grid change on GeForce RTX 5070 Ti and integrated Radeon. Each adapter reproduced its original SHA-256 fingerprints at 128³, 160³, and 65³. Invalid grid changes preserved the current field, and cancelling a restore during resizing left the new seed paused at step zero. The lab controls fit down to 320 px. The static case study and recipe downloads also worked with WebGPU disabled. The WebAssembly build and all 26 Deno tests passed.

### Showing live Halite playback rates

The meter below the live chamber reports completed growth steps, batches, and profile chart updates per second over a rolling two-second window. It refreshes about four times a second. A growth batch contributes its actual step count when the frame completion callback runs. GPU-resident charts count on frame completion, and packed charts count after the mapped data has been drawn. The chart rate is available with either live renderer.

The meter uses the lab's existing completion callbacks and avoids extra GPU work. It excludes warm-up steps, benchmark work, and saved-field replay. Pausing, changing the batch or live chart settings, replacing the field, and scrolling the lab out of view clear the window. An older in-flight completion stays associated with its original window so it cannot change the new reading.

Chrome checked the displayed values against independent traces of completed frames and displayed charts on both adapters. Example 160³ windows with eight-step batches and the GPU-resident chart showed 160 steps/s on the GeForce RTX 5070 Ti and 100 steps/s on integrated Radeon. The meter also matched the traces for packed readback and adaptive playback. The preview without WebGPU keeps the meter hidden. All 28 Deno tests passed.

### Recording playback runs in the lab

**Record 6 seconds** rebuilds the current Halite seed field, advances it to step 96 using the saved-field growth path, and renders the starting view before timing begins. The capture keeps the selected batch setting, chart, camera, and slice fixed. Adaptive playback starts with an empty timing history, so the measurement includes its initial promotion period. Visitors can cancel during preparation or recording. During recording, leaving the visible chamber or resizing the view stops the run and keeps previously completed captures.

The JSON contains the six-second window, the field and playback settings, the canvas dimensions, and a timestamp for each completed growth batch and displayed chart update. Preparation, paused redraws, and callbacks at or after the deadline are outside the measured window. The chamber pauses at the end, and any queued frame can finish normally.

The lab keeps the two most recent completed captures in the current session. It shows the change in steps per second for matching starting fields and views. The settings and rates of captures with different starting conditions remain visible in the table.

Chrome checked the downloaded timestamps and totals against independent completion traces on GeForce RTX 5070 Ti and integrated Radeon. Example 160³ captures with the GPU-resident chart and eight-step batches recorded 160.0 steps/s on GeForce and 102.7 steps/s on Radeon. Chrome also verified keyboard start, cancellation during preparation and recording, offscreen and resize handling, and the comparison layout down to 320 px. The fallback view hides the control when WebGPU is unavailable. All 31 Deno tests passed.

### Comparing saved playback captures

**Load saved capture** accepts version 1 playback JSON from another session. The loader validates the six-second protocol, field and view settings, event order, and batch sizes. It recalculates the completed counts and rates from the event lists before accepting the report. A failed or superseded file read leaves the current comparison intact.

The panel displays the saved and local adapter labels, settings, and rates. It selects the newest compatible local capture from the two retained runs. The match covers the starting field, camera, slice, and canvas dimensions. It also checks chart dimensions when both reports used live charts. Adapter, batch, renderer, and sample interval can vary so the same starting workload can be compared across those settings.

When no stored local capture matches, the latest local values remain visible and the panel names the differing settings. Clearing the saved reference returns to the previous and latest local runs. Loading or clearing a reference leaves the active chamber field and controls as they were.

All five previously exported version 1 files passed validation. In Chrome, the saved 160³ Radeon capture at 102.7 steps/s matched a new GeForce capture at 160.0 steps/s. The comparison kept the earlier matching capture after a newer run at 96³, reported differences for an unmatched view, and restored both local columns when cleared. Browser checks covered keyboard access, invalid and oversized files, concurrent reads, and widths down to 320 px. All 35 Deno tests passed.

### Applying saved playback settings

**Apply saved settings** rebuilds the Halite field from the loaded capture and pauses it at step 96. It restores the seed layout, dissolved level, and rotation along with the camera, view mode, slice, batch setting, chart renderer, live interval, and interactive transport setting. The saved camera and playback controls take effect at the end of preparation.

The action reuses the paired-profile field restore path and prepares the GPU-resident chart before replacing the field. It checks that the saved field values and camera fit the live controls. The responsive canvas and chart keep their current pixel dimensions. The panel reports the local and saved sizes when they differ, since those sizes affect the work submitted to the GPU.

In Chrome, both GPUs reproduced their saved 160³ field fingerprints and recorded a local run that matched the loaded capture’s field and view. The checks covered surface mode, GPU-resident and packed charts, interactive transport, and a legacy 65³ grid. Applying during growth restored the saved camera even with camera input during preparation. Invalid control values and a failed GPU chart preparation preserved the prior field. Paired-profile restore still reproduced the 128³, 160³, and 65³ fingerprints, and all 35 Deno tests passed.

### Matching saved playback render sizes

Playback comparisons include render dimensions because the scene and chart renderers do work per pixel. **Use saved render sizes** submits the saved scene size to the chamber renderer and uses the saved chart size for either live profile renderer. The setting redraws the current Halite field at its existing step. Captures without a live chart supply only the scene size. Imported dimensions must fit the lab’s existing render size bounds.

The page centers each preview and scales it to fit while preserving the render aspect ratio. The chart axes follow the fitted image and the slice probe uses the fitted canvas coordinates. Turning off the setting, replacing or clearing the reference, or leaving Halite restores responsive sizing.

Chrome recorded a six-second run on both the GeForce RTX 5070 Ti and integrated Radeon with an 833 × 468 scene and an 815 × 242 GPU-resident chart. Both reports matched the saved Radeon capture from a different window size and device pixel ratio. Checks also confirmed that the packed readback chart used the saved dimensions and that the mobile layout and keyboard probe worked at widths down to 320 CSS px. All 38 Deno tests passed.

### Measuring slice response in the lab

**Measure slice response** prepares the Halite field at step 96 and runs the same 30 slice positions and target times as the Chrome benchmark. It uses the active Cutaway or Attachment view, chart, and batch settings. Both playback buttons can use render sizes from a saved capture. The lab restores the starting slice and pauses growth when the run ends or is cancelled.

Latency begins when the script applies a slice input and ends at the GPU queue completion callback for the first frame that rendered it. The report keeps the scheduled and actual input times along with each completion time. It records a null completion time for an input that is superseded before submission or misses the six-second deadline. The median and p95 use the nearest ranks of the completed inputs. The completed input count appears alongside both latencies and the growth rate.

Scripted reports use playback capture schema version 2. The loader validates the sequence and recalculates the latency summaries. It can still import and restore a version 1 fixed-view capture. The comparison lists the input protocol as a difference when a fixed-view report is paired with a scripted one. [Shared slice sequence](../crystal-web/slice-playback.js)

One Chrome verification run per adapter used the same 160³ Halite field, eight-step batches, an 833 × 468 scene, and an 815 × 242 GPU-resident chart sampled every 250 ms.

| Adapter | Growth steps/s | Slice inputs completed | Median response | P95 response |
| --- | ---: | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 158.7 | 30 of 30 | 11.8 ms | 19.7 ms |
| Integrated Radeon | 102.7 | 30 of 30 | 97.2 ms | 140.0 ms |

Independent Chrome traces matched the exported timings to the slice input and its first completed frame. Both adapters passed keyboard start, script cancellation, version 2 reimport and restore, and the 360 px layout check. Adaptive Cutaway completed all 30 inputs without a live chart. The fixed-view browser capture still matched its saved dimensions, and the command-line runner completed the same input sequence on both chart renderers. All 41 Deno tests passed.

### Comparing matched slice-response captures

The batch comparison starts each capture with the same 160³ nearby-pair Halite recipe at step 96. It keeps the camera and attachment slice settings, the 833 × 468 scene, and the 815 × 242 GPU-resident chart at a 250 ms interval. The runner changes the batch control through the lab, records six seconds with 30 slice inputs, and reads the resulting JSON from the lab’s download. Each adapter ran four repeats of 2, 4, 8, and Adaptive, with one rotation of the batch order on each repeat. [Reproduction runner](../benchmark-slice-response.js)

The case study plots completed steps/s against p95 input-to-frame response on shared axes across adapters. Each point uses the median of four captures for both metrics. The whiskers show the minimum and maximum capture values. The complete archive includes the Chrome version and launch flags, and each individual download can be imported in the lab. [Case study](../crystal-web/paired-profile-study.html#slice-response) · [Raw captures](../crystal-web/slice-response-study-data.json)

| Batch | GeForce steps/s | GeForce p95 | Radeon steps/s | Radeon p95 |
| --- | ---: | ---: | ---: | ---: |
| 2 steps | 40.0 | 18.3 ms | 40.0 | 45.1 ms |
| 4 steps | 80.0 | 19.3 ms | 78.7 | 85.3 ms |
| 8 steps | 160.0 | 19.9 ms | 104.7 | 143.5 ms |
| Adaptive | 150.0 | 20.3 ms | 45.0 | 39.5 ms |

All 960 slice inputs reached a completed frame. GeForce sustained 160 steps/s with eight-step batches, with p95 between 17.5 and 21.1 ms across the four repeats. Radeon Adaptive delivered 45.0 steps/s, with a median p95 72% below the eight-step setting. The Radeon Adaptive p95 ranged from 37.3 to 53.2 ms across repeats.

Chrome verified the chart, keyboard controls, and both downloads with WebGPU unavailable, including the 320 px layout. The runner then loaded the same downloaded capture on both GPUs, confirmed the adapter vendors, and repeated all four batch settings. All 41 Deno tests passed.

### Inspecting individual playback captures

The case study opens a timeline for the selected adapter, batch, and repeat. The lab can inspect any capture displayed in its comparison, including a saved JSON reference. Both views draw the timeline when its panel is opened. The tracks use the capture’s elapsed clock for slice response intervals, growth batch completions, and chart updates. Taller growth ticks represent larger batches. [Case study](../crystal-web/paired-profile-study.html#slice-response)

The inspector starts on the slowest completed input. Visitors can use the slice picker or click the input track, then zoom around the selected interval. The summary counts growth batches, steps, and chart updates from timestamps after the input through the matching frame completion. An unfinished input has a hollow marker and shows its request time. Fixed-view captures show the growth and chart tracks without slice controls.

In the second Radeon eight-step capture, the slowest input requested a +49% slice at 729.8 ms and completed at 876.2 ms. Two growth batches completed during that 146.4 ms interval, for 16 steps and zero chart updates.

Chrome checked the study timeline against its saved events with WebGPU unavailable. It also verified keyboard and pointer selection, zoom, and the 320 px layout. The live lab inspected a fresh fixed-view capture and an imported scripted capture with an unfinished input. The study’s capture downloads still worked, and all 43 Deno tests passed.

### Separating slice response at frame submission

When a frame handles a pending scripted input, the Rust browser renderer reads the page’s performance clock immediately after submitting the frame’s command buffer and before presenting its surfaces. The app pairs that timestamp with the input and its existing queue completion callback. Input to submission includes waiting for an eligible frame and preparing its commands. Submission to completion includes the queued GPU work and delivery of the completion callback.

The timeline marks submission with a diamond. The dashed segment shows input to submission, and the solid segment shows submission to completion. A response can retain its submission time when the frame misses the six-second recording deadline. The inspector then shows the first interval and keeps completion unavailable.

New scripted reports use schema version 3 and store each submission in `frame_submitted_ms`. The loader validates the timestamp sequence and still accepts version 1 and 2 files. Scripted reports from versions 2 and 3 can be compared on the same total-response protocol. The older case-study captures show their original recorded intervals.

Chrome checked 30 submissions and completions on each GPU against independent WebGPU queue traces. The verification used one 160³ run per GPU with eight-step batches and matched render sizes. The slowest completed response in each run broke down as follows.

| Adapter | Input to submission | Submission to completion | Total response |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 20.1 ms | 3.4 ms | 23.5 ms |
| Integrated Radeon | 99.4 ms | 69.3 ms | 168.7 ms |

The rebuilt WebAssembly package passed the two GPU checks, including partially completed imports and the mobile timeline. The original case-study timeline still worked with WebGPU unavailable. The command-line runner restored a version 2 archive capture and exported a version 3 capture for each of the four batch settings. All 44 Deno tests passed.

### Comparing frame timing across batch modes

The frame timing study repeats the 160³ workload from step 96 with the 833 × 468 scene and 815 × 242 GPU-resident chart at 250 ms. Both adapters ran four repeats per batch setting with the order rotated each time. All 960 slice inputs completed. Chrome 158.0.8127.37 captured the WebGPU adapter vendor with each sweep. [Case study](../crystal-web/paired-profile-study.html#slice-frame-timing) · [Raw timed captures](../crystal-web/slice-frame-study-data.json)

For each run, the study ranks completed inputs by total response and takes the nearest-rank p95. It orders the four repeats by that response and averages the same two middle observations for both intervals. The two segments add up to the median of four capture p95s before rounding. Selecting a repeat in the study opens its actual p95 input on the timeline.

| Adapter | Batch | Input to submission | Submission to completion | Total p95 |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | 2 steps | 16.5 ms | 4.5 ms | 21.0 ms |
| RTX 5070 Ti | 4 steps | 17.3 ms | 2.5 ms | 19.8 ms |
| RTX 5070 Ti | 8 steps | 16.0 ms | 3.6 ms | 19.7 ms |
| RTX 5070 Ti | Adaptive | 14.1 ms | 5.2 ms | 19.3 ms |
| Integrated Radeon | 2 steps | 16.5 ms | 21.7 ms | 38.2 ms |
| Integrated Radeon | 4 steps | 45.0 ms | 41.2 ms | 86.3 ms |
| Integrated Radeon | 8 steps | 67.1 ms | 71.3 ms | 138.5 ms |
| Integrated Radeon | Adaptive | 39.2 ms | 8.4 ms | 47.6 ms |

Input to submission accounted for most of the p95 response across all four GeForce settings. On Radeon, eight-step playback split its p95 almost evenly around submission. Adaptive shortened both intervals and brought submission to completion down by 62.9 ms. Its median growth throughput was 47.3 steps/s, compared with 108.7 steps/s for eight-step batches. The four Radeon two-step p95s ranged from 38.0 to 74.0 ms.

Chrome verified both charts on shared axes, the repeat selector and its p95 timeline, and the archive and individual downloads with WebGPU unavailable. The chart fit at 320 px. The reproduction runner loaded the downloaded capture and completed all four batch settings on Radeon. The earlier playback timeline still worked, and all 46 Deno tests passed.

### Comparing submission timing in the lab

The playback table shows input to submission and submission to completion for each capture’s p95 slice response. It uses the same nearest-rank calculation as the case study. Both values come from the completed input ranked at p95 by total response.

When the two timed captures match on field and view, the table reports the change in each interval. It subtracts the saved or earlier run’s raw duration from the local or later run’s duration and then rounds to a tenth of a millisecond. Legacy captures and captures with zero completed inputs show dashes alongside a timed run. A workload difference is listed below the individual results.

One matched 160³ comparison with eight-step batches showed 142.4 ms p95 in the saved Radeon capture and 21.4 ms p95 in the local RTX 5070 Ti capture. The table reported a decrease of 47.9 ms before submission and 73.1 ms from submission to completion.

Chrome checked actual local captures on both GPUs against the downloaded samples. It verified saved-only results, legacy and unfinished captures, mismatched settings, and selection of an earlier matching run. The comparison fit at 320 px, the case-study checks passed, and all 46 Deno tests passed.

### Opening the p95 input from the lab table

The total p95 value and both submission intervals open the timeline for the capture in their column. The lab selects the same nearest-rank input it used to calculate the displayed response, zooms around it, and moves keyboard focus to the slice picker. Opening a value again returns to that input after browsing another one.

Version 2 captures can open their total response on the timeline. Timed captures also link both submission intervals to the same input. Captures with no completed slice inputs show a dash. The saved Radeon example opens input 23, which took 142.4 ms from the slice request to frame completion.

Chrome verified keyboard and pointer navigation for saved and locally recorded captures, including the earlier local result selected for matching settings. It checked focus, repeated selection, the 320 px layout, and downloads. The case-study timeline still selected its p95 input, and all 46 Deno tests passed.

### Measuring rapid slice input

The **Slice sequence** picker adds **Bursts** to **Measure slice response**. A six-second burst capture schedules six groups of 12 requests, with 12 ms between requests and one second between group starts. Each request uses the same cycle of slice heights as the steady sequence. The growth scheduler takes the most recent pending request when it submits a frame.

The exported report counts how many of the 72 planned requests were issued, submitted, and completed. A request replaced by a newer one before submission is superseded. The report also records requests still awaiting submission or frame completion at the deadline. The lab exposes the outcome for each request in the capture timeline. The p95 uses the requests with a recorded frame completion.

Burst captures use schema version 4. The loader checks the planned sequence and recalculates the outcome counts from the timestamps. A saved burst restores the burst sequence, and the comparison checks the input protocol before calculating differences. Steady captures use a 30-request cadence.

One matched 160³ run per GPU used eight-step batches and the GPU-resident chart at 250 ms. Both submitted the 833 × 468 scene and 815 × 242 chart used in the previous studies.

| Adapter | Completed | Superseded | Unfinished at deadline | Growth steps/s | P95 of completed inputs |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 48 of 72 | 24 | 0 | 158.7 | 15.1 ms |
| Integrated Radeon | 17 of 72 | 55 | 0 | 110.7 | 134.2 ms |

Chrome traced submission and completion for the exported requests on both GPUs. The checks covered keyboard selection, cancellation, restoring the burst sequence, and the 320 px timeline. The command-line runner replayed a downloaded burst at all four batch settings. The steady comparison and case-study checks passed, and all 48 Deno tests passed.

### Comparing batch settings under bursts

The burst study restores the 160³ nearby-pair Halite field at step 96. Each repeat uses the same camera and slice, 833 × 468 scene, and 815 × 242 GPU-resident chart at 250 ms. Chrome 158.0.8127.37 ran four repeats per batch setting on each GPU and rotated the batch order between repeats. The 32 six-second captures issued all 2,304 planned requests. Of those, 1,255 reached frame completion and 1,049 were superseded before submission. [Case study](../crystal-web/paired-profile-study.html#slice-bursts) · [Raw burst captures](../crystal-web/burst-study-data.json)

The chart plots median completion rate against median growth throughput. Whiskers show the ranges across repeats. The table includes the median of each repeat’s p95 among completed requests. Selecting a repeat exposes its exact completion and supersession counts and each request’s outcome on the timeline.

| Adapter | Batch | Completed | Growth steps/s | P95 of completed inputs |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | 2 steps | 67.4% | 40.0 | 14.9 ms |
| RTX 5070 Ti | 4 steps | 70.8% | 80.0 | 14.8 ms |
| RTX 5070 Ti | 8 steps | 68.1% | 160.0 | 15.2 ms |
| RTX 5070 Ti | Adaptive | 69.4% | 150.0 | 14.5 ms |
| Integrated Radeon | 2 steps | 47.9% | 40.0 | 41.3 ms |
| Integrated Radeon | 4 steps | 39.6% | 78.7 | 77.8 ms |
| Integrated Radeon | 8 steps | 22.9% | 107.3 | 138.0 ms |
| Integrated Radeon | Adaptive | 50.0% | 49.5 | 46.4 ms |

On Radeon, the median completed count was 36 of 72 with Adaptive and 16.5 of 72 with eight-step batches. Adaptive p95 ranged from 43.4 to 52.3 ms, and eight-step p95 ranged from 99.4 to 152.6 ms. On GeForce, fixed eight-step batches reached 160 steps/s across all four repeats. The median completion rates for all GeForce settings fell between 67.4% and 70.8%.

Chrome checked the chart against the raw samples without WebGPU, including its shared scales, keyboard controls, timeline outcomes, downloads, and 320 px layout. The downloaded burst capture replayed on Radeon across all four batch settings. The steady chart checks passed, and all 48 Deno tests passed.

### Testing one-step growth during bursts

**Adaptive · bursts** caps growth at one step for 80 ms after two slice requests arrive within 24 ms. Another close request extends the window. A one-step batch can advance growth after the scheduler gives the slice a redraw. The controller learns batch sizes for ordinary and chart frames from larger submissions and resumes those sizes when the window expires.

The two policies ran four times each on both GPUs with their order alternating each repeat. Every run started from the matched 160³ step-96 Halite field and issued 72 requests with the same canvas and chart dimensions. The table uses capture medians, with p95 calculated from the completed requests in each capture. [Case study](../crystal-web/paired-profile-study.html#adaptive-burst-experiment) · [Raw experiment captures](../crystal-web/adaptive-burst-study-data.json)

| Adapter | Policy | Completed | P95 of completed inputs | Growth steps/s |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | Adaptive | 70.1% | 14.1 ms | 150.0 |
| RTX 5070 Ti | Adaptive · bursts | 68.8% | 14.5 ms | 122.0 |
| Integrated Radeon | Adaptive | 50.0% | 42.7 ms | 58.5 |
| Integrated Radeon | Adaptive · bursts | 61.8% | 26.7 ms | 43.7 |

The Radeon variant completed 43 to 46 requests per run, up from 35 to 38 with Adaptive. Its p95 fell to 25.2–32.9 ms from 34.6–47.7 ms. The GeForce variant submitted 24 one-step batches per repeat, and throughput fell by 28 steps/s while its completion rates and p95 ranges overlapped the Adaptive runs.

Chrome restored the archived scheduler and slice sequence, displayed one-step and eight-step batches, and exported a matching replay. The case-study table matched its archive at 320 px and worked with WebGPU unavailable. All 51 Deno tests passed.

### Tuning the burst cap on Radeon

The sweep varies the burst cap between one and two growth steps and the hold window between 40 and 80 ms. The detector recognizes consecutive slice requests within 24 ms. A reduced submission leaves the learned batch size available for the next frame after the hold expires. A frame that uses its learned size can contribute a timing sample during the hold.

The runner measured uncapped Adaptive and all four cap and hold combinations on integrated Radeon. Each setting had five six-second captures, with the order rotated so every setting ran once in each position. The captures used the same 160³ step-96 field, 72 slice requests, 833 × 468 scene, and 815 × 242 GPU-resident chart at 250 ms.

| Burst cap and hold | Completed | P95 of completed inputs | Growth steps/s |
| --- | ---: | ---: | ---: |
| Adaptive | 51.4% | 43.2 ms | 51.0 |
| 1 step, 80 ms | 58.3% | 26.9 ms | 42.5 |
| 1 step, 40 ms | 62.5% | 25.2 ms | 51.8 |
| 2 steps, 80 ms | 55.6% | 36.3 ms | 53.0 |
| 2 steps, 40 ms | 54.2% | 35.2 ms | 48.7 |

The one-step, 40 ms preset submitted 16–17 one-step batches per capture, down from 20–22 with the 80 ms hold. Its median growth throughput rose by 9.3 steps/s. It completed 44–49 requests per run, and its p95 ranged from 22.0 to 32.3 ms. The two-step, 80 ms preset reached the highest median growth throughput in the sweep at 53.0 steps/s, with 55.6% completion and a 36.3 ms p95. [Case study](../crystal-web/paired-profile-study.html#burst-cap-experiment) · [Raw tuning captures](../crystal-web/burst-cap-study-data.json)

The lab restored the archived one-step, 40 ms preset on GeForce and exported a matching burst capture with one-step and learned batches. Chrome verified the case-study medians against the archive and checked the download and 320 px layout with WebGPU unavailable. All 52 Deno tests passed.

### Testing when the burst cap should engage

**Bursts · slow frames** uses the one-step, 40 ms cap during a burst when a learned-size growth batch took more than 18 ms within the past 240 ms. The timer runs from the completed frame callback, and either an ordinary or a chart frame can refresh it. Reduced batches and slice-only redraws leave the timer to expire. The trigger tests the measured workload on the current adapter.

The comparison restores the same 160³ step-96 field on both GPUs. Each six-second capture issues 72 burst inputs with the same 833 × 468 scene and 815 × 242 GPU-resident chart at 250 ms. The runner compares uncapped Adaptive, the one-step, 40 ms preset, and the frame-time gate. Each three-repeat block rotates the policies through every position. GeForce ran one block and Radeon ran two, for 27 captures and 1,944 issued inputs.

| Adapter and policy | Completed | P95 | Steps/s |
| --- | ---: | ---: | ---: |
| GeForce RTX 5070 Ti · Adaptive | 70.8% | 14.5 ms | 150.0 |
| GeForce RTX 5070 Ti · 1 step, 40 ms | 68.1% | 13.8 ms | 122.0 |
| GeForce RTX 5070 Ti · Frame-time gate | 70.8% | 14.0 ms | 150.0 |
| Integrated Radeon · Adaptive | 50.0% | 44.3 ms | 51.8 |
| Integrated Radeon · 1 step, 40 ms | 61.8% | 26.8 ms | 52.5 |
| Integrated Radeon · Frame-time gate | 60.4% | 27.9 ms | 51.3 |

Each column is the median of the per-capture values. P95 uses completed requests. The gate applied zero one-step batches on GeForce and 15–16 per capture on Radeon. One Radeon gated capture had a 292.6 ms p95. Its p95 input spent 284.6 ms waiting for submission and 8.0 ms from submission to completion. The other five gated Radeon captures ranged from 24.7 to 33.2 ms p95. The timing places the long interval before submission, where a full frame trace could help identify what held it up. [Case study](../crystal-web/paired-profile-study.html#burst-gate-experiment) · [Raw gate captures](../crystal-web/burst-gate-study-data.json)

Chrome restored a gated Radeon capture, observed both one-step and learned-size batches, and exported the rerun as a matching capture. Chrome also checked the case-study medians against the archive, downloaded the archive intact, and verified the 320 px layout. All 53 Deno tests passed.

### Tracing slice stalls on Radeon

Optional version 5 captures add animation-loop visits, chamber frame start, queue submission, and the browser completion callback. They record growth, chart sampling, and redraws in the same clock as the slice inputs. Frames without an observed completion stay in the trace through the six-second deadline. The timeline breaks the wait before a selected slice’s submission into frame preparation, time awaiting callbacks from already submitted frames, and time between frame calls. The intervals are browser timings and include callback delivery.

The runner repeated the same 160³ burst workload with `--compare-burst-gate --trace-frames --repeats=6` on integrated Radeon. Eighteen captures issued 1,296 inputs and completed 734 of them. The trace includes 2,609 chamber frames, with 12 still pending at the deadline. Among the 2,597 completed frames, 2,081 advanced growth. Median p95 was 45.1 ms for Adaptive, 27.8 ms for the one-step, 40 ms cap, and 29.3 ms for the frame-time gate.

The longest input-to-submission wait among completed requests was 37.9 ms in Adaptive repeat 4, input 60. It included 22.8 ms awaiting earlier frame callbacks, 14.6 ms between frame calls, and 0.5 ms preparing the frame. The response completed 9.2 ms after submission. Across all traced runs, the slowest end-to-end response was 50.7 ms. The 292.6 ms p95 spike from the earlier gate experiment did not recur, so its cause remains open. [Interactive traces](../crystal-web/paired-profile-study.html#burst-frame-trace) · [Raw captures](../crystal-web/burst-frame-trace-study-data.json)

Chrome verified the case-study timeline without WebGPU, keyboard selection at 320 px, and both downloads. The selected trace restored and reran in the Radeon lab with matching settings. All 55 Deno tests passed.

### Comparing the burst gate across grid sizes

The grid sweep rebuilt the same halite recipe at 96³, 128³, and 160³ on the RTX 5070 Ti and integrated Radeon. Each capture started at step 96 with nearby seeds, dissolved level 0.64, and an 18° rotation. The camera, 833 × 468 attachment view, and 815 × 242 GPU-resident chart at 250 ms were held fixed. Each six-second capture issued 72 requests in the same six bursts.

The runner used `--compare-burst-gate --repeats=3` at each grid. Adaptive, the one-step 40 ms preset, and the frame-time gate rotated through every run position within each adapter and grid block. The six blocks alternated adapters. The archive records the block order, adapter metadata, and all 54 captures. Bars show the median of three per-capture results and whiskers show the full range. P95 uses completed slice requests. Throughput counts whole-grid growth steps per second.

Each cell gives median p95 in milliseconds and median growth steps per second. The 54 captures issued 3,888 slice requests and completed 2,540.

| Adapter | Grid | Adaptive | 1 step, 40 ms | Frame-time gate |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 96³ | 14.9 / 150.0 | 13.7 / 122.0 | 14.0 / 150.0 |
| RTX 5070 Ti | 128³ | 14.5 / 150.0 | 14.8 / 122.0 | 14.8 / 150.0 |
| RTX 5070 Ti | 160³ | 16.0 / 150.0 | 16.7 / 122.0 | 15.7 / 150.0 |
| Integrated Radeon | 96³ | 29.2 / 148.7 | 17.5 / 126.3 | 25.1 / 133.7 |
| Integrated Radeon | 128³ | 45.7 / 89.7 | 20.0 / 98.8 | 22.0 / 87.8 |
| Integrated Radeon | 160³ | 41.3 / 43.3 | 27.3 / 49.7 | 30.1 / 43.7 |

The gate completed zero one-step batches in all nine GeForce captures and sustained 150 steps/s in every repeat. Its Radeon median rose from 13 one-step batches at 96³ to 15 at 128³ and 17 at 160³. At 96³, the gate traded 15.0 steps/s for 4.1 ms lower p95 compared with Adaptive. The gain was larger at 128³ and 160³, with median throughput within 2 steps/s of Adaptive. The fixed cap had the lowest median Radeon p95 at all three grids and higher median throughput than the gate at 128³ and 160³. Three repeats per condition leave substantial uncertainty about the throughput ordering. For example, 128³ Radeon Adaptive ranged from 80.0 to 136.7 steps/s. [Interactive grid comparison](../crystal-web/paired-profile-study.html#burst-grid-experiment) · [Raw captures](../crystal-web/burst-grid-study-data.json)

Chrome checked the medians and ranges against the archive on shared axes, verified keyboard controls and readable axes at 320 px, and replayed a downloaded 128³ capture on Radeon. All 55 Deno tests passed.

### Measuring how chart cadence affects the burst gate

The cadence sweep kept the 128³ halite recipe at step 96, with nearby seeds, dissolved level 0.64, an 18° rotation, the same camera, an 833 × 468 attachment view, and an 815 × 242 GPU-resident chart. The runner repeated the 72-request burst protocol with `--compare-burst-gate --repeats=3` at 125, 250, and 500 ms. The six blocks alternated adapters and rotated the three policies through every run position within each block.

The chart is sampled on eligible frames after its target interval. The comparison reports completed chart updates per second along with completed one-step growth batches. Each chart bar is a median across three captures. P95 uses completed slice requests, and the whiskers show the full range across repeats.

The 54 captures issued 3,888 requests and completed 2,515. The policy columns give median p95 in milliseconds and median growth steps per second. At each interval all policies had the same median completed chart rate on both adapters.

| Adapter | Target | Chart Hz | Adaptive | 1 step, 40 ms | Frame-time gate | Gated one-step batches |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 125 ms | 6.5 | 13.9 / 150.0 | 13.9 / 122.0 | 13.7 / 150.0 | 0 |
| RTX 5070 Ti | 250 ms | 3.7 | 16.9 / 150.0 | 14.5 / 122.0 | 16.3 / 150.0 | 0 |
| RTX 5070 Ti | 500 ms | 1.8 | 15.9 / 150.0 | 14.5 / 122.0 | 14.8 / 150.0 | 0 |
| Integrated Radeon | 125 ms | 6.5 | 44.1 / 106.0 | 22.3 / 86.2 | 24.9 / 90.2 | 17 |
| Integrated Radeon | 250 ms | 3.7 | 40.3 / 88.7 | 20.1 / 94.8 | 22.6 / 100.5 | 15 |
| Integrated Radeon | 500 ms | 1.8 | 41.4 / 84.0 | 21.6 / 81.0 | 23.9 / 101.8 | 15 |

The gate finished all nine GeForce captures at 150 steps/s with zero one-step batches. On Radeon, it improved median p95 by 17.5–19.2 ms and completed 61.1–65.3% of requests, compared with 52.8–54.2% for Adaptive. Against Adaptive, its median growth throughput was 15.8 steps/s lower at 125 ms, 11.8 higher at 250 ms, and 17.8 higher at 500 ms. Throughput ranges overlapped within each interval. The earlier 128³ grid sweep also measured a lower gated median at the same 250 ms setting, at 87.8 steps/s versus 100.5 here. The latency gains repeated across the three cadence settings, while the throughput estimates varied across repeats and sessions. [Interactive cadence comparison](../crystal-web/paired-profile-study.html#burst-cadence-experiment) · [Raw captures](../crystal-web/burst-cadence-study-data.json)

Chrome verified the medians, ranges, shared axes, chart rates, downloads, and keyboard navigation at 320 px. The grid and cadence panels retained independent selections. The lab restored the 125 ms chart interval from a downloaded Radeon capture and replayed the same burst protocol. The earlier grid comparison passed its browser checks again, and all 55 Deno tests passed.

### Tracing which frames trigger the burst cap

Version 6 traces record which completed growth frames armed **Bursts · slow frames** and which source frame each capped batch used. The recorder uses the scheduler’s qualifying completion signal, so it links to the actual latest evidence. A source needs a full learned batch and a measured frame time over 18 ms. The gate can use that evidence for 240 ms when closely spaced slice requests keep the burst cap active. Saved traces retain the decision time and reject stale, missing, or ineligible evidence. The existing trace format still loads and compares in the lab.

The runner used `--replay-batch --trace-frames --repeats=3` with the gated cadence captures. The 18 matched 128³ runs covered both GPUs and all three chart intervals. They issued 1,296 slice requests and completed 865. The table counts capped batches by evidence source across three captures per row.

| Adapter | Chart interval | Ordinary growth | Chart growth |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 125 ms | 0 | 0 |
| RTX 5070 Ti | 250 ms | 0 | 0 |
| RTX 5070 Ti | 500 ms | 0 | 0 |
| Integrated Radeon | 125 ms | 33 | 18 |
| Integrated Radeon | 250 ms | 32 | 12 |
| Integrated Radeon | 500 ms | 38 | 9 |

Ordinary growth supplied the latest evidence for 103 of Radeon’s 142 caps. The chart share fell from 35% at 125 ms to 19% at 500 ms. Those 142 caps reused 53 distinct evidence frames. GeForce had zero qualifying slow frames or caps in these traces. The counts show which frame the combined policy used. Comparing a policy that only considers ordinary frames would measure how many of those caps depend on chart timing. [Burst gate evidence](../crystal-web/paired-profile-study.html#burst-gate-evidence) · [Raw traces](../crystal-web/burst-gate-evidence-study-data.json)

Chrome checked the source counts against the archive and the timeline’s per-cap rows against their referenced frames. It also checked the version 5 timeline, keyboard navigation at 320 px, both downloads, and a live Radeon replay with version 6 evidence. All 57 Deno tests passed.

### Comparing ordinary and combined burst evidence

**Bursts · ordinary frames** uses slow ordinary growth frames to arm the existing one-step, 40 ms cap. A qualifying frame takes more than 18 ms and supplies evidence for 240 ms. Both presets can cap ordinary and chart growth, and both keep separate learned batch sizes and redraw timing for the two lanes. Version 6 traces validate their frame links against the selected preset’s evidence rule.

An import check could disagree with the scheduler at a timing cutoff after subtracting the capture origin. A regression fixture puts an exactly 18 ms frame just above that value in the relative trace. The importer now accounts for floating-point rounding while checking the recorded evidence and expiry. The Radeon 500 ms block restarted after an earlier import failure. Its first four complete matched repeats are included here.

The comparison used `--compare-gate-evidence --trace-frames --repeats=4` on the same 128³ halite recipe as the cadence study. Each block held the chart at 125 or 500 ms and alternated which preset ran first. The two policies shared the same camera, view, chart pixel sizes, and 72-input burst sequence. The chart shows medians of the four repeats and their full ranges.

The 32 captures issued 2,304 slice requests and completed 1,540. The table gives median p95 in milliseconds, growth steps per second, and the percentage of requests completed.

| Adapter | Chart interval | Combined evidence | Ordinary evidence |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 125 ms | 14.4 / 150.0 / 69.4% | 14.4 / 150.0 / 68.1% |
| RTX 5070 Ti | 500 ms | 15.1 / 150.0 / 69.4% | 13.6 / 150.0 / 68.8% |
| Integrated Radeon | 125 ms | 22.1 / 91.8 / 65.3% | 22.4 / 106.0 / 63.2% |
| Integrated Radeon | 500 ms | 21.3 / 91.2 / 66.7% | 20.4 / 85.7 / 62.5% |

On Radeon, combined evidence supplied 66 caps at 125 ms and 60 at 500 ms. Chart frames supplied 33 and 23 of those decisions. Ordinary evidence supplied 56 and 58 caps in its respective runs. Every one of those 114 cap links pointed to ordinary growth. At 125 ms the ordinary gate’s paired throughput change ranged from −9.8 to +25.5 steps/s. At 500 ms it completed fewer slice requests in every pair, by 1.4–8.3 percentage points. The paired p95 ranges included both gains and losses at both intervals. Both GeForce policies had a median of 150 steps/s. Two caps occurred in one combined GeForce run at 125 ms, both linked to ordinary frames. [Interactive comparison](../crystal-web/paired-profile-study.html#burst-ordinary-evidence-experiment) · [Raw traces](../crystal-web/burst-ordinary-evidence-study-data.json)

Chrome verified the medians and ranges against the archive, the keyboard controls at 320 px, and both downloads. A Radeon replay restored the ordinary preset and kept chart updates active while recording only ordinary evidence. The existing cadence and combined-gate replay checks also passed. All 60 Deno tests passed.

### Repeating the Radeon gate comparison

The follow-up recorded 12 fresh matched pairs at each chart interval on the same 128³ Radeon workload. Four blocks ran in 125, 500, 500, 125 ms order. Each block alternated which gate ran first in its six pairs, with three pairs in each order. The runner used `--compare-gate-evidence --trace-frames --repeats=6` for each block. Each change is the ordinary-frame measurement minus its paired combined-gate measurement. The earlier four pairs per interval remain in their original archive.

An initial trace exposed a second clock boundary in the importer. Chrome’s animation timestamp could be about 0.01 ns later than the separately sampled frame start after both were converted to capture-relative values. The validator now allows one nanosecond for clock rounding at the gate boundaries. The retained rejected file imported successfully after that change, and the recorded comparison restarted from its first block.

The 48 fresh runs issued 3,456 slice requests and completed 2,220. The table compares the earlier and fresh paired medians. The last column counts fresh pairs with a lower, equal, or higher result under the ordinary gate, in that order. A lower p95 means faster response.

| Chart interval | Measurement | Earlier median change | Fresh median change | Fresh range | Lower / equal / higher |
| --- | --- | ---: | ---: | ---: | ---: |
| 125 ms | P95 slice response | +0.9 ms | +3.9 ms | −0.8 to +7.8 ms | 2 / 0 / 10 |
| 125 ms | Completed inputs | −1 | −2 | −6 to +8 | 7 / 0 / 5 |
| 125 ms | Growth throughput | +21.3 steps/s | −2.3 steps/s | −30.0 to +19.7 steps/s | 7 / 0 / 5 |
| 500 ms | P95 slice response | −0.4 ms | +2.0 ms | −3.9 to +4.2 ms | 2 / 0 / 10 |
| 500 ms | Completed inputs | −3 | 0 | −4 to +3 | 5 / 4 / 3 |
| 500 ms | Growth throughput | −4.9 steps/s | +5.2 steps/s | −12.2 to +33.5 steps/s | 4 / 0 / 8 |

Under the ordinary gate, fresh p95 was higher in 10 of 12 pairs at both intervals. The 125 ms throughput median changed sign between experiments, and the 500 ms completion median moved from three fewer inputs to a tie. At 500 ms the fresh throughput median was 5.2 steps/s higher alongside a 2.0 ms increase in p95. The paired plots and replay downloads retain all of the fresh observations. [Interactive paired comparison](../crystal-web/paired-profile-study.html#burst-paired-experiment) · [Raw traces](../crystal-web/burst-paired-study-data.json)

Chrome verified every selected pair and all six plotted medians against the archive. It also checked keyboard navigation at 320 px, both individual downloads, the full archive, and a live 500 ms Radeon replay. All 63 Deno tests passed.

### Running paired gate comparisons in the lab

**Compare burst gates** restores a loaded Cutaway or Attachment setup and runs combined evidence first, followed by ordinary-frame evidence. Each run rebuilds the saved Halite field at step 96, restores the saved view and chart, and records the 72-input burst sequence over six seconds. Both runs use the saved pixel sizes and trace setting. A saved steady or fixed-view capture can supply the starting setup.

The comparison keeps its controls locked while switching runs. It waits for in-flight render and chart work before starting the second preparation. The lab checks that both runs match the saved setup and issue the full sequence before publishing a pair. Cancellation clears the active work and keeps any earlier completed pair available. The previous batch and render-size selections are restored when the comparison ends.

The table shows ordinary minus combined using unrounded measurements. It reports p95 slice response, completed requests, and growth throughput, with each capture downloadable for replay. An unavailable p95 appears as a dash while the other metrics remain available. The lab and archived paired study share the comparison and table rendering code. [Live lab](../crystal-web/index.html#playback-capture) · [Archived Radeon pairs](../crystal-web/paired-profile-study.html#burst-paired-experiment)

Chrome ran paired comparisons from saved GPU-resident Attachment, packed-readback Attachment, and steady Cutaway captures on Radeon. It validated the individual downloads against the saved settings and checked the table at 320 px. Cancelling during the second run preserved the previous complete pair. The archived plot and single-trace replay checks also passed. All 64 Deno tests passed.

### Comparing both burst run orders in the lab

**Run both orders** extends **Compare burst gates** to four six-second runs in combined, ordinary, ordinary, combined order. Every run rebuilds the same saved Halite setup and measures the same 72-input burst sequence. Progress spans all four recording windows, and the lab publishes the result once all four captures are complete and matched. Cancelling keeps the previous completed result available.

Each pair reports ordinary minus combined for p95, completed inputs, and growth throughput. The summary places the two signed results side by side. **Inspect pair** shows the raw values for the chosen order and its two replay downloads. The filenames identify both the run order and the selected gate. The two pairs capture the variation observed in that session across repeats and run orders. [Live comparison](../crystal-web/index.html#playback-capture)

Chrome verified the four Radeon runs from their download timestamps and matched both signed columns to the exported captures. It checked keyboard selection and the result layout at 320 px. Cancelling during the reverse pair preserved the last complete four-run result. The two-run mode, archived paired plots, and saved replay also passed. All 66 Deno tests passed.

### Saving and reopening gate comparisons

**Download comparison** saves a version 1 JSON file containing the two or four playback captures in execution order. It retains the raw events and any recorded gate evidence. **Load playback JSON** accepts both the comparison format and individual version 1–6 playback captures. The importer validates each run, checks the policy order and matching settings, and recalculates the signed results. Each selected run remains available as its own replay download.

Opening a comparison restores the result view through the same renderer used for a live comparison. The preview can open the file even when WebGPU is unavailable. A malformed file leaves the complete result available and shows the reason for rejection. The picker accepts comparison files up to 4 MiB and individual capture files up to 1 MiB. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome exported both comparison modes from live Radeon runs and reopened them in a fresh preview without WebGPU. It verified the signed tables, order selection, individual downloads, and a complete re-export. Invalid and oversized files preserved the displayed result, and the panel fit at 320 px. All 69 Deno tests passed.

### Inspecting gate comparison runs

The paired gate table opens the recorded input behind each p95 response. It uses the same nearest-rank calculation as the other playback views and focuses the timeline’s input picker. The timeline shows the recorded submission and completion intervals, work completed during that response, and any chamber frame traces and cap evidence.

The capture picker shows comparison runs in execution order next to the individual captures. It can open a run with no completed inputs, where the p95 cell shows a dash. Changing **Inspect pair** keeps the timeline’s current selection. Both live and reopened comparisons use the same timeline. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome checked both timeline links in a fresh Radeon comparison and matched their selected inputs, response phases, and cap decisions to the downloaded runs. With WebGPU disabled, it checked all four saved runs, an untraced run with no completed inputs, keyboard focus, and the expanded timeline at 320 px. All 69 Deno tests passed.

### Matching slice requests across burst gates

**Compare slice requests** lines up the same position in the 72-request schedule for both runs. The picker shows the request number, slice height, and scheduled time. Switching run order holds that scheduled request in view. The table separates the delay from scheduled time to actual input from the recorded response, which starts at the actual input. It reports the signed difference in total response when both gates completed the request.

A superseded request has no submission or completion time. A frame still pending at the deadline can retain its input-to-submission time. Select either outcome to inspect the same input in that run’s timeline. The lab derives these measurements from the captures in both live and reopened comparisons. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome checked the displayed timings against a fresh Radeon pair and saved comparisons opened without WebGPU. It verified all four outcomes, selection across run orders, and keyboard navigation into each timeline. The request table wraps long outcomes at 320 px, where the growth batch selector now spans the control grid. All 71 Deno tests passed.

### Mapping completions across burst gates

The completion map counts each scheduled request once. It marks completion by both gates, combined only, ordinary only, or neither. Only requests with a recorded completed frame count. The difference in completed inputs is the ordinary-only count minus the combined-only count, so equal totals can still include different completed requests.

The six rows follow the recorded burst schedule. A cell selects the same input as the **Scheduled request** picker, which then shows both recorded outcomes and their available timings. Changing the run order updates the counts and map while keeping that request selected. The lab derives the map from the captures for both live and saved comparisons. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome matched all 72 cells and the category counts to a fresh Radeon pair and to saved two- and four-run files in the WebGPU-free preview. It checked both selection controls, keyboard navigation, and the six-row grid at 320 px. All 72 Deno tests passed.

### Comparing response times for jointly completed requests

The paired response view matches requests by scheduled position and includes an input only when both runs recorded a completed frame. It takes each run’s time from actual input to frame completion, subtracts combined from ordinary, then summarizes those per-request changes. It shows how many of the 72 requests contributed, the median and observed range, and which gate finished sooner. Direction counts use the recorded values before display rounding.

Each plot row corresponds to one burst. Negative values place the ordinary gate’s faster responses to the left of zero. Choosing an input in the completion map or picker highlights its point when both runs completed it. If the pair has no shared completions, the sample count remains visible and there are no statistics or points. The view derives everything from the recorded captures in either run order. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome checked the numerical summary and every plotted position against a fresh Radeon pair and a saved four-run comparison opened without WebGPU. It checked a single exact tie, a pair with no shared completions, selection from the map and picker, and the layout at 320 px. All 74 Deno tests passed.

### Breaking down paired response by phase

The phase table reports the median and range of ordinary-minus-combined changes for input to completion, input to submission, and submission to completion. Each row uses the same jointly completed requests. The two phase changes sum to the total change for an individual request within timestamp precision. Each row takes the median of its own per-request changes.

**Plot phase** switches the points and direction counts while keeping the selected request highlighted. The horizontal scale includes the largest absolute change in all three views for that pair. Changing run order keeps the selected phase and request. A pair with no shared completions shows its sample count. [Lab playback panel](../crystal-web/index.html#playback-capture)

Chrome matched all three phase summaries, direction counts, and plotted positions to the captures from a fresh Radeon pair and both orders of a saved comparison without WebGPU. It checked keyboard selection, a tied total with offsetting phase changes, an empty overlap, and the layout at 320 px. All 74 Deno tests passed.

### Comparing response phases across archived Radeon repeats

The case study uses the existing 24 pairs of 128³ Radeon runs. It matches requests by scheduled position and computes ordinary-minus-combined changes for requests completed by both gates. Each dot is the median change within one pair. Each diamond takes the median across the 12 pair medians at that chart interval, giving every repeat equal weight regardless of how many requests it completed. The selected pair shows its count, median, and range for all three timings. [Radeon phase plots](../crystal-web/paired-profile-study.html#burst-paired-experiment)

| Chart interval | Shared completions per pair | Input to completion | Input to submission | Submission to completion |
| --- | ---: | ---: | ---: | ---: |
| 125 ms | 30–41 | −0.35 ms | −0.10 ms | −0.25 ms |
| 500 ms | 35–44 | +0.35 ms | +0.05 ms | +0.25 ms |

The table reports the median of each phase’s pair medians. The typical matched change was under 0.4 ms in magnitude at both intervals. The earlier p95 comparisons used the completed requests from each run and showed median increases of 3.9 ms and 2.0 ms. The two views describe the center of the matched changes and the tail of each run’s observed responses. [Raw archive](../crystal-web/burst-paired-study-data.json)

Chrome checked all 72 new points, the six phase and cadence medians, and the selected measurements for all 24 pairs against the archive. It verified keyboard selection at 320 px, both individual trace downloads, and the full archive without WebGPU. A selected trace restored and recorded again on Radeon. All 74 Deno tests passed.

### Inspecting the requests behind archived p95

Each gate’s p95 ranks its own completed responses. The inspector takes that ranked request’s scheduled index, then reads both runs at that same position. It shows the actual delivery delay, submission and completion phases, and whether the other run completed, superseded, or still had work pending for the request. An outcome opens that run’s recorded timeline at the same input. [Radeon p95 inspection](../crystal-web/paired-profile-study.html#burst-paired-experiment)

| Chart interval | Same request at p95 | Combined p95 completed by both | Ordinary p95 completed by both |
| --- | ---: | ---: | ---: |
| 125 ms | 0 of 12 | 11 of 12 | 10 of 12 |
| 500 ms | 0 of 12 | 11 of 12 | 10 of 12 |

For the ten jointly completed ordinary p95 requests at each interval, the median ordinary-minus-combined change was +0.40 ms before submission and +7.10 ms after submission at 125 ms. At 500 ms it was −0.70 ms before submission and +3.65 ms after submission. The ordinary gate took longer after submission on each of these 20 requests. This comparison selects the requests that ranked at p95 in the ordinary run and then uses the same requests in the combined run. [Raw Radeon captures](../crystal-web/burst-paired-study-data.json)

Chrome independently ranked all 48 p95 inputs and checked the inspector timings and overlap counts without WebGPU. It verified keyboard jumps, the trace for a superseded input, expanded gate evidence at 320 px, and the archive downloads. The selected trace replayed on Radeon. All 75 Deno tests passed.

### Matching chamber frame work at p95

The inspector links a scheduled request to the unique chamber frame with the same recorded submission and completion timestamps. It reports the trace frame number, growth step count, and recorded chart sample flag for each gate. A submitted frame can still match with completion pending. Missing or ambiguous matches leave the frame fields unavailable. The capture timeline marks the matching frame and identifies it by number. [Radeon p95 inspector](../crystal-web/paired-profile-study.html#burst-paired-experiment)

| Chart interval | Traced pairs of jointly completed ordinary p95 requests | More steps under ordinary | Chart sampled only under ordinary | Same steps and chart flag |
| --- | ---: | ---: | ---: | ---: |
| 125 ms | 10 of 10 | 6 | 3 | 4 |
| 500 ms | 10 of 10 | 8 | 3 | 1 |

The growth and chart counts can overlap. All five matches with the same step count and chart flag still took 0.9–5.2 ms longer from submission to completion under ordinary. The recorded interval includes queue work and delivery of the browser completion callback. The two work fields describe what was submitted on those frames. [Raw Radeon captures](../crystal-web/burst-paired-study-data.json)

Chrome independently matched frame fields for all 48 archived p95 requests, checked the cadence counts, and verified that the timeline marks the correct frame or leaves the request unmarked when it was superseded. The archive and saved lab comparisons worked without WebGPU, including the 320 px layout. A downloaded trace replayed on Radeon. All 77 Deno tests passed.

### Timing slice frames on the GPU

**Trace GPU time for slice frames** opts into WebGPU timestamp queries when the adapter exposes them. For a frame carrying a scheduled slice request, Rust writes the first timestamp when its first compute or render pass starts and the last when its final compute or render pass ends. This includes any growth and chart passes in between. The same submission resolves the two timestamps into an aligned slot, and the lab maps all used slots after the capture window. The browser’s submission-to-completion measurement includes the resolve and callback delivery. [wgpu timestamp queries](https://docs.rs/wgpu/30.0.2/wgpu/struct.FeaturesWebGPU.html#associatedconstant.TIMESTAMP_QUERY)

Version 5 and 6 traces carry optional GPU duration fields and keep their existing schema. A zero-width timestamp result or unavailable readback displays a dash. The lab records ordinary traces when timestamp queries are unavailable. Measurements can be compared in the request table and timeline, including when a saved file is opened without WebGPU.

Chrome recorded one gate pair per adapter from the saved 128³ Halite setup with its 500 ms GPU-resident chart. Radeon returned positive spans for 94 of 94 submitted slice frames. GeForce returned them for 87 of 96. The table compares the same request under both gates, using a p95 request from each pair. [Radeon captures](frame-timing-examples/radeon-timed-gate-pair.json) · [GeForce captures](frame-timing-examples/geforce-timed-gate-pair.json)

| Adapter and selected request | Combined GPU span | Ordinary GPU span | Combined submission to completion | Ordinary submission to completion |
| --- | ---: | ---: | ---: | ---: |
| Radeon, combined p95 request 14 | 12.386 ms | 12.517 ms | 19.3 ms | 14.8 ms |
| GeForce RTX 5070 Ti, ordinary p95 request 54 | 0.328 ms | 6.095 ms | 3.0 ms | 8.7 ms |

Both Radeon frames ran one growth step. Both GeForce frames ran eight. These examples record each GPU span and its browser completion interval for the same submission. The archived Radeon repeats predate GPU timestamps.

The optimized Wasm build ran in Chrome on both adapters. Chrome checked that every timestamp slot in the saved examples belongs to a submitted slice request and that reopening a pair preserves the exact GPU spans in the request table and timeline at 320 px. It also recorded and exported a regular trace with timestamp queries unavailable. The benchmark runner’s `--gpu-timestamps` flag recorded positive spans on Radeon with the packed-readback chart. All 79 Deno tests passed.

### Repeating the GPU timestamp comparison across cadences

Chrome 158 recorded four gate pairs for each adapter and chart interval. The blocks ran in Radeon 125 ms, GeForce 500 ms, Radeon 500 ms, and GeForce 125 ms order. Each block used `--compare-gate-evidence --gpu-timestamps --repeats=4` and alternated which gate ran first. Each run started at step 96 on the saved 128³ Halite field and issued 72 requests with the same 833 × 468 chamber and 815 × 242 GPU-resident chart. [Case study](../crystal-web/paired-profile-study.html#burst-paired-timestamp-experiment) · [Raw archive](../crystal-web/burst-timestamp-cadence-data.json)

The analysis joins both completed frames at the same scheduled request and requires a positive GPU span from each trace. It computes ordinary-minus-combined differences for both the GPU span and the browser interval on that identical set. A pair contributes one median per measurement. The table shows the median and range of those four pair medians.

| Adapter | Chart interval | Timed / shared | GPU pass change, median (range) | Browser completion change, median (range) |
| --- | ---: | ---: | ---: | ---: |
| Radeon | 125 ms | 151 / 151 | −0.08 ms (−0.26 to +0.07) | +0.13 ms (−0.20 to +1.00) |
| Radeon | 500 ms | 165 / 165 | −0.02 ms (−0.29 to +0.16) | +0.10 ms (−0.85 to +0.70) |
| GeForce RTX 5070 Ti | 125 ms | 155 / 182 | 0.00 ms (0.00 to 0.00) | +0.40 ms (+0.30 to +0.90) |
| GeForce RTX 5070 Ti | 500 ms | 139 / 181 | 0.00 ms (−0.33 to +0.03) | −0.73 ms (−1.90 to +1.20) |

Of the 610 timed requests, 464 had the same growth step count and chart sample flag under both gates. At 125 ms on GeForce, all four pairs had a zero median GPU span change and a higher median browser completion interval under ordinary. At 500 ms its median browser interval change reversed sign, with repeat medians from −1.90 to +1.20 ms. All runs used timestamp instrumentation, and the case study reports the same-work count alongside measurement coverage.

Chrome independently checked all 32 plotted values, the cadence medians, and the coverage counts against the saved frames. Both adapter views use the same axis. It verified keyboard selection at 320 px and the complete archive download without WebGPU. All 80 Deno tests passed.

### Measuring the cost of GPU timestamps

The runner’s `--compare-timestamp-overhead` mode holds the saved growth batch fixed and records traces with GPU timestamps off and on. Four pairs at each interval alternate which mode runs first. Both modes restore the same 128³ Halite field at step 96, use the combined gate and GPU-resident chart, and issue 72 requests. The blocks ran in Radeon 125 ms, GeForce 500 ms, Radeon 500 ms, and GeForce 125 ms order. [Overhead study](../crystal-web/paired-profile-study.html#burst-paired-overhead-experiment) · [Raw archive](../crystal-web/burst-timestamp-overhead-data.json)

Each pair compares the browser submission-to-completion interval at scheduled requests completed in both runs. Its throughput difference uses each full six-second run. Both differences are timestamped minus trace-only. The treatment adds timestamp writes and resolves to slice frames, with a single readback after the capture window. The adaptive gate uses measured completion times during both runs, so its batch decisions can also change under instrumentation.

| Adapter | Chart interval | Shared completions | Browser completion change, median (range) | Growth change, median (range) |
| --- | ---: | ---: | ---: | ---: |
| Radeon | 125 ms | 163 | +0.33 ms (0.00 to +0.40) | +5.83 steps/s (+0.83 to +12.00) |
| Radeon | 500 ms | 162 | 0.00 ms (−0.60 to +0.60) | −6.42 steps/s (−22.67 to +10.00) |
| GeForce RTX 5070 Ti | 125 ms | 178 | +0.92 ms (+0.80 to +1.30) | −1.00 steps/s (−3.33 to +3.50) |
| GeForce RTX 5070 Ti | 500 ms | 178 | +0.15 ms (−1.00 to +0.70) | 0.00 steps/s (−1.00 to 0.00) |

Every pair contributed a browser timing median from shared completions. All four GeForce pairs at 125 ms took longer from submission to completion with timestamps on. Radeon at 125 ms grew faster and completed one to three fewer requests in every timestamped repeat. At 500 ms its throughput changes ranged from −22.67 to +10.00 steps/s across the four repeats.

Chrome independently calculated all 32 plotted values and verified the archive download, adapter selection by keyboard, and 320 px layout without WebGPU. The earlier cadence panel and single-run timestamp replay also passed. All 81 Deno tests passed.

### Matching submitted work in the timestamp overhead study

The four-step control uses the same saved 128³ Halite setup, chart cadences, and 72-input burst sequence as the adaptive overhead experiment. Both runs use a fixed four-step growth batch. Each adapter and cadence has four fresh pairs that alternate which mode runs first. Chrome ran the blocks in Radeon 125 ms, GeForce 500 ms, Radeon 500 ms, and GeForce 125 ms order. The runner uses `--compare-timestamp-overhead --repeats=4` with the saved four-step setting. [Four-step study](../crystal-web/paired-profile-study.html#burst-paired-fixed-experiment) · [Raw archive](../crystal-web/burst-timestamp-fixed-work-data.json)

The first timing comparison uses all requests completed in both runs. The matching-work comparison also requires an exact traced frame in each run with the same recorded growth step count and chart sample flag. It includes redraws with zero steps, growth without a chart sample, and frames with a chart sample. Each pair contributes a median of its timestamped-minus-trace-only changes. Throughput uses each full six-second run.

| Adapter | Chart interval | Matching / shared frames | All shared completion change | Matching-work completion change, median (range) | Throughput change, median (range) |
| --- | ---: | ---: | ---: | ---: | ---: |
| Radeon | 125 ms | 79 / 130 | +0.32 ms | +0.33 ms (−0.30 to +0.90) | −0.33 steps/s (−1.33 to +2.67) |
| Radeon | 500 ms | 106 / 155 | −0.35 ms | −0.15 ms (−0.45 to +0.40) | +0.33 steps/s (−2.00 to +1.33) |
| GeForce RTX 5070 Ti | 125 ms | 231 / 276 | −0.05 ms | −0.10 ms (−0.25 to +0.30) | 0.00 steps/s (−0.67 to +2.00) |
| GeForce RTX 5070 Ti | 500 ms | 225 / 284 | −0.10 ms | −0.07 ms (−0.15 to 0.00) | −0.67 steps/s (−0.67 to +2.00) |

The matching-work sample contains 624 redraws, 15 growth frames without chart sampling, and two chart frames. All 225 GeForce matches at 500 ms were redraws, and 230 of 231 were redraws at 125 ms. The medians mainly describe the redraw path. The case study includes the frame counts so each result can be read alongside its sample.

Chrome independently checked all 48 plotted values and the frame-type counts against the raw traces, including keyboard selection at 320 px and the archive download without WebGPU. The earlier adaptive overhead study also passed. All 82 Deno tests passed.

### Targeting growth and chart frames

The Growth frames sequence uses ten half-second scheduling windows. Each window opens a request for the next eligible growth frame without a chart sample, followed by a request for the next eligible growth frame with a chart sample. The lab applies the slice when that frame submits and advances the sequence on a successful draw. It keeps the normal growth and chart cadence, requires a fixed batch and the GPU-resident chart, and records frame traces automatically. Capture validation checks that each submitted request reached the intended kind of work.

Chrome ran four fresh pairs per adapter and interval with 128³ Halite restored to step 96 and four simulation steps per batch. It ran Radeon at 125 ms, GeForce at 500 ms, Radeon at 500 ms, then GeForce at 125 ms. Each block alternated whether timestamped or trace-only went first. The runner accepts an individual Growth frames capture with `--compare-timestamp-overhead --repeats=4`. [Growth-frame study](../crystal-web/paired-profile-study.html#burst-paired-growth-experiment) · [Raw archive](../crystal-web/burst-timestamp-growth-data.json)

Each measurement is the change in browser submission-to-completion time with timestamps enabled. The study matches the same planned request in the two runs and calculates one median for each frame type within each pair. The requests enter at frame preparation. These timings cover GPU queue work and browser completion notification, and do not include waiting for the frame to become eligible.

| Adapter | Chart interval | Growth without chart, median (range) | Growth with chart, median (range) |
| --- | ---: | ---: | ---: |
| Radeon | 125 ms | −0.13 ms (−0.50 to +1.30) | 0.00 ms (−0.90 to +0.80) |
| Radeon | 500 ms | +0.12 ms (−0.75 to +1.45) | +0.85 ms (−0.40 to +2.40) |
| GeForce RTX 5070 Ti | 125 ms | +0.07 ms (−0.35 to +0.60) | −0.02 ms (−0.05 to +0.30) |
| GeForce RTX 5070 Ti | 500 ms | +0.50 ms (−0.20 to +1.45) | +0.23 ms (−0.35 to +1.30) |

All 320 targets matched across the paired runs, including 160 with a chart sample. The corresponding timestamped frames all recorded a positive GPU span. Radeon chart frames at 500 ms had the largest median increase and the widest range. Three of those four pairs took longer with timestamps enabled. Every adapter, interval, and frame type had at least one positive and one negative repeat median.

Chrome independently checked all 32 plotted values and the coverage counts against the raw traces, with keyboard selection at 320 px and the archive download available without WebGPU. The runner reopened and replayed both a measured Growth frames capture and an earlier burst capture. All 83 Deno tests passed.

### Summarizing the scheduling tradeoffs

The case study now opens with three scheduling decisions. The 160³ batch comparison shows the throughput and p95 tradeoff between eight-step and Adaptive growth on each GPU. The 128³ cadence sweep shows actual chart update rates and the Radeon frame-time gate’s p95 change at 125, 250, and 500 ms. The timestamp comparison keeps the median and repeat range visible for each adapter, interval, and kind of growth frame. Each table names its workload and repeat count and links to its detailed plots and full capture archive. [Scheduling overview](../crystal-web/paired-profile-study.html#scheduling)

The overview renders directly from HTML. Its comparison links open the existing charts, including the collapsed cadence and timestamp experiments. The values retain their original timing boundaries. Batch and cadence p95 measure from slice input to completion. Timestamp overhead measures from queue submission to the browser completion callback.

Chrome independently recalculated all 41 displayed values from the three archives. It verified keyboard access to the comparisons and checked that all three downloads matched the original files without WebGPU. The overview fit at 320, 768, 1024, and 1440 px. All 83 Deno tests passed.

### Replaying the batch comparison from the case study

The scheduling overview links to the lab’s guided replay. It loads repeat 1 from the original Radeon archive for eight-step and Adaptive growth. Each column shows growth steps per second, p95, and completed slice requests from that individual capture. The archived captures and their timelines are available on the preview without WebGPU. [Batch comparison](../crystal-web/paired-profile-study.html#scheduling-batches) · [Guided replay](../crystal-web/index.html?replay=halite-batches#batch-replay)

**Run both settings** restores the same 160³ Halite field to step 96 for each run. It matches the 833 × 468 canvas and 815 × 242 GPU-resident chart at 250 ms. Each six-second window issues the original 30 steady slice requests. The replay uses the lab’s existing capture workspace and skips GPU timestamp instrumentation to match the original protocol. The local table publishes after both runs finish. Its p95 links and JSON downloads use the same capture data as the timeline.

Chrome replayed the pair on the RTX 5070 Ti and integrated Radeon, checked both downloaded runs against the saved settings, and verified the p95 timeline links. Cancelling during the second run released the controls and allowed a fresh pair. The archived comparison worked without WebGPU at 320 px. The existing two- and four-run burst gate flows passed, along with all 83 Deno tests.

### Showing three minerals on one grid

The case study uses a capture from the three-mineral renderer to introduce the three dissolved and solid pairs stored in each voxel. It explains the shared attachment capacity and the center-plus-six-face stencil. The lab’s three-mineral view links directly to the study. The study links back to the same preset at the chamber, growth trials, or benchmark. [Shared chamber study](../crystal-web/paired-profile-study.html#shared-chamber)

The matched gains come from the original direct GPU 64³ trials at 18° with all dissolved levels at 0.64. The native performance comparison uses the 64³ pre-grown field, a direct 32 × 2 × 2 dispatch, 24 growth steps per sample, and 11 timed samples per variant. The archive preserves the output of two trial runs and two pre-grown tuning sweeps. The large Vulkan timing difference and the small Direct3D 12 difference describe the tested RTX 5070 Ti and driver. [Native reports](../crystal-web/shared-chamber-study-data.json) · [Stencil profiling method](#profiling-the-three-mineral-stencil)

Chrome checked the displayed values against the native reports and verified the download, keyboard links, and the 320 px preview without WebGPU. The linked lab reproduced the three solid gains on the RTX 5070 Ti, opened the fluorite difference map, and passed CPU validation in the direct and tiled browser benchmark. The default lab and the Halite replay preview still opened at their existing routes. All 83 Deno tests passed.

### Capturing shared growth at fixed steps

The case study pairs a surface render with a dissolved-fluorite cutaway at steps 0, 24, 64, and 120. All eight images use the same camera and 960 × 540 canvas. The 64³ chamber has one seed of each mineral, an 18° lattice rotation, and initial dissolved levels of 0.64. Every cutaway passes through the center at y = 0. The gallery updates both views together and shows solid gained since seeding in model units. [Growth gallery](../crystal-web/paired-profile-study.html#chamber-progression)

The recorder advances one WebGPU chamber to each exact step and waits for the frame to present before capturing it. It renders the cutaway with zero additional growth steps and checks that all three inventories match the preceding surface frame. A second run on the RTX 5070 Ti reproduced the eight JPEGs byte for byte and returned identical inventories. The largest recorded absolute relative inventory drift was 6.76 × 10⁻⁹. [Recorder](../capture-chamber-progression.js) · [Capture recipe and inventories](../crystal-web/chamber-progression-data.json)

Chrome verified all four image pairs and their solid gains without WebGPU. Rapid keyboard changes ignored older image loads, and a failed cutaway kept the previous pair available. The 320 px layout and recipe download passed, as did the existing chamber links and native-report download. All 83 Deno tests passed.

### Verifying the local portfolio walkthrough

The build started from a clean Git export of `c2970ca`. The installed Rust 1.100.1 toolchain built the locked dependencies from its local cache, and `wasm-bindgen` 0.2.127 generated the JavaScript and Wasm. The first sandboxed link returned a permission error. The same build command completed on a local retry outside the sandbox. The README’s Deno server returned the new Wasm byte for byte with the `application/wasm` content type. [Local build and walkthrough](../README.md#run-the-3d-lab-locally)

Chrome followed the site links through the live three-mineral chamber, the fluorite cutaway, all four gallery stages, and the guided Halite replay. The RTX 5070 Ti walkthrough also completed the shared-growth trials, selected the fluorite difference map, and passed the direct and tiled browser benchmark against the CPU. On both the RTX 5070 Ti and integrated Radeon, all 30 slice inputs completed in each of the eight-step and Adaptive runs. The two local JSON exports per adapter matched the saved workload settings and displayed timings. Each p95 link opened the corresponding request in the timeline.

The 320 px preview exposed the gallery, recipe download, archived comparison, and p95 timeline without WebGPU. Running the documented recorder against the fresh package reproduced all eight JPEGs byte for byte and returned identical inventories. All 83 Deno tests passed from the clean source export.

### Opening the portfolio lab

The opening screen now links directly to the shared chamber and its GPU measurements. A card uses the recorded step-120 fluorite cutaway to lead into the four-stage gallery. The live viewer sits beneath these actions. On narrow screens the cutaway becomes a thumbnail beside the gallery link. [Portfolio walkthrough](../README.md#try-the-portfolio-walkthrough)

The lab starts in Halite. **Open the shared chamber** loads the three-mineral preset. When that preset is active, the same link scrolls to the live viewer and preserves the current field.

Chrome checked the three entry links by keyboard at 320 px in preview mode and verified the live chamber jump on the GeForce. The full walkthrough then ran from the new opening on both GPUs. Each Halite batch run completed 30 of 30 slice inputs. The gallery and archived replay worked at 320 px without WebGPU. All 83 Deno tests passed.

### Inspecting growth workgroups

The case study links to a workgroup explorer below the live benchmark. It follows the growth shader's 32 × 2 × 2 direct and 16 × 4 × 4 tiled launch shapes. Readers choose a grid edge, a near or far corner, and one layer of the padded shared-memory tile. The diagram marks interior writes, lanes that stage and exit, face loads, and untouched slots. A cell tooltip gives its field coordinate and the coordinate read when the shader clamps an edge. [Workgroup explorer](../crystal-web/index.html#workgroups)

The whole-grid counts use the same ceiling division as the Rust dispatcher. Each direct update requests seven voxels. Each tiled group requests 256 interior voxels and 288 face voxels before its barrier, including when the group extends past the grid. At 64³ the tiled path averages 2.125 requests per update. At 65³ it averages 2.862, and the far corner writes one voxel after staging the same 544 positions. The browser benchmark measures actual time separately from these modeled requests.

Chrome checked all four grid sizes against the Rust launch shapes, including clamped face coordinates and keyboard changes to the selected grid and layer. The explorer fit at 320 px in preview mode without WebGPU. The live shared-chamber benchmark reported both displayed workgroup shapes and passed CPU validation. All 85 Deno tests passed.

### Timing growth across the tile boundary

The WebGPU sweep compared the shipped 32 × 2 × 2 direct kernel with the 16 × 4 × 4 tiled kernel for the three-mineral chamber. Each grid started from its own 96-step scalar field at 18° with all three dissolved levels set to 0.64. Each path advanced 24 steps per sample, with one warm-up and five timed samples. The grid order rotated across three fresh Chrome sessions per adapter, and the kernel order alternated within each repeat. The first trial used Chrome’s standard timestamps and quantized GPU spans to 65.536 µs. The archive uses detailed timestamps for all six repeats. [Recorder](../benchmark-growth-boundary.js) · [Benchmark reports](../crystal-web/growth-boundary-data.json)

| Grid | GeForce direct | GeForce tiled | Radeon direct | Radeon tiled |
| --- | ---: | ---: | ---: | ---: |
| 63³ | 0.216 ms | 0.279 ms | 35.734 ms | 29.095 ms |
| 64³ | 0.212 ms | 0.289 ms | 34.433 ms | 29.830 ms |
| 65³ | 0.285 ms | 0.351 ms | 36.339 ms | 32.022 ms |

The table shows the median of three repeat medians for each 24-step GPU pass. Direct led on GeForce and tiled led on Radeon at all three sizes. From 64³ to 65³, modeled tiled loads per update rose 35%. The tiled pass grew 21% on GeForce and 7% on Radeon, with overlapping repeat ranges on Radeon. The direct dispatcher also grew from 2,048 to 3,267 workgroups. These timings include the combined effects of more voxels, the changed dispatch shape, and how each GPU executes the requests. [Growth boundary chart](../crystal-web/paired-profile-study.html#growth-boundary)

The 18 grid runs passed both GPU paths’ CPU comparison and inventory checks. The largest absolute field error was `1.22e-6`, and the largest relative inventory drift was `7.45e-9`.

Chrome checked both adapters’ medians and ranges against the downloaded archive, followed the links between the study and the workgroup explorer by keyboard, and verified the 320 px layout without WebGPU. All 85 Deno tests passed.

### Running the boundary sweep in the lab

The case study opens the live benchmark with the three-mineral chamber, pre-grown starting field, and 63³, 64³, and 65³ grid set selected. The visitor starts the sweep and can switch between GPU pass and wall time. Each grid card shows the tiled workgroup count and modeled requests per voxel update. The live sweep takes five timed samples per kernel and grid with the browser’s available timestamp precision. The archived chart uses three repeats and Chrome’s detailed timestamps. [Live boundary benchmark](../crystal-web/index.html?benchmark=boundary#benchmark) · [Recorded measurements](../crystal-web/paired-profile-study.html#growth-boundary)

The lab uses its existing workgroup math, solver benchmark, and validation for both grid sets. Results stay cached by experiment, starting field, and grid edge, so both sets share the 64³ result. Exports include the active grid set, and saved comparisons find matching cached results across both sets.

Chrome ran all three pre-grown grids on the RTX 5070 Ti and integrated Radeon and validated both exports. The GeForce run also covered a single fresh 65³ benchmark, shared 64³ caching, and comparing all three saved boundary grids while the scaling set was selected. A separate check ran the Halite scaling sweep and compared it with an earlier export. The links worked by keyboard in the 320 px preview without WebGPU. All 85 Deno tests passed.

### Measuring dispatch padding on a fixed field

The native control keeps the same 64³ storage buffers, uniforms, three-mineral seed recipe, and shader pipelines. It prepares one 96-step scalar snapshot and restores it before each sample. The four paths rotate across sample rounds and run for 24 steps with one warm-up and 11 timed samples. The direct dispatch goes from 2,048 to 3,267 workgroups. The tiled dispatch goes from 1,024 to 1,445 workgroups, adding 229,024 modeled voxel requests per step before caching. [Benchmark command](../README.md#paired-profile-performance-case-study) · [Recorded results](../crystal-web/dispatch-padding-data.json)

| RTX 5070 Ti backend | Direct normal → padded | Tiled normal → padded |
| --- | ---: | ---: |
| Vulkan | 0.205792 → 0.204480 ms | 0.264576 → 0.273088 ms |
| Direct3D 12 with DXC | 0.261248 → 0.274496 ms | 0.573664 → 0.692832 ms |

The table shows the median of three repeat medians. The tiled pass rose 3.2% on Vulkan and 20.8% on Direct3D 12. The direct pass changed by less than 1% on Vulkan and rose 5.1% on Direct3D 12. Each padded workgroup lies wholly outside the 64³ field, so the control holds voxel updates and storage strides constant. A true 65³ dispatch also updates 12,481 more voxels and uses different storage strides. [Case study](../crystal-web/paired-profile-study.html#dispatch-padding)

The benchmark checked every path in a separate untimed dispatch. Each padded field matched the corresponding normal GPU output byte for byte. The largest difference from the CPU was `7.75e-7` and the largest relative inventory drift was `4.38e-9`.

The original native Vulkan chamber benchmark still validated. Chrome ran the boundary sweep from the rebuilt Wasm package and validated all three grids on the GeForce. It matched the static case-study table to the six reports and checked the 320 px layout without WebGPU. All 18 Rust and 85 Deno tests passed.

### Comparing a direct boundary pass

The split path runs existing 16 × 4 × 4 tiled workgroups over the largest aligned box starting at the origin. One 128-lane direct dispatch packs the rest into three disjoint slabs. It takes the outer Z slices first, then the remaining Y rows, then the remaining X columns. The tiled halo still reads from the full grid. Both dispatches read the same source field and write to separate regions in the destination. After the two dispatches, the next step reads the completed field. At 64³ the path uses a single tiled dispatch. [Benchmark command](../README.md#paired-profile-performance-case-study) · [Native reports](../crystal-web/direct-boundary-data.json)

| Backend | Grid | Direct | Tiled | Split |
| --- | ---: | ---: | ---: | ---: |
| Vulkan | 63³ | 0.201472 ms | 0.261216 ms | 0.315008 ms |
| Vulkan | 64³ | 0.205632 ms | 0.263776 ms | 0.263072 ms |
| Vulkan | 65³ | 0.230016 ms | 0.304000 ms | 0.324224 ms |
| Direct3D 12 with DXC | 63³ | 0.262656 ms | 0.565760 ms | 0.531456 ms |
| Direct3D 12 with DXC | 64³ | 0.261184 ms | 0.573440 ms | 0.573248 ms |
| Direct3D 12 with DXC | 65³ | 0.330976 ms | 0.740512 ms | 0.634016 ms |

The RTX 5070 Ti ran three repeats per backend with a rotating grid order. Each path restored the same 96-step CPU field for one warm-up and 11 timed samples per grid. The table shows the median of three repeat medians for each 24-step GPU pass. At 65³, the split reduces modeled loads from 786,080 to 644,423 per step. Compared with full tiling, its GPU pass took 14.4% less time on Direct3D 12 and 6.7% more time on Vulkan. At 63³ on Direct3D 12, modeled loads rose 63.0% and GPU pass time fell 6.1%. Direct was fastest across all six backend and grid combinations. [Case study](../crystal-web/paired-profile-study.html#direct-boundary)

The coverage check fills the destination with NaNs before a one-step run and checks that every voxel contains finite mineral inventories afterward. All 18 measured grids passed coverage, CPU and inventory checks. Every split field matched its fully tiled field byte for byte. The largest absolute CPU error was `1.22e-6`, and the largest relative inventory drift was `4.64e-9`. A 12³ Vulkan run also passed with all work assigned to the boundary dispatch.

Chrome checked the case-study table against the downloadable archive and verified the 320 px layout without WebGPU. The rebuilt browser package validated all three live boundary grids on the GeForce. The existing native padding control and all 18 Rust and 85 Deno tests passed.

### Exploring the split dispatch

The explorer switches between a single tiled workgroup and a cross-section of the split dispatch. The split view projects the aligned interior and the Z, Y, and X slabs in shader packing order. The map uses the regions’ actual voxel dimensions, and its grid lines mark tile boundaries. At 65³ it opens on Z = 63, where the X and Y slabs appear as thin strips. **Show outer layer** moves to Z = 64, which belongs entirely to the Z slab. [Split explorer](../crystal-web/index.html?workgroups=split&workgroup-grid=65#workgroups)

The table compares full tiling with the split for the current grid. At 65³ the split divides its work between 1,024 tiled groups and 98 direct groups for the 12,481 boundary voxels. It models 644,423 loads per step compared with 786,080 for full tiling. At 63³ the split assigns 77,247 voxels to direct reads and models 63% more loads than full tiling. At 64³ both paths use the same tiled dispatch. The case study links directly to the 65³ split, and the explorer links back to the measured GPU pass times. [Native results](../crystal-web/paired-profile-study.html#direct-boundary)

Two Deno tests check the counts against the native benchmark archive and verify that the projected regions cover each tested slice exactly once. Chrome checked all five grid presets, keyboard navigation between the case study and explorer, the original tiled diagram, and the 320 px layout without WebGPU. The live GeForce chamber benchmark and all 87 Deno tests passed.

### Measuring the split on integrated Radeon

The native benchmark now accepts a unique `WGPU_ADAPTER_NAME` match on the enabled backend. This selected `AMD Radeon(TM) Graphics` for three repeats per backend. The runs used the same pre-grown 63³, 64³, and 65³ fields, rotating grid order, one warm-up, and 11 timed samples per path. The table shows the median of three repeat medians for each 24-step GPU pass. [Radeon reports](../crystal-web/direct-boundary-radeon-data.json) · [Case study](../crystal-web/paired-profile-study.html?boundary-adapter=radeon#direct-boundary)

| Radeon backend | Grid | Direct | Tiled | Split |
| --- | ---: | ---: | ---: | ---: |
| Vulkan | 63³ | 35.185 ms | 145.287 ms | 109.933 ms |
| Vulkan | 64³ | 36.771 ms | 151.868 ms | 151.180 ms |
| Vulkan | 65³ | 43.977 ms | 199.068 ms | 153.403 ms |
| Direct3D 12 with DXC | 63³ | 32.134 ms | 43.714 ms | 41.377 ms |
| Direct3D 12 with DXC | 64³ | 33.477 ms | 46.222 ms | 45.872 ms |
| Direct3D 12 with DXC | 65³ | 36.856 ms | 57.956 ms | 49.913 ms |

At 65³ the split took 22.9% less GPU time than full tiling on Vulkan and 13.9% less on Direct3D 12. Full direct led at all three sizes on both native backends. In the earlier Radeon Chrome study, full tiling led at all three sizes. At 65³ in Chrome, direct took 36.339 ms and tiled took 32.022 ms. The ranking changed between the browser and native runs. The shader compiler’s contribution remains unmeasured. [Browser Radeon measurements](#timing-growth-across-the-tile-boundary)

All 18 Radeon grid runs passed coverage, CPU, and inventory checks. Each split output matched the fully tiled output byte for byte. The largest absolute CPU error was `1.52e-6`, and the largest relative inventory drift was `4.71e-9`.

Chrome matched both adapters’ tables to their downloadable reports and checked keyboard switching, the Radeon link, and the 320 px layout without WebGPU. The native selector rejected empty, unknown, and ambiguous names. The default Vulkan benchmark still opened the GeForce and passed validation. The WebAssembly target compiled, and all 18 Rust and 87 Deno tests passed.

### Comparing FXC and DXC on Radeon

The Direct3D 12 comparison used the same benchmark binary, `AMD Radeon(TM) Graphics` adapter, and driver `32.0.21042.62`. The three pairs rotated the order of the 63³, 64³, and 65³ grids. Each case restored the 96-step CPU field for one warm-up and 11 timed samples per path. FXC reused its compiled pipelines for the last two repeats. Every sample timed 24 growth steps after pipeline creation. Wgpu’s FXC mode targets Shader Model 5.1, and its DXC mode selects a supported Shader Model 6 target. [Compiler study](../crystal-web/paired-profile-study.html#radeon-compiler) · [Compiler reports](../crystal-web/radeon-compiler-data.json)

| Grid | Direct, FXC → DXC | Tiled, FXC → DXC | Split, FXC → DXC |
| --- | ---: | ---: | ---: |
| 63³ | 31.594 → 31.859 ms | 33.718 → 43.443 ms | 33.051 → 40.439 ms |
| 64³ | 33.591 → 33.125 ms | 34.748 → 45.727 ms | 34.469 → 46.034 ms |
| 65³ | 36.531 → 36.827 ms | 45.238 → 57.319 ms | 40.501 → 49.119 ms |

The median of three repeat medians changed by less than 1.4% for direct reads at every grid size. Switching from FXC to DXC increased full tiled GPU time by 26.7% to 31.6% and split GPU time by 21.3% to 33.5%. Direct led the medians at every grid size under both native modes. The archive includes the benchmark hash, compiler library versions, acquisition order, and per-run GPU and wall-time ranges.

All 18 grid runs passed coverage, CPU, and inventory checks. Each split field matched its fully tiled field byte for byte within the same compiler mode. The largest absolute CPU error was `1.37e-6`, and the largest relative inventory drift was `4.63e-9`.

Chrome matched the chart values, whiskers, and signed changes to the archive at all three grid sizes. Keyboard selection preserved the shared timing axis, and the chart and download worked at 320 px without WebGPU. All 87 Deno tests passed.

### Timing growth pipeline startup on Radeon

The `--chamber --startup` command follows the same instance, device, and pipeline creation calls as the direct-boundary benchmark. It measures host wall time for instance creation, adapter selection, device and queue setup, shader modules and layouts, each of the five pipeline creation calls, and validation. The total runs from the start of instance creation to the last successful pipeline validation. Two fresh processes per compiler ran on the integrated Radeon with Direct3D 12 driver `32.0.21042.62`, and the compiler order reversed in the second pair. The existing OS and driver caches were available throughout. [Startup study](../crystal-web/paired-profile-study.html#radeon-startup) · [Startup reports](../crystal-web/radeon-startup-data.json)

| Median host phase | FXC | DXC |
| --- | ---: | ---: |
| Instance setup | 26.314 ms | 37.234 ms |
| Adapter selection | 504.316 ms | 360.575 ms |
| Device and queue | 79.074 ms | 78.053 ms |
| Halite direct | 25.821 ms | 28.412 ms |
| Halite tiled | 29.187 s | 110.598 ms |
| Chamber direct | 118.335 ms | 61.407 ms |
| Chamber tiled | 341.307 s | 283.081 ms |
| Chamber boundary | 108.526 ms | 54.544 ms |
| Modules, layout, and validation | 6.574 ms | 6.265 ms |
| Total startup | 371.363 s | 1.020 s |

The two FXC totals ranged from 352.382 to 390.344 s. The DXC range was 0.996 to 1.044 s. The two tiled pipelines accounted for 99.8% of FXC startup, with the chamber tiled pipeline alone accounting for 91.9%. All four runs passed wgpu pipeline validation. The adjacent GPU pass study measures the same pipelines after creation. [GPU execution measurements](#comparing-fxc-and-dxc-on-radeon)

Chrome verified every displayed phase, range, and total against the archive, along with the keyboard link and 320 px layout without WebGPU. The regular native split benchmark and the rebuilt WebGPU boundary sweep passed. All 18 Rust and 87 Deno tests passed.

### Starting with direct chamber growth

The native split benchmark now opens a session with the device, growth layout, and validated direct chamber pipeline. Its first benchmark request creates the tiled and boundary pipelines and stores each after validation. The session uses the same WGSL kernels and scalar checks as the eager benchmark. `--startup-direct` times startup through direct pipeline validation. Passing grid edges also records the deferred pipeline setup and benchmarks those grids after setup. [Direct-first study](../crystal-web/paired-profile-study.html#radeon-direct-startup) · [Direct-first reports](../crystal-web/radeon-direct-startup-data.json)

The startup median uses two fresh processes per compiler on the integrated Radeon. The eager baseline comes from the earlier study on the same Direct3D 12 driver with the same compiler library versions. One separate 65³ run per compiler records first-benchmark preparation and validates direct, tiled, and split growth. Pipeline preparation and GPU pass timing use separate clocks and scopes.

| Host milestone | FXC | DXC |
| --- | ---: | ---: |
| Original eager startup | 371.363 s | 1.020 s |
| Direct chamber ready | 1.076 s | 0.990 s |
| First benchmark pipeline preparation | 532.703 s | 1.446 s |

FXC reached the direct chamber pipeline in about one second and paid the tiled compilation cost when the benchmark needed it. The direct startup runs ranged from 1.036 to 1.115 s for FXC and 0.926 to 1.055 s for DXC. The first-benchmark preparation times come from single runs. Creating the tiled chamber pipeline took 532.576 s of the FXC preparation time. Both 65³ benchmarks passed coverage, CPU, and inventory checks, and each split field matched its fully tiled field byte for byte.

A Vulkan check ran two benchmarks in one native session. The first built both optional pipelines, and the second reused them. Chrome matched the case study table to both archives, verified keyboard navigation and the report download, and rendered the table at 320 pixels with WebGPU disabled. The rebuilt WebGPU lab passed its live chamber boundary sweep. All 18 Rust and 87 Deno tests passed.

### Loading tiled growth when the browser benchmarks

The browser builds three direct pipelines at startup for live growth and matched growth trials. Halite, calcite, and fluorite share the single-mineral shader. The two-mineral and three-mineral chambers each use their own shader. A solver benchmark prepares its corresponding tiled pipeline from the existing shader module before timing any samples. The lab caches each pipeline only after its WebGPU validation scope completes successfully. One benchmark holds the lab for the duration of the comparison, so a sweep shares the cache and a failed compilation can be retried. The native split benchmark uses the same validation and caching code.

A Chrome 158 check counted the WebGPU growth pipeline creations while opening a 64³ chamber on the integrated Radeon. Each build ran in three fresh browser sessions. Wall time starts after loading Wasm and ends when `create_lab` returns. The three eager runs came first, and the two wall-time ranges overlap.

| Browser build | Direct pipelines at startup | Tiled pipelines at startup | Wall time in seconds |
| --- | ---: | ---: | --- |
| Eager | 3 | 3 | 2.398, 2.155, 2.910 |
| Deferred | 3 | 0 | 2.583, 2.628, 2.572 |

Checks on the Radeon and RTX 5070 Ti ran live growth for all five experiment choices and matched chamber trials with zero tiled pipeline creations. The first benchmark for each model created one tiled pipeline. Calcite and fluorite reused halite’s pipeline, and a second chamber benchmark reused its first. Injecting an invalid mixed pipeline entry point caused the benchmark to reject, after which direct growth continued and the next benchmark successfully rebuilt the tiled pipeline. All five experiment choices passed benchmark validation on both GPUs. The live 63³, 64³, and 65³ chamber sweep on the RTX 5070 Ti created one tiled pipeline and validated all three grids. Native Vulkan mixed, chamber, and split benchmarks passed, along with all 18 Rust and 87 Deno tests.

### Measuring first and repeat pipeline preparation in Chrome

The benchmark measures host elapsed time around tiled pipeline preparation after the existing queue drain. On a miss, the interval covers pipeline creation and WebGPU validation. A hit measures the cache lookup. CPU field preparation, the warm-up, and the timed solver passes follow this interval. The benchmark records whether the pipeline was reused independently of the clock reading. [Case study](../crystal-web/paired-profile-study.html#browser-pipeline-preparation) · [Raw reports](../crystal-web/browser-pipeline-preparation-data.json)

Chrome 158 ran three fresh sessions per adapter with detailed GPU timestamps enabled. Each session ran first and repeat requests for halite, the two-mineral chamber, and the three-mineral chamber. The three sessions rotated model order. The benchmark rebuilds the same seeded 65³ field to step 96 for each request and times five samples of 24 growth steps per path after one warm-up. GPU pass durations come from WebGPU timestamps.

| Growth model | RTX 5070 Ti first request | Radeon first request |
| --- | ---: | ---: |
| Halite | 47.5 ms | 69.6 ms |
| Two minerals | 74.7 ms | 102.5 ms |
| Three minerals | 97.4 ms | 142.7 ms |

First-request cells show the median of three sessions. All 18 repeat lookups reused the tiled pipeline and registered below the browser clock resolution. For the three-mineral repeat, the median tiled GPU pass for 24 steps took 0.353 ms on GeForce and 34.34 ms on Radeon. All 36 benchmark requests passed scalar and inventory validation. The archive records first and repeat GPU results and the raw host timings for both adapters.

Chrome matched both adapter tables to the archive and verified the keyboard link, report download, and 320-pixel layout with WebGPU disabled. The original boundary runner and live 63³–65³ sweep passed with the rebuilt WebAssembly package. All 18 Rust and 87 Deno tests passed.

### Showing pipeline preparation in the live benchmark

The single-run and sweep controls now use the same instrumented WebAssembly benchmark as the Chrome runner. Both the selected result and each grid in the scaling view show the host preparation time and whether the tiled pipeline was built or reused. A zero-duration lookup displays **Below timer resolution**. The solver charts use the existing sample medians and ranges. [Live boundary benchmark](http://127.0.0.1:8080/?benchmark=boundary#benchmark)

Each measured grid in a downloaded benchmark can carry a `tiled_pipeline_preparation` record with raw elapsed milliseconds and a reuse flag. The version 1 reader accepts older files with the field absent and checks that any supplied elapsed time is finite and nonnegative. Saved-versus-local solver comparisons use the original timing scopes.

The live 63³–65³ sweep on the RTX 5070 Ti displayed one build and two reuses, with the same state in the download. Chrome also verified a repeat, comparison against a version 1 report without setup records, and the 320-pixel layout. Single runs on Radeon showed halite building its pipeline, calcite reusing it, and the two-mineral chamber building its own pipeline. A simulated failed validation and a stopped sweep kept each earlier result with its corresponding setup time. All 18 Rust and 88 Deno tests passed.

### Validating the split chamber dispatch in WebGPU

The browser uses the native split shader, dispatch encoder, and validation routine. An explicit split benchmark prepares and caches the boundary pipeline with the chamber’s tiled pipeline. Each growth step writes disjoint regions of the same destination and swaps the buffers after both dispatches. The browser checks coverage with a NaN-filled destination, checks all three outputs against the scalar field and per-mineral inventories, and records the split field’s difference from full tiling. The aligned 64³ control requires a byte-for-byte match. [WebGPU results](../crystal-web/paired-profile-study.html#browser-split) · [Raw reports](../crystal-web/browser-split-data.json)

Three fresh Chrome sessions per adapter run the same chamber recipe from step 96. Each path runs one warm-up and eleven timed samples of 24 growth steps. The runner rotates the order of the 63³, 64³, and 65³ grids and checks the GPU dispatch counts against the workgroup explorer’s geometry. The 12³ control has no tiled interior, and the 68³ control has no Y or Z boundary slab.

All 30 grid runs passed coverage, field, and inventory validation. Every split field matched full tiling byte for byte. Across all paths, the largest scalar field difference was 1.22e−6 and the largest relative inventory drift was 1.86e−8. The table shows the 65³ GPU pass time in milliseconds, using the median of three repeat medians.

| WebGPU adapter | Direct | Tiled | Split |
| --- | ---: | ---: | ---: |
| GeForce RTX 5070 Ti | 0.274 | 0.351 | 0.347 |
| Integrated Radeon | 40.389 | 35.113 | 37.107 |

At 65³, splitting used 1.1% less GPU time than full tiling on GeForce and 5.7% more on Radeon. Full direct reads had the lowest pass time on GeForce, and full tiling had the lowest on Radeon. The archive records the wall and pass timing ranges, dispatch counts, and validation for all five sizes.

Dropping the 65³ boundary dispatch in Chrome caused the coverage check to reject the result. Retrying in the same lab passed with the cached tiled and boundary pipelines. Native Vulkan split validation, the ordinary live WebGPU sweep, and both existing Chrome runner modes passed. The case study matched the raw reports on both adapters and passed the keyboard, download, and 320-pixel layout checks with WebGPU disabled. All 18 Rust and 88 Deno tests passed.

### Running the split comparison in the live chamber

**Split dispatch** is available when the three-mineral chamber is selected. Its single-grid and sweep controls use the same step-96 field, 24 growth steps per sample, and eleven measured samples as the Chrome study. The result cards show coverage, the difference from full tiling, and separate host preparation timings for the tiled and boundary pipelines. Both preparation intervals precede the solver samples. [Live split benchmark](http://127.0.0.1:8080/?benchmark=split#benchmark)

The lab caches each dispatch mode’s results independently. Standard downloads use the existing version 1 format. Split downloads use version 2 with the three GPU measurements, dispatch geometry, coverage and byte-match evidence, and both pipeline preparation records. The reader checks the recorded geometry against the grid. Saved comparisons require the same dispatch mode, field, timing protocol, and workgroup sizes.

The live 63³–65³ sweep on the RTX 5070 Ti validated all three grids. The first request built both pipelines and the remaining requests reused them. Radeon’s live 65³ benchmark also matched full tiling byte for byte. Chrome checked version 2 export and repeat comparison, version 1 comparison, switching between cached modes, and the 320-pixel layout. A simulated coverage failure stopped the sweep with its earlier valid result intact, and a retry completed all grids. The case-study link opened the split preset, including the preview on devices without WebGPU. All 18 Rust and 90 Deno tests passed.

### Measuring where split dispatch pays off

The Chrome runner compares direct, fully tiled, and split growth on 15 grids around the 48³, 64³, and 80³ tile boundaries. Each family uses the aligned edge, the two adjacent edges, and the sizes four and eight voxels above the aligned edge. The last two sizes leave only an X boundary slab. Each GPU runs three fresh Chrome sessions that rotate the families and the order within them. Every solver starts from the same step-96 recipe and measures eleven samples of 24 growth steps after one warm-up. [Split sweep](../crystal-web/paired-profile-study.html#split-sweep) · [Raw sweep reports](../crystal-web/browser-split-sweep-data.json)

The comparison divides each session’s split GPU median by its fully tiled GPU median on the same grid, then reports the median and range of those paired changes. It identifies a fastest path only when the same path leads in all three sessions. Modeled loads are voxel requests before caching. The workgroup count includes the interior and boundary launches, and the aligned controls use the fully tiled dispatch in both paths.

All 90 grid runs passed coverage, field, and inventory validation. Every split output matched full tiling byte for byte. On GeForce, split beat full tiling in all three repeats at 65³, 81³, 84³, and 88³. Direct reads were fastest at all 15 sizes in all three repeats. On Radeon, full tiling was consistently fastest at ten of twelve partial sizes. The winner varied at 49³ and 56³. The aligned controls showed paired time variation of up to 1.2% on GeForce and 1.9% on Radeon with identical dispatches.

| Grid | Modeled load change | GeForce GPU time change | Radeon GPU time change |
| --- | ---: | ---: | ---: |
| 49³ | −22.7% | +6.2% | +1.6% |
| 65³ | −18.0% | −1.1% | +4.7% |
| 81³ | −15.0% | −2.0% | +6.4% |
| 88³ | +10.8% | −1.7% | +9.5% |

Changes are relative to full tiling. Splitting at 49³ reduces the modeled workgroup count from 676 to 488 and increases median GPU time on both GPUs. At 88³ it launches the same number of groups as full tiling and requests more voxels. GeForce’s split pass runs faster on that grid in every repeat. The sweep shows that the load model alone cannot predict the faster dispatch on either adapter.

Chrome checked the displayed changes, workgroup counts, and consistent winners against the raw archive for all adapter and boundary selections. The keyboard link, download, and 320-pixel layout passed with WebGPU disabled. The original five-grid split runner and all 92 Deno tests passed.

### Testing dispatch calibration on unseen grids

The Chrome runner measures 65³ and then 64³ with three samples per GPU path after warm-up. The one-probe rule chooses the path with the fastest median at 65³ and uses it for every grid. The two-probe rule uses the 64³ choice for aligned grids. At aligned sizes the split kernel uses the fully tiled dispatch, so ranking counts that implementation once. [Dispatch calibration study](../crystal-web/paired-profile-study.html#dispatch-calibration) · [Raw reports](../crystal-web/dispatch-calibration-data.json)

Each of three fresh Chrome sessions per adapter fixes its predictions before measuring nine grids outside the earlier sweep. The runner rotates the held-out order. All paths use the same step-96 chamber recipe, and each held-out case uses eleven 24-step samples per path after warm-up. A prediction matches whenever its GPU median equals the fastest measured median on that grid in the same session. Extra GPU time is the predicted median divided by that fastest median, minus one.

Host calibration time covers the requested probes, including pipeline preparation, field preparation, and validation. The first probe begins after lab creation and includes compiling the optional pipelines. The two-probe cost sums the durations of the 65³ and 64³ requests.

Both rules chose the same path on all 54 held-out runs. Every GeForce probe chose direct, and every Radeon probe chose full tiling. The second probe added about three seconds on GeForce and three and a half seconds on Radeon. Optional pipeline preparation accounted for roughly 0.20 to 0.28 seconds of the first probe across the six sessions.

| Adapter | Fastest picks, both rules | One-probe median wall time | Two-probe median wall time | Worst extra GPU time |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 26/27 | 3.53 s | 6.53 s | 1.97% |
| Integrated Radeon | 19/27 | 4.15 s | 7.63 s | 25.84% |

The GeForce miss was one 33³ run. Radeon’s misses concentrated at 32³, 33³, and 36³. Direct won every Radeon repeat at 33³ and 36³. Tiling won on every other held-out Radeon size above 36³. The worst Radeon miss was at 33³. All 66 probe and held-out grid runs passed coverage, field, and inventory validation, and their split fields matched full tiling byte for byte.

Chrome verified the case study’s predictions, measured winners, costs, and accuracy against the raw reports for both adapters and both rules. The keyboard link, download, and 320-pixel layout passed with WebGPU disabled. The original eleven-sample split runner, all 18 Rust tests, and all 94 Deno tests passed.

### Testing a size-aware dispatch calibration

The new experiment starts with the 65³ probe and adds a 33³ probe, the size where the first calibration had its largest Radeon miss. Each probe measures three samples per GPU path after warm-up. The one-probe rule carries the 65³ winner to all target grids. The two-probe rule uses the nearer probe by grid edge, with the 65³ choice at the midpoint. The cutoff is 49³. [Size calibration study](../crystal-web/paired-profile-study.html#size-calibration) · [Raw reports](../crystal-web/size-calibration-data.json)

Three fresh Chrome sessions per GPU score both rules on the same 28³, 31³, 34³, 37³, 40³, 44³, 50³, 62³, and 92³ grids. These nine partial sizes sit outside the earlier split sweep and held-out calibration. Each session rotates the test order and records its predictions before timing the held-out grids with eleven 24-step samples per path after warm-up. The added cost is the measured wall time of the 33³ request, including field preparation and validation.

| Adapter | Fastest picks with 65³ only | Fastest picks with 33³ added | Median added wall time | Worst extra GPU time, one → two probes |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24/27 | 12/27 | 745 ms | 3.02% → 32.82% |
| Integrated Radeon | 12/27 | 24/27 | 703 ms | 37.59% → 3.21% |

The 33³ Radeon probe consistently chose direct, which won at 28³ through 40³ on the held-out grids. Full tiling won at 44³ and the three larger sizes. The GeForce probe consistently chose full tiling at 33³, where its GPU median led direct by less than 1.1% in each session. That choice transferred to 34³. Direct won at each of the other five held-out grids below 49³.

All 66 probe and held-out grid runs passed coverage, field, and inventory validation. Their split outputs matched full tiling byte for byte.

Chrome matched both calibration studies to their raw reports and checked the keyboard links, downloads, and 320-pixel layouts with WebGPU disabled. The original alignment calibration runner and all 95 Deno tests passed.

### Testing a minimum timing lead for dispatch selection

The margin rule uses the 65³ winner by default. Below a grid edge of 49, it switches only if the 33³ winner’s GPU median is at least 5% shorter than the 65³ choice’s median on that same 33³ probe. Both medians come from three timed samples after warm-up. The threshold and test sizes were set before this sweep. [Margin calibration study](../crystal-web/paired-profile-study.html#margin-calibration) · [Raw reports](../crystal-web/margin-calibration-data.json)

Each of three fresh Chrome sessions per GPU compares the 65³-only rule, the size rule, and the margin rule on 27³, 30³, 35³, 38³, 41³, 45³, 51³, 61³, and 94³. These sizes are outside the earlier calibration and split sweeps. The runner rotates their order and makes its choices before the eleven-sample held-out measurements. Both rules that use 33³ share the same two-probe wall cost.

| Adapter | 65³ only | Size rule | 5% margin rule | Median added wall time |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24/27 | 16/27 | 24/27 | 618 ms |
| Integrated Radeon | 12/27 | 24/27 | 24/27 | 691 ms |

The 33³ GeForce winner led the 65³ choice by 0 to 1.37% in the probes. The margin rule kept direct on the small grids in all three sessions. It reduced the worst extra GPU time from 30.00% with the size rule to 9.45%. Full tiling won all three 35³ cases.

The 33³ Radeon winner led by 7.04% to 13.78% in the probes. The margin rule switched to direct at small sizes in all three sessions. Its worst extra GPU time was 4.82%, compared with 18.52% for the 65³-only rule. The two-probe median wall time was 4.13 s on GeForce and 4.88 s on Radeon. All 66 probe and held-out grid runs passed validation, and their split outputs matched full tiling byte for byte.

Chrome matched all three calibration studies to their raw reports. The keyboard links, downloads, and 320-pixel layouts passed with WebGPU disabled. The original size calibration runner and all 97 Deno tests passed.

### Profiling calibration setup

The phase runner starts after lab creation, with the direct chamber pipeline ready. Each fresh Chrome session requests 65³ with first-use tiled and boundary pipelines, then 33³ and 65³ with both pipelines cached. All requests retain one warm-up and three timed 24-step samples for each GPU path. Three sessions per adapter ran in alternating adapter order on Chrome 158.0.8127.37. [Phase timing study](../crystal-web/paired-profile-study.html#calibration-setup) · [Raw reports](../crystal-web/calibration-setup-data.json)

The starting-field phase includes seeding, 96 scalar steps in batches of four, yields to the browser between batches, and an inventory check. A further 24 scalar steps produce the reference. Distinct intervals time the initial queue drain, each optional pipeline, the write-coverage pass, warm-up and sampled runs with timestamp readback, and separate output-validation passes with field readback. The chart shows medians and ranges on a shared axis. Other request time is the difference between the full request and the sum of its phases.

| Adapter | Probe | Request median | Pipeline median | Starting-field median | Scalar reference median | Median share of both field phases |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | First 65³ | 3.53 s | 190 ms | 2.43 s | 593 ms | 86.1% |
| RTX 5070 Ti | Cached 33³ | 627 ms | 0 ms | 404 ms | 92 ms | 79.0% |
| RTX 5070 Ti | Cached 65³ | 3.32 s | 0 ms | 2.46 s | 583 ms | 91.8% |
| Integrated Radeon | First 65³ | 4.17 s | 271 ms | 2.42 s | 581 ms | 71.8% |
| Integrated Radeon | Cached 33³ | 702 ms | 0 ms | 416 ms | 87 ms | 72.4% |
| Integrated Radeon | Cached 65³ | 3.87 s | 0 ms | 2.41 s | 575 ms | 77.1% |

Starting-field preparation was the largest phase in every request. The first 65³ probe spent a median of 166 ms sampling on GeForce and 661 ms on Radeon, including queue waits, uploads, and timestamp mapping. All 18 probes passed write coverage, scalar field, and inventory validation. Every split field matched full tiling byte for byte. The measurements put field preparation first among optimization candidates for calibration.

Chrome checked all six chart views against the raw reports and verified the keyboard link, download, and 320-pixel layout with WebGPU disabled. The margin runner retained its report format. The Vulkan split benchmark passed validation at 33³, 64³, and 65³ on GeForce, and all 18 Rust tests and 99 Deno tests passed.

### Growing the calibration field on the GPU

Both preparations use the same seed. The GPU method moves the first 96 growth steps to the direct kernel and reads the result back for the existing 24-step scalar reference. Both methods check inventory and write coverage and time one warm-up and three 24-step samples per path. The step-96 fields and step-120 references are compared after both wall timers stop. Adding the step-120 reference difference to the largest measured GPU output error bounds the final error against the canonical scalar result. [Paired preparation study](../crystal-web/paired-profile-study.html#calibration-fixture) · [Raw reports](../crystal-web/calibration-fixture-data.json)

Four fresh Chrome sessions per adapter prime the optional pipelines on 12³, then time the paired 65³ and 33³ probes. Repeats alternate scalar-first and GPU-first order. The same 5% rule scores both methods on 29³, 39³, 42³, 47³, 53³, and 59³. The runner rotates the six sizes and records both choices before the eleven-sample measurements on scalar-grown fields.

| Adapter | Probe | Scalar median | GPU median | Median paired speedup |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | 65³ | 2.85 s | 778 ms | 3.68× |
| RTX 5070 Ti | 33³ | 572 ms | 213 ms | 2.68× |
| Integrated Radeon | 65³ | 3.39 s | 1.48 s | 2.28× |
| Integrated Radeon | 33³ | 632 ms | 276 ms | 2.30× |

The largest difference at step 96 was 2.21e-6. The bound on final output error was 5.78e-6 against a tolerance of 2e-4. All 80 archived grid requests passed coverage, field, and inventory validation. The split outputs matched full tiling byte for byte.

Both methods picked the fastest dispatch in 16 of 24 runs on each GPU. Radeon agreed on every pick, with a worst GPU-time penalty of 17.36%. GeForce agreed on 8 of 24. On every GeForce repeat, the second 33³ request switched to tiled and the first kept direct, in both preparation orders. The disagreement covered all 16 cases below 49³. GeForce’s worst penalty was 38.15% with scalar preparation and 30.60% with GPU preparation. The next experiment will hold the field bytes fixed while testing the timing effect of running first or second.

Chrome matched both case-study views to the raw measurements and checked keyboard navigation, the download, and the 320-pixel layout with WebGPU disabled. The original scalar setup runner kept its report format, and the 65³ native Vulkan split benchmark passed. All 18 Rust tests and 101 Deno tests passed.

### Controlling probe order with identical fields

Each of four fresh Chrome sessions per GPU first runs a scalar-grown 65³ calibration, which warms the pipelines and supplies the baseline path for every 33³ probe in that session. Four conditions pair one or four warm-up rounds with a queue drain after either the coverage check alone or 96 additional direct-kernel growth steps. The conditions rotate so each occupies every position once and follows each other condition once. Each condition runs two matching requests back to back. [Probe-order study](../crystal-web/paired-profile-study.html#calibration-order) · [Raw timings and fingerprint](../crystal-web/calibration-order-data.json)

Every 33³ request rebuilds the step-96 scalar field. Each warm-up and timed sample reuploads those bytes, including after the extra growth pass. Each warm-up round runs all three paths. Adding three warm-up rounds preserves the path rotation for the three timed 24-step samples. The SHA-256 fingerprint is computed after timing, and all 64 probes matched across adapters and sessions. All 72 grid requests passed the coverage, scalar reference, and inventory checks. The split outputs matched full tiling byte for byte.

The table gives switches at the 5% threshold from four requests at each position. The baseline was direct on GeForce and tiled on Radeon in all sessions.

| Preceding work | Warm-up rounds | GeForce first / second | Radeon first / second |
| --- | ---: | ---: | ---: |
| Queue drain | 1 | 1 / 0 | 3 / 3 |
| 96 growth steps, then drain | 1 | 1 / 1 | 3 / 3 |
| Queue drain | 4 | 0 / 1 | 4 / 3 |
| 96 growth steps, then drain | 4 | 1 / 1 | 4 / 3 |

The first and second requests chose different paths in 6 of 16 pairs on each adapter. GeForce switched three times in each position and three times at each warm-up length. Its median lead stayed below 5% in every condition and position. Radeon switched 14 times on the first request and 12 times on the second. It switched 13 times each with and without the additional GPU work. The identical fields show that timing variation alone can move the decision across the threshold. The next experiment will compare three and eleven samples on the same probes and measure what steadier choices cost.

Chrome matched both adapter tables to the raw switch counts and timing ranges and verified keyboard navigation, the download, and the 320-pixel layout with WebGPU disabled. The paired fixture runner retained its report format. The native 33³ Vulkan split benchmark, all 18 Rust tests, and all 103 Deno tests passed.

### Comparing three and eleven timed samples

The sample count changes at 33³, where the probe-order study found that timing variation could change the decision. Each fresh Chrome session keeps one shared three-sample 65³ baseline. Two blocks run both sample counts on the same 33³ scalar field, with the order reversed in the second block. Across the six sessions per adapter, each count starts three sessions. All requests use one warm-up and 24 steps per timed sample. The fixed 5% rule chooses a path independently from each block. [Sample-count study](../crystal-web/paired-profile-study.html#calibration-samples) · [Raw timings and predictions](../crystal-web/calibration-samples-data.json)

Each block makes its predictions before the shared eleven-sample reference runs at 23³, 24³, 26³, 43³, 46³, and 48³. The order of the six sizes rotates between sessions. All are below the policy’s 49³ cutoff. At aligned 48³, a split prediction maps to tiled because both use the same dispatch. The accuracy count includes two predictions against each of the 36 held-out runs per adapter. Repeatability compares the two 33³ choices for each sample count within each session. Added wall and sampling times are medians of the twelve paired differences per adapter.

| Adapter | Samples | Matching sessions | Fastest picks | Worst extra GPU time | Median wall time |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 3 | 6/6 | 70/72 | 0.39% | 575 ms |
| RTX 5070 Ti | 11 | 4/6 | 58/72 | 38.69% | 815 ms |
| Integrated Radeon | 3 | 4/6 | 40/72 | 23.28% | 621 ms |
| Integrated Radeon | 11 | 5/6 | 42/72 | 23.28% | 937 ms |

Eleven samples added a median of 240 ms on GeForce and 315 ms on Radeon. The sampling phase accounted for median increases of 238 ms and 310 ms, respectively. On GeForce, every three-sample request kept direct, and two eleven-sample requests switched to tiled. Direct won on all six held-out sizes in both of those sessions. Radeon gained two fastest picks and one matching session with the longer probe. All 48 measured 33³ probes matched the fingerprint from the probe-order study. All 132 requests passed coverage, field, and inventory checks, with split and full tiling agreeing byte for byte.

Chrome checked both adapter views against the raw report, including keyboard navigation, the download, and the 320-pixel layout with WebGPU disabled. The preceding probe-order runner kept its report format. All 18 Rust tests and 105 Deno tests passed.

### Confirming a dispatch switch

The 65³ three-sample probe supplies the baseline path. When a challenger wins the first 33³ pass by at least 5% over that path, the benchmark recycles the field and repeats the one warm-up and three timed samples per path. The second pass reuploads the original bytes and checks the results with the existing scalar reference. The switch is accepted when the same challenger wins the second pass by at least 5%. Each sample advances 24 steps. [Confirmation study](../crystal-web/paired-profile-study.html#calibration-confirmation) · [Raw timings and predictions](../crystal-web/calibration-confirmation-data.json)

Six fresh sessions per adapter pair one conditional request with one independent eleven-sample request, then reverse that order. A fingerprint checks that all 33³ inputs match. The fixed three-sample rule uses the first pass of the conditional request. Its wall time is the full request minus the directly timed confirmation window. The confirmation window includes the second pass’s output checks. All three rules make predictions before the shared reference measurements at 23³, 24³, 26³, 43³, 46³, and 48³. Each score includes two predictions against each of the 36 held-out runs per adapter.

| Adapter | Rule | Matching sessions | Fastest picks | Worst extra GPU time | Median wall time |
| --- | --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 3 samples | 4/6 | 60/72 | 38.49% | 589 ms |
| RTX 5070 Ti | 11 samples | 5/6 | 66/72 | 47.49% | 838 ms |
| RTX 5070 Ti | Confirm | 5/6 | 66/72 | 38.49% | 640 ms |
| Integrated Radeon | 3 samples | 5/6 | 42/72 | 21.38% | 627 ms |
| Integrated Radeon | 11 samples | 5/6 | 44/72 | 21.38% | 933 ms |
| Integrated Radeon | Confirm | 4/6 | 42/72 | 21.38% | 796 ms |

GeForce triggered confirmation twice in twelve requests. The accepted switch to tiled lost on all six held-out grids in that session. Rejecting the other switch recovered six fastest picks. Radeon triggered eleven times and confirmed ten switches. Its rejected switch traded three correct picks for three others. The median second pass took 122 ms on GeForce and 170 ms on Radeon. Relative to eleven samples, the confirmation rule saved a median of 216 ms and 142 ms in paired requests, respectively.

All 132 benchmark requests and 13 additional confirmation passes passed their field and inventory checks. All 48 measured 33³ requests matched the fixture fingerprint, and split outputs matched full tiling byte for byte. The accepted GeForce switch shows that a reproducible win at 33³ can still transfer poorly to other grids.

Chrome checked both adapter views against the raw reports and verified keyboard navigation, the download, and the 320-pixel layout with WebGPU disabled. The previous sample-count runner retained its report format. The 33³ Vulkan split benchmark, all 18 Rust tests, and all 107 Deno tests passed.

### Calibrating on the target grid

Four fresh Chrome sessions per adapter warm the pipelines at 12³, then record the 65³ and 33³ transfer probes. The three transfer rules use the 65³ winner, the 5% margin rule, or the same rule with confirmation. A fourth policy picks the fastest path on each target from three timed samples. The targets are 26³, 43³, 48³, 49³, 63³, and 81³. Each session rotates their order. Aligned 48³ treats split as tiled, and 49³ uses the 65³ decision under both two-probe rules. [Target-grid study](../crystal-web/paired-profile-study.html#calibration-target) · [Raw probes and reference timings](../crystal-web/calibration-target-data.json)

Once all choices are recorded, separate requests in reverse order rebuild the step-96 scalar fields and take eleven samples. Both requests at a grid use one warm-up, advance 24 steps per sample, and must have identical starting-field fingerprints. Accuracy compares predictions with the fresh GPU-pass medians. Payback assumes a transferred choice is already cached. Where the local choice is faster, divide the full local probe wall time by the fresh reference savings per 24-step pass, round up to a whole pass, and count its growth steps. The estimate assumes those GPU-pass savings persist. Timing ranges accompany the payback to show where every sample for the local path beat every sample for the transferred path.

| Adapter | 65³ only | 5% transfer | Confirmed transfer | Target probe | Range of median probe wall times |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24/24 | 21/24 | 24/24 | 23/24 | 389 ms–5.21 s |
| Integrated Radeon | 15/24 | 16/24 | 16/24 | 18/24 | 407 ms–6.27 s |

On GeForce, the target probe matched the confirmed choice by median GPU time in 23 cases and was slower once at 63³. Against the unconfirmed 5% rule, the target probe saved GPU time in three cases, with the shortest estimated payback at 716,256 steps. On Radeon, the target probe beat the confirmed choice in five cases, was slower in three, and tied in sixteen. Its positive payback estimates ranged from 13,104 to 24,960 steps. The 48³ case with separated timing ranges needed an estimated 18,648 steps. At that size the local probe made the fastest choice in all four sessions, and the confirmed transfer picked it once.

All 112 archived requests passed their coverage, scalar field, and inventory checks. All 48 target and reference pairs matched starting-field fingerprints, and the split outputs matched full tiling byte for byte.

Chrome matched all six case-study views to the raw picks, wall times, and payback estimates. Keyboard navigation, the download, and the 320-pixel layout passed with WebGPU disabled. The previous confirmation runner retained its report format. All 18 Rust tests and 109 Deno tests passed.

### Calibrating from a resident GPU snapshot

Each session warms the pipelines and records the confirmed transfer choice. For each of 26³, 48³, 49³, and 63³, the runner installs the step-96 scalar bytes in a GPU field before either probe’s clock starts. The scalar probe reconstructs that field. The snapshot probe copies the initialized buffer and reads the copy once to build the 24-step scalar reference. It restores each sample from the snapshot with a GPU buffer copy. Coverage, output error, inventory, and split agreement are checked in both paths. [Snapshot study](../crystal-web/paired-profile-study.html#calibration-snapshot) · [Raw paired reports](../crystal-web/calibration-snapshot-data.json)

Four fresh Chrome sessions per adapter alternate the paired request order and rotate the four grid sizes. Both probes take one warm-up and three timed samples per path. After recording all choices, the runner requests eleven fresh samples on separately rebuilt scalar fields in reverse order. Every pair requires matching fingerprints for both probes, the reference input, and the original resident source after timing. Payback uses the same cached-transfer assumption and GPU-pass estimate as the target-grid study.

| Adapter | Scalar median | Snapshot median | Median paired saving | Fastest picks, scalar / snapshot / transfer |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 1.32 s | 377 ms | 940 ms | 16 / 16 / 16 of 16 |
| Integrated Radeon | 1.49 s | 564 ms | 932 ms | 13 / 14 / 12 of 16 |

At 48³, the median field preparation stage went from about 894 ms on both adapters to 8 ms on GeForce and 11 ms on Radeon. The 24-step scalar reference still took 215 ms on GeForce and 216 ms on Radeon with the snapshot. The two probes chose the same path in 16 of 16 GeForce cases and 11 of 16 Radeon cases.

On Radeon at 48³, both methods picked the faster path in one session where they differed from the cached transfer. The shorter probe cut estimated payback in that same case from 17,640 to 6,672 steps. The observed reference timing ranges overlapped, so the estimate uses the difference in medians. All 112 archived requests passed coverage, field, and inventory checks. Split outputs matched full tiling byte for byte, and all 32 resident source fingerprints matched after timing.

Chrome matched both case-study views to the raw picks, probe times, and payback estimates. It checked keyboard navigation, the download, and the 320-pixel layout with WebGPU disabled. The target-grid runner retained its report format. The native Vulkan split benchmark at 48³ and chamber benchmark at 26³ passed, along with all 18 Rust tests and 111 Deno tests.

### Calibrating across GPU-grown playback states

The runner creates three-mineral chambers at 26³, 48³, and 63³ and warms the optional pipelines on a separate 12³ fixture. The chamber itself grows with the live direct kernel, in submissions of at most 64 steps. Probes pause at steps 0, 25, 96, and 241. The odd checkpoints exercise the other side of the GPU’s buffer swap. Three fresh Chrome sessions per adapter rotate the grids. [Playback calibration study](../crystal-web/paired-profile-study.html#calibration-playback) · [Raw checkpoint timings](../crystal-web/calibration-playback-data.json)

At each checkpoint, the runner records a three-sample choice before a separate eleven-sample reference request. Both copy the active chamber field and validate against a scalar reference derived from that copy. Both fingerprints must equal the active chamber fingerprint measured afterward. The solid share comes from the validated active field. The comparison scores direct dispatch, the choice carried forward from step 0, and a fresh short probe at each pause. The main scores cover the 27 later checkpoint cases per adapter.

At 26³, step 241 reached solid capacity within the solver’s existing floating-point tolerance. The report caps the displayed fraction at 100% after validating the field.

| Adapter | Direct | Reuse step 0 | Probe each pause | Worst extra GPU time, reuse / reprobe | Short-probe wall time range |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 26/27 | 26/27 | 26/27 | 12.91% / 12.91% | 144–802 ms |
| Integrated Radeon | 7/27 | 22/27 | 23/27 | 15.04% / 13.61% | 173 ms–1.25 s |

By step 241 the solid share reached 100% at 26³, 84.71% at 48³, and 56.21% at 63³ on both adapters. The reference winner changed from direct to tiled once at 48³, step 96 on GeForce. On Radeon it changed at 26³, steps 96 and 241 in one session. The corresponding reference timing ranges overlapped in all three cases. The per-pause probe also chose direct in those three cases. All 72 paused source fingerprints matched both timing inputs. All 144 archived requests passed coverage, field, and inventory checks, with split and full tiling agreeing byte for byte.

Chrome matched all six case-study views to the raw checkpoint metrics and verified keyboard navigation, download, and the 320-pixel layout with WebGPU disabled. A live 37° reset passed snapshot validation, and a saturated checkpoint reported 100%. Invalid pause requests were rejected and Halite advancement still passed. The resident-snapshot runner retained its report format. All 18 Rust tests and 113 Deno tests passed.

### Including calibration in playback wall time

The matched runs reuse the three grids and the 0→25→96→241 schedule from the paused-checkpoint study. Direct playback uses the direct kernel for every batch. Seed-only playback takes one validated three-sample snapshot probe at step 0 and applies its winner through step 241. Per-pause playback takes a new probe before each of the three growth intervals. All three use the same batch boundaries and wait for completion after each submission. The renderer stays idle. [End-to-end study](../crystal-web/paired-profile-study.html#calibration-end-to-end) · [Raw timings and field checks](../crystal-web/calibration-end-to-end-data.json)

Six fresh Chrome sessions per adapter rotate the grids and use every policy order on each grid. Each policy starts in its own lab, with matching seeded-field fingerprints. The wall timer starts after lab creation and the seed readback, includes any lazy pipeline preparation and scalar validation inside the probes, and stops after the final growth submission completes. Separate intervals record calibration and growth submission time. Each final field is read back after timing, checked for inventory drift, and compared with the matched direct field by fingerprint and maximum per-cell error.

| Adapter | Grid | Direct median wall | Seed-only median wall | Per-pause median wall |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 26³ | 19 ms | 165 ms | 476 ms |
| RTX 5070 Ti | 48³ | 19 ms | 358 ms | 1.07 s |
| RTX 5070 Ti | 63³ | 20 ms | 652 ms | 1.92 s |
| Integrated Radeon | 26³ | 31 ms | 203 ms | 582 ms |
| Integrated Radeon | 48³ | 149 ms | 651 ms | 1.72 s |
| Integrated Radeon | 63³ | 333 ms | 1.37 s | 3.52 s |

Direct finished first in all 36 matched groups. The median paired overheads for seed-only and per-pause calibration were 339 ms and 1.05 s on GeForce, and 498 ms and 1.57 s on Radeon. Both Radeon calibration policies shortened growth submission time in 16 of 18 matches. At 63³, the seed-only choice reduced its median from 333 ms to 288 ms, with a median calibration time of 1.08 s. GeForce’s seed-only choice was direct in every run.

All 72 calibrated runs finished with the same field fingerprint and zero maximum cell error against their matched direct controls. All 108 final fields passed their inventory checks. All 144 calibration probes passed coverage and field validation, with split and full tiled outputs agreeing byte for byte.

Chrome verified all six timing views and final-field counts against the archive, including keyboard navigation, downloads, and the 320-pixel layout with WebGPU disabled. Direct, tiled, and split advancement also matched in a separate 26³ smoke test. Invalid dispatches, unprepared pipelines, and mismatched field sizes were rejected. The preceding checkpoint runner retained its format, and all 18 Rust tests and 115 Deno tests passed.

### Reusing calibration across chamber resets

The reset study keeps a direct lab and a calibrated lab alive at each grid size. The two start with identical seeded-field fingerprints. The calibrated lab runs one three-sample snapshot probe at step zero and keeps the winner and its prepared pipelines through all 40 resets. Every reset uses the same 18° rotation, 0.64 dissolved levels, and 0→25→96→241 growth schedule. The grid order rotates across four fresh Chrome sessions per adapter. Policy order alternates on every reset and is balanced across sessions. [Dispatch reuse study](../crystal-web/paired-profile-study.html#calibration-reuse) · [Raw reset timings and field checks](../crystal-web/calibration-reuse-data.json)

The cumulative cached clock starts with the full probe cost, including pipeline preparation and validation. Each measured cycle starts before the reset and stops after the final growth submission completes. Final-field readbacks follow both timed runs. Lab creation and rendering are outside the timed workload. Sustained payback is the first reset after which the cached cumulative total stays at or below direct through reset 40.

| Adapter | Grid | Median probe | Median direct total | Median cached total | Median paired change | Sustained payback |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| RTX 5070 Ti | 48³ | 368 ms | 0.97 s | 1.34 s | +372 ms | 0 of 4 sessions |
| RTX 5070 Ti | 63³ | 674 ms | 1.36 s | 2.05 s | +664 ms | 0 of 4 sessions |
| Integrated Radeon | 48³ | 666 ms | 6.17 s | 6.05 s | −138 ms | Resets 24–39 in 3 of 4 sessions |
| Integrated Radeon | 63³ | 1.23 s | 14.05 s | 13.24 s | −823 ms | Resets 21–27 in 4 of 4 sessions |

Radeon chose full tiling at both grids in every session. At 48³, the remaining session ended 83 ms behind direct at reset 40. GeForce chose direct every time. All 640 paired final fields matched byte for byte with zero maximum cell error. The largest relative inventory drift across the final fields was 2.49 × 10⁻⁸.

Chrome verified the case study’s cumulative totals, paired differences, and payback ranges against the archive for both adapters and grids. The download and keyboard controls worked at widths down to 320 pixels with WebGPU disabled. The previous end-to-end runner retained its three-policy report on GeForce. All 18 Rust and 118 Deno tests passed.

### Reusing a dispatch pick across chamber recipes

One snapshot probe on the original 63³ seed at 18° with dissolved levels of 0.64 per mineral selects a dispatch. The next 40 resets cross lattice rotations of 0° and 36° with two supply profiles. The lower profile uses 0.54, 0.57, and 0.60 for halite, calcite, and fluorite. The higher profile uses 0.75, 0.72, and 0.69. Both policies receive the same recipe at each reset and follow the 0→25→96→241 schedule with the renderer idle. [Varied-recipe study](../crystal-web/paired-profile-study.html#calibration-recipe-reuse) · [Raw recipe timings and field checks](../crystal-web/calibration-recipe-reuse-data.json)

Each of four fresh Chrome sessions per adapter visits every recipe ten times. Both policies run first five times per recipe in each session. Each reset position sees all four recipes across sessions. The first two runs used an imbalanced schedule and were rerun with the corrected order. The series total includes the single probe and all 40 reset-and-growth intervals. Field audits happen after each timed pair, and seed fingerprints are collected after the series.

| Adapter | Median probe | Median direct total | Median cached total | Median paired change | Sustained payback |
| --- | ---: | ---: | ---: | ---: | --- |
| RTX 5070 Ti | 759 ms | 1.37 s | 2.14 s | +747 ms | 0 of 4 sessions |
| Integrated Radeon | 1.42 s | 14.43 s | 13.70 s | −724 ms | Resets 23–28 in 4 of 4 sessions |

Radeon chose full tiling in every session. Across the four recipes, the median of session medians ranged from 52 to 57 ms saved per reset. The tiled pick finished faster in 159 of 160 matched resets. GeForce chose direct in every session. All 320 final-field pairs matched byte for byte with zero maximum cell error. The recipe audits confirmed four distinct starting fields and four distinct final fields per session. Maximum relative inventory drift was 2.33 × 10⁻⁸.

Chrome checked both adapter views against the raw totals and all eight recipe rows. The recipe and fixed-reset panels both worked with keyboard navigation at 320 pixels and with WebGPU disabled. A fresh GeForce run also verified the existing fixed-recipe command and report. All 18 Rust and 120 Deno tests passed.

### Comparing dispatch during live slice interaction

The rendered runner uses the lab’s WebAssembly frame renderer on a dedicated 720 × 504 canvas. Both paths start from matching 63³ fields at step 96. The run uses the live chamber’s two-step batch and 40 ms minimum growth interval, with at most one frame in flight. Each path gets six rendered growth frames of warm-up before the six-second window. Its cutaway replays 72 inputs in six bursts, updating to the latest slice when a frame can be submitted. Four fresh Chrome sessions per adapter alternate which path goes first. [Rendered dispatch study](../crystal-web/paired-profile-study.html#live-dispatch) · [Raw frame traces and field checks](../crystal-web/live-dispatch-data.json)

Throughput counts steps in frames whose queue completion callbacks arrive within the window. Frame p95 measures submission through the callback. Growth-frame p95 uses the subset of frames that advance the field. Slice p95 measures input through the completion of its matching frame. Preparation, warm-up, and field audits are outside the timed window.

| Adapter | Steps/s, direct / tiled | P95 frame, direct / tiled | Paired p95 growth-frame change | Paired p95 slice response change |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 40.33 / 40.33 | 5.05 / 5.25 ms | +0.20 ms | +1.35 ms |
| Integrated Radeon | 40.33 / 40.33 | 10.35 / 10.35 ms | −0.15 ms | −0.50 ms |

The median interval between growth frames was 50 ms in all four adapter and dispatch combinations, which accounts for the similar throughput at this pacing. The slice p95 change went in both directions across sessions on each adapter. Each timed field matched direct replay byte for byte at its own ending step, including the work of a final frame that finished after the timing window. The largest relative inventory drift was 2.75 × 10⁻⁸.

Chrome checked the five case-study metrics on both adapters against the frame traces. The chart, keyboard link, and data download worked at 320 pixels with WebGPU disabled. The rebuilt browser package also passed live growth and slice checks in the three-mineral and halite cutaways. All 18 Rust and 122 Deno tests passed.

### Measuring dispatch at higher growth rates

The sweep keeps the 63³ chamber at step 96 for each start and replays the same 72 slice requests in six seconds. Three conditions vary the minimum growth gap at 720 × 504. The fourth repeats the 0 ms gap at 1080 × 756, which draws 2.25 times as many pixels. Growth advances by two steps per submission, with one frame in flight. Each condition receives six rendered warm-up frames. All runs on an adapter start from the same field fingerprint. Four fresh Chrome sessions per adapter balance condition position and alternate the first dispatch on each condition. [Cadence and framebuffer study](../crystal-web/paired-profile-study.html#live-dispatch-sweep) · [Raw sweep traces](../crystal-web/live-dispatch-sweep-data.json)

Preliminary headless Chrome runs delivered very different numbers of animation callbacks across paired runs. The sweep was rerun on a fixed 120 Hz schedule using the same WebGPU renderer and queue-completion fence. When a timer arrives after a newer slot is due, expired slots count as missed and the current slot is serviced. Delivered slots that find a frame still in flight count as busy. Growth throughput includes only work that completes within the six-second window.

The 40 and 24 ms gaps reached medians of 48 and 80 steps/s with both dispatches on both adapters. At the 0 ms gap, two steps per scheduled tick set a ceiling of 240 steps/s. The fastest-cadence results use the same four paired sessions for the two framebuffer sizes.

| Adapter | Cutaway pixels | Steps/s, direct / tiled | Median paired change | P95 growth frame, direct / tiled |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 720 × 504 | 238.7 / 238.8 | −0.2 steps/s | 4.35 / 4.30 ms |
| RTX 5070 Ti | 1080 × 756 | 238.3 / 237.7 | −0.3 steps/s | 4.40 / 4.40 ms |
| Integrated Radeon | 720 × 504 | 166.5 / 175.7 | +9.3 steps/s | 9.90 / 9.35 ms |
| Integrated Radeon | 1080 × 756 | 135.2 / 138.2 | +4.0 steps/s | 12.70 / 11.55 ms |

Tiled throughput led in all four Radeon sessions at 720 × 504 and in three at 1080 × 756. On Radeon, enlarging the framebuffer cost a median paired 32.2 steps/s with direct dispatch and 37.5 with tiling. It also increased the share of busy ticks by 13.4 and 15.7 percentage points, respectively. GeForce stayed within 3 steps/s of the scheduled ceiling in the four fastest-cadence medians. Median missed ticks were zero in every condition and dispatch. All 64 final fields matched direct replay byte for byte at their ending steps. Maximum relative inventory drift was 2.97 × 10⁻⁸.

The case study loads the sweep archive when its section comes into view. Chrome verified all 48 combinations of adapter, metric, and condition against the raw records. Keyboard navigation, the download, and the 320-pixel layout passed with WebGPU disabled. A fresh GeForce run also passed the original animation-frame benchmark and its field checks. All 18 Rust tests and 124 Deno tests passed.

### Prototyping faster chamber playback

The three-mineral lab now offers Standard, Fast direct, and Fast tiled playback. Standard waits at least 40 ms between two-step growth submissions. The fast modes submit two steps on each available animation frame. A frame waits for the previous frame’s completion. The first tiled selection prepares its GPU pipeline, and the lab reuses that pipeline on later resets. The playback meter counts completed growth. [Live chamber](../crystal-web/index.html?experiment=chamber#lab) · [Playback comparison](../crystal-web/paired-profile-study.html#chamber-playback-study) · [Raw live traces](../crystal-web/chamber-playback-data.json)

The live runner selects each mode through the chamber controls and grows a 63³ field to step 96 before timing. Each six-second run drives the same 72 slice requests through the live slider on a 720 × 504 cutaway. Six fresh Chrome sessions per adapter cover every order of the three modes. Completed frame callbacks provide growth throughput and slice latency. The runner records the browser’s animation callback count and verifies the final field against direct growth at each run’s ending step.

| Adapter | Mode | Steps/s | P95 slice response | Completed slices | Animation callbacks/s |
| --- | --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Standard | 46.3 | 13.45 ms | 69.5 | 186.2 |
| RTX 5070 Ti | Fast direct | 350.5 | 11.50 ms | 69.5 | 188.5 |
| RTX 5070 Ti | Fast tiled | 342.2 | 14.00 ms | 67.5 | 181.5 |
| Integrated Radeon | Standard | 46.8 | 20.75 ms | 63 | 182.9 |
| Integrated Radeon | Fast direct | 167.8 | 21.55 ms | 61 | 168.5 |
| Integrated Radeon | Fast tiled | 186.8 | 20.55 ms | 59.5 | 213.8 |

Both fast modes completed more growth than Standard in every session. Slice p95 uses the requests that completed in each run, and the table reports session medians. Chrome delivered 57–235 animation callbacks/s across the live sessions. Each adapter reproduced the starting field from the fixed-clock sweep. At 720 × 504, the fixed 120 Hz sweep put both GeForce kernels near 239 steps/s and found a median paired tiled gain of 9.3 steps/s on Radeon. In the live Radeon runs, fast tiled gained a median paired 12.5 steps/s alongside 10.3 extra callbacks/s. The share of callbacks yielding a completed growth batch changed by 0.13 percentage points in paired runs.

All 36 final fields matched direct replay byte for byte. The largest relative inventory drift was 3.54 × 10⁻⁸. Tiled pipeline preparation took a median of 104 ms on GeForce and 143 ms on Radeon outside the measurement window.

Chrome verified the rate meter, startup selection, tiled preparation failure and retry, restart, mineral switching, and the WebGPU preview. The case-study charts matched all 36 adapter, mode, and metric entries against the raw traces. The keyboard link, download, and 320-pixel layout passed with WebGPU disabled. All 18 Rust and 126 Deno tests passed.

### Comparing live playback at two cutaway sizes

The live runner compares Fast direct and Fast tiled at 720 × 504 and 960 × 672. Both sizes keep the same aspect ratio within the lab’s render limit. Each run starts from the same verified step-96 field on its adapter and replays the same 72 slice inputs over six seconds. Four fresh Chrome sessions per adapter balance the four conditions and their order. The runner records actual animation callbacks, frame submission, and completion. It checks the canvas dimensions on each timed frame. [Live cutaway size comparison](../crystal-web/paired-profile-study.html#chamber-playback-sizes) · [Raw size traces](../crystal-web/chamber-playback-sizes-data.json)

An input counts as complete when its matching frame finishes before the window ends. We pair requests by their position in the replay and use the actual input arrival time for each latency. Within each session, both p95 values use the same set of requests completed at both sizes. The case study also counts requests completed at one size only and those that finished at neither size.

| Adapter | Path | Paired steps/s change | Paired growth-frame p95 change | Shared slice p95, small / large | Paired shared p95 change | Joint completions |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Fast direct | −14.5 | +0.50 ms | 10.10 / 10.85 ms | +1.30 ms | 270 / 288 |
| RTX 5070 Ti | Fast tiled | +10.5 | −0.35 ms | 12.15 / 10.55 ms | −1.60 ms | 265 / 288 |
| Integrated Radeon | Fast direct | −19.0 | +1.50 ms | 20.65 / 23.40 ms | +2.75 ms | 210 / 288 |
| Integrated Radeon | Fast tiled | −12.7 | +1.00 ms | 21.60 / 22.00 ms | −0.05 ms | 204 / 288 |

The paired columns take the median of large-minus-small differences from the same session. Both Radeon paths completed fewer growth steps at the larger size in all four sessions. The median individual matched request took longer at the larger size in each Radeon session with either path. GeForce completed a growth batch on roughly 95–96% of callbacks at both sizes. In the first GeForce session alone, the larger runs received 71 and 77 additional callbacks per second with direct and tiled dispatch. The case study plots callback rates next to throughput and includes growth-frame p95 from submission to completion.

All 32 final fields matched direct replay byte for byte at their ending steps. The largest relative inventory drift was 3.58 × 10⁻⁸.

Chrome checked all 24 adapter, dispatch, and metric combinations and their joint completion counts against the raw traces. Both live playback views passed keyboard navigation, archive links, and the 320-pixel layout with WebGPU disabled. A fresh GeForce run also verified the original single-size command and report. All 128 Deno tests passed.

### Connecting the portfolio walkthrough

The lab opening now guides visitors through observing the shared chamber, trying faster playback, and reading the measured results. The guided URL opens the three seeds at step zero with the central fluorite cutaway selected and playback paused. The playback link on an open chamber returns to the viewport with its current field. Play, Restart, slice, and playback controls sit directly below the scene. The existing fieldset lock applies to both the viewer controls and the experiment settings during GPU work. [Portfolio walkthrough](../crystal-web/index.html#walkthrough) · [Playback evidence](../crystal-web/paired-profile-study.html#chamber-playback-study)

The WebGPU preview shows the archived step-120 cutaway and offers links to the captured growth stages and recorded playback. Browser testing caught a deep link that could stop short of a chart while earlier sections loaded. Linked playback charts now fetch their archive on fragment navigation and bring the article into view if its position shifted during loading.

Chrome verified keyboard navigation from the opening through live growth, playback mode, and both timing studies. The viewer and slice controls fit together at 320 and 390 pixels wide. With WebGPU disabled, the same route showed the captured cutaway and let visitors change the archived growth stage and reach both charts. The existing chamber benchmark reproduced exact final fields, and all 128 Deno tests passed.

### Rehearsing the clean checkout

A fresh local clone of `62a789c` started without a Cargo target directory or browser package. The locked release build ran offline using installed Rust 1.100.1, the `wasm32-unknown-unknown` target, and cached dependencies. It finished in about 80 seconds, and `wasm-bindgen` 0.2.127 generated the browser package. Deno 2.9.7 served the clone on loopback port 8081 beside the regular dev server. The generated binary served as `application/wasm`, the 2D prototype route loaded, and all 128 Deno tests passed. [Local build instructions](../README.md#run-the-3d-lab-locally)

The cold walkthrough caught another timing case for direct chart links. An earlier section could expand after the targeted archive had loaded and push the article out of the viewport. The linked article now follows layout changes until the visitor interacts or follows another fragment. Chrome kept it aligned through a forced 1,200-pixel expansion and respected manual scrolling during a subsequent change.

Chrome completed the guided live chamber and the captured-frame route at desktop and mobile widths. All 56 static archive links returned parseable JSON with the same bytes as their tracked files. Browser downloads for the growth gallery and both chamber playback studies also matched their source files. The archived Halite comparison opened its p95 request timeline and downloaded a valid 160³ replay capture. [Portfolio walkthrough](../crystal-web/index.html#walkthrough) · [Playback evidence](../crystal-web/paired-profile-study.html#chamber-playback-study)

### Making the walkthrough check repeatable

`verify-portfolio.js` runs the walkthrough checks against the regular static request handler on a temporary loopback port. It uses the same disposable Chrome launcher as the browser benchmarks. The default run checks the Wasm response, 2D prototype redirect, 320-pixel captured preview, and seed-stage gallery. It opens the two chamber timing charts, forces a 1,200-pixel layout shift, and checks that manual scrolling releases the fragment. It verifies the gallery download, opens the archived Halite p95 timeline, and parses the downloaded eight-step capture. It also compares each linked JSON archive with its source bytes. The optional live run checks that WebGPU opens on the paused seeds with the fluorite cutaway and completes growth in Fast direct mode. [Local verification command](../README.md#verify-the-local-walkthrough)

The script reported the missing build and exited with an error in the unbuilt checkout. The locked offline build and matching `wasm-bindgen` then generated a fresh package in about 89 seconds. Chrome passed the default check and the run with `--live`. Each verified 56 unique archive files, and the regular local server kept running on port 8080. Temporarily disabling chart realignment for the forced shift made the check fail at the expected step. All 128 Deno tests passed.

### Timing chamber growth and drawing separately

The 720 × 504 and 960 × 672 cutaways now have a matched GPU pass comparison. The runner recreates the earlier 63³ step-96 field, draws six untimed warm-up cutaways, then advances two steps and draws one slice for each of 72 frames. Each size and kernel visits the same steps and slice heights. It waits for each frame to complete before submitting the next. Separate timestamp pairs bracket growth and the cutaway render, with one timestamp readback after the run. Browser completion time is recorded separately. [GPU pass study](../crystal-web/paired-profile-study.html#chamber-pass-timing) · [Raw frame timings](../crystal-web/chamber-pass-timing-data.json)

Chrome 158.0.8127.37 ran four balanced sessions per adapter. The first trials used standard timestamps and returned many zero-length GeForce growth passes at the 65.536 µs timer granularity. The archive uses Chrome’s detailed timer. The table reports medians across session medians. Within each session the changes pair individual frames at the same growth step and slice.

| Adapter | Kernel | Paired GPU growth change | GPU render, small / large | Paired GPU render change | Paired browser completion change |
| --- | --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Direct | −0.000024 ms | 0.057 / 0.078 ms | +0.021 ms | −0.025 ms |
| RTX 5070 Ti | Tiled | +0.000016 ms | 0.057 / 0.077 ms | +0.021 ms | 0.000 ms |
| Integrated Radeon | Direct | +0.069 ms | 1.71 / 2.79 ms | +1.00 ms | +1.23 ms |
| Integrated Radeon | Tiled | −0.050 ms | 1.69 / 2.70 ms | +1.01 ms | +1.15 ms |

Radeon render time increased on both kernels in all four sessions, and browser completion took longer by a median of 1.0–1.75 ms in each session. GeForce also spent more GPU time on the larger render, while the paired browser completion changes varied in sign. The controlled frame sequence identifies the render cost associated with the larger cutaway. The earlier live playback study measures throughput and request latency under browser scheduling. All 2,304 frames returned both timestamp spans, and all 32 final fields matched direct growth at step 240 byte for byte. Maximum relative inventory drift was 1.88 × 10⁻⁸.

Chrome verified all four adapter and kernel combinations in the archived chart at 320 pixels with WebGPU disabled. The portfolio walkthrough passed with live growth and 57 checked archive files. The existing Halite whole-frame timestamp runner completed its archived eight-step replay with all 30 slice requests. All 18 Rust tests passed on the Windows LLVM target, and all 128 Deno tests passed.

### Skipping empty blocks in the ray marcher

A compute workgroup marks each 8 × 8 × 8 block if any voxel reaches 0.0799 total solid. The original ray marcher uses 0.08 for its nearest-voxel screen before trilinear surface sampling. The lower map threshold allows for rounding. Rays omit voxel reads while inside an empty block and resume sampling just before the next block boundary. They keep the original sequence of floating-point step increments and the same surface refinement and shading. [Empty-space experiment](../crystal-web/paired-profile-study.html#empty-space-comparison) · [Frame timings and pixel checks](../crystal-web/empty-space-benchmark-data.json)

The `--empty-space` mode extends the matched-frame runner. Chrome 158 ran four sessions per adapter, alternating size order across sessions and render order within each session. For each size it recreated the 63³ step-96 field, then grew two steps before each of the 72 matched slices. Both pipelines drew the same resident field into separate RGBA8 targets. Timestamps measured the original draw, block build, skipping draw, and the full span from starting the block build to finishing that draw. The pixel comparison ran after both timed paths. Four extra views per size checked surface mode and all cutaway channels from other orbits.

| Adapter | Cutaway pixels | Original draw | Block build | Skipping draw | Full path | Paired full-path change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 720 × 504 | 0.061 ms | 0.004 ms | 0.063 ms | 0.070 ms | +0.009 ms |
| RTX 5070 Ti | 960 × 672 | 0.078 ms | 0.004 ms | 0.083 ms | 0.091 ms | +0.010 ms |
| Integrated Radeon | 720 × 504 | 1.992 ms | 0.339 ms | 1.855 ms | 2.225 ms | +0.317 ms |
| Integrated Radeon | 960 × 672 | 2.918 ms | 0.335 ms | 2.747 ms | 3.148 ms | +0.254 ms |

The table takes the median of four session medians. The final column first pairs the full-path and original durations within each frame. The full path took longer in all 16 size and adapter repeats. Radeon’s draw alone improved in all eight conditions, by roughly 0.17 ms at 960 × 672 across session medians. Map construction and synchronization consumed those savings when every frame grew the field. All 612,864,000 paired pixel comparisons matched byte for byte across 1,152 timed frames and 64 extra views. All 16 final fields matched the earlier direct reference at step 240. These results motivate measuring the build cost once across multiple redraws of a paused field.

Chrome verified all four chart selections at 320 pixels with WebGPU disabled. A GPU control with two deliberately changed pixels returned a count of two and the expected maximum byte difference of 77. The live walkthrough passed and checked all 58 linked archives. All 18 Rust tests and 128 Deno tests passed.

### Reusing the block map across paused redraws

The block map records the GPU field revision. Uploads, snapshot restores, and positive-step growth submissions advance the revision even when the ping-pong buffer index stays the same. A successful comparison can reuse the map on that revision. The next comparison builds a fresh map after a field write or failed readback. [Paused redraw comparison](../crystal-web/paired-profile-study.html#empty-space-reuse) · [Redraw timings and cache checks](../crystal-web/empty-space-reuse-data.json)

Four Chrome sessions on integrated Radeon replayed the 63³ step-240 field at both sizes. Each condition warmed both pipelines, restored the same field, and ran 72 paired redraws. The slice sequence used the earlier 72 heights and a fixed camera. The orbit swept 2.4 radians of yaw and varied pitch sinusoidally while holding the slice at 50%. Condition position and render order rotated across repeats. Each first cached redraw charged the full build-and-draw GPU span. The others charged the cached render span. Cumulative times add GPU spans without the time between redraws.

| Cutaway pixels | Sequence | Map build | Paired change at redraw 8 | Paired change at redraw 72 | Sessions with sustained payback |
| --- | --- | ---: | ---: | ---: | ---: |
| 720 × 504 | Slice | 0.235 ms | +2.01 ms | +10.21 ms | 0 / 4 |
| 720 × 504 | Orbit | 0.204 ms | +2.47 ms | +26.80 ms | 0 / 4 |
| 960 × 672 | Slice | 0.224 ms | +2.55 ms | +17.63 ms | 0 / 4 |
| 960 × 672 | Orbit | 0.286 ms | +4.48 ms | +40.98 ms | 0 / 4 |

Each change is the median of paired cumulative differences from four sessions. Four sequences briefly led at the first redraw. The original renderer finished ahead in all 16 sequences. These results describe a fixed step-240 field. The earlier experiment measured fields growing through steps 98–240 and rebuilt the map for every draw.

All 1,152 timed pairs and 20 control pairs matched across 590,688,000 pixel comparisons. The direct advance and the rendered advance each grew two steps and triggered one rebuild. A reset with a changed crystal rotation triggered another. The zero-step redraws before growth and after reset reused the existing map. Each timed sequence retained the step-240 fingerprint from the earlier direct reference.

Chrome verified the keyboard slider and all four chart sequences at 320 pixels with WebGPU disabled. The archive validator rejected a control marked as reusing a stale map after growth. The live walkthrough checked 59 archive links, and both earlier chamber benchmark modes reproduced the direct reference. All 18 Rust tests and 128 Deno tests passed.

### Comparing fresh and reused maps on fixed fields

The `--empty-space-stages` protocol uses six Radeon sessions and all six orders of the 63³ fields at steps 0, 96, and 240. Each stage warms the existing pipelines and pauses the field. Four views at 960 × 672 combine two slice heights and two additional camera angles. For each view the renderer pairs the original draw with a freshly built map and with a reused map. The benchmark covers all eight combinations of which pair goes first and which renderer draws first within each pair. [Fixed-field comparison](../crystal-web/paired-profile-study.html#empty-space-stages) · [Raw timing pairs](../crystal-web/empty-space-stages-data.json)

| Growth step | Field solid fraction | Fresh draw change | Reused draw change | Build and draw change | Fresh minus reused draw |
| --- | ---: | ---: | ---: | ---: | ---: |
| 0 | 0.97% | −2.32 ms | −2.23 ms | −1.84 ms | −0.065 ms |
| 96 | 9.08% | −0.51 ms | −0.40 ms | −0.07 ms | −0.079 ms |
| 240 | 55.72% | +0.45 ms | +0.44 ms | +0.67 ms | −0.007 ms |

The values are medians of six session medians of paired differences. Each draw change uses the original draw in its own pair. Building the map and drawing saved 1.77–2.00 ms at the seeds and added 0.48–0.73 ms at step 240 across all six sessions. At step 96, four sessions favored the fresh path with the build included, and two favored the original. At that stage the two fixed-camera slices saved 0.23 and 0.04 ms across session medians. The two additional camera angles added 0.21 and 0.05 ms.

At the seed stage, the paired fresh-minus-reused draw difference was +0.008 ms with the original first in both pairs and −0.190 ms with the skipping draw first in both. At step 96 those differences were −0.040 and −0.156 ms. At step 240 they were −0.015 and +0.035 ms. The chart lets readers inspect those positions and the corresponding original-draw differences. The experiment measures the draw immediately after a map build and the draw with a reused map on an identical field, including the GPU work scheduled around each pair.

All 576 matched timing sets retained their field fingerprints. The step-96 and step-240 fields reproduced the earlier direct references on Radeon. All 1,152 offscreen image pairs matched, comprising 743,178,240 RGBA pixel comparisons.

Chrome verified the keyboard stage selector and all nine chart states at 320 pixels with WebGPU disabled. The archive validator rejected a changed draw order and a pixel mismatch. The live walkthrough checked 60 archive links, and all three earlier benchmark modes reproduced the direct field. All 18 Rust tests and 128 Deno tests passed.

### Testing an early skipping window in the live cutaway

Four Chrome sessions on integrated Radeon tested steps 0, 8, 16, 24, 40, 56, 72, and 96 in the 63³ chamber at 960 × 672. Each checkpoint paired the full build-and-draw path with the original across five slice heights and three additional camera angles. Each view ran twice in each order per session. Seven of eight views favored skipping in all four session medians at every sampled checkpoint through step 72. All eight favored it at step 40, and four did at step 96. The field reached 5.93% total solid at step 72 and 9.08% at step 96. All 1,024 image pairs matched, covering 660,602,880 offscreen pixel comparisons. [Checkpoint sweep](../crystal-web/paired-profile-study.html#empty-space-early) · [Raw checkpoint timings](../crystal-web/empty-space-early-data.json)

The live runner prepared the same skipping shader for the canvas. It used the lab’s Fast direct animation loop and replayed 72 slice requests over six seconds from the seeds. The candidate used a fresh map on frames displaying steps 0–72. Later frames used the original draw. The runner recorded the time to the first completed step-72 frame, the early growth-frame p95, completed growth per second, and p95 on the requests that completed in both runs. The canvas checks compared the actual displayed RGBA bytes at the seeds and step 72, each at −50% and +50% slice height. [Live playback](../crystal-web/paired-profile-study.html#empty-space-live) · [Raw live traces](../crystal-web/empty-space-live-data.json)

The first six pairs alternated which renderer went first. The second run reached step 72 sooner in all six. Six fresh sessions then gave both runs 32 original growth frames followed by a seed reset. In those sessions the first run reached step 72 sooner in all six. In each set, three runs started with the original draw and three started with skipping. The table gives medians of paired changes for skipping minus original.

| Before each run | Time to step 72 | Early growth-frame p95 | Completed growth | Matched slice p95 |
| --- | ---: | ---: | ---: | ---: |
| Seed reset | −9.60 ms | −1.75 ms | +0.17 steps/s | +1.65 ms |
| 32 original frames, then reset | −2.15 ms | −0.75 ms | 0.00 steps/s | +0.40 ms |

After warm-up, early growth-frame p95 improved in all six pairs. Both modes were near the 120 steps/s ceiling set by roughly 60 callbacks/s and two steps per frame. Time to step 72 continued to follow run position. The original pipeline was already available at launch. Preparing the skipping pipeline took a median of 1.14 s in the reset-only sessions and 1.12 s in the warm-up sessions, before either timed run. This yields a benchmark candidate for checking tighter render cadences and startup cost.

The full replays completed 229 joint slice requests with a seed reset and 247 with the warm-up. All 24 final fields matched direct growth at their ending steps. All 48 presented canvas pairs matched across 30,965,760 pixels, and the frame traces confirmed the cutoff.

Chrome verified all eight checkpoint views and eight live chart selections at 320 pixels with WebGPU disabled. The archive validator rejected a trace with skipping after the cutoff. The live walkthrough checked all 62 archive files, and the earlier fixed-field and live size-sweep runners passed. All 18 Rust tests and 128 Deno tests passed.

### Timing the 120 Hz replay and first cutaway

Six integrated Radeon sessions replayed the 960 × 672 cutaway on a fixed 120 Hz schedule. Both paths used direct growth, 32 original warm-up frames followed by a seed reset, and the same 72 slice requests over six seconds. Each completed growth frame advanced two steps. The candidate built an occupied-block map through step 72 and used the original draw later. Sessions alternated which path went first. The trace distinguishes occupied and missed slots, and counts unfilled early slots between the first growth submission and the submission that reached step 72. [120 Hz and startup comparison](../crystal-web/paired-profile-study.html#empty-space-fixed) · [Raw traces](../crystal-web/empty-space-fixed-data.json)

The startup runner opened 12 fresh Chrome profiles in the same alternating order. A local fixture loaded the production WebAssembly module and created the same 63³ chamber at the seeds. It recorded navigation through module initialization, lab creation, optional pipeline preparation, submission and GPU completion of the first cutaway. A second seed draw supplied the pixel hash after the timed completion. The comparison includes browser navigation and device setup within each fresh profile.

| Metric | Original median | Early skipping median | Paired change |
| --- | ---: | ---: | ---: |
| Navigation to first completed cutaway | 2,328.7 ms | 3,436.1 ms | +1,140.0 ms |
| Optional pipeline preparation | 0.0 ms | 1,113.7 ms | +1,113.7 ms |
| First cutaway submission to completion | 16.80 ms | 10.95 ms | −5.90 ms |
| Warmed replay to step 72 | 600.3 ms | 585.9 ms | −9.4 ms |
| Early growth-frame p95 | 13.90 ms | 12.85 ms | −1.05 ms |
| Unfilled early slots | 35.5 | 34.0 | −1.0 |
| Completed growth per second | 138.17 steps/s | 141.33 steps/s | +3.17 steps/s |
| p95 on matched slice completions | 21.75 ms | 21.15 ms | −0.55 ms |

Skipping reached step 72 sooner in five of six warmed replay pairs. Its paired change ranged from −26.4 to +5.8 ms. Both renderers missed zero scheduled callbacks in every replay. The early growth frames often occupied two slots because their completion interval exceeded 8.33 ms. All pairs reached startup completion sooner with the original pipeline. Upfront preparation cost about 1.1 seconds, roughly 120 times the median warmed saving to step 72. The skipping pipeline is available through the benchmark commands.

All 12 ending fields matched direct replay at their own ending steps. The replays completed 260 joint slice requests. The six startup image pairs matched across 3,870,720 pixels.

Chrome verified all seven chart metrics and keyboard navigation at 320 pixels with WebGPU disabled. The archive validator rejected a changed startup image and a frame that skipped beyond the cutoff. The portfolio walkthrough checked 63 archive links, and both the original dispatch runner and the 120 Hz protocol passed. All 18 Rust tests and 128 Deno tests passed.

### Profiling nearest-voxel and trilinear field reads

The nearest-cache variant stores the solid amount and clamped linear voxel index between ray-march samples. It reads the voxel again when the index changes. The clamped-corner variant forms both clamped endpoints once per axis and reuses corner values where the endpoints coincide. It preserves the original corner order and interpolation. Both variants use the chamber field directly and build one ray-march pipeline at startup. [Field-read timing comparison](../crystal-web/paired-profile-study.html#view-reads) · [Offscreen frame pairs](../crystal-web/view-reads-data.json)

Four Chrome sessions per GPU tested eleven 960 × 672 views of the same 63³ fields at steps 0, 96, and 240. The views included surface mode, all three dissolved channels, and alternate orbits. Each matched view rendered in both orders. A GPU pixel comparison ran after the timestamped draws. The table shows candidate-minus-original medians of paired draws across sessions.

| Adapter | Variant | Seeds | Step 96 | Step 240 |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | Nearest cache | +0.009 ms | +0.006 ms | +0.003 ms |
| RTX 5070 Ti | Clamped corners | +0.010 ms | +0.016 ms | +0.014 ms |
| Integrated Radeon | Nearest cache | +0.045 ms | +0.109 ms | +0.016 ms |
| Integrated Radeon | Clamped corners | −0.044 ms | +0.252 ms | +0.229 ms |

All 1,056 image pairs matched across 681,246,720 pixels. The nearest cache had the smaller timing cost across both GPUs and all stages combined. The live runner selected it for the startup and slice-response comparisons.

Four additional pairs per adapter timed the nearest cache on the canvas. Each startup used a fresh Chrome profile and compiled one selected ray-march pipeline during normal lab creation. The fixed 120 Hz runs warmed up with 32 frames and reset to the seeds. Each pair used direct growth, the 960 × 672 cutaway, and the same 72 slice requests across six seconds. [Startup and slice replay](../crystal-web/paired-profile-study.html#view-reads-live) · [Raw startup and playback traces](../crystal-web/view-reads-live-data.json)

| Adapter | Navigation to first cutaway | First submission to completion | Completed growth | Frame p95 | Matched slice p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | −67.00 ms | +0.25 ms | −0.17 steps/s | 0.00 ms | +0.10 ms |
| Integrated Radeon | −83.85 ms | −1.15 ms | +5.50 steps/s | −0.15 ms | +0.85 ms |

The table shows paired medians for nearest cache minus original. The startup changes ranged from −256.5 to +57.3 ms on GeForce and from −450.0 to +70.6 ms on Radeon. Most of the change appeared during lab creation before the first draw. Radeon growth was faster in two replay pairs and slower in two. GeForce ran near the 240 steps/s schedule ceiling and completed every slice request in every run. The exact comparisons paired 288 completed requests on GeForce and 153 on Radeon.

The startup and slice measurements varied across repeats, and the matched-slice medians favored the original on both adapters. The field-read variants are available as benchmark selections. All eight startup image pairs matched across 5,160,960 pixels, and all 16 ending fields matched direct replay.

Chrome verified all six offscreen chart states and ten startup and replay chart states at 320 pixels with WebGPU disabled. The startup validator rejected a changed image. The live walkthrough checked 65 archive links, and the earlier fixed-field and first-cutaway comparisons passed. All 18 Rust tests and 128 Deno tests passed.

### Sharing row and plane offsets in trilinear sampling

The indexed variant clamps both endpoints on each axis, then calculates one linear voxel address and three strides. A stride becomes zero when its two endpoints clamp to the same edge. The shader keeps the original eight ordered loads and the same interpolation. [Field-read comparison](../crystal-web/paired-profile-study.html#view-reads) · [Shared-offset timing archive](../crystal-web/view-reads-indexed-data.json)

Four fresh Chrome sessions per adapter rendered the same eleven 960 × 672 views at steps 0, 96, and 240 of the 63³ chamber. Each view ran in both draw orders, after six warm-up pairs at each stage. The field fingerprints matched the previous field-read study on each adapter. All 528 paired images matched across 340,623,360 RGBA pixel comparisons.

| Adapter | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | +0.001 ms | +0.001 ms | +0.001 ms |
| Integrated Radeon | +0.141 ms | +0.006 ms | −0.050 ms |

The table shows the median of the four session medians of paired candidate-minus-original draw times. Radeon’s step-240 medians ranged from −0.085 ms to +0.045 ms, and three of four favored shared offsets. The seed stage favored the original in three of four Radeon sessions. The gains did not hold across stages, so the shared-offset shader remains a benchmark selection and the experiment ended after the offscreen comparison.

Chrome checked all six adapter and stage selections at 320 pixels, including the values, pixel totals, and archive links for all three variants. The live portfolio walkthrough passed and checked 66 archive links. The earlier Radeon field-read benchmark still matched every image. All 18 Rust tests and 128 Deno tests passed.

### Precomputing the camera basis in Rust

The camera variant calculates the orbit position and the forward, right, and up vectors once before the draw. It packs those four vectors into 64 extra uniform bytes. Each fragment still computes and normalizes its own ray direction, then uses the same intersections, field reads, and shading. [Interactive timing and pixel comparison](../crystal-web/paired-profile-study.html#camera-basis) · [Paired frame archive](../crystal-web/camera-basis-data.json)

Four fresh Chrome sessions per adapter balanced draw order across eleven views of the same 63³ fields at 960 × 672. The fingerprints matched the field-read study at the seeds and at steps 96 and 240. These are medians of session medians of paired GPU draw times, calculated as the camera variant minus the original. CPU setup and the uniform upload are outside the timestamped render passes.

| Adapter | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | −0.0014 ms | −0.0016 ms | −0.0002 ms |
| Integrated Radeon | −0.0568 ms | −0.0093 ms | −0.0985 ms |

All four Radeon sessions favored the camera variant at step 240, with draw changes from −0.1980 ms to −0.0322 ms. The earlier Radeon stages had mixed results. Across 528 image pairs, 490,584 of 340,623,360 pixel comparisons differed. At the seeds and step 96, every difference was at most one level in an 8-bit channel. At step 240, the largest difference was 109 on GeForce and 59 on Radeon. The GeForce maximum appeared in the halite cutaway at an 80% slice height.

The original camera setup remains the live default. The camera variant stays in the benchmark, where the timing can be read alongside the image differences.

Chrome verified all six chart selections, keyboard navigation, and the 320 px layout. The optional renderer drew live cutaway and surface views and resolved a Halite attachment probe. The rebuilt shader reproduced all 66 Radeon pixel counts and maximum errors in a repeat, and the shared-offset benchmark still produced exact images. The live walkthrough checked 67 archive links. All 18 Rust tests and 128 Deno tests passed.

### Computing the camera basis in the vertex shader

The fullscreen triangle evaluates the original WGSL orbit math at its three vertices. Each vertex passes the same position and three basis vectors through flat varyings. Fragments still calculate their own normalized ray direction and use the original intersections, sampling, and shading. The variant uses the original 48-byte uniform payload and enables vertex access to the view buffer. [Camera setup comparison](../crystal-web/paired-profile-study.html#camera-basis) · [Vertex timing archive](../crystal-web/vertex-camera-data.json)

Four fresh Chrome sessions per adapter tested eleven 960 × 672 views of the 63³ chamber in both draw orders. The seed, step-96, and step-240 field fingerprints matched the Rust camera study on each GPU. All 528 image pairs matched byte for byte across 340,623,360 pixel comparisons. The table shows medians of four session medians of paired vertex-minus-original GPU draw times.

| Adapter | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | −0.0004 ms | −0.0024 ms | −0.0011 ms |
| Integrated Radeon | +0.1053 ms | −0.0217 ms | −0.0522 ms |

All four step-240 Radeon sessions favored the vertex variant, with paired changes from −0.343 ms to −0.050 ms. At the seeds, two Radeon sessions favored each path. The GeForce effects stayed below 0.003 ms in magnitude at each stage. The vertex path is available for benchmarking. The mixed timing results leave the original renderer as the live default.

Chrome checked all twelve camera chart selections, keyboard navigation, and the 320 px layout. The optional vertex renderer drew surface, cutaway, and concentration-difference views and resolved both slice probes. The Rust-camera rerun reproduced all 66 archived GeForce pixel counts and maximum errors. The live walkthrough checked 68 archive links. All 18 Rust tests and 128 Deno tests passed.

### Mapping ray-march samples across the chamber

An offscreen diagnostic derives its fragment shader from the original ray marcher. Each fragment counts the iterations of its coarse search and writes the integer to an `R32Uint` attachment. A ray can end before the loop when it misses the chamber or stops at an opaque cut plane. The browser reads the integer texture and archives the counts as deflated little-endian 16-bit values. Both panels use a fixed 0–160 scale, and the 95th percentile is calculated among rays with at least one sample. [Interactive ray-march maps](../crystal-web/paired-profile-study.html#ray-march) · [Raw per-pixel counts](../crystal-web/ray-march-data.json)

The captures used all eleven archived 960 × 672 surface and cutaway views of the 63³ chamber at steps 0, 96, and 240. Every field fingerprint matched the vertex-camera study on its adapter. All 33 maps per adapter were byte-identical in a second independent Chrome capture. Between the two adapters, 232 of 21,288,960 counts differed, with a largest difference of 45 samples.

Every view used 47–85% fewer coarse samples at step 240 than at the seeds. The surface view had the largest total on both GPUs at every stage. On Radeon it fell from 28.12 million to 9.01 million samples, and the 95th percentile fell from 101 to 46. The grown heatmap has dark regions where rays hit the crystal quickly and bright bands in the gaps around its silhouette. The rotated underside cutaway still had the longest upper tail at step 240, with a 95th percentile of 57 samples.

The archived original-renderer medians for that surface view fell from 10.38 ms to 7.36 ms on Radeon and rose from 0.144 ms to 0.225 ms on GeForce. Those GPU timings cover the whole draw, including trilinear hit tests, boundary refinement, and shading. The coarse count guides where to inspect those costs next. [Matched draw timings](../crystal-web/vertex-camera-data.json)

Chrome verified all 44 adapter, view, and grown-stage selections at 320 pixels, including keyboard selection and exact pixel readings. Captures with padded rows returned identical counts for matching rays at two framebuffer sizes. The live walkthrough checked 69 archive links, and the existing vertex-camera benchmark still matched all 66 images in its regression run. All 18 Rust tests and 128 Deno tests passed.

### Counting trilinear work by draw stage

The diagnostic packs five counters into each integer pixel. It tracks coarse search steps, cut-plane samples, trilinear surface tests after the nearest-voxel threshold, and each sample inside hit refinement. A shaded hit also contributes the seven unconditional shading samples used for the finite-difference normal and material color. The case study shows each counter as a heatmap and compares frame totals with the archived original draw times. [Sample heatmaps and timings](../crystal-web/paired-profile-study.html#ray-march) · [Packed count maps](../crystal-web/trilinear-samples-data.json)

Both GPUs captured the same eleven views at the seeds, step 96, and step 240. Each of the 66 maps reproduced in a second Chrome session. Field fingerprints matched the coarse and timing archives, and all 42,577,920 coarse counts matched the original diagnostic. Cut-plane totals held steady across growth stages for every saved view. Trilinear counts increased from the seeds to step 240 in all eleven views on both GPUs.

| GeForce surface view | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| Coarse search | 28,124,104 | 22,712,211 | 9,008,379 |
| Trilinear surface tests | 58,222 | 428,317 | 839,251 |
| Hit refinement | 181,587 | 779,597 | 2,313,367 |
| Shading | 181,587 | 779,597 | 2,313,367 |
| Trilinear total | 421,396 | 1,987,511 | 5,465,985 |
| Original GPU draw | 0.144 ms | 0.188 ms | 0.225 ms |

Refinement and shading accounted for 84.6% of the grown-field trilinear samples in the surface view. Radeon reached nearly the same trilinear total at step 240, with a median surface draw of 7.36 ms compared with 10.38 ms at the seeds. The count comparison identifies likely targets for an isolated shader experiment. [Original draw traces](../crystal-web/vertex-camera-data.json)

Chrome checked all 264 adapter, view, stage, and sample-type selections at 320 pixels. The checks verified colors, exact pixel readings, frame totals, archived draw times, and keyboard selection. The walkthrough checked 70 archive links. The earlier coarse capture reproduced all 33 GeForce maps, and the timed vertex-camera comparison retained pixel parity. All 18 Rust tests and 128 Deno tests passed.

### Sharing corner reads in surface shading

The surface shader samples the refined hit for material color and takes six offset samples for its finite-difference normal. Each original sample asks for eight corners. The variant loads the center corners once. An offset that stays in the same interpolation cell reuses all eight. An offset that crosses a cell boundary reuses a plane of four and reads the next four. Each sample keeps its original interpolation fraction and corner order. [Shading corner comparison](../crystal-web/paired-profile-study.html#shading-corners) · [Footprint totals and paired timings](../crystal-web/shading-corners-data.json)

The footprint diagnostic counted the union of the clamped voxel coordinates at each shaded hit. Each captured word stores the distinct count in its low six bits and the modeled requests in its high bits. A zero word marks a ray that never reached shading. The diagnostic captured 66 maps at the established seed, step-96, and step-240 views across both adapters. Every map reproduced in a second Chrome session. All 4,199,532 shaded rays matched the hit masks from the trilinear diagnostic. A scalar check independently enumerated the corners and verified reuse at 24,500 positions across seven grid sizes.

In the step-240 surface view, both GPUs averaged 23.35 distinct corners and 28.85 requested corners per shaded hit with sharing. The source-level request count fell by 48.5% from 56. On GeForce, 138,083 of 330,481 hits had additional duplicates after clamping.

Four sessions per adapter paired the original and shared-plane draws in both orders at 960 × 672. All 528 image pairs matched across 340,623,360 pixel comparisons. The values below are medians of paired draw changes across the eleven views, calculated as shared planes minus original.

| Adapter | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | +0.0185 ms | +0.0188 ms | +0.0285 ms |
| Integrated Radeon | +0.9820 ms | +1.2568 ms | +1.0543 ms |

Every session median favored the original at each stage. The step-240 surface view added 0.0819 ms on GeForce and 3.138 ms on Radeon. The shared-plane shader remains a benchmark selection.

Chrome verified all 72 chart selections and keyboard navigation at 320 pixels. Switching diagnostic modes preserved counts with padded texture rows, and the optional shader drew one-, two-, and three-mineral fields. The trilinear regression reproduced all 33 GeForce maps. The live walkthrough checked 71 archive links. All 18 Rust tests and 128 Deno tests passed.

### Using fixed indices for shared shading planes

The fixed-index shader uses one corner layout per axis. For an offset that crosses a cell boundary, it reads the four corners of the new plane and selects fixed array slots from the center and new planes. The seven samples keep the same coordinates, interpolation weights, and corner order. The modeled number of corner requests matches the loop-based shader. A scalar check verified 115,248 fixed corner slots against explicit clamped coordinates across seven grid sizes. [Shading comparison](../crystal-web/paired-profile-study.html#shading-corners) · [Matched timing pairs](../crystal-web/shading-corners-fixed-data.json)

Four fresh Chrome sessions per adapter alternated the order of the two sharing variants. Each variant paired its draws against the original in both draw orders at the eleven saved views and three growth stages. Field fingerprints matched the footprint study. All 1,056 image pairs matched across 681,246,720 pixel comparisons.

| Adapter | Sharing variant | Seeds | Step 96 | Step 240 |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | Loop-based | +0.0187 ms | +0.0239 ms | +0.0241 ms |
| RTX 5070 Ti | Fixed-index | +0.0021 ms | −0.0002 ms | −0.0020 ms |
| Integrated Radeon | Loop-based | +1.0261 ms | +1.0170 ms | +1.1646 ms |
| Integrated Radeon | Fixed-index | +0.0995 ms | −0.0299 ms | +0.0102 ms |

The table shows medians of session medians of paired variant-minus-original draw times. Subtracting the loop-based delta from the fixed-index delta within each session shows that fixed indexing recovered a median 0.027 ms on GeForce and 1.159 ms on Radeon across the step-240 views.

The step-240 surface view saved 0.0026 ms against the original on GeForce, with all four pairs favoring fixed indices. The paired Radeon median saved 0.105 ms, with session changes from −0.242 ms to +0.696 ms. The small and variable changes relative to the original leave fixed-index sharing as a benchmark selection.

Chrome verified all 72 chart selections and keyboard navigation at 320 pixels. The fixed-index renderer drew one-, two-, and three-mineral fields. The standalone loop benchmark reproduced exact images in all 66 frame pairs, and the live walkthrough checked 72 archive links. All 18 Rust tests and 128 Deno tests passed.

### Reusing voxel corners in hit refinement

The refinement cache loads the eight corners at the first midpoint and reloads them when the interpolation cell changes. It still evaluates all seven midpoints with their original interpolation weights and solid threshold. The footprint diagnostic starts both refinements from the same interval and compares the final distance and world-space position bit for bit. Its per-pixel word is zero for a ray that stops before refinement. The low three bits encode one plus the number of reused transitions, and the fourth bit flags a different hit. [Refinement comparison](../crystal-web/paired-profile-study.html#refinement-cache) · [Reuse histograms and timing pairs](../crystal-web/refinement-cache-data.json)

Two independent Chrome captures per GPU reproduced every footprint map for the eleven 960 × 672 views and three growth stages. Field fingerprints and all 4,199,532 refined-ray locations matched the trilinear diagnostic. Every final hit distance and position matched. At step 240, 95.2% of transitions across the saved views stayed in one interpolation cell on both adapters. That reduces modeled corner requests from 56 to 10.28 per refined hit.

Four separate timing sessions per adapter paired the cache and original in both draw orders. All 528 image pairs matched across 340,623,360 pixel comparisons. The table shows the median of session medians of paired draw times for the cache minus the original.

| Adapter | Seeds | Step 96 | Step 240 |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | +0.001 ms | −0.003 ms | −0.008 ms |
| Integrated Radeon | +0.025 ms | −0.086 ms | −0.092 ms |

Every step-240 session favored the cache across the saved views. In the surface view, the paired median saving was 0.018 ms on GeForce and 0.323 ms on Radeon, with all four sessions on each adapter favoring the cache. The cache is available in the benchmark for a startup and live-playback comparison.

Chrome verified all 72 chart selections and keyboard navigation at 320 pixels. The renderer drew one-, two-, and three-mineral fields, and switching between all three diagnostics preserved results with padded texture rows. The earlier trilinear and shading diagnostics each reproduced all 33 GeForce maps. The walkthrough checked 73 archive links. All 18 Rust tests and 128 Deno tests passed.

### Replaying the refinement cache at 120 Hz

Four paired sessions per adapter replayed the 63³ chamber at 960 × 672. Each renderer warmed up for 32 frames, reset to the same seeds, and received the same 72 slice requests over six seconds. Both renderers used direct growth. The slice percentile compares requests that completed in both runs. Each startup used a fresh Chrome profile and timed navigation to GPU completion of the first cutaway. [Startup and replay comparison](../crystal-web/paired-profile-study.html#refinement-cache-live) · [Raw timing and input traces](../crystal-web/refinement-cache-live-data.json)

| Adapter | First completed cutaway | First frame latency | Completed growth | Frame p95 | Matched slice p95 |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | −49.60 ms | −0.90 ms | +0.33 steps/s | −0.20 ms | +0.15 ms |
| Integrated Radeon | +23.80 ms | +1.70 ms | +4.00 steps/s | +0.05 ms | +1.00 ms |

The table shows medians of paired cache-minus-original changes. GeForce ran near the 240 steps/s schedule ceiling with 284 joint slice completions. Radeon gained growth throughput in three of four pairs and had 168 joint completions. Its matched slice p95 rose by 0.8–1.3 ms in every pair. Among requests for which both response frames had reached step 240, the median paired p95 change was +0.20 ms on GeForce and −0.30 ms on Radeon across 237 and 112 matched requests respectively.

Startup changes ranged from −110.0 to +147.1 ms on GeForce and −270.8 to +215.8 ms on Radeon. All eight startup image pairs matched across 5,160,960 pixels. All 16 replay endings matched direct growth byte for byte at their own final steps. The cache remains a benchmark selection given the increase in Radeon slice p95 across the full replay.

Chrome verified all 20 nearest-cache and refinement-cache chart selections and keyboard navigation at 320 pixels. The archive validator rejected a changed startup image and a changed ending field. The existing nearest-cache startup mode passed, and the live walkthrough checked 74 archive links. All 18 Rust tests and 128 Deno tests passed.

### Replaying the refinement cache from step 240

Both renderers grew the 63³ chamber to step 240, warmed up for 32 frames, then reset and grew back to step 240 before timing. Each adapter's starting fingerprint matched the offscreen refinement study in all four pairs. At 960 × 672, each six-second replay continued direct growth at a 120 Hz schedule and issued the same 72 slice requests. Renderer order alternated across pairs. All 16 ending fields matched direct growth byte for byte at their own ending steps. [Step-240 replay comparison](../crystal-web/paired-profile-study.html#refinement-cache-mature) · [Raw replay traces](../crystal-web/refinement-cache-mature-data.json)

| Adapter | Completed growth | Frame p95 | Matched slice p95 | Completed slice requests |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | −0.67 steps/s | +0.05 ms | +0.35 ms | −1.5 |
| Integrated Radeon | −7.67 steps/s | +0.15 ms | +0.90 ms | +3.5 |

The table shows medians of paired cache-minus-original changes. GeForce stayed near the 240 steps/s schedule ceiling and had 283 jointly completed slice requests. On Radeon, the second renderer completed more growth in every pair. The cache gained 12.67 and 0.67 steps/s when it ran second, and lost 16.00 and 20.33 steps/s when it ran first. It completed more slice requests in all four Radeon pairs, and its p95 for the 164 jointly completed requests rose in three of those pairs.

The cache remains a benchmark selection. The Radeon throughput pattern makes run order a useful control for the next replay.

Chrome verified all 28 seed and mature replay chart selections and keyboard navigation at 320 pixels. The mature archive validator rejected an incorrect start step, a changed starting fingerprint, and a changed ending field. A seed-start regression matched its archived field, and the live walkthrough checked 75 archive links. All 18 Rust tests and 128 Deno tests passed.

### Measuring run order with the original renderer

Four Radeon control pairs ran the original shader twice. Each pair used a fresh Chrome profile and two lab instances with the same 32-frame warm-up, step-240 reset, 960 × 672 viewport, and six-second 120 Hz replay as the cache comparison. All eight starting fields matched the archived checkpoint and all eight ending fields matched direct growth. [Run-order comparison](../crystal-web/paired-profile-study.html#refinement-order-control) · [Raw control traces](../crystal-web/refinement-order-control-data.json)

| Median paired second-minus-first change | Same shader | Earlier original/cache pairs |
| --- | ---: | ---: |
| Completed growth | −2.83 steps/s | +14.33 steps/s |
| Frame p95 | −0.10 ms | −0.15 ms |
| Matched slice p95 | −1.00 ms | −0.90 ms |
| Completed slice requests | 0 | −1 |

The second run completed more growth in one same-shader pair, with changes of +2.00, −1.67, −10.00, and −4.00 steps/s. The earlier original/cache pairs all favored the second run for growth. Across 160 jointly completed slice requests in the control, per-pair p95 changes ranged from −1.60 to +3.60 ms. The original renderer alone showed mixed second-run changes, so the next comparison will interleave the control and shader pairs to measure both under the same campaign.

Chrome checked all 32 replay chart selections and keyboard navigation at 320 pixels. The archive rejected a different renderer label, reversed run order, and a changed ending field. The existing mature original/cache replay matched its starting field and passed ending-field checks. The live walkthrough checked 76 archive links. All 18 Rust tests and 128 Deno tests passed.

### Interleaving refinement cache tests with same-shader controls

Four Radeon blocks each ran an original/original control and an original/cache comparison in separate fresh Chrome profiles. A pair kept both runs in the same profile. The control came first in blocks 1 and 4, and the cache ran first in blocks 2 and 4. Every run used the archived step-240 field, a 32-frame warm-up followed by reset and regrowth, and the six-second 120 Hz slice schedule at 960 × 672. All 16 ending fields matched direct growth at their own final steps. [Interleaved replay comparison](../crystal-web/paired-profile-study.html#refinement-campaign) · [Raw replay traces](../crystal-web/refinement-campaign-data.json)

The cache change subtracts the original renderer from the cache in each pair. The control uses the same order of subtraction. It uses first minus second when the cache runs first, and second minus first when the cache runs second. Slice p95 uses the 124 requests completed by all four runs in their block.

| Paired median change | Control aligned to cache position | Cache minus original | Cache change minus control change |
| --- | ---: | ---: | ---: |
| Completed growth | +3.67 steps/s | +2.33 steps/s | −0.67 steps/s |
| Frame completion p95 | −0.10 ms | −0.70 ms | −0.45 ms |
| Matched slice p95 | −1.80 ms | −0.20 ms | +1.60 ms |
| Completed slice requests | −3 | −3 | 0 |

The last column subtracts the aligned control within each block before taking the median. In chronological order, the second original run gained 7.67–22.00 steps/s across the four controls, with a median gain of 16.33 steps/s. The earlier same-shader study had a median second-run change of −2.83 steps/s.

The cache lowered frame-completion p95 in every comparison pair, with savings of 0.30–0.80 ms. Its matched slice p95 changed by −3.20, +2.80, +1.30, and −1.70 ms. Growth and slice response both varied across blocks. The cache remains a benchmark selection.

Independent scoring from the raw frame traces matched all four blocks. The archive validator rejected altered pair order, starting fields, and ending fields. Chrome checked all four metrics and keyboard selection at 320 pixels. The standalone control passed its field checks, and the live walkthrough checked 77 archive links. All 18 Rust tests and 128 Deno tests passed.

### Replaying refinement in separate Chrome processes

The Radeon follow-up opened one fresh Chrome process and profile per measured run. It kept the four balanced blocks, the archived 63³ step-240 field, the 32-frame warm-up and reset, and the six-second 120 Hz slice schedule at 960 × 672. All 16 ending fields matched direct growth at the measured ending step. [Separate-process comparison](../crystal-web/paired-profile-study.html#refinement-isolated) · [Raw traces](../crystal-web/refinement-isolated-data.json)

In the same-shader controls, the second run changed completed growth by −0.67, +8.00, −4.00, and +4.00 steps/s. The median was +1.67 steps/s, down from +16.33 in the earlier shared-process campaign. The campaigns ran at different times, so runtime conditions could also have contributed to the change.

| Paired median change | Control aligned to cache position | Cache minus original | Cache change minus control change |
| --- | ---: | ---: | ---: |
| Completed growth | −4.00 steps/s | +5.33 steps/s | +11.33 steps/s |
| Frame completion p95 | −0.20 ms | −0.35 ms | −0.20 ms |
| Matched slice p95 | +0.40 ms | −0.15 ms | +0.50 ms |
| Completed slice requests | −1 | +0.5 | +1.5 |

The last column subtracts the aligned control before taking the median across blocks. The cache gained growth in three blocks, with paired changes of +13.33, +4.00, +6.67, and −15.00 steps/s. Across the 129 requests completed by all four runs in their block, per-block cache changes in slice p95 ranged from −2.20 to +2.00 ms. The variation in growth and slice latency keeps the cache in the benchmark menu.

Independent scoring matched all four blocks. The archive checks rejected missing process isolation, altered pair order, a different starting field, and an invalid ending field. Chrome matched all four metric selections and keyboard navigation at 320 pixels in both comparison panels. The browser walkthrough checked 78 archive links. All 18 Rust tests and 128 Deno tests passed.

### Comparing Chrome process reuse within one Radeon campaign

Each repeat captured both process setups consecutively. The shared setup launched one fresh Chrome process for each original/original or original/cache pair. The separate setup launched one for each run. Repeats ran in the order 1, 3, 2, 4 so the first setup alternated and was balanced against both pair order and cache position. All 32 runs used the archived step-240 field, the same warm-up and reset, and the six-second 120 Hz schedule. Each ending field matched direct growth at its measured step. [Process comparison](../crystal-web/paired-profile-study.html#refinement-processes) · [Raw traces](../crystal-web/refinement-processes-data.json)

| Median change | Shared process | Separate processes | Separate minus shared within each repeat |
| --- | ---: | ---: | ---: |
| Same-shader growth, second minus first | −3.83 steps/s | −0.67 steps/s | +0.83 steps/s |
| Cache growth versus original | −1.83 steps/s | −1.50 steps/s | +0.17 steps/s |
| Cache growth after subtracting the aligned control | +2.00 steps/s | −2.67 steps/s | −4.33 steps/s |
| Cache frame completion p95 versus original | +0.15 ms | −0.30 ms | −0.50 ms |
| Cache matched slice p95 versus original | −0.30 ms | +3.00 ms | +2.90 ms |

The second same-shader run completed less growth in three of four repeats under each setup. The within-repeat process difference ranged from −5.00 to +11.67 steps/s, with a median of +0.83 steps/s. The earlier shared-process campaign recorded a second-run gain of +16.33 steps/s under the same schedule. Four repeats on one integrated GPU give limited evidence for a repeatable process effect.

With separate processes the cache lowered frame completion p95 in all four repeats, while slice p95 rose in three. The slice response metric used 103 requests completed by all eight runs in their respective repeats. The cache's growth changes and this latency trade-off support treating it as an experimental renderer.

Independent scoring from the traces verified the eight-run slice intersection, all comparison values, and the order balance. The archive rejected reversed repeat and setup orders, an altered process flag, and changed starting and ending fields. Chrome checked all 12 selections and keyboard navigation at 320 pixels and rechecked both earlier replay panels. The live walkthrough checked 79 archive links. All 18 Rust tests and 128 Deno tests passed.

### Opening the case study with verified performance results

The case study opens with two measured examples and links to the detailed charts and ways to repeat each workload. The 64³ GeForce example shows the 30.5% median paired reduction in GPU compute span from sharing voxel reads between the two profiles. It gives the absolute pass times and the separate standard-browser readback result. The Radeon example shows the 160³ Adaptive playback trade-off, with slice p95 falling from 143.5 to 39.5 ms while growth fell from 104.7 to 45.0 steps/s. Both settings completed every slice request in the matched runs. [Performance summary](../crystal-web/paired-profile-study.html#performance)

The summary renders from HTML. Chrome checked its values against the profiling reports and the recorded playback requests and batches. It tested the layout at 320, 768, and 1280 pixels, followed the links by keyboard, and opened the archived batch replay without WebGPU. The 64³ download matched the archived recipe. Loading it into the live lab, restoring step 96, and running the profile benchmark reproduced the saved voxel fingerprint. The standard walkthrough checked 79 archives and live WebGPU growth. All 128 Deno tests passed.

### Replaying the paired profile benchmark from the case study

**Reproduce the benchmark** opens the lab with the archived 64³ GeForce run selected. **Restore and benchmark** recreates the nearby-pair halite field at step 96, runs the separate and fused GPU passes, then opens the saved-run comparison. The comparison shows each path’s timings and whether the sampled voxel bytes match. The guide loads the recipe from the same archive used by the case study. [Performance summary](../crystal-web/paired-profile-study.html#performance) · [Guided benchmark](../crystal-web/index.html?replay=halite-profiles#profile-replay)

Chrome followed the performance link at 320 pixels without WebGPU. The live run cancelled during restore, retried, and reproduced the saved GeForce fingerprint with all 64 counts and 65 signed-flow totals validated. A delayed archive fetch preserved a newer manual import, and a failed fetch left the manual loader available. The walkthrough checked all 79 archive links. All 18 Rust tests and 128 Deno tests passed.

### Connecting the lab walkthrough to both guided replays

**Compare GPU performance** leads to the case-study summary from the main lab walkthrough and the growth gallery. The browser check follows those links through the shared chamber and gallery, then opens the profile and batch replays from the summary. [Lab walkthrough](../crystal-web/index.html#walkthrough) · [Performance summary](../crystal-web/paired-profile-study.html#performance)

The locked offline build started in an empty Cargo target directory. The Windows GNU toolchain used its bundled linker for the host build scripts, and wasm-bindgen 0.2.127 generated the browser package. Deno served the generated JavaScript and Wasm byte for byte and returned `application/wasm` for the binary.

Both GPUs completed the full live route. The 64³ profile replay cancelled, retried, and passed scalar count and flow validation on each adapter. GeForce reproduced the archived fingerprint, and Radeon correctly reported a different fingerprint. Both six-second 160³ captures on each GPU matched their archived grid, starting step, render sizes, chart settings, and slice schedule. Eight-step and Adaptive each completed 30 of 30 slice requests.

The 320 px browser preview opened both archived replays with WebGPU disabled. Keyboard navigation reached the visible summary at 320 and 1280 pixels. The walkthrough checked all 79 archive links. All 18 Rust tests and 128 Deno tests passed.

### Refreshing the portfolio project brief

The two-page brief now shows the live desktop three-mineral cutaway at step 120 and the 390 px performance summary with WebGPU disabled. It records the paired GPU profiling result and the Adaptive playback trade-off, gives the PowerShell commands for a local build, and links to the two guided replays. It cites the verified site revision `1ac9001`. [Project brief](pattern-engine-project-brief.pdf)

Both rendered pages fit with their captions and footers visible. The tagged PDF contains both screenshots and six embedded links. The five local destinations returned successfully, and the workspace brief and Git copy had matching SHA-256 fingerprints.

### Validating isolated beryl growth

Beryl adds a hexagonal prism to the isolated-growth experiments. Three unit normals in the XZ plane are spaced 60° apart and represent six opposite prism walls. A Y-axis normal represents the two basal faces. The seed half-length is 1.8 times its apothem. The CPU and WGSL apply the same attachment rule, with a multiplier that rises from 1.0 at a side-facing normal to 1.45 at a basal normal. The rates are qualitative. [USGS observations of beryl prisms](https://pubs.usgs.gov/bul/1011/report.pdf#page=51) · [Beryl diffraction study](https://msaweb.org/AmMin/AM78/AM78_762.pdf)

An initial attachment coefficient of 0.25 filled the axial extent of the 64³ test by step 120. At 0.09 the seed gained solid, both ends stayed inside the volume, and the occupied axial span remained more than 1.3 times the longer transverse span. The browser uses the existing single-mineral field layout, with a separate beryl palette for surface and cutaway shading. [Isolated beryl](../crystal-web/index.html?experiment=beryl#lab)

Direct and tiled Vulkan output passed the Rust reference and inventory checks on both GPUs, across five grid and rotation cases from 12³ to 64³. The 64³ test ran 120 steps at 18° and initial dissolved level 0.64. The table gives the maximum absolute field error and relative inventory drift across the checked paths.

| GPU | Direct field error | Tiled field error | Inventory drift |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 5.960 × 10⁻⁷ | 5.960 × 10⁻⁷ | 4.171 × 10⁻⁸ |
| Integrated Radeon | 7.153 × 10⁻⁷ | 7.153 × 10⁻⁷ | 4.168 × 10⁻⁸ |

Chrome restored the seed, grew the 3D view and cutaway, and exported and reloaded the 64³ pre-grown benchmark on both GPUs. The GPU fields differed from the CPU reference by at most 1.192 × 10⁻⁷ in that benchmark. A screenshot of the grown simulation provides the 320 px preview without WebGPU. [Captured beryl](../crystal-web/beryl.jpg)

The native fluorite and three-mineral checks passed. Chrome reproduced all eight existing gallery images byte for byte and passed both guided replays. All 20 Rust tests and 129 Deno tests passed.

### Comparing halite and beryl in a shared chamber

The two-channel solver puts a halite cube and an elongated beryl prism in the same lattice. Each phase conserves its dissolved and solid material while sharing pore-dependent mobility and solid capacity. Each isolated control copies its seed voxel for voxel and redistributes the same dissolved inventory uniformly across its open pore volume. The matched trials run for 120 steps on a 64³ field at 18° with both starting dissolved levels set to 0.64. [Live trial](../crystal-web/index.html?experiment=halite-beryl#lab) · [Captured surface](../crystal-web/halite-beryl.jpg)

| Mineral | Solid gain alone | Solid gain together | Shared change |
| --- | ---: | ---: | ---: |
| Halite | 25,254.167 | 27,760.235 | +9.92% |
| Beryl | 9,875.543 | 9,637.618 | −2.41% |

The table uses the GeForce direct run. Integrated Radeon agreed to within 0.001 in solid gain. Across all three trial fields and both GPU kernels the maximum absolute CPU–GPU error was 1.91 × 10⁻⁶ on the RTX 5070 Ti and 2.10 × 10⁻⁶ on Radeon. The largest relative inventory drift was 3.63 × 10⁻⁸. The broader GeForce checks covered simultaneous growth, absent dissolved supplies, and aligned and partial workgroups through 200 steps. The existing halite–calcite checks passed.

The Vulkan benchmark grew each of the three workloads to step 96 on the CPU, then timed 24 steps with each GPU kernel across five samples. Each workload used the same two-channel layout. The table reports median GPU compute spans in milliseconds.

| GPU | Shared direct / tiled | Halite alone direct / tiled | Beryl alone direct / tiled |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 0.1918 / 0.2016 | 0.1867 / 0.1985 | 0.1875 / 0.2040 |
| Integrated Radeon | 24.3930 / 97.4592 | 24.3177 / 96.9487 | 24.2962 / 97.7154 |

The Radeon shared timings ranged from 23.7019 to 26.9934 ms for direct and 96.1309 to 99.2382 ms for tiled. The GeForce trial had an overlapping timing range across its two kernels. The native command also reports wall-clock timings separately.

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --competition
```

Chrome grew the two crystals, verified the live per-mineral inventories, and reproduced the matched-trial growth changes on both GPUs. The beryl difference map replayed all 64 saved line samples exactly. The pre-grown benchmark exported and reloaded a report containing both minerals. The 320 px preview showed the captured surface and both crystal habits with WebGPU disabled. The live walkthrough passed, and all eight existing three-mineral gallery renders matched their captured files byte for byte. All 21 Rust tests and 131 Deno tests passed.

### Measuring halite and beryl around the workgroup boundary

The native `--halite-beryl --boundary` command compares the shipped direct and striped tiled kernels, direct with the tiled workgroup shape, and the two tiled caches. All five use the original transport formula. Each sample restores its grid’s step-96 Rust field at 18° and dissolved levels 0.64 and 0.64. Each path runs one warm-up and 11 timed samples of 24 steps, with the starting kernel rotating between rounds. The final field of a separate validation run is checked against step 120 of the scalar reference, including both inventories.

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --boundary
cargo run --locked --release --bin crystal-bench -- --halite-beryl --boundary 65 64 63
```

Vulkan used the integrated AMD Radeon with driver 2026.04.17 and the RTX 5070 Ti with driver 610.88. Direct3D 12 used the same Radeon with driver 32.0.21042.62 and DXC from Windows SDK 10.0.26100.0. Set `WGPU_ADAPTER_NAME` and `WGPU_BACKEND` to select the adapter and backend. For the Direct3D 12 run, set `WGPU_DX12_COMPILER=Dxc` and put the SDK’s x64 bin directory on the process path. Each entry gives the GPU median in milliseconds for the ascending and descending grid runs.

| Adapter | Grid | Direct 32 × 2 × 2 | Direct 16 × 4 × 4 | Tiled striped | Tiled cached | Tiled concentrations |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 63³ | 21.443 / 21.733 | 20.681 / 20.383 | 95.534 / 94.851 | 133.643 / 133.942 | 93.036 / 92.185 |
| Radeon Vulkan | 64³ | 23.879 / 23.680 | 21.789 / 22.040 | 98.409 / 98.244 | 140.593 / 139.885 | 99.967 / 100.884 |
| Radeon Vulkan | 65³ | 26.954 / 25.134 | 26.302 / 24.887 | 130.785 / 130.546 | 182.032 / 181.423 | 127.227 / 126.974 |
| GeForce Vulkan | 63³ | 0.180 / 0.181 | 0.186 / 0.186 | 0.195 / 0.196 | 0.213 / 0.212 | 0.192 / 0.193 |
| GeForce Vulkan | 64³ | 0.187 / 0.188 | 0.194 / 0.193 | 0.199 / 0.201 | 0.224 / 0.224 | 0.197 / 0.198 |
| GeForce Vulkan | 65³ | 0.219 / 0.218 | 0.216 / 0.216 | 0.227 / 0.226 | 0.262 / 0.263 | 0.216 / 0.215 |
| Radeon Direct3D 12 | 63³ | 20.028 / 20.462 | 18.516 / 17.676 | 40.863 / 41.491 | 43.460 / 43.506 | 26.264 / 26.218 |
| Radeon Direct3D 12 | 64³ | 22.799 / 22.838 | 19.352 / 19.147 | 41.515 / 41.685 | 43.547 / 43.484 | 27.169 / 27.026 |
| Radeon Direct3D 12 | 65³ | 24.132 / 23.783 | 22.516 / 22.097 | 56.003 / 55.883 | 60.576 / 60.499 | 36.035 / 35.845 |

On Radeon Vulkan, tiled striped took 4.12–5.19 times as long as the shipped direct kernel. With both paths at 16 × 4 × 4, the ratio was 4.46–5.25. The gap already existed at 64³, where every lane was in bounds. The striped loader stages 544 voxel reads per full 256-lane group, 2.125 per voxel, and synchronizes the group before using the tile. Those counts describe explicit requests before hardware caching. The timing includes staging, synchronization, and the rest of the growth pass. On GeForce the shipped tiled median was 4–8% longer than direct on the tested grids.

On Radeon Direct3D 12 with DXC, tiled striped took 1.82–2.35 times as long as the shipped direct kernel. The concentration-only cache lowered the striped tile median by 35–37% across both Direct3D 12 runs. The 16 × 4 × 4 direct path had the lowest Radeon median at every tested grid on both backends. The Radeon runs changed the backend and shader compilation path together.

At 65³, 25.76% of the 16 × 4 × 4 lanes and 34.33% of the 32 × 2 × 2 lanes were outside the field. Radeon’s striped median rose by about 33% from 64³ to 65³. Across those two sizes the amount of valid work also grew by 4.76%, and the simulations used different fields. A fixed-field padding control can measure the cost of dispatching the extra groups on its own.

All 90 path checks passed. The maximum absolute field error was 4.17 × 10⁻⁷, and the largest relative inventory drift was 4.93 × 10⁻⁹. The broader halite–beryl checks and the halite–calcite smoke benchmark passed on Radeon Vulkan. All 21 Rust tests and 131 Deno tests passed.

### Isolating dispatch padding for halite and beryl

The fixed-field benchmark keeps the 64³ voxel buffers, model uniforms, and five pipelines from the boundary sweep. It restores the same step-96 Rust field before every sample and advances it by 24 steps. The padded dispatch uses group counts for 65³ while the shader’s field edge stays at 64. A separate readback checks that each normal and padded pair produces byte-identical fields, agrees with the step-120 Rust reference, and conserves both inventories.

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --dispatch-padding
```

For 32 × 2 × 2, the dispatch grows from 2,048 to 3,267 groups. For 16 × 4 × 4, it grows from 1,024 to 1,445. Every added group begins outside the 64³ field on at least one axis. The direct shader returns before loading voxels. Each tiled loader stages its clamped neighbors and reaches the barrier before its lanes return. For the tiled paths, the extra 421 groups per step issue 229,024 modeled voxel requests before hardware caching. A genuine 65³ field also adds 12,481 valid voxel updates per step and changes the storage strides.

The integrated Radeon ran three repeats on Vulkan and three on Direct3D 12 with DXC, alternating the backend order across repeat blocks. Each path ran one warm-up and 11 timed samples per repeat. The first path rotated across sample rounds. Driver and SDK versions matched the boundary sweep.

The timings below are medians of the three repeat GPU medians in milliseconds. The percentage is the median change calculated within each normal and padded pair.

| Kernel | Vulkan normal → padded | Vulkan change | Direct3D 12 normal → padded | Direct3D 12 change |
| --- | ---: | ---: | ---: | ---: |
| Direct 32 × 2 × 2 | 24.136 → 23.787 | −1.63% | 23.414 → 22.793 | −2.65% |
| Direct 16 × 4 × 4 | 21.760 → 22.102 | +2.70% | 19.581 → 19.395 | −0.95% |
| Tiled striped | 97.006 → 123.999 | +27.63% | 41.400 → 54.271 | +31.24% |
| Tiled cached | 139.737 → 176.940 | +26.49% | 43.639 → 59.975 | +37.42% |
| Tiled concentrations | 99.117 → 122.319 | +23.15% | 26.734 → 35.519 | +32.86% |

The normal and padded timing ranges overlapped for both direct shapes in every repeat. The padded tiled samples were consistently slower than the normal samples for all three loaders. For the striped loader, the paired increases ranged from 26.82% to 28.31% on Vulkan and 30.41% to 31.98% on Direct3D 12. The fixed-field overhead is close in magnitude to the roughly 33% and 34–35% increases observed with the actual 65³ field. At 64³, before any extra groups were dispatched, both backends already measured a large gap between the striped and direct kernels at the same workgroup shape.

All 30 padded fields matched their normal GPU fields byte for byte. The maximum absolute error against Rust across the 60 outputs was 4.172 × 10⁻⁷. The largest relative inventory drift was 3.645 × 10⁻⁹. The original three-mineral padding benchmark kept its report format and passed on GeForce Vulkan, as did the halite–beryl boundary smoke benchmark. All 21 Rust tests and 131 Deno tests passed.

### Presenting halite and beryl performance

The portfolio case study puts the actual 63³–65³ sweep next to the fixed 64³ control. One selector changes both tables between Radeon Vulkan and Direct3D 12 with DXC. The GeForce Vulkan selection shows its grid sweep. Both tables use the same timing scale for the selected backend. The page links to the shared chamber, the live two-kernel benchmark, and the native commands. [Portfolio comparison](../crystal-web/paired-profile-study.html#halite-beryl-performance)

The download keeps all 12 native reports and their 150 measurement rows, with GPU and wall-clock ranges, field error, and inventory drift. The site checks the expected recipe, coverage, repeat counts, and padded field matches before showing the comparison. The fixed-field percentage uses the median of the within-repeat normal and padded changes. [Native archive](../crystal-web/halite-beryl-performance-data.json)

Chrome checked the keyboard selector and table layout at 320, 768, and 1365 pixels with WebGPU disabled. A blocked archive left the native commands and chamber link available. The full walkthrough checked 80 archive links, downloaded the native reports byte for byte, and followed the new benchmark link to a validated 64³ WebGPU run from step 96. All 133 Deno tests passed.

### Comparing browser and native halite and beryl timings

Chrome 158.0.8127.37 on Windows ran three repeats each on integrated Radeon and RTX 5070 Ti. Each repeat used a fresh profile and a tab without the animation loop. The first grid rotated through 63³, 64³, and 65³. Each browser run rebuilt the default step-96 field with Rust/WebAssembly and ran one warm-up and five timed 24-step samples per kernel. The native Vulkan sweep used the same field settings, the same 32 × 2 × 2 direct and 16 × 4 × 4 striped tiled workgroups, and 11 timed samples. The archive gives the Chrome flags, Wasm fingerprint, and every validated grid report. [Browser and native comparison](../crystal-web/paired-profile-study.html#halite-beryl-browser) · [Browser reports](../crystal-web/halite-beryl-browser-data.json)

At 64³, the table shows medians across repeat medians in milliseconds.

| Adapter | Kernel | Vulkan GPU pass | Chrome GPU pass | Vulkan wall | Chrome wall |
| --- | --- | ---: | ---: | ---: | ---: |
| Radeon | Direct | 23.78 | 22.22 | 25.57 | 24.40 |
| Radeon | Tiled striped | 98.33 | 23.78 | 99.14 | 26.30 |
| RTX 5070 Ti | Direct | 0.188 | 0.176 | 0.277 | 3.00 |
| RTX 5070 Ti | Tiled striped | 0.200 | 0.211 | 0.289 | 2.90 |

Radeon’s Chrome tiled medians ranged from 21.19 to 23.78 ms across the three grids. The native Vulkan tiled median rose from 95.19 to 130.67 ms. GeForce’s Chrome GPU medians stayed below 0.26 ms across both kernels and three grids, while its wall medians ran from 2.90 to 3.80 ms. Both implementations start the wall timer after field upload and command encoding. The browser waits for a queue completion callback, and native waits with device polling. The comparison measures the tested runtime and backend combinations together.

All 18 browser workloads passed field and inventory validation. Across the 54 measurement rows, the largest absolute CPU–GPU field error was 3.576 × 10⁻⁷ and the largest relative inventory drift was 2.395 × 10⁻⁹.

The live link opens halite–beryl with the pre-grown boundary grid set. Chrome validated that sweep on both adapters. The walkthrough export included all three grids at step 96. The case study checked both timing selectors by keyboard at 320, 768, and 1365 pixels, handled a blocked archive, and verified all 81 archive links. The older chamber boundary and split links retained their presets, and the existing three-mineral runner validated all three grids. All 135 Deno tests passed.

### Testing extra workgroups in WebGPU

The native padding experiment now shares its field preparation, timing, and validation code with WebAssembly. Chrome reused the shipped 32 × 2 × 2 direct and 16 × 4 × 4 striped tiled kernels. It dispatched the workgroup counts for 64³ and 65³ on the same 64³ storage and restored the step-96 field before each 24-step sample. The direct dispatch grew from 2,048 to 3,267 groups and the tiled dispatch from 1,024 to 1,445. The four paths rotated across one warm-up and 11 timed samples per repeat. Native used the same sample counts and interleaved all five kernels with both dispatch sizes. Chrome 158.0.8127.37 used three fresh sessions per GPU. [Case-study control](../crystal-web/paired-profile-study.html#halite-beryl-browser-padding) · [Browser padding reports](../crystal-web/halite-beryl-browser-padding-data.json)

| GPU and runtime | Direct normal → padded | Direct paired change | Tiled normal → padded | Tiled paired change |
| --- | ---: | ---: | ---: | ---: |
| Radeon Chrome | 22.242 → 22.466 ms | +1.32% | 23.448 → 23.200 ms | +0.28% |
| Radeon Vulkan | 24.136 → 23.787 ms | −1.63% | 97.006 → 123.999 ms | +27.63% |
| Radeon Direct3D 12 with DXC | 23.414 → 22.793 ms | −2.65% | 41.400 → 54.271 ms | +31.24% |
| RTX 5070 Ti Chrome | 0.1765 → 0.1802 ms | +2.10% | 0.2113 → 0.2419 ms | +14.50% |

Each GPU time is a median of repeat medians. The change is the median of the percentage changes computed within repeats. On Radeon Chrome, the three tiled changes ranged from −1.06% to +3.27%, and the normal and padded GPU timing ranges overlapped in all three repeats. GeForce Chrome’s tiled changes ranged from +14.13% to +14.83%, a median increase of about 0.031 ms. Its wall-clock ranges overlapped across all three repeats. The control isolates extra groups within each runtime and measures the full tested stack in the comparison across runtimes.

All 12 padded Chrome fields matched their normal outputs byte for byte. Across the 24 validated outputs, the maximum absolute CPU–GPU difference was 2.980 × 10⁻⁷, and the largest relative inventory drift was 2.395 × 10⁻⁹.

Chrome checked the keyboard kernel selector at 320, 768, and 1365 pixels, verified all 82 archive links, and downloaded the fixed-field reports byte for byte. The existing live walkthrough and both native padding commands passed. All 21 Rust tests and 137 Deno tests passed.

### Splitting the boundary for halite and beryl

The two-mineral solver reuses the shared chamber’s partition and boundary WGSL. At 65³, 1,024 tiled groups update the aligned 64³ interior. Another 98 direct groups of 128 lanes cover the remaining 12,481 voxels in three disjoint slabs. Both dispatches use the full 65³ source field, so tiles along the interior seam still read their boundary neighbors. The destination becomes the next source after both dispatches finish. At aligned 64³ the split path dispatches a single tiled pass.

The model counts 786,080 explicit voxel requests per step for full tiling and 644,423 for the split at 65³, a reduction of 18.0% before hardware caching. The split issues two dispatches per step on that grid. The coverage check writes a NaN sentinel into the destination, advances a step, and checks every output against Rust. The benchmark then restores the same step-96 field for every 24-step sample and checks each final field and both inventories.

Each adapter ran three repeats on native Vulkan and Chrome 158.0.8127.37. The first grid rotated among 63³, 64³, and 65³. Each path ran a warm-up and 11 timed samples. The Chrome runner uses a fresh profile and the detailed GPU timestamp flag. The archive includes individual GPU and wall-clock timings, coverage counts, the Wasm fingerprint, and the split-to-tiled field comparisons. [Recorded runs](../crystal-web/halite-beryl-split-data.json)

The 65³ GPU times below are medians of the three repeat medians in milliseconds. The percentage is the median of each repeat’s split change relative to full tiling.

| Adapter and runtime | Direct | Tiled | Split | Paired split change |
| --- | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 25.271 | 130.561 | 101.868 | −21.95% |
| Radeon Chrome | 25.606 | 24.107 | 25.009 | +4.91% |
| RTX 5070 Ti Vulkan | 0.2180 | 0.2259 | 0.2554 | +12.93% |
| RTX 5070 Ti Chrome | 0.2101 | 0.2585 | 0.2497 | −3.40% |

Radeon Vulkan’s split GPU time fell 21.92–23.09% across the three 65³ repeats. Its wall-clock median improved by 20.69% within repeats. Whole-grid direct reads still had the lowest median on that stack. GeForce Chrome’s split GPU time fell 2.96–3.45%. Its wall-clock change ranged from −7.50% to +13.89%, with overlapping sample ranges each time. At aligned 64³, the split and tiled sample ranges overlapped in every repeat on all four stacks. The experiment keeps the split available as a benchmark path.

All 36 recorded split fields matched full tiling byte for byte. Across the 108 timing rows, the maximum absolute CPU–GPU field error was 4.172 × 10⁻⁷ and the largest relative inventory drift was 4.931 × 10⁻⁹.

The native smoke checks also passed at 12³, 66³, and 68³. The 12³ field uses only the direct boundary dispatch. The original three-mineral split passed on native Vulkan and in Chrome, and the live walkthrough passed with the rebuilt Wasm package. The server returned the 12-run split archive byte for byte. All 21 Rust tests and 137 Deno tests passed.

### Showing the split partition and measured trade-offs

The case study links the fixed-field control to the split benchmark on the actual grids. One grid selector redraws the exploded interior and slabs and selects the corresponding measurements. Region buttons expose voxel counts and coordinate bounds. At 64³, the figure shows the aligned tiled box and the timing table identifies the shared dispatch. The voxel-slice explorer opens at the same selected grid. [Split comparison](../crystal-web/paired-profile-study.html#halite-beryl-split)

The timing table switches between Radeon and GeForce and between GPU pass and wall-clock time. It marks the fastest path in each runtime and derives the split change from paired repeats. The archive reader requires the expected grid order, partition geometry, validated coverage, and byte equality across all 36 split fields. The diagram uses the same partition calculations as the workgroup explorer.

Chrome verified the drawn regions, keyboard selection, and table layout at 320, 768, and 1365 pixels. The diagram stayed interactive with the timing archive blocked. The walkthrough downloaded the split reports byte for byte, checked all 83 archive links, opened the matching voxel slices, and passed the live replays and sweep. All 139 Deno tests passed.

### Comparing the split at 96 and 97 voxels per axis

The larger split benchmark uses the same two-mineral recipe, scalar step-96 preparation, and 24-step samples as the 63³–65³ study. Each adapter ran four repeats on native Vulkan and four on Chrome. Each runtime started with 96³ twice and 97³ twice. Adapter and runtime order were balanced. Every path used one warm-up and 11 timed samples. The native binary and browser Wasm package are the builds used for the earlier split study. [Recorded larger-grid runs](../crystal-web/halite-beryl-split-96-97-data.json)

At 96³ the split uses one dispatch of 3,456 tiled workgroups. At 97³ it adds 219 direct workgroups for the 27,937 boundary voxels. The model counts 2,380,000 voxel requests per step for full tiling and 2,075,623 for the split, a 12.8% reduction before hardware caching. At 65³ the modeled reduction was 18.0%.

GPU times are medians of the four repeat medians in milliseconds. The last column takes the median of the split change relative to full tiling within each repeat.

| Adapter and runtime | Grid | Direct | Tiled | Split | Paired split change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 96³ | 84.551 | 321.484 | 321.407 | −0.07% |
| Radeon Vulkan | 97³ | 88.656 | 397.500 | 335.820 | −15.52% |
| Radeon Chrome | 96³ | 77.238 | 67.112 | 67.177 | +0.11% |
| Radeon Chrome | 97³ | 89.500 | 79.053 | 81.734 | +3.29% |
| RTX 5070 Ti Vulkan | 96³ | 0.5622 | 0.6404 | 0.6430 | +0.41% |
| RTX 5070 Ti Vulkan | 97³ | 0.6219 | 0.6755 | 0.7326 | +8.41% |
| RTX 5070 Ti Chrome | 96³ | 0.5124 | 0.6323 | 0.6329 | +0.04% |
| RTX 5070 Ti Chrome | 97³ | 0.6069 | 0.7434 | 0.6955 | −6.45% |

At aligned 96³, the tiled and split GPU sample ranges overlapped in all 16 comparisons. At 97³, every repeat kept the direction observed at 65³ for its adapter and runtime. Radeon Vulkan's paired GPU reduction was 15.52%, down from 21.95% at 65³. GeForce Chrome's reduction rose from 3.40% to 6.45%. Direct had the lowest 97³ GPU median on native Vulkan on both adapters and on GeForce Chrome. Full tiling led on Radeon Chrome.

Radeon Vulkan's split wall time fell by a paired median of 15.18% at 97³. On GeForce Chrome, wall-clock changes ranged from −7.84% to +19.15% across the four repeats, with overlapping sample ranges. The archive retains those wall measurements separately from GPU pass times.

All 32 split outputs were byte-identical to full tiling. Across the 96 timing rows, the maximum absolute difference from Rust was 3.576 × 10⁻⁷ and the largest relative inventory drift was 6.908 × 10⁻⁹.

The Chrome runner accepts explicit split grid edges and rejects duplicate or out-of-range edges. The default 63³–65³ sweep still validated. The server returned the 16-run archive byte for byte. All 139 Deno tests passed.

### Exploring the larger split boundary

The split case study groups the 63³–65³ and 96³–97³ sweeps in one grid selector. At 96³ the diagram shows a single tiled interior. At 97³ the X, Y, and Z slabs expose their bounds and voxel counts. The timing table marks the lowest median for each runtime and shows how many repeats and matching fields support the selected sweep. At 97³, direct led on Radeon Vulkan and both GeForce runtimes by GPU pass time. Tiling led on Radeon Chrome. [Open the 97³ comparison](http://127.0.0.1:8080/paired-profile-study.html?split-grid=97#halite-beryl-split)

The 97³ slice explorer can step between the last tiled Z layer and the outer layer of 9,409 direct voxels. Both links carry the selected grid between the explorer and timing table. Each archive is validated independently against its grid order, repeat count, geometry, and byte comparisons. [Explore the 97³ slices](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=97#workgroups)

Chrome verified the diagram and keyboard controls at 320, 768, and 1365 pixels. Blocking the larger archive left the geometry and earlier timings available. The portfolio walkthrough checked the 97³ round trip, the two split archive downloads, all 84 archive links, and the live WebGPU replays and sweep. All 141 Deno tests passed.

### Measuring the X slab at 100 and 104 voxels per axis

The two grids align with the 4-voxel tile dimensions along Y and Z. The split uses a 96-voxel tiled extent along X and assigns the remaining four or eight layers to one direct dispatch. The larger field contains 12.49% more voxels. The timings compare both actual grids, so chamber volume changes along with slab width.

Each adapter ran four repeats in native Vulkan and four in Chrome. Conditions ran serially, with each adapter and runtime first once and each grid first twice per condition. The workload, Wasm fingerprint, Vulkan drivers, and Chrome version match the 96³ and 97³ sweep. Each path used the scalar step-96 field and measured eleven 24-step samples after one warm-up. [Recorded X-slab runs](../crystal-web/halite-beryl-split-100-104-data.json)

| Grid | X slab width | Boundary voxels | Boundary groups | Full tiled loads | Split loads | Modeled change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 100³ | 4 | 40,000 | 313 | 2,380,000 | 2,320,000 | −2.52% |
| 104³ | 8 | 86,528 | 676 | 2,574,208 | 2,812,160 | +9.24% |

The load model counts voxel requests before hardware caching. At 104³ both paths launch 4,732 workgroups. In full tiling, 86,528 lanes lie beyond the field. The split uses every lane of its 676 smaller boundary workgroups.

GPU pass times below are in milliseconds per 24 steps. Each timing is the median of four repeat medians. The last column is the median percentage change calculated within each repeat against full tiling.

| Adapter and runtime | Grid | Direct | Tiled | Split | Paired split change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 100³ | 94.069 | 404.129 | 370.435 | −8.38% |
| Radeon Vulkan | 104³ | 102.164 | 435.251 | 399.749 | −8.16% |
| Radeon Chrome | 100³ | 84.481 | 82.758 | 87.102 | +5.90% |
| Radeon Chrome | 104³ | 95.179 | 90.457 | 92.065 | +2.21% |
| RTX 5070 Ti Vulkan | 100³ | 0.6668 | 0.7307 | 0.7868 | +7.73% |
| RTX 5070 Ti Vulkan | 104³ | 0.7220 | 0.7967 | 0.8556 | +7.39% |
| RTX 5070 Ti Chrome | 100³ | 0.6126 | 0.7639 | 0.7350 | −3.77% |
| RTX 5070 Ti Chrome | 104³ | 0.6604 | 0.8312 | 0.8115 | −2.49% |

Every repeat at both grids kept the direction of its adapter and runtime's 97³ GPU result, even as the modeled load change switched sign. Radeon Vulkan's split and tiled GPU sample ranges were disjoint in all eight repeats. Its wall-clock time fell by 8.25% at 100³ and 8.23% at 104³. GeForce Chrome's GPU and wall-clock sample ranges overlapped in every repeat, and the direction of the wall-clock change varied between repeats. Whole-grid direct reads had the lowest GPU median on both Vulkan adapters and on GeForce Chrome. Full tiling led on Radeon Chrome.

All 32 split fields matched full tiling byte for byte. Across the 96 timing rows, the largest difference from Rust was 3.576 × 10⁻⁷ and the largest relative inventory drift was 6.189 × 10⁻⁹. The case study and voxel-slice explorer show both X-slab widths and preserve the grid when moving between views. [104³ timings and geometry](http://127.0.0.1:8080/paired-profile-study.html?split-grid=104#halite-beryl-split)

Chrome verified the two drawn regions, keyboard selection, and timing table layout at 320, 768, and 1365 pixels. The portfolio walkthrough checked the 104³ X slice, the archive download, all 85 archive links, and the live WebGPU replays and sweep. All 141 Deno tests passed.

### Moving the X partition on a fixed field

Both partitions use the same 104³ halite–beryl chamber. The standard split tiles X = 0–95. Reserving one 16-voxel tile band moves the split to X = 80. Along Y and Z, the tiled extent still covers the full grid. The two paths use the same compiled tiled and boundary pipelines. A second set of bind groups for the same field buffers supplies an immutable uniform with the reserved-band count. Both dispatches read the previous field and the buffers swap after they finish.

| Partition | Direct X layers | Tiled groups | Direct groups | Direct voxels | Modeled loads per step |
| --- | ---: | ---: | ---: | ---: | ---: |
| Standard | 8 | 4,056 | 676 | 86,528 | 2,812,160 |
| Wider X | 24 | 3,380 | 2,028 | 259,584 | 3,655,808 |

The wider split assigns 173,056 more voxels to direct reads. It uses 30.00% more modeled loads before caching and launches 676 more workgroups. Both partitions launch 1,124,864 lanes in two dispatches per step.

One scalar step-96 field is restored before every sample. The benchmark rotates whole-grid direct, full tiling, the eight-layer split, and the 24-layer split through one warm-up and eleven timed rounds of 24 steps. Timing covers the GPU pass and wall clock separately. Each adapter and runtime ran four repeats, with the order of the four conditions balanced. Both partitions fill a destination initialized with NaNs in a one-step coverage check and compare their 24-step outputs with the Rust reference and full tiling. [Fixed-field benchmark reports](../crystal-web/halite-beryl-fixed-x-slab-data.json)

GPU times in the table are medians of the four repeat medians, in milliseconds per 24 steps. The percentage columns take the median of the 24-layer split's change relative to the eight-layer split within each repeat.

| Adapter and runtime | Direct GPU | Full tiled GPU | 8-layer split GPU | 24-layer split GPU | Paired GPU change | Paired wall change |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 103.940 | 435.666 | 400.394 | 349.173 | −12.41% | −12.15% |
| Radeon Chrome | 94.658 | 89.374 | 90.731 | 87.167 | −3.77% | −4.52% |
| RTX 5070 Ti Vulkan | 0.7209 | 0.7981 | 0.8576 | 0.8390 | −2.16% | −11.74% |
| RTX 5070 Ti Chrome | 0.6591 | 0.8311 | 0.8091 | 0.7855 | −2.87% | −3.13% |

The wider split used less GPU time in every repeat. Radeon Vulkan's sample ranges were disjoint for both timing scopes in all four repeats. The other conditions had overlapping sample ranges in every repeat. On Radeon Chrome, the 24-layer partition also had a lower GPU median than full tiling. Whole-grid direct reads led on both Vulkan adapters and on GeForce Chrome.

All 32 split outputs matched full tiling byte for byte. Among the 64 timing rows, the maximum absolute difference from the Rust reference was 3.576 × 10⁻⁷ and the largest relative inventory drift was 5.991 × 10⁻⁹. The archive records each repeat's sample ranges and the native and Wasm build fingerprints.

The original halite–beryl and three-mineral split modes passed their Vulkan and Chrome regressions. The local server returned the new archive byte for byte. All 21 Rust tests, 142 Deno tests, and the live portfolio walkthrough passed.

### Showing both fixed-field X partitions

The case study links the 100³ and 104³ sweep to two exploded views at the same scale. Each view shows the direct X bounds, voxel count, and modeled loads. The four-path table uses the selected adapter and timing scope to highlight the lowest median in Vulkan and Chrome. It also reports the paired change from eight to 24 layers and counts how often their sample ranges overlapped. [Fixed-field comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-fixed-x-slab)

The eight-layer diagram opens the first direct layer at X = 96, and the 24-layer diagram opens X = 80. The 104³ split explorer keeps the chosen slice when switching slab widths. At X = 80 this shows the same 10,816 voxels moving from the tiled interior to the direct slab. [Inspect X = 80](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=104&workgroup-x-slab=24#workgroups)

Chrome verified both drawings and the timing controls at 320, 768, and 1365 pixels. The drawings and slice links remained available with the timing archive blocked. The live walkthrough checked both slice links and the fixed-field download, verified all 86 archive links, and passed the WebGPU replays and sweep. All 144 Deno tests passed.

## 2026-12-01

### Measuring the X slab at two growth stages

The benchmark keeps the 104³ grid and the eight- and 24-layer partitions fixed. The seed runs restore the initial field and measure steps 0 through 24. The later runs restore the field after 120 scalar steps and measure through step 144. Each run restores the same starting voxels before each whole-grid direct, full tiled, or split sample. All four paths use one warm-up and eleven 24-step samples.

Each stage has four repeats on each adapter and runtime. Within a condition, the seed stage ran first twice and step 120 ran first twice. The Vulkan and Chrome runs at both stages use the same respective build, with the starting step recorded by the Rust benchmark. The step-96 results come from the earlier sweep. [Seed runs](../crystal-web/halite-beryl-fixed-x-slab-step-0-data.json) · [Step-120 runs](../crystal-web/halite-beryl-fixed-x-slab-step-120-data.json)

The GPU columns show medians of the four repeat medians in milliseconds per 24 steps. The percentage columns take the median of the change from the eight-layer to the 24-layer split within each repeat.

| Starting step | Adapter and runtime | Direct GPU | Full tiled GPU | 8-layer split GPU | 24-layer split GPU | Paired GPU change | Paired wall change |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | Radeon Vulkan | 103.146 | 435.038 | 401.789 | 351.448 | −12.23% | −12.64% |
| 0 | Radeon Chrome | 94.453 | 89.519 | 91.532 | 87.233 | −4.70% | −3.84% |
| 0 | RTX 5070 Ti Vulkan | 0.7112 | 0.7847 | 0.8341 | 0.8150 | −2.36% | +0.87% |
| 0 | RTX 5070 Ti Chrome | 0.6533 | 0.8282 | 0.8072 | 0.7843 | −2.84% | −14.04% |
| 120 | Radeon Vulkan | 102.769 | 435.124 | 399.789 | 349.969 | −12.50% | −12.54% |
| 120 | Radeon Chrome | 94.697 | 89.954 | 91.695 | 88.029 | −4.76% | −4.61% |
| 120 | RTX 5070 Ti Vulkan | 0.7227 | 0.7976 | 0.8584 | 0.8395 | −2.19% | −3.29% |
| 120 | RTX 5070 Ti Chrome | 0.6604 | 0.8349 | 0.8149 | 0.7954 | −2.54% | +8.70% |

The wider split had a lower GPU median in every repeat. The paired GPU change differed by at most 0.31 percentage points between the two stages for a given adapter and runtime. Radeon Vulkan had disjoint GPU and wall-clock sample ranges in all eight repeats. In GeForce Chrome, all wall-clock ranges overlapped and the paired change went from −14.04% at the seed stage to +8.70% at step 120. The 24-layer split had the lowest GPU median on Radeon Chrome at both stages. Whole-grid direct led in the other three conditions.

Both partitions passed coverage checks on every run, and all 64 split outputs matched full tiling byte for byte. Across the 128 timing rows, the largest absolute error against Rust was 3.576 × 10⁻⁷ and the largest relative inventory drift was 8.167 × 10⁻⁹. The archive reader requires each run to match the starting step declared for its archive.

The original split commands and the fixed-field default still validated at step 96 in Vulkan and Chrome. Both new archives were served byte for byte. All 21 Rust tests, 145 Deno tests, and the live portfolio walkthrough passed.

### Comparing growth stages in the case study

The fixed-field section offers seed, step-96, and step-120 timings with the same two geometry views. Changing stages keeps the chosen adapter and timing scope. The expanded range tables show the minimum and maximum of eleven samples for each split width and repeat in Vulkan and Chrome. The method note identifies the earlier step-96 campaign, and each stage has its own archive download. [Open the step-120 comparison](http://127.0.0.1:8080/paired-profile-study.html?x-slab-step=120#halite-beryl-fixed-x-slab)

The selected stage is shareable in the URL and persists when following either X-slice link and returning from the explorer. Each archive is checked against the stage it serves before its timings enter the table.

Chrome verified keyboard selection and expanded ranges at 320, 768, and 1365 pixels. With the seed archive blocked, both diagrams and the step-96 timings remained accessible. The live walkthrough checked all three downloads byte for byte, both slice links, all 88 archive links, and the WebGPU replays and sweep. All 145 Deno tests passed.

### Measuring a 40-layer X slab

Reserving a second 16-voxel band moves the tiled boundary to X = 64. The 40-layer slab covers X = 64–103 and sends 432,640 voxels through the direct boundary kernel. Within each repeat, the three splits use the same compiled tiled and boundary pipelines. The alternate bind groups share the same field buffers and supply the width to WGSL through the uniform.

| Direct X layers | Tiled groups | Direct groups | Direct voxels | Modeled loads per step |
| ---: | ---: | ---: | ---: | ---: |
| 8 | 4,056 | 676 | 86,528 | 2,812,160 |
| 24 | 3,380 | 2,028 | 259,584 | 3,655,808 |
| 40 | 2,704 | 3,380 | 432,640 | 4,499,456 |

From 24 to 40 layers, the load model counts 23.08% more voxel requests before caching. All three splits launch 1,124,864 lanes in two dispatches per step. The wider slab increases the number of 128-lane direct groups and reduces the number of 256-lane tiled groups.

The benchmark restores one scalar step-120 field before each sample and rotates the five paths through one warm-up and eleven timed rounds of 24 steps. Every adapter and runtime runs four repeats, starting first once each. Each split must cover a destination initialized with NaNs in one step and match the 24-step full tiled output byte for byte. [Recorded width sweep](../crystal-web/halite-beryl-fixed-x-slab-widths-data.json)

GPU times are medians of the four repeat medians, in milliseconds per 24 steps. The percentage columns take the median of the indicated change within each repeat.

| Adapter and runtime | Direct GPU | Full tiled GPU | 8-layer GPU | 24-layer GPU | 40-layer GPU | GPU 8 to 24 | GPU 24 to 40 | Wall 24 to 40 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Radeon Vulkan | 103.184 | 434.270 | 399.537 | 348.263 | 329.135 | −12.92% | −5.17% | −4.82% |
| Radeon Chrome | 94.786 | 89.534 | 90.911 | 87.313 | 97.860 | −3.21% | +11.74% | +12.00% |
| RTX 5070 Ti Vulkan | 0.7236 | 0.7977 | 0.8594 | 0.8400 | 0.8180 | −1.85% | −2.63% | −4.11% |
| RTX 5070 Ti Chrome | 0.6569 | 0.8322 | 0.8106 | 0.7894 | 0.7552 | −2.61% | −4.42% | +1.75% |

The 24-to-40-layer GPU change kept the same direction in every repeat on each adapter and runtime. The sample ranges overlapped in one of four repeats on Radeon Vulkan, two on Radeon Chrome, four on GeForce Vulkan, and three on GeForce Chrome. GeForce Chrome's wall-clock ranges overlapped in all four repeats. The 24-layer split had the lowest GPU median on Radeon Chrome. Whole-grid direct led in the other three conditions.

All 48 split outputs matched full tiling byte for byte. Across the 80 timing rows, the largest absolute error against Rust was 3.576 × 10⁻⁷ and the largest relative inventory drift was 8.167 × 10⁻⁹. The width archive keeps all five paths together in each repeat for the paired comparison.

The original fixed-field and grid-sweep modes passed in Vulkan and Chrome. The local server returned all 69,760 archive bytes. All 21 Rust tests, 146 Deno tests, and the live Chrome walkthrough passed.

### Showing the three-width sweep in the case study

The step-120 sweep has three same-scale partition diagrams, a five-path timing table, and its own archive. The adapter and timing controls update both paired changes, from eight to 24 layers and from 24 to 40 layers. Expanded tables show all three split ranges for each repeat in Vulkan and Chrome. [Interactive width sweep](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-x-slab-widths)

The diagrams open the first direct layer for their width at X = 96, X = 80, or X = 64. When switching between the three widths at X = 64, the same 10,816 voxels belong to the direct slab at 40 layers and the tiled interior at eight and 24 layers. The explorer links back to the width sweep. [Inspect X = 64](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=104&workgroup-x-slab=40#workgroups)

Chrome checked all three diagrams, keyboard controls, and expanded range tables at 320, 768, and 1365 pixels. The diagrams and slice links remained usable with the sweep archive blocked. The live walkthrough verified the X = 64 round trip, the width sweep download, all 89 archive links, and the WebGPU replays and sweep. All 146 Deno tests passed.

### Reproducing the step-120 width sweep in the lab

The width study now links to a five-path run on the visitor's WebGPU adapter. Rust prepares the fixed 104³ halite–beryl field at step 120. The existing kernels time 24 steps per sample after one warm-up, with 11 samples for each of the whole-grid direct, full tiled, and three split paths. The benchmark uses its own field and pauses live growth and rendering while it runs. [Live width benchmark](http://127.0.0.1:8080/?experiment=halite-beryl#x-slab-benchmark)

The lab displays wall time and GPU timestamp ranges in separate columns. A validated run exports the adapter, workload, timing scopes, per-path errors and drift, and each split's geometry, coverage check, and byte comparison with full tiling. The file represents one local run. The study retains its four repeats per adapter and runtime.

Chrome followed the study link, validated all five paths, and downloaded the report while the rendered scene stayed at step zero. It checked the timing table at 320 pixels and disabled both actions in the preview without WebGPU. Chrome reported a generic WebGPU adapter label for the live run. The full walkthrough, all 89 archive links, and all 146 Deno tests passed.

In the captured preview run, whole-grid direct had the lowest GPU pass median at 0.655 ms. Full tiled had the lowest wall-clock median at 4.600 ms. Each median covers 24 growth steps.

### Comparing a live width sweep with recorded runs

The width study now opens the JSON exported by the lab. Each of the five rows shows the local median and sample range beside the median of four recorded repeats. The baseline picker covers Radeon and RTX 5070 Ti in Chrome and Vulkan. The change uses the unrounded times for the selected timing scope, with the archived median as the denominator. [Compare a live run](http://127.0.0.1:8080/paired-profile-study.html#x-slab-comparison)

The importer checks the field recipe, sample protocol, timing scopes, workgroups, and per-path validation. It also checks coverage and the exact tiled comparison for each split. A report without GPU timestamps opens in wall-clock mode. A rejected file preserves the last successful comparison.

Chrome followed the lab link to the comparison panel and imported a freshly downloaded run. It verified the five rows against all four recorded baselines, changed timing scopes, and checked the table at 320 pixels. A changed timing scope was rejected and a wall-clock-only file loaded successfully. The full browser walkthrough, 89 archive links, and all 148 Deno tests passed.

### Testing a short calibration on the step-120 field

Chrome ran four fresh sessions on each of the integrated Radeon and RTX 5070 Ti. Each session rebuilt the same 104³ scalar field at step 120 for a three-sample probe and an independent 11-sample reference. Both requests ran one warm-up and timed 24 steps per sample for each of the five paths. The run order alternated by repeat, so each sample budget went first twice per adapter. The first request prepared the tiled and boundary pipelines and the second reused them. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-calibration-data.json)

The probe selected its lowest median independently for GPU pass and wall-clock time. A tie preferred direct, then tiled, then the split with the fewest direct layers. A pick counted as a match if it shared the lowest median in the 11-sample reference.

| Adapter | GPU pass matches | Worst GPU pass penalty | Wall-clock matches | Worst wall-clock penalty |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 3 of 4 | 13.28% | 1 of 4 | 20.00% |
| Integrated Radeon | 2 of 4 | 10.36% | 4 of 4 | 0.00% |

The penalty is the picked path's held-out median divided by the fastest held-out median, minus one. Direct led all four RTX GPU pass references. Radeon’s 24-layer split led all four references in both timing scopes. Always using direct on Radeon would have taken a median 7.97% more GPU pass time than the reference winner.

| Adapter | Probe total | Full request total | Probe field and scalar reference | Sampling, probe / full |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 8.98 s | 9.50 s | 7.99 s | 0.42 / 1.20 s |
| Integrated Radeon | 11.08 s | 15.87 s | 7.87 s | 2.16 / 6.65 s |

The costs are medians across four sessions. Request time includes rebuilding the field and scalar reference, pipeline handling, sampling, coverage, and validation. The reduced sample budget cut sampling time by about two-thirds, while field preparation and reference work still took about eight seconds per probe. The probe remains a benchmark command. All 48 split fields matched full tiling byte for byte. Across the 80 path results, the maximum absolute field error was 3.576 × 10⁻⁷ and the largest relative inventory drift was 8.167 × 10⁻⁹.

The offline Wasm build, all 21 Rust tests, and all 151 Deno tests passed. Chrome replayed the full portfolio walkthrough and the earlier two-width seed benchmark. The local server returned the complete 86,433-byte calibration archive.

### Reusing the step-120 field and scalar reference

Each Chrome session first prepared the 104³ step-120 field and the step-144 Rust reference. The fixture retains 34.3 MiB of cell data. Its first probe includes pipeline preparation. With both pipelines cached, the session then measured a probe that reused the fixture and a probe that rebuilt it from the original recipe. Their order alternated across four fresh sessions on each adapter. Both restore paths upload the same number of bytes from host memory and run the same warm-up, three timed samples, coverage checks, and output validation. [Raw Chrome reports](../crystal-web/halite-beryl-x-slab-reuse-data.json)

Outside the request timers, the proof compared both scalar references and read back the starting bytes after each GPU restore. It also ran all five paths from each fixture and compared the corresponding 24-step outputs byte for byte.

| Adapter | One-time field and reference | Setup plus first probe | Rebuilt probe | Cached probe | Paired reduction |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 5.97 s | 6.79 s | 6.71 s | 0.70 s | 89.5% |
| Integrated Radeon | 6.09 s | 8.51 s | 8.42 s | 2.56 s | 69.1% |

The times are medians across four sessions. The reduction is the median of the four within-session reductions. It ranged from 88.5% to 89.7% on the RTX and from 64.8% to 72.5% on Radeon. Reuse saves the field and reference preparation beginning with the second probe. The cached probe still spent a median 0.34 s sampling on the RTX and 1.75 s on Radeon, including restoring the field before each sample.

Both GPU restores, the scalar references, and all 40 paired path outputs matched byte for byte across the eight sessions. All 72 timed-request split checks still matched full tiling. Across the 120 measured paths the largest absolute field error was 3.576 × 10⁻⁷ and the largest relative inventory drift was 8.167 × 10⁻⁹.

The offline Wasm build, all 21 Rust tests, all 153 Deno tests, and the live Chrome walkthrough passed. The local server returned the complete 128,804-byte archive.

## 2026-12-02

### Restoring the starting field from GPU memory

Four fresh Chrome sessions per adapter prepared one scalar step-120 fixture and reference. A first host probe prepared the pipelines. Each session then allocated a 17.2 MiB snapshot, uploaded the starting field once, and waited for the queue. Two warm-pipeline probes alternated between host upload and GPU-to-GPU restore. Both used the same fixture, dispatches, and validation. Snapshot setup is separate from the two probe times. [Raw Chrome reports](../crystal-web/halite-beryl-x-slab-snapshot-data.json)

| Adapter | Snapshot setup | Host-upload probe | GPU-snapshot probe | Paired median reduction |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 10.6 ms | 960.1 ms | 699.3 ms | 27.5% |
| Integrated Radeon | 21.3 ms | 3,473.5 ms | 3,129.9 ms | 9.9% |

The probe replaces 28 starting-field uploads, about 480.6 MiB of submitted data per request. This counts three coverage restores, four rounds across five paths, and five final-output restores. Coverage sentinels and validation readback are part of both requests. The first paired probe saved more time than snapshot setup in every session.

Both restores matched the original host bytes, and all 40 paired final fields matched byte for byte. This proof ran separately from the timed requests. [Interactive case-study table](http://127.0.0.1:8080/paired-profile-study.html#x-slab-optimization)

### Finishing the local portfolio release

The case study includes the field reuse and snapshot measurements with archive downloads. The refreshed two-page brief shows the live step-120 chamber and the mobile snapshot comparison. It links to the five-path benchmark and the 160³ batch replay. [Project brief](pattern-engine-project-brief.pdf)

The offline Wasm build, 21 Rust tests, 155 Deno tests, and the live Chrome walkthrough passed. The browser checked the snapshot table at 320 pixels with WebGPU disabled and verified all 91 linked archives. The PDF has two tagged pages, both screenshots, and six embedded links.

### Verifying a fresh Windows export

A fresh Git export built with empty artifact directories and the cached toolchain. Windows Git had converted the WGSL line endings to CRLF. Rust embeds the shader source bytes, so the resulting WebAssembly hash differed from the snapshot archive. Pinning WGSL to LF in Git made the rebuilt WebAssembly match the archived SHA-256 exactly. The exported portfolio PDF also matched the original byte for byte.

### Verifying the browser lab on both Windows GPUs

The walkthrough runner now accepts a Windows adapter ID and an expected adapter name. It checks the browser-reported identity during live growth and again in the five-path benchmark. Both the RTX 5070 Ti and integrated Radeon passed the live walkthrough, including both 30-input playback replays, the pre-grown boundary sweep, and a validated benchmark download that reopened in the case study. The Radeon replay reported its own field fingerprint and the RTX replay matched the saved one. [Verification command](../README.md#verify-the-local-walkthrough)

The verifier rejected a run on the RTX when the command expected Radeon. Both walkthroughs verified all 91 linked archives, and all 155 Deno tests passed.

### Packaging the local browser lab

The standalone ZIP `pattern-engine-local-d525356.zip` contains the browser assets for revision `d525356`, the compiled WebAssembly and JavaScript bindings, the 2D prototype, and the portfolio brief. The WebAssembly matches the GPU snapshot benchmark fingerprint. The included `START-HERE.md` gives the Deno command for serving the extracted folder.

The extracted bundle served the lab, case study, prototype, and WebAssembly. The full Chrome walkthrough passed against those files, checked all 91 archived downloads, and reloaded a fresh five-path benchmark in the case study.

### Verifying the GitHub release download in Edge

The GitHub release tag `v1.0.0` resolves to commit `80defde`. An authenticated download from the private repository matched the verified bundle's SHA-256. The browser verifier now selects a page target from DevTools. Edge had listed an extension background page first, which caused the initial navigation to abort.

The extracted GitHub download passed the full walkthrough in Edge and Chrome. Both runs checked all 91 linked archives, live growth and playback, and exporting and reloading the five-path benchmark. All 155 Deno tests passed.

### Opening the portfolio release to reviewers

The repository and the `v1.0.0` release are public. A signed-out download of the ZIP matched the verified bundle's SHA-256. The repository README opens with the release download, project brief, step-120 cutaway, and paired GPU snapshot results. [Public repository](https://github.com/CristianCalauz/pattern-engine) · [Release](https://github.com/CristianCalauz/pattern-engine/releases/tag/v1.0.0)

### Deploying the public browser lab

The existing Pattern Engine Site serves the browser assets from GitHub revision `4c5b02e` and the Wasm used in the snapshot benchmark. The static build also includes the case-study archives and the original prototype under `/prototype/`. [Live lab](https://pattern-engine.flowingnashi4.chatgpt.site) · [Case study](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html)

Signed-out HTTPS requests reached the lab, case study, and prototype. The hosted Wasm matched the benchmark archive's SHA-256. Chrome displayed the archived snapshot results at 320 pixels with WebGPU disabled. With WebGPU enabled, it grew the halite–beryl scene, exported all five validated benchmark paths, and reloaded that file in the hosted comparison panel.

### Linking the portfolio files from the live demo

The lab and case study now link to the source, project brief, and v1.0.0 ZIP beside their opening actions. All three destinations responded without a GitHub sign-in. Signed-out Chrome checks verified the links on both hosted pages at 320 and 1440 pixels. The deployed WebAssembly still matches the archived benchmark build.

### Linking the public project brief to the live lab

The GitHub project brief now opens the hosted walkthrough, gallery, and benchmark replays. The two tagged pages retain the original desktop and mobile screenshots and the local replay commands. All seven embedded links resolved without signing in, and the five lab and case-study links reached their intended sections.

The brief records a possible follow-up experiment. Test whether GPU-resident restores make a longer kernel calibration practical by comparing its choice with the 11-sample references on both adapters and checking output parity.

### Comparing calibration sample budgets with GPU snapshots

The archived snapshot build reproduced a Radeon coverage failure in the three-sample snapshot request. One pilot passed after the copy and validation dispatches were separated. In the snapshot-first order, the direct dispatch still produced NaNs in dissolved halite and beryl. Fresh coverage buffers also reproduced the final-output failure. The cause remains unresolved. The recorded RTX campaign uses the original restore path and includes only the four sessions that passed all checks.

Each Chrome session prepared one 104³ halite–beryl field at step 120 and its scalar reference, warmed all five dispatch paths, and uploaded one GPU snapshot. Four sessions balanced the order of the three-sample host request, the three- and five-sample snapshot requests, and a separate 11-sample host reference. Each request included one warm-up and timed 24 growth steps per sample. Dispatch GPU and wall timings start after the restore. Full request timings include restores, coverage, and validation. [Raw reports and exact Wasm fingerprint](x-slab-snapshot-budget-data.json)

| RTX 5070 Ti request | Median request time | GPU pass winner matches | Dispatch wall winner matches |
| --- | ---: | ---: | ---: |
| 3 host samples | 887.4 ms | 4 of 4 | 2 of 4 |
| 3 snapshot samples | 636.5 ms | 4 of 4 | 1 of 4 |
| 5 snapshot samples | 710.3 ms | 4 of 4 | 2 of 4 |
| 11 host samples (reference) | 1,633.6 ms | | |

The five-sample snapshot request saved a paired median 177.9 ms against the three-sample host request. It finished sooner in every session even when the one-time snapshot upload was included. The upload took a median 12.8 ms. Every probe selected direct for GPU time, matching all four fresh and all four archived RTX references. The five-sample probe matched the three-sample host probe's dispatch wall winner count, with a worst held-out wall penalty of 23.1% for both. Longer sampling fit within the host probe's time budget on this field and produced no improvement in GPU kernel selection.

All 80 path results passed scalar and inventory validation. The 48 split fields matched full tiling and the 20 host-to-snapshot final field comparisons matched byte for byte. The maximum absolute field error was 2.980 × 10⁻⁷ and the largest relative inventory drift was 7.954 × 10⁻⁹.

The offline Wasm build, 21 Rust tests, and 157 Deno tests passed. The original snapshot command also passed on the RTX with three samples per path and five exact final-output comparisons.

### Keeping Radeon snapshot bytes intact

The Radeon coverage failure reproduced with the archived Wasm. A diagnostic read the stored snapshot and the restored input after a failed one-step coverage check. Both contained 1,391 mismatched 32-bit words against the CPU fixture, including identical first mismatches. The dissolved-field NaNs already appeared in the stored input. Reading through JavaScript's native WebGPU API reproduced the finding with 2,110 mismatches in each buffer. The host upload captured in JavaScript contained finite values.

Mapped initialization produced a byte-exact initial readback, followed by a failed benchmark request. A direct WebGPU control preserved all 17,997,824 bytes in eight upload-and-copy trials split between both initialization methods. The application pilot passed when only the snapshot buffer's usage changed to include `STORAGE`. The Rust snapshot now uses the same usage flags as the growth fields, with the original upload and restore sequence.

The rebuilt Wasm completed the four balanced request orders on each GPU. Each reported time is the median full request time from four sessions on the 104³ step-120 halite–beryl field. Snapshot setup took a median 11.4 ms on RTX and 20.7 ms on Radeon and is measured separately. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-snapshot-storage-data.json)

| Request | RTX 5070 Ti | Integrated Radeon |
| --- | ---: | ---: |
| 3 host samples | 892.4 ms | 3,300.3 ms |
| 3 snapshot samples | 637.7 ms | 2,998.2 ms |
| 5 snapshot samples | 717.7 ms | 3,893.4 ms |
| 11 host samples (reference) | 1,517.1 ms | 7,704.0 ms |

The five-sample snapshot probe saved a paired median 164.4 ms on RTX and added 696.7 ms on Radeon relative to the three-sample host probe. RTX picked direct by GPU pass time in all 12 probes. The 24-layer split led all four Radeon references. The three-sample host and snapshot probes found it in two sessions each, and the five-sample snapshot probe found it in three. The worst held-out Radeon GPU penalty fell from 4.05% with the host probe to 1.22% with either snapshot probe.

All 160 path results passed scalar and inventory validation. All 96 split fields matched full tiling, and all 40 host-to-snapshot final outputs matched byte for byte. The largest absolute field error was 3.576 × 10⁻⁷ and the largest relative inventory drift was 8.167 × 10⁻⁹. The offline Wasm build, 21 Rust tests, and 157 Deno tests passed.

The original three-sample snapshot command also passed on Radeon with an exact starting-field restore and five byte-identical final outputs.

### Publishing the sample-count comparison

The case study reads the raw two-GPU archive to show median request times and matches against the separate 11-sample runs. Both tables use the same scale and stack at phone widths. The download serves the same report the tables use. [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-sample-budget)

The Chrome walkthrough verified all 92 archive links, and all 157 Deno tests passed. Signed-out checks confirmed both tables at 320 and 1440 pixels with WebGPU disabled. The public report matched the validated archive byte for byte.

### Refreshing the portfolio brief

The two-page brief now summarizes the completed sample-count comparison and the Radeon fix. It pairs the original desktop lab image with a new 390-pixel capture of both tables from the public case study. Its proposed follow-up repeats the comparison at the seed stage and after further growth. Both tagged pages and all seven public links were checked. [Project brief](pattern-engine-project-brief.pdf)

### Comparing calibration at three growth stages

The calibration runner now accepts starting steps 0, 120, and 240 for the 104³ halite–beryl field. Each fixture holds its starting step and the Rust reference after 24 more steps. The runner validates the stage for every request and scores each probe against the separate 11-sample GPU timing reference from the same stage.

The campaign uses four fresh Chrome sessions per adapter and stage. The order of stages rotates across repeats, and the two GPUs alternate which runs first. Within each session, the three-sample host, three-sample snapshot, five-sample snapshot, and 11-sample host requests follow the same balanced orders as the earlier step-120 comparison. Timed requests reuse the prepared field and pipelines. Setup is measured separately.

Each probe cell shows the median full request time in milliseconds and the number of times the probe picked the fastest GPU dispatch in its reference. [Raw reports, request orders, and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-growth-stages-data.json)

| GPU | Starting step | 3 host | 3 snapshot | 5 snapshot | 11 host reference (ms) |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 0 | 810 ms · 4/4 | 587 ms · 4/4 | 752 ms · 4/4 | 1,504 |
| RTX 5070 Ti | 120 | 844 ms · 4/4 | 597 ms · 4/4 | 691 ms · 4/4 | 1,545 |
| RTX 5070 Ti | 240 | 856 ms · 4/4 | 619 ms · 4/4 | 716 ms · 4/4 | 1,577 |
| Integrated Radeon | 0 | 3,318 ms · 2/4 | 3,018 ms · 1/4 | 4,008 ms · 3/4 | 7,816 |
| Integrated Radeon | 120 | 3,340 ms · 1/4 | 2,906 ms · 2/4 | 3,846 ms · 2/4 | 7,710 |
| Integrated Radeon | 240 | 3,137 ms · 0/4 | 2,764 ms · 1/4 | 3,846 ms · 1/4 | 7,519 |

Direct dispatch led all 12 RTX references and every RTX probe picked it. The five-sample snapshot probes saved a paired median of 95–148 ms against three host samples across the three stages. On Radeon, the 24-layer split led three of four seed references. Tiling and the 24-layer split divided the wins evenly at both grown stages.

Adding two snapshot samples cost a paired median 0.96–0.99 s on Radeon. Exact winner matches improved from one to three at the seed stage and stayed level at steps 120 and 240. At step 240, the worst held-out GPU penalty fell from 7.74% to 6.15% relative to the fastest path in the 11-sample reference.

Fixture preparation and the scalar reference took about 1.31 s at the seeds and 14.84–15.48 s at step 240. All 480 path results passed scalar and inventory checks. All 288 split outputs matched full tiling byte for byte, and all 120 host-to-snapshot final-output comparisons matched.

The offline Wasm build, 21 Rust tests, and 158 Deno tests passed. The original fixture-reuse command passed at step 120, and the Chrome portfolio walkthrough verified all 92 archive links.

### Publishing the growth-stage comparison

The public case study lets visitors select step 0, 120, or 240. The two GPU tables share a timing scale and show the winners from each stage's 11-sample references. The download contains the same validated archive that supplies the tables. [Live growth-stage comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-growth-stages)

Signed-out Chrome checks covered all stages at 320 and 1440 pixels with WebGPU disabled. The public download matched the archived bytes, the walkthrough verified all 93 archive links, and all 159 Deno tests passed.

### Updating the brief with the growth-stage results

The brief now shows how the value of extra samples changed across the three starting steps. Its new 390-pixel mobile screenshot captures the seed selector and both GPU tables from the public comparison. It includes the commands for reproducing the three stages and identifies field preparation as a possible next benchmark. The exported PDF has two tagged pages and seven verified public links. [Project brief](pattern-engine-project-brief.pdf)

### Growing the calibration field on the GPU

Both preparations start from the same 104³ halite–beryl seed field. The GPU path uses the direct WGSL kernel in ten batches of 24 steps and reads the grown field back. Rust computes the next 24 steps from each prepared field. The setup timer includes seed creation, growth, inventory checks, the GPU readback where applicable, and the Rust reference. A seed-stage warm-up prepares the pipelines before timing. The comparison of the two fields and their references runs separately.

Each field gets a three-sample snapshot probe and its own 11-sample host-upload timing reference. Four fresh Chrome sessions on each GPU balance preparation order and probe order. The snapshot upload and requests have separate timings. Each snapshot must restore the exact starting bytes and match all five host-upload outputs from the same field.

| Adapter | Rust setup | GPU setup | GPU readback | Rust reference after GPU growth | Paired reduction |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 15.49 s | 1.69 s | 18.5 ms | 1.55 s | 89.1% |
| Integrated Radeon | 15.58 s | 2.55 s | 23.1 ms | 1.54 s | 83.6% |

The times are medians across four sessions per adapter. The reductions are paired medians. Preparing the starting field on the GPU took a median 127 ms on RTX and 1,010 ms on Radeon, including seed creation, upload, readback, and inventory checks. The 24-step Rust reference accounted for most of the GPU setup time on both adapters. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-field-preparation-data.json)

The GPU- and Rust-grown fields differed by at most 4.39 × 10⁻⁵ at step 240. Their 24-step Rust references differed by at most 7.36 × 10⁻⁵. Both differences stayed within the 2 × 10⁻⁴ field tolerance. Initial halite and beryl inventories passed on both preparation paths. The largest relative drift at step 240 was 1.95 × 10⁻⁸.

Both preparations picked direct in all four RTX sessions. Radeon matched the fastest GPU dispatch in one of four sessions after Rust growth and two of four after GPU growth. Its worst held-out GPU penalty was 10.67% after Rust growth and 17.28% after GPU growth.

All 160 path results passed scalar and inventory validation. All 96 split fields matched full tiling, and all 80 snapshot outputs matched their host-upload controls byte for byte.

The offline Wasm build, 21 Rust tests, 160 Deno tests, and the 93-link Chrome walkthrough passed. The original step-120 snapshot command also passed its five byte comparisons.

### Publishing the field-preparation comparison

The public case study now compares full Rust and GPU setup times on one scale. Each GPU's table reports the paired reduction and shows the readback and Rust reference timings for GPU-grown fields. The download supplies the same validated archive used to render the tables. [Live field-preparation comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-field-preparation)

Signed-out Chrome checks verified both layouts at 320 and 1440 pixels with WebGPU disabled. The public download matched the validated archive byte for byte. The local walkthrough checked all 94 archive links, and all 160 Deno tests passed.

### Updating the brief with GPU field preparation

The two-page brief now shows the measured step-240 setup savings and the command for reproducing them. It pairs the desktop chamber image with a new 390-pixel capture of both setup tables from the public case study. Its proposed follow-up measures the time and memory trade-off of retaining the GPU-grown field and its Rust reference across requests. The two tagged pages and seven public links passed verification. [Project brief](pattern-engine-project-brief.pdf)

### Reusing a GPU-grown field across calibration requests

After a seed-stage pipeline warm-up, each Chrome session prepares one 104³ step-240 halite–beryl field and its 24-step Rust reference and uploads one snapshot. Three matched pairs compare a probe using that fixture with a probe that grows the field, computes the reference, and uploads a new snapshot. Each probe uses three samples. Pair order alternates within sessions and across repeats. The reused fixture stays in memory during the rebuild controls.

Cumulative time charges the one-time field preparation and snapshot upload to reuse's first request. Rebuild pays both costs on every request. Exact cross-preparation readbacks run outside the timers. They check both starting snapshots and both Rust references against the other preparation, then compare all five dispatch outputs in both directions. Retained memory counts the two CPU cell arrays and the GPU snapshot payload.

| Adapter | Requests | Reuse total | Rebuild total | Paired time saved |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 1 | 2.20 s | 2.20 s | −0.02 s |
| RTX 5070 Ti | 2 | 2.81 s | 4.48 s | 1.65 s |
| RTX 5070 Ti | 3 | 3.45 s | 6.76 s | 3.29 s |
| Integrated Radeon | 1 | 5.51 s | 5.61 s | 0.13 s |
| Integrated Radeon | 2 | 8.43 s | 11.06 s | 2.53 s |
| Integrated Radeon | 3 | 11.24 s | 16.23 s | 4.99 s |

Totals are medians across four sessions per GPU, and savings are medians of the within-session differences. The first request pays one setup and upload in both paths. Reuse was faster by the second request in all eight sessions. After three requests, the paired median time reductions were 48.6% on RTX and 30.8% on Radeon. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-gpu-fixture-reuse-data.json)

The starting field and Rust reference retain 35,995,648 CPU bytes together (34.3 MiB). The GPU snapshot retains 17,997,824 bytes (17.2 MiB). These figures describe the retained payloads. All 240 path results passed scalar and inventory validation, all 144 split fields matched full tiling, and all 240 cross-preparation final-output comparisons matched byte for byte.

The offline Wasm build, 21 Rust tests, 161 Deno tests, and the 94-link Chrome walkthrough passed. The original step-120 reuse command also passed all five byte comparisons.

### Publishing the fixture-reuse comparison

The public case study compares cumulative times for the first three requests on both GPUs. Both tables use the same time scale and report the paired savings, retained memory, and byte checks alongside the downloadable reports. [Live fixture-reuse comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-gpu-reuse)

Signed-out Chrome checks verified the live layout and timings at 320 and 1440 pixels with WebGPU disabled. The served report matched the validated archive's SHA-256. The local Chrome walkthrough verified all 95 archive files, and all 161 Deno tests passed.

### Updating the brief with cumulative calibration timings

The two-page portfolio brief pairs the desktop crystal chamber with a fresh 390-pixel capture of both GPU tables. It records the three-request savings, retained memory, byte comparisons, and the repeat command. The roadmap proposes measuring one retained fixture against two while switching between steps 120 and 240. The PDF export has two tagged pages, and all seven link destinations returned successfully. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#retaining-fixtures-across-growth-stages)

### Retaining fixtures across growth stages

A calibration fixture retains the GPU-grown starting field, its 24-step Rust reference, and an uploaded GPU snapshot. On a 104³ halite–beryl grid, one policy keeps the most recent stage and frees it before building another. The other builds on demand and keeps both stages. Each six-request trace starts empty after the pipelines have warmed. Alternation follows A, B, A, B, A, B. The burst trace follows A, A, B, B, A, A. The stages at A and B are steps 120 and 240, with the initial stage, trace order, and policy order balanced across four sessions per GPU.

Each request times lookup, any eviction and setup, snapshot upload on misses, and the three-sample probe. After the timer, a fresh GPU preparation checks the retained starting field and reference and runs the five dispatches again to compare final bytes. The fresh control is released before the next timed request. Resident memory counts the CPU cell arrays and GPU snapshots held between requests.

| Adapter | Request pattern | One fixture | Two fixtures | Paired time saved | Savings range | Sessions faster |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Alternating | 13.27 s | 6.73 s | 6.54 s (49.2%) | 5.67 to 6.96 s | 4/4 |
| RTX 5070 Ti | Bursts | 8.24 s | 6.93 s | 1.42 s (17.1%) | 0.95 to 1.59 s | 4/4 |
| Integrated Radeon | Alternating | 32.44 s | 24.68 s | 9.04 s (28.8%) | 2.78 to 14.28 s | 4/4 |
| Integrated Radeon | Bursts | 26.54 s | 23.81 s | 2.22 s (9.0%) | −3.04 to 8.08 s | 3/4 |

The table reports median full trace times and median within-session savings. Keeping both fixtures avoided four rebuilds in the alternating trace and one in the burst trace. Median alternating revisit time fell from 2.21 to 0.61 s on RTX and from 5.42 to 3.58 s on Radeon, using each session's median revisit time. Carrying both fixtures raised retained CPU payload from 34.3 to 68.7 MiB and GPU snapshot payload from 17.2 to 34.3 MiB.

All 192 timed probes passed scalar and inventory checks. All 576 split fields matched full tiling, and all 960 final output comparisons matched fresh preparation byte for byte. The largest absolute cell error was 4.17 × 10⁻⁷ and the largest relative inventory drift was 2.59 × 10⁻⁸. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-stage-reuse-data.json)

All 162 Deno tests passed. The original step-240 reuse command passed its three pairs on RTX, and the local Chrome walkthrough verified all 95 archive files.

### Publishing the stage-switching comparison

The case study switches between alternating requests and two-request bursts. Both GPU tables share a time scale across patterns and give the number of fixtures built, paired savings and their session ranges, and the memory retained by each policy. [Live stage-switching comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-stage-reuse)

Signed-out Chrome verified both patterns at 320 and 1440 pixels with WebGPU disabled. The public download matched the validated archive byte for byte. All 162 Deno tests and the local walkthrough of 96 archive files passed.

### Updating the brief with stage switching

The two-page brief pairs the desktop crystal chamber with a 390-pixel capture of the alternating trace from the public case study. It records the avoided builds, time and memory trade-off, Radeon burst variation, and repeat command. The PDF has two tagged pages and all seven links returned successfully. The roadmap proposes keeping both CPU fixtures with a single GPU snapshot. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#sharing-one-gpu-snapshot-across-growth-stages)

### Sharing one GPU snapshot across growth stages

The shared-snapshot policy keeps the starting field and 24-step Rust reference for steps 120 and 240. A stage switch overwrites the existing GPU buffer from the corresponding CPU field, then associates the buffer with the active fixture. The previous fixture retains its CPU arrays. With two stages, both CPU fixtures stay ready once the first two builds finish. The benchmark records actual GPU buffer sizes between requests.

Each control and the shared-snapshot policy start empty and replay the same six-request alternating and burst traces. The run order varies across four fresh Chrome sessions per GPU. Request time includes preparation and upload when needed. The upload timer includes synchronizing the queue. After each upload, a fresh same-stage preparation verifies the restored field, Rust reference, and all five dispatch outputs byte for byte. Every timed probe also runs the scalar, inventory, and split-to-tiled checks.

| Adapter | Trace | One fixture | Two fixtures and snapshots | Two fixtures sharing one snapshot | Paired time saved vs one fixture | Paired time added vs two snapshots |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Alternating | 12.82 s | 6.64 s | 6.73 s | 6.10 s | −0.11 s |
| RTX 5070 Ti | Bursts | 8.39 s | 6.72 s | 6.79 s | 1.60 s | −0.05 s |
| Integrated Radeon | Alternating | 36.17 s | 22.60 s | 22.75 s | 12.92 s | −0.30 s |
| Integrated Radeon | Bursts | 29.68 s | 24.43 s | 27.09 s | 2.02 s | +0.25 s |

The table reports median full trace times and medians of within-session differences. The shared policy was faster than one fixture in all four sessions for each GPU and trace. Across alternating repeats, a snapshot rewrite on a CPU cache hit took a median 17.1 ms on RTX and 23.6 ms on Radeon, taking the median within each session first. The shared policy retained 68.7 MiB on the CPU and 17.2 MiB of GPU snapshot data. Keeping two snapshots used the same CPU payload and 34.3 MiB of snapshot data on the GPU.

All 288 timed probes passed the scalar and inventory checks, and all 864 split fields matched full tiling. All 880 final output comparisons across 176 uploads matched fresh preparation byte for byte. The largest cell error was 4.17 × 10⁻⁷, and the largest relative inventory drift was 2.59 × 10⁻⁸. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-snapshot-limit-data.json)

The offline Wasm build, all 21 Rust tests, all 163 Deno tests, and the local Chrome walkthrough of 96 archive files passed.

### Publishing the shared-snapshot comparison

The case study shows all three policies for alternating requests and bursts on both GPUs. Each table pairs median trace time with retained GPU snapshot memory. The notes give the paired timing differences and revisit upload cost. [Live shared-snapshot comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-snapshot-limit)

Signed-out Chrome verified both patterns at 320 and 1440 pixels with WebGPU disabled. The public download matched the validated archive byte for byte. All 163 Deno tests passed, and the local walkthrough verified all 97 archive files.

### Updating the brief with the shared GPU snapshot

The two-page brief pairs the desktop chamber with a fresh 390-pixel capture of the three-policy comparison. It records the retained CPU and GPU memory, paired timing results, and the command to repeat the benchmark. Both tagged pages fit their layout, and all seven public links returned successfully. The roadmap proposes replaying calibration alongside chamber rendering. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#rendering-the-chamber-during-calibration)

### Rendering the chamber during calibration

The renderer draws the 64³ three-mineral chamber at step 120 into a fixed 720 × 504 cutaway. It uses a separate WebGPU device on the same physical adapter as the 104³ halite–beryl calibration. The chamber does not advance during the trace. Its field fingerprints match before and after each session.

Two three-second render-only windows bracket the session. Each snapshot policy starts empty and runs its six alternating or burst requests with rendering on and off in balanced orders. The renderer has at most one frame in flight and waits for the next animation callback after each frame completes. Frame time covers drawing and waiting for the render queue to complete. The frame rate counts completions inside the timed window, and frame p95 includes a final in-flight frame that started inside the window. Rendering stops before checking each upload byte for byte against fresh preparation.

| Adapter | Request pattern | Policy | Calibration alone | With rendering | Paired change | Frame p95 | Frame completions/s |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | Alternating | Shared snapshot | 7.11 s | 6.68 s | −0.42 s | 49.8 ms | 17.8 |
| RTX 5070 Ti | Alternating | Two snapshots | 7.10 s | 6.84 s | −0.30 s | 64.6 ms | 17.1 |
| RTX 5070 Ti | Bursts | Shared snapshot | 7.13 s | 6.84 s | −0.39 s | 68.6 ms | 17.8 |
| RTX 5070 Ti | Bursts | Two snapshots | 6.96 s | 7.19 s | −0.15 s | 55.1 ms | 17.1 |
| Integrated Radeon | Alternating | Shared snapshot | 25.40 s | 26.57 s | +2.12 s | 104.1 ms | 19.3 |
| Integrated Radeon | Alternating | Two snapshots | 24.39 s | 26.94 s | +2.32 s | 116.1 ms | 18.3 |
| Integrated Radeon | Bursts | Shared snapshot | 25.44 s | 29.14 s | +2.39 s | 125.9 ms | 18.0 |
| Integrated Radeon | Bursts | Two snapshots | 26.14 s | 27.16 s | +1.22 s | 120.1 ms | 18.5 |

Times and frame metrics are medians across four sessions per GPU. The paired change uses the difference between matched traces within each session. The render-only p95 was 4.9 ms on RTX and 9.7 ms on Radeon, with about 60 completions per second on both. With calibration running, the median frame rate fell to 17.1–17.8 on RTX and 18.0–19.3 on Radeon. RTX session-level changes in six-request time ranged from −1.31 to +0.69 s. Radeon ranged from −2.16 to +4.64 s and had a positive paired median for every policy and pattern.

All 384 timed probes passed scalar and inventory checks. All 1,152 split fields matched full tiling, and all 1,040 final output comparisons across 208 uploads matched fresh preparation byte for byte. One initial Radeon session failed a dispatch byte check. A fresh session passed with the same workload and validation, and the archive contains the eight complete sessions that passed. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-render-overlap-data.json)

All 164 Deno tests and the local Chrome walkthrough of 97 archive files passed.

### Publishing the concurrent-rendering comparison

The case study switches between frame completion and calibration time for alternating requests and bursts. It shows render-only p95 and completion rates alongside the two snapshot policies. The calibration view gives total times with and without rendering and their paired changes. [Live rendering comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-render-overlap)

Signed-out Chrome verified both metrics and both request patterns at 320 and 1440 pixels with WebGPU disabled. The public download matched the validated archive byte for byte. All 164 Deno tests passed, and the local walkthrough verified all 98 archive files.

### Updating the brief with concurrent rendering

The two-page brief pairs the desktop chamber with a 390-pixel capture of the frame completion comparison. It gives the render-only and shared-snapshot timings on both GPUs, the validation count, and the benchmark command. Both tagged pages fit, and all seven public links returned successfully. The roadmap proposes dividing each 24-step sample into smaller GPU submissions and measuring responsiveness under the same workload. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#shortening-calibration-gpu-submissions)

## 2026-12-03

### Shortening calibration GPU submissions

The six-request shared-snapshot trace alternates between steps 120 and 240. Each warmed calibration sample advances the same 24 growth steps on each of the five dispatch paths. The short schedule submits four groups of six steps, waiting for each group before queuing the next. It restores the starting field once, retains the ping-pong field between groups, and sums GPU timestamps across the four passes.

Each policy starts with an empty fixture cache. The fixed 720 × 504 cutaway renders on a separate WebGPU device on the same adapter, with render-only controls before and after. The initial stage and policy order vary across four Chrome sessions per GPU. Full request time includes field preparation, uploads, probe sampling, and within-probe validation. Independent byte checks after each upload compare all five paths with a fresh 24-step preparation outside the request timer.

| Adapter | Steps per submission | Six-request time | Frame completion p95 | Frame completions/s |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24 | 6.54 s | 56.0 ms | 18.4 |
| RTX 5070 Ti | 6 | 7.94 s | 50.1 ms | 25.3 |
| Integrated Radeon | 24 | 25.08 s | 100.2 ms | 20.0 |
| Integrated Radeon | 6 | 25.88 s | 50.8 ms | 29.3 |

The table shows session medians. Render-only p95 was 4.9 ms on RTX and 9.4 ms on Radeon, at about 60 frame completions per second on both. Within matched sessions, the six-step schedule had a median p95 reduction of 4.1 ms on RTX and 51.05 ms on Radeon. Median paired gains in completions per second were 6.6 and 9.8, respectively. The RTX p95 improved in three sessions and rose by 2.5 ms in the fourth. Radeon p95 improved in every session, by 41.0 to 53.9 ms.

Median paired six-request time increased by 1.36 s on RTX and 0.39 s on Radeon. RTX traces took 0.91 to 1.70 s longer. Three Radeon traces took 0.37 to 2.03 s longer, and one finished 0.25 s sooner.

All 96 timed probes passed the scalar and mineral inventory checks. Across 96 snapshot uploads, all 480 final outputs matched the 24-step reference byte for byte, and all 288 split fields matched full tiling. Frame timing was available throughout the eight sessions. The release Wasm build, 21 Rust tests, 165 Deno tests, and the local Chrome walkthrough of 98 archive files passed. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-submission-size-data.json)

### Publishing the submission-size comparison

The case study switches between frame completion and total calibration time for both GPUs. The frame view includes render-only controls, median completion rates, and the number of sessions with lower p95. The calibration view shows the median time for the six requests under each schedule and the paired change. [Live submission-size comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-size)

Signed-out Chrome verified both views at 320 and 1440 pixels with WebGPU disabled. The public download matched the validated archive byte for byte. All 165 Deno tests passed, and the local walkthrough verified all 99 archive files.

### Updating the brief with submission-size results

The two-page brief pairs the desktop crystal chamber with a fresh 390-pixel capture of the submission-size comparison. It records median frame p95 on both GPUs, the paired changes in calibration time, the 480 exact output checks, and the benchmark flag. Both tagged pages fit their layout, and all seven public links passed. The roadmap proposes testing two 12-step submissions as a middle point in the same workload. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#testing-two-12-step-gpu-submissions)

### Testing two 12-step GPU submissions

Each Chrome session measures one 24-step submission, two 12-step submissions, and four six-step submissions on the same adapter. All three schedules advance 24 steps per sample across the five dispatch paths. Each shorter group finishes before the next is queued. The six-session order places every schedule once in every position at each starting stage, step 120 or 240.

Every schedule starts with empty caches and runs the same six alternating requests, keeping both CPU fixtures and one shared GPU snapshot. The separate WebGPU renderer draws the fixed 720 × 504 cutaway on the same adapter. Render-only controls bracket each session. After each upload, all five paths are compared byte for byte with a fresh 24-step submission outside the request timer.

| Adapter | Steps per submission | Six-request time | Frame completion p95 | Frame completions/s |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24 | 6.55 s | 50.25 ms | 18.1 |
| RTX 5070 Ti | 12 | 7.24 s | 52.50 ms | 21.3 |
| RTX 5070 Ti | 6 | 8.07 s | 47.75 ms | 25.8 |
| Integrated Radeon | 24 | 24.84 s | 98.50 ms | 20.5 |
| Integrated Radeon | 12 | 25.58 s | 65.05 ms | 22.2 |
| Integrated Radeon | 6 | 26.75 s | 48.85 ms | 28.5 |

The table shows medians across six sessions per GPU. Render-only frame p95 was 5.15 ms on RTX and 9.35 ms on Radeon, at about 60 completions per second on both. The paired changes below are medians of differences calculated within sessions.

| Adapter | Comparison | Six-request time | Frame completion p95 | Frame completions/s |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | 12 vs 24 | +0.64 s | +1.40 ms | +3.0 |
| RTX 5070 Ti | 6 vs 24 | +1.43 s | −1.00 ms | +7.3 |
| RTX 5070 Ti | 12 vs 6 | −0.86 s | +5.50 ms | −3.9 |
| Integrated Radeon | 12 vs 24 | +0.26 s | −36.75 ms | +1.7 |
| Integrated Radeon | 6 vs 24 | +1.45 s | −48.65 ms | +8.8 |
| Integrated Radeon | 12 vs 6 | −0.97 s | +18.80 ms | −6.2 |

On RTX, 12-step submissions finished calibration sooner than six-step submissions in all six sessions. Against 24-step submissions, they lowered frame p95 in two sessions and changed it by −5.6 to +15.6 ms. On Radeon, they lowered p95 by 14.7 to 73.9 ms against 24 steps in every session. The Radeon six-request time changed by −3.55 to +4.17 s against 24 steps, with three faster sessions. Against six steps, 12 steps finished calibration sooner in four sessions and had higher p95 in all six.

All 216 timed probes passed the scalar and mineral inventory checks. All 1,080 final outputs matched the original 24-step schedule byte for byte, and all 648 split fields matched full tiling. Frame timing was available throughout all twelve sessions. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-submission-sweep-data.json)

The release Wasm build, 21 Rust tests, 166 Deno tests, and local Chrome walkthrough of 99 archive files passed.

### Publishing the three-schedule comparison

The case study shows render-only controls and all three submission sizes on the same frame p95 scale. Its calibration view shows the six-request times for each schedule. Both views report the paired change from using 12 steps against the 24- and six-step schedules and link to the twelve validated runs. [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-sweep)

Signed-out Chrome verified both views at 320 and 1440 pixels with WebGPU disabled. The public download matched the benchmark archive byte for byte. All 166 Deno tests passed, and the local walkthrough verified 100 archive files.

### Updating the brief with all three submission sizes

The two-page brief pairs the desktop crystal chamber with a fresh 390-pixel capture of the three-schedule comparison. It records paired differences for frame p95, frame throughput, and calibration time, along with the 1,080 exact output comparisons and the flags to repeat the study. Both tagged pages fit, and all seven public links passed. The roadmap proposes measuring slice response alongside the same calibration workloads. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#measuring-slice-response-during-calibration)

### Measuring slice response during calibration

Each timed calibration request and both render-only controls replay the first burst from the lab’s slice playback plan. The 12 inputs are scheduled 12 ms apart, from 130 to 262 ms after the window starts. The browser records when each callback delivers its slice change. The renderer draws the latest slice with at most one frame in flight and records the first matching frame’s WebGPU submission and queue completion. It uses the fixed 64³ chamber and checks its field fingerprint before and after the session.

Each schedule runs the same six alternating requests. Two prepare new CPU fixtures and four reuse them. The analysis reports both groups and matches input positions completed before the deadline under all three schedules in the four cached requests. The raw reports also keep inputs superseded by a newer change, inputs still awaiting submission or completion at the deadline, and timers that missed the window. Independent exact output checks run after the timed requests.

| Adapter | Steps per submission | Cached inputs completed | Matched slice-response p95 | Six-request time |
| --- | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24 | 130 / 288 | 43.7 ms | 6.66 s |
| RTX 5070 Ti | 12 | 145 / 288 | 42.9 ms | 7.09 s |
| RTX 5070 Ti | 6 | 137 / 288 | 46.9 ms | 7.81 s |
| Integrated Radeon | 24 | 106 / 288 | 99.0 ms | 23.66 s |
| Integrated Radeon | 12 | 108 / 288 | 73.6 ms | 24.70 s |
| Integrated Radeon | 6 | 103 / 288 | 52.9 ms | 25.64 s |

The timing columns show medians across six sessions per GPU. Matched slice response starts at browser delivery and ends at the matching frame’s GPU completion. The cached-request comparison uses 53 matched positions across six RTX sessions, with 7–12 per session, and 29 across six Radeon sessions, with 4–6 per session. The render-only controls completed 109 of 144 inputs per adapter, with median session p95 of 20.3 ms on RTX and 23.2 ms on Radeon.

| Adapter | Comparison | Matched p95 change from delivery | Matched p95 change from scheduled time | Six-request time change |
| --- | --- | ---: | ---: | ---: |
| RTX 5070 Ti | 12 vs 24 | −8.6 ms | −14.6 ms | +0.23 s |
| RTX 5070 Ti | 6 vs 24 | −1.0 ms | −8.2 ms | +1.11 s |
| RTX 5070 Ti | 12 vs 6 | −4.2 ms | −9.7 ms | −0.75 s |
| Integrated Radeon | 12 vs 24 | −19.1 ms | −24.8 ms | +0.62 s |
| Integrated Radeon | 6 vs 24 | −57.7 ms | −40.8 ms | +1.76 s |
| Integrated Radeon | 12 vs 6 | +22.2 ms | +18.1 ms | −0.64 s |

The changes are medians of differences within sessions. RTX p95 improved with 12 steps in five of six sessions against 24 steps, with changes of −26.1 to +27.5 ms. Radeon p95 improved with six steps in four of six sessions, with changes of −62.5 to +32.3 ms. The 12-step schedule completed the most cached inputs on each GPU. For fixture-building requests, the median session p95 across completed inputs ranged from 83.9 to 110.9 ms on RTX and from 150.8 to 160.2 ms on Radeon across the three schedules.

Across the 2,880 planned inputs, 1,187 completed by the deadline and 1,693 were superseded before submission. All 216 timed probes passed the scalar and inventory checks. All 1,080 final output comparisons matched the 24-step reference byte for byte, and all 648 split fields matched full tiling. Benchmark type checking, all 167 Deno tests, and the local Chrome walkthrough of 100 archive files passed. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-slice-response-data.json)

### Publishing the calibration slice-response comparison

The case study switches between latency from browser delivery, latency from scheduled input time, and full calibration time. The summary keeps cached input completion counts alongside every measure. The expandable tables show paired changes against the 24-step schedule and matched input counts for each session. [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-response)

Signed-out Chrome verified all three views and the session tables at 320 and 1440 pixels with WebGPU disabled. The public download matched the benchmark archive byte for byte. All 167 Deno tests passed, and the local walkthrough verified 101 archive files.

### Updating the brief with slice-response results

The two-page brief pairs the desktop chamber with a fresh 390-pixel capture of the slice-response comparison. It records the paired p95 changes, cached completion counts, and full calibration time changes for the two GPUs. The brief includes the replay command, the 1,080 exact output checks, and a follow-up that varies input spacing. Both tagged pages fit, and all seven public links passed. [Project brief](pattern-engine-project-brief.pdf) · [Roadmap](roadmap.md#comparing-12-ms-and-32-ms-slice-inputs)

### Comparing 12 ms and 32 ms slice inputs

Both cadences use the same 12 slice heights and start at 130 ms. The last input is scheduled at 262 ms with 12 ms spacing and at 482 ms with 32 ms spacing. Each 24-, 12-, and six-step submission schedule runs all six alternating calibration requests. Each cadence gets one fixture-building request and two cached requests, one at step 120 and one at step 240. Across six sessions per GPU, each request position uses both cadences three times. Two controls before the calibration traces replay both cadences, and two afterward replay them in reverse order.

The analysis keeps all 12 planned inputs in each request, including any superseded inputs and any inputs awaiting delivery, submission, or completion at the deadline. Latency comparisons match cached input positions across all three submission schedules within each cadence and session. Fixture-building requests are summarized separately.

| Adapter | Steps per submission | Completed at 12 ms | Completed at 32 ms | Matched p95 at 12 ms | Matched p95 at 32 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| RTX 5070 Ti | 24 | 72 / 144 | 114 / 144 | 35.8 ms | 80.7 ms |
| RTX 5070 Ti | 12 | 65 / 144 | 136 / 144 | 36.3 ms | 49.3 ms |
| RTX 5070 Ti | 6 | 70 / 144 | 134 / 144 | 15.9 ms | 44.0 ms |
| Integrated Radeon | 24 | 59 / 144 | 85 / 144 | 97.2 ms | 105.8 ms |
| Integrated Radeon | 12 | 50 / 144 | 99 / 144 | 56.8 ms | 73.0 ms |
| Integrated Radeon | 6 | 51 / 144 | 124 / 144 | 50.1 ms | 56.6 ms |

The table counts completed cached inputs across all six sessions per adapter. Each p95 is a median across sessions, measured from browser delivery to GPU completion using the positions that completed under all three schedules. The matched pool grew from 27 to 101 positions on RTX and from 17 to 46 on Radeon at 32 ms spacing. The 32 ms sequence covers more of each timed request, and each cadence contributes its own set of matched inputs.

| Adapter | Input spacing | 12-step paired p95 change vs 24 steps | Six-step paired p95 change vs 24 steps |
| --- | ---: | ---: | ---: |
| RTX 5070 Ti | 12 ms | −1.7 ms | +0.4 ms |
| RTX 5070 Ti | 32 ms | −33.8 ms | −42.8 ms |
| Integrated Radeon | 12 ms | −44.0 ms | −47.6 ms |
| Integrated Radeon | 32 ms | −21.1 ms | −52.8 ms |

These changes are medians of within-session differences. At 32 ms spacing, six-step submissions lowered matched p95 against 24 steps in all six RTX sessions and five of six Radeon sessions. Across the three schedules, cached completions rose from 207 to 384 of 432 on RTX and from 160 to 308 on Radeon. Both adapters completed all 144 render-only inputs at 32 ms, compared with 107 on RTX and 108 on Radeon at 12 ms.

Fixture-building requests completed 69 of 216 inputs at 12 ms and 62 at 32 ms on RTX. Radeon completed 50 at 12 ms and 88 at 32 ms. Across both fixture groups and the controls, 1,831 of 3,168 planned inputs completed and 1,332 were superseded. At the deadline, two were undelivered, two were awaiting submission, and one was awaiting GPU completion.

All 216 timed probes passed scalar and inventory checks. All 1,080 final output comparisons matched the 24-step reference byte for byte, and all 648 split fields matched full tiling. Benchmark type checking, all 168 Deno tests, and the local Chrome walkthrough of 101 archive files passed. [Raw reports and Wasm fingerprint](../crystal-web/halite-beryl-x-slab-slice-cadence-data.json)

### Publishing the slice input spacing comparison

The case study shows 12 ms and 32 ms spacing side by side for each submission schedule on both GPUs. Readers can switch between fixture-building and cached requests, then compare input completions or response p95. The cached latency view gives matched input counts and the paired p95 change for six-step submissions at 32 ms. [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-cadence)

Signed-out Chrome verified all four views at 320 and 1440 pixels with WebGPU disabled. The public download matched the benchmark archive byte for byte. All 168 Deno tests passed, and the local walkthrough verified 102 archive files.
