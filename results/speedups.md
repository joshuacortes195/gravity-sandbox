# SIMD and threads in the browser

Each of the three WASM builds timed on the same scenes, from one page in one browser, so the speedups compare like with like. Written up from `web/bench.html` (`web/src/bench.ts`).

- Machine: Intel Core i5-8259U @ 2.30GHz, 4 physical / 8 logical cores, 8 GB RAM, macOS 15.7.7
- Commit: 8410f78, production build (`npm run build`, served with `vite preview` with the COOP and COEP headers)
- WASM: emcc 6.0.12, Release (-O3 -DNDEBUG), 64 MB fixed memory
  - plain: no extra flags, the baseline
  - simd: `-msimd128`
  - mt: `-msimd128 -pthread`, one worker per reported core started while the page loads
- Browser: Chrome 155.0.8059.41, an automated visible window. The page was cross-origin isolated. `navigator.hardwareConcurrency` reported 4, so the threaded build was tried at 1, 2 and 4 threads. 8 was not tried
- Each scene at its browser preset settings (`web/src/presets.ts`), seed 1, theta 0.7
- Time: one whole step (tree build, tree walk or brute force, and the leapfrog update), the median of 15 batches of 5 steps after 1 second of warmup steps
- Each number below is the median of 3 separate page loads. The range is the lowest and highest of those 3
- Speedup is the plain build's median divided by this one, on the same scene, from the medians as printed

## Result

| Scene | Bodies | plain | simd | mt, 2 threads | mt, 4 threads |
| --- | --- | --- | --- | --- | --- |
| disk, tree | 2001 | 3.53 ms | 3.60 ms (0.98x) | 2.04 ms (1.73x) | 1.30 ms (2.72x) |
| disk, tree | 10001 | 24.55 ms | 24.90 ms (0.99x) | 12.57 ms (1.95x) | 7.54 ms (3.26x) |
| galaxy collision, tree | 2002 | 4.47 ms | 4.36 ms (1.03x) | 2.46 ms (1.82x) | 2.14 ms (2.09x) |
| black hole and cluster, tree | 1001 | 3.74 ms | 3.62 ms (1.03x) | 2.06 ms (1.82x) | 1.54 ms (2.43x) |
| disk, brute force | 2001 | 18.71 ms | 7.66 ms (2.44x) | not threaded | not threaded |

What I take from it:

- SIMD speeds up brute force 2.44x and does nothing for the tree. Brute force is one flat loop the compiler can run 4 bodies at a time. The tree walk branches on every cube
- 4 threads give 3.26x on the big disk, and only 2.09x to 2.72x on the scenes of 1000 to 2000 bodies. The tree build alone cannot explain that: natively it is about 3% of a tree force pass at 1000 to 2000 bodies (`benchmarks.md`), which would still allow about 3.5x. The other costs that do not shrink with threads are the leapfrog update, which stays on one thread, and the fixed cost of waking the helpers and waiting for them every step, with only 4 to 8 blocks of 64 bodies per thread at this size (16 blocks for 1001 bodies, 32 for about 2000). I did not measure how the time splits between those. Two of the 4 thread runs on small scenes were also slow outliers (2.95 and 2.73 ms)
- The threaded build on 1 thread runs at 0.93x to 1.00x of plain on the tree scenes, against 0.98x to 1.03x for simd. Building with threads costs up to about 12% against simd on one thread (cluster: 4.04 ms against 3.62 ms, 8% against plain), and 2 threads already more than make that back

## Every run

ms per step, runs 1 / 2 / 3.

