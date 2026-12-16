import './style.css';
import { createLevelGate, type LevelGate } from 'skippa-sdk';
import { api, ApiError, EXPLORER, token, type Session, type Stats } from './api.ts';
import { createGame } from './game.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $('overlay'), hud = $('hud'), actions = $('actions'), panel = $('panel'), notice = $('notice'), tally = $('tally');
const auto = $<HTMLInputElement>('auto'), autoRow = $('auto-row');
const AD_SECONDS = 30;

let session: Session | null = null;
let quote: Stats['quote'] = null;
let gate: LevelGate | null = null;
let level = 1;
let freeAds = 0;       // ads seen while playing without a demo wallet
let busy = '';         // which button is working
let refreshAd = () => {};
let walletGone = () => {}; // settles an open choice when the wallet closes

// ---------- small helpers ----------
type Child = Node | string | null | false;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...kids: Child[]) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k): k is Node | string => !!k));
  return n;
}
const button = (text: string, kind: string, onclick: () => void, disabled = false) =>
  el('button', { type: 'button', className: `nes-btn ${disabled ? 'is-disabled' : kind}`, onclick, disabled }, text);
const ckb = (n: number) => `${(n / 1e8).toFixed(2)} CKB`;
const cents = (n: number) => (quote ? `${((n / 1e8) * quote.usdPerCkb * 100).toFixed(1)}¢` : null);
const money = (n: number) => cents(n) ?? ckb(n);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const active = () => session?.status === 'active';
const canPay = () => active() && session!.balance! >= session!.price;
const say = (text: string) => { notice.textContent = text; notice.hidden = !text; };

// ---------- drawing the page around the game ----------
function render() {
  const s = session;
  const spent = s?.spent ?? 0, paid = s?.levelsPaid ?? 0, ads = (s?.adsSeen ?? 0) + freeAds;
  tally.textContent = s?.channels ? `${plural(paid, 'level')} · ${money(spent)} · ${plural(ads, 'ad')}` : `${plural(ads, 'ad')} watched`;

  const cell = (label: string, value: string, sub?: string | null) => el('div', {}, el('dt', {}, label), el('dd', {}, value, sub ? el('small', {}, sub) : null));
  hud.replaceChildren(
    cell('Level', String(level)),
    cell('Ads seen', String(ads)),
    ...(s?.channels ? [
      cell('Spent', money(spent), quote && ckb(spent)),
      cell('Balance', money(s.balance ?? 0), quote && ckb(s.balance ?? 0)),
    ] : []),
  );
  autoRow.hidden = !active();

  const list: HTMLElement[] = [];
  if (!s || s.status === 'closed') list.push(button(busy === 'wallet' ? 'Getting your wallet' : 'Play without ads, no wallet', 'is-primary', getWallet, !!busy));
  if (active()) {
    if (!s!.toppedUp) list.push(button('Top up', canPay() ? '' : 'is-primary', topUp, !!busy));
    list.push(button('Let the game overcharge me', '', overcharge, !!busy));
    list.push(button('Stop', 'is-error', stop, !!busy));
  }
  actions.replaceChildren(...list);
  refreshAd();
}

const keep = (kids: Child[]) => kids.filter((k): k is Node | string => !!k);
function show(title: string, ...kids: Child[]) {
  overlay.replaceChildren(el('h2', { id: 'overlay-title' }, title), ...keep(kids));
  overlay.hidden = false;
}
const hide = () => { overlay.hidden = true; overlay.replaceChildren(); };

// ---------- wallet ----------
async function sync() { session = await api.session(); render(); return session; }

function makeGate() {
  gate = createLevelGate({
    wallet: { startLevel: api.startLevel, pay: api.pay },
    requestInvoice: api.invoice,
    pricePerLevel: session!.price,
    sessionCap: session!.cap,
    alreadySpent: session!.spent,
    showAd: async (n, reason) => {
      if (reason !== 'chosen') await sync().catch(() => {});
      await playAd(reason);
      if (active()) session = await api.ad(n).catch(() => session);
    },
    choose,
  });
  gate.start(level);
}

