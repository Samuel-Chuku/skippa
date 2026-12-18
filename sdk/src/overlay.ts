// A ready-made level gate for games that don't want to build their own buttons.
// It asks the player, gets them a wallet the first time they skip, shows the ad, and links to the proof of each payment.
// Everything is drawn in a shadow root, so it can't disturb the game's styles.
import { connect, type Connection } from './connect.ts';
import { createLevelGate, type LevelGate } from './index.ts';

export interface OverlayOptions {
  /** Your Skippa server. */
  server: string;
  /** Your ad. It must resolve when the ad is over. A labelled placeholder is used when you leave it out. */
  showAd?(level: number, reason: string): Promise<void>;
  /** A page that shows the proof of one payment. It gets `?h=<payment hash>`. */
  receipts?: string;
  /** What the skip button says the price is. */
  price?: string;
  /** Keeps the session out of the server's public numbers. Adding ?test to the page address does the same. */
  test?: boolean;
}

const KEY = 'skippa.overlay';
const STYLE = `
:host { all: initial; }
* { box-sizing: border-box; }
dialog, .note { font: 16px/1.5 system-ui, sans-serif; color: light-dark(#1d2227, #e4e8eb); background: light-dark(#d3dade, #2f343b); border: 3px solid light-dark(#1d2227, #0f1215); }
:host { color-scheme: light dark; }
dialog { position: fixed; margin: 0; padding: 1.25rem; }
dialog::backdrop { background: #1d2227b3; }
.body { display: grid; gap: .75rem; }
h2 { margin: 0; font-size: 1.25rem; } p { margin: 0; }
button { font: 600 1rem/1.3 system-ui, sans-serif; min-height: 44px; padding: .5rem .75rem; cursor: pointer; color: inherit; background: transparent; border: 2px solid currentColor; }
button.main { background: #0b6e6c; color: #fff; border-color: #0b6e6c; }
:focus-visible { outline: 3px solid #0b6e6c; outline-offset: 3px; }
label { display: flex; gap: .5rem; align-items: center; min-height: 44px; } input { width: 1.25rem; height: 1.25rem; }
.fine { font-size: .875rem; } .ad { display: grid; gap: .5rem; place-items: center; text-align: center; padding: 1.25rem; border: 3px dashed currentColor; } .ad b { font-size: 2.5rem; line-height: 1; }
.note { position: fixed; padding: .25rem .25rem .25rem .75rem; display: flex; flex-wrap: wrap; align-items: center; gap: 0 .75rem; font-size: .875rem; z-index: 2147483000; }
.note a::after { content: ""; display: inline-block; width: .7em; height: .7em; margin-left: .3em; background: currentColor; -webkit-mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 9 9 3M4.5 3H9v4.5' fill='none' stroke='black' stroke-width='2' stroke-linecap='square'/%3E%3C/svg%3E") center / contain no-repeat; mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M3 9 9 3M4.5 3H9v4.5' fill='none' stroke='black' stroke-width='2' stroke-linecap='square'/%3E%3C/svg%3E") center / contain no-repeat; }
.note a, .note button { color: inherit; min-height: 44px; display: inline-flex; align-items: center; } .note button { border: 0; font-size: .875rem; text-decoration: underline; }
.note[hidden] { display: none; }`;

const WHY: Record<string, string> = {
  low_balance: 'Your demo wallet is used up, so the ad is back.',
  over_budget: 'You reached the spending limit for this session, so the ad is back.',
  no_wallet: 'No demo wallet is free right now, so here is the ad instead.',
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids);
  return n;
}

let parts: { dialog: HTMLDialogElement; body: HTMLElement; note: HTMLElement } | undefined;
function ui() {
  if (parts) return parts;
  const host = node('div'), root = host.attachShadow({ mode: 'open' });
  const body = node('div', { className: 'body' }), dialog = node('dialog', {}, body), note = node('div', { className: 'note', hidden: true });
  note.setAttribute('role', 'status');
  dialog.addEventListener('cancel', (e) => e.preventDefault()); // closing it would leave the game waiting
  host.addEventListener('keydown', (e) => e.stopPropagation()); // keys pressed here are not for the game
  root.append(node('style', {}, STYLE), dialog, note);
  document.body.append(host);
  parts = { dialog, body, note };
  visualViewport?.addEventListener('resize', place);
  visualViewport?.addEventListener('scroll', place);
  return parts;
}
/** Some games are wider than a phone. This keeps us inside the part of the page the player can see. */
function place() {
  const v = visualViewport, { dialog, note } = ui();
  if (!v) return;
  dialog.style.width = `${Math.min(352, v.width - 32)}px`;
  dialog.style.left = `${v.offsetLeft + (v.width - dialog.offsetWidth) / 2}px`;
  dialog.style.top = `${v.offsetTop + Math.max(8, (v.height - dialog.offsetHeight) / 2)}px`;
  note.style.maxWidth = `${v.width - 24}px`;
  note.style.left = `${v.offsetLeft + 12}px`;
  note.style.top = `${v.offsetTop + v.height - note.offsetHeight - 12}px`;
}
function show(...kids: Node[]) {
  const { dialog, body } = ui();
  body.replaceChildren(...kids);
  if (!dialog.open) dialog.showModal();
  place();
}
const hide = () => ui().dialog.close();

