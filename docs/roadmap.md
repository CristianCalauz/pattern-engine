# Pattern Engine Roadmap

Pattern Engine is a portfolio project about 3D crystal growth and parallel computing. Visitors can grow crystals, inspect how they use dissolved material, and measure how different GPU implementations perform on the same workload.

## Release status

The v1.0.0 portfolio milestone is complete. The public lab runs live growth and reproducible GPU benchmarks. The case study includes archived results for the GeForce RTX 5070 Ti and integrated Radeon, and the two-page brief shows desktop and mobile screenshots. The release ZIP includes the compiled lab for local use. [Live lab](https://pattern-engine.flowingnashi4.chatgpt.site) · [Case study](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html) · [Project brief](pattern-engine-project-brief.pdf) · [v1.0.0 release](https://github.com/CristianCalauz/pattern-engine/releases/tag/v1.0.0)

## Lab and benchmarks

The WebGPU lab grows cubic halite, rhombohedral calcite, octahedral fluorite, and beryl prisms. The single-mineral experiments have single-seed and pair layouts with a controlled growth comparison. The two- and three-mineral chambers place one seed of each selected mineral in a closed volume with independent solutes and shared liquid pathways and solid capacity. The lab compares isolated and shared growth, maps their signed concentration difference, and samples both fields at a point or along a line. Line profiles can be saved and replayed with their trial settings and per-series error checks. The native benchmark and browser use the same WGSL growth kernels. The browser measures fresh and pre-grown fields at one grid size or sweeps all three in one action. The scaling chart shows median wall and GPU pass times and sample ranges. A saved JSON benchmark can be compared with matching validated local runs. The two-mineral tuning sweep compares 105 variants on fresh or grown fields. The three-mineral sweep compares 26 variants and reproduces the Vulkan difference between inline transport and a separate face-exchange function. The earlier 2D Gray–Scott prototype is available under `/prototype/`. [Build and verification commands](../README.md)

The live halite attachment cutaway shows which voxels reach the solver’s attachment calculation on the next step. Its probe reports the conditions at one voxel and the six signed exchanges that explain its supply after diffusion. The GPU counts eligible voxels in every layer in 32 × 2 tiles for an interactive height profile, with a pinned reference for comparing growth stages. An optional chart shows signed dissolved flow across horizontal interfaces from the same sample. The live browser copies both outputs into one staging buffer after the compute passes. Playback continues while the buffer is mapped. The native benchmark compares stripe widths, rectangular tiles with direct and cached neighbor loads, per-layer reductions, and two ways to skip diffusion. The native and Chrome benchmarks compare separate count and flow dispatches with a fused tile pass that shares field loads. The lab’s recorded comparisons illustrate the tile reductions and the field reads reused by fusion. Visitors can compare GPU time, chart latency, and validation across four 64³ halite fields, including on devices without WebGPU. [Browser staging-map results](development-log.md#mapping-the-paired-profiles-once) · [Native fusion results](development-log.md#sharing-field-loads-between-the-height-profiles) · [Chrome fusion results](development-log.md#benchmarking-fused-profiles-in-chrome) · [Chrome subgroup results](development-log.md#measuring-subgroups-in-chrome)

The Chrome paired-profile runner measures separate and fused passes at custom grid edges. The lab shows the 33³, 64³, 65³, and 96³ results on shared timing scales with field-specific validation. The dispatch diagram shows the difference between full and partial 32 × 2 corner tiles. [Chrome scaling results](development-log.md#measuring-paired-profile-scaling-in-chrome)

The paired-profile panel can also benchmark both paths on the current adapter using the same paused halite field and packed readback. Each sample is checked against a scalar reference before the timings are shown. Completed runs can be downloaded with the measured field settings, timing ranges, validation, and a SHA-256 fingerprint of the sampled voxels. A saved run can be compared with a matching live run, with both adapters and the field identity result visible. The lab can switch to the recorded Halite grid and recreate the field at the saved growth step. [Live profile benchmark](development-log.md#running-the-paired-profile-comparison-on-the-current-gpu) · [Paired profile export](development-log.md#exporting-a-live-paired-profile-run) · [Saved run comparison](development-log.md#comparing-saved-paired-profile-runs) · [Saved field restoration](development-log.md#selecting-larger-halite-grids) · [Field fingerprints](development-log.md#fingerprinting-the-sampled-halite-field)

The portfolio case study compares five matched repeats per grid in each of two Chrome timing modes on the GeForce RTX 5070 Ti and integrated Radeon graphics. Its charts show how GPU span and readback vary across full and partial tiles. Each adapter reproduced its own field fingerprints. A direct voxel comparison quantifies the differences between adapters. The page includes both report archives and saved runs. [GeForce measurements](development-log.md#measuring-matched-fields-for-the-portfolio-case-study) · [Radeon measurements](development-log.md#repeating-the-study-on-integrated-radeon-graphics)

## Original milestone

The first milestone was to grow a single halite crystal from a seed in a 3D volume of salt solution. The qualitative model tracks diffusion in the liquid and direction-dependent attachment at the crystal surface. Visitors can orbit the crystal, inspect a cutaway of dissolved salt, and connect its cubic growth habit to a view of the ion lattice. [Experimental halite growth](https://pmc.ncbi.nlm.nih.gov/articles/PMC5994728/)

## Selected stack

- **Rust** for simulation state, a CPU reference, and a native benchmark executable.
- **WGSL** for the GPU solver and renderer. The desktop benchmark and the browser lab share the solver kernels.
- **`wgpu`** for the GPU interface on both targets. The native build runs through a desktop backend. The browser build compiles the Rust host code to WebAssembly and uses browser WebGPU. [`wgpu` platform support](https://github.com/gfx-rs/wgpu#supported-platforms)

## Completed studies and features

The readback breakdown measures queue completion and a deferred packed map on both GPUs. It archives 3,360 timed samples across the saved fields and shows which part of the deferred schedule accounts for most elapsed time. [Readback measurements](development-log.md#timing-the-queue-and-packed-readback)

The Chrome runner measures empty, one-copy, and two-copy controls alongside the full profiles. The case study compares their submission-to-map times and queue phases across both adapters and all four grids. [Completion controls](development-log.md#measuring-empty-and-copy-only-submissions)

The lab draws a paused halite profile chart directly from the GPU buffers and compares it with packed readback and Canvas2D. The case study records chart readiness and the next browser callback on both adapters. [Chart measurements](development-log.md#drawing-the-profile-chart-on-the-gpu)

The Halite cutaway can draw both live profile paths during growth. The playback benchmark repeats the saved workloads and measures chart update rate, growth throughput, and latency from a slice input to the completed frame. [Playback comparison](development-log.md#comparing-live-profile-charts-during-growth)

The live charts support 125, 250, and 500 ms sampling. The 96³ sweep measured the completed chart rate and cutaway latency on both GPUs, including a separate repeat of the stalled Radeon condition. [Interval sweep](development-log.md#varying-the-live-chart-sample-interval)

Halite playback supports two, four, and eight steps per submission. The 96³ sweep measures growth throughput, chart cadence, and cutaway response at each setting on both GPUs. [Growth-batch comparison](development-log.md#batching-growth-during-chart-playback)

The larger-grid sweep measures playback at 128³ and 160³ on both GPUs. At eight steps per batch the Radeon cutaway p95 more than doubles by 128³, then submission throughput falls to about 12/s at 160³. [Larger-grid comparison](development-log.md#scaling-playback-to-larger-grids)

At 160³ on Radeon, an eight-step growth pass takes about 57 ms. The playback trace shows cutaway inputs waiting on an in-flight frame before the lab starts the matching redraw. [Frame timing study](development-log.md#timing-the-work-inside-playback-frames)

Adaptive Halite growth uses recent frame completion times and prioritizes slice redraws during slower playback. At 160³ it reached 150 steps/s on GeForce and about 42 ms cutaway p95 on Radeon. [Adaptive batch comparison](development-log.md#adapting-halite-growth-batches)

The live Halite chamber offers 64³, 96³, 128³, and 160³ grids, and saved recipes can switch to their recorded grid before growing. The playback study offers individual downloads for its 128³ and 160³ fields on both adapters. [Grid selection and recipe restore](development-log.md#selecting-larger-halite-grids)

The live Halite meter reports rolling growth steps, batches, and chart updates per second from completed work. Visitors can compare batch and chart settings on their own adapters. [Playback rates](development-log.md#showing-live-halite-playback-rates)

The lab records six-second Halite playback runs from step 96. It shows the two latest captures together and exports their settings and completion samples as JSON. [Playback capture protocol](development-log.md#recording-playback-runs-in-the-lab)

The lab validates saved playback captures and compares them with a matching local run. It identifies differences in the starting field and view when the local settings differ. [Saved capture comparison](development-log.md#comparing-saved-playback-captures)

The lab applies a loaded capture’s field, camera, batch, and chart settings, then pauses at the recorded starting step. It reports when the current canvas or chart dimensions differ. [Applying saved settings](development-log.md#applying-saved-playback-settings)

The lab can use a saved playback capture’s canvas and live chart pixel dimensions while fitting both previews to the responsive layout. [Matching saved render sizes](development-log.md#matching-saved-playback-render-sizes)

The Halite lab runs the same 30-input slice sequence as the Chrome benchmark. It reports median and p95 completion latency beside growth throughput and saves the raw samples for matched comparisons. [Slice response measurements](development-log.md#measuring-slice-response-in-the-lab)

The case study compares throughput and slice response across four batch settings on both GPUs. Its 32 matched lab captures are available individually and as an archive. [Matched slice-response study](development-log.md#comparing-matched-slice-response-captures)

The lab and case study can inspect individual playback captures on a timeline. Visitors can select a slice input and zoom in on its response alongside growth and chart completions. [Playback timeline](development-log.md#inspecting-individual-playback-captures)

New scripted captures record the matching frame’s submission time. The timeline shows input-to-submission and submission-to-completion intervals for each recorded slice response. [Frame submission timing](development-log.md#separating-slice-response-at-frame-submission)

The case study splits p95 response at submission for four batch settings on both GPUs. Its 32 timed captures include a timeline for the exact p95 input in each repeat. [P95 frame timing comparison](development-log.md#comparing-frame-timing-across-batch-modes)

The lab shows both p95 intervals side by side and reports signed changes for matching timed captures. [Lab timing comparison](development-log.md#comparing-submission-timing-in-the-lab)

The lab’s p95 values open the exact recorded input in the corresponding capture timeline. [P95 timeline navigation](development-log.md#opening-the-p95-input-from-the-lab-table)

The lab records 72-input bursts and reports which requests reached a completed frame, were superseded, or were pending at the deadline. Saved burst captures restore the same sequence. [Burst measurements](development-log.md#measuring-rapid-slice-input)

The case study compares completion rate, response time, and growth throughput across fixed and adaptive batches on both adapters. All 32 burst captures can be inspected and replayed. [Matched burst results](development-log.md#comparing-batch-settings-under-bursts)

The lab offers **Adaptive · bursts**, which limits growth to one step during closely spaced inputs. Matched runs on both GPUs measure its effect on completion, latency, and throughput. [Adaptive burst experiment](development-log.md#testing-one-step-growth-during-bursts)

The Radeon sweep compares four burst caps and hold windows with uncapped Adaptive. The one-step, 40 ms preset recovered growth throughput while improving completion and p95 in the sweep. [Radeon tuning results](development-log.md#tuning-the-burst-cap-on-radeon)

The lab’s **Bursts · slow frames** preset uses recent frame completion times to engage the cap. In matched runs, it retained GeForce throughput and improved Radeon median response compared with Adaptive. [Frame-time gate results](development-log.md#testing-when-the-burst-cap-should-engage)

The lab can trace growth and redraw frames through submission and completion. Eighteen matched Radeon captures show how time before submission can accumulate. The earlier 292.6 ms p95 spike did not recur. [Radeon stall traces](development-log.md#tracing-slice-stalls-on-radeon)

The 96³, 128³, and 160³ grid sweep shows where the frame-time gate trades growth throughput for faster slice response. It retained GeForce throughput at all three grids and reduced Radeon p95 most at 128³. [Grid sweep results](development-log.md#comparing-the-burst-gate-across-grid-sizes)

The 128³ cadence sweep compares the GPU-resident chart at 125, 250, and 500 ms. Radeon’s frame-time gate completed a median of 15–17 one-step batches and improved p95 across all three settings. GeForce held 150 steps/s throughout. [Chart cadence results](development-log.md#measuring-how-chart-cadence-affects-the-burst-gate)

Gate traces link each capped frame to its latest qualifying slow frame. Ordinary growth supplied 103 of 142 capped decisions on Radeon. Chart frames supplied 39, with a larger share at the faster chart interval. [Burst gate evidence](development-log.md#tracing-which-frames-trigger-the-burst-cap)

The ordinary-frame preset uses the same cap and arms it from ordinary growth timing. At 125 ms on Radeon it had a higher throughput median with similar p95, though pairwise throughput changes varied. At 500 ms it completed fewer slice requests in all four matched repeats. [Ordinary-frame comparison](development-log.md#comparing-ordinary-and-combined-burst-evidence)

The follow-up recorded 12 fresh pairs per interval on Radeon. The ordinary gate had higher p95 in 10 pairs at both intervals. The 125 ms throughput median changed sign between experiments, and the 500 ms completion median moved from three fewer inputs to a tie. [Paired repeat results](development-log.md#repeating-the-radeon-gate-comparison)

The lab can run both burst gates from a loaded Cutaway or Attachment capture. It reports signed changes in p95, completed inputs, and growth throughput alongside both replay downloads. [Live paired gate comparisons](development-log.md#running-paired-gate-comparisons-in-the-lab)

The lab can compare both run orders in one four-run session. It shows both signed results together and provides order-labelled downloads for all four captures. [Both-order comparison](development-log.md#comparing-both-burst-run-orders-in-the-lab)

Full gate comparisons save as one JSON file with the ordered captures. The lab can reopen the results, verify the captured measurements, and download individual runs. [Saved gate comparisons](development-log.md#saving-and-reopening-gate-comparisons)

The lab opens either gate’s p95 input directly in the timeline, with all runs available in the capture picker. The same inspection works for saved comparisons in the preview. [Gate comparison timelines](development-log.md#inspecting-gate-comparison-runs)

The paired comparison matches slice requests by their scheduled position. The lab shows delivery delay, submission and completion timings, and each gate’s outcome for the selected request. [Matched slice requests](development-log.md#matching-slice-requests-across-burst-gates)

The completion map shows where both gates, either gate alone, or neither completed a scheduled request. Selecting a cell opens the paired timings for that input. [Completion map](development-log.md#mapping-completions-across-burst-gates)

The paired latency view compares only requests completed by both gates. It plots signed response changes by burst and reports the sample count, median, range, and how often each gate was faster. [Paired response changes](development-log.md#comparing-response-times-for-jointly-completed-requests)

The paired latency table separates input to submission from submission to completion. All three plots share the same requests and scale within a pair. [Paired latency phases](development-log.md#breaking-down-paired-response-by-phase)

The Radeon case study compares paired phase changes across 12 repeats at each chart cadence. Its three plots share a scale and give each repeat equal weight. [Archived latency analysis](development-log.md#comparing-response-phases-across-archived-radeon-repeats)

The Radeon study identifies the requests behind each gate’s p95, tracks their overlap, and compares the same scheduled input under both gates. Outcome links open either capture at that request. [Archived p95 inspection](development-log.md#inspecting-the-requests-behind-archived-p95)

The p95 inspector joins requests to their traced chamber frames and compares growth steps and chart sampling. The archive summarizes both kinds of work across jointly completed ordinary-gate p95 requests. [Tail frame work](development-log.md#matching-chamber-frame-work-at-p95)

Timestamp-enabled adapters can record a GPU pass span for each submitted slice frame. The paired inspector and timeline show it alongside the browser completion interval, including for reopened captures. [GPU timestamp measurements](development-log.md#timing-slice-frames-on-the-gpu)

The timestamped Radeon and GeForce study compares GPU and browser completion intervals at 125 and 500 ms across 16 pairs. Both plots use the same timed requests and one scale. [Timestamped cadence study](development-log.md#repeating-the-gpu-timestamp-comparison-across-cadences)

The instrumentation study compares timestamped and trace-only runs with the combined gate held fixed. It reports matched browser completion changes, growth throughput, and all 32 traces at both cadences. [Instrumentation overhead](development-log.md#measuring-the-cost-of-gpu-timestamps)

The four-step study repeats the timestamp overhead comparison at both cadences. It shows browser timings for all jointly completed requests and for matching frames with the same step count and chart sampling. [Four-step study](development-log.md#matching-submitted-work-in-the-timestamp-overhead-study)

The Growth frames sequence aligns requests with fixed growth batches, half with a GPU-resident chart update. The overhead study matches all 320 targets and shows a separate timing comparison for each frame type. [Growth-frame experiment](development-log.md#targeting-growth-and-chart-frames)

The case study opens with a scheduling overview covering fixed and adaptive growth batches, chart cadence under burst input, and timestamp overhead on matching frame work. Readers can open the supporting plots or download each raw archive from the overview. [Scheduling overview](development-log.md#summarizing-the-scheduling-tradeoffs)

The scheduling overview links to a guided Halite replay. The lab pairs eight-step and Adaptive growth on the saved 160³ workload and shows both local runs beside the first archived Radeon repeat. Each p95 value opens its input in the timeline. [Guided batch replay](development-log.md#replaying-the-batch-comparison-from-the-case-study)

The shared chamber study connects the three-mineral render to the voxel stencil, matched growth trials, and Vulkan and Direct3D 12 results. It links back to the live chamber, its trial controls, and the browser benchmark. [Shared chamber study](development-log.md#showing-three-minerals-on-one-grid)

The three-mineral gallery pairs surface and central fluorite cutaway captures at steps 0, 24, 64, and 120. Readers can switch between steps without WebGPU, see each mineral’s solid gain, and download the capture recipe and inventories. [Growth progression](development-log.md#capturing-shared-growth-at-fixed-steps)

The local portfolio walkthrough passed from a clean source export. Both GPUs ran the live chamber and both Halite batch settings, and the 320 px preview showed the gallery and archived replay. The documented recorder reproduced the archived gallery on the fresh build. [Local walkthrough verification](development-log.md#verifying-the-local-portfolio-walkthrough)

The lab opening gives visitors direct paths to the shared chamber, recorded growth stages, and GPU measurements. It uses the captured fluorite cutaway to preview the gallery. [Portfolio entry](development-log.md#opening-the-portfolio-lab)

The workgroup explorer shows which lanes write, which only stage a voxel, and where face reads clamp at the chamber wall. It compares direct and tiled load counts for aligned and partial grids. [Growth workgroups](development-log.md#inspecting-growth-workgroups)

The growth boundary study compares validated direct and tiled three-mineral growth at 63³, 64³, and 65³ on GeForce and integrated Radeon. It shows repeat ranges beside modeled loads and includes all 18 grid runs. [Growth boundary measurements](development-log.md#timing-growth-across-the-tile-boundary)

The study opens a live boundary sweep with the three-mineral chamber and pre-grown field already selected. Its chart places measured GPU times next to the workgroup and load counts, and saves a benchmark file for the selected grid set. [Live boundary sweep](development-log.md#running-the-boundary-sweep-in-the-lab)

The native padding control keeps the 64³ field and shaders fixed while dispatching the workgroup counts for 65³. The case study shows how much the extra groups cost on two backends and how the benchmark verifies identical fields. [Dispatch padding](development-log.md#measuring-dispatch-padding-on-a-fixed-field)

The native split path tiles the aligned interior and packs the remaining voxels into one direct dispatch. The case study compares it with both original paths on pre-grown 63³, 64³, and 65³ fields. [Direct boundary pass](development-log.md#comparing-a-direct-boundary-pass)

The workgroup explorer shows the split dispatch on X, Y, and Z slices. It compares the launch counts and modeled voxel loads with full tiling and links to the native benchmark. [Split dispatch explorer](development-log.md#exploring-the-split-dispatch)

The integrated Radeon ran the same native workloads on Vulkan and Direct3D 12. The case study switches between both GPUs and downloads the selected archive. [Native Radeon comparison](development-log.md#measuring-the-split-on-integrated-radeon)

The Radeon Direct3D 12 compiler study compares FXC and DXC on the same pre-grown fields. Its chart shows repeat ranges and timing changes for the direct, tiled, and split paths. [Radeon compiler study](development-log.md#comparing-fxc-and-dxc-on-radeon)

The startup study times adapter and device setup and each of the five growth pipelines in fresh FXC and DXC processes on Radeon. Its table identifies the tiled chamber pipeline as the largest FXC startup cost. [Pipeline startup study](development-log.md#timing-growth-pipeline-startup-on-radeon)

The native chamber benchmark starts with the direct pipeline and prepares the tiled and boundary pipelines on its first benchmark request. The case study reports eager startup, direct readiness, and deferred preparation separately. [Direct-first startup](development-log.md#starting-with-direct-chamber-growth)

The browser keeps the three direct growth pipelines ready for live growth and trials. The first solver comparison for each model prepares and validates its tiled pipeline, then reuses it across benchmark grids. [Browser pipeline startup](development-log.md#loading-tiled-growth-when-the-browser-benchmarks)

The Chrome benchmark records host preparation and GPU execution for paired first and repeat requests on the same pre-grown 65³ workload. The case study shows the three shader models on GeForce and Radeon and links to all raw results. [Browser pipeline preparation](development-log.md#measuring-first-and-repeat-pipeline-preparation-in-chrome)

Live benchmark cards show whether each grid’s run built or reused the tiled pipeline and how long preparation took on the host. Downloads carry the same evidence while preserving version 1 solver comparison. [Live pipeline preparation](development-log.md#showing-pipeline-preparation-in-the-live-benchmark)

The Chrome split benchmark uses the native dispatch encoder and validates the full output against the browser’s tiled kernel and the scalar reference. It adds controls for a boundary-only grid, an aligned grid, and a grid with only an X boundary slab. [WebGPU split benchmark](development-log.md#validating-the-split-chamber-dispatch-in-webgpu)

The live three-mineral benchmark compares direct, fully tiled, and split growth from step 96. Its downloads record both pipeline timings, dispatch coverage, and the match against full tiling. Saved split runs compare with matching live runs. [Live split benchmark](development-log.md#running-the-split-comparison-in-the-live-chamber)

The split dispatch sweep compares 15 grids and three Chrome sessions per GPU. GeForce direct reads lead every repeat, and Radeon tiling leads every repeat at ten of twelve partial grids. An interactive table pairs measured changes with the modeled load and workgroup counts. [Split sweep](development-log.md#measuring-where-split-dispatch-pays-off)

The three-sample 65³ calibration found the fastest GPU path in 26 of 27 held-out runs on GeForce and 19 of 27 on Radeon. Adding a 64³ probe made the same choices and increased host calibration time. The case study shows the misses and measured cost. [Dispatch calibration](development-log.md#testing-dispatch-calibration-on-unseen-grids)

Adding a 33³ probe improved Radeon from 12 to 24 fastest picks out of 27 and reduced GeForce from 24 to 12 on the same held-out sizes. The added probe took a median of 703 ms on Radeon and 745 ms on GeForce. [Size-aware calibration](development-log.md#testing-a-size-aware-dispatch-calibration)

On nine fresh sizes, the fixed 5% rule kept GeForce’s 24 of 27 fastest picks and raised Radeon from 12 to 24. It used the same two probes as the size rule, adding a median of 618 ms on GeForce and 691 ms on Radeon. [Margin calibration](development-log.md#testing-a-minimum-timing-lead-for-dispatch-selection)

Across both GPUs, building the starting field and scalar reference accounted for a median 72% to 92% of probe wall time. The first 65³ request spent a median of 190 ms on pipeline preparation on GeForce and 271 ms on Radeon. [Calibration setup profile](development-log.md#profiling-calibration-setup)

The 65³ GPU-prepared probe showed a median paired speedup of 3.68× on GeForce and 2.28× on Radeon. The field outputs stayed within the scalar tolerance. The second 33³ request triggered the GeForce switch to tiled in every session, regardless of which preparation ran second. [Paired preparation study](development-log.md#growing-the-calibration-field-on-the-gpu)

With byte-identical 33³ fields, first and second requests chose different paths in 6 of 16 pairs on each adapter. GeForce switched three times in each position. One and four warm-up rounds produced the same overall switch count on GeForce. [Probe-order study](development-log.md#controlling-probe-order-with-identical-fields)

Increasing the 33³ probe from three to eleven samples added a median of 240 ms on GeForce and 315 ms on Radeon. Fastest picks changed from 70 to 58 of 72 on GeForce and from 40 to 42 on Radeon. [Sample-count study](development-log.md#comparing-three-and-eleven-timed-samples)

Same-field confirmation raised GeForce from 60 to 66 fastest picks out of 72, matching the eleven-sample score at a median paired saving of 216 ms. Radeon stayed at 42 of 72 with confirmation. An accepted GeForce switch still lost on every held-out grid in its session. [Confirmation study](development-log.md#confirming-a-dispatch-switch)

At the target grid, the short probe picked the fastest path in 23 of 24 GeForce cases and 18 of 24 Radeon cases. Confirmed transfer scored 24 and 16, respectively. Radeon’s 48³ case with separated timing ranges needed an estimated 18,648 growth steps to repay the local probe. [Target-grid study](development-log.md#calibrating-on-the-target-grid)

A probe copied from a GPU-resident field saved a median of 940 ms on GeForce and 932 ms on Radeon. The snapshot and scalar probes agreed in all 16 GeForce cases and 11 of 16 Radeon cases. [Snapshot study](development-log.md#calibrating-from-a-resident-gpu-snapshot)

On three GPU-grown grids, reusing the seed pick scored 26 of 27 later GeForce checkpoints and 22 of 27 Radeon checkpoints. Reprobing gained one Radeon pick. The reference timing ranges overlapped in every case where the winner changed. [Playback calibration study](development-log.md#calibrating-across-gpu-grown-playback-states)

Direct finished first in all 36 matched 241-step groups. Radeon’s seed-only choice shortened median 63³ growth submission time from 333 ms to 288 ms, with the full calibrated run taking 1.37 s. All calibrated final fields matched the direct controls. [End-to-end study](development-log.md#including-calibration-in-playback-wall-time)

Reusing a seed pick paid back by reset 21–27 in all four Radeon 63³ sessions and by reset 24–39 in three of four 48³ sessions. GeForce picked direct in every session and had no observed payback by reset 40. All 640 cached final fields matched direct byte for byte. [Reset reuse study](development-log.md#reusing-calibration-across-chamber-resets)

At 63³, Radeon reused the tiled pick across four recipes and recovered the probe cost after 23–28 resets in all four sessions. Cached playback finished faster in 159 of 160 paired resets on Radeon. GeForce picked direct in every session and had no observed payback. All 320 paired final fields matched byte for byte. [Varied-recipe study](development-log.md#reusing-a-dispatch-pick-across-chamber-recipes)

With the 63³ cutaway rendering and 72 slice requests, both paths delivered a median 40.3 growth steps/s on both adapters. The median paired p95 growth-frame change from tiling was −0.15 ms on Radeon and +0.20 ms on GeForce. All 16 final fields matched direct replay at their ending steps. [Rendered dispatch study](development-log.md#comparing-dispatch-during-live-slice-interaction)

The fixed 120 Hz sweep reached 48 and 80 steps/s at the paced settings. At the 0 ms growth gap on Radeon, tiling added a median paired 9.3 steps/s at 720 × 504 and 4.0 at 1080 × 756. The larger canvas cost 32–38 steps/s on Radeon. GeForce stayed near the 240 steps/s schedule ceiling at both sizes. [Cadence and framebuffer study](development-log.md#measuring-dispatch-at-higher-growth-rates)

The live chamber offers Standard, Fast direct, and Fast tiled playback, with a completed-growth meter. In six matched sessions per adapter, fast playback raised median growth from about 47 steps/s to 342–351 on GeForce and 168–187 on Radeon. The case study records slice latency and the browser’s changing animation callback rate. [Live chamber playback study](development-log.md#prototyping-faster-chamber-playback)

At 960 × 672, Radeon completed a median paired 19.0 fewer steps/s with Fast direct and 12.7 fewer with Fast tiled. The p95 for the same completed slice requests rose by 2.75 ms with Fast direct, with a median paired change of −0.05 ms with Fast tiled. The GeForce comparison recorded variable animation callback rates and roughly 95–96% growth completions per callback at both sizes. [Live cutaway size study](development-log.md#comparing-live-playback-at-two-cutaway-sizes)

The portfolio walkthrough opens the shared chamber at the seeds with a fluorite cutaway, then leads to the playback controls and archived timing evidence. Play, playback mode, and slice controls sit below the viewport. The captured-frame preview connects the step-120 cutaway, the growth gallery, and both live playback studies. [Walkthrough work](development-log.md#connecting-the-portfolio-walkthrough)

The clean-checkout rehearsal rebuilt WebAssembly, completed the live and captured-frame walkthroughs, and verified all 56 static archive links. It also fixed a late layout shift on direct links to the playback charts. [Clean setup verification](development-log.md#rehearsing-the-clean-checkout)

One local command repeats the captured walkthrough, chart navigation, archive and download checks, with an optional live WebGPU check. [Repeatable walkthrough](development-log.md#making-the-walkthrough-check-repeatable)

The matched-frame GPU comparison measures growth and cutaway rendering separately. The 960 × 672 cutaway added about 1.0 ms of render time on Radeon with either kernel, while the median paired growth-time changes stayed below 0.07 ms in magnitude. [GPU pass comparison](development-log.md#timing-chamber-growth-and-drawing-separately)

The empty-block prototype compared 612.9 million pixels byte for byte. At 960 × 672 on Radeon, drawing with the map saved about 0.17 ms, while rebuilding the map for each grown frame made the full path about 0.25 ms slower. [Empty-space experiment](development-log.md#skipping-empty-blocks-in-the-ray-marcher)

The paused Radeon comparison reused one block map across each sequence of 72 redraws. The original renderer finished ahead in all 16 sequences, and all 590.7 million pixel comparisons matched. Growth and resets triggered fresh builds. [Paused redraw comparison](development-log.md#reusing-the-block-map-across-paused-redraws)

The fixed-field Radeon study balanced draw order at steps 0, 96, and 240. Building the map and drawing saved a paired median 1.84 ms at the seeds and added 0.67 ms at step 240. All 743.2 million pixel comparisons matched. [Fixed-field comparison](development-log.md#comparing-fresh-and-reused-maps-on-fixed-fields)

The checkpoint sweep found consistent build-and-draw gains for seven of eight tested views through step 72 on Radeon. Live playback at about 60 callbacks/s showed a 0.75 ms paired median improvement in warmed early growth-frame p95. Time to step 72 followed run order, and preparation took about 1.1 s. [Early skipping window](development-log.md#testing-an-early-skipping-window-in-the-live-cutaway)

The fixed 120 Hz replay reached step 72 a paired median 9.4 ms sooner with skipping. Preparing the extra pipeline before the first cutaway added 1.14 s to startup. The benchmark retains the skipping path for comparison. [Replay and first-cutaway startup](development-log.md#timing-the-120-hz-replay-and-first-cutaway)

The field-read comparison tested nearest caching and clamped-corner reuse with pixel parity at all three stages. The nearest cache added a paired median 0.85 ms to Radeon matched-slice p95 and 0.10 ms on GeForce. Startup medians favored the cache and varied across repeats. [Field-read profile](development-log.md#profiling-nearest-voxel-and-trilinear-field-reads)

The shared-offset variant matched all 340.6 million checked pixels. It added about 0.001 ms to median paired GeForce draws at each stage. Radeon medians ranged from a 0.141 ms cost at the seeds to a 0.050 ms saving at step 240. The original renderer remains the default. [Shared-offset comparison](development-log.md#sharing-row-and-plane-offsets-in-trilinear-sampling)

Precomputing the camera basis in Rust saved a median 0.098 ms per draw on Radeon at step 240. Across both adapters, 0.144% of pixel comparisons differed, with a maximum channel difference of 109 out of 255. The Rust camera path is available in the offscreen benchmark. [Camera setup study](development-log.md#precomputing-the-camera-basis-in-rust)

Moving camera setup to the vertex shader preserved all 340.6 million checked pixels. Radeon’s paired draw medians ranged from a 0.105 ms cost at the seeds to a 0.052 ms saving at step 240. The vertex variant is available in the camera setup study. [Vertex camera study](development-log.md#computing-the-camera-basis-in-the-vertex-shader)

The ray-march heatmaps show 47–85% fewer coarse samples at step 240 across all eleven saved views. The surface view had the most samples at every stage, with the longest grown rays concentrated around the crystal silhouette. [Ray-march diagnostic](development-log.md#mapping-ray-march-samples-across-the-chamber)

All eleven views used more trilinear samples at step 240 on both GPUs. The GeForce surface view rose from 0.42 million to 5.47 million trilinear samples, with refinement and shading accounting for 84.6% of the grown total. The diagnostic shows these counts beside the coarse work and matched draw times. [Trilinear sample breakdown](development-log.md#counting-trilinear-work-by-draw-stage)

Sharing planes cut the modeled corner requests from 56 to 28.85 per shaded hit in the grown surface view. All 340.6 million pixel comparisons matched. The median paired surface draw at step 240 took 0.082 ms longer on GeForce and 3.138 ms longer on Radeon. [Shading corner experiment](development-log.md#sharing-corner-reads-in-surface-shading)

Fixed-index planes recovered almost all of the loop-based shading overhead. The paired draw change at step 240 across all views was −0.002 ms on GeForce and +0.010 ms on Radeon relative to the original. Both variants matched all 681.2 million pixel comparisons. [Fixed-index shading experiment](development-log.md#using-fixed-indices-for-shared-shading-planes)

At step 240, 95.2% of refinement transitions stayed in the same cell. The cache preserved all 4.2 million refined hit positions and saved 0.018 ms on GeForce and 0.323 ms on Radeon in the mature surface view. [Hit-refinement cache](development-log.md#reusing-voxel-corners-in-hit-refinement)

The 120 Hz replay with the refinement cache gained a median 4.0 steps/s on Radeon. Its matched slice p95 rose by 1.0 ms, and GeForce stayed near the schedule ceiling. All startup images and ending fields passed their exact comparisons. The cache remains a benchmark selection. [Refinement startup and slice replay](development-log.md#replaying-the-refinement-cache-at-120-hz)

The step-240 replay verified the same starting field and exact ending fields on both adapters. On Radeon, the second renderer always completed more growth and the cache raised the median matched slice p95 by 0.90 ms. GeForce stayed near the schedule ceiling. [Mature refinement replay](development-log.md#replaying-the-refinement-cache-from-step-240)

With the same original shader in both step-240 runs, Radeon’s second run gained growth in one of four pairs. Its median second-minus-first change was −2.83 steps/s and −1.00 ms for matched slice p95. The earlier original/cache runs gained 14.33 steps/s from first to second. [Run-order control](development-log.md#measuring-run-order-with-the-original-renderer)

Interleaving on Radeon showed a 0.70 ms median reduction in frame-completion p95 with the cache. Matched slice p95 changed by −0.20 ms across 124 requests common to all four runs in their block. Same-shader controls gained a median 16.33 steps/s on the second run. [Interleaved refinement replay](development-log.md#interleaving-refinement-cache-tests-with-same-shader-controls)

With a fresh Chrome process per run, Radeon’s median same-shader second-run gain fell to 1.67 steps/s. The cache added a median 5.33 steps/s against the original across four blocks, and slice response varied by block. [Separate-process refinement replay](development-log.md#replaying-refinement-in-separate-chrome-processes)

In the matched Radeon campaign, the second same-shader run completed less growth in three of four repeats under each Chrome setup. The cache lowered frame completion p95 by a median 0.30 ms with separate processes, while matched slice p95 rose by 3.00 ms. [Chrome process comparison](development-log.md#comparing-chrome-process-reuse-within-one-radeon-campaign)

The case study opens with measured voxel-read sharing and Adaptive playback results. Each example links to its detailed comparison and lab reproduction path. The GeForce recipe reproduced its saved voxel fingerprint through the live profile benchmark. [Performance summary](development-log.md#opening-the-case-study-with-verified-performance-results)

The performance summary now opens a guided 64³ profiling benchmark. One action restores the archived field and times both paths. The live replay reproduced the saved fingerprint and checked scalar counts and signed flow. [Guided 64³ benchmark](development-log.md#replaying-the-paired-profile-benchmark-from-the-case-study)

The main lab walkthrough and growth gallery link to the performance summary. A fresh offline WebAssembly build passed the full path through both guided replays on GeForce and Radeon, including matching the archived batch settings and completing all slice requests. [Verified visitor path](development-log.md#connecting-the-lab-walkthrough-to-both-guided-replays)

The two-page portfolio handoff now includes current desktop and mobile captures, the measured compute and playback results, and instructions to reproduce both guided replays. [Project brief](pattern-engine-project-brief.pdf)

Beryl adds an elongated hexagonal prism to the isolated growth models. The live lab, native benchmark, and CPU reference agree on the validated single-seed workload, including closed-bath inventory and seeded growth through step 120. [Isolated beryl validation](development-log.md#validating-isolated-beryl-growth)

The shared halite–beryl chamber gives each mineral a separate dissolved supply. The lab compares 120-step growth against matched isolated controls and saves line profiles for replay. On both Vulkan adapters the trial fields match the Rust reference, and the benchmark measures all three workloads on the same 64³ grid. [Halite–beryl trials](development-log.md#comparing-halite-and-beryl-in-a-shared-chamber)

The halite–beryl boundary sweep compares two direct shapes and three tiled loaders at 63³, 64³, and 65³. Direct with a 16 × 4 × 4 workgroup led on Radeon Vulkan and Direct3D 12 with DXC. The tiled concentration cache improved on the striped loader with DXC, and the much larger Vulkan gap was already present on the aligned 64³ field. [Boundary measurements](development-log.md#measuring-halite-and-beryl-around-the-workgroup-boundary)

On the fixed 64³ halite–beryl field, extra workgroups raised the tiled GPU time by 23–37% across the two Radeon backends. The direct timing ranges overlapped. All 30 padded outputs matched their normal dispatch byte for byte. [Fixed-field padding control](development-log.md#isolating-dispatch-padding-for-halite-and-beryl)

The portfolio case study compares the actual boundary sweep and fixed-field control with one backend selector. It links to the live two-mineral lab, a solver benchmark, the native reproduction commands, and 12 archived reports. [Case-study presentation](development-log.md#presenting-halite-and-beryl-performance)

The browser halite–beryl sweep archives three validated repeats on each adapter. The case study displays its GPU pass and wall-clock results alongside the same kernel shapes on native Vulkan. The live link opens the three pre-grown grid sizes directly. [Browser boundary comparison](development-log.md#comparing-browser-and-native-halite-and-beryl-timings)

The same fixed-field padding control runs in Chrome. Radeon’s normal and padded GPU timing ranges overlapped while the native tiled runs showed clear overhead. GeForce Chrome measured a 14.50% tiled increase, about 0.031 ms. All 12 padded outputs matched their normal outputs byte for byte. [WebGPU padding control](development-log.md#testing-extra-workgroups-in-webgpu)

The split benchmark reuses the three-slab boundary kernel for halite and beryl. Radeon Vulkan’s 65³ split pass took 21.95% less GPU time than full tiling, and Radeon’s whole-grid direct path remained faster. Across Chrome and Vulkan on both adapters, all 36 split fields matched full tiling byte for byte. [Split benchmark](development-log.md#splitting-the-boundary-for-halite-and-beryl)

The case study links the padding control to an exploded view of the split interior and slabs. The shared grid selector drives the geometry and the validated direct, tiled, and split timings on both adapters. [Interactive split comparison](development-log.md#showing-the-split-partition-and-measured-trade-offs)

The 96³ and 97³ halite–beryl sweep adds four repeats on each GPU in Vulkan and Chrome. At 97³ the split gained over tiling on Radeon Vulkan and GeForce Chrome, matching the direction of the 65³ results. All 32 split fields matched their tiled controls byte for byte. [Larger-boundary benchmark](development-log.md#comparing-the-split-at-96-and-97-voxels-per-axis)

The split case study and voxel-slice explorer now cover 96³ and 97³. Visitors can switch between both sweeps, compare direct, tiled, and split timings, and follow the selected grid into the slices and back. [Larger-grid exploration](development-log.md#exploring-the-larger-split-boundary)

The 100³ and 104³ runs measure an X slab four and eight voxels wide on both adapters in Vulkan and Chrome. The measured timings, exploded view, and cross-sections are now in the case study and explorer. [X-slab benchmark](development-log.md#measuring-the-x-slab-at-100-and-104-voxels-per-axis)

The fixed-field control moves one 16-voxel band into the direct X slab on the same 104³ field. It measures the eight- and 24-layer partitions with the same pipelines and compares both outputs against full tiling byte for byte. [Fixed-field comparison](development-log.md#moving-the-x-partition-on-a-fixed-field)

The case study shows both partitions of the 104³ field at the same scale, with timing controls and links to X = 80 and X = 96. The slice explorer switches widths at the current coordinate. [Fixed-field presentation](development-log.md#showing-both-fixed-field-x-partitions)

The fixed 104³ benchmark now measures both slab widths at the seed stage and step 120. Both stages keep the whole-grid direct and tiled controls and check each split against the full tiled output. [Growth-stage benchmark](development-log.md#measuring-the-x-slab-at-two-growth-stages)

The fixed-field case study presents all three starting stages with their own timings, repeat ranges, and archive downloads. The selected stage follows both links between the timing table and the 104³ slice explorer. [Growth-stage comparison](development-log.md#comparing-growth-stages-in-the-case-study)

The step-120 width sweep compares 8-, 24-, and 40-layer X slabs on one 104³ field, with whole-grid direct and tiled controls. Each split passed the coverage and byte equality checks. [Width sweep](development-log.md#measuring-a-40-layer-x-slab)

The case study presents all five paths in the step-120 sweep, with three partition diagrams, repeat ranges, and a dedicated download. The slice explorer switches among the three widths at the same coordinate and opens X = 64 from the 40-layer diagram. [Width sweep presentation](development-log.md#showing-the-three-width-sweep-in-the-case-study)

The lab runs all five paths on the visitor's WebGPU adapter and exports the timings and validation for the fixed step-120 field. The case study and live run link to each other. [Live width benchmark](development-log.md#reproducing-the-step-120-width-sweep-in-the-lab)

The width study compares a downloaded run with any of the four recorded adapter and runtime baselines. It checks workload, timing scopes, dispatch geometry, and field validation before calculating per-path changes. [Saved width sweep comparison](development-log.md#comparing-a-live-width-sweep-with-recorded-runs)

A three-sample WebGPU probe matched three of four GPU pass winners on the RTX 5070 Ti and two of four on Radeon in separate 11-sample references. Field preparation and scalar reference work still took about eight seconds per request on both devices. [Short calibration results](development-log.md#testing-a-short-calibration-on-the-step-120-field)

Reusing the step-120 field and scalar reference cut repeat probe time by a paired median of 89.5% on the RTX and 69.1% on Radeon. The restored starting bytes, scalar reference, and all five final outputs matched an independently rebuilt fixture in every session. [Fixture reuse results](development-log.md#reusing-the-step-120-field-and-scalar-reference)

GPU-resident restores cut repeat probe wall time by a paired median of 27.5% on the RTX and 9.9% on Radeon. The one-time upload paid for itself within the first paired probe in all eight sessions, and all restored fields and final outputs matched byte for byte. [Snapshot results](development-log.md#restoring-the-starting-field-from-gpu-memory)

Matching the snapshot's buffer usage to the growth fields resolved the Radeon byte corruption in the benchmark. The two-GPU repeat confirmed that five snapshot samples fit within the three-sample host budget on the RTX 5070 Ti. Radeon ran three snapshot samples faster than three host samples. Five snapshot samples took longer and matched the reference GPU winner in three of four sessions. [Sample-budget results on both GPUs](development-log.md#keeping-radeon-snapshot-bytes-intact)

The growth-stage comparison measured the same probes at steps 0, 120, and 240. Direct dispatch led all 12 RTX references. Taking five snapshot samples improved Radeon winner matches at the seed stage, with the same match counts at the two grown stages. [Growth-stage results](development-log.md#comparing-calibration-at-three-growth-stages)

Growing the step-240 field on the GPU cut setup from 15.49 to 1.69 s on RTX and from 15.58 to 2.55 s on Radeon, including readback and the Rust reference. Both preparations passed the field and mineral inventory checks across eight sessions. [GPU preparation results](development-log.md#growing-the-calibration-field-on-the-gpu)

Reusing the GPU-grown step-240 field, Rust reference, and snapshot was faster by the second calibration request in all eight sessions. Across three requests it saved a paired median of 3.29 s on RTX and 4.99 s on Radeon. The fixture retained 34.3 MiB of CPU cell data and a 17.2 MiB GPU snapshot. All cross-preparation output checks matched byte for byte. [Fixture reuse results](development-log.md#reusing-a-gpu-grown-field-across-calibration-requests)

### Retaining fixtures across growth stages

Keeping both step-120 and step-240 fixtures avoided four rebuilds over six alternating requests. The paired median savings were 6.54 s on RTX and 9.04 s on Radeon. Bursts avoided one rebuild and had smaller median savings. Retained fixture payload doubled, and all 960 output comparisons against fresh preparation matched byte for byte. [Stage-switching results](development-log.md#retaining-fixtures-across-growth-stages)

### Sharing one GPU snapshot across growth stages

Keeping both CPU fixtures and rewriting one GPU snapshot halved retained snapshot memory. Over six alternating requests, it saved a paired median of 6.10 s on RTX and 12.92 s on Radeon compared with keeping only the latest fixture. The paired median difference from retaining two snapshots stayed within 0.31 s for both traces and both GPUs. All 880 final output comparisons matched fresh preparation byte for byte. [Shared-snapshot results](development-log.md#sharing-one-gpu-snapshot-across-growth-stages)

### Rendering the chamber during calibration

Rendering a fixed chamber alongside calibration raised median session frame p95 from 4.9 ms to 49.8–68.6 ms on RTX and from 9.7 ms to 104.1–125.9 ms on Radeon. Radeon also spent a paired median of 1.22–2.39 s longer on the six-request traces when rendering ran. Both WebGPU devices used the same hardware adapter, and the archived calibration outputs passed all 1,040 exact comparisons. [Concurrent rendering results](development-log.md#rendering-the-chamber-during-calibration)

### Shortening calibration GPU submissions

Submitting four groups of six steps reduced frame completion p95 by a paired median of 4.1 ms on RTX and 51.05 ms on Radeon during the alternating shared-snapshot trace. Median paired trace time increased by 1.36 s on RTX and 0.39 s on Radeon. All 480 final output checks matched the original 24-step submission byte for byte. [Submission-size results](development-log.md#shortening-calibration-gpu-submissions) · [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-size)

The two-page brief presents the frame p95 and calibration time trade-off with a mobile capture and reproduction instructions. [Project brief](pattern-engine-project-brief.pdf)

### Testing two 12-step GPU submissions

Across six matched sessions per GPU, the 12-step schedule cut Radeon frame p95 by a paired median of 36.75 ms against 24 steps and extended the six-request trace by 0.26 s. On RTX it added 1.40 ms to frame p95 and 0.64 s to the trace. Against six steps, it finished calibration a paired median of 0.86 s sooner on RTX and 0.97 s sooner on Radeon. All 1,080 exact output comparisons matched the 24-step reference. [Three-schedule results](development-log.md#testing-two-12-step-gpu-submissions) · [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-sweep)

The two-page brief presents the three schedules with a phone-width capture and instructions to repeat the benchmark. [Project brief](pattern-engine-project-brief.pdf)

### Measuring slice response during calibration

Compared with 24 steps, the 12-step schedule lowered matched cached slice-response p95 by a paired median of 8.6 ms on RTX. On Radeon, six steps lowered it by 57.7 ms and added 1.76 s to the six-request trace. The 12-step schedule completed the most cached inputs on each GPU. The benchmark tracks input delivery, GPU submission, matching completion, and superseded inputs. All 1,080 exact output comparisons passed. [Slice replay results](development-log.md#measuring-slice-response-during-calibration) · [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-response)

The two-page brief presents latency beside completion counts, with a mobile capture and the command to repeat the slice playback benchmark. [Project brief](pattern-engine-project-brief.pdf)

### Comparing 12 ms and 32 ms slice inputs

At 32 ms spacing, cached completions increased from 207 to 384 of 432 on RTX and from 160 to 308 on Radeon across the three schedules. At that cadence, six-step submissions reduced matched slice-response p95 against 24 steps by a paired median of 42.8 ms on RTX and 52.8 ms on Radeon. The study reports fixture-building and cached requests separately and retains all input outcomes and 1,080 exact output checks. [Cadence results](development-log.md#comparing-12-ms-and-32-ms-slice-inputs) · [Live comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-cadence)
