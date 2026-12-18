import './style.css';
import { createLevelGate, type LevelGate, type PayResult } from 'skippa-sdk';
import { api, ApiError, EXPLORER, token, type Session, type Stats } from './api.ts';
import { createGame } from './game.ts';
import { funding, markAble } from './keys.ts';
import { closeMyWallet, connectButton, openMyWallet, type MyWallet } from './mywallet.ts';
import { qr } from './qr.ts';
import { button, ckb, copyButton, el, keep, sleep, type Child } from './ui.ts';
import { canRun, hasWallet } from './wallet.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const overlay = $('overlay'), toastBox = $('toast'), hud = $('hud'), actions = $('actions'), panel = $('panel'), notice = $('notice'), tally = $('tally'), lastSkip = $('last-skip');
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
const canPay = () => active() && !pasted() && balance() >= session!.price;
const say = (text: string) => { notice.textContent = text; notice.hidden = !text; };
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
      pasted() || (s.own && !active()) ? cell('Paying from', 'Your wallet') : s.status === 'active' ? cell('Balance', money(balance()), quote && ckb(balance())) : cell('Balance', 'Returned'),
    ] : []),
  );
  const last = s?.lastPayment;
  lastSkip.replaceChildren(...(last ? [`Level ${last.level} skipped, ${ckb(last.amount)} paid. `, proofLink(last.payment_hash, 'See proof')] : []));
  lastSkip.hidden = !last;

  autoRow.hidden = !active() || pasted();

  const list: HTMLElement[] = [];
  if (!s || s.status === 'closed') list.push(button(busy === 'wallet' ? 'Getting your wallet' : 'Play without ads, no wallet', 'is-primary', () => void getWallet(), !!busy));
  if ((!s || s.status === 'closed') && canRun()) {
    if (busy === 'mine' || hasWallet()) list.push(button(busy === 'mine' ? 'Opening your wallet' : 'Open my browser wallet', '', () => void getMine(), !!busy));
    else list.push(connectButton('', !!busy));
  }
  if ((!s || s.status === 'closed') && ownWallet) list.push(button('Use my own Fiber wallet', '', () => void getWallet(true), !!busy));
  if (own()) list.push(button('Finish', '', stop, !!busy));
  else if (active()) {
    if (!s!.toppedUp) list.push(...topUpButtons(!canPay()));
    list.push(button('Let the game overcharge me', '', overcharge, !!busy));
    list.push(button('Stop', 'is-error', stop, !!busy));
  }
  actions.replaceChildren(...(inTour ? [] : list));
  drawTour();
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
    alreadySpent: session!.spent,
    ...(pasted() ? { timeoutMs: Infinity } : {}), // a person is opening their wallet; the invoice screen has its own ad button
    showAd: async (n, reason) => {
      if (reason !== 'chosen') await sync().catch(() => {});
      if (reason === 'low_balance') proof({ dry: true });
      if (active()) void api.ad(n).then((s) => { if (active()) { session = s; render(); } }).catch(() => {});
      await playAd(reason);
    },
    choose,
  });
  gate.start(level);
}

