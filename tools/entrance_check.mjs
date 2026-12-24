// checks the way in on a running copy of the page, in real chrome. needs node 22 and chrome, nothing to install
//   node tools/entrance_check.mjs [site]          every check, pass or fail
//   node tools/entrance_check.mjs [site] timing   load time with and without it, and the frame rate while it plays
//   ONLY=refresh in front runs just the checks with that word in their name
import { loadavg } from 'node:os';
import { openChrome, sleep } from './chrome.mjs';

const site = (process.argv[2] ?? 'http://localhost:4173').replace(/\/$/, '');
const timing = process.argv[3] === 'timing';
const DESK = { w: 1440, h: 900 };
const PHONE = { w: 390, h: 844, touch: true };

// runs before the page: notes when the entrance comes and goes, when the panel shows, every frame, what the entrance
// leaves listening, and a fingerprint of every body array that goes to the gpu
const watch = `
  window.seen = { on: 0, off: 0, ready: 0, frames: [], listening: 0, prints: [] };
  addEventListener('DOMContentLoaded', () => new MutationObserver(() => {
    const s = window.seen, now = performance.now(), playing = document.body.classList.contains('entering');
    if (playing && !s.on) s.on = now;
    if (!playing && s.on && !s.off) s.off = now;
    if (!s.ready && document.querySelector('.scene-tabs, .panel header button')) s.ready = now;
  }).observe(document.body, { attributes: true, childList: true, subtree: true }));
  const ask = requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (f) => ask((t) => { window.seen.frames.push(performance.now()); f(t); });
  for (const [name, by] of [['addEventListener', 1], ['removeEventListener', -1]]) {
    const real = window[name].bind(window);
    window[name] = (type, f, o) => { if (['pointerdown', 'wheel', 'keydown'].includes(type) && (o === true || o?.capture)) window.seen.listening += by; return real(type, f, o); };
  }
  for (const name of ['bufferData', 'bufferSubData']) {
    const real = WebGL2RenderingContext.prototype[name];
    WebGL2RenderingContext.prototype[name] = function (...a) {
      const data = a.find((x) => x instanceof Float32Array);
      if (data?.length === 2002 && window.seen.prints.length < 6000) {
        const bits = new Int32Array(data.buffer, data.byteOffset, data.length);
        let h = 7;
        for (let i = 0; i < bits.length; i++) h = (Math.imul(h, 31) + bits[i]) | 0;
        window.seen.prints.push(h);
      }
      return real.apply(this, a);
    };
  }
`;

const chrome = await openChrome(['--headless=new', '--window-size=1440,900']);

// opens the page in a fresh tab, which is a fresh browser session as far as the page can tell
async function visit(path = '/', { size = DESK, before = '', still = false } = {}) {
  const tab = await chrome.openTab({ before: watch + before, size });
  if (still) await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await tab.go(site + path);
  await until(tab, 'window.seen && seen.ready > 0 && seen.frames.length > 0');
  return tab;
}
async function until(tab, what, ms = 25_000) {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(30)) if (await tab.run(what)) return true;
  throw new Error(`waited too long for: ${what}`);
}
const playing = (tab) => tab.run("document.body.classList.contains('entering')");
const mouse = async (tab, x, y) => {
  for (const type of ['mousePressed', 'mouseReleased']) await tab.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
};
const key = async (tab, code, k) => {
  for (const type of ['keyDown', 'keyUp']) await tab.send('Input.dispatchKeyEvent', { type, code, key: k, windowsVirtualKeyCode: k.charCodeAt(0) });
};
const bodies = (tab) => tab.run("document.querySelector('.readouts dd').textContent");
const label = (tab) => tab.run("document.querySelector('.buttons button').innerText.trim()");

let failed = 0;
async function check(name, work) {
  if (process.env.ONLY && !new RegExp(process.env.ONLY).test(name)) return;
  let tab;
  try {
    tab = await work();
    if (tab.errors.length) throw new Error(tab.errors.join('\n'));
    console.log(`pass  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${err.message}`);
  }
  await tab?.close();
}
const must = (ok, what) => {
  if (!ok) throw new Error(what);
};