| Build | Threads | Scene | Bodies | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- | --- | --- | --- |
| plain | 1 | disk, tree | 2001 | 3.64 | 3.53 | 3.40 |
| plain | 1 | disk, tree | 10001 | 24.55 | 25.48 | 23.55 |
| plain | 1 | collision, tree | 2002 | 4.47 | 4.49 | 4.26 |
| plain | 1 | cluster, tree | 1001 | 3.79 | 3.74 | 3.50 |
| plain | 1 | disk, brute force | 2001 | 18.71 | 18.95 | 18.49 |
| simd | 1 | disk, tree | 2001 | 3.60 | 3.81 | 3.43 |
| simd | 1 | disk, tree | 10001 | 24.77 | 24.95 | 24.90 |
| simd | 1 | collision, tree | 2002 | 4.49 | 4.36 | 4.29 |
| simd | 1 | cluster, tree | 1001 | 3.76 | 3.62 | 3.60 |
| simd | 1 | disk, brute force | 2001 | 7.66 | 7.69 | 7.46 |
| mt | 1 | disk, tree | 2001 | 3.57 | 3.62 | 3.30 |
| mt | 2 | disk, tree | 2001 | 2.08 | 2.04 | 1.97 |
| mt | 4 | disk, tree | 2001 | 1.30 | 1.24 | 1.39 |
| mt | 1 | disk, tree | 10001 | 24.45 | 25.85 | 22.83 |
| mt | 2 | disk, tree | 10001 | 13.00 | 12.57 | 12.20 |
| mt | 4 | disk, tree | 10001 | 7.61 | 7.54 | 7.01 |
| mt | 1 | collision, tree | 2002 | 4.75 | 4.72 | 4.70 |
| mt | 2 | collision, tree | 2002 | 2.57 | 2.46 | 2.45 |
| mt | 4 | collision, tree | 2002 | 2.95 | 2.14 | 1.93 |
| mt | 1 | cluster, tree | 1001 | 4.25 | 4.04 | 3.88 |
| mt | 2 | cluster, tree | 1001 | 2.29 | 2.06 | 1.97 |
| mt | 4 | cluster, tree | 1001 | 2.73 | 1.54 | 1.48 |
| mt | 1 | disk, brute force | 2001 | 7.77 | 7.61 | 7.79 |

## The first run, before the fix

The first three page loads, at commit 7742dab, showed SIMD doing nothing even for brute force: medians of 18.61 ms plain against 18.52 ms simd. Asking the compiler why (`-Rpass-missed=loop-vectorize`) gave "loop not vectorized: cannot prove it is safe to reorder floating-point operations". The loop adds every pull into one running total. Doing 4 bodies at once means keeping 4 totals and adding them at the end, which changes the order of the float adds, and float addition gives slightly different answers in a different order. The compiler will not do that unless told it may. A `#pragma clang loop vectorize(enable)` on that one loop allows it, and the next three loads are the numbers above. All 44 native tests still pass with the reordered sum.

The same pragma also vectorizes the native build, so native brute force got about 2.2 times faster too. `benchmarks.md` was rerun at 8410f78 for that reason.

## Main page

The main page in the same Chrome, cross-origin isolated, picked the threaded build with 4 threads. On the galaxy collision preset (2002 bodies, 1x speed, theta 0.7) about 10 seconds after load the readout showed 60 fps, 3.69 ms per step and 120 steps a second, with no console errors. That was one reading at commit 739ac8c, before the fix (the fix does not touch the tree code the main page uses). Its ms/step includes the time the main thread spins waiting on its helpers. 3.69 ms is well above the 2.14 ms the benchmark page measured for the same scene on 4 threads, and close to one thread (4.36 ms). The main page read it about 10 seconds into the scene while the benchmark times the start, and the main page is also drawing every frame, but I have not checked which of those explains the gap, so this one reading does not show threads helping the live page. (Settled since, see the next section.)

## Does the live page gain from threads?

Yes from about 2000 bodies up, no at 100. Measured 2026-12-23 on the Mac, one thread against 4, taking turns.

How the live page runs: Vercel sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, `crossOriginIsolated` read true on the live page in Chrome, and the panel said simd + threads on 4 threads. So it already uses them, and nothing about how it picks a build had to change.

