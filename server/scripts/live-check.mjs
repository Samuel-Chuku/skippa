// Plays a whole session against a running API and real testnet channels.
// Usage: node scripts/live-check.mjs [http://127.0.0.1:8787]
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const token = randomBytes(32).toString('hex');
const ckb = (n) => `${(n / 1e8).toFixed(2)} CKB`;
const call = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(`${path} ${r.status}: ${data.error}`);
  return data;
};
const play = async (level) => {
  await call('POST', '/level', { level });
  const t = performance.now();
  const inv = await call('POST', '/invoice', { level });
  const r = await call('POST', '/pay', { level, invoice: inv.invoice });
  return { ...r, invoice: inv.invoice, ms: Math.round(performance.now() - t) };
};

const t0 = performance.now();
let s = await call('POST', '/session', { test: true }); // kept out of the public counter
while (s.status === 'waiting') {
  console.log(`queued at position ${s.position}`);
  await new Promise((r) => setTimeout(r, 5000));
  s = await call('GET', '/session');
}
assert.equal(s.status, 'active');
console.log(`session ${s.id} in ${Math.round(performance.now() - t0)} ms, balance ${ckb(s.balance)}, opened by ${s.channels[0].openTx}`);

const first = await play(1);
assert.equal(first.status, 'paid');
console.log(`level 1 paid in ${first.ms} ms, payment ${first.receipt.payment_hash}`);

await call('POST', '/level', { level: 2 });
const replay = await call('POST', '/pay', { level: 2, invoice: first.invoice });
assert.deepEqual(replay, { status: 'refused', reason: 'invoice_already_used' });
console.log('replay for level 2: refused');

const times = [];
for (let l = 2; l <= 10; l++) { const r = await play(l); assert.equal(r.status, 'paid'); times.push(r.ms); }
console.log(`levels 2 to 10 paid, slowest ${Math.max(...times)} ms`);
const dry = await play(11);
assert.deepEqual([dry.status, dry.reason], ['ad', 'low_balance']);
console.log('level 11: balance is low, back to the ad');

const t1 = performance.now();
s = await call('POST', '/topup', {});
console.log(`top-up in ${Math.round(performance.now() - t1)} ms, balance ${ckb(s.balance)}`);
assert.equal((await play(11)).status, 'paid');
const { receipts } = await call('GET', `/receipts?session=${s.id}`);
assert.equal(receipts.length, 11);
assert.equal(new Set(receipts.map((r) => r.payment_hash)).size, 11);

const t2 = performance.now();
s = await call('POST', '/close', {});
console.log(`stopped, ${ckb(s.returned)} returned`);
while (s.status !== 'closed' && performance.now() - t2 < 10 * 60_000) {
  await new Promise((r) => setTimeout(r, 2000));
  s = await call('GET', '/session');
}
assert.equal(s.status, 'closed');
console.log(`on chain after ${Math.round((performance.now() - t2) / 1000)} s`);
for (const c of s.channels) console.log(`close tx ${c.closeTx}`);
console.log('LIVE CHECK PASSED');
