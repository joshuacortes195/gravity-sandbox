import createPlain from './wasm/sim.js';
import createSimd from './wasm/sim-simd.js';
import createMt from './wasm/sim-mt.js';
import type { Sim } from './wasm/sim';
import { PRESETS } from './presets';

// times every build of the physics on the same scenes, so the speedups come from one page in one browser
// open /bench.html and press run benchmark, it prints a table and leaves the raw numbers on window.bench

// how long steps run before timing starts, and how the timed steps are grouped
// safari first runs wasm through a quick compile and swaps in the fast one later, so the warmup goes by time
const WARMUP_MS = 1000;
const BATCHES = 15;
const STEPS_PER_BATCH = 5;
const THETA = 0.7;

// the scenes, all at their browser settings: which preset, how many bodies, tree or brute force
const CASES = [
  { label: 'disk 2000, tree', which: 4, n: 2000, brute: false },
  { label: 'disk 10000, tree', which: 4, n: 10000, brute: false },
  { label: 'collision 2x1000, tree', which: 2, n: 1000, brute: false },
  { label: 'cluster 1000, tree', which: 3, n: 1000, brute: false },
  { label: 'disk 2000, brute force', which: 4, n: 2000, brute: true },
];

interface Row {
  build: string;
  threads: number;
  scene: string;
  bodies: number;
  msPerStep: number;
}

const out = document.getElementById('out')!;
const rows: Row[] = [];

// gives the page a moment to breathe between runs, so the text updates and finished workers get handed back
const pause = () => new Promise((r) => setTimeout(r, 50));

// middle value of a list
function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

// loads one scene into one build, warms it up, then times batches of steps and keeps the median
function time(sim: Sim, c: (typeof CASES)[number]) {
  const p = PRESETS[c.which];
  sim._load_scene(c.which, c.n, 1, p.eps, THETA);
  const run = (steps: number) =>
    c.brute ? sim._advance_brute(steps, p.dt, p.eps) : sim._advance(steps, p.dt, p.eps, THETA);
  for (const t0 = performance.now(); performance.now() - t0 < WARMUP_MS; ) run(1);
  const perStep: number[] = [];
  for (let b = 0; b < BATCHES; b++) {
    const t0 = performance.now();
    run(STEPS_PER_BATCH);
    perStep.push((performance.now() - t0) / STEPS_PER_BATCH);
  }
  return { bodies: sim._body_count(), ms: median(perStep) };
}

// the table so far, one line per run
function show(status: string) {
  const lines = rows.map(
    (r) =>
      `${r.build.padEnd(5)} ${String(r.threads).padStart(2)}  ${r.scene.padEnd(24)} ${String(r.bodies).padStart(6)}  ${r.msPerStep.toFixed(2).padStart(8)} ms/step`,
  );
  out.textContent = [
    `${navigator.userAgent}`,
    `cross-origin isolated: ${crossOriginIsolated}, logical cores: ${navigator.hardwareConcurrency}`,
    `theta ${THETA}, median of ${BATCHES} batches of ${STEPS_PER_BATCH} steps after ${WARMUP_MS} ms of warmup`,
    '',
    ...lines,
    '',
    status,
  ].join('\n');
}

// the buttons that start a run, both are greyed out until the run is over
const runButton = document.getElementById('run') as HTMLButtonElement;
const compareButton = document.getElementById('compare') as HTMLButtonElement;
const lockButtons = (on: boolean) => (runButton.disabled = compareButton.disabled = on);

// one built sim per build, kept between runs so a second run does not start the threads again
const sims = new Map<string, Sim>();

// runs every build on every scene and prints the table, only when the button is pressed
async function runBench() {
  lockButtons(true);
  rows.length = 0;
  try {
    // thread counts to try on the threaded build: 1, 2, 4, ... up to the core count
    const threadCounts: number[] = [];
    for (let k = 1; k <= navigator.hardwareConcurrency; k *= 2) threadCounts.push(k);

    // every build on every scene, the threaded one at each thread count (brute force is not threaded)
    const builds: [string, () => Promise<Sim>][] = [
      ['plain', createPlain],
      ['simd', createSimd],
    ];
    if (crossOriginIsolated) builds.push(['mt', createMt]);

    for (const [name, create] of builds) {
      // reuses the sim from an earlier run if there is one
      const sim = sims.get(name) ?? (await create());
      sims.set(name, sim);
      for (const c of CASES) {
        for (const k of name === 'mt' && !c.brute ? threadCounts : [1]) {
          show(`running ${name} x${k} on ${c.label}...`);
          // stops the old helpers and lets their workers go back to the pool before asking for new ones
          if (name === 'mt') sim._threads(1);
          await pause();
          if (name === 'mt') sim._threads(k);
          const { bodies, ms } = time(sim, c);
          rows.push({ build: name, threads: k, scene: c.label, bodies, msPerStep: ms });
        }
      }
      if (name === 'mt') sim._threads(1);
    }

    show('done');
    // raw numbers for copying into results/
    (window as unknown as { bench: unknown }).bench = {
      userAgent: navigator.userAgent,
      crossOriginIsolated,
      cores: navigator.hardwareConcurrency,
      theta: THETA,
      rows,
    };
  } finally {
    lockButtons(false);
  }
}