- Machine: Intel Core i5-8259U @ 2.30GHz, 4 physical / 8 logical cores, 8 GB RAM, macOS 15.7.7. Chrome reports 4 cores, so 4 threads is what the page uses
- Browser: Chrome 159.0.8154.113, a visible 1280 x 800 window with a fresh profile
- One thread means the simd build, which is what the page falls back to without shared memory. The script gets it by making the browser claim one core, the page itself is not changed
- Same scene, seed 1, theta 0.7. The disk is at the bottom, the default and the top of its slider

### The real page

The live site at 0e18f8d, `node tools/thread_check.mjs https://gravity-sandbox-teal.vercel.app 5`. Every run is a fresh page load, 2.5 seconds to settle, then 5 seconds of reading. Who goes first swaps every round. ms per step and steps a second are the panel's own numbers, "work" is the time the page spends inside one animation frame, physics and drawing calls together (the GPU's own time is not in it), and p95 gap is the time between frames that 95% of frames beat.

The medians and the range are in the [README](../README.md#do-threads-help-the-live-page).

- 2000 bodies: the step is 1.8x faster, and a frame's work drops from about 11 ms to about 7 ms. Both sides sit at the screen's 60 fps and the full 120 steps a second, so nobody can see it
- 10,000 stars: 2.6x faster steps, 37.5 to 53.2 fps, 38 to 96 steps a second. Neither side keeps up with the 120 it asks for
- the collision at 8x: 180 to 372 steps a second. The 12 ms physics budget sets the pace there, and threads fit twice the steps in it
- 100 stars: 0.25 against 0.29 ms, and the ranges overlap. Not a difference either way

An earlier sitting the same day, five rounds at a load average of 3 to 5, gave the same picture: 4.87 to 2.51 ms on the 2000 star disk, 25.61 to 8.22 ms at 10,000, 5.49 to 2.84 ms on the collision, and 0.21 to 0.27 ms at 100 stars. It had no 8x rows.

The old question on this page, why the live page read 3.69 ms on 4 threads when the benchmark said 4.36 ms for one, most likely came from comparing two different pages. A step costs more on the live page than on the benchmark page whether it has one thread (5.65 against 4.51 ms) or 4 (3.14 against 1.51 ms). Compared with itself, the live page gains. Part of it is that the live page runs only a step or two and then waits for the next frame: at 8x, with several steps in a row, both sides got quicker per step. I did not work out why.

### The physics on its own

The Compare threads button on `bench.html`: no drawing, both builds do the same steps of the same scene, 12 rounds taking turns, on a local production build at 5bb5f8a. It then checks every position and velocity of the two against each other, and they matched bit for bit on all 12 rows. Each cell is the median of 12 rounds with the lowest and highest.

| Scene | Bodies | Page load | Load average | 1 thread, ms per step | 4 threads, ms per step | Faster by | Steps compared |
| --- | --- | --- | --- | --- | --- | --- | --- |
| disk 100 | 101 | 1 | 13.3 | 0.078 (0.070 to 0.081) | 0.059 (0.053 to 0.067) | 1.33x | 24000 |
| disk 100 | 101 | 2 | 11.5 | 0.075 (0.069 to 0.079) | 0.057 (0.053 to 0.065) | 1.32x | 24000 |
| disk 100 | 101 | 3 | 11.5 | 0.077 (0.069 to 0.079) | 0.057 (0.053 to 0.061) | 1.35x | 24000 |
| disk 2000 | 2001 | 1 | 13.3 | 3.720 (3.444 to 3.828) | 1.282 (1.167 to 1.506) | 2.90x | 660 |
| disk 2000 | 2001 | 2 | 11.5 | 3.526 (3.376 to 3.718) | 1.196 (1.162 to 1.406) | 2.95x | 720 |
| disk 2000 | 2001 | 3 | 11.5 | 3.536 (3.437 to 3.710) | 1.319 (1.158 to 1.498) | 2.68x | 696 |
| disk 10000 | 10001 | 1 | 13.3 | 25.781 (24.304 to 26.849) | 7.214 (6.891 to 7.991) | 3.57x | 96 |
| disk 10000 | 10001 | 2 | 11.5 | 25.082 (24.446 to 26.439) | 7.719 (6.959 to 8.071) | 3.25x | 96 |
| disk 10000 | 10001 | 3 | 11.5 | 25.964 (24.687 to 26.602) | 7.567 (6.968 to 8.284) | 3.43x | 96 |
| collision 2x1000 | 2002 | 1 | 13.3 | 4.511 (4.297 to 4.623) | 1.464 (1.407 to 1.629) | 3.08x | 528 |
| collision 2x1000 | 2002 | 2 | 11.5 | 4.479 (4.189 to 4.621) | 1.522 (1.403 to 1.652) | 2.94x | 540 |
| collision 2x1000 | 2002 | 3 | 11.5 | 4.702 (4.415 to 4.801) | 1.512 (1.396 to 1.636) | 3.11x | 540 |

About 1.3x at 101 bodies, 2.7x to 3.0x at 2001, 3.3x to 3.6x at 10,001 and 2.9x to 3.1x on the collision. In an earlier sitting with another job using 3 cores, two of the 12 rows came out far lower (0.52x at 101 bodies, 2.02x on the collision) and the rest agreed with these, so a busy machine can eat the gain on small scenes.

### Every run on the real page

Load is the machine's one minute load average just before the run. Other work was going on in the background the whole time, mostly file indexing.

| Scene | Threads | Round | Load | fps | p95 gap, ms | Work, ms | ms/step | Steps/s | Sim time at the end |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| disk, 100 stars | 1 | 1 | 6.3 | 60.0 | 18.5 | 1.3 | 0.26 | 120 | 1.80 |
| disk, 100 stars | 4 | 1 | 5.9 | 60.0 | 18.5 | 1.2 | 0.22 | 120 | 1.76 |
| disk, 100 stars | 4 | 2 | 5.7 | 60.0 | 18.5 | 1.3 | 0.29 | 120 | 1.74 |
| disk, 100 stars | 1 | 2 | 5.9 | 60.0 | 18.4 | 1.3 | 0.25 | 120 | 1.72 |
| disk, 100 stars | 1 | 3 | 5.3 | 60.0 | 18.5 | 1.3 | 0.26 | 120 | 1.72 |
| disk, 100 stars | 4 | 3 | 5.0 | 60.0 | 18.5 | 1.5 | 0.36 | 120 | 1.72 |
| disk, 100 stars | 4 | 4 | 5.2 | 60.0 | 18.4 | 1.3 | 0.28 | 120 | 1.71 |
| disk, 100 stars | 1 | 4 | 6.2 | 60.0 | 18.4 | 1.3 | 0.25 | 120 | 1.72 |
| disk, 100 stars | 1 | 5 | 5.9 | 60.0 | 18.5 | 1.3 | 0.24 | 120 | 1.71 |
| disk, 100 stars | 4 | 5 | 5.6 | 60.0 | 18.4 | 1.5 | 0.38 | 120 | 1.73 |
| disk, 2000 stars | 1 | 1 | 5.6 | 60.0 | 18.3 | 10.8 | 5.10 | 120 | 1.73 |
| disk, 2000 stars | 4 | 1 | 5.3 | 60.0 | 18.4 | 6.5 | 2.76 | 120 | 1.74 |
| disk, 2000 stars | 4 | 2 | 5.4 | 60.0 | 18.3 | 6.4 | 2.75 | 120 | 1.75 |
| disk, 2000 stars | 1 | 2 | 4.8 | 60.0 | 18.0 | 10.7 | 5.10 | 120 | 1.74 |
| disk, 2000 stars | 1 | 3 | 4.5 | 60.0 | 18.1 | 10.7 | 5.08 | 120 | 1.74 |
| disk, 2000 stars | 4 | 3 | 4.1 | 60.0 | 18.3 | 6.4 | 2.77 | 120 | 1.75 |
| disk, 2000 stars | 4 | 4 | 5.0 | 60.0 | 18.4 | 6.6 | 2.86 | 120 | 1.74 |
| disk, 2000 stars | 1 | 4 | 4.7 | 60.0 | 18.3 | 10.8 | 5.16 | 120 | 1.74 |
| disk, 2000 stars | 1 | 5 | 4.6 | 60.0 | 18.2 | 10.6 | 5.13 | 120 | 1.75 |
| disk, 2000 stars | 4 | 5 | 4.7 | 60.0 | 18.4 | 6.5 | 2.77 | 120 | 1.74 |
| disk, 10000 stars | 1 | 1 | 4.8 | 37.4 | 34.8 | 26.2 | 25.25 | 38 | 0.57 |
| disk, 10000 stars | 4 | 1 | 5.0 | 55.1 | 32.6 | 17.5 | 8.54 | 105 | 1.62 |
| disk, 10000 stars | 4 | 2 | 6.2 | 51.7 | 33.3 | 20.6 | 10.09 | 93 | 1.37 |
| disk, 10000 stars | 1 | 2 | 6.7 | 37.1 | 34.9 | 26.3 | 25.51 | 38 | 0.52 |
| disk, 10000 stars | 1 | 3 | 6.4 | 37.5 | 34.8 | 26.3 | 25.39 | 37 | 0.57 |
| disk, 10000 stars | 4 | 3 | 5.9 | 53.2 | 33.3 | 18.4 | 9.84 | 96 | 1.39 |
| disk, 10000 stars | 4 | 4 | 6.2 | 52.2 | 33.4 | 20.2 | 9.87 | 96 | 1.41 |
| disk, 10000 stars | 1 | 4 | 6.2 | 37.7 | 34.9 | 26.0 | 25.16 | 38 | 0.54 |
| disk, 10000 stars | 1 | 5 | 6.5 | 37.5 | 34.7 | 26.2 | 25.33 | 38 | 0.54 |
| disk, 10000 stars | 4 | 5 | 5.9 | 56.3 | 31.8 | 17.0 | 7.96 | 111 | 1.68 |
| collision, 2x1000 stars | 1 | 1 | 6.2 | 60.0 | 18.1 | 10.9 | 5.36 | 120 | 1.73 |
| collision, 2x1000 stars | 4 | 1 | 5.6 | 60.0 | 18.6 | 7.2 | 3.13 | 120 | 1.74 |
| collision, 2x1000 stars | 4 | 2 | 5.3 | 60.0 | 18.3 | 7.2 | 3.12 | 120 | 1.76 |
| collision, 2x1000 stars | 1 | 2 | 5.0 | 60.0 | 18.2 | 11.4 | 5.63 | 120 | 1.74 |
| collision, 2x1000 stars | 1 | 3 | 4.9 | 60.0 | 18.2 | 11.6 | 5.66 | 120 | 1.74 |
| collision, 2x1000 stars | 4 | 3 | 4.6 | 60.0 | 18.4 | 7.4 | 3.23 | 121 | 1.75 |
| collision, 2x1000 stars | 4 | 4 | 4.4 | 60.0 | 18.5 | 7.4 | 3.29 | 120 | 1.75 |
| collision, 2x1000 stars | 1 | 4 | 4.0 | 60.0 | 18.1 | 11.7 | 5.71 | 120 | 1.75 |
| collision, 2x1000 stars | 1 | 5 | 4.0 | 60.0 | 18.1 | 11.7 | 5.65 | 120 | 1.72 |
| collision, 2x1000 stars | 4 | 5 | 3.9 | 60.0 | 18.4 | 7.2 | 3.14 | 120 | 1.76 |
| collision at 8x speed | 1 | 1 | 3.6 | 60.0 | 18.6 | 14.9 | 4.76 | 180 | 2.62 |
| collision at 8x speed | 4 | 1 | 4.0 | 60.0 | 18.5 | 13.4 | 2.08 | 372 | 5.88 |
| collision at 8x speed | 4 | 2 | 4.0 | 60.0 | 18.3 | 13.5 | 2.07 | 373 | 5.97 |
| collision at 8x speed | 1 | 2 | 4.5 | 60.0 | 18.4 | 14.8 | 4.75 | 180 | 2.62 |
| collision at 8x speed | 1 | 3 | 4.4 | 60.0 | 18.4 | 14.9 | 4.73 | 180 | 2.61 |
| collision at 8x speed | 4 | 3 | 4.5 | 60.0 | 18.4 | 13.4 | 2.07 | 372 | 5.99 |
| collision at 8x speed | 4 | 4 | 5.0 | 60.0 | 18.4 | 13.6 | 2.08 | 373 | 5.98 |
| collision at 8x speed | 1 | 4 | 4.8 | 60.0 | 18.4 | 14.8 | 4.75 | 180 | 2.60 |
| collision at 8x speed | 1 | 5 | 4.7 | 60.0 | 18.5 | 14.8 | 4.75 | 180 | 2.61 |
| collision at 8x speed | 4 | 5 | 4.7 | 60.0 | 18.5 | 13.5 | 2.08 | 372 | 5.99 |

What this doesn't cover: one Mac, one browser, and only the first few seconds of each scene.

## Not measured

Safari, Firefox and phones. The page asks for the threaded build only when it is cross-origin isolated, so any browser that refuses shared memory gets the single thread SIMD build. I have not checked that Safari draws from views into shared memory.

## Windows desktop, up to 16 threads

The same benchmark page, on a second machine with more cores, to see whether the page should use every core or stop at 4.

- Machine: AMD Ryzen 7 3700X, 8 physical / 16 logical cores, 16 GB RAM, NVIDIA GeForce RTX 3060, Windows 10 Home
- Commit: 597f2a9, the live site (https://gravity-sandbox-teal.vercel.app/bench.html), cross-origin isolated
- WASM: the same three builds and flags as above, rebuilt on Windows with emcc 6.0.12
- Browser: Chrome 156, an automated window that was not in front. The benchmark times its steps with timers, not animation frames, so the frame slowdown Chrome puts on a background window (see [browser.md](browser.md)) does not apply to it
- `navigator.hardwareConcurrency` reported 16, so the threaded build was tried at 1, 2, 4, 8 and 16 threads
- Each number is the median of 3 page loads, the range is the lowest and highest. The third load was slower on every row, by up to about 1.8x, while the machine was short on memory. It moves the highest values, not the medians

| Scene | Bodies | plain | simd | mt, 4 threads | mt, 8 threads | mt, 16 threads |
| --- | --- | --- | --- | --- | --- | --- |
| disk, tree | 2001 | 2.82 ms | 3.16 ms (0.89x) | 1.23 ms (2.29x) | 0.99 ms (2.85x) | 0.94 ms (3.00x) |
| disk, tree | 10001 | 19.37 ms | 19.62 ms (0.99x) | 6.98 ms (2.78x) | 4.78 ms (4.05x) | 4.03 ms (4.81x) |
| galaxy collision, tree | 2002 | 3.67 ms | 3.96 ms (0.93x) | 1.73 ms (2.12x) | 1.18 ms (3.11x) | 0.98 ms (3.74x) |
| black hole and cluster, tree | 1001 | 3.15 ms | 3.10 ms (1.02x) | 1.08 ms (2.92x) | 0.65 ms (4.85x) | 0.62 ms (5.08x) |
| disk, brute force | 2001 | 14.11 ms | 5.50 ms (2.57x) | not threaded | not threaded | not threaded |

What I take from it:

- 16 threads is the fastest on every scene, so the page keeps using every core it is given on desktops. Past 8 the gain is small (5% to 19%), since 8 of the 16 are the second hardware thread on a core that is already busy
- SIMD again speeds up brute force (2.57x) and does nothing for the tree, the same as on the Mac
- The threaded build on 1 thread: disk 2001 2.91 ms, disk 10001 19.63 ms, collision 3.88 ms, cluster 3.04 ms

### Every run

ms per step, runs 1 / 2 / 3. Plain and simd are 1 thread.

| Build | Threads | Scene | Bodies | Run 1 | Run 2 | Run 3 |
| --- | --- | --- | --- | --- | --- | --- |
| plain | 1 | disk, tree | 2001 | 2.95 | 2.77 | 2.82 |
| plain | 1 | disk, tree | 10001 | 19.73 | 19.37 | 18.14 |
| plain | 1 | collision, tree | 2002 | 3.67 | 3.68 | 3.62 |
| plain | 1 | cluster, tree | 1001 | 2.98 | 3.15 | 3.49 |
| plain | 1 | disk, brute force | 2001 | 14.10 | 14.11 | 16.74 |
| simd | 1 | disk, tree | 2001 | 3.16 | 2.93 | 3.36 |
| simd | 1 | disk, tree | 10001 | 19.62 | 19.34 | 22.41 |
| simd | 1 | collision, tree | 2002 | 3.73 | 3.96 | 4.48 |
| simd | 1 | cluster, tree | 1001 | 2.84 | 3.10 | 3.69 |
| simd | 1 | disk, brute force | 2001 | 5.24 | 5.50 | 7.64 |
| mt | 1 | disk, tree | 2001 | 2.86 | 2.91 | 4.03 |
| mt | 2 | disk, tree | 2001 | 1.66 | 1.64 | 2.56 |
| mt | 4 | disk, tree | 2001 | 1.23 | 1.21 | 1.66 |
| mt | 8 | disk, tree | 2001 | 0.97 | 0.99 | 1.76 |
| mt | 16 | disk, tree | 2001 | 0.87 | 0.94 | 1.14 |
| mt | 1 | disk, tree | 10001 | 19.63 | 19.25 | 25.57 |
| mt | 2 | disk, tree | 10001 | 9.52 | 11.26 | 15.97 |
| mt | 4 | disk, tree | 10001 | 6.48 | 6.98 | 10.31 |
| mt | 8 | disk, tree | 10001 | 4.77 | 4.78 | 7.20 |
| mt | 16 | disk, tree | 10001 | 4.00 | 4.03 | 7.10 |
| mt | 1 | collision, tree | 2002 | 3.88 | 3.87 | 5.68 |
| mt | 2 | collision, tree | 2002 | 2.03 | 2.00 | 2.99 |
| mt | 4 | collision, tree | 2002 | 1.44 | 1.73 | 2.16 |
| mt | 8 | collision, tree | 2002 | 1.18 | 1.03 | 1.74 |
| mt | 16 | collision, tree | 2002 | 0.98 | 0.93 | 1.75 |
| mt | 1 | cluster, tree | 1001 | 3.04 | 2.86 | 5.24 |
| mt | 2 | cluster, tree | 1001 | 1.62 | 1.49 | 2.74 |
| mt | 4 | cluster, tree | 1001 | 1.08 | 0.96 | 1.70 |
| mt | 8 | cluster, tree | 1001 | 0.65 | 0.60 | 1.36 |
| mt | 16 | cluster, tree | 1001 | 0.62 | 0.55 | 1.38 |
| mt | 1 | disk, brute force | 2001 | 5.39 | 5.19 | 8.05 |

### Threads on the live page

The main page on the same machine, galaxy collision at 1x and theta 0.7, read from the panel about a second after load. Single readings, not medians.

| Where | Commit | Build | Threads | ms/step | steps/s |
| --- | --- | --- | --- | --- | --- |
| live site | 597f2a9 | simd + threads | 16 | 0.89 | 119 |
| `vite preview` of the production build | the review fixes, before they were committed | simd + threads | 16 | 1.31 | 119 |

Both are close to the benchmark's 0.98 ms on 16 threads and far under its 3.67 ms plain, so on this machine threads do help the live page. The Mac reading above, where they seemed not to, is settled in [its own section](#does-the-live-page-gain-from-threads).
