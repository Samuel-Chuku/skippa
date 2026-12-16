import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { toShannons } from '../src/index.ts';
import { verifyLevelPayment } from '../src/server.ts';

test('prices: CKB, USD and shannons, and nothing else', () => {
  assert.equal(toShannons('4.04 CKB'), 404_000_000);
  assert.equal(toShannons('0.005 USD', 0.00125), 400_000_000);
  assert.equal(toShannons(5), 5);
  assert.throws(() => toShannons('0.005 USD'), /usdPerCkb/);
  for (const bad of ['4 NGN', '-1 CKB', '0 CKB', 'CKB']) assert.throws(() => toShannons(bad as any));
  for (const bad of [0, -1, 1.5]) assert.throws(() => toShannons(bad));
});

test('verifyLevelPayment: only a paid invoice for this session, level and amount counts', async () => {
  const hash = '0x' + 'a'.repeat(64);
  let status = 'Paid';
  const node = createServer(async (req, res) => {
    let text = ''; for await (const c of req) text += c;
    const asked = JSON.parse(text).params[0].payment_hash;
    res.end(JSON.stringify(asked === hash
      ? { result: { status, invoice: { amount: '0x64', data: { attrs: [{ description: 'skippa:s1:3' }] } } } }
      : { error: { message: 'invoice not found' } }));
  });
  node.listen(0); await once(node, 'listening');
  const base = { nodeRpc: `http://127.0.0.1:${(node.address() as AddressInfo).port}`, paymentHash: hash, session: 's1', level: 3, minAmount: 100 };
  try {
    assert.equal(await verifyLevelPayment(base), true);
    assert.equal(await verifyLevelPayment({ ...base, level: 4 }), false);
    assert.equal(await verifyLevelPayment({ ...base, session: 's2' }), false);
    assert.equal(await verifyLevelPayment({ ...base, minAmount: 101 }), false);
    assert.equal(await verifyLevelPayment({ ...base, paymentHash: '0x' + 'b'.repeat(64) }), false);
    assert.equal(await verifyLevelPayment({ ...base, paymentHash: 'junk' }), false);
    status = 'Open';
    assert.equal(await verifyLevelPayment(base), false);
  } finally { node.close(); node.closeAllConnections(); }
});
