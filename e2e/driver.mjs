// Drives a real headless Chrome over its debugging port. No test framework needed.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const CHROME = process.env.CHROME ?? ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);

export async function launch({ width = 1280, height = 900, mobile = false, dark = false } = {}) {
  if (!CHROME) throw new Error('No Chrome found. Set CHROME to its path.');
  const port = 9300 + Math.floor(Math.random() * 500), profile = mkdtempSync(join(tmpdir(), 'skippa-'));
  const proc = spawn(CHROME, ['--headless=new', '--no-sandbox', '--disable-dev-shm-usage', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', 'about:blank'], { stdio: 'ignore' });
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    await sleep(250);
    target = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((t) => t.type === 'page')).catch(() => null);
  }
  if (!target) { proc.kill(); throw new Error('Chrome did not start.'); }
  const b = await drive(target, { width, height, mobile, dark });
  /** Another window this page opened, such as the wallet window. */
  b.window = async (match, ms = 10_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(250)) {
      const t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page' && match.test(x.url))).catch(() => null);
      if (t) { const w = await drive(t, { width: 480, height: 760, mobile, dark }); w.quit = async () => w.close(); return w; }
    }
    throw new Error(`No window matching ${match} opened.`);
  };
  const close = b.close;
  b.quit = async () => { close(); proc.kill(); await sleep(700); rmSync(profile, { recursive: true, force: true, maxRetries: 5 }); };
  return b;
}

async function drive(target, { width, height, mobile, dark }) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => { ws.onopen = r; });
  let id = 0;
  const waiting = new Map(), errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) { waiting.get(d.id)?.(d); waiting.delete(d.id); }
    if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(`${d.params.entry.text} ${d.params.entry.url ?? ''}`);
  };
  const send = (method, params = {}) => new Promise((r) => { waiting.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  for (const d of ['Runtime', 'Log', 'Page', 'Network']) await send(`${d}.enable`);
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] });
  const js = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description);
    return r.result.result.value;
  };
  const b = {
    send, js, errors,
    async go(url) { await send('Page.navigate', { url }); await sleep(2500); },
    async shot(file) { writeFileSync(file, Buffer.from((await send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')); },
    offline: (offline) => send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }),
    text: (sel) => js(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});return e&&!e.hidden?e.innerText.replace(/\\s*\\n+\\s*/g,' | '):null})()`),
    /** Presses the first visible button or link with this text, or fails. */
    async press(text) {
      for (let i = 0; i < 100; i++) {
        if (await js(`(()=>{const t=${JSON.stringify(text)},all=[...document.querySelectorAll('button,a.nes-btn,label')].filter(b=>!b.disabled&&b.offsetParent);const b=all.find(b=>b.textContent.trim()===t)??all.find(b=>b.textContent.includes(t));b?.click();return !!b})()`)) return;
        await sleep(50);
      }
      throw new Error(`There is no "${text}" button.`);
    },
    /** A real mouse click, which is what browsers require before a page may open a popup. */
    async click(find) {
      const [x, y] = await js(`(()=>{const e=${find};e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`);
      for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    },
    async until(read, want, ms) {
      const end = Date.now() + ms;
      let seen;
      while (Date.now() < end) {
        seen = await (typeof read === 'string' ? b.text(read) : read()).catch(() => undefined);
        if (want === null ? seen === null : want.test(seen ?? '')) return seen;
        await sleep(50);
      }
      throw new Error(`Waited ${ms / 1000} s for ${want}, last saw: ${seen}`);
    },
    /** Plays Skippa's own game by watching the ball on the canvas and moving the mouse under it. */
    autopilot: () => js(`(()=>{const c=document.getElementById('game'),x=c.getContext('2d');let aim=0;setInterval(()=>{aim=(Math.random()-.5)*50},1500);setInterval(()=>{const h=Math.floor(c.height*.88),d=x.getImageData(0,0,c.width,h).data;let n=0,sx=0;for(let y=0;y<h;y+=3)for(let i=0;i<c.width;i+=3){const k=(y*c.width+i)*4;if(d[k]>225&&d[k+1]>225&&d[k+2]>225){n++;sx+=i}}if(!n)return;const r=c.getBoundingClientRect();dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+sx/n/c.width*r.width+aim*r.width/360,clientY:0}))},12)})()`),
    close: () => ws.close(),
  };
  return b;
}