/** The stand-in ad. Replace it with a call to your ad network. */
export async function demoAd(_level: number, reason: string): Promise<void> {
  const left = node('b');
  show(node('h2', {}, 'Ad break'), ...(WHY[reason] ? [node('p', {}, WHY[reason])] : reason === 'chosen' ? [] : [node('p', {}, 'The payment did not go through, so here is the ad instead.')]),
    node('div', { className: 'ad' }, 'Demo ad', left, node('span', { className: 'fine' }, 'Placeholder, shortened to 5 s. A real game shows its own ad here.')));
  for (let s = 5; s > 0; s--) { left.textContent = String(s); await new Promise((r) => setTimeout(r, 1000)); }
}

export function levelGate(o: OverlayOptions) {
  const showAd = o.showAd ?? demoAd, price = o.price ?? '½¢';
  const done = new Map<number, Promise<'paid' | 'ad'>>();
  let link: Connection | null = null, gate: LevelGate | null = null;
  let shift = 0;        // the wallet counts levels across visits, the game counts from 1
  let auto = false, empty = false, hash: string | null = null;

  async function open(n: number) {
    const test = o.test ?? new URLSearchParams(location.search).has('test');
    // Saved first, so a player who has to queue for a wallet keeps their place.
    const token = localStorage.getItem(KEY) ?? [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(KEY, token);
    const c = await connect(o.server, { token, test });
    localStorage.setItem(KEY, c.token);
    shift = c.level === 0 ? 0 : c.level + 1 - n;
    gate = createLevelGate({
      requestInvoice: c.requestInvoice, pricePerLevel: c.price, sessionCap: c.price * 20, alreadySpent: c.alreadySpent,
      wallet: { startLevel: c.wallet.startLevel, async pay(level, invoice, wanted) {
        const r = await c.wallet.pay(level, invoice, wanted);
        if (r.status === 'paid') hash = r.receipt.payment_hash;
        return r;
      } },
      showAd: (level, reason) => { if (reason === 'low_balance' || reason === 'over_budget') empty = true; return ad(level - shift, reason); },
    });
    gate.start(n + shift);
    link = c;
  }

  function choose(): Promise<'skip' | 'ad'> {
    return new Promise((resolve) => {
      const every = node('input', { type: 'checkbox' });
      const skip = node('button', { type: 'button', className: 'main', onclick: () => { auto = every.checked; resolve('skip'); } }, `Skip for ${price}`);
      show(node('h2', {}, 'Level cleared'), skip, node('button', { type: 'button', onclick: () => resolve('ad') }, 'Watch ad'),
        node('label', {}, every, 'Skip every ad from now on'),
        node('p', { className: 'fine' }, link ? 'Paid with test coins from your demo wallet.' : 'Paid with test coins. We lend you a demo wallet, so there is nothing to set up.'));
      skip.focus();
    });
  }

  async function ad(n: number, reason: string) {
    try { await showAd(n, reason); } finally { hide(); }
    if (link) void link.adShown(n + shift).catch(() => {});
  }

  function paid(ms: number) {
    const { note } = ui();
    const proof = node('a', { target: '_blank', rel: 'noopener' }, 'See proof');
    if (hash && o.receipts) proof.href = `${o.receipts}?h=${hash}`;
    note.replaceChildren(`Ad skipped, ${(link!.price / 1e8).toFixed(2)} CKB paid in ${(ms / 1000).toFixed(1)} s`,
      ...(proof.href ? [proof] : []),
      ...(auto ? [node('button', { type: 'button', onclick: (e: Event) => { auto = false; (e.currentTarget as HTMLElement).remove(); } }, 'Stop auto-skip')] : []),
      node('button', { type: 'button', ariaLabel: 'Close this message', onclick: () => { note.hidden = true; } }, 'Close'));
    note.hidden = false;
    place();
  }

  async function run(n: number): Promise<'paid' | 'ad'> {
    if (empty || (!auto && (await choose()) === 'ad')) { await ad(n, empty ? 'low_balance' : 'chosen'); return 'ad'; }
    if (!gate) {
      show(node('h2', {}, 'Getting your demo wallet'));
      try { await open(n); } catch { await ad(n, 'no_wallet'); return 'ad'; }
    }
    show(node('h2', {}, 'Paying'));
    const began = performance.now();
    hash = null;
    const result = await gate!.level(n + shift);
    if (result === 'paid') { hide(); paid(performance.now() - began); }
    return result;
  }

  return {
    /** Call when level n ends. Pays for it or shows the ad, then resolves. The next level counts as started from then. */
    level(n: number): Promise<'paid' | 'ad'> {
      if (!done.has(n)) done.set(n, run(n).then((r) => { gate?.start(n + 1 + shift); return r; }));
      return done.get(n)!;
    },
  };
}

/** Holds back a "next level" button until `gate(n)` is done. n counts 1, 2, 3 as the player moves on. */
export function before(selector: string, gate: (n: number) => Promise<unknown>) {
  if (!document.querySelector(selector)) throw new Error(`Skippa found no ${selector} on this page.`);
  let n = 1, busy = false, pass = false;
  // On the window, so it runs before the game's own listeners, however those were added.
  addEventListener('click', async (e) => {
    const button = e.target instanceof Element ? e.target.closest<HTMLElement>(selector) : null;
    if (pass || !button) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (busy) return;
    busy = true;
    try { await gate(n); } finally {
      n++; busy = false; pass = true;
      try { button.click(); } finally { pass = false; }
    }
  }, true);
}
