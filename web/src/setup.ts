// The steps from "Connect wallet" to a ready channel, shown in one place on the play page.
// The wallet itself is connected in a small window, because wallet popups can't talk to this isolated page.
import { EXPLORER } from './api.ts';
import { CONNECT_STATE, connected, connectState, funding, type ConnectState } from './keys.ts';
import { button, copyButton, el, keep, type Child } from './ui.ts';

export type Stage = 'connect' | 'approve' | 'start' | 'coins' | 'channel' | 'ready';
const STEPS: { stage: Stage; title: string; note: string }[] = [
  { stage: 'connect', title: 'Connect your wallet', note: 'JoyID, SafePal, MetaMask or another, in a small window.' },
  { stage: 'approve', title: 'Approve one payment of 205 test CKB', note: 'The only approval. Skips need no more popups.' },
  { stage: 'start', title: 'Start the Fiber wallet in this browser', note: 'About 7 MB the first time.' },
  { stage: 'coins', title: 'Your coins arrive', note: 'Usually under a minute.' },
  { stage: 'channel', title: 'Open a channel with the game', note: 'About two minutes on chain, once.' },
];
const order = (s: Stage) => (s === 'ready' ? STEPS.length : STEPS.findIndex((x) => x.stage === s));

const short = (a: string) => `${a.slice(0, 10)}…${a.slice(-6)}`;
/** A wallet address you can read, copy and look up. */
export const addressLine = (label: string, address: string) => el('p', { className: 'addr-line' },
  `${label}: `, el('code', {}, short(address)), ' ',
  copyButton('Copy', 'is-small', () => address, () => {}), ' ',
  el('a', { className: 'tx', href: EXPLORER.replace('/transaction/', '/address/') + address, target: '_blank', rel: 'noopener' }, 'Explorer'));

export function createSetup(o: { panel: HTMLElement; pause: (on: boolean) => void; startWallet: () => void }) {
  const box = el('dialog', { className: 'setup', ariaLabel: 'Set up your wallet' });
  const home = { parent: o.panel.parentElement!, next: o.panel.nextSibling };
  let stage: Stage = 'connect', note: Child = null, byHand = false, openTx = '', waiting = 0;
  let who: { name: string; address: string } | null = null; // the wallet just connected in the window
  document.body.append(box);
  box.addEventListener('close', () => { putBack(); o.pause(false); });

  function putBack() { home.parent.insertBefore(o.panel, home.next); }

  function draw() {
    const now = order(stage), c = who ?? connected.get(), fund = funding.get();
    const sub: Record<Stage, Child> = {
      connect: c && !byHand ? addressLine(c.name, c.address) : byHand ? 'Skipped: you are sending coins by hand.' : null,
      approve: fund ? el('a', { className: 'tx', href: EXPLORER + fund.hash, target: '_blank', rel: 'noopener' }, 'Your payment') : byHand ? 'Skipped.' : null,
      start: null, coins: null,
      channel: openTx ? el('a', { className: 'tx', href: EXPLORER + openTx, target: '_blank', rel: 'noopener' }, 'Opening transaction') : null,
      ready: null,
    };
    box.replaceChildren(
      el('h2', {}, stage === 'ready' ? 'Your wallet is ready' : 'Set up your wallet'),
      el('ol', { className: 'setup-steps' }, ...STEPS.map((s, i) => el('li', { className: i < now ? 'done' : i === now ? 'now' : '' },
        el('strong', {}, s.title), el('span', { className: 'fine' }, i === now && note ? note : s.note), ...keep([sub[s.stage] && el('span', {}, sub[s.stage])])))),
      ...(stage === 'connect' || stage === 'approve' ? [] : [o.panel]),
      el('div', { className: 'actions' }, stage === 'ready'
        ? button('Start skipping', 'is-primary', () => box.close())
        : button('Keep playing while it sets up', '', () => box.close())),
    );
    if (stage !== 'connect' && stage !== 'approve') o.panel.hidden = false;
  }

  function show() { if (!box.open) { o.pause(true); box.showModal(); } draw(); }

  /** Called by the wallet as it goes. */
  function at(s: Stage, extra: { note?: Child; openTx?: string; byHand?: boolean } = {}) {
    stage = s; note = extra.note ?? null;
    if (extra.openTx) openTx = extra.openTx;
    if (extra.byHand) byHand = true;
    if (box.open) draw();
  }

  /** Opens the wallet window and follows it. */
  function connect() {
    stage = 'connect'; byHand = false; openTx = ''; who = null;
    localStorage.removeItem(CONNECT_STATE);
    const url = `/connect/?window${location.search.includes('test') ? '&test' : ''}`;
    window.open(url, 'skippa-connect', 'popup,width=480,height=760');
    note = 'A window opened for your wallet. Choose it there.';
    show();
    // If the window never says hello, the browser blocked it.
    clearTimeout(waiting);
    waiting = window.setTimeout(() => {
      if (connectState.get() || stage !== 'connect') return;
      note = el('span', {}, 'Your browser blocked the window. ', el('a', { href: url.replace('window&', '').replace('?window', '') }, 'Open the wallet page instead'));
      draw();
    }, 3000);
  }

  addEventListener('storage', (e) => {
    if (e.key !== CONNECT_STATE || !e.newValue) return;
    const s: ConnectState = JSON.parse(e.newValue);
    if (s.stage === 'open') at('connect', { note: 'Choose your wallet in the window that opened.' });
    if (s.stage === 'connected') { if (s.name && s.address) who = { name: s.name, address: s.address }; at('approve', { note: 'Approve the payment in the wallet window.' }); }
    if (s.stage === 'closed' && order(stage) < order('start')) {
      at(stage, { note: el('span', {}, 'The wallet window closed before you approved, so nothing was sent. ', button('Open it again', 'is-primary', connect)) });
    }
    if (s.stage === 'sent') { at('start'); o.startWallet(); }
    if (s.stage === 'byhand') { at('start', { byHand: true }); o.startWallet(); }
  });

  return { connect, at, show, close: () => box.close(), get open() { return box.open; } };
}
