// The screens for a wallet that lives in this browser: fund it, open the channel, close it again.
import { EXPLORER } from './api.ts';
import { fromAddress, txStatus } from './ckb.ts';
import { connected, funding, home } from './keys.ts';
import { addressLine, type Stage } from './setup.ts';
import { qr } from './qr.ts';
import { ckb, copyButton, el, keep, sleep, button, type Child } from './ui.ts';
import { NEEDED, startWallet, WalletError, type ChannelView, type Wallet } from './wallet.ts';

const FAUCET = 'https://faucet.nervos.org/';
const tx = (hash: string, text: string) => el('a', { className: 'tx', href: EXPLORER + hash, target: '_blank', rel: 'noopener' }, text);
const why = (e: unknown) => (e instanceof WalletError ? e.message : 'Your browser wallet ran into a problem. Reload the page to try again.');

export type MyWallet = { wallet: Wallet; channel: ChannelView };

function backup(wallet: Wallet) {
  const field = el('textarea', { readOnly: true, hidden: true, rows: 2, ariaLabel: 'Secret key' });
  return el('details', {}, el('summary', {}, 'Back up this wallet'),
    el('p', { className: 'fine' }, 'The wallet lives only in this browser. If you clear its data, its test coins are lost. Anyone who has this secret key can spend its on-chain coins. An open channel cannot be recovered with the key, so press Finish before you move on.'),
    copyButton('Copy secret key', '', () => wallet.secretKey(), () => { field.value = wallet.secretKey(); field.hidden = false; field.select(); }), field);
}

/** Wallet popups cannot talk to an isolated page, so the play page connects in a small window. Elsewhere it leaves for the connect page. */
let connectHere: (() => void) | null = null;
export const useConnectWindow = (fn: () => void) => { connectHere = fn; };
export const connectButton = (kind: string, disabled = false) => button('Connect wallet', kind, () => {
  if (connectHere) connectHere(); else location.href = `/connect/${location.search.includes('test') ? '?test' : ''}`;
}, disabled);

/** Both wallets, so the player can see and copy their addresses. */
export const walletCard = (wallet: Wallet) => {
  const c = connected.get();
  return el('div', { className: 'wallet-card' }, ...keep([c && addressLine(`Connected ${c.name}`, c.address), addressLine('Wallet in this browser', wallet.address)]));
};

/** Runs until the channel is ready. Resolves null when the player gives up or it cannot work. */
export async function openMyWallet(panel: HTMLElement, stage: (s: Stage, extra?: { note?: string; openTx?: string; byHand?: boolean }) => void = () => {}): Promise<MyWallet | null> {
  let gaveUp = false, leave = () => {};
  const left = new Promise<void>((r) => { leave = () => { gaveUp = true; r(); }; });
  const show = (title: string, ...kids: Child[]) => { panel.replaceChildren(el('h2', {}, title), ...keep(kids)); panel.hidden = false; };
  const pause = (ms: number) => Promise.race([sleep(ms), left]);
  const cancel = () => button('Not now', '', leave);

  stage('start');
  show('Your own wallet', el('p', { role: 'status' }, 'Starting a Fiber wallet inside this browser. The first time downloads about 7 MB.'));
  panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  let wallet: Wallet;
  try { wallet = await startWallet(); } catch (e) { show('Your own wallet', el('p', {}, why(e))); return null; }

  try {
    let channel = await wallet.channel();
    if (!channel || channel.state === 'closed' || channel.state === 'closing') {
      let balance = await wallet.balance().catch(() => 0);
      const coming = funding.get();
      if (balance < NEEDED && coming) {
        stage('coins');
        show('Your coins are on the way', el('p', { role: 'status' }, 'You approved the payment. It usually takes under a minute to arrive. You can keep playing.'), el('p', {}, tx(coming.hash, 'See your payment')), cancel());
        while (balance < NEEDED && Date.now() - coming.at < 15 * 60_000) {
          await pause(3000);
          if (gaveUp) throw null;
          balance = await wallet.balance().catch(() => balance);
          if (balance < NEEDED && await txStatus(coming.hash).catch(() => '') === 'rejected') break;
        }
      }
      funding.clear();
      if (balance < NEEDED) {
        const field = el('textarea', { readOnly: true, value: wallet.address, rows: 4, ariaLabel: 'Your CKB testnet address' });
        const line = el('p', { role: 'status' }, 'Waiting for your test CKB');
        stage('coins', { note: 'Connect a wallet, or send the coins by hand.', byHand: !coming });
        show('Add test coins', connectButton('is-primary'), el('p', {}, `Or send at least ${Math.ceil(NEEDED / 1e8)} CKB on testnet to this address, from any CKB wallet or the free faucet.`),
          el('div', { className: 'addr' }, qr(wallet.address, 'Address'), el('div', {}, field, copyButton('Copy address', '', () => wallet.address, () => field.select()))),
          el('a', { href: FAUCET, target: '_blank', rel: 'noopener' }, 'Get free test CKB from the faucet'),
          line, el('p', { className: 'fine' }, '100 CKB is a deposit that Fiber locks while the channel is open, and you get it back when you finish. You can keep playing while you wait.'), backup(wallet), cancel());
        while (balance < NEEDED) {
          await pause(5000);
          if (gaveUp) throw null;
          const now = await wallet.balance().catch(() => balance);
          if (now !== balance) { balance = now; line.textContent = balance < NEEDED ? `${ckb(balance)} arrived. A little more is needed.` : 'Arrived'; }
        }
      }
      const before = channel?.id;
      stage('channel');
      show('Opening your channel', el('p', { role: 'status' }, 'Connecting to the game'));
      await wallet.open(balance);
      for (let i = 0; i < 60 && (channel = await wallet.channel())?.id === before; i++) await sleep(500);
    }

    const bar = el('progress', { className: 'nes-progress is-success', max: 100, value: 0 });
    const link = el('p', {});
    if (channel?.state !== 'ready') {
      show('Opening your channel', el('p', {}, 'Your coins are going into a channel between you and the game. It takes about two minutes on chain, once. You can keep playing.'), bar, link);
    }
    const began = Date.now();
    while (channel?.state !== 'ready') {
      const s = (Date.now() - began) / 1000;
      bar.value = 95 * (1 - Math.exp(-s / 60)); // an estimate: the chain decides when it is done
      if (channel?.openTx) { link.replaceChildren(tx(channel.openTx, 'See the opening transaction')); stage('channel', { openTx: channel.openTx }); }
      if (s > 60 && !channel?.openTx) throw new WalletError('The game did not accept a channel just now. Your coins are still in your wallet. Please try again later.');
      if (s > 600) throw new WalletError('The channel is taking unusually long. Your wallet is saved, so reload this page later to carry on.');
      await sleep(1500);
      channel = await wallet.channel();
    }
    await wallet.connect();
    panel.replaceChildren(el('h2', {}, 'Your own wallet'), el('p', {}, 'Running in this browser. Only you hold its keys, and it pays the game directly.'),
      walletCard(wallet), ...keep([channel.openTx && el('p', {}, tx(channel.openTx, 'See the opening transaction'))]), backup(wallet));
    stage('ready', channel.openTx ? { openTx: channel.openTx } : {});
    panel.hidden = false;
    return { wallet, channel };
  } catch (e) {
    await wallet.stop();
    if (gaveUp) panel.hidden = true; else show('Your own wallet', el('p', {}, why(e)));
    return null;
  }
}