// the scenes for one thread against all of them: the disk at the bottom, default and top of its slider, and the scene the page opens on
const COMPARE = [
  { label: 'disk 100', which: 4, n: 100 },
  { label: 'disk 2000', which: 4, n: 2000 },
  { label: 'disk 10000', which: 4, n: 10000 },
  { label: 'collision 2x1000', which: 2, n: 1000 },
];
const ROUNDS = 12;
// how long one thread should take per round, the step count is picked from it
const ROUND_MS = 200;

// the two builds the sim page picks between, one thread with simd and every core, taking turns on the same steps of the same scene
async function compareThreads() {
  lockButtons(true);
  (window as unknown as { compared: unknown }).compared = null;
  const lines: string[] = [];
  const raw: unknown[] = [];
  const say = (status: string) =>
    (out.textContent = [
      navigator.userAgent,
      `cross-origin isolated: ${crossOriginIsolated}, threads: ${navigator.hardwareConcurrency}, theta ${THETA}`,
      `ms per step, median of ${ROUNDS} rounds taking turns, lowest to highest in brackets`,
      '',
      ...lines,
      '',
      status,
    ].join('\n'));
  try {
    // without shared memory there is nothing to compare
    if (!crossOriginIsolated) {
      say('this page is not cross-origin isolated, so the browser allows no threads here');
      return;
    }
    const one = sims.get('simd') ?? (await createSimd());
    sims.set('simd', one);
    const many = sims.get('mt') ?? (await createMt());
    sims.set('mt', many);
    many._threads(1);
    await pause();
    many._threads(navigator.hardwareConcurrency);

    for (const c of COMPARE) {
      say(`running ${c.label}...`);
      await pause();
      const p = PRESETS[c.which];
      const start = (sim: Sim) => sim._load_scene(c.which, c.n, 1, p.eps, THETA);
      const timed = (sim: Sim, steps: number) => {
        const t0 = performance.now();
        sim._advance(steps, p.dt, p.eps, THETA);
        return (performance.now() - t0) / steps;
      };
      // warms both up, then sizes a round from the one thread speed
      let perStep = 1;
      for (const sim of [many, one]) {
        start(sim);
        for (const t0 = performance.now(); performance.now() - t0 < WARMUP_MS; ) perStep = timed(sim, 5);
        start(sim);
      }
      const steps = Math.min(2000, Math.max(5, Math.round(ROUND_MS / perStep)));

      // both do the same steps every round, and who goes first swaps
      const ones: number[] = [];
      const manys: number[] = [];
      for (let r = 0; r < ROUNDS; r++) {
        if (r % 2) manys.push(timed(many, steps));
        ones.push(timed(one, steps));
        if (r % 2 === 0) manys.push(timed(many, steps));
        await pause();
      }

      // same scene, same steps, so every position should match to the last bit
      const n = one._body_count();
      const bits = (sim: Sim, at: number) => new Int32Array(sim.HEAPF32.buffer, at, n);
      const same = (['_pos_x', '_pos_y', '_pos_z', '_vel_x', '_vel_y', '_vel_z'] as const).every((k) => {
        const a = bits(one, one[k]());
        const b = bits(many, many[k]());
        return a.every((v, i) => v === b[i]);
      });

      const cell = (xs: number[]) => `${median(xs).toFixed(3)} (${Math.min(...xs).toFixed(3)} to ${Math.max(...xs).toFixed(3)})`;
      lines.push(
        `${c.label.padEnd(17)} ${String(n).padStart(6)} bodies  1 thread ${cell(ones)}  ${navigator.hardwareConcurrency} threads ${cell(manys)}  ${(median(ones) / median(manys)).toFixed(2)}x  ${steps * ROUNDS} steps, results ${same ? 'identical' : 'DIFFERENT'}`,
      );
      raw.push({ scene: c.label, bodies: n, steps, ones, manys, same });
    }
    many._threads(1);
    say('done');
  } finally {
    // raw numbers for copying into results/
    (window as unknown as { compared: unknown }).compared = raw;
    lockButtons(false);
  }
}

// starts a run on click
runButton.addEventListener('click', () => void runBench());
compareButton.addEventListener('click', () => void compareThreads());
