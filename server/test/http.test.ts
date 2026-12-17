import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { createApi } from '../src/http.ts';
import { setup, token } from './fake.ts';

async function serve(over = {}) {
  const ctx = await setup(over);
  const server = createApi(ctx.engine, ctx.cfg, { allowOrigins: ['https://site.example'], trustProxy: false, log: () => {} });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown = {}, t: string | null = token(1)) =>
    fetch(base + path, { method: 'POST', headers: t ? { authorization: `Bearer ${t}` } : {}, body: JSON.stringify(body) });
  return { ...ctx, base, post, stop: () => { server.closeAllConnections(); server.close(); } };
}

test('http: plays one level end to end', async () => {
  const s = await serve();
  try {
    const session: any = await (await s.post('/session')).json();
    await s.post('/level', { level: 1 });
    const inv: any = await (await s.post('/invoice', { level: 1 })).json();
    const paid: any = await (await s.post('/pay', { level: 1, invoice: inv.invoice })).json();
    assert.equal(paid.status, 'paid');
    const r: any = await (await fetch(`${s.base}/receipts?session=${session.id}`)).json();
    assert.equal(r.receipts.length, 1);
  } finally { s.stop(); }
});

test('http: rejects a missing or unknown token, bad levels and oversized bodies', async () => {
  const s = await serve();
  try {
    assert.equal((await s.post('/session', {}, null)).status, 400);
    assert.equal((await s.post('/topup')).status, 401);
    await s.post('/session');
    for (const level of [0, -1, 1.5, '1', null]) assert.equal((await s.post('/level', { level })).status, 400);
    assert.equal((await s.post('/level', { level: 1, pad: 'x'.repeat(5000) })).status, 413);
  } finally { s.stop(); }
});

test('http: limits new sessions per address but lets an existing one through', async () => {
  const s = await serve({ sessionsPerIpHour: 1 });
  try {
    assert.equal((await s.post('/session')).status, 200);
    assert.equal((await s.post('/session', {}, token(2))).status, 429);
    assert.equal((await s.post('/session')).status, 200);
  } finally { s.stop(); }
});

test('http: limits requests per address', async () => {
  const s = await serve({ requestsPerIpMinute: 2 });
  try {
    await fetch(s.base + '/stats'); await fetch(s.base + '/stats');
    assert.equal((await fetch(s.base + '/stats')).status, 429);
  } finally { s.stop(); }
});

test('http: only a listed site may call from a browser', async () => {
  const s = await serve();
  try {
    const from = async (origin: string) =>
      (await fetch(s.base + '/session', { method: 'OPTIONS', headers: { origin } })).headers.get('access-control-allow-origin');
    assert.equal(await from('https://site.example'), 'https://site.example');
    assert.equal(await from('https://evil.example'), null);
  } finally { s.stop(); }
});

test('http: health fails when the nodes stop answering', async () => {
  const s = await serve();
  try {
    assert.equal((await fetch(s.base + '/health')).status, 200);
    s.fiber.api.channels = async () => { throw new Error('down'); };
    s.clock.t += 61_000;
    await s.engine.tick();
    assert.equal((await fetch(s.base + '/health')).status, 503);
  } finally { s.stop(); }
});

test('proof: a paid skip can be looked up by its hash, anything else cannot', async () => {
  const s = await serve();
  try {
  const t = token(77);
  await s.post('/session', {}, t);
  await s.post('/level', { level: 1 }, t);
  const i: any = await (await s.post('/invoice', { level: 1 }, t)).json();
  assert.equal((await fetch(`${s.base}/proof?hash=${i.paymentHash}`)).status, 404); // billed is not paid
  await s.post('/pay', { level: 1, invoice: i.invoice }, t);
  const p: any = await (await fetch(`${s.base}/proof?hash=${i.paymentHash}`)).json();
  assert.equal(p.received, true);
  assert.equal(p.level, 1);
  assert.match(p.secret, /^0x[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(p).includes(t), false);
  assert.equal((await fetch(`${s.base}/proof?hash=nope`)).status, 400);
  } finally { s.stop(); }
});