/** Shows the invoice and waits until the game's node says it was paid, or the player picks the ad. */
async function payFromOwnWallet(n: number, invoice: string): Promise<PayResult> {
  let ad = false, pickAd = () => {};
  const adPicked = new Promise<null>((r) => { pickAd = () => { ad = true; r(null); }; });
  walletGone = pickAd;
  const field = el('textarea', { readOnly: true, value: invoice, hidden: true, rows: 3, ariaLabel: 'Invoice' });
  const copy = copyButton('Copy invoice', 'is-primary', () => invoice, () => { field.hidden = false; field.select(); });
  show(`Level ${n} cleared`, el('p', {}, `Pay ${ckb(session!.price)} from your Fiber testnet wallet`), qr(invoice), copy, field,
    button(`Watch ad (${AD_SECONDS} s)`, '', () => pickAd()),
    el('p', { className: 'fine', role: 'status' }, 'Waiting for your payment. Your wallet adds a small network fee.'));
  const end = Date.now() + 9 * 60_000; // the invoice lasts ten minutes
  while (!ad && Date.now() < end) {
    const r = await Promise.race([api.check(n).catch(() => null), adPicked]);
    if (r?.status === 'paid') return r;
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
  busy = 'mine'; say(''); render();
  my ??= await openMyWallet(panel);
  busy = '';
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
  makeGate();
  render();
}

const topUpButtons = (lead: boolean) => [
  button('Top up', lead ? 'is-primary' : '', () => void topUp(), !!busy),
  button('Top up ₦100 by bank transfer or card', '', topUpNaira, !!busy),
];

/** The real step: the session switches to the second channel it already holds. */
async function topUp(): Promise<boolean> {
  busy = 'topup'; render();
  let ok = true;
  try { session = await api.topup(); say(`Topped up. Your balance is ${ckb(session.balance!)}.`); } catch { ok = false; say('The top-up did not go through. Please try again.'); }
  busy = ''; render();
  return ok;
}

// The bank or card part is simulated and says so. Only the channel switch at the end is real.
function topUpNaira() {
  const box = el('dialog', { className: 'fiat' });
  const label = el('p', { className: 'demo-tag' }, 'Demo, no real payment');
  const close = () => box.close();
  box.addEventListener('close', () => { box.remove(); game.pause(false); });
  const option = (value: string, checked: boolean) => el('label', { className: 'auto' }, el('input', { type: 'radio', name: 'way', value, checked }), el('span', {}, value));
  const form = () => box.replaceChildren(label, el('h2', {}, 'Top up ₦100'),
    option('Bank transfer', true), option('Card', false),
    el('p', {}, 'In a live game, a payment partner takes over here. This demo asks for no details and charges nothing.'),
    el('div', { className: 'actions' }, button('Confirm demo payment', 'is-primary', confirm), button('Cancel', '', close)));
  async function confirm() {
    box.replaceChildren(label, el('h2', {}, 'Top up ₦100'), el('p', { role: 'status' }, 'Simulating the payment'));
    await sleep(1500);
    box.replaceChildren(label, el('h2', {}, 'Top up ₦100'), el('p', { role: 'status' }, 'Simulated payment confirmed. Adding your test coins'));
    if (!(await topUp())) { form(); return; }
    box.replaceChildren(label, el('h2', {}, 'You can skip again'),
      el('p', {}, `Your balance is now ${ckb(session!.balance!)}, in a second Fiber channel. That switch was real.`),
      el('p', { className: 'fine' }, 'The demo adds a fixed amount of test coins. It is not ₦100 converted at today\'s rate.'),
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
        : my ? [el('p', { className: 'fine' }, 'Your channel is used up. Press Finish to get your deposit back.')]
        : inTour ? [] : topUpButtons(true)));
  };
  show('Ad break',
    WHY[reason] ? el('p', {}, WHY[reason]) : null,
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
  } catch { say('The overcharge test could not run. Please try again.'); }
  busy = ''; render();
  if (!inTour) panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

async function stop() {
  const mine = own(), browser = my;
  if (browser) {
    browser.channel = (await browser.wallet.channel().catch(() => null)) ?? browser.channel;
    if (!(await closeMyWallet(panel, browser))) return;
    localStorage.removeItem(BROWSER);
  }
  busy = 'stop'; render();
  try { session = await api.close(); say(''); } catch { say('Stop did not go through. Please try again.'); }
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
    if (poll++ % 3 === 0) await sync().catch(() => {});
    await sleep(1000);
  }
  bar.value = 100;
  line.textContent = 'Closed on chain';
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
  const play = el('label', { className: 'auto' }, el('input', { type: 'checkbox', checked: pilot, onchange: (e: Event) => { pilot = (e.target as HTMLInputElement).checked; game.autopilot(pilot); } }), el('span', {}, 'Play for me, faster'));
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
