# Gravity Sandbox

A gravity N-body simulation that runs in the browser. The physics is written in C++ and compiled to WebAssembly, and three.js draws the bodies.

**Live demo: [gravity-sandbox-teal.vercel.app](https://gravity-sandbox-teal.vercel.app/)**

The physics core has brute force gravity with softening, a Barnes-Hut octree for large scenes, a leapfrog integrator, and energy and momentum checks, with 44 tests. The browser build uses SIMD and splits the tree walk across threads when the page allows it. In the browser you can pick one of five scenes, change the speed, the tree accuracy and the number of stars, click to drop in a new body, and watch a live energy drift readout.

![Two galaxies mid collision, tidal tails of stars streaming off both of them](docs/images/collision.jpg)

| ![The solar system scene, planets lit by the sun with their orbits drawn behind them](docs/images/solar.jpg) | ![The black hole close up, its gas disk bent over the shadow](docs/images/black-hole.jpg) |
| --- | --- |

How it was built, what I measured and what went wrong along the way is in [docs/write-up.md](docs/write-up.md).

## Numbers so far

On a two-body orbit run for 1000 orbits (a million steps), total energy stays within about 2 parts in 10,000 of where it started. Halving the timestep cuts the energy error by 3.99, which matches what a second order integrator should do. The full table and how I measured it are in [results/energy-drift.md](results/energy-drift.md).

Barnes-Hut against brute force, one force pass on one thread, theta 0.5, bodies spread evenly through a ball:

| Bodies | Brute force | Barnes-Hut | Speedup | Mean force error |
| --- | --- | --- | --- | --- |
| 1000 | 1.499 ms | 3.704 ms | 0.40x | 0.65% |
| 3000 | 14.093 ms | 17.104 ms | 0.82x | 0.68% |
| 10,000 | 164.945 ms | 76.207 ms | 2.16x | 0.61% |
| 30,000 | 1527.296 ms | 311.048 ms | 4.91x | 0.59% |

The tree pulls ahead somewhere between 3000 and 10,000 bodies. Brute force here is the SIMD version, which does 4 bodies per instruction. Other values of theta, a clustered scene and the worst-body errors are in [results/benchmarks.md](results/benchmarks.md).

In the browser (Chrome 155 on the same Intel Mac), with the phase 3 build (one thread, no SIMD), a disk of 2000 stars runs at 60 fps, the screen's limit, with 120 physics steps a second at a median 3.42 ms each, using Barnes-Hut at theta 0.7. Details in [results/browser.md](results/browser.md).

SIMD makes brute force 2.44x faster in Chrome (18.71 to 7.66 ms per step at 2001 bodies), and 4 threads make the tree 3.26x faster on a 10,000 star disk (24.55 to 7.54 ms per step). SIMD does nothing for the tree walk. Details in [results/speedups.md](results/speedups.md).

Each scene's timestep and softening were picked by running it natively and watching the energy. Over the runs in [results/presets.md](results/presets.md) the worst energy drift was:

| Scene | Bodies | Worst energy drift |
| --- | --- | --- |
| Solar system | 6 | 6.7e-06 over two orbits of the outer planet |
| Figure-eight | 3 | 5.3e-06 over ten periods |
| Galaxy collision | 2002 | 6.7e-04 through the crash, to t = 15 |
| Black hole vs cluster | 1001 | 1.4e-03 through the first close pass, to t = 10 |
| Disk galaxy | 2001 | 1.5e-05 to t = 10 |

## Do threads help the live page?

Yes, once there are a couple of thousand stars. The live page already runs on threads: Vercel sends the two headers browsers want before they allow shared memory, `crossOriginIsolated` is true there, and desktop Chrome gets the SIMD + threads build. I timed the page with one thread and with 4, taking turns, 5 runs each (Chrome 159, 4 core Intel Mac, 2026-12-23). Medians, lowest to highest in brackets:

| Scene | Threads | Physics step | Work per frame | fps | Steps a second |
| --- | --- | --- | --- | --- | --- |
| Disk, 100 stars | 1 | 0.25 ms (0.24 to 0.26) | 1.3 ms | 60 | 120 |
| | 4 | 0.29 ms (0.22 to 0.38) | 1.3 ms | 60 | 120 |
| Disk, 2000 stars | 1 | 5.10 ms (5.08 to 5.16) | 10.7 ms | 60 | 120 |
| | 4 | 2.77 ms (2.75 to 2.86) | 6.5 ms | 60 | 120 |
| Disk, 10,000 stars | 1 | 25.33 ms (25.16 to 25.51) | 26.2 ms | 37.5 (37.1 to 37.7) | 38 |
| | 4 | 9.84 ms (7.96 to 10.09) | 18.4 ms | 53.2 (51.7 to 56.3) | 96 |
| Collision, the opening scene | 1 | 5.65 ms (5.36 to 5.71) | 11.6 ms | 60 | 120 |
| | 4 | 3.14 ms (3.12 to 3.29) | 7.2 ms | 60 | 120 |
| Collision at 8x speed | 1 | 4.75 ms (4.73 to 4.76) | 14.8 ms | 60 | 180 |
| | 4 | 2.08 ms (2.07 to 2.08) | 13.5 ms | 60 | 372 |

At the settings the page opens with you can't see the difference: one thread already holds 60 fps and full speed, and threads only free up time in each frame. You see it when you ask for more. 10,000 stars run 2.5 times faster and smoother, and the collision at 8x runs twice as fast. At 100 stars there is nothing to gain. Both sides land on exactly the same positions and velocities, bit for bit.

To repeat it (Node 22 and Chrome, nothing to install, about 8 minutes):

```bash
# the real page, 5 rounds of one thread against every core
node tools/thread_check.mjs https://gravity-sandbox-teal.vercel.app 5
```

For the physics alone, open `/bench.html` and press Compare threads. The how, the load on the machine and every run are in [results/speedups.md](results/speedups.md#does-the-live-page-gain-from-threads).

## What it does

- Simulates thousands of stars, planets and black holes pulling on each other
- Comes with five scenes: a mini solar system, the figure-eight three-body orbit, a galaxy collision, a black hole tearing apart a star cluster, and a single disk galaxy
- Opens inside the scene: on the first visit its stars hang in the dark around you, then fall into the two galaxies while the camera pulls back, in under 3 seconds. Only the drawing is staged, the sim runs underneath from its real start. Any key, press or scroll skips it, a refresh doesn't repeat it, and it stays off with reduced motion or on a link with a `?` or `#` in it
- Tells you what to look for in each scene, one line along the bottom
- Has a control panel for pause, speed, tree accuracy (theta) and the number of stars. Space pauses, and the panel folds away
- Picks the fastest build the browser allows (threads, then SIMD, then plain) and only downloads that one
- Has a phone layout with touch controls, fewer stars, one thread and the panel folded up to start. I have not tested it on real phones yet
- Lets you click anywhere to drop in a new body on a circular orbit
- Shows a live energy drift readout so you can see how accurate the simulation is while it runs
- Draws the black hole the way a camera near it would see it, by tracing the light near it through the hole's gravity: a black shadow, a photon ring at its edge, and the stars behind it bent into arcs. A glowing gas disk is drawn around it too, and you see it from the side so it crosses in front of the shadow. The disk is only a picture, it has no mass and the sim never sees it. Only the drawing uses relativity, the gravity is still Newton's
- Colors each star by its speed (slow orange, typical white, fast blue), with an optional glow and motion trails. Around each star the page draws faint gas and eight made up companion stars, so a galaxy of 1000 bodies looks like a galaxy and not like 1000 dots. They have no mass, the body count never includes them, and the "gas and extra stars" switch takes them away. Glow starts off on phones
- Draws the solar system and the figure-eight as planets and suns, lit from the right side, with their orbits behind them, under a Milky Way sky. That's only drawing too, and the planets are far bigger than they should be so you can see them

The full plan is in [docs/plan.md](docs/plan.md). My notes on the physics are in [docs/physics-notes.md](docs/physics-notes.md).

## Build and test

You need CMake 3.20 or newer and a C++17 compiler (clang or gcc). On Windows, build in WSL, since MSVC does not take the `-Wextra` flag.

```bash
cmake -S . -B build
cmake --build build
ctest --test-dir build --output-on-failure
```

To run the two-body orbit and print its energy drift:

```bash
# speed scale (1 is circular), steps per orbit, orbits
./build/run_scene 1 1000 100
```

To run one of the browser's scenes natively and print its energy drift:

```bash
# scene (solar, eight, collision, cluster, disk), stars, dt, softening, theta, time, checkpoints
./build/preset_check collision 1000 0.002 0.05 0.7 15 6
```

To time brute force against Barnes-Hut (takes about a minute and rewrites the two benchmark files):

```bash
# output folder, commit, machine description
./build/benchmark results $(git rev-parse --short HEAD) "my machine"
```

## Run it in the browser

You need [emsdk](https://emscripten.org/docs/getting_started/downloads.html) and Node. The compiled `sim.js` and `sim.wasm` are committed in `web/src/wasm/`, so the web app runs without emsdk unless you change the C++.

```bash
# rebuild the wasm module after changing core/ or wasm/
source ~/emsdk/emsdk_env.sh
emcmake cmake -S . -B build-wasm
cmake --build build-wasm

# start the dev server
cd web
npm install
npm run dev
```

To check the opening in real Chrome (once per session, every way to skip it, reduced motion, and that the bodies are the same with and without it):

```bash
cd web && npm run build && npx vite preview --port 4173 &
node tools/entrance_check.mjs http://localhost:4173          # pass or fail
node tools/entrance_check.mjs http://localhost:4173 timing   # load time and frame rate
```

## Layout

| Folder | What is in it |
| --- | --- |
| `core/` | The C++ physics core |
| `tests/` | Native tests, written with doctest |
| `tools/` | `run_scene`, a small CLI that runs the two-body orbit and prints energy drift, `benchmark`, which times brute force against Barnes-Hut, `disk_check` for disk stability `preset_check` for each browser scene's energy drift, `thread_check.mjs`, which times the live page on one thread and on every core, and `entrance_check.mjs`, which checks the opening |
| `wasm/` | The functions the web page calls into the C++ core |
| `web/` | The Vite + TypeScript app that draws the sim with three.js |
| `third_party/` | The doctest header |
| `docs/` | The plan and my physics notes |
| `results/` | Measured numbers and how each one was measured |
