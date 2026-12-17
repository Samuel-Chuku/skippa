// Connects an ordinary CKB wallet and asks it for one payment, to the Fiber wallet that lives in this browser.
// An ordinary wallet cannot pay over Fiber itself. This page is not isolated, so the wallet's popup can answer it.
import './style.css';
import { ccc } from '@ckb-ccc/core';
import { JoyId } from '@ckb-ccc/joy-id';
import { api, EXPLORER } from './api.ts';
import { CKB_RPC, fromAddress } from './ckb.ts';
import { CKB, funding, home, isAble, NEEDED, savedKeys, SPENDABLE } from './keys.ts';
import { button, ckb, copyButton, el, keep, type Child } from './ui.ts';

const FAUCET = 'https://faucet.nervos.org/';
const box = document.getElementById('step')!;
const test = location.search.includes('test');
const game = (how = '') => `/play/${[test && 'test', how].filter(Boolean).join('&').replace(/^(?=.)/, '?')}`;
const client = new ccc.ClientPublicTestnet({ url: CKB_RPC });
const signer = new JoyId.CkbSigner(client, 'Skippa', `${location.origin}/favicon.svg`);

const show = (title: string, ...kids: Child[]) => box.replaceChildren(el('h2', {}, title), ...keep(kids));
const byHand = () => el('a', { href: game('mine') }, 'Send coins by hand instead');
const closedPopup = (e: unknown) => /popup|cancel|reject|denied|closed/i.test(`${(e as Error)?.name} ${(e as Error)?.message}`);

function start(problem = '') {
  const go = button('Connect JoyID', 'is-primary', async () => {
    go.disabled = true; go.textContent = 'Waiting for JoyID';
    try { await signer.connect(); } catch (e) { start(closedPopup(e) ? 'JoyID was closed before it connected.' : 'JoyID could not connect. Please try again.'); return; }
    await review();
  });
  show('Choose your wallet', problem && el('p', { role: 'alert' }, problem),
    el('p', {}, 'JoyID opens with your fingerprint, face or device PIN. There is nothing to install.'), go, byHand());
}

const change = () => button('Use a different wallet', '', async () => { await signer.disconnect(); start(); });

async function review(problem = '') {
  show('Checking your wallet', el('p', { role: 'status' }, 'Looking up your balance'));
  let from: string, balance: number, tx: ccc.Transaction;
  try {
    from = await signer.getRecommendedAddress();
    if (!fromAddress(from)) { await signer.disconnect(); start('That is not a CKB testnet wallet.'); return; }
    balance = Number(await signer.getBalance());
    const mine = new ccc.SignerCkbPrivateKey(client, `0x${savedKeys().ckb}`);
    tx = ccc.Transaction.from({ outputs: [{ lock: (await mine.getRecommendedAddressObj()).script, capacity: NEEDED }] });
  } catch { offline(); return; }
  try {
    // Built before the click, so the browser still counts the popup as the player's own.
    await tx.completeFeeBy(signer, 1000);
  } catch (e) {
    if (!(e instanceof ccc.ErrorTransactionInsufficientCapacity)) { offline(); return; }
    const field = el('textarea', { readOnly: true, value: from, rows: 4, ariaLabel: 'Your wallet address' });
    show('Add test coins first', el('p', {}, `Your wallet holds ${ckb(balance)}. It needs about ${Math.ceil(NEEDED / CKB) + 64} test CKB to pay ${NEEDED / CKB} and keep its own change.`),
      el('a', { href: FAUCET, target: '_blank', rel: 'noopener' }, 'Get free test CKB from the faucet'), field,
      copyButton('Copy my address', '', () => from, () => field.select()), button('Check again', 'is-primary', () => void review()), change(), byHand());
    return;
  }

  const quote = await api.stats().then((s) => s.quote).catch(() => null);
  const skips = quote && Math.floor((SPENDABLE / CKB) * quote.usdPerCkb / 0.005);
  let signed: ccc.Transaction | null = null;
  const alert = el('p', { role: 'alert', hidden: !problem }, problem);
  const go = button(`Approve ${NEEDED / CKB} CKB`, 'is-primary', async () => {
    go.disabled = true; alert.hidden = true;
    const say = (text: string) => { alert.textContent = text; alert.hidden = false; go.disabled = false; };
    if (!signed) {
      go.textContent = 'Waiting for JoyID';
      try { signed = await signer.signOnlyTransaction(tx); } catch (e) {
        go.textContent = `Approve ${NEEDED / CKB} CKB`;
        say(closedPopup(e) ? 'You closed JoyID, so nothing was sent.' : 'JoyID could not sign. Nothing was sent. Please try again.');
        return;
      }
    }
    go.textContent = 'Sending';
    const hash = signed.hash(); // sending the same signed payment again can never pay twice
    try { await client.sendTransaction(signed); } catch (e) {
      const known = e instanceof ccc.ErrorClientDuplicatedTransaction || await client.getTransactionNoCache(hash).catch(() => null);
      if (!known) {
        if (e instanceof ccc.ErrorClientBase) { void review('The network refused that payment, so nothing was sent. Please approve it again.'); return; }
        go.textContent = 'Send again'; say('We could not reach the network. Your approval is kept, so press Send again.');
        return;
      }
    }
    funding.set(hash); home.set(from);
    show('On its way', el('p', { role: 'status' }, 'Taking you back to the game'), el('a', { href: EXPLORER + hash }, 'See your payment'));
    location.href = game();
  });
  show('Approve once', el('p', {}, `Connected: ${from.slice(0, 8)}…${from.slice(-6)}, with ${ckb(balance)}`),
    el('ul', {}, el('li', {}, `${SPENDABLE / CKB} CKB to spend${skips ? `, about ${skips} skips` : ''}`), el('li', {}, '100 CKB deposit, locked while you play'), el('li', {}, '64 CKB of change, kept for fees')),
    el('p', {}, 'Press Finish in the game and everything you did not spend goes back to this wallet, minus small network fees.'),
    alert, go, change());
}

const offline = () => show('No connection', el('p', { role: 'alert' }, 'We could not reach the CKB network. Nothing was sent.'), button('Try again', 'is-primary', () => void review()), change());

async function boot() {
  const coming = funding.get();
  if (!isAble()) show('Start from the game', el('p', {}, 'The game checks that your browser can run a Fiber wallet before you send it any coins.'), el('a', { className: 'nes-btn is-primary', href: game() }, 'Go to the game'));
  else if (coming) show('Your coins are on the way', el('p', {}, 'You already approved a payment.'), el('a', { href: EXPLORER + coming.hash }, 'See your payment'), el('a', { className: 'nes-btn is-primary', href: game() }, 'Back to the game'));
  else if (await signer.isConnected().catch(() => false)) await review();
  else start();
}
void boot();