async function checks() {
  for (const [name, size] of [['desktop', DESK], ['phone', PHONE]]) {
    await check(`plays on the first visit, ends by itself and leaves nothing behind, ${name}`, async () => {
      const t = await visit('/', { size });
      must(await playing(t), 'it never started');
      must(await t.run("document.activeElement === document.body && !document.querySelector('.entering [inert]')"), 'focus or the page is held');
      await until(t, 'seen.off > 0');
      must((await t.run('seen.off - seen.on')) < 5200, 'ran past the time limit');
      must((await t.run('seen.listening')) === 0, 'left a listener behind');
      must((await t.run("document.querySelectorAll('canvas').length")) === 1, 'left a canvas behind');
      must(await t.run('document.documentElement.scrollWidth <= innerWidth'), 'sideways scroll');
      return t;
    });
  }
  await check('a refresh does not play it again', async () => {
    const t = await visit();
    await until(t, 'seen.off > 0');
    await t.send('Page.reload');
    await sleep(500);
    await until(t, 'window.seen && seen.ready > 0 && seen.frames.length > 5');
    must((await t.run('seen.on')) === 0, 'it played twice');
    return t;
  });
  await check('a key skips it and still does its job (space pauses)', async () => {
    const t = await visit();
    must(await playing(t), 'it never started');
    await key(t, 'Space', ' ');
    must(!(await playing(t)), 'still playing');
    await sleep(700);
    must((await label(t)) === 'play', 'space did not pause');
    must((await t.run('seen.listening')) === 0, 'left a listener behind');
    return t;
  });
  await check('a tap on the scene skips it without dropping a body, the next tap drops one', async () => {
    const t = await visit();
    must(await playing(t), 'it never started');
    await mouse(t, 900, 500);
    must(!(await playing(t)), 'still playing');
    await sleep(1200);
    must((await bodies(t)) === '2002', 'the skip dropped a body');
    await mouse(t, 900, 500);
    await until(t, "document.querySelector('.readouts dd').textContent === '2003'", 5000);
    return t;
  });
  await check('a press where the panel is still hidden only skips it, and does not reach the hidden control', async () => {
    const t = await visit();
    must(await playing(t), 'it never started');
    must((await t.run("getComputedStyle(document.querySelector('.panel')).pointerEvents")) === 'none', 'the hidden panel takes presses');
    await mouse(t, 120, 236);
    must(!(await playing(t)), 'still playing');
    await sleep(1200);
    must((await bodies(t)) === '2002', 'the press reached a scene button nobody could see');
    must((await t.run("getComputedStyle(document.querySelector('.panel')).opacity")) === '1', 'the panel did not come up');
    return t;
  });
  await check('pressing a control once the panel is up skips it and presses the control, and the next scene tap works', async () => {
    const t = await visit();
    await until(t, "document.body.classList.contains('slowing')");
    const at = JSON.parse(await t.run("(() => { const r = [...document.querySelectorAll('.scene-tabs button')].find((b) => b.textContent === 'Disk galaxy').getBoundingClientRect(); return JSON.stringify([r.x + r.width / 2, r.y + r.height / 2]); })()"));
    await mouse(t, ...at);
    must(!(await playing(t)), 'still playing');
    await until(t, "document.querySelector('.readouts dd').textContent === '2001'", 5000);
    await mouse(t, 900, 500);
    await until(t, "document.querySelector('.readouts dd').textContent === '2002'", 5000);
    return t;
  });
  await check('scrolling skips it, and the zoom it asked for stays', async () => {
    // reads how far the camera is from the middle out of the view matrix the page draws with
    const eye = `const send = WebGL2RenderingContext.prototype.uniformMatrix4fv; const names = new WeakMap(); const find = WebGL2RenderingContext.prototype.getUniformLocation;
      WebGL2RenderingContext.prototype.getUniformLocation = function (p, n) { const at = find.call(this, p, n); if (at) names.set(at, n); return at; };
      WebGL2RenderingContext.prototype.uniformMatrix4fv = function (at, t, v, ...x) { if (at && names.get(at) === 'viewMatrix' && Math.hypot(v[12], v[13], v[14]) > 0.5) window.seen.eye = Math.hypot(v[12], v[13], v[14]); return send.call(this, at, t, v, ...x); };`;
    const t = await visit('/', { before: eye });
    must(await playing(t), 'it never started');
    for (let i = 0; i < 6; i++) await t.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 900, y: 500, deltaX: 0, deltaY: 240 });
    await until(t, "!document.body.classList.contains('entering')", 400);
    await sleep(1500);
    const now = await t.run('seen.eye');
    must(now > 6.5, `the camera is ${now} away, it should be further out than the 6 it starts at`);
    must((await t.run('seen.listening')) === 0, 'cleaned up twice or not at all');
    console.log(`      zoomed out from 6 to ${now.toFixed(2)} and stayed there`);
    return t;
  });
  for (const path of ['/?scene=disk', '/#disk']) {
    await check(`a link with something to say skips it (${path})`, async () => {
      const t = await visit(path);
      must((await t.run('seen.on')) === 0, 'it played');
      return t;
    });
  }
  await check('reduced motion gets the page as it is', async () => {
    const t = await visit('/', { still: true });
    must((await t.run('seen.on')) === 0, 'it played');
    return t;
  });
  // two ways to break it: the browser refuses storage, and the page refuses the class it sets
  for (const [how, before] of [
    ['storage is blocked', "Storage.prototype.getItem = () => { throw new Error('blocked'); };"],
    ['it throws while starting', "const add = DOMTokenList.prototype.add; DOMTokenList.prototype.add = function (...a) { if (a.includes('entering')) throw new Error('broken'); return add.apply(this, a); };"],
  ]) {
    await check(`the page works when ${how}`, async () => {
      const t = await visit('/', { before });
      must(!(await playing(t)), 'stuck in the entrance');
      await until(t, "parseFloat([...document.querySelectorAll('.readouts dd')][6].textContent) > 0.05", 8000);
      must((await t.run('seen.listening')) === 0, 'left a listener behind');
      await mouse(t, 900, 500);
      await until(t, "document.querySelector('.readouts dd').textContent === '2003'", 5000);
      return t;
    });
  }
  await check('the sim runs the exact same bodies with and without it, 5 seconds frame by frame', async () => {
    // both sides get the same clock, moved by hand, so they draw at the same steps and every array has to match
    const clock = `(() => { let now = 1000, queue = []; performance.now = () => now; window.requestAnimationFrame = (f) => queue.push(f);
      window.queued = () => queue.length; window.tick = () => { now += 1000 / 60; const run = queue; queue = []; for (const f of run) f(now); }; })();`;
    const sides = [];
    for (const path of ['/', '/?plain']) {
      const t = await chrome.openTab({ before: clock + watch, size: DESK });
      await t.go(site + path);
      await until(t, 'window.queued && queued() > 0');
      const played = await t.run("document.body.classList.contains('entering')");
      await t.run('(async () => { for (let i = 0; i < 300; i++) { tick(); if (i % 10 === 0) await new Promise((r) => setTimeout(r, 0)); } })()');
      sides.push({ t, played, prints: await t.run('seen.prints') });
    }
    const [a, b] = sides;
    await b.t.close();
    must(a.played && !b.played, 'the two sides are not what they should be');
    must(a.prints.length > 1500 && a.prints.length === b.prints.length, `different number of arrays, ${a.prints.length} and ${b.prints.length}`);
    const off = a.prints.filter((h, i) => h !== b.prints[i]).length;
    must(off === 0, `${off} of ${a.prints.length} arrays differ`);
    console.log(`      all ${a.prints.length} position, velocity and mass arrays match, bit for bit`);
    return a.t;
  });
  console.log(failed ? `${failed} failed` : 'all passed');
}

