// Connects an ordinary CKB wallet and asks it for one payment, to the Fiber wallet that lives in this browser.
// An ordinary wallet cannot pay over Fiber itself. This page is not isolated, so the wallet's popup can answer it.
import './style.css';
import { ccc } from '@ckb-ccc/core';
import { Eip6963 } from '@ckb-ccc/eip6963';
import { JoyId } from '@ckb-ccc/joy-id';
import { UniSat } from '@ckb-ccc/uni-sat';
import { UtxoGlobal } from '@ckb-ccc/utxo-global';
import { api, EXPLORER } from './api.ts';
import { CKB_RPC, fromAddress } from './ckb.ts';
import { CKB, connected, connectState, funding, home, isAble, NEEDED, savedKeys, SPENDABLE } from './keys.ts';
import { button, ckb, copyButton, el, keep, type Child } from './ui.ts';

const FAUCET = 'https://faucet.nervos.org/';
const box = document.getElementById('step')!;
const test = location.search.includes('test');
// Opened as a small window by the game, which shows the steps and carries on once this is done.
const inWindow = location.search.includes('window');
let sent = false;
if (inWindow) {
  document.body.classList.add('in-window');
  connectState.set({ stage: 'open' });
  addEventListener('pagehide', () => { if (!sent) connectState.set({ stage: 'closed' }); });
}
const game = (how = '') => `/play/${[test && 'test', how].filter(Boolean).join('&').replace(/^(?=.)/, '?')}`;
const client = new ccc.ClientPublicTestnet({ url: CKB_RPC });

// Every wallet the player can use. JoyID needs nothing installed; the others are found in this browser.
type Wallet = { name: string; icon?: string; signer: ccc.Signer };
const wallets: Wallet[] = [{ name: 'JoyID', signer: new JoyId.CkbSigner(client, 'Skippa', `${location.origin}/favicon.svg`) }];
const found = () => { if (!box.dataset.choosing) return; start(); };
new Eip6963.SignerFactory(client).subscribeSigners((signer, detail) => {
  if (wallets.some((w) => w.name === detail?.info.name)) return;
  wallets.push({ name: detail?.info.name ?? 'Browser wallet', icon: detail?.info.icon, signer }); found();
});
for (const w of [...UtxoGlobal.getUtxoGlobalSigners(client), ...UniSat.getUniSatSigners(client)]) wallets.push({ name: w.name, signer: w.signer });
const CHOSEN = 'skippa.wallet-name';
let signer: ccc.Signer = wallets[0].signer, walletName = 'JoyID';

const show = (title: string, ...kids: Child[]) => box.replaceChildren(el('h2', {}, title), ...keep(kids));
const byHand = () => inWindow
  ? button('Send coins by hand instead', '', () => { sent = true; connectState.set({ stage: 'byhand' }); window.close(); })
  : el('a', { href: game('mine') }, 'Send coins by hand instead');
const closedPopup = (e: unknown) => /popup|cancel|reject|denied|closed/i.test(`${(e as Error)?.name} ${(e as Error)?.message}`);

function start(problem = '') {
  box.dataset.choosing = '1';
  const pick = (w: Wallet, i: number) => {
    const go = button(`Connect ${w.name}`, i === 0 ? 'is-primary wallet-pick' : 'wallet-pick', async () => {
      delete box.dataset.choosing;
      go.disabled = true; go.textContent = `Waiting for ${w.name}`;
      signer = w.signer; walletName = w.name;
      try { await signer.connect(); } catch (e) { start(closedPopup(e) ? `${w.name} was closed before it connected.` : `${w.name} could not connect. Please try again.`); return; }
      localStorage.setItem(CHOSEN, w.name);
      const address = await signer.getRecommendedAddress().catch(() => '');
      if (address) connectState.set({ stage: 'connected', name: w.name, address });
      await review();
    });
    if (w.icon) go.prepend(el('img', { src: w.icon, alt: '', width: 24, height: 24 }));
    return go;
  };
  show('Choose your wallet', problem && el('p', { role: 'alert' }, problem),
    el('div', { className: 'wallets' }, ...wallets.map(pick)),
    el('p', { className: 'fine' }, wallets.length > 1
      ? 'JoyID opens with your fingerprint, face or device PIN. The others are wallets found in this browser.'
      : 'JoyID opens with your fingerprint, face or device PIN, with nothing to install. Use SafePal, MetaMask, Rabby, OKX, UTXO Global or UniSat? Open this page in the browser where it is installed and it shows up here.'),
    byHand());
}

const change = () => button('Use a different wallet', '', async () => { localStorage.removeItem(CHOSEN); await signer.disconnect(); start(); });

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
      go.textContent = `Waiting for ${walletName}`;
      try { signed = await signer.signOnlyTransaction(tx); } catch (e) {
        go.textContent = `Approve ${NEEDED / CKB} CKB`;
        say(closedPopup(e) ? `You closed ${walletName}, so nothing was sent.` : `${walletName} could not sign. Nothing was sent. Please try again.`);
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
    funding.set(hash); home.set(from); connected.set(walletName, from);
    sent = true;
    if (inWindow) {
      connectState.set({ stage: 'sent', name: walletName, address: from, hash });
      show('Approved', el('p', { role: 'status' }, 'Your coins are on their way. The game carries on from here, so this window closes by itself.'), el('a', { className: 'tx', href: EXPLORER + hash, target: '_blank', rel: 'noopener' }, 'See your payment'));
      setTimeout(() => window.close(), 1500);
      return;
    }
    show('On its way', el('p', { role: 'status' }, 'Taking you back to the game'), el('a', { href: EXPLORER + hash }, 'See your payment'));
    location.href = game();
  });
  show('Approve once', el('p', {}, `Connected ${walletName}: `, el('code', { className: 'addr-short' }, `${from.slice(0, 10)}…${from.slice(-6)}`), `, holding ${ckb(balance)}`),
    copyButton('Copy address', '', () => from, () => {}),
    el('ul', {}, el('li', {}, `${SPENDABLE / CKB} CKB to spend${skips ? `, about ${skips} skips` : ''}`), el('li', {}, '100 CKB deposit, locked while you play'), el('li', {}, '64 CKB of change, kept for fees')),
    el('p', {}, 'Press Finish in the game and everything you did not spend goes back to this wallet, minus small network fees.'),
    alert, go, change());
}

const offline = () => show('No connection', el('p', { role: 'alert' }, 'We could not reach the CKB network. Nothing was sent.'), button('Try again', 'is-primary', () => void review()), change());

async function boot() {
  const coming = funding.get();
  if (!isAble()) show('Start from the game', el('p', {}, 'The game checks that your browser can run a Fiber wallet before you send it any coins.'), el('a', { className: 'nes-btn is-primary', href: game() }, 'Go to the game'));
  else if (coming) show('Your coins are on the way', el('p', {}, 'You already approved a payment.'), el('a', { href: EXPLORER + coming.hash }, 'See your payment'), el('a', { className: 'nes-btn is-primary', href: game() }, 'Back to the game'));
  else {
    const name = localStorage.getItem(CHOSEN);
    if (name) await new Promise((r) => setTimeout(r, 300)); // browser wallets announce themselves in the first moments
    const w = wallets.find((x) => x.name === name);
    if (w) { signer = w.signer; walletName = w.name; }
    if (w && await signer.isConnected().catch(() => false)) await review();
    else start();
  }
}
void boot();
