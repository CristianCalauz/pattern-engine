# Pattern Engine

Pattern Engine grows halite, calcite, fluorite, and beryl in 3D. Grow them alone, grow halite with calcite and fluorite, or pair halite with beryl. A Rust CPU reference and WGSL compute kernels run in a native benchmark and a browser lab built with `wgpu`. The browser view lets you orbit the crystals, see their idealized structure, and cut through the solution to inspect dissolved material around the growing surfaces.

[**Open the live lab**](https://pattern-engine.flowingnashi4.chatgpt.site) · [Download v1.0.0](https://github.com/CristianCalauz/pattern-engine/releases/download/v1.0.0/pattern-engine-local-d525356.zip) · [Portfolio brief](docs/pattern-engine-project-brief.pdf) · [Build from source](#run-the-3d-lab-locally)

Extract the ZIP and follow `START-HERE.md` to run the compiled lab with Deno. Live growth and benchmarks use WebGPU. The gallery and recorded comparisons are available in preview mode.

![Step-120 cutaway of gold halite, blue calcite, and violet fluorite, with dissolved fluorite shown on the green slice](crystal-web/chamber-step-120-cutaway.jpg)

In paired Chrome tests on the same 104³ halite–beryl field, keeping the starting field on the GPU cut repeat probe time by **27.5% on the RTX 5070 Ti** and **9.9% on integrated Radeon**. The restored fields and all five dispatch outputs matched byte for byte in every session. [Benchmark results](docs/development-log.md#restoring-the-starting-field-from-gpu-memory)

The roadmap records the release status and completed milestones. The development log records the decisions and measurements behind them. Keep these files with the code changes they describe so the project history records how the implementation and the plan evolved. [Roadmap](docs/roadmap.md) · [Development log](docs/development-log.md)

## Run the 3D lab locally

To build the live lab from source, set up Rust’s WebAssembly target and the matching `wasm-bindgen` CLI once.

```sh
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.127
```

Build the browser package from the repository directory.

```sh
cargo build --locked --release --lib --target wasm32-unknown-unknown
wasm-bindgen --target web --out-dir crystal-web/pkg --out-name pattern_engine --no-typescript target/wasm32-unknown-unknown/release/pattern_engine.wasm
```

With Deno installed, serve the site and open [localhost on port 8080](http://127.0.0.1:8080/). A browser without WebGPU shows a captured frame from the same model.

```sh
deno run --allow-net=127.0.0.1:8080 --allow-read=crystal-web,dist serve.js
```

`crystal-web/` contains the static site. The `pkg/` directory contains generated JavaScript and WebAssembly. Serve it over HTTPS or localhost with `application/wasm` for the Wasm file.

Once the Rust target, Cargo dependencies, and matching `wasm-bindgen` CLI are installed, you can add `--offline` to the locked Cargo build. Run the Deno checks from the checkout root.

```sh
deno test --allow-read=crystal-web
```

In the **Growth chamber**, choose **Halite grid** to start a fresh 64³, 96³, 128³, or 160³ field with the current seed layout, dissolved level, and rotation. The viewport shows the active grid.

### Grow an isolated beryl prism

Select **Beryl** under **Experiment**, or open the beryl lab paused at its seed. Use **Play** to grow the prism and **Cutaway** to inspect the dissolved field. Select **Run benchmark** to compare the Rust reference with direct and tiled GPU growth, then **Download benchmark JSON** to save the validated workload. [Open isolated beryl](http://127.0.0.1:8080/?experiment=beryl#lab) · [Beryl model and validation](docs/development-log.md#validating-isolated-beryl-growth)

Run the native CPU–GPU and inventory checks from the repository root.

```sh
cargo run --locked --release --bin crystal-bench -- --beryl --check
```

### Compare halite and beryl

Select **Halite + beryl** under **Experiment**. Adjust their dissolved supplies independently and select **Compare minerals** to run one shared trial and two isolated controls. Use **Map difference** on a mineral’s card to see where its dissolved field changed, then sample a line to save and replay the comparison. With the default recipe at 64³ after 120 steps, halite gained 9.92% more solid in the shared chamber and beryl gained 2.41% less than in their respective controls. [Open the halite–beryl lab](http://127.0.0.1:8080/?experiment=halite-beryl#lab) · [Trial and GPU measurements](docs/development-log.md#comparing-halite-and-beryl-in-a-shared-chamber)

To repeat the matched trials and GPU timings from the repository root, run

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --competition
```

Run the workgroup boundary benchmark to compare the standard direct and tiled kernels, direct with the tiled workgroup shape, and both concentration caches. Each sample restores the same step-96 CPU field for its grid and grows it for 24 steps. The default grids are 63³, 64³, and 65³. The report shows GPU and wall-clock timing ranges and checks each final field and both mineral inventories. [Boundary measurements](docs/development-log.md#measuring-halite-and-beryl-around-the-workgroup-boundary)

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --boundary
```

Run the dispatch-padding control to isolate the cost of extra workgroups. It runs the same five kernels on a fixed 64³ field with both the normal and 65³ workgroup counts. Each kernel must produce byte-identical output across those two dispatches, and both fields must pass the Rust reference and inventory checks. [Fixed-field measurements](docs/development-log.md#isolating-dispatch-padding-for-halite-and-beryl)

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --dispatch-padding
```

The portfolio case study places the actual grid sizes and fixed-field dispatch side by side. Select Radeon Vulkan, Radeon Direct3D 12 with DXC, or GeForce Vulkan to inspect the recorded runs. [Interactive comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-performance) · [Native benchmark reports](crystal-web/halite-beryl-performance-data.json)

The browser comparison matches the shipped direct and tiled kernels on the same grids against the native Vulkan measurements. Use **Run boundary sweep** to benchmark the pre-grown 63³, 64³, and 65³ fields on your device. [Browser comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-browser) · [Live boundary sweep](http://127.0.0.1:8080/?experiment=halite-beryl&benchmark=boundary#benchmark)

The fixed-field Chrome control keeps the field at 64³, launches the group counts for 65³, and checks each padded result against the normal dispatch byte for byte. The case study compares its paired changes with Radeon Vulkan and Direct3D 12. [Fixed-field comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-browser-padding)

The split benchmark grows the actual 63³, 64³, and 65³ fields from step 96. It compares direct reads, full tiling, and a tiled interior with direct reads on three disjoint boundary slabs. Each path is checked against Rust, and the split field is also compared byte for byte with full tiling. The case study pairs an exploded view of the partition with GPU pass and wall-clock timings on both adapters. Pass grid edges after the flag to change the default sweep. [Interactive split comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-split) · [Recorded runs](crystal-web/halite-beryl-split-data.json)

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --direct-boundary
```

The larger-boundary study repeats the same comparison at pre-grown 96³ and 97³ in Vulkan and Chrome on both adapters. The case-study grid selector switches among the measured grids, with separate downloads for each sweep. Use `96 97` for odd native repeats and `97 96` for even repeats. [Open the 97³ comparison](http://127.0.0.1:8080/paired-profile-study.html?split-grid=97#halite-beryl-split) · [Larger-boundary results](docs/development-log.md#comparing-the-split-at-96-and-97-voxels-per-axis) · [Recorded runs](crystal-web/halite-beryl-split-96-97-data.json)

The 100³ and 104³ study compares X slabs that are four and eight voxels wide. Both grids align with the tile along Y and Z. Pass `100 104` for odd native repeats and `104 100` for even repeats. [Open the 104³ comparison](http://127.0.0.1:8080/paired-profile-study.html?split-grid=104#halite-beryl-split) · [Explore the 104³ slices](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=104#workgroups) · [Recorded runs](crystal-web/halite-beryl-split-100-104-data.json)

The fixed-field control compares eight and 24 direct X layers on the same 104³ chamber. Select **Seed**, **Step 96**, or **Step 120** to see the corresponding timings, per-repeat ranges, and archive. Each diagram links to the first direct X layer and carries the selected stage through the slice explorer. [Interactive stage comparison](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-fixed-x-slab) · [Open step 120](http://127.0.0.1:8080/paired-profile-study.html?x-slab-step=120#halite-beryl-fixed-x-slab)

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --fixed-x-slab
```

Add `--start-step=0` for the seed field or `--start-step=120` for the later field. The default is step 96. Each run restores the same starting voxels before every sample and checks both split outputs byte for byte against full tiling. [Growth-stage results](docs/development-log.md#measuring-the-x-slab-at-two-growth-stages) · [Seed runs](crystal-web/halite-beryl-fixed-x-slab-step-0-data.json) · [Step-96 runs](crystal-web/halite-beryl-fixed-x-slab-data.json) · [Step-120 runs](crystal-web/halite-beryl-fixed-x-slab-step-120-data.json)

The width sweep times the 8-, 24-, and 40-layer splits on the same 104³ field at step 120. It includes whole-grid direct and full tiled controls and validates all three split outputs. Open **Split sample ranges** to compare each repeat in Vulkan and Chrome. The slice explorer can switch among the three widths at a fixed coordinate. [Interactive width sweep](http://127.0.0.1:8080/paired-profile-study.html#halite-beryl-x-slab-widths) · [Inspect X = 64](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=104&workgroup-x-slab=40#workgroups) · [Recorded runs](crystal-web/halite-beryl-fixed-x-slab-widths-data.json)

Choose **Run five paths** in the lab to repeat the step-120 width sweep on your WebGPU adapter. The lab shows wall time and GPU pass medians and ranges for 11 samples per path. GPU pass timings appear when the adapter exposes timestamps. **Download result JSON** saves the reported adapter label, workload, timing scopes, and validation for all five paths. [Live width benchmark](http://127.0.0.1:8080/?experiment=halite-beryl#x-slab-benchmark)

Back in the width study, choose **Load result JSON** under **Compare your run**. Pick a Radeon or RTX 5070 Ti baseline recorded in Chrome or Vulkan. The table shows the five paths against the median of four recorded repeats and calculates signed changes from the unrounded times. Reports without GPU timestamps can still be compared by wall clock. [Compare your run](http://127.0.0.1:8080/paired-profile-study.html#x-slab-comparison)

```sh
cargo run --locked --release --bin crystal-bench -- --halite-beryl --fixed-x-slab-widths --start-step=120
```

### Try the portfolio walkthrough

1. Select **Follow the walkthrough**, then **Explore the shared chamber**. The guide opens at the seeds with the fluorite cutaway selected. Use **Play** and move **Slice height** to see the minerals and dissolved field change. [Portfolio walkthrough](http://127.0.0.1:8080/#walkthrough)
2. Under the viewport, try **Standard** and either fast mode in **Chamber playback**. Compare the completed **Steps/s** while the chamber grows. You can jump back to the viewport with **Try faster playback** and keep the current field. [Guided playback](http://127.0.0.1:8080/?experiment=chamber&walkthrough=1#view)
3. Follow **Compare playback modes** for archived growth and slice timings on both GPUs. **Compare cutaway sizes** leads to the matched-input study and its downloads. [Live playback study](http://127.0.0.1:8080/paired-profile-study.html#chamber-playback-study) · [Cutaway size study](http://127.0.0.1:8080/paired-profile-study.html#chamber-playback-sizes)
4. Choose **Compare GPU performance** in the walkthrough or growth gallery. The summary links to the guided 64³ profile benchmark and the 160³ batch replay. [Performance summary](http://127.0.0.1:8080/paired-profile-study.html#performance)

In preview mode, the guide shows the step-120 captured cutaway and links to the recorded stages and playback charts. The separate Halite scheduling comparison still offers a paired replay and request timeline from the case study. [Growth gallery](http://127.0.0.1:8080/paired-profile-study.html#chamber-progression) · [Guided Halite replay](http://127.0.0.1:8080/?replay=halite-batches#batch-replay)

Below the solver benchmark, **Inspect a GPU workgroup** shows the interior and six faces staged by the tiled kernel. Select **65³** and **Far corner** to see one lane write an update after the group stages 544 samples. The explorer compares modeled voxel requests before caching and works without WebGPU. [Workgroup explorer](http://127.0.0.1:8080/#workgroups)

Select **Split dispatch** to slice the aligned tiled interior and the three direct boundary slabs along X, Y, or Z. At 97³, **Show outer layer** moves from the last tiled slice to the first direct layer. The table compares full tiling and the split by workgroups, lanes, and modeled loads per step. **Compare halite–beryl timings** opens the case study at the same grid when that grid has archived results. [Explore the split at 97³](http://127.0.0.1:8080/?workgroups=split&workgroup-grid=97#workgroups) · [Three-mineral GPU timings](http://127.0.0.1:8080/paired-profile-study.html#direct-boundary)

### Verify the local walkthrough

After generating the browser package, run the check with the path to your Chrome or Microsoft Edge executable.

```sh
deno run --allow-net=127.0.0.1 --allow-read=target,crystal-web,dist --allow-write=target --allow-run="/path/to/chrome" verify-portfolio.js "/path/to/chrome"
```

The check starts its own loopback server on an available port and uses a temporary browser profile. It follows the walkthrough at 320 px with WebGPU disabled, switches the gallery to the seed stage, and opens the charts, performance summary, and archived replays. It checks browser downloads, the Wasm response, the 2D prototype redirect, and the bytes of each linked JSON archive. Append `--live` to verify **Fast · direct** growth, the guided profile restore and fingerprint comparison, and both live batch captures against their archived settings.

With `--live`, add `--expect-adapter=NAME` to check that WebGPU reports a hardware adapter whose name, vendor, or architecture contains `NAME`. On Windows, pair it with `--adapter-luid=HIGH,LOW` to select a specific DXGI adapter. Use the current adapter ID for your machine.

## Paired-profile performance case study

The performance summary explains the measured compute savings from sharing voxel reads and the latency and throughput trade-off in Adaptive playback. Each result links to the detailed data and steps to repeat it in the lab. [Performance summary](http://127.0.0.1:8080/paired-profile-study.html#performance)

Follow **Reproduce the benchmark** and select **Restore and benchmark**. The lab loads the archived GeForce recipe, restores the 64³ halite field to step 96, and measures the separate and fused profile passes. The results show the local timings, scalar validation, and whether the sampled voxel bytes match the saved run. [Guided 64³ benchmark](http://127.0.0.1:8080/?replay=halite-profiles#profile-replay)

The case study compares separate and fused GPU passes on a GeForce RTX 5070 Ti and integrated Radeon graphics. It covers 33³, 64³, 65³, and 96³ halite fields, a 32 × 2 tile boundary analysis, and voxel differences across adapters. Download the timing reports, readback samples, and empty and copy-only controls or restore an individual recipe in the lab. The charts and downloads work on browsers without WebGPU. [Open the local case study](http://127.0.0.1:8080/paired-profile-study.html) · [GeForce measurements](docs/development-log.md#measuring-matched-fields-for-the-portfolio-case-study) · [Radeon measurements](docs/development-log.md#repeating-the-study-on-integrated-radeon-graphics) · [Readback breakdown](docs/development-log.md#timing-the-queue-and-packed-readback) · [Completion controls](docs/development-log.md#measuring-empty-and-copy-only-submissions)

The shared chamber study shows how halite, calcite, and fluorite share voxel capacity, how their solid gains change in matched trials, and how the WGSL face exchange timed on two native backends. Open the chamber directly from the study to inspect the scene, run the 120-step trials, or benchmark the shipped kernels. [Shared chamber study](http://127.0.0.1:8080/paired-profile-study.html#shared-chamber) · [Native reports](crystal-web/shared-chamber-study-data.json)

The growth gallery shows steps 0, 24, 64, and 120 from one 64³ simulation. Each step pairs a surface image with the central fluorite cutaway and lists how much solid each mineral gained. The gallery works without WebGPU. [Growth gallery](http://127.0.0.1:8080/paired-profile-study.html#chamber-progression) · [Capture recipe](crystal-web/chamber-progression-data.json)

Build the browser package before reproducing the gallery. The recorder serves the package on a temporary local port and opens a disposable Chrome session. On Windows, append `--adapter-luid=HIGH,LOW` to select a specific GPU.

```sh
deno run --allow-net=127.0.0.1 --allow-read=target,crystal-web/pkg --allow-write=target --allow-run="/path/to/chrome" capture-chamber-progression.js "/path/to/chrome" target/chamber-progression
```

The growth boundary study compares the direct and tiled three-mineral kernels at 63³, 64³, and 65³ on the GeForce and integrated Radeon. Switch adapters to see validated GPU pass times and compare them with the modeled tile loads. The archived plots work without WebGPU. [Growth boundary study](http://127.0.0.1:8080/paired-profile-study.html#growth-boundary) · [Benchmark reports](crystal-web/growth-boundary-data.json)

**Run the boundary sweep on this device** opens the lab with the three-mineral chamber, the pre-grown field, and the tile-boundary grid set selected. Choose **Run boundary sweep** to measure the three sizes and show the modeled tiled loads beside each chart. The chart opens in **GPU pass** when timestamps are available. [Live boundary benchmark](http://127.0.0.1:8080/?benchmark=boundary#benchmark)

To repeat the archived measurement protocol, build the browser package and keep the local server running. Run each repeat in turn with `1`, `2`, and `3` to rotate the starting grid. The runner opens a fresh Chrome instance with detailed GPU timestamps and prints a JSON report for that repeat. On Windows, append `--adapter-luid=HIGH,LOW` to select a specific adapter. Use its name as the report label.

```sh
deno run --allow-net=127.0.0.1 --allow-read=target --allow-write=target --allow-run="/path/to/chrome" benchmark-growth-boundary.js "/path/to/chrome" "Adapter name" 1
```

Append `--halite-beryl` to repeat the two-mineral browser sweep. This mode uses the same rotated grid order and records both GPU pass and wall-clock timings. [Recorded halite–beryl browser reports](crystal-web/halite-beryl-browser-data.json)

Append `--halite-beryl-padding` to run the fixed-field control. Run repeats `1`, `2`, and `3` separately for each adapter. The report checks the dispatch geometry, the 24-step result against Rust, and byte equality between the normal and padded results. [Recorded Chrome padding reports](crystal-web/halite-beryl-browser-padding-data.json)

Append `--halite-beryl-split` to time all three dispatch paths on the two-mineral field. Repeats `1`, `2`, and `3` rotate the 63³, 64³, and 65³ grids and record coverage, field comparison, and both timing scopes. [Recorded native and Chrome split reports](crystal-web/halite-beryl-split-data.json)

Add `--split-grid=96 --split-grid=97` to the halite–beryl split command for the larger study. Run repeats `1` through `4` separately on each adapter. Odd repeats start at 96³ and even repeats at 97³.

Use `--split-grid=100 --split-grid=104` for the X-slab study, also with four repeats per adapter. Odd repeats start at 100³ and even repeats start at 104³.

Use `--halite-beryl-x-slab` as the mode flag for the fixed 104³ comparison. Add `--start-step=0` or `--start-step=120` for the growth-stage study. Run repeats `1` through `4` separately for each stage and adapter. Each repeat reports both slab widths and the whole-grid direct and tiled controls.

Use `--halite-beryl-x-slab-widths --start-step=120` for the three-width sweep. Run repeats `1` through `4` on each adapter.

Use `--halite-beryl-x-slab-calibration` to compare a three-sample probe with a separate 11-sample reference on the same fixed step-120 recipe. Run repeats `1` through `4` on each adapter. Odd repeats run the probe first and even repeats run the reference first. The report records the duration of each entire request and breaks out field preparation, scalar reference, sampling, and validation. [Calibration results](docs/development-log.md#testing-a-short-calibration-on-the-step-120-field) · [Raw Chrome reports](crystal-web/halite-beryl-x-slab-calibration-data.json)

Use `--halite-beryl-x-slab-reuse` to time one-time preparation, then compare cached and rebuilt three-sample probes with warm pipelines. Run repeats `1` through `4` on each adapter. Odd repeats rebuild first and even repeats reuse first. A separate proof checks the GPU-restored field, the scalar reference, and the results of all five paths byte for byte. [Fixture reuse results](docs/development-log.md#reusing-the-step-120-field-and-scalar-reference) · [Raw Chrome reports](crystal-web/halite-beryl-x-slab-reuse-data.json)

Use `--halite-beryl-x-slab-snapshot` to compare repeated host uploads with GPU-to-GPU restores from a resident snapshot of the same field. Run repeats `1` through `4` on each adapter. The runner alternates restore order, times the one-time upload, and verifies the restored field and all five dispatch outputs byte for byte. [Case study](http://127.0.0.1:8080/paired-profile-study.html#x-slab-optimization) · [Raw Chrome reports](crystal-web/halite-beryl-x-slab-snapshot-data.json)

After rebuilding the browser package, add `--compare-sample-budgets` to that command to compare the three-sample host probe, three- and five-sample snapshot probes, and a separate 11-sample host reference. Run repeats `1` through `4` on each adapter to balance the order. The report keeps fixture and snapshot setup separate from the warm-pipeline request times. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-sample-budget) · [Raw reports](crystal-web/halite-beryl-x-slab-snapshot-storage-data.json)

With `--compare-sample-budgets`, use `--start-step=0`, `--start-step=120`, or `--start-step=240` to compare growth stages. The default is step 120. Each request validates the outputs against a Rust reference prepared from that same starting field. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-growth-stages) · [Raw reports](crystal-web/halite-beryl-x-slab-growth-stages-data.json)

Use `--halite-beryl-x-slab-field-preparation` as the mode to compare Rust-grown and GPU-grown step-240 fields. Run repeats `1` through `4` on each adapter. Both paths include the 24-step Rust reference, and GPU setup includes reading the grown field back. Each preparation is then tested with a three-sample snapshot probe and its own 11-sample host reference. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-field-preparation) · [Raw reports](crystal-web/halite-beryl-x-slab-field-preparation-data.json)

Use `--halite-beryl-x-slab-gpu-reuse` to compare three repeated probes that share one GPU-grown step-240 fixture with three probes that rebuild it each time. Run repeats `1` through `4` on each adapter. The report includes setup, snapshot upload, and each probe's wall time, plus the retained field, reference, and snapshot sizes. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-gpu-reuse) · [Raw reports](crystal-web/halite-beryl-x-slab-gpu-fixture-reuse-data.json)

Use `--halite-beryl-x-slab-stage-reuse` to compare keeping the most recent fixture with keeping both when three-sample probes switch between steps 120 and 240. Run repeats `1` through `4` on each adapter. Each repeat starts with an empty cache for each policy and replays six alternating requests and six requests in pairs at the same stage. The report records hits, retained bytes, and full request times. Exact comparisons against fresh preparations run outside the timers. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-stage-reuse) · [Raw reports](crystal-web/halite-beryl-x-slab-stage-reuse-data.json)

After rebuilding the browser package, use `--halite-beryl-x-slab-snapshot-limit` to add a policy that keeps both CPU fixtures and rewrites one GPU snapshot. Run repeats `1` through `4` on each adapter. Each policy runs the same alternating and burst traces from an empty cache. The report distinguishes fixture preparation from snapshot upload and checks each uploaded stage against fresh preparation outside the timers. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-snapshot-limit) · [Raw reports](crystal-web/halite-beryl-x-slab-snapshot-limit-data.json)

Use `--halite-beryl-x-slab-render-overlap` to run the shared-snapshot and two-snapshot traces with and without chamber rendering. Run repeats `1` through `4` on each adapter. The renderer draws a fixed 720 × 504 cutaway on a second WebGPU device on the same adapter. The report records full request times, frame completion times, and render-only controls. Exact output checks run outside the timed windows. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-render-overlap) · [Raw reports](crystal-web/halite-beryl-x-slab-render-overlap-data.json)

After rebuilding the browser package, use `--halite-beryl-x-slab-submission-size` to compare one 24-step submission with four six-step submissions during the same alternating shared-snapshot trace. Run repeats `1` through `4` on each adapter. Each short submission completes before the next one is queued. The report keeps all 24 steps per sample and records frame completion, request time, and exact output parity with the original submission. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-size) · [Raw reports](crystal-web/halite-beryl-x-slab-submission-size-data.json)

Add `--include-12-step-submissions` to the submission-size benchmark to compare all three schedules in each session. Run repeats `1` through `6` on each adapter to cover all orders and balance starting stages. The 12-step schedule waits once between its two submissions. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-submission-sweep) · [Raw reports](crystal-web/halite-beryl-x-slab-submission-sweep-data.json)

Use `--halite-beryl-x-slab-slice-response` to replay the same 12 slice inputs during each calibration request and in two render-only controls. Run repeats `1` through `6` on each adapter. Reports retain each planned input, browser delivery time, the first matching frame’s submission and completion times, and the exact calibration output checks. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-response) · [Raw reports](crystal-web/halite-beryl-x-slab-slice-response-data.json)

Use `--halite-beryl-x-slab-slice-cadence` to run the same slice sequence with 12 ms and 32 ms spacing. Run repeats `1` through `6` on each adapter. Each cadence gets one fixture-building request and two cached requests per submission schedule. The two cached requests start at different growth stages. Render-only controls replay both cadences before and after calibration. [Case-study comparison](https://pattern-engine.flowingnashi4.chatgpt.site/paired-profile-study.html#x-slab-slice-cadence) · [Raw reports](crystal-web/halite-beryl-x-slab-slice-cadence-data.json)

Append `--pipeline-preparation` to run each model twice on a pre-grown 65³ field. The first request creates and validates its tiled pipeline. The repeat uses the cached pipeline. Each JSON report records host preparation and GPU execution independently. Use repeats `1`, `2`, and `3` to rotate the model order across fresh Chrome sessions. [Browser pipeline results](http://127.0.0.1:8080/paired-profile-study.html#browser-pipeline-preparation) · [Raw reports](crystal-web/browser-pipeline-preparation-data.json)

Append `--split` to compare direct, fully tiled, and split chamber growth in Chrome. The runner checks split coverage and compares all paths with the CPU on pre-grown fields. Repeats rotate 63³, 64³, and 65³ and also report 12³ and 68³ controls. [WebGPU split study](http://127.0.0.1:8080/paired-profile-study.html#browser-split) · [Raw reports](crystal-web/browser-split-data.json)

Use `--split-sweep` to compare those paths across 15 grids around the 48³, 64³, and 80³ tile boundaries. Repeats rotate both the boundary families and the order within each family. The case study shows paired GPU time changes alongside modeled loads and workgroup counts for each grid. [Split sweep](http://127.0.0.1:8080/paired-profile-study.html#split-sweep) · [Raw sweep reports](crystal-web/browser-split-sweep-data.json)

Use `--dispatch-calibration` to test how well a three-sample probe at 65³ predicts the fastest GPU path on nine new sizes. The same run tests whether adding an aligned 64³ probe helps. Each report contains the predictions, the held-out GPU timings, and host calibration time. [Dispatch calibration study](http://127.0.0.1:8080/paired-profile-study.html#dispatch-calibration) · [Raw reports](crystal-web/dispatch-calibration-data.json)

Use `--size-calibration` to compare the 65³-only rule with a rule that also probes 33³. The two-probe rule chooses the nearer probe by grid edge and uses 65³ for a tie. Each session makes its choices before measuring nine sizes outside the earlier studies. [Size calibration study](http://127.0.0.1:8080/paired-profile-study.html#size-calibration) · [Raw reports](crystal-web/size-calibration-data.json)

Use `--margin-calibration` to repeat the two probes on a fresh set of held-out grids and compare a third rule. It switches below 49³ only when the 33³ winner has a GPU median at least 5% shorter than the 65³ choice on the same 33³ probe. [Margin calibration study](http://127.0.0.1:8080/paired-profile-study.html#margin-calibration) · [Raw reports](crystal-web/margin-calibration-data.json)

Use `--calibration-setup` to time the phases of three requests in a fresh session. The first uses 65³ and creates the optional pipelines. The next runs 33³ and the last repeats 65³, both with the same cached pipelines. Run repeats `1`, `2`, and `3` separately for each adapter. [Calibration phase timings](http://127.0.0.1:8080/paired-profile-study.html#calibration-setup) · [Raw reports](crystal-web/calibration-setup-data.json)

Use `--calibration-fixture` to compare scalar and GPU preparation at 65³ and 33³ with cached pipelines. Run repeats `1` through `4` separately for each adapter. The order of the two preparations alternates, and each session scores both sets of picks on the same six held-out fields. [Paired preparation results](http://127.0.0.1:8080/paired-profile-study.html#calibration-fixture) · [Raw reports](crystal-web/calibration-fixture-data.json)

Use `--calibration-order` to repeat paired 33³ probes with identical starting bytes, one or four warm-up rounds, and a drained queue with or without 96 preceding GPU growth steps. Repeats `1` through `4` rotate the conditions on each adapter. [Probe-order results](http://127.0.0.1:8080/paired-profile-study.html#calibration-order) · [Raw timings and fingerprint](crystal-web/calibration-order-data.json)

Use `--calibration-samples` to compare three and eleven timed samples in the 33³ probe with a shared 65³ baseline. Repeats `1` through `6` balance request order and rotate the held-out grids on each adapter. [Sample-count results](http://127.0.0.1:8080/paired-profile-study.html#calibration-samples) · [Raw timings and predictions](crystal-web/calibration-samples-data.json)

Use `--calibration-confirmation` to compare the fixed three- and eleven-sample rules with a second three-sample pass triggered by a 5% lead. That pass reuses the prepared field and scalar reference. Repeats `1` through `6` use the same paired order and held-out grids as the sample-count study. [Confirmation study](http://127.0.0.1:8080/paired-profile-study.html#calibration-confirmation) · [Raw timings and predictions](crystal-web/calibration-confirmation-data.json)

Use `--calibration-target` to run a short probe at each selected grid and compare it with transferred choices. Repeats `1` through `4` rotate the grids and follow them with fresh eleven-sample reference requests. [Target-grid study](http://127.0.0.1:8080/paired-profile-study.html#calibration-target) · [Raw probes and reference timings](crystal-web/calibration-target-data.json)

Use `--calibration-snapshot` to compare the target-grid probe with a GPU snapshot of the same field. It alternates the request order across repeats `1` through `4` and checks the source fingerprint after timing. [Snapshot study](http://127.0.0.1:8080/paired-profile-study.html#calibration-snapshot) · [Raw paired reports](crystal-web/calibration-snapshot-data.json)

Use `--calibration-playback` to compare a dispatch pick made at the seed stage with picks made as the GPU-grown chamber develops. Repeats `1` through `3` rotate the three grids and pause the live field at steps `0`, `25`, `96`, and `241`. [Playback calibration study](http://127.0.0.1:8080/paired-profile-study.html#calibration-playback) · [Raw checkpoint timings](crystal-web/calibration-playback-data.json)

Use `--calibration-end-to-end` to grow the same 241-step chamber with direct, seed-only, and per-pause dispatch choices. Repeats `1` through `6` balance all policy orders and check final fields against direct playback. [End-to-end study](http://127.0.0.1:8080/paired-profile-study.html#calibration-end-to-end) · [Raw timings and field checks](crystal-web/calibration-end-to-end-data.json)

Use `--calibration-reuse` to compare 40 matched resets at 48³ and 63³ with direct dispatch and one cached seed pick. Repeats `1` through `4` balance grid and policy order. The cumulative timings include the one-time probe, reset, and completed growth costs. [Dispatch reuse study](http://127.0.0.1:8080/paired-profile-study.html#calibration-reuse) · [Raw reset timings and field checks](crystal-web/calibration-reuse-data.json)

Use `--calibration-recipe-reuse` to try the cached pick on four 63³ recipes that vary rotation and dissolved supply. Each repeat runs 40 matched resets, and repeats `1` through `4` balance recipe position and policy order. [Recipe reuse study](http://127.0.0.1:8080/paired-profile-study.html#calibration-recipe-reuse) · [Raw recipe timings and field checks](crystal-web/calibration-recipe-reuse-data.json)

The live dispatch runner compares direct and tiled growth through the lab’s WebGPU renderer in a 63³ cutaway. Run repeats `1` through `4` to alternate dispatch order in fresh Chrome sessions. Both paths replay the same 72 slice requests, and each final field is checked against direct growth at its ending step. [Rendered dispatch study](http://127.0.0.1:8080/paired-profile-study.html#live-dispatch) · [Raw frame traces](crystal-web/live-dispatch-data.json)

```sh
deno run --allow-net=127.0.0.1 --allow-read=target --allow-write=target --allow-run="/path/to/chrome" benchmark-live-dispatch.js "/path/to/chrome" "Adapter name" 1
```

Append `--sweep` for a fixed 120 Hz replay with 40, 24, and 0 ms minimum growth gaps at 720 × 504. A fourth condition repeats the 0 ms gap at 1080 × 756. Repeats `1` through `4` balance both condition and dispatch order. The report includes completed growth, submitted frame timings, and the render ticks that were busy or missed. [Cadence and framebuffer study](http://127.0.0.1:8080/paired-profile-study.html#live-dispatch-sweep) · [Raw sweep traces](crystal-web/live-dispatch-sweep-data.json)

In the three-mineral lab, choose **Fast · direct** or **Fast · tiled** under **Chamber playback** to grow at every available animation frame. Both modes advance two steps at a time and wait for the previous frame to complete. The tiled pipeline is prepared on its first selection. The playback meter counts completed steps and batches. [Open the chamber](http://127.0.0.1:8080/?experiment=chamber#lab) · [Live playback comparison](http://127.0.0.1:8080/paired-profile-study.html#chamber-playback-study)

Use the live runner with repeats `1` through `6` to replay the same slice sequence in all three modes through the lab controls. The runner uses a 63³ field, a 720 × 504 cutaway, and Chrome’s animation callbacks. It records the callback rate and checks each final field against direct replay.

```sh
deno run --allow-net=127.0.0.1 --allow-read=target --allow-write=target --allow-run="/path/to/chrome" benchmark-chamber-playback.js "/path/to/chrome" "Adapter name" 1
```

Append `--size-sweep` and use repeats `1` through `4` to compare both fast modes at 720 × 504 and 960 × 672. The report preserves which slice requests each frame completes. The case study matches those requests by index and computes p95 on the shared completions. [Live cutaway size comparison](http://127.0.0.1:8080/paired-profile-study.html#chamber-playback-sizes) · [Raw size traces](crystal-web/chamber-playback-sizes-data.json)

The chamber pass runner measures growth and rendering separately with WebGPU timestamps. It runs the same 72 slices and two-step growth batches at both framebuffer sizes, from step 96 to step 240, and checks every final field against direct growth. Use repeats `1` through `4` to balance condition order. The runner uses a temporary local server and Chrome’s detailed timestamps. On Windows, append `--adapter-luid=HIGH,LOW` to select an adapter. [GPU pass comparison](http://127.0.0.1:8080/paired-profile-study.html#chamber-pass-timing) · [Raw pass timings](crystal-web/chamber-pass-timing-data.json)

```sh
deno run --allow-net=127.0.0.1 --allow-read=target,crystal-web/pkg --allow-write=target --allow-run="/path/to/chrome" benchmark-chamber-passes.js "/path/to/chrome" "Adapter name" 1
```

Append `--empty-space` to compare the original cutaway against an 8 × 8 × 8 occupied-block map. The two offscreen draws share the field and slice for each frame. The report separates map construction, drawing, and total GPU time, and compares the RGBA bytes. [Empty-space experiment](http://127.0.0.1:8080/paired-profile-study.html#empty-space-comparison) · [Frame timings and pixel checks](crystal-web/empty-space-benchmark-data.json)

Use `--empty-space-reuse` to hold the step-240 field and build the map on the first redraw of each sequence. The report pairs 72 slice or orbit redraws at both sizes. It also checks that zero-step redraws reuse the map and that growth and resets rebuild it. [Paused redraw comparison](http://127.0.0.1:8080/paired-profile-study.html#empty-space-reuse) · [Redraw timings and cache checks](crystal-web/empty-space-reuse-data.json)

Use `--empty-space-stages` with repeats `1` through `6` to compare fresh and reused maps on the same fields at steps 0, 96, and 240. Each stage draws four fixed views at 960 × 672 and balances which pair goes first and where the original draw sits in each pair. [Fixed-field comparison](http://127.0.0.1:8080/paired-profile-study.html#empty-space-stages) · [Raw timing pairs](crystal-web/empty-space-stages-data.json)

Use `--empty-space-early` with repeats `1` through `4` to sample eight checkpoints and eight views at 960 × 672. With the local server running, append `--empty-space-window=72` to the **chamber playback** command above and use repeats `1` through `6` to replay the live cutaway with and without skipping through step 72. Both runs use Fast direct, the same starting field, and the same slice schedule. Add `--empty-space-warm` to draw 32 original frames of growth and reset to the seeds before each timed run. [Early checkpoint sweep](http://127.0.0.1:8080/paired-profile-study.html#empty-space-early) · [Live window](http://127.0.0.1:8080/paired-profile-study.html#empty-space-live)

Append `--empty-space-120` to the **live dispatch** command to repeat the early window on a 120 Hz schedule. Use repeats `1` through `6` for that replay and the first-cutaway command below. The startup runner launches a separate Chrome profile for each renderer and times navigation through completion of the first seed cutaway. On Windows, both commands accept `--adapter-luid=HIGH,LOW`. [120 Hz replay and startup](http://127.0.0.1:8080/paired-profile-study.html#empty-space-fixed) · [Raw replay and startup timings](crystal-web/empty-space-fixed-data.json)

```sh
deno run --allow-net=127.0.0.1 --allow-read=target,crystal-web/pkg --allow-write=target --allow-run="/path/to/chrome" benchmark-empty-space-startup.js "/path/to/chrome" "Adapter name" 1
```

Append `--view-reads` to the **chamber pass** command to profile nearest-voxel caching and clamped corner reuse. Append `--view-reads=nearest` to the **live dispatch** and **first-cutaway** commands to compare the nearest cache through a 120 Hz slice replay and startup in fresh Chrome profiles. Use repeats `1` through `4`. Each startup creates one ray-march pipeline for the selected shader. [Offscreen field reads](http://127.0.0.1:8080/paired-profile-study.html#view-reads) · [Startup and slice replay](http://127.0.0.1:8080/paired-profile-study.html#view-reads-live)

Use `--view-reads=indexed` with the **chamber pass** command and repeats `1` through `4` to compare branch-free trilinear corner addresses against the original at the seeds, step 96, and step 240. Each variant pair shares its field and view, and the report records GPU draw times and RGBA parity. [Shared-offset timing archive](crystal-web/view-reads-indexed-data.json)

Use `--camera-basis` with the **chamber pass** command and repeats `1` through `4` to compare Rust camera setup with the original fragment shader. The report includes paired GPU draw timings, the number of pixels that differ, and the largest difference in any 8-bit channel. [Camera setup comparison](http://127.0.0.1:8080/paired-profile-study.html#camera-basis) · [Camera timing archive](crystal-web/camera-basis-data.json)

Use `--vertex-camera` with the same command to move camera setup to the fullscreen triangle’s vertices and pass the basis to fragments with flat interpolation. The camera chart lets you select either variant and its matched original draws. [Vertex camera archive](crystal-web/vertex-camera-data.json)

Use `--ray-march` with repeat `1` to capture exact coarse sample counts for the same eleven views at the seeds, step 96, and step 240. The locally served heatmaps compare any grown stage with the seeds on a shared scale. Point at a pixel for its count. [Ray-march heatmaps](http://127.0.0.1:8080/paired-profile-study.html#ray-march)

Use `--trilinear-samples` with the **chamber pass** command to capture the coarse count and four trilinear counters in one packed word per pixel. The heatmaps let you choose a sample type and show the frame totals beside the original GPU draw times for the same view and field. [Trilinear and coarse count archive](crystal-web/trilinear-samples-data.json)

Use `--shading-footprint` to capture per-pixel distinct corner counts and modeled corner requests at shaded hits. Use `--shading-corners` with repeats `1` through `4` to measure the shader variant that shares the center corners with its six offset samples. [Shading comparison](http://127.0.0.1:8080/paired-profile-study.html#shading-corners) · [Footprint totals and timings](crystal-web/shading-corners-data.json)

Use `--shading-corners=fixed` with repeats `1` through `4` to measure loop-based and fixed-index sharing in the same Chrome sessions. The runner alternates the variant order and pairs each variant with original draws of the same views and fields. [Matched timing pairs](crystal-web/shading-corners-fixed-data.json)

Use `--refinement-footprint` to count successive samples that stay in the same interpolation cell and check exact refined hits. Use `--refinement-cache` with repeats `1` through `4` to time reuse of those corners against the original renderer. [Hit-refinement comparison](http://127.0.0.1:8080/paired-profile-study.html#refinement-cache) · [Reuse counts and timings](crystal-web/refinement-cache-data.json)

Append `--view-reads=refinement-cache` to the **live dispatch** and **first-cutaway** commands, with repeats `1` through `4`. The replay measures completed growth and matched slice responses at 120 Hz. The startup runner compares first-cutaway times and verifies the image bytes. [Refinement startup and replay](http://127.0.0.1:8080/paired-profile-study.html#refinement-cache-live)

Add `--start-step=240` to the refinement-cache **live dispatch** command to begin playback from the mature field. After warm-up, the runner grows both fields back to the same checkpoint before timing the slice replay. [Step-240 replay](http://127.0.0.1:8080/paired-profile-study.html#refinement-cache-mature)

Use `--original-order-control` on the **live dispatch** command with repeats `1` through `4` to time two original-renderer runs from step 240. The control keeps the same warm-up, 120 Hz render schedule, and slice requests as the cache comparison. [Run-order control](http://127.0.0.1:8080/paired-profile-study.html#refinement-order-control)

Use `--refinement-campaign` with repeats `1` through `4` to collect one control and one cache comparison per block, with one fresh Chrome profile for each pair. The four repeats balance both pair order and cache position. [Interleaved refinement replay](http://127.0.0.1:8080/paired-profile-study.html#refinement-campaign)

Use `--refinement-campaign-isolated` on the same live dispatch command and repeat range to launch a fresh Chrome process and profile for every measured run. Each of the four blocks starts four processes and uses the same step-240 field, warm-up, and request schedule. [Separate-process refinement replay](http://127.0.0.1:8080/paired-profile-study.html#refinement-isolated)

Use `--refinement-campaign-processes` on the live dispatch command and run repeats in the order `1, 3, 2, 4`. Each repeat captures the shared and separate process setups consecutively. This sequence alternates which setup runs first and balances that order against the cache position and pair order. The slice comparison uses requests completed by all eight runs in each repeat. [Chrome process comparison](http://127.0.0.1:8080/paired-profile-study.html#refinement-processes)

Select the three-mineral chamber and choose **Split dispatch** under **Benchmark paths** to run the three GPU paths in the lab. This mode starts at step 96 and times eleven samples per path. The bench shows the tiled and boundary pipeline preparation, the number of boundary voxels, and whether the split field matched full tiling byte for byte. [Open the live split benchmark](http://127.0.0.1:8080/?benchmark=split#benchmark)

The native dispatch-padding control keeps the 64³ field fixed and launches the workgroup counts for 65³. Each extra group covers only out-of-bounds coordinates. Direct lanes return before reading the field. Tiled lanes still stage their clamped reads and meet at the barrier before returning. Each padded output must match the normal output byte for byte, and both must pass the scalar and inventory checks. Set `WGPU_BACKEND` to `vulkan` or `dx12`. The Direct3D 12 reports used `WGPU_DX12_COMPILER=Dxc` with `dxcompiler.dll` available on the path. [Native control results](http://127.0.0.1:8080/paired-profile-study.html#dispatch-padding) · [Native reports](crystal-web/dispatch-padding-data.json)

```sh
cargo run --locked --release --bin crystal-bench -- --chamber --dispatch-padding
```

The direct-boundary benchmark compares full direct, full tiled, and split dispatches on the same pre-grown three-mineral field. The split path tiles the aligned interior and uses one direct dispatch for three disjoint boundary slabs. It swaps the source and destination buffers after both dispatches. Each grid runs one warm-up and 11 timed samples per path. The default grid order is 63³, 64³, and 65³. Pass explicit grid edges to change the order. Switch adapters in the case study to compare both sets of native timings. [Direct-boundary results](http://127.0.0.1:8080/paired-profile-study.html#direct-boundary) · [GeForce reports](crystal-web/direct-boundary-data.json) · [Radeon reports](crystal-web/direct-boundary-radeon-data.json)

```sh
cargo run --locked --release --bin crystal-bench -- --chamber --direct-boundary
```

For native benchmarks on a specific GPU, set `WGPU_ADAPTER_NAME` to a unique part of its name, such as `AMD Radeon(TM) Graphics`, and set `WGPU_BACKEND` to `vulkan` or `dx12`. The name match is case-insensitive. The Radeon Direct3D 12 runs used `WGPU_DX12_COMPILER=Dxc`.

The Radeon compiler study runs the same direct-boundary benchmark on Direct3D 12 with `WGPU_DX12_COMPILER` set to `Fxc` and `Dxc`. Keep the adapter and grid order fixed within each pair. Pass several grid sequences in one invocation to reuse its compiled pipelines. Pipeline creation happens before the timed samples. [Radeon compiler study](http://127.0.0.1:8080/paired-profile-study.html#radeon-compiler) · [Compiler reports](crystal-web/radeon-compiler-data.json)

Use the same compiler and adapter settings with `--startup` to profile eager initialization. It times instance, adapter, and device setup, then the creation and validation of the two Halite and three chamber pipelines. Each invocation measures host wall time in a fresh benchmark process. [Radeon startup study](http://127.0.0.1:8080/paired-profile-study.html#radeon-startup) · [Startup reports](crystal-web/radeon-startup-data.json)

```sh
cargo run --locked --release --bin crystal-bench -- --chamber --startup
```

The native split benchmark opens a session with the direct chamber pipeline and prepares the tiled and boundary pipelines on its first benchmark request. `--startup-direct` reports time to direct pipeline validation. Append grid edges to also report deferred pipeline preparation and run the validated benchmark. [Direct-first startup comparison](http://127.0.0.1:8080/paired-profile-study.html#radeon-direct-startup) · [Direct-first reports](crystal-web/radeon-direct-startup-data.json)

```sh
cargo run --locked --release --bin crystal-bench -- --chamber --startup-direct
cargo run --locked --release --bin crystal-bench -- --chamber --startup-direct 65
```

The scheduling overview compares eight-step and adaptive growth at 160³, the frame-time gate at three chart intervals, and timestamp overhead on matching growth and chart frames. Each comparison links to the detailed plots and downloadable capture archive. [Scheduling overview](http://127.0.0.1:8080/paired-profile-study.html#scheduling)

Open **Replay this comparison in the lab** in the batch overview to inspect the first recorded Radeon pair or choose **Run both settings**. The lab restores 160³ Halite at step 96, matches the recorded canvas and GPU-resident chart sizes, and records 30 slice inputs for each setting. Select a p95 timing to open its input in the timeline. [Guided batch replay](http://127.0.0.1:8080/?replay=halite-batches#batch-replay) · [Development log](docs/development-log.md#replaying-the-batch-comparison-from-the-case-study)

### Reproduce the readback breakdown

Save a paired-profile run with a field fingerprint from the case study or lab, and leave the local server running. The runner starts an isolated Chrome session, restores that field for each run, and compares immediate mapping with mapping after the queue-completion callback. It checks the fingerprint and scalar validation before printing sample timings as JSON.

```sh
deno run --allow-net=127.0.0.1 --allow-read="target,/path/to/saved-run.json" --allow-write=target --allow-run="/path/to/chrome" benchmark-profile-breakdown.js "/path/to/chrome" "/path/to/saved-run.json"
```

On Windows, append `--adapter-luid=HIGH,LOW` to select a specific local DXGI adapter. Use a saved run from the corresponding adapter so its restored fingerprint can match. [Adapter selection and recorded results](docs/development-log.md#repeating-the-study-on-integrated-radeon-graphics)

Append `--controls` to also benchmark an empty command buffer, one staging copy, and two staging copies of the same total size. The runner verifies the packed bytes for each control. [Control measurements](docs/development-log.md#measuring-empty-and-copy-only-submissions)

### Compare chart renderers

Open **Paired profile benchmark** in the lab and select **Compare chart paths** under **GPU-resident profile chart**. The comparison pauses the current halite field, reports chart readiness and the next frame callback, and lets you switch between the two rendered charts or download the samples. [Recorded renderer timings](docs/development-log.md#drawing-the-profile-chart-on-the-gpu)

During growth, open the Halite **Attachment** cutaway and choose **Live packed readback** or **Live GPU-resident** under **Profile chart**. Select **Interactive** to return to layer readings and pinned counts. To measure the live renderers against the same saved starting field, run the playback benchmark while the local server is listening. [Playback measurements](docs/development-log.md#comparing-live-profile-charts-during-growth)

```sh
deno run --allow-net=127.0.0.1 --allow-read="target,/path/to/saved-run.json" --allow-write=target --allow-run="/path/to/chrome" benchmark-live-profile-chart.js "/path/to/chrome" "/path/to/saved-run.json"
```

The playback runner accepts `--adapter-luid=HIGH,LOW` on Windows and `--repeats=N` to set the number of windows per renderer.

**Sample interval** sets the live chart period to 125, 250, or 500 ms. The default is 250 ms. Append `--interval=125` to measure one setting or `--sweep-intervals` to measure all three. The report includes chart and growth rates and the cutaway latency percentiles. [Interval sweep results](docs/development-log.md#varying-the-live-chart-sample-interval)

Halite’s **Steps per submission** control sets the playback batch to 2, 4, or 8, with 2 as the default. Append `--batch=4` to measure one batch size or `--sweep-batches` to compare all three. The report counts completed growth steps and submissions separately. [Growth-batch results](docs/development-log.md#batching-growth-during-chart-playback)

The larger-grid study repeats that sweep at 128³ and 160³ and compares it with the earlier 96³ measurements. Each case in the telemetry archive includes a `saved_run` recipe that the same runner can restore. [Playback scaling charts](http://127.0.0.1:8080/paired-profile-study.html#large-grids) · [Measurements and replay](docs/development-log.md#scaling-playback-to-larger-grids)

Append `--frame-timings` to record GPU pass durations and frame completion times. This mode uses WebGPU timestamp queries in the isolated Chrome session. It resolves the queries after each playback window. The phase archive includes the 160³ Radeon recipe and a standard Chrome control. [Frame timing study](docs/development-log.md#timing-the-work-inside-playback-frames)

Choose **Adaptive** under **Steps per submission** to let Halite playback select 2, 4, or 8 steps from recent frame timings. The control shows the last completed batch. Append `--batch=adaptive` to time it alone or `--compare-adaptive` to include all three fixed batches in the same run. [Adaptive playback charts](http://127.0.0.1:8080/paired-profile-study.html#adaptive-batches) · [Adaptive playback study](docs/development-log.md#adapting-halite-growth-batches)

While Halite is growing, **Playback rates** below the chamber shows completed steps and batches per second over the last two seconds. Select a live profile chart to see its update rate. Changing the batch, chart renderer, sample interval, or field starts a fresh measuring window. [Live rate measurements](docs/development-log.md#showing-live-halite-playback-rates)

Open **Record playback** below the meter and select **Record 6 seconds** to rebuild the current seed settings at step 96 and time a six-second window. The chamber pauses at the end. The lab shows the two latest captures side by side and offers a JSON download for each, including the field recipe, view, playback settings, and completion samples. [Playback capture protocol](docs/development-log.md#recording-playback-runs-in-the-lab)

Choose **Load playback JSON** in the same panel to compare a downloaded playback capture with one from this session. The panel identifies both recorded adapters and selects the most recent local run with a matching field and view. When the settings differ, it shows both sets of rates and identifies the differences. **Clear saved capture** returns to the two local results. [Saved capture comparison](docs/development-log.md#comparing-saved-playback-captures)

Choose **Apply saved settings** to rebuild the Halite grid and seed, restore the camera and slice, and select the recorded batch and chart controls. The chamber pauses at the saved starting step. The panel reports any differences in the current canvas or chart pixel dimensions before you record again. [Applying saved settings](docs/development-log.md#applying-saved-playback-settings)

Enable **Use saved render sizes** to match the loaded capture’s canvas and live chart pixel dimensions. The previews fit the available space while the renderer uses the saved dimensions. A capture without a live chart supplies only the canvas size. Uncheck the option, replace the reference, or clear it to return to responsive render sizes. [Matching saved render sizes](docs/development-log.md#matching-saved-playback-render-sizes)

In **Cutaway** or **Attachment**, select **Measure slice response** to run 30 scripted slice inputs during the same six-second growth window. The results show completed inputs, median and p95 response, and growth throughput. Load a scripted capture and use its saved settings and render sizes to reproduce the workload on another adapter or with a different batch setting. [Slice response measurements](docs/development-log.md#measuring-slice-response-in-the-lab)

Choose **Bursts · 72 inputs** under **Slice sequence** to run six groups of 12 requests with 12 ms between requests in each group. The table counts completed and superseded inputs, and the timeline shows what happened to individual requests. Applying a saved burst capture restores its sequence. [Burst measurements](docs/development-log.md#measuring-rapid-slice-input)

The burst study compares input completion, p95 response, and growth throughput across four batch settings on both GPUs. Select a repeat to inspect its timeline or download the capture for replay. [Burst playback charts](http://127.0.0.1:8080/paired-profile-study.html#slice-bursts) · [Matched burst results](docs/development-log.md#comparing-batch-settings-under-bursts)

Choose **Adaptive · bursts** under **Steps per submission** to use smaller growth batches during closely spaced slice requests. Pass `--compare-burst-adaptive` to the slice-response runner to compare the two Adaptive policies on the same saved workload. [Adaptive burst experiment](docs/development-log.md#testing-one-step-growth-during-bursts)

Under **Adaptive bursts**, the lab also offers one- and two-step caps with 40 or 80 ms hold windows. The original **Adaptive · bursts** preset uses one step and 80 ms. Pass `--sweep-burst-cap --repeats=5` to compare all four presets and uncapped Adaptive in a rotated sweep. [Radeon tuning results](docs/development-log.md#tuning-the-burst-cap-on-radeon)

Choose **Bursts · slow frames** to apply the one-step, 40 ms cap when recent full-size batches have been slow. Run `--compare-burst-gate` with a saved burst capture to compare the gated policy with Adaptive and the one-step, 40 ms preset. [Frame-time gate experiment](docs/development-log.md#testing-when-the-burst-cap-should-engage)

The grid study compares all three policies at 96³, 128³, and 160³. Switch adapters on shared axes, check how often each policy used one-step batches, and download any individual repeat for replay. [Burst gate grid comparison](http://127.0.0.1:8080/paired-profile-study.html#burst-grid-experiment)

The chart cadence study compares 125, 250, and 500 ms GPU-resident chart settings with the same 128³ chamber. Select an interval to see actual chart updates per second, completed slice inputs, and completed one-step batches. [Burst gate chart cadence comparison](http://127.0.0.1:8080/paired-profile-study.html#burst-cadence-experiment)

The case study compares fixed and adaptive batches in 32 matched 160³ lab captures. Switch adapters to see throughput and p95 on shared axes, then download any repeat for replay in the lab. [Matched playback charts](http://127.0.0.1:8080/paired-profile-study.html#slice-response)

Open **Inspect selected capture timeline** in the case study, or **Capture timeline** below the lab’s recorded results. The tracks show slice response intervals, completed growth batches, and chart updates. Select an input and choose **Around selected input** to see its timing and the work that completed during the response. [Playback timeline](docs/development-log.md#inspecting-individual-playback-captures)

New scripted captures show **Input to submission** and **Submission to completion** for the selected slice. The timeline draws the first interval as a dashed line and the second as a solid line. [Frame submission timing](docs/development-log.md#separating-slice-response-at-frame-submission)

Enable **Trace frames during slice measurements** to add chamber frame preparation, submission, and browser completion callbacks to the timeline. For a selected slice, the trace breaks down the time before its frame was submitted. Pass `--trace-frames` to the runner to record the same data on steady or burst captures. [Radeon frame traces](http://127.0.0.1:8080/paired-profile-study.html#burst-frame-trace) · [Trace experiment](docs/development-log.md#tracing-slice-stalls-on-radeon)

With **Bursts · slow frames** and frame tracing enabled, open **Burst cap decisions** in the timeline. Each capped frame links to the ordinary or chart growth frame that most recently armed the gate. Use `--replay-batch --trace-frames` to record the saved capture’s batch setting by itself. [Burst gate evidence](http://127.0.0.1:8080/paired-profile-study.html#burst-gate-evidence)

On an adapter with timestamp queries, enable **Trace GPU time for slice frames** before measuring a slice sequence or comparing the gates. The timeline and paired request table show the span from the first GPU pass’s start to the last pass’s end alongside the browser’s submission-to-completion interval. Use `--gpu-timestamps` to record the same measurements with the runner. [GPU timestamp measurements](docs/development-log.md#timing-slice-frames-on-the-gpu)

The Radeon and GeForce cadence study compares those two intervals at 125 and 500 ms. Both plots use the same jointly completed requests with positive GPU spans in both runs. The case study includes all 32 captured runs. [Timestamped cadence study](http://127.0.0.1:8080/paired-profile-study.html#burst-paired-timestamp-experiment) · [Development log](docs/development-log.md#repeating-the-gpu-timestamp-comparison-across-cadences)

Use `--compare-timestamp-overhead` to alternate trace-only and timestamped captures with the saved growth batch. The local case study compares browser completion and growth throughput across both modes. [Instrumentation overhead](http://127.0.0.1:8080/paired-profile-study.html#burst-paired-overhead-experiment) · [Development log](docs/development-log.md#measuring-the-cost-of-gpu-timestamps)

The four-step study repeats that experiment with a fixed growth batch. It compares all shared completions with the subset whose matching frames have the same step count and chart sampling. [Four-step study](http://127.0.0.1:8080/paired-profile-study.html#burst-paired-fixed-experiment) · [Development log](docs/development-log.md#matching-submitted-work-in-the-timestamp-overhead-study)

The **Growth frames** sequence targets ten growth batches without a chart sample and ten that update the GPU-resident chart. It uses a fixed batch and automatically traces the frames. The case study compares timestamp overhead for each frame type across both adapters. [Growth-frame study](http://127.0.0.1:8080/paired-profile-study.html#burst-paired-growth-experiment) · [Development log](docs/development-log.md#targeting-growth-and-chart-frames)

Choose **Bursts · ordinary frames** to arm the gate on slow growth frames between chart updates. The cap applies to either kind of growth during a burst. Use `--compare-gate-evidence --trace-frames` to compare it with **Bursts · slow frames**. [Ordinary-frame evidence comparison](http://127.0.0.1:8080/paired-profile-study.html#burst-ordinary-evidence-experiment)

The Radeon repeat study plots the paired changes in p95, completed requests, and throughput at 125 and 500 ms. Select a pair to inspect both measurements and download either trace for replay. [Paired Radeon repeat study](http://127.0.0.1:8080/paired-profile-study.html#burst-paired-experiment)

The study also plots the median response and phase changes for requests completed under both gates. Each repeat contributes one point on a shared scale. The selected pair shows its matched request count and the observed range for each phase. [Archived latency analysis](docs/development-log.md#comparing-response-phases-across-archived-radeon-repeats)

Select either p95 value in the Radeon study to compare the request behind it at the same scheduled position in both runs. Select an outcome to open its captured timeline, including requests the other gate superseded. [Archived p95 inspection](docs/development-log.md#inspecting-the-requests-behind-archived-p95)

The p95 inspector shows the growth steps and chart sample recorded on each matching chamber frame. The timeline highlights that frame, and the case study counts the recorded work differences for jointly completed ordinary-gate p95 requests. [Tail frame work](docs/development-log.md#matching-chamber-frame-work-at-p95)

In **Record playback**, load a saved Cutaway or Attachment capture and choose **Compare burst gates**. The lab rebuilds the saved field for two six-second burst runs, using its saved camera, chart, render sizes, and trace setting. The result shows p95, completed inputs, and growth throughput for both policies, with signed changes and individual capture downloads. [Live paired comparison](docs/development-log.md#running-paired-gate-comparisons-in-the-lab)

Enable **Run both orders** before comparing to record combined first and ordinary first from the same saved setup. The result shows both signed changes together. Use **Inspect pair** to see the measurements and download either capture from a selected order. [Comparing both run orders](docs/development-log.md#comparing-both-burst-run-orders-in-the-lab)

Use **Download comparison** to save every run in one JSON file. Open it with **Load playback JSON** to restore the table and the individual capture downloads. The lab preview can show these results without WebGPU. [Saved gate comparisons](docs/development-log.md#saving-and-reopening-gate-comparisons)

In a live or reopened gate comparison, select either gate’s p95 value to see the recorded slice input in **Capture timeline**. Its **Capture** picker lists all runs in execution order. For traced runs, the timeline shows the chamber frames and the evidence behind each burst cap. [Gate comparison timelines](docs/development-log.md#inspecting-gate-comparison-runs)

Open **Compare slice requests** to choose the same scheduled request for both gates. The table shows each outcome, the delay before the input arrived, and the frame timing through completion. Select an outcome to open that request in its run’s timeline. [Matched slice requests](docs/development-log.md#matching-slice-requests-across-burst-gates)

The completion map counts requests completed by both gates, either gate alone, or neither. Each row shows one burst in schedule order. Select a cell to inspect that request, and use the arrow keys to step through the sequence. [Completion map](docs/development-log.md#mapping-completions-across-burst-gates)

**Paired response change** compares requests that completed under both gates. It gives the sample count, median and range of ordinary-minus-combined response times, and how often each gate was faster. The plot follows the burst schedule and highlights the selected request when both frames completed. [Paired response changes](docs/development-log.md#comparing-response-times-for-jointly-completed-requests)

Use **Plot phase** to switch between total response, input to submission, and submission to completion. All three use the same jointly completed requests and share a horizontal scale for the selected pair. [Paired latency phases](docs/development-log.md#breaking-down-paired-response-by-phase)

The lab’s capture table shows both intervals for each run’s p95 slice input. Matched captures with submission timestamps also show the signed changes side by side with growth throughput. [Comparing submission timing in the lab](docs/development-log.md#comparing-submission-timing-in-the-lab)

Select a p95 value in the lab’s comparison table to open its capture timeline and zoom to the input that produced it. [Inspecting p95 from the comparison](docs/development-log.md#opening-the-p95-input-from-the-lab-table)

The case study uses a second set of 32 matched captures to compare both intervals at p95 across batch settings. You can inspect the exact input from any repeat or download its timed capture. [P95 frame timing comparison](http://127.0.0.1:8080/paired-profile-study.html#slice-frame-timing) · [Measurement method](docs/development-log.md#comparing-frame-timing-across-batch-modes)

With the local server running, pass an individual scripted capture to the runner to repeat the batch comparison. It opens a disposable Chrome session, applies the saved settings and render sizes, and repeats the capture’s slice sequence. The runner accepts `--repeats=N` and `--adapter-luid=HIGH,LOW` on Windows.

```sh
deno run --allow-net=127.0.0.1 --allow-read="target,/path/to/capture.json" --allow-write=target --allow-run="/path/to/chrome" benchmark-slice-response.js "/path/to/chrome" "/path/to/capture.json"
```

Pass a Growth frames capture with `--compare-timestamp-overhead` to repeat the trace-only and timestamped runs in alternating order. The runner keeps the capture’s fixed batch and chart interval.

## Verify and benchmark the 3D solver

```sh
cargo test --locked --release --lib
cargo run --locked --release --bin crystal-bench -- --check
cargo run --locked --release --bin crystal-bench -- 33 64 96 128
cargo run --locked --release --bin crystal-bench -- --tune
cargo run --locked --release --bin crystal-bench -- --fuse --check
cargo run --locked --release --bin crystal-bench -- --fuse 33 64 96 128 160
cargo run --locked --release --bin crystal-bench -- --fuse --grown 33 64 96 128 160
cargo run --locked --release --bin crystal-bench -- --attachment-profile
cargo run --locked --release --bin crystal-bench -- --attachment-profile --nearby-pair
cargo run --locked --release --bin crystal-bench -- --transport-profile
cargo run --locked --release --bin crystal-bench -- --transport-profile --nearby-pair
cargo run --locked --release --bin crystal-bench -- --competition
cargo run --locked --release --bin crystal-bench -- --calcite --check
cargo run --locked --release --bin crystal-bench -- --calcite 64
cargo run --locked --release --bin crystal-bench -- --fluorite --check
cargo run --locked --release --bin crystal-bench -- --fluorite --competition
cargo run --locked --release --bin crystal-bench -- --mixed --check
cargo run --locked --release --bin crystal-bench -- --mixed --competition
cargo run --locked --release --bin crystal-bench -- --mixed --trace
cargo run --locked --release --bin crystal-bench -- --mixed 33 64 96 128
cargo run --locked --release --bin crystal-bench -- --mixed --tune
cargo run --locked --release --bin crystal-bench -- --mixed --tune --grown 64 96 128
cargo run --locked --release --bin crystal-bench -- --chamber --check
cargo run --locked --release --bin crystal-bench -- --chamber --competition
cargo run --locked --release --bin crystal-bench -- --chamber 33 64 96 128
cargo run --locked --release --bin crystal-bench -- --chamber --tune 33 64 96 128
cargo run --locked --release --bin crystal-bench -- --chamber --tune --grown 33 64 96 128
```

The CPU tests cover growth in a closed volume, undersaturation, attachment direction, crystal orientation, and competition for solid space and diffusion in the mixed chamber. The native GPU checks compare both kernels against the CPU on full and partial workgroups. Benchmark runs report medians and ranges across five samples, GPU pass time when available, CPU–GPU error, and relative inventory drift. The shared chambers report the largest drift across their mineral inventories.

In the browser’s **Measure the solver** panel, select a grid edge and run **Fresh seed** and **Pre-grown** to see both reports side by side. The benchmark uses the selected experiment with fixed dissolved levels and rotation. Pre-grown prepares one snapshot with 96 scalar CPU steps outside the timer. Each path restores the same snapshot before each 24-step sample, and inventory validation uses the original seeded totals. Results stay available for each experiment and grid size until the page reloads.

Choose **Scaling** in **Grid set** to sweep 33³, 64³, and 96³. Choose **Tile boundary** to sweep 63³, 64³, and 65³. Either sweep uses the selected experiment and starting field and updates the chart after each validated grid. A failed validation keeps any earlier result for that grid. **Run benchmark** measures the selected grid on its own. The 64³ result is shared by both grid sets.

The scaling chart’s bars show median elapsed time and its whiskers show the minimum and maximum of the five samples on a shared scale. **GPU pass** uses a separate scale for compute-pass timestamps when all five samples returned a usable timestamp for a kernel. Changing the selected experiment or starting field switches the chart to that workload’s cached results.

Each measured grid shows **Tiled pipeline** above the solver bars. **Built** reports the host time to create and validate the pipeline. **Reused** reports the cache lookup. Both happen before timing the solver samples. [Live boundary benchmark](http://127.0.0.1:8080/?benchmark=boundary#benchmark)

Choose **Download benchmark JSON** in the chart to save the measured sizes from the selected grid set, experiment, and starting field. The version 1 file includes the benchmark’s seed settings, timing method, measurement times, raw median and range values, and validation per solver. New results also save the raw host time and reuse flag in each grid’s optional `tiled_pipeline_preparation` field. Earlier version 1 files still open for solver comparison. Unmeasured sizes stay out of the results, and a missing compute-pass timing is recorded as `null`. Each grid carries its own measurement time, since a partial sweep can contain results from different runs.

Choose **Compare saved JSON** to open a benchmark export. Standard benchmarks use version 1. Split dispatch uses version 2 and saves the three GPU paths, both pipeline timings, dispatch geometry, and coverage and field validation. The comparison finds cached local results for the saved experiment, starting field, and dispatch mode across both grid sets. Use **Run benchmark** or the matching sweep to measure missing grid sizes. Each matched solver shows its saved and current medians and the signed change in milliseconds. The comparison requires matching settings, timing method, workgroup size, and validated grids. GPU pass differences require timestamps from both runs.

Run `deno test benchmark-file.test.js` to check the benchmark file format.

The live solver uses 32 × 2 × 2 direct workgroups. The benchmark's tiled path uses 16 × 4 × 4 workgroups and assigns neighboring lanes to neighboring cells across each halo face. The browser prepares each tiled pipeline before its first timed benchmark and reuses it for the rest of the lab session. Halite, calcite, and fluorite share the single-mineral pipeline. [Browser pipeline startup](docs/development-log.md#loading-tiled-growth-when-the-browser-benchmarks)

The native `--tune` mode compares five shapes across direct reads and three tiled loaders. It uses 11 timed samples per variant, rotates the run order, and validates each result in a separate untimed run. Append grid edges to limit the sweep, for example `--tune 64 128`. The reads column counts requests per voxel in a full workgroup before caching. See the [3D tuning results](docs/development-log.md#3d-workgroup-and-halo-tuning) for the measured trade-offs.

The native halite `--fuse` experiment measures direct and tiled paths alongside two-step kernels at 8 × 4 × 4 and 16 × 4 × 4. Each fused shape has rectangular, masked, and row loaders. The masked and row loaders read the cells within two face-neighbor moves of the tile. The row loader assigns groups of lanes to contiguous X spans of that footprint. Each fused dispatch computes the intermediate field in workgroup memory and writes the final field to storage. All paths execute 24 growth steps per sample. The reads column counts input loads per voxel update. `--fuse --grown` prepares one 96-step scalar snapshot per grid and restores it before each sample. Both fusion benchmark modes validate against the CPU and direct GPU fields. `--fuse --check` also covers partial workgroups and growth at reflecting walls. See the [fresh and pre-grown measurements](docs/development-log.md#benchmarking-fusion-on-pre-grown-halite).

Both fusion benchmark modes report how many voxels reach attachment on the first step and how many voxel updates reach it over the full sample. These counts come from the untimed scalar reference. See the [attachment activity measurements](docs/development-log.md#measuring-attachment-activity).

The mixed tuning sweep compares seven workgroup shapes across the four original loaders and three equivalent transport formulas. Rows with no suffix use the original concentration difference. `/ liquid` skips the growth calculation where all seven cells are liquid, and `/ face ratio` shares one liquid-fraction ratio between both minerals. The sweep also tests direct reads using offsets from a single linear index and two tiled loaders that reuse dissolved concentrations. `Tiled cached` keeps the original voxel and stores two concentrations alongside it. `Tiled concentrations` stages solid amounts and dissolved concentrations, keeping the center voxel’s dissolved amounts in the calling thread. `--grown` starts each sample from the same field after 96 scalar CPU steps. The field comparison and both inventory checks run for every variant, with the larger drift magnitude shown in the table. See the [mixed tuning results](docs/development-log.md#tuning-the-mixed-stencil) and [concentration cache comparison](docs/development-log.md#tracing-dense-growth-and-reusing-concentrations).

The three-mineral sweep compares 26 variants across six workgroup shapes. Each receives the same field and runs 24 steps per sample. Rows with no suffix use the separate face-exchange function that ships in the lab. `/ inline transport` runs the equivalent loop with separate flux and support variables, and `/ inline state` keeps both in the same struct. `/ species planes` groups the dissolved/solid pairs by mineral while retaining the same 24 bytes per voxel. Packing that field happens before timing. `--grown` starts from the field after 96 scalar CPU steps. The sweep checks the field against the CPU and reports the largest drift across all three inventories. Set `WGPU_BACKEND` to `vulkan` or `dx12` to compare desktop backends using the same arguments. The Direct3D 12 measurements used `WGPU_DX12_COMPILER=Dxc`. See the [three-mineral profiling results](docs/development-log.md#profiling-the-three-mineral-stencil).

`--mixed --trace` runs the dense 49³ experiment for 160 steps with both the original attachment rule and the current mixed model. If the CPU and GPU trajectories exceed the field tolerance, it replays one CPU step from the exact GPU input to measure agreement on an identical field. The trace also reports both inventory drifts and the final field difference.

Each voxel stores dissolved and solid amounts in the same normalized units. Exchanges across each face are equal and opposite. Boundary faces have zero flux. The attachment rule transfers dissolved material to the solid and slows growth near the selected facet normals. Halite uses perpendicular directions for a cube, calcite uses three oblique directions for the `{104}` rhombohedral habit, and fluorite uses four opposite `{111}` pairs for an octahedron. The models use dimensionless growth rates. [Calcite growth experiments](https://pmc.ncbi.nlm.nih.gov/articles/PMC5638089/) · [Fluorite habit experiments](https://www.sciencedirect.com/science/article/abs/pii/S0022024898011488)

## Inspect halite attachment

Select **Attachment** in the halite viewer and move **Slice height** through the chamber. Mint cells meet the attachment conditions after the next diffusion update. Gold marks solid outside the active region, and dark teal marks inactive solution. The display updates as the live field grows and works on a paused field.

**Attachment by height** charts the share of eligible voxels in each of the 64 horizontal layers. Click or tap the chart to move the cutaway. With chart focus, use the arrow keys to move one layer and **Home** or **End** to reach the bottom or top. The selected layer shows its exact count out of 4,096 voxels.

Select **Pin current profile** to overlay a dashed reference while growth continues. Both profiles show their sampled steps and selected-layer counts. **Clear reference** removes the overlay, and restarting clears it for the next run. The live profile refreshes about four times per second and catches up to the exact step when you pause. One GPU dispatch fills the profile and reads back 256 bytes while playback continues.

Enable **Show transport by height** to see the net dissolved material exchanged through each horizontal interface on the same sampled step. Each shared face is counted once. Positive flow moves upward and negative flow moves downward. Both reflecting walls are zero. Move the slice or use the attachment chart to read the interfaces above and below the selected layer. The two profiles share one 516-byte staging map at 64³.

Select **Compare reductions** to open the recorded attachment benchmark below the viewer. Pick one of four halite fields to see the workgroup tree and direct subgroup GPU pass times, chart update times, and validated layer counts. The 32 × 2 example shows how each kernel turns the same votes into layer totals. The **Attachment reduction benchmark** panel also opens directly below the viewer on devices without live WebGPU.

Select **Compare profile passes** beside the transport chart to open the **Paired profile benchmark**. Choose a recorded grid and a single seed or nearby pair at step 0 or 96. The GPU and chart timings use fixed scales across all four grids. The dispatch card shows the tiles per layer, bytes mapped, and valid lanes in the corner tile. The panel also opens below the viewer on devices without WebGPU. [Chrome scaling measurements](docs/development-log.md#measuring-paired-profile-scaling-in-chrome)

Select **Run profile benchmark** in that panel to pause the live halite chamber and measure both paths on its current field. Each path reports a median and range from queue submission through packed readback. The GPU span appears when the adapter returns usable timestamps for both passes in every timed sample. Every sample must match the scalar attachment counts and pass signed-flow validation. Select **Play** to resume growth. [Live profile benchmark](docs/development-log.md#running-the-paired-profile-comparison-on-the-current-gpu)

Choose **Download run JSON** after a live profile run passes validation. The version 1 file captures the measured step, grid, seed settings, adapter, exact timing ranges, and scalar validation. It keeps the completed run’s settings even after the chamber changes. Both GPU ranges are `null` when timestamps cannot support the comparison. [Paired profile export](docs/development-log.md#exporting-a-live-paired-profile-run)

Choose **Load saved run** to compare a version 1 file with a completed live profile run. Match the saved grid, seed layout, growth step, dissolved level, and rotation. For a matching timing protocol, the panel shows saved and local medians and calculates local minus saved for each path. GPU differences require usable spans in both runs. The saved and local adapter labels identify the hardware used for each measurement. [Comparing paired profile runs](docs/development-log.md#comparing-saved-paired-profile-runs)

New reports include `field_sha256` for the sampled voxel bytes. The comparison shows whether those bytes match once the field settings and protocol match. Older version 1 files still compare, with field identity marked unavailable. [Sampled field fingerprints](docs/development-log.md#fingerprinting-the-sampled-halite-field)

Choose **Restore saved field** to open the recorded grid, reseed Halite with the saved settings, and grow to the recorded step. The chamber pauses there for **Run profile benchmark**. **Cancel restore** leaves it paused after the last completed batch. The larger-grid charts offer individual 128³ and 160³ recipes for the selected adapter. [Larger-grid recipes](http://127.0.0.1:8080/paired-profile-study.html#large-grids) · [Selecting and restoring Halite grids](docs/development-log.md#selecting-larger-halite-grids)

Click or tap the attachment slice to read its dissolved supply after diffusion, solid support, and room to grow. With focus on the viewer, **Enter** samples the center and **Shift + arrows** move the probe. Each reading identifies the voxel and the simulation step it sampled. Select a point again to refresh its values during playback.

**Diffusion by face** reports the dissolved amount before diffusion and the net exchange from all six neighbors. Positive values add dissolved material to the selected voxel and negative values take it away. Wall faces are marked and have exactly zero exchange. All values use the model’s dimensionless units.

The native `--attachment-profile` mode compares flattened stripes, rectangular tiles with direct or cached face-neighbor loads, two paths that check capacity and support before diffusion, and one workgroup per layer. Adapters that expose subgroup operations also compare a shared subtotal per tile with direct subgroup writes to the layer counters. It uses a single halite seed on 33³, 64³, 96³, and 128³ grids at steps 0 and 96. Add `--nearby-pair` to use the browser’s starting layout and default to 64³. Either mode accepts explicit grid edges. Every sample checks all layer counts against the scalar model and reports GPU pass time, dispatch wall time, and copy-and-map time in microseconds. Each case also reports the share of voxels that fail the capacity or support checks. The browser uses a 32 × 2 X–Z tile with direct reads and a workgroup tree. See the [subgroup measurements](docs/development-log.md#reducing-attachment-votes-with-subgroups) and [neighbor-cache measurements](docs/development-log.md#caching-attachment-face-neighbors).

With the local lab running, benchmark both attachment reducers in a temporary Chrome session. Pass the path to your Chrome executable. The script verifies every layer against a scalar reference on the fresh and step-96 fields, then reports GPU pass, readback, and chart update timings as JSON. Add `--latency-only` after the Chrome path to measure readback and chart updates with Chrome's standard timestamp settings. [Browser subgroup measurements](docs/development-log.md#measuring-subgroups-in-chrome)

```sh
deno run --allow-net=127.0.0.1 --allow-read=src/shaders,target --allow-write=target --allow-run="/path/to/chrome" benchmark-attachment-browser.js "/path/to/chrome"
```

Pass `--copy-order` to compare the staging schedules for the live attachment and transport charts. The benchmark verifies both outputs on each paused field and reports the GPU span, completion of both reads, and chart update time. Combine it with `--latency-only` to use Chrome’s standard timing settings. [Browser copy-order measurements](docs/development-log.md#moving-both-staging-copies-after-the-compute-passes)

```sh
deno run --allow-net=127.0.0.1 --allow-read=target --allow-write=target --allow-run="/path/to/chrome" benchmark-attachment-browser.js "/path/to/chrome" --copy-order
```

Use `--staging-maps` in the same command to compare one packed map with two separate maps. This mode uses standard Chrome timing settings and verifies both arrays and the chart labels on each sampled field. [Browser staging-map measurements](docs/development-log.md#mapping-the-paired-profiles-once)

Use `--fused-profiles` with `--allow-read=src/shaders,target` to benchmark the fused WGSL from the native benchmark in Chrome on the same live fields. At 64³ both paths copy 516 bytes into one staging buffer and use the production chart code. Add `--latency-only` to measure chart updates with standard browser settings. [Fused profile browser measurements](docs/development-log.md#benchmarking-fused-profiles-in-chrome)

Append `--grid=EDGE` to `--fused-profiles` to initialize its disposable lab at an integer edge from 12 to 160. The default is 64. Try 33, 64, 65, and 96 to compare partial and full 32 × 2 tiles. Each path reads the same paused field and maps one `8 × EDGE + 4`-byte buffer per sample. [Chrome profile scaling measurements](docs/development-log.md#measuring-paired-profile-scaling-in-chrome)

Use `--transport-profile` to measure attachment counting, transport, and both profiles in one submission on identical fresh and step-96 fields. The paired runs compare separate dispatches with two staging-copy orders and a fused tile pass that shares field loads. It defaults to 64³ and accepts explicit grid edges. The benchmark checks exact attachment counts and compares signed transfer totals against a double-precision scalar reduction. [Fused profile comparison](docs/development-log.md#sharing-field-loads-between-the-height-profiles)

## Compare crystal growth

Select **Nearby pair** or **Wide pair**, then use **Compare growth**. The lab runs two fresh 120-step trials at the chosen dissolved level and lattice rotation. Both start with the same left seed in the same position. One trial adds a second seed of the same mineral on the right. The measured gain is the change in solid material in the left half of the volume. Both trials report inventory conservation. The native `--competition` command checks the default level and rotation against the CPU reference and both GPU paths. See the [halite comparison results](docs/development-log.md#neighboring-crystals-in-one-chamber) and the [calcite model notes](docs/development-log.md#calcite-as-a-second-mineral).

## Grow minerals together

Select **Halite + calcite** for a gold halite seed and a blue calcite seed in one chamber. Set each initial dissolved level independently. In **Cutaway**, switch **Dissolved field** to see where each feedstock is depleted. **Check inventory** reads the active GPU field and reports dissolved amount, solid amount, gain since restart, and relative drift for each mineral at the sampled step.

Select **Three-mineral chamber** to add violet fluorite. Its six-float voxel stores one dissolved and solid pair per mineral, giving a 24-byte stride. The two-mineral experiment uses a 16-byte stride. Both chambers use the same GPU dispatch and striped face loader. The three-mineral preset uses 75% of the individual attachment rates and damps weak gradients for halite and fluorite. The native `--chamber` benchmark compares the scalar CPU, direct GPU, and tiled GPU over 24 steps using that preset.

Select **Compare minerals** in a shared chamber to run one shared trial and one isolated control per mineral. All trials run for 120 steps at the chosen rotation. An isolated control copies that mineral’s seed from the shared starting field and distributes its original dissolved supply uniformly across the new pore volume. The report gives solid gain and relative inventory drift for both runs. Select **Inspect cutaway** on a mineral’s card, then switch between **Shared trial** and that mineral’s isolated field in the viewer. **Live chamber** returns to the live simulation. The native `--competition` checks use the default dissolved levels and rotation and compare every trial field against the CPU with both GPU kernels.

Select **Map difference** to see the shared dissolved concentration minus the isolated concentration on the same slice. Blue marks lower concentration in the shared trial, amber marks higher, and the dark midpoint is zero. The values use the model’s dimensionless concentration units. Choose a color range of ±0.03, ±0.10, or ±0.30. Values beyond the selected range use the end colors. Changing the mineral, slice, or range redraws the map directly from the stored GPU fields.

Click or tap the map to read both concentrations, their signed difference, and each trial’s local effective liquid fraction. The marker shows the sampled pixel and the readout gives its X and Z coordinates on the slice in chamber units from −1 to +1. With keyboard focus on the viewer, **Enter** samples the center and **Shift + arrows** move the probe. Changing the color range preserves the sample. Choose another point after moving the camera, changing the slice, or selecting another mineral.

Select **Line profile** in the difference view and pick points A and B. The GPU samples 64 evenly spaced positions between the endpoints. The plots share a distance axis in chamber units, with zero distance at A. Move over the chart or use **Sample along line** to read the values at an individual position. With keyboard focus on the viewer, **Shift + arrows** move the cursor and **Enter** places an endpoint.

Select **Download JSON** to save the completed profile. The versioned file records the chamber preset, grid edge, step count, rotation, and initial dissolved levels used for the matched trials. It also records the mineral, slice Y, and both endpoints in chamber coordinates. The `samples` array preserves the GPU’s `distance`, `shared`, `isolated`, and `difference` values in order from A to B. The difference is shared minus isolated.

Select **Replay JSON** in **Growth chamber** to open a version 1 export from the 64³, 120-step direct WebGPU trials. The lab applies the saved settings to the chamber, rebuilds the matched trials, and draws the saved line on the difference map. The chart shows the rerun values. Below it, the lab reports the maximum absolute error for distance, shared concentration, isolated concentration, and the signed difference. Run `deno test profile-file.test.js` to check the file format and error calculation.

Run the offscreen shader check with Deno to verify attachment colors, signed face contributions, and exact counts for every layer from all twelve configurations alongside rendered difference pixels, difference probes, and complete 64-sample line profiles. The probe cases check supply reconstructed from the six face contributions, including reflecting walls and mixed exchange near saturation. The layer fixtures cover fresh and grown fields, eligibility thresholds, reflecting walls and corners, and support across tile seams. Run `deno test attachment-profile.test.js` to check that the chart and cutaway slider select the same layer at every height.

```sh
deno run --allow-read=src/shaders verify-difference.js
```

The mixed stencil stores two dissolved and two solid amounts per voxel. For total solid fraction `s`, it uses a dimensionless effective liquid fraction `p = 1 − 0.92s`. The residual 8% represents unresolved transport in fully occupied voxels. Along each face, the concentration difference `d_neighbor / p_neighbor − d_here / p_here` is weighted by the smaller liquid fraction and a diffusion coefficient of `0.15`. The same exchange enters the two voxels with opposite signs. Each mineral requests attachment from its own excess above the local saturation threshold. If their combined request exceeds `1 − s`, both requests shrink by the same factor. This couples transport and growth through the shared geometry and gives each mineral its own material balance.

In the mixed chamber, weak gradients in halite’s solid field get less directional enhancement. For gradient magnitude `g` and largest absolute facet projection `a`, the directional term uses `max(g − a, 0) / max(g, 1.25)`. Strong gradients keep the original facet response. The threshold comes from a numerical sweep of dense chambers at several orientations. [Attachment experiment](docs/development-log.md#damping-weak-halite-gradients)

The model uses separately conserved effective NaCl, CaCO₃, and CaF₂ inventories with dimensionless saturation thresholds. Real calcite and fluorite precipitation can interact through dissolved calcium and solution conditions. Quantitative brine chemistry calls for ion activities, speciation, and an activity model suitable for the salinity. [Fluorite and calcium carbonate experiments](https://www.mdpi.com/2075-4701/10/8/988) · [USGS PHREEQC documentation](https://water.usgs.gov/water-resources/software/PHREEQC/documentation/phreeqc3-html/phreeqc3-2.htm)

## 2D reaction–diffusion prototype

The original Gray–Scott prototype is available at [localhost under `/prototype/`](http://127.0.0.1:8080/prototype/) when the same server is running. Its WebGPU path keeps the simulated V field in GPU memory between compute and render passes. A smaller CPU simulation runs in a worker if WebGPU is unavailable.

Open the **Benchmark** section to compare CPU, direct WebGPU and tiled WebGPU performance. Use a hardware-accelerated browser with WebGPU available for the compute comparison.

### How the 2D prototype works

- `dist/model.js` is the scalar reference. Each step reads the previous field, applies the nine-point Laplacian, then updates two concentrations using Gray–Scott kinetics. The boundaries wrap in both dimensions.
- `dist/shaders.js` contains both WGSL compute kernels. The direct kernel requests all nine samples per cell. The tiled kernel stages 16 × 16 cells plus 68 halo cells in 2,592 bytes of workgroup memory and synchronizes the workgroup before consuming them. Threads outside a partial tile still reach the barrier.
- `dist/webgpu.js` alternates the two storage buffers between reads and writes. The renderer shades the current buffer directly using a gradient of the V concentration. The initial PNG is a deterministic simulation frame.
- `dist/benchmark.js` times 48 identical steps for all implementations. It runs one warm-up and reports the median of five samples. The CPU timing runs inside its worker. GPU wall time covers submit through completion, with separate compute-pass timestamp measurements where available. Setup, rendering and field readback happen outside the timed sections. Each GPU field is compared against the CPU result across both channels.

The 7.1× figure describes the ratio of explicit global source reads for a full workgroup. Cache behavior, staging costs, and synchronization can change the measured result. Try different grid sizes to see how performance scales.

### 2D reference measurements

One Chrome 158 run on a Ryzen 7 9800X3D and RTX 5070 Ti produced these median wall times. Each row used 48 steps and five measured batches.

| Grid | CPU scalar | GPU direct | GPU tiled |
| --- | ---: | ---: | ---: |
| 512 × 512 | 105.60 ms | 3.30 ms | 3.40 ms |
| 1,000 × 1,000 | 362.50 ms | 3.30 ms | 3.20 ms |

Both kernels passed the `1e-4` validation threshold on both grids, with a maximum concentration error of `1.43e-6`. The difference between the GPU kernels was small in this run and changed direction with grid size.

### Verify the 2D kernels

The hardware check compares both GPU kernels with the scalar reference on full, partial and sub-tile grids. Each check also exercises a brush stroke that wraps around two grid edges. Add `--benchmark` for a headless run of the same 512 × 512 benchmark.

```sh
deno run --allow-read=dist verify.js --benchmark
```

[John E. Pearson, *Complex Patterns in a Simple System*](https://arxiv.org/abs/patt-sol/9304003)