// load time to a usable panel and a first picture, with and without, taking turns, and the frame rate while it plays
async function times() {
  const sorted = (xs) => [...xs].sort((a, b) => a - b);
  const mid = (xs) => sorted(xs)[xs.length >> 1];
  console.log(`${chrome.version}, load average ${loadavg()[0].toFixed(1)}`);
  for (const [name, size] of [['desktop', DESK], ['phone', PHONE]]) {
    const got = { with: [], without: [] };
    const fps = [], worst = [], lasted = [];
    for (let r = 0; r < 7; r++) {
      for (const side of r % 2 ? ['without', 'with'] : ['with', 'without']) {
        const t = await visit(side === 'with' ? '/' : '/?plain', { size });
        got[side].push(await t.run('Math.max(seen.ready, seen.frames[0])'));
        if (side === 'with') {
          await until(t, 'seen.off > 0');
          const f = await t.run('seen.frames.filter((x) => x >= seen.on && x <= seen.off + 1)');
          // leaves out the first few, which wait for the shaders
          const gaps = f.slice(4).map((x, i) => x - f[i + 3]);
          fps.push(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
          worst.push(Math.max(...gaps));
          lasted.push(await t.run('seen.off - seen.on'));
        }
        await t.close();
      }
    }
    const line = (xs, d = 0) => `${mid(xs).toFixed(d)} (${sorted(xs)[0].toFixed(d)} to ${sorted(xs).at(-1).toFixed(d)})`;
    console.log(`${name}: usable after ${line(got.with)} ms with it, ${line(got.without)} ms without`);
    console.log(`${name}: ${line(fps, 1)} fps while it plays, longest frame ${line(worst)} ms, on screen for ${line(lasted)} ms`);
  }
  console.log(`load average ${loadavg()[0].toFixed(1)} at the end`);
}

try {
  await (timing ? times() : checks());
} finally {
  await chrome.close();
}
process.exitCode = failed ? 1 : 0;
