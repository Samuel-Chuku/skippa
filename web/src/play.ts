import './style.css';
import { createLevelGate, type LevelGate, type PayResult } from 'skippa-sdk';
import { api, ApiError, EXPLORER, token, type Live, type Session, type Stats } from './api.ts';
import { createGame } from './game.ts';
import { connected, funding, markAble } from './keys.ts';
import { closeMyWallet, connectButton, openMyWallet, useConnectWindow, type MyWallet } from './mywallet.ts';
import { addressLine, createSetup } from './setup.ts';
import { qr } from './qr.ts';
import { button, ckb, copyButton, el, keep, sleep, type Child } from './ui.ts';
import { canRun, hasWallet } from './wallet.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $('overlay'), toastBox = $('toast'), meter = $('meter'), hud = $('hud'), actions = $('actions'), panel = $('panel'), notice = $('notice'), tally = $('tally'), lastSkip = $('last-skip');
const auto = $<HTMLInputElement>('auto'), autoRow = $('auto-row');
const tourBox = document.getElementById('tour');
const inTour = tourBox !== null;
const AD_SECONDS = inTour ? 5 : 30;

const BROWSER = 'skippa.browser-session'; // which session the browser wallet pays for

let session: Session | null = null;
let quote: Stats['quote'] = null;
let ownWallet = false; // can the public Fiber network reach our game node right now?
let gate: LevelGate | null = null;
let my: MyWallet | null = null; // the wallet running inside this browser, if the player made one
let level = 1;
let freeAds = 0;       // ads seen while playing without a demo wallet
let busy = '';         // which button is working
let refreshAd = () => {};
let chosenAt = 0;      // when the player said "skip", to time the payment
let pilot = false;     // "Play for me", tour only
let walletGone = () => {}; // settles an open choice when the wallet closes
let live: Live | null = null; // the channel as the Fiber node reports it
let liveFailed = false;
let rushLeft = 0;      // levels still to finish at once, for the tour's shortcut buttons
let toastTimer = 0;

// ---------- small helpers ----------
const cents = (n: number) => (quote ? `${((n / 1e8) * quote.usdPerCkb * 100).toFixed(1)}¢` : null);
const money = (n: number) => cents(n) ?? ckb(n);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const active = () => session?.status === 'active';
const own = () => active() && session!.own === true;
const pasted = () => own() && !my; // pays each invoice by hand from a wallet elsewhere
const balance = () => (my ? my.channel.spendable : session!.balance!);
const canPay = () => active() && !pasted() && balance() >= session!.price && underLimit();
const say = (text: string) => { notice.textContent = text; notice.hidden = !text; };
// ---------- the player's spending limit ----------
const LIMIT_KEY = 'skippa.limit-cents';
const LIMITS = [2, 5, 10, 25, 50];
let limitCents: number | null = (() => { const v = localStorage.getItem(LIMIT_KEY); return v === 'none' ? null : v ? Number(v) : 10; })();
/** In shannons. Skips are priced at half a cent, so without today's price the limit counts skips instead. */
const limitAmount = (): number | null => limitCents === null || !session ? null
  : quote ? Math.floor((limitCents / 100 / quote.usdPerCkb) * 1e8) : Math.floor(limitCents / 0.5) * session.price;
const underLimit = () => { const l = limitAmount(); return l === null || (session?.spent ?? 0) + session!.price <= l; };
const limitText = () => (limitCents === null ? 'no limit' : `${limitCents}¢`);
async function setLimit(cents: number | null) {
  limitCents = cents;
  localStorage.setItem(LIMIT_KEY, cents === null ? 'none' : String(cents));
  await applyLimit();
  log({ kind: 'limit', text: cents === null ? 'Spending limit removed' : `Stop paying after ${cents}¢` });
  render();
}
/** The wallet side keeps the limit: the SDK in this browser, and the payment server for a demo wallet. */
async function applyLimit() {
  if (!active() || pasted()) return;
  gate?.setPlayerLimit(limitAmount());
  if (!my && !own()) { try { session = await api.limit(limitAmount()); } catch { say('The new limit did not reach the server. Please choose it again.'); } }
}

// ---------- what moved, newest first ----------
type Ev = { at: number; kind: 'open' | 'skip' | 'ad' | 'topup' | 'overcharge' | 'limit' | 'stop'; text: string; amount?: number; hash?: string; tx?: string };
const evKey = () => `skippa.events.${session?.id}`;
const events = (): Ev[] => { try { return JSON.parse(sessionStorage.getItem(evKey()) ?? '[]'); } catch { return []; } };
function log(e: Omit<Ev, 'at'>) {
  if (!session) return;
  const list = [{ ...e, at: Date.now() }, ...events()].slice(0, 40);
  try { sessionStorage.setItem(evKey(), JSON.stringify(list)); } catch { /* the list is a convenience */ }
}

