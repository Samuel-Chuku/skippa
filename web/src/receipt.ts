// Proof of one skip. The last check runs here, in the visitor's browser, so nobody has to take our word for it.
import './style.css';
import { api, ApiError, EXPLORER, type Proof } from './api.ts';
import { ckb, copyButton, el, keep, type Child } from './ui.ts';

const box = document.getElementById('proof')!;
const HASH = /^0x[0-9a-f]{64}$/;
const hash = new URLSearchParams(location.search).get('h') ?? '';
const carried = location.hash.slice(1); // a browser wallet hands over its secret here, which is never sent to a server
const show = (...kids: Child[]) => box.replaceChildren(el('h1', {}, 'Payment proof'), ...keep(kids));
const tx = (id: string, text: string) => el('a', { className: 'tx', href: EXPLORER + id, target: '_blank', rel: 'noopener' }, text);

async function sha256(hex: string) {
  const bytes = Uint8Array.from(hex.slice(2).match(/../g)!, (x) => parseInt(x, 16));
  return '0x' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function draw(p: Proof) {
  const secret = p.secret ?? (HASH.test(carried) ? carried : null);
  const matches = secret !== null && (await sha256(secret)) === p.paymentHash;
  const check = (ok: boolean, title: string, ...text: Child[]) => el('li', {}, el('strong', {}, `${ok ? '✓' : '✗'} ${title}`), el('p', {}, ...keep(text)));
  const code = (label: string, value: string) => el('div', {}, el('p', {}, el('strong', {}, label)), el('pre', {}, value), copyButton('Copy', '', () => value, () => {}));
  show(
    el('p', { className: 'lead' }, `${ckb(p.amount)} reached the game for skipping the ad after level ${p.level}, on ${new Date(p.paidAt).toLocaleString()}.`),
    el('ol', { className: 'checks' },
      check(p.received, p.received ? 'The game was paid' : 'The game\'s node does not show this as paid', 'We asked the game\'s Fiber node again just now.'),
      secret ? check(matches, matches ? 'The secret fits the payment' : 'The secret does not fit the payment', 'Fiber hands the payer a secret only when the payment completes. Your browser just hashed it and compared it with the payment hash.')
        : el('li', {}, el('strong', {}, 'The secret is with the player'), el('p', {}, 'This skip was paid from the player\'s own wallet. Only that wallet learned the payment\'s secret.')),
      p.openTx && check(true, 'The money came from a channel on the CKB chain', tx(p.openTx, 'Opening transaction'), p.closeTx && ' and ', p.closeTx && tx(p.closeTx, 'closing transaction'), p.closeTx ? '.' : '. The closing transaction appears here once the channel closes.')),
    el('p', {}, 'A skip has no block explorer page of its own. Fiber payments happen off the chain, which is why they take under a second. Only opening and closing the channel are written to the chain.'),
    el('h2', {}, 'Check it yourself'),
    code('Payment hash', p.paymentHash),
    secret && code('Secret', secret),
    secret && code('On Linux or a Mac with xxd, this prints the payment hash', `printf ${secret.slice(2)} | xxd -r -p | sha256sum`),
    el('p', {}, el('a', { href: `/dev/?session=${p.session}` }, 'See every skip in this session')),
    el('p', { className: 'fine' }, 'CKB testnet, with test coins.'));
}

async function load() {
  if (!HASH.test(hash)) { show(el('p', {}, 'Open this page from "See proof" after you skip an ad.'), el('a', { href: '/play/' }, 'Play the game')); return; }
  try { await draw(await api.proof(hash)); } catch (e) {
    if (e instanceof ApiError && e.code === 404) { show(el('p', {}, e.message), el('a', { href: '/play/' }, 'Play the game')); return; }
    const b = el('button', { type: 'button', className: 'nes-btn is-primary', onclick: () => { b.disabled = true; void load(); } }, 'Try again');
    show(el('p', { role: 'alert' }, e instanceof ApiError && e.code !== 503 ? e.message : 'We could not reach the payment node just now.'), b);
  }
}
void load();