/** Asks where the rest should go, closes the channel and follows it until it is on chain. */
export function closeMyWallet(panel: HTMLElement, my: MyWallet, onClose: (p: { tx?: string; done?: boolean }) => void = () => {}): Promise<boolean> {
  return new Promise((done) => {
    const field = el('textarea', { rows: 3, ariaLabel: 'Address to send the rest to', placeholder: 'ckt1...', value: home.get() });
    const problem = el('p', { role: 'alert', hidden: true });
    const go = button('Close and send', 'is-primary', async () => {
      const to = field.value.trim();
      if (to && !fromAddress(to)) { problem.textContent = 'That is not a CKB testnet address. It should start with ckt1.'; problem.hidden = false; return; }
      go.disabled = true; go.textContent = 'Closing'; problem.hidden = true;
      try { await my.wallet.close(my.channel.id, to || null); } catch (e) {
        go.disabled = false; go.textContent = 'Close and send';
        problem.textContent = why(e); problem.hidden = false; return;
      }
      done(true);
      onClose({});
      const line = el('p', { role: 'status' }, 'Closing on chain, about a minute');
      const bar = el('progress', { className: 'nes-progress is-success', max: 100, value: 0 });
      const link = el('p', {});
      panel.replaceChildren(el('h2', {}, 'Finished'), line, bar, link);
      for (const began = Date.now(); ;) {
        bar.value = 95 * (1 - Math.exp(-(Date.now() - began) / 35_000));
        const c = await my.wallet.channel().catch(() => null);
        if (c?.closeTx) {
          link.replaceChildren(tx(c.closeTx, 'See the closing transaction on the CKB explorer'));
          onClose({ tx: c.closeTx });
          if (await my.wallet.committed(c.closeTx).catch(() => false)) { onClose({ tx: c.closeTx, done: true }); break; }
        }
        await sleep(2000);
      }
      bar.value = 100; line.textContent = to ? 'Closed on chain. The rest was sent to your address.' : 'Closed on chain. The rest is back in your browser wallet.';
      // The change from opening the channel is still in this browser. Send it along too.
      const swept = to ? await my.wallet.sweep(to).catch(() => null) : null;
      if (swept) panel.append(el('p', {}, 'The change left in this browser was sent there too. ', tx(swept, 'See that transaction')));
      const rest = swept ? 0 : await my.wallet.balance().catch(() => null);
      panel.append(...keep([rest !== null && rest > 0 && el('p', {}, `This browser wallet holds ${ckb(rest)} on chain.`), backup(my.wallet)]));
      await my.wallet.stop();
    });
    panel.replaceChildren(el('h2', {}, 'Finish'),
      el('p', {}, `Your channel holds ${ckb(my.channel.spendable)} you did not spend, plus your 100 CKB deposit.`),
      el('label', {}, home.get() ? 'It goes back to the wallet you connected. You can change the address.' : 'Send it to this CKB testnet address. Leave it empty to keep it in this browser.', field), problem, go,
      button('Keep playing', '', () => { panel.hidden = true; done(false); }));
    panel.hidden = false;
    panel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
}