async function readLive() {
  if (!active() || own() || my) return;
  try { live = await api.live(); liveFailed = false; } catch { liveFailed = true; }
  drawMeter();
}
setInterval(() => void readLive(), 4000);

// The wallet the player connected, with a way to forget it.
function drawWho() {
  const who = document.getElementById('who'), c = connected.get();
  if (!who) return;
  who.hidden = inTour || !c;
  if (!c) return;
  const inUse = !!my && active();
  who.replaceChildren(addressLine(`Connected ${c.name}`, c.address),
    button('Disconnect', 'is-small', () => { connected.forget(); render(); }, inUse),
    ...(inUse ? [el('p', { className: 'fine' }, 'Press Finish first. Your coins go back to this wallet.')] : []));
}

// Who pays for this session, kept so the panel still says so after the channel closes.
const payerKey = () => `skippa.payer.${session?.id}`;
const PAYERS = { browser: 'Browser wallet, yours', node: 'Your Fiber node', demo: 'Demo wallet, lent by us' };
const payer = (): keyof typeof PAYERS => (sessionStorage.getItem(payerKey()) as keyof typeof PAYERS | null)
  ?? (my || (session?.own && localStorage.getItem(BROWSER) === session.id) ? 'browser' : session?.own ? 'node' : 'demo');
let feedOpen = true;
let closing: { began: number; tx?: string; done?: boolean } | null = null; // the closing transaction, as it goes

function drawMeter() {
  const s = session;
  if (!s || !(s.channels || s.own) || pasted()) { meter.hidden = true; return; }
  const open = active();
  let balance = 0, capacity = 1, source: string;
  if (my) {
    balance = my.channel.spendable; capacity = Math.max(balance, Number(meter.dataset.top ?? 0)); meter.dataset.top = String(capacity);
    source = 'Read from the Fiber wallet in this browser.';
  } else {
    const c = live?.channels.at(-1);
    const ago = live ? Math.max(0, Math.round((Date.now() - live.at) / 1000)) : 0;
    balance = c?.balance ?? s.balance ?? 0; capacity = c?.capacity ?? Math.max(balance, 1);
    source = c?.balance != null ? `Read from the Fiber node ${ago < 3 ? 'just now' : `${ago} s ago`}${liveFailed ? '. Trying again' : ''}.` : 'From our payment records. The node did not answer just now.';
  }
  if (!open) source = s.status === 'closed' || closing?.done ? 'Closed. The rest went back.' : 'Closing on chain.';
  const l = limitAmount(), spent = s.spent ?? 0;
  const pick = el('select', { ariaLabel: 'Stop paying after', disabled: !!busy, onchange: (e: Event) => { const v = (e.target as HTMLSelectElement).value; void setLimit(v === 'none' ? null : Number(v)); } },
    ...LIMITS.map((c) => el('option', { value: String(c), selected: c === limitCents }, `${c}¢`)), el('option', { value: 'none', selected: limitCents === null }, 'No limit'));
  const link = (hash: string, text: string) => el('a', { className: 'tx', href: EXPLORER + hash, target: '_blank', rel: 'noopener' }, text);
  const rows = events().map((e) => el('li', { className: `ev ev-${e.kind}` },
    el('span', { className: 'ev-amount' }, e.amount ? `${e.amount > 0 ? '+' : '−'}${money(Math.abs(e.amount))}` : e.kind === 'overcharge' ? '±0¢' : '·'),
    el('span', {}, e.text, e.hash ? ' ' : '', e.hash ? proofLink(e.hash, 'Proof') : null, e.tx ? ' ' : '', e.tx ? link(e.tx, 'Transaction') : null)));
  // The close, live, at the top of the list until it is on chain.
  if (closing && !closing.done) rows.unshift(el('li', { className: 'ev ev-closing' }, el('span', { className: 'ev-amount' }, '…'),
    el('span', {}, `Closing on chain, ${Math.round((Date.now() - closing.began) / 1000)} s`, closing.tx ? ' ' : '', closing.tx ? link(closing.tx, 'Transaction') : null)));
  const list = el('details', { className: 'feed-box', open: feedOpen, ontoggle: (e: Event) => { feedOpen = (e.target as HTMLDetailsElement).open; } },
    el('summary', {}, el('span', { className: 'tag' }, 'Transactions'), el('span', { className: 'count' }, String(rows.length))),
    el('ol', { className: 'feed', ariaLabel: 'Transactions, newest first' }, ...rows));
  meter.replaceChildren(...keep([
    el('div', { className: 'meter-head' }, el('div', {}, el('h2', {}, 'In your channel'), el('p', { className: 'fine' }, `Paying with: ${PAYERS[payer()]}`)),
      el('p', { className: 'meter-big' }, open ? money(balance) : s.status === 'closed' || closing?.done ? 'Closed' : 'Closing', open && quote ? el('small', {}, ckb(balance)) : null)),
    open ? el('progress', { className: 'nes-progress is-primary', max: capacity, value: balance, ariaLabel: 'Channel balance' }) : null,
    el('p', { className: 'fine' }, source),
    open ? el('label', { className: 'limit' }, el('span', {}, 'Stop paying after'), pick,
      el('small', {}, l === null ? `${money(spent)} spent, no limit` : `${money(spent)} of ${limitText()} spent`)) : null,
    rows.length ? list : null,
  ]));
  meter.hidden = false;
}

