// Browser tests against a running site, paying with real testnet coins.
// Usage: node e2e/run.mjs <site> [test ...] [--json file] [--shots dir]      See docs/TESTING.md.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { CHROME, launch, sleep } from './driver.mjs';

const args = process.argv.slice(2);
const option = (name) => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const json = option('--json'), shots = option('--shots');
const site = (args.shift() ?? 'https://skippa.hirving.dev').replace(/\/$/, '');
const PHONE = { width: 390, height: 844, mobile: true }, DESKTOP = { width: 1440, height: 900 };
const facts = {};                                   // what the current test measured
const note = (k, v) => { facts[k] = v; console.log(`    ${k}: ${v}`); };
const seconds = (since) => Number(((performance.now() - since) / 1000).toFixed(2));
const quiet = (b, allowed = /$^/) => assert.deepEqual(b.errors.filter((e) => !allowed.test(e)), [], 'the page logged errors');

// ---------- first screens ----------
async function firstScreen(b, page) {
  await b.go(site + page);
  await sleep(7500);
  const lines = (await b.js('document.body.innerText')).split('\n').filter(Boolean);
  const bad = lines.filter((l) => /loading|error|undefined|NaN|null|can't reach|(^|\s)[–—-](\s|$)|(^|[^\d.,])0(\.0+)?(¢| CKB|%| levels| ads| ad\b|\s*$)/im.test(l));
  assert.deepEqual(bad, [], `${page} still shows a placeholder after 10 s`);
  assert.equal(await b.js('document.documentElement.scrollWidth > document.documentElement.clientWidth'), false, `${page} scrolls sideways`);
  if (page === '/dev/') return;
  const bottom = await b.js(`Math.round([...document.querySelectorAll('a.nes-btn,button')].find(x=>x.textContent.includes('Play without ads')).getBoundingClientRect().bottom)`);
  assert.ok(bottom <= await b.js('innerHeight'), `the main button on ${page} is below the first screen`);
}

// ---------- the guided tour, all seven steps ----------
async function tour(b) {
  await b.go(`${site}/try/?test`);
  await b.until('#tour', /Step 1/, 5000);
  let t = performance.now();
  await b.press('Play without ads'); await b.until('#tour', /Step 2/, 120_000); note('wallet ready, s', seconds(t));
  await b.press('Play for me'); await b.until('#overlay', /Skip for/, 60_000); await b.press('Skip for');
  await b.until('#tour', /Step 3/, 30_000); await b.press('Turn on Auto-skip');
  await b.until('#tour', /Step 4/, 180_000);
  await b.until('#tour', /Step 5/, 180_000); // the balance ran out and the ad came back
  await b.press('Top up'); await b.until('#tour', /Step 6/, 15_000);
  await b.press('Let the game overcharge me');
  assert.match(await b.until('#panel', /Overcharge/, 30_000), /Overcharge refused/);
  await b.until('#tour', /Step 7/, 25_000); await b.press('Stop');
  t = performance.now();
  assert.match(await b.until('#panel', /returned/, 20_000), /[1-9]\d*\.\d\d CKB returned/);
  await b.until('#panel', /Closed on chain/, 300_000); note('closed on chain, s', seconds(t));
  const closing = await b.js(`[...document.querySelectorAll('#panel a')].map(a=>a.href).find(h=>h.includes('/transaction/0x'))`);
  assert.ok(closing); note('closing transaction', closing);
  note('summary', (await b.text('#steps')).match(/\d+ levels · [^|]+/)?.[0].trim());
  quiet(b);
}

// ---------- someone else's game ----------
const ROOT = '[...document.body.children].find(x=>x.shadowRoot)?.shadowRoot';
async function cube(b) {
  const dialog = () => b.js(`(()=>{const d=${ROOT}?.querySelector('dialog');return d?.open?d.innerText.replace(/\\n+/g,' | '):null})()`);
  const bar = () => b.js(`(()=>{const n=${ROOT}?.querySelector('.note');return n&&!n.hidden?n.innerText.replace(/\\n+/g,' | '):null})()`);
  const press = (t) => b.js(`[...${ROOT}.querySelectorAll('button,label')].find(x=>x.textContent.includes(${JSON.stringify(t)})).click()`);
  const level = () => b.js(`document.querySelector('#levels').selectedOptions[0].value`);
  // Tries the game's own pieces, in every order, until it says the level is solved.
  const solve = async () => assert.ok(await b.js(`(()=>{const ok=()=>document.getElementById('message').style.visibility==='visible',ids=[...document.querySelectorAll('#available li,#program li')].map(x=>x.id);
    const go=(left,seq,max)=>{if(seq.length){document.getElementById('reset').click();seq.forEach(id=>document.querySelector('#available li#'+CSS.escape(id))?.click());if(ok())return true}return seq.length<max&&left.some(id=>go(left.filter(x=>x!==id),[...seq,id],max))};
    return [1,2,3,4].some(m=>go(ids,[],m))})()`), 'could not solve the level');
  const next = () => b.click(`document.getElementById('nextlevel')`);

  await b.go(`${site}/games/cube-composer/?test`);
  assert.equal(await level(), '0.1');
  await solve(); await next(); await b.until(dialog, /Level cleared/, 3000);
  assert.equal(await level(), '0.1', 'the game moved on before the player chose');
  await press('Watch ad'); await b.until(dialog, /Demo ad/, 3000); await b.until(dialog, null, 9000);
  assert.equal(await level(), '0.2');
  await solve(); await next(); await b.until(dialog, /Level cleared/, 3000);
  let t = performance.now();
  await press('Skip for'); assert.match(await b.until(bar, /skipped/, 40_000), /See proof/); note('first skip with a new wallet, s', seconds(t));
  assert.equal(await level(), '0.3');
  await solve(); await next(); await b.until(dialog, /Level cleared/, 3000); await press('Skip every ad'); await press('Skip for');
  await b.until(bar, /Stop auto-skip/, 25_000); await press('Close');
  await solve(); t = performance.now(); await next(); await b.until(bar, /skipped/, 25_000); note('automatic skip, s', seconds(t));
  const proof = await b.js(`${ROOT}.querySelector('.note a').href`); note('proof', proof);
  await b.go(`${site}/games/cube-composer/?test`); // a reload must not give the paid level away again
  await solve(); await next(); await b.until(dialog, /Level cleared/, 3000); await press('Skip for'); await b.until(bar, /skipped/, 25_000);
  assert.notEqual(await b.js(`${ROOT}.querySelector('.note a').href`), proof, 'the reload reused an old payment');
  await b.go(proof);
  const page = await b.until('#proof', /The game was paid/, 10_000);
  assert.match(page, /✓ The game was paid/); assert.match(page, /✓ The secret fits the payment/); assert.match(page, /Opening transaction/);
  quiet(b);
  await b.go(`${site}/receipt/?h=0x${'0'.repeat(64)}`);
  await b.until('#proof', /no paid skip/, 10_000);
}

// ---------- wallets the player holds ----------
/** Opens the real JoyID popup and closes it again. Signing in needs a person with a passkey. */
async function joyid(b) {
  await b.go(`${site}/play/?test`);
  assert.equal(await b.js('crossOriginIsolated'), true, 'the play page is not isolated, so the browser wallet cannot run');
  await b.click(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Connect wallet')`);
  await b.until('.setup', /Connect your wallet/, 5000); // the steps stay on the game page
  const w = await b.window(/\/connect\/\?window/);
  await w.until('#step', /Connect JoyID/, 10_000);
  await w.click(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Connect JoyID')`);
  let popup;
  for (let i = 0; i < 40 && !popup; i++) { await sleep(500); popup = (await b.send('Target.getTargets')).result.targetInfos.find((t) => t.type === 'page' && t.url.startsWith('https://testnet.joyid.dev/')); }
  assert.ok(popup, 'the JoyID popup did not open');
  await b.send('Target.closeTarget', { targetId: popup.targetId });
  await w.until('#step', /closed before it connected/, 8000);
  await w.quit();
}

const KEY = process.env.TEST_WALLET;
/** A throwaway testnet key, made on first use. The file is ignored by git. */
async function testWallet() {
  if (!KEY) return null;
  const { ccc } = await import('@ckb-ccc/core');
  if (!existsSync(KEY)) writeFileSync(KEY, JSON.stringify({ node: randomBytes(32).toString('hex'), ckb: randomBytes(32).toString('hex') }), { mode: 0o600 });
  const keys = JSON.parse(readFileSync(KEY, 'utf8'));
  const signer = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicTestnet(), `0x${keys.ckb}`);
  const address = await signer.getRecommendedAddress(), balance = Number(await signer.getBalance()) / 1e8;
  if (balance < 400) throw new Error(`Send at least 400 test CKB to ${address} from https://faucet.nervos.org, then run this again. It holds ${balance}.`);
  return { keys, signer, address, balance };
}
async function playAndFinish(b) {
  await b.autopilot();
  for (let i = 1; i <= 2; i++) {
    await b.until('#overlay', /Skip for/, 240_000); await b.press('Skip for');
    note(`skip ${i}`, (await b.until('#overlay', /Paid|Ad break/, 40_000)).replace(/.*\| /, ''));
    assert.match(await b.text('#overlay') ?? 'Paid', /Paid/, 'the skip was not paid'); await sleep(1500);
  }
  await b.press('Finish'); await b.until('#panel', /Close and send/, 8000);
  const t = performance.now(); await b.press('Close and send');
  await b.until('#panel', /Closed on chain\./, 400_000); note('closed on chain, s', seconds(t));
  await sleep(8000);
}
/** The wallet inside the browser, already holding coins: open, pay, finish. */
async function wallet(b) {
  const w = await testWallet();
  await b.go(`${site}/dev/`); await b.js(`localStorage.setItem('skippa.wallet', ${JSON.stringify(JSON.stringify(w.keys))})`);
  await b.go(`${site}/play/?test`);
  const t = performance.now(); await b.press('Open my browser wallet');
  await b.until('.setup', /Your wallet is ready/, 400_000); note('wallet and channel ready, s', seconds(t));
  await b.press('Start skipping'); await b.until('#notice', /Your wallet is ready/, 5000);
  await playAndFinish(b); quiet(b);
}
/** The whole Connect wallet path, with a stand-in that signs instead of JoyID. Needs the build from e2e/stand-in. */
async function connect(b) {
  const w = await testWallet();
  await b.go(`${site}/play/?test`);
  await b.js(`localStorage.setItem('stand-in.key', ${JSON.stringify(`0x${w.keys.ckb}`)})`);
  await b.click(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Connect wallet')`);
  const win = await b.window(/\/connect\/\?window/);
  await win.until('#step', /Connect JoyID/, 10_000);
  await win.press('Connect JoyID'); await win.until('#step', /Approve once/, 40_000);
  const steps = await b.until('.setup', /Approve the payment/, 10_000);
  assert.match(steps, /JoyID:.*ckt1.*Copy/, `the game page did not show the connected wallet: ${steps}`);
  assert.equal(await win.js(`localStorage.getItem('stand-in.on')`), '1', 'this site uses the real JoyID, not the stand-in');
  await win.offline(true); await win.press('Approve 205'); await win.until('#step', /Send again/, 90_000); await win.offline(false);
  const t = performance.now(); await win.press('Send again');
  await b.until('.setup', /Your payment/, 30_000); await win.quit(); // the window closes itself
  await b.go(`${site}/play/?test`); // a reload while the coins are on their way must not lose them
  await b.until('.setup', /Your wallet is ready/, 400_000); note('from approval to ready, s', seconds(t));
  assert.match(await b.text('.setup'), /Wallet in this browser/);
  await b.press('Start skipping'); await b.until('#notice', /Your wallet is ready/, 5000);
  await playAndFinish(b);
  assert.match(await b.text('#panel'), /change left in this browser was sent there too/);
  for (let i = 0; i < 40; i++) {
    await sleep(5000);
    const spent = w.balance - Number(await w.signer.getBalance()) / 1e8;
    if (spent < 9) { note('total cost of 2 skips and all fees, CKB', spent.toFixed(4)); assert.ok(spent >= 8.08); return; }
  }
  assert.fail('the rest of the coins did not come back');
}

const tests = {
  'first-screen-desktop': async () => { for (const p of ['/', '/try/', '/play/', '/dev/']) await using({ ...DESKTOP, dark: true }, async (b) => { await firstScreen(b, p); quiet(b); }); },
  'first-screen-phone': async () => { for (const p of ['/', '/try/', '/play/', '/dev/']) await using(PHONE, async (b) => { await firstScreen(b, p); quiet(b); }); },
  'tour-desktop': () => using(DESKTOP, tour), 'tour-phone': () => using(PHONE, tour),
  'cube-desktop': () => using(DESKTOP, cube), 'cube-phone': () => using(PHONE, cube),
  joyid: () => using(DESKTOP, joyid),
  wallet: () => using(DESKTOP, wallet), connect: () => using(PHONE, connect),
};
let running = '';
async function using(size, act) {
  const b = await launch(size);
  try { await act(b); } catch (e) { if (shots) { mkdirSync(shots, { recursive: true }); await b.shot(`${shots}/${running}.png`).catch(() => {}); } throw e; } finally { await b.quit(); }
}

const wanted = args.length ? args : Object.keys(tests).filter((t) => t !== 'connect' && (KEY || t !== 'wallet'));
const unknown = wanted.filter((t) => !tests[t]);
if (unknown.length) { console.error(`Unknown: ${unknown}. Choose from ${Object.keys(tests).join(', ')}`); process.exit(2); }
const report = { site, startedAt: new Date().toISOString(), chrome: execFileSync(CHROME, ['--version', '--no-sandbox']).toString().trim(), node: process.version, results: [] };
for (running of wanted) {
  console.log(`${running}`);
  for (const k of Object.keys(facts)) delete facts[k];
  const t = performance.now();
  let error = null;
  try { await tests[running](); } catch (e) { error = e.message; }
  console.log(`  ${error ? `FAIL ${error}` : 'PASS'} (${seconds(t)} s)`);
  report.results.push({ test: running, pass: !error, seconds: seconds(t), ...(error ? { error } : {}), facts: { ...facts } });
}
if (json) writeFileSync(json, JSON.stringify(report, null, 2) + '\n');
const failed = report.results.filter((r) => !r.pass).length;
console.log(`${report.results.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