async function getWallet() {
  busy = 'wallet'; panel.hidden = true; say(''); render();
  if (session?.status === 'closed') { token.clear(); session = null; gate = null; }
  if (!token.get()) token.create();
  for (let tries = 0; ; tries++) {
    try { session = await api.openSession(); break; } catch (e) {
      if (e instanceof ApiError && e.code === 429) { say(e.message); break; }
      if (tries === 2) { say('We could not reach the payment server. Keep playing with ads, or try again.'); break; }
      await sleep(1000);
    }
  }
  busy = '';
  if (!session) { token.clear(); render(); return; }
  if (session.status === 'waiting') void waitInLine(); else ready();
}

async function waitInLine() {
  while (session?.status === 'waiting') {
    const place = session.position && session.position > 1 ? ` You are number ${session.position} in line.` : '';
    say(`All demo wallets are in use, yours is ready in about a minute.${place} Play on in the meantime.`);
    render();
    await sleep(3000);
    await sync().catch(() => {});
  }
  ready();
}

function ready() {
  if (!active()) { render(); return; }
  say(`Your demo wallet is ready with ${ckb(session!.balance!)} of test coins. Skipping an ad costs ${ckb(session!.price)}${quote ? `, about ${cents(session!.price)} at today's CKB price` : ''}.`);
  makeGate();
  render();
}

async function topUp() {
  busy = 'topup'; render();
  try { session = await api.topup(); say(`Topped up. Your balance is ${ckb(session.balance!)}.`); } catch { say('The top-up did not go through. Please try again.'); }
  busy = ''; render();
}

// ---------- the gate at the end of each level ----------
function choose(n: number): Promise<'skip' | 'ad'> {
  if (auto.checked && canPay()) { show(`Level ${n} cleared`, el('p', {}, 'Skipping the ad')); return Promise.resolve('skip'); }
  // The balance can't cover a skip: the ad comes back by itself, with nothing to press.
  if (!canPay()) return Promise.resolve('skip');
  return new Promise((resolve) => {
    walletGone = () => resolve('ad');
    const skip = button('Skip for ½¢', 'is-primary', () => { show(`Level ${n} cleared`, el('p', {}, 'Paying')); resolve('skip'); });
    show(`Level ${n} cleared`, skip, button(`Watch ad (${AD_SECONDS} s)`, '', () => resolve('ad')),
      el('p', { className: 'fine' }, `${ckb(session!.price)}${quote ? `, about ${cents(session!.price)} at today's CKB price` : ''}`));
    skip.focus({ preventScroll: true });
  });
}

const WHY: Record<string, string> = {
  low_balance: 'Your balance is too low to skip, so the ad is back.',
  over_budget: 'You reached the spending limit for this session, so the ad is back.',
  slow: 'The payment is taking too long, so here is the ad instead.',
  unreachable: 'We could not reach the payment server, so here is the ad instead.',
  payment_failed: 'The payment did not go through, so here is the ad instead.',
};

async function playAd(reason: string) {
  const left = el('b', {}, String(AD_SECONDS));
  const foot = el('div', {});
  refreshAd = () => {
    const offer = reason === 'low_balance' && active();
    foot.replaceChildren(...(!offer ? [] : canPay()
      ? [el('p', {}, 'Topped up. You can skip again from the next level.')]
      : session!.toppedUp
        ? [el('p', { className: 'fine' }, 'This demo wallet is used up. Press Stop to get the change back.')]
        : [button('Top up', 'is-primary', topUp, !!busy)]));
  };
  show('Ad break',
    WHY[reason] ? el('p', {}, WHY[reason]) : null,
    el('div', { className: 'ad' }, el('span', {}, 'Demo ad'), left, el('span', { className: 'fine' }, 'Placeholder. A real game shows its own ad here.')),
    foot);
  refreshAd();
  const end = performance.now() + AD_SECONDS * 1000;
  for (let ms = AD_SECONDS * 1000; ms > 0; ms = end - performance.now()) { left.textContent = String(Math.ceil(ms / 1000)); await sleep(200); }
  refreshAd = () => {};
}

async function cleared(n: number) {
  if (active()) say('');
  let result: 'paid' | 'ad' = 'ad';
  if (gate && active()) {
    const t = performance.now();
    result = await gate.level(n);
    if (result === 'paid') {
      const ms = performance.now() - t;
      await sync().catch(() => {});
      show('Ad skipped', el('p', {}, auto.checked ? `Paid ${ckb(session!.price)} in ${(ms / 1000).toFixed(2)} s` : `Paid ${ckb(session!.price)}`));
      await sleep(700);
    }
  } else {
    await playAd('free');
    freeAds++;
  }
  begin(n + 1);
}

function begin(n: number) {
  level = n;
  hide();
  if (active()) gate?.start(n);
  game.load(n);
  render();
}

// ---------- overcharge and stop ----------
async function overcharge() {
  busy = 'overcharge'; render();
  try {
    const r = await api.overcharge();
    const ok = r.attempts.length > 0 && r.attempts.every((a) => a.result.status === 'refused') && r.balanceBefore === r.balanceAfter;
    panel.replaceChildren(...keep([
      el('h2', {}, ok ? 'Overcharge refused' : 'Overcharge result'),
      el('p', {}, `The game just billed you for ${plural(r.attempts.length, 'level')} you never played.`),
      el('ul', {}, ...r.attempts.map((a) => el('li', {}, `Level ${a.level}, ${ckb(a.amount)}: `, el('strong', {}, a.result.status === 'refused' ? 'refused' : a.result.status)))),
      r.balanceBefore !== null && r.balanceAfter !== null && el('p', {}, `Balance on the payment channel: ${ckb(r.balanceBefore)} before, ${ckb(r.balanceAfter)} after.`),
      el('p', { className: 'fine' }, 'A game can only ask. The wallet pays only for levels it saw you start.'),
    ]));
    panel.hidden = false;
  } catch { say('The overcharge test could not run. Please try again.'); }
  busy = ''; render();
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function stop() {
  busy = 'stop'; render();
  try { session = await api.close(); say(''); } catch { say('Stop did not go through. Please try again.'); }
  busy = ''; render();
  if (!active()) walletGone();
  if (session?.status === 'closing' || session?.status === 'closed') void watchClose();
}

async function watchClose(began = Date.now()) {
  const line = el('p', {}, 'Closing on chain, about a minute');
  const bar = el('progress', { className: 'nes-progress is-success', max: 100, value: 0 });
  const clock = el('p', { className: 'fine' });
  const links = el('ul', {});
  panel.replaceChildren(
    el('h2', {}, 'Stopped'),
    el('p', { className: 'big' }, `${ckb(session!.returned ?? 0)} returned`),
    el('p', { className: 'fine' }, 'Unspent test coins go back to the hosted demo wallet.'),
    line, bar, clock, links,
  );
  panel.hidden = false;
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  let poll = 0;
  while (session?.status === 'closing') {
    const s = Math.max(0, Math.round((Date.now() - began) / 1000));
    bar.value = 95 * (1 - Math.exp(-s / 35)); // an estimate: the chain decides when it is done
    clock.textContent = `${s} s so far`;
    if (poll++ % 3 === 0) await sync().catch(() => {});
    await sleep(1000);
  }
  bar.value = 100;
  line.textContent = 'Closed on chain';
  clock.remove();
  const closed = session?.channels?.filter((c) => c.closeTx) ?? [];
  links.replaceChildren(...closed.map((c, i) => el('li', {}, el('a', { href: EXPLORER + c.closeTx, target: '_blank', rel: 'noopener' },
    closed.length > 1 ? `See closing transaction ${i + 1} on the CKB explorer` : 'See the closing transaction on the CKB explorer'))));
  render();
}

// ---------- start ----------
const game = createGame($<HTMLCanvasElement>('game'), (n) => void cleared(n));
if (import.meta.env.DEV) Object.assign(window, { skippaGame: game });

async function boot() {
  const getQuote = async (): Promise<void> => {
    await api.stats().then((s) => { quote = s.quote ?? quote; render(); }).catch(() => {});
    setTimeout(getQuote, quote ? 5 * 60_000 : 10_000);
  };
  render();
  await Promise.race([getQuote(), sleep(1500)]);
  if (token.get()) {
    try {
      await sync();
      if (active()) { level = Math.max(1, session!.level ?? 1); ready(); begin(level); return; }
      if (session!.status === 'waiting') { void waitInLine(); begin(1); return; }
      if (session!.status === 'closing') { void watchClose(session!.closingAt ?? undefined); begin(1); return; }
      token.clear(); session = null;
    } catch (e) { if (e instanceof ApiError) token.clear(); }
  }
  begin(1);
  if (new URLSearchParams(location.search).has('wallet')) void getWallet();
}
void boot();
