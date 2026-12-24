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
  window.seen = { on: 0, off: 0, ready: 0, frames: [], listening: 0, timers: 0, prints: [] };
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
    window[name] = (type, f, o) => { if (['pointerdown', 'wheel', 'keydown', 'focusin'].includes(type) && (o === true || o?.capture)) window.seen.listening += by; return real(type, f, o); };
  }
  // the entrance's own time limit is the only 5 second timer on the page
  const later = setTimeout.bind(window), never = clearTimeout.bind(window), limits = new Set();
  window.setTimeout = (f, ms, ...a) => { const id = later((...x) => { if (limits.delete(id)) window.seen.timers--; f(...x); }, ms, ...a); if (ms === 5000) { limits.add(id); window.seen.timers++; } return id; };
  window.clearTimeout = (id) => { if (limits.delete(id)) window.seen.timers--; never(id); };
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
  // the ways out when something goes wrong. after each one the panel is up, the page takes a tap, and nothing is left behind
  const usable = async (t) => {
    must(!(await playing(t)) && !(await t.run("document.body.classList.contains('slowing')")), 'stuck in the entrance');
    must((await t.run('seen.listening')) === 0, 'left a listener behind');
    must((await t.run('seen.timers')) === 0, 'left the time limit running');
    must(await t.run("(() => { const c = document.querySelector('canvas'); return c.width === Math.floor(innerWidth * Math.min(devicePixelRatio, 2)); })()"), 'the picture is not back to full sharpness');
    await until(t, "getComputedStyle(document.querySelector('.panel')).opacity === '1'", 3000);
    must((await t.run("getComputedStyle(document.querySelector('.panel')).pointerEvents")) === 'auto', 'the panel takes no presses');
    await mouse(t, 900, 500);
    await until(t, "document.querySelector('.readouts dd').textContent === '2003'", 8000);
  };
  await check('ends early when every frame is slow', async () => {
    const t = await visit('/', { before: `{ const ask = requestAnimationFrame.bind(window); window.requestAnimationFrame = (f) => ask((n) => { if (!window.fast) for (const t0 = performance.now(); performance.now() - t0 < 90; ); f(n); }); }` });
    must((await t.run('seen.on')) > 0, 'it never started');
    await until(t, 'seen.off > 0');
    const took = await t.run('seen.off - seen.on');
    must(took < 2600, `took ${took} ms, it should give up before its normal 2800`);
    console.log(`      gave up after ${took.toFixed(0)} ms`);
    await t.run('window.fast = true');
    await usable(t);
    return t;
  });
  await check('the 5 second limit ends it when frames stop coming', async () => {
    const t = await visit('/', { before: `{ const ask = requestAnimationFrame.bind(window); const held = []; let n = 0;
      window.requestAnimationFrame = (f) => (++n > 20 && !window.free ? held.push(f) : ask(f)); window.release = () => { window.free = true; held.splice(0).forEach((f) => ask(f)); }; }` });
    must(await playing(t), 'it never started');
    await until(t, 'seen.off > 0');
    const took = await t.run('seen.off - seen.on');
    must(took > 4800 && took < 5600, `ended after ${took} ms`);
    console.log(`      ended after ${took.toFixed(0)} ms with no frames`);
    await t.run('release()');
    await usable(t);
    return t;
  });
  await check('a big sharp screen is drawn softer while it plays and full size after, by itself and after a skip', async () => {
    const wide = "document.querySelector('canvas').width";
    const t = await visit('/', { size: { ...DESK, scale: 2 } });
    must(await playing(t), 'it never started');
    const during = await t.run(wide);
    must(during < 2000, `${during} pixels wide while it plays`);
    await until(t, 'seen.off > 0');
    must((await t.run(wide)) === 2880, 'not full size at the end');
    const u = await visit('/', { size: { ...DESK, scale: 2 } });
    await key(u, 'Space', ' ');
    const after = await u.run(wide);
    await u.close();
    must(after === 2880, 'not full size after a skip');
    console.log(`      ${during} pixels wide while it plays, 2880 after`);
    return t;
  });
  await check('a failure partway through hands over the page', async () => {
    const t = await visit('/', { size: { ...DESK, scale: 2 }, before: "const add = DOMTokenList.prototype.add; DOMTokenList.prototype.add = function (...a) { if (a.includes('slowing')) { window.broke = true; throw new Error('broken halfway'); } return add.apply(this, a); };" });
    must(await playing(t), 'it never started');
    await until(t, 'seen.off > 0');
    must(await t.run('window.broke'), 'it did not break');
    await usable(t);
    return t;
  });
  await check('the first tab key brings the panel up and lands in it', async () => {
    const t = await visit();
    must(await playing(t), 'it never started');
    await t.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9 });
    await t.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'Tab', key: 'Tab', windowsVirtualKeyCode: 9 });
    must(!(await playing(t)), 'still playing');
    must(await t.run("!!document.activeElement.closest('.panel')"), 'focus did not land in the panel');
    await until(t, "getComputedStyle(document.querySelector('.panel')).opacity === '1'", 1000);
    return t;
  });
  await check('a screen reader finds every control while it plays, and can use them', async () => {
    const t = await visit();
    const names = (await t.send('Accessibility.getFullAXTree')).result.nodes.filter((n) => !n.ignored).map((n) => `${n.role?.value} ${n.name?.value}`);
    must(await playing(t), 'it was over before the look');
    for (const want of ['heading Gravity Sandbox', 'link code', 'tab Solar system', 'tab Disk galaxy', 'button pause', 'slider simulation speed']) must(names.includes(want), `not there: ${want}`);
    must(names.some((n) => n.includes('long tails of stars')), 'the line about the scene is not there');
    // a screen reader presses without a pointer or a key, and moves focus the same way
    await t.run("document.querySelector('.buttons button').click()");
    await until(t, "document.querySelector('.buttons button').innerText.trim() === 'play'", 2000);
    await t.run("document.querySelector('.buttons button').focus()");
    must(!(await playing(t)), 'focus in the panel should end it');
    await until(t, "getComputedStyle(document.querySelector('.panel')).opacity === '1'", 1000);
    return t;
  });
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
  const line = (xs, d = 0) => `${mid(xs).toFixed(d)} (${sorted(xs)[0].toFixed(d)} to ${sorted(xs).at(-1).toFixed(d)})`;
  for (const [name, size] of [['desktop', DESK], ['phone', PHONE], ['desktop, pixel ratio 2', { ...DESK, scale: 2 }], ['phone, pixel ratio 2', { ...PHONE, scale: 2 }]]) {
    const got = { with: [], without: [] };
    const fps = { with: [], without: [] }, worst = { with: [], without: [] }, lasted = [];
    for (let r = 0; r < 5; r++) {
      for (const side of r % 2 ? ['without', 'with'] : ['with', 'without']) {
        const t = await visit(side === 'with' ? '/' : '/?plain', { size });
        got[side].push(await t.run('Math.max(seen.ready, seen.frames[0])'));
        // the page without it is read over the same first three seconds
        if (side === 'with') await until(t, 'seen.off > 0');
        else await sleep(3000);
        const f = await t.run(side === 'with' ? 'seen.frames.filter((x) => x >= seen.on && x <= seen.off + 1)' : 'seen.frames.filter((x) => x <= seen.frames[0] + 2900)');
        // leaves out the first few, which wait for the shaders
        const gaps = f.slice(4).map((x, i) => x - f[i + 3]);
        fps[side].push(1000 / (gaps.reduce((a, b) => a + b, 0) / gaps.length));
        worst[side].push(Math.max(...gaps));
        if (side === 'with') lasted.push(await t.run('seen.off - seen.on'));
        await t.close();
      }
    }
    console.log(`${name}: usable after ${line(got.with)} ms with it, ${line(got.without)} ms without`);
    console.log(`${name}: ${line(fps.with, 1)} fps while it plays, longest frame ${line(worst.with)} ms, on screen for ${line(lasted)} ms`);
    console.log(`${name}: ${line(fps.without, 1)} fps in the same seconds without it, longest frame ${line(worst.without)} ms`);
  }
  console.log(`load average ${loadavg()[0].toFixed(1)} at the end`);
}

try {
  await (timing ? times() : checks());
} finally {
  await chrome.close();
}
process.exitCode = failed ? 1 : 0;
