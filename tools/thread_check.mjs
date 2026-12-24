// measures the sim page in real chrome with one thread and with every core, taking turns, and prints every run
// needs node 22 and chrome, nothing to install
//   node tools/thread_check.mjs [site] [rounds]        the real page: frame rate, steps a second, time per step
//   node tools/thread_check.mjs [site] [rounds] bench  the physics alone, by pressing compare threads on bench.html
import { loadavg } from 'node:os';
import { openChrome, sleep } from './chrome.mjs';

const site = (process.argv[2] ?? 'https://gravity-sandbox-teal.vercel.app').replace(/\/$/, '');
const rounds = Number(process.argv[3] ?? 5);
const benchOnly = process.argv[4] === 'bench';

// how long a scene runs before the reading starts, and how long the reading takes
const SETTLE_MS = 2500;
const READ_MS = 5000;

// what gets measured: a scene tab, and the key that sends the stars slider to its bottom or top (none leaves the default). fast turns the speed up to 8x
const CASES = [
  { label: 'disk, 100 stars', scene: 'Disk galaxy', key: 'Home' },
  { label: 'disk, 2000 stars', scene: 'Disk galaxy', key: null },
  { label: 'disk, 10000 stars', scene: 'Disk galaxy', key: 'End' },
  { label: 'collision, 2x1000 stars', scene: 'Galaxy collision', key: null },
  { label: 'collision at 8x speed', scene: 'Galaxy collision', key: null, fast: true },
];

const sorted = (xs) => [...xs].sort((a, b) => a - b);
const median = (xs) => {
  const s = sorted(xs);
  const half = s.length >> 1;
  return s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2;
};
const load = () => loadavg()[0].toFixed(1);

// runs before the page's own code: makes the browser claim one core when asked, which puts the page on its one thread
// build, and times every animation frame
const inject = (oneThread) => `
  ${oneThread ? "Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: () => 1 });" : ''}
  window.frameLog = { gaps: [], work: [], last: 0, on: false };
  const ask = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (draw) => ask((now) => {
    const log = window.frameLog;
    const t0 = performance.now();
    draw(now);
    if (log.on) { log.work.push(performance.now() - t0); if (log.last) log.gaps.push(now - log.last); log.last = now; }
  });
`;

// picks the scene and star count, waits for it to settle, then reads the frames and the page's own panel for a while
const read = (c) => `(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  while (!document.querySelector('.readouts')) await wait(100);
  [...document.querySelectorAll('.scene-tabs button')].find((b) => b.textContent === ${JSON.stringify(c.scene)}).click();
  await wait(100);
  if (${JSON.stringify(c.key)}) document.querySelector('[role=slider][aria-label^=stars]')
    .dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(c.key)}, bubbles: true }));
  if (${c.fast === true}) document.querySelector('[role=slider][aria-label="simulation speed"]')
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  await wait(${SETTLE_MS});
  const panel = () => Object.fromEntries([...document.querySelectorAll('.readouts dt')].map((d) => [d.textContent, d.nextSibling.textContent]));
  const log = window.frameLog;
  const steps = [], ms = [];
  log.on = true;
  for (const t0 = performance.now(); performance.now() - t0 < ${READ_MS}; ) {
    await wait(500);
    const p = panel();
    steps.push(parseFloat(p['steps/s']));
    ms.push(parseFloat(p.physics));
  }
  log.on = false;
  const p = panel();
  return { gaps: log.gaps, work: log.work, steps, ms, bodies: p.bodies, build: p.build, threads: p.threads, simTime: p['sim time'], isolated: crossOriginIsolated, visible: document.visibilityState };
})()`;

const chrome = await openChrome(['--window-size=1280,800']);

// opens a tab, runs one script in it and closes it again
async function inTab(url, before, script) {
  const tab = await chrome.openTab({ before });
  await tab.go(url);
  await sleep(1000);
  const answer = await tab.run(script);
  await tab.close();
  return answer;
}

// presses compare threads on the benchmark page and hands back its text once it is done
const pressCompare = `(async () => {
  document.getElementById('compare').click();
  while (!window.compared) await new Promise((r) => setTimeout(r, 200));
  return document.getElementById('out').textContent;
})()`;

try {
  console.log(`${chrome.version}, ${site}, load at the start ${load()}`);

  if (benchOnly) {
    for (let r = 1; r <= rounds; r++) {
      const before = load();
      console.log(`\npage load ${r}, load average ${before} before\n${await inTab(`${site}/bench.html`, '', pressCompare)}\nload average ${load()} after`);
    }
  } else {
    console.log('scene | threads | round | load | fps | frame gap p95 ms | page work ms | ms/step | steps/s | sim time');
    for (const c of CASES) {
      const runs = { one: [], many: [] };
      for (let r = 0; r < rounds; r++) {
        // swaps who goes first every round, so a slow patch doesn't always land on the same side
        for (const side of r % 2 ? ['many', 'one'] : ['one', 'many']) {
          const before = load();
          const d = await inTab(`${site}/?plain`, inject(side === 'one'), read(c));
          const row = {
            fps: 1000 / (d.gaps.reduce((a, b) => a + b, 0) / d.gaps.length),
            p95: sorted(d.gaps)[Math.floor(d.gaps.length * 0.95)],
            work: median(d.work),
            ms: median(d.ms),
            steps: median(d.steps),
          };
          runs[side].push(row);
          console.log(`${c.label} | ${d.threads} (${d.build}${d.isolated ? ', isolated' : ', not isolated'}, ${d.visible}) | ${r + 1} | ${before} | ${row.fps.toFixed(1)} | ${row.p95.toFixed(1)} | ${row.work.toFixed(1)} | ${row.ms.toFixed(2)} | ${row.steps.toFixed(0)} | ${d.simTime}`);
        }
      }
      // middle run and the lowest and highest, for each side
      for (const [side, rows] of Object.entries(runs)) {
        const cell = (key, digits) => {
          const s = sorted(rows.map((x) => x[key]));
          return `${median(s).toFixed(digits)} (${s[0].toFixed(digits)} to ${s.at(-1).toFixed(digits)})`;
        };
        console.log(`  ${c.label}, ${side === 'one' ? 'one thread' : 'all cores'}: fps ${cell('fps', 1)}, p95 gap ${cell('p95', 1)}, work ${cell('work', 1)}, ms/step ${cell('ms', 2)}, steps/s ${cell('steps', 0)}`);
      }
    }
  }
} finally {
  await chrome.close();
}
