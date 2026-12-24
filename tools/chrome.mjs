// opens a chrome of its own to look at the page with. needs node 22 and chrome, nothing to install
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// chrome with a throwaway profile and a free port of its own, flagged so it keeps drawing at full speed if another window covers it
export async function openChrome(flags = []) {
  const profile = mkdtempSync(join(tmpdir(), 'gravity-check-'));
  const chrome = spawn(CHROME, ['--remote-debugging-port=0', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
    '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', ...flags, 'about:blank'], { stdio: 'ignore' });

  // closes only the chrome it opened and throws its profile away
  const close = async () => {
    const gone = new Promise((r) => chrome.once('exit', r));
    chrome.kill();
    await gone;
    await sleep(500);
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  };

  // waits for chrome to answer. it writes the port it picked into its profile, so this can only ever talk to its own chrome
  let base = '';
  let version = '';
  for (let i = 0; !version; i++) {
    try {
      base = `http://127.0.0.1:${readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0]}`;
      version = (await (await fetch(`${base}/json/version`)).json()).Browser;
    } catch (err) {
      if (i > 60) {
        await close();
        throw err;
      }
      await sleep(500);
    }
  }

  // opens a tab. before runs ahead of the page's own code on every load, size makes it a phone or a set window
  async function openTab({ before = '', size = null } = {}) {
    const tab = await (await fetch(`${base}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    let id = 0;
    const waiting = new Map();
    // what went wrong on the page
    const errors = [];
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    };
    const send = (method, params = {}) => new Promise((r) => (waiting.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
    await send('Page.enable');
    await send('Runtime.enable');
    if (before) await send('Page.addScriptToEvaluateOnNewDocument', { source: before });
    if (size) {
      await send('Emulation.setDeviceMetricsOverride', { width: size.w, height: size.h, deviceScaleFactor: size.scale ?? 1, mobile: !!size.touch });
      if (size.touch) await send('Emulation.setTouchEmulationEnabled', { enabled: true });
    }
    await send('Page.bringToFront');
    return {
      send,
      errors,
      go: (url) => send('Page.navigate', { url }),
      // runs a bit of script in the page and hands back what it returns
      async run(expression) {
        const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
      },
      async close() {
        ws.close();
        await fetch(`${base}/json/close/${tab.id}`);
      },
    };
  }
  return { version, openTab, close };
}