const playForMe = () => el('label', { className: 'auto' }, el('input', { type: 'checkbox', checked: pilot, onchange: (e: Event) => { pilot = (e.target as HTMLInputElement).checked; game.autopilot(pilot); } }), el('span', {}, 'Play for me, faster'));

/** A short notice over the game, so every paid skip is seen. */
function toast(...kids: Child[]) {
  toastBox.replaceChildren(...keep(kids)); toastBox.hidden = false;
  clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { toastBox.hidden = true; }, 5000);
}
/** Finishes the next few levels at once. Each one still pays, or shows the ad, as usual. */
function rush(levels: number) { rushLeft = levels - 1; if (game.peek().state !== 'idle') game.finish(); render(); }

const secrets = new Map<string, string>(); // from the browser wallet: only the payer learns a payment's secret
/** A page that proves one payment. It opens in a new tab, so the game stays where it is. */
const proofLink = (hash: string, text: string) => el('a', { className: 'tx', href: `/receipt/?h=${hash}${secrets.has(hash) ? `#${secrets.get(hash)}` : ''}`, target: '_blank', rel: 'noopener' }, text);

// ---------- drawing the page around the game ----------
function render() {
  const s = session;
  const spent = s?.spent ?? 0, paid = s?.levelsPaid ?? 0, ads = (s?.adsSeen ?? 0) + freeAds;
  const open = !!(s?.channels || s?.own);
  tally.textContent = open && paid + ads === 0 ? 'Wallet ready' : open ? `${plural(paid, 'level')} · ${money(spent)} · ${plural(ads, 'ad')}` : ads ? `${plural(ads, 'ad')} watched` : 'Free to play';

  const cell = (label: string, value: string, sub?: string | null) => el('div', {}, el('dt', {}, label), el('dd', {}, value, sub ? el('small', {}, sub) : null));
  hud.replaceChildren(
    cell('Level', String(level)),
    cell('Ads seen', ads ? String(ads) : 'None yet'),
    ...(s?.channels || s?.own ? [
      spent ? cell('Spent', money(spent), quote && ckb(spent)) : cell('Spent', 'Nothing yet'),
      ...(pasted() ? [cell('Paying with', 'Your Fiber node', 'Invoice by invoice')] : []), // otherwise the channel panel says it
    ] : []),
  );
  const last = s?.lastPayment;
  lastSkip.replaceChildren(...(last ? [`Level ${last.level} skipped, ${ckb(last.amount)} paid. `, proofLink(last.payment_hash, 'See proof')] : []));
  lastSkip.hidden = !last || !pasted(); // otherwise the list under the channel meter shows it

  autoRow.hidden = !active() || pasted();

  const list: HTMLElement[] = [];
  if (!s || s.status === 'closed') list.push(button(busy === 'wallet' ? 'Getting your wallet' : 'Play without ads, no wallet', 'is-primary', () => void getWallet(), !!busy));
  if ((!s || s.status === 'closed') && canRun()) {
    if (busy === 'mine' || hasWallet()) list.push(button(busy === 'mine' ? 'Opening your wallet' : 'Open my browser wallet', '', () => void getMine(), !!busy));
    else list.push(connectButton('', !!busy));
  }
  if ((!s || s.status === 'closed') && ownWallet) list.push(button('Use my own Fiber wallet', '', () => void getWallet(true), !!busy));
  if (own()) list.push(button('Finish', '', stop, !!busy), ...(my ? [el('p', { className: 'fine note-line' }, 'Finish sends the rest back to your wallet. About a minute.')] : []));
  else if (active()) {
    if (!s!.toppedUp) list.push(...topUpButtons(!canPay()));
    list.push(button('Let the game overcharge me', '', overcharge, !!busy));
    list.push(button('Stop', 'is-error', stop, !!busy));
  }
  // Shortcuts, so trying it does not mean playing every level. Each level still pays, or shows the ad, as usual.
  if (!inTour && active()) list.push(el('div', { className: 'shortcuts' }, el('p', { className: 'fine' }, 'Shortcuts'),
    button('Finish this level for me', '', () => rush(1), !!busy),
    ...(pasted() ? [] : [button(rushLeft ? 'Skipping levels' : 'Skip the next 5 levels', '', () => { auto.checked = true; rush(5); }, !!rushLeft || !!busy)]),
    playForMe()));
  actions.replaceChildren(...(inTour ? [] : list));
  drawWho();
  drawTour();
  drawMeter();
  refreshAd();
}

function show(title: string, ...kids: Child[]) {
  overlay.replaceChildren(el('h2', { id: 'overlay-title' }, title), ...keep(kids));
  overlay.hidden = false;
}
const hide = () => { overlay.hidden = true; overlay.replaceChildren(); };

// ---------- wallet ----------
async function sync() { session = await api.session(); render(); return session; }

function makeGate() {
  gate = createLevelGate({
    wallet: { startLevel: api.startLevel, pay: my ? payFromBrowser : own() ? payFromOwnWallet : api.pay },
    requestInvoice: api.invoice,
    pricePerLevel: session!.price,
    sessionCap: my ? session!.spent! + my.channel.spendable : own() ? Number.MAX_SAFE_INTEGER : session!.cap, // paying by hand, the player approves each one
    usdPerCkb: quote?.usdPerCkb,
    alreadySpent: session!.spent,
    ...(pasted() ? { timeoutMs: Infinity } : {}), // a person is opening their wallet; the invoice screen has its own ad button
    showAd: async (n, reason) => {
      if (reason !== 'chosen') await sync().catch(() => {});
      if (reason === 'low_balance') proof({ dry: true });
      log({ kind: 'ad', text: `Level ${n}: ad watched${WHY_SHORT[reason] ? `, ${WHY_SHORT[reason]}` : ''}` });
      if (active()) void api.ad(n).then((s) => { if (active()) { session = s; render(); } }).catch(() => {});
      await playAd(reason);
    },
    choose,
  });
  gate.start(level);
  if (!pasted()) gate.setPlayerLimit(limitAmount());
}

/** Shows the invoice and waits until the game's node says it was paid, or the player picks the ad. */
async function payFromOwnWallet(n: number, invoice: string): Promise<PayResult> {
  let ad = false, pickAd = () => {};
  const adPicked = new Promise<null>((r) => { pickAd = () => { ad = true; r(null); }; });
  walletGone = pickAd;
  const field = el('textarea', { readOnly: true, value: invoice, hidden: true, rows: 3, ariaLabel: 'Invoice' });
  const copy = copyButton('Copy invoice', 'is-primary', () => invoice, () => { field.hidden = false; field.select(); });
  const status = el('p', { className: 'fine', role: 'status' }, 'Waiting for your payment');
  const end = Date.now() + 9 * 60_000; // the invoice lasts ten minutes
  show(`Level ${n} cleared`,
    el('p', {}, `To skip the ad, pay this invoice for ${ckb(session!.price)}. It is for level ${n} only and can be paid once.`),
    el('div', { className: 'invoice' }, qr(invoice),
      el('ol', {}, el('li', {}, 'Copy it, or scan it.'), el('li', {}, 'Pay it from your Fiber testnet node: ', el('code', {}, 'send_payment'), ' with this invoice.'), el('li', {}, 'This screen moves on by itself once it is paid.'))),
    copy, field, button(`Watch ad (${AD_SECONDS} s)`, '', () => pickAd()), status,
    el('p', { className: 'fine' }, 'Paying by hand at every level? A wallet in your browser pays each level by itself. Connect JoyID, SafePal, MetaMask or another wallet to fund it.'),
    button('Switch to Connect wallet', '', async () => { await stop(); location.href = `/connect/${location.search.includes('test') ? '?test' : ''}`; }));
  while (!ad && Date.now() < end) {
    const r = await Promise.race([api.check(n).catch(() => null), adPicked]);
    if (r?.status === 'paid') return r;
    const left = Math.max(0, end - Date.now());
    status.textContent = `Waiting for your payment. Your node may add a small routing fee. Valid for ${Math.floor(left / 60_000)}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}.`;
    await Promise.race([sleep(700), adPicked]);
  }
  return { status: 'ad', reason: ad ? 'chosen' : 'slow' }; // the server still records a payment that lands late
}

/** The wallet in this browser pays the game directly. */
async function payFromBrowser(n: number, invoice: string, wanted: () => boolean): Promise<PayResult> {
  let sent: { hash: string; secret: string | null } | null;
  try { sent = await my!.wallet.pay(invoice, session!.price, wanted); } catch { return { status: 'ad', reason: 'payment_failed' }; }
  finally { my!.channel = (await my!.wallet.channel().catch(() => null)) ?? my!.channel; }
  if (!sent) return { status: 'ad', reason: 'slow' };
  const { hash } = sent;
  if (sent.secret) secrets.set(hash, sent.secret);
  // Fiber only reports success when the game's node has taken the money, so the player gets the skip now.
  // Our server writes its own receipt from the game's node, even if this message to it is lost.
  await Promise.race([api.check(n).catch(() => null), sleep(1500)]);
  return { status: 'paid', receipt: { payment_hash: hash, session: session!.id, level: n, amount: session!.price } };
}

async function getMine() {
  if (busy === 'mine') return;
  busy = 'mine'; say(''); render();
  setup.show();
  my ??= await openMyWallet(panel, setup.at);
  busy = '';
  if (!my && panel.hidden) setup.close(); // the player chose Not now
  if (my) await getWallet(true); else render();
  if (my && !active()) { await my.wallet.stop(); my = null; render(); }
}

async function getWallet(mine = false) {
  busy = 'wallet'; if (!my) panel.hidden = true; say(''); render();
  if (session?.status === 'closed') { token.clear(); session = null; gate = null; }
  if (!token.get()) token.create();
  for (let tries = 0; ; tries++) {
    try { session = await (mine ? api.openOwn(!!my) : api.openSession()); break; } catch (e) {
      if (e instanceof ApiError && (mine || e.code === 429)) { say(e.message); break; }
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
  if (my) { localStorage.setItem(BROWSER, session!.id); say(`Your wallet is ready with ${ckb(balance())} to spend. Skipping an ad costs ${ckb(session!.price)}.`); }
  else if (own()) say(`At each level you'll get an invoice for ${ckb(session!.price)}. Pay it from any Fiber testnet wallet that can reach the public network, or watch the ad.`);
  else say(`Your demo wallet is ready with ${ckb(session!.balance!)} of test coins. Skipping an ad costs ${ckb(session!.price)}${quote ? `, about ${cents(session!.price)} at today's CKB price` : ''}.`);
  sessionStorage.setItem(payerKey(), my ? 'browser' : own() ? 'node' : 'demo');
  makeGate();
  if (!events().length) log({ kind: 'open', text: my ? 'Your channel is open' : own() ? 'Paying from your own Fiber wallet' : 'Demo wallet ready', amount: own() && !my ? undefined : balance(), tx: session!.channels?.[0]?.openTx });
  void applyLimit().then(() => { render(); void readLive(); });
  render();
}

const topUpButtons = (lead: boolean) => [
  button('Top up', lead ? 'is-primary' : '', () => void topUp(), !!busy),
  button('Top up ₦500 by bank transfer or card', '', topUpNaira, !!busy),
];

/** The real step: the session switches to the second channel it already holds. */
async function topUp(): Promise<boolean> {
  busy = 'topup'; render();
  let ok = true;
  try {
    session = await api.topup(); say(`Topped up. Your balance is ${ckb(session.balance!)}.`);
    log({ kind: 'topup', text: 'Topped up: switched to a second channel, already open', amount: session.balance!, tx: session.channels?.[1]?.openTx });
    void readLive();
  } catch { ok = false; say('The top-up did not go through. Please try again.'); }
  busy = ''; render();
  return ok;
}

// The bank or card part is simulated and says so. Only the channel switch at the end is real.
function topUpNaira() {
  const box = el('dialog', { className: 'fiat' });
  const label = el('p', { className: 'demo-tag' }, 'Demo: no real payment is made');
  const close = () => box.close();
  box.addEventListener('close', () => { box.remove(); game.pause(false); });
  const option = (value: string, checked: boolean) => el('label', { className: 'auto' }, el('input', { type: 'radio', name: 'way', value, checked }), el('span', {}, value));
  const form = () => box.replaceChildren(label, el('h2', {}, 'Top up ₦500'),
    option('Bank transfer', true), option('Card', false),
    el('p', {}, 'In a live game, a payment partner takes over here. This demo asks for no details and charges nothing.'),
    el('div', { className: 'actions' }, button('Confirm demo payment', 'is-primary', confirm), button('Cancel', '', close)));
  async function confirm() {
    box.replaceChildren(label, el('h2', {}, 'Top up ₦500'), el('p', { role: 'status' }, 'Simulating the payment'));
    await sleep(1500);
    box.replaceChildren(label, el('h2', {}, 'Top up ₦500'), el('p', { role: 'status' }, 'Simulated payment confirmed. Adding your test coins'));
    if (!(await topUp())) { form(); return; }
    box.replaceChildren(label, el('h2', {}, 'You can skip again'),
      el('p', {}, `Your balance is now ${ckb(session!.balance!)}, in a second Fiber channel. That switch was real.`),
      el('p', { className: 'fine' }, 'The demo adds a fixed amount of test coins. It is not ₦500 converted at today\'s rate.'),
      el('div', { className: 'actions' }, button('Keep playing', 'is-primary', close)));
  }
  form();
  document.body.append(box);
  game.pause(true);
  box.showModal();
}

// ---------- the gate at the end of each level ----------
function choose(n: number): Promise<'skip' | 'ad'> {
  if (pasted()) return Promise.resolve('skip'); // the invoice screen has its own ad button
  if (auto.checked && canPay()) { show(`Level ${n} cleared`, el('p', {}, 'Skipping the ad')); return Promise.resolve('skip'); }
  // The balance can't cover a skip: the ad comes back by itself, with nothing to press.
  if (!canPay()) return Promise.resolve('skip');
  return new Promise((resolve) => {
    walletGone = () => resolve('ad');
    const skip = button('Skip for ½¢', 'is-primary', () => { chosenAt = performance.now(); show(`Level ${n} cleared`, el('p', {}, 'Paying')); resolve('skip'); });
    show(`Level ${n} cleared`, skip, button(`Watch ad (${AD_SECONDS} s)`, '', () => resolve('ad')),
      el('p', { className: 'fine' }, `${ckb(session!.price)}${quote ? `, about ${cents(session!.price)} at today's CKB price` : ''}`));
    skip.focus({ preventScroll: true });
  });
}

const WHY_SHORT: Record<string, string> = { low_balance: 'balance too low', over_budget: 'limit reached', over_limit: 'limit reached', slow: 'payment too slow', unreachable: 'server out of reach', payment_failed: 'payment failed' };
const WHY: Record<string, string> = {
  low_balance: 'Your balance is too low to skip, so the ad is back.',
  over_budget: 'You reached the spending limit for this session, so the ad is back.',
  over_limit: 'You reached your spending limit, so the ad is back.',
  slow: 'The payment is taking too long, so here is the ad instead.',
  unreachable: 'We could not reach the payment server, so here is the ad instead.',
  payment_failed: 'The payment did not go through, so here is the ad instead.',
};

async function playAd(reason: string) {
  const left = el('b', {}, String(AD_SECONDS));
  const foot = el('div', {});
  refreshAd = () => {
    const capped = (reason === 'over_budget' || reason === 'over_limit') && active() && !underLimit();
    if (capped) {
      const next = LIMITS.find((c) => limitCents !== null && c > limitCents);
      foot.replaceChildren(el('p', {}, `Your limit is ${limitText()}.`), ...keep([next ? button(`Raise it to ${next}¢`, 'is-primary', () => void setLimit(next)) : null]));
      return;
    }
    const offer = reason === 'low_balance' && active();
    foot.replaceChildren(...(!offer ? [] : canPay()
      ? [el('p', {}, 'Topped up. You can skip again from the next level.')]
      : session!.toppedUp
        ? [el('p', { className: 'fine' }, 'This demo wallet is used up. Press Stop to get the change back.')]
        : my ? [el('p', { className: 'fine' }, 'Your channel is used up. Press Finish to get your deposit back.')]
        : inTour ? [] : topUpButtons(true)));
  };
  const mine = (reason === 'over_budget' || reason === 'over_limit') && active() && !underLimit();
  const why = mine ? `You reached your limit of ${limitText()}, so the ad is back. Nothing more is spent.` : WHY[reason];
  show('Ad break',
    why ? el('p', {}, why) : null,
    el('div', { className: 'ad' }, el('span', {}, 'Demo ad'), left, el('span', { className: 'fine' }, `Placeholder. A real game shows its own ad here.${inTour ? ' Shortened to 5 s for this tour.' : ''}`)),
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
    chosenAt = performance.now();
    result = await gate.level(n);
    if (result === 'paid') {
      const ms = performance.now() - chosenAt;
      proof({ payMs: Math.round(ms) });
      await sync().catch(() => {});
      const paidLine = pasted() ? `${ckb(session!.price)} received from your wallet` : `Paid ${ckb(session!.price)} in ${(ms / 1000).toFixed(2)} s`;
      show('Ad skipped', el('p', {}, paidLine));
      const h = session?.lastPayment?.payment_hash;
      log({ kind: 'skip', text: `Level ${n} skipped`, amount: -session!.price, hash: h ?? undefined });
      void readLive();
      toast(`✓ Level ${n} skipped. ${paidLine}${!pasted() && quote ? `, about ${cents(session!.price)}` : ''}. `, h ? proofLink(h, 'See proof') : null);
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
  const rushing = rushLeft > 0;
  if (rushing) rushLeft--;
  render();
  if (rushing) setTimeout(() => game.finish(), 400);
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
    if (ok) proof({ refused: r.attempts.length, held: r.balanceAfter! });
    log({ kind: 'overcharge', text: ok
      ? `The game billed ${plural(r.attempts.length, 'level')} you never played. All refused. Balance ${ckb(r.balanceBefore!)} before and after`
      : `The game billed ${plural(r.attempts.length, 'level')} you never played` });
    meter.classList.remove('held'); void meter.offsetWidth; if (ok) meter.classList.add('held');
    void readLive();
  } catch { say('The overcharge test could not run. Please try again.'); }
  busy = ''; render();
  if (!inTour) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function stop() {
  const mine = own(), browser = my;
  if (browser) {
    browser.channel = (await browser.wallet.channel().catch(() => null)) ?? browser.channel;
    const ticking = setInterval(drawMeter, 1000);
    const closed = await closeMyWallet(panel, browser, (p) => {
      closing = { began: closing?.began ?? Date.now(), ...p };
      if (p.done) { clearInterval(ticking); log({ kind: 'stop', text: 'Closed on chain', tx: p.tx }); closing = null; }
      drawMeter();
    });
    if (!closed) { clearInterval(ticking); closing = null; drawMeter(); return; }
    localStorage.removeItem(BROWSER);
  }
  busy = 'stop'; render();
  try { session = await api.close(); say(''); if (!mine && !browser) closing = { began: Date.now() }; if (!mine) log({ kind: 'stop', text: `Stopped. ${ckb(session.returned ?? 0)} goes back`, amount: undefined }); } catch { say('Stop did not go through. Please try again.'); }
  busy = ''; render();
  if (!active()) walletGone();
  if (browser) { if (!active()) my = null; render(); return; }
  if (mine) { if (!active()) say('Finished. Every payment you made is final, and there was nothing of yours for us to hold.'); return; }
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
    el('p', {}, el('a', { href: `/dev/?session=${session!.id}` }, 'See what the developer earned')),
  );
  panel.hidden = false;
  if (inTour) { pilot = false; game.autopilot(false); drawTour(); scrollTo({ top: 0, behavior: 'smooth' }); } // the tour ends at the top
  else panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  let poll = 0;
  while (session?.status === 'closing') {
    const s = Math.max(0, Math.round((Date.now() - began) / 1000));
    bar.value = 95 * (1 - Math.exp(-s / 35)); // an estimate: the chain decides when it is done
    clock.textContent = `${s} s so far`;
    drawMeter();
    if (poll++ % 3 === 0) await sync().catch(() => {});
    await sleep(1000);
  }
  bar.value = 100;
  line.textContent = 'Closed on chain';
  const last = session?.channels?.filter((c) => c.closeTx).at(-1);
  if (last && !events().some((e) => e.tx === last.closeTx)) log({ kind: 'stop', text: 'Closed on chain', tx: last.closeTx! });
  closing = null;
  clock.remove();
  const closed = session?.channels?.filter((c) => c.closeTx) ?? [];
  links.replaceChildren(...closed.map((c, i) => el('li', {}, el('a', { className: 'tx', href: EXPLORER + c.closeTx, target: '_blank', rel: 'noopener' },
    closed.length > 1 ? `See closing transaction ${i + 1} on the CKB explorer` : 'See the closing transaction on the CKB explorer'))));
  render();
}

// ---------- the seven-step tour ----------
type Proof = { payMs?: number; refused?: number; held?: number; dry?: boolean };
const proofKey = () => `skippa.tour.${session?.id}`;
const proofs = (): Proof => JSON.parse(sessionStorage.getItem(proofKey()) ?? '{}');
function proof(add: Proof) { if (session) sessionStorage.setItem(proofKey(), JSON.stringify({ ...proofs(), ...add })); }
const tx = (hash: string, text: string) => el('a', { className: 'tx', href: EXPLORER + hash, target: '_blank', rel: 'noopener' }, text);

function drawTour() {
  if (!tourBox) return;
  const s = session, p = proofs(), open = !!s?.channels;
  const paid = s?.levelsPaid ?? 0, ended = s?.status === 'closing' || s?.status === 'closed';
  const left = active() ? Math.floor(s!.balance! / s!.price) : 0;
  const hash = s?.lastPayment?.payment_hash;
  const steps: { title: string; todo: string; done: boolean; buttons?: () => HTMLElement[]; proof: () => Child[] }[] = [
    { title: 'Get a demo wallet', todo: 'One click. Nothing to install and nothing to sign.', done: open,
      buttons: () => [button(busy === 'wallet' ? 'Getting your wallet' : 'Play without ads, no wallet', 'is-primary', () => void getWallet(), !!busy || s?.status === 'waiting')],
      proof: () => ['A wallet with a funded Fiber channel. ', tx(s!.channels![0].openTx, 'Opening transaction')] },
    { title: 'Skip one ad', todo: 'Move the paddle with your mouse, finger or arrow keys to clear the level. Then press "Skip for ½¢".', done: paid >= 1,
      buttons: () => [button('Finish this level for me', 'is-primary', () => rush(1), !!busy)],
      proof: () => [`${ckb(s!.price)} reached the game${p.payMs ? `, last one in ${(p.payMs / 1000).toFixed(2)} s` : ''}. `, hash ? proofLink(hash, 'See proof of the latest payment') : null] },
    { title: 'Skip every ad', todo: auto.checked ? `Auto-skip is on: each level is paid by itself, with no ad and nothing to press. ${paid} of 6 levels paid.` : 'Turn on Auto-skip and every level is paid by itself, with no ad and nothing to press.', done: paid >= 6 || !!p.dry || !!s?.toppedUp,
      buttons: () => (auto.checked ? [button(rushLeft ? 'Skipping levels' : 'Skip the next 5 levels', 'is-primary', () => rush(5), !!rushLeft)] : [button('Turn on Auto-skip', 'is-primary', () => { auto.checked = true; render(); }), button('Turn on and skip 5 levels', '', () => { auto.checked = true; rush(5); })]),
      proof: () => [`${plural(paid, 'level')} · ${money(s!.spent ?? 0)} · ${plural(s!.adsSeen ?? 0, 'ad')}`] },
    { title: 'Run out of coins', todo: left ? `The demo wallet has ${plural(left, 'skip')} left. When it runs out, the ad comes back by itself and the game goes on.` : 'No skips left. Finish this level and the ad comes back by itself.', done: !!p.dry || !!s?.toppedUp,
      buttons: () => [button(rushLeft ? 'Spending' : left ? 'Spend the rest now' : 'Finish this level for me', 'is-primary', () => rush(left + 1), !!rushLeft || !!busy)],
      proof: () => [p.dry ? 'The balance ran out and the ad came back. No error, no block.' : 'You topped up before it ran out.'] },
    { title: 'Top up', todo: 'Add test coins and skipping resumes.', done: !!s?.toppedUp, buttons: () => topUpButtons(true),
      proof: () => ['Switched to a second channel, already open. ', s!.channels![1] ? tx(s!.channels![1].openTx, 'Its opening transaction') : null] },
    { title: 'Try to cheat the player', todo: 'The game will bill you for 3 levels you never played.', done: !!p.refused,
      buttons: () => [button('Let the game overcharge me', 'is-primary', overcharge, !!busy)],
      proof: () => [`${p.refused} requests refused. The channel still holds ${ckb(p.held ?? 0)}.`] },
    { title: 'Stop', todo: 'Close up and get the unspent balance back.', done: ended, buttons: () => [button('Stop', 'is-error', stop, !!busy)],
      proof: () => { const c = s!.channels?.find((x) => x.closeTx); return [`${ckb(s!.returned ?? 0)} returned. `, c ? tx(c.closeTx!, 'Closing transaction') : 'Closing on chain, about a minute.']; } },
  ];
  // After Stop the tour is over, whichever steps were skipped.
  const now = ended ? -1 : steps.findIndex((x) => !x.done);
  const step = steps[now];
  const play = playForMe();
  tourBox.replaceChildren(...keep(step ? [
    el('div', {}, el('p', { className: 'fine' }, `Step ${now + 1} of ${steps.length}`), el('h1', {}, step.title), el('p', {}, step.todo)),
    el('div', { className: 'actions' }, ...(step.buttons?.() ?? []), active() && play),
  ] : [
    el('div', {}, el('h1', {}, 'That\'s Skippa.'), el('p', {}, 'Watch the ad or skip it for half a cent. The player always decides.')),
    el('div', { className: 'actions' }, el('a', { className: 'nes-btn is-primary', href: `/dev/?session=${s!.id}` }, 'See what the developer earned'), el('a', { className: 'nes-btn', href: '/sdk/' }, 'Add it to your game')),
  ]));
  $('steps').replaceChildren(...steps.map((x, i) => el('li', { className: x.done ? 'done' : i === now ? 'now' : '' },
    el('strong', {}, x.title), x.done ? el('p', {}, ...keep(x.proof())) : null)));
}

// ---------- start ----------
auto.addEventListener('change', render);
const game = createGame($<HTMLCanvasElement>('game'), (n) => void cleared(n));
const setup = createSetup({ panel, pause: (on) => game.pause(on), startWallet: () => void getMine() });
if (!inTour) useConnectWindow(() => setup.connect());
if (import.meta.env.DEV) Object.assign(window, { skippaGame: game });

async function boot() {
  if (canRun()) markAble();
  const getQuote = async (): Promise<void> => {
    await api.stats().then((s) => { quote = s.quote ?? quote; ownWallet = s.ownWallet && !inTour; render(); }).catch(() => {});
    setTimeout(getQuote, quote ? 5 * 60_000 : 10_000);
  };
  render();
  await Promise.race([getQuote(), sleep(1500)]);
  if (token.get()) {
    try {
      await sync();
      if (active()) {
        level = Math.max(1, session!.level ?? 1);
        if (localStorage.getItem(BROWSER) === session!.id) {
          begin(level); busy = 'mine'; render();
          my = await openMyWallet(panel); busy = '';
          if (!my) { render(); return; }
          ready(); return;
        }
        ready(); begin(level); return;
      }
      if (session!.status === 'waiting') { void waitInLine(); begin(1); return; }
      if (session!.status === 'closing') { void watchClose(session!.closingAt ?? undefined); begin(1); return; }
      token.clear(); session = null;
    } catch (e) { if (e instanceof ApiError) token.clear(); }
  }
  begin(1);
  const asked = new URLSearchParams(location.search);
  if (asked.has('wallet')) void getWallet();
  else if (canRun() && !inTour && (asked.has('mine') || funding.get())) void getMine(); // back from the connect page
}
void boot();
