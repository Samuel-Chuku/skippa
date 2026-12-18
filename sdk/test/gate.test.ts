import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLevelGate, type GateOptions, type PayResult } from '../src/index.ts';

function setup(over: Partial<GateOptions> = {}, pay?: (level: number, n: number) => PayResult) {
  const seen = { pays: [] as number[], ads: [] as string[], invoices: 0 };
  const paid = (level: number): PayResult => ({ status: 'paid', receipt: { payment_hash: 'h' + level, session: 's', level, amount: 5 } });
  const gate = createLevelGate({
    pricePerLevel: 5, sessionCap: 15,
    wallet: { startLevel: async () => {}, pay: async (l) => { seen.pays.push(l); return (pay ?? paid)(l, seen.pays.length); } },
    requestInvoice: async (l) => { seen.invoices++; return { status: 'open', invoice: 'i' + l, amount: 5 }; },
    showAd: async (_l, reason) => { seen.ads.push(reason); },
    ...over,
  });
  return { gate, seen, paid };
}

test('pays once per level, however often the game asks', async () => {
  const { gate, seen } = setup();
  gate.start(1);
  assert.deepEqual(await Promise.all([gate.level(1), gate.level(1)]), ['paid', 'paid']);
  assert.equal(await gate.level(1), 'paid');
  assert.deepEqual(seen.pays, [1]);
});

test('refuses a level that never started', async () => {
  const { gate, seen } = setup();
  await assert.rejects(gate.level(4), /never started/);
  assert.equal(seen.pays.length, 0);
});

test('never goes over the session cap, and shows the ad instead', async () => {
  const { gate, seen } = setup();
  for (const l of [1, 2, 3]) { gate.start(l); assert.equal(await gate.level(l), 'paid'); }
  gate.start(4);
  assert.equal(await gate.level(4), 'ad');
  assert.equal(gate.spent, 15);
  assert.deepEqual([seen.pays.length, seen.ads], [3, ['over_budget']]);
});

test('the player\'s limit stops payments, and can never lift the game\'s cap', async () => {
  const { gate, seen } = setup();
  gate.setPlayerLimit(10);
  for (const l of [1, 2]) { gate.start(l); assert.equal(await gate.level(l), 'paid'); }
  gate.start(3); assert.equal(await gate.level(3), 'ad');
  gate.setPlayerLimit(1000); // higher than the game's cap of 16
  gate.start(4); assert.equal(await gate.level(4), 'paid');
  gate.start(5); assert.equal(await gate.level(5), 'ad');
  assert.deepEqual([seen.pays.length, seen.ads], [3, ['over_budget', 'over_budget']]);
});

test('a resumed session counts what it already spent', async () => {
  const { gate, seen } = setup({ alreadySpent: 11 });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  assert.equal(seen.pays.length, 0);
});

test('never pays an invoice above the agreed price', async () => {
  const { gate, seen } = setup({ requestInvoice: async () => ({ status: 'open', invoice: 'x', amount: 6 }) });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  assert.equal(seen.pays.length, 0);
});

test('low balance falls back to the ad', async () => {
  const { gate, seen } = setup({}, () => ({ status: 'ad', reason: 'low_balance' }));
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  assert.deepEqual(seen.ads, ['low_balance']);
});

test('the player can choose the ad, and nothing is spent', async () => {
  const { gate, seen } = setup({ choose: async () => 'ad' });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  assert.deepEqual([seen.pays.length, seen.ads], [0, ['chosen']]);
});

test('a dropped connection is retried with the same invoice, then falls back to the ad', async () => {
  const { gate, seen, paid } = setup({}, (l, n) => { if (n === 1) throw new Error('offline'); return paid(l); });
  gate.start(1);
  assert.equal(await gate.level(1), 'paid');
  assert.deepEqual([seen.pays, seen.invoices], [[1, 1], 1]);
  const off = setup({}, () => { throw new Error('offline'); });
  off.gate.start(1);
  assert.equal(await off.gate.level(1), 'ad');
  assert.deepEqual(off.seen.ads, ['unreachable']);
});

test('an old invoice is replaced before paying', async () => {
  let t = 0;
  const { gate, seen } = setup({ now: () => t });
  gate.start(1);
  t = 100_000;
  assert.equal(await gate.level(1), 'paid');
  assert.equal(seen.invoices, 2);
});

test('a lost level start is sent again, so later levels can still be skipped', async () => {
  const starts: number[] = [];
  let offline = true;
  const { gate } = setup({ wallet: {
    startLevel: async (l) => { if (offline) throw new Error('offline'); starts.push(l); },
    pay: async (level) => ({ status: 'paid', receipt: { payment_hash: 'h', session: 's', level, amount: 5 } }),
  } });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  offline = false;
  gate.start(2);
  assert.equal(await gate.level(2), 'paid');
  assert.deepEqual(starts, [1, 2]);
});

test('a dead network never holds the player: the ad plays at the limit, and nothing is sent afterwards', async () => {
  let sends = 0, answer = () => {};
  const { gate, seen } = setup({ timeoutMs: 30,
    requestInvoice: (l) => new Promise((r) => { answer = () => r({ status: 'open', invoice: 'i' + l, amount: 5 }); }),
    wallet: { startLevel: async () => {}, pay: async () => { sends++; return { status: 'pending' }; } } });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  assert.deepEqual(seen.ads, ['slow']);
  answer(); await new Promise((r) => setTimeout(r, 20));
  assert.equal(sends, 0);
});

test('a payment that lands after the limit still counts towards the cap', async () => {
  let land = (_: PayResult) => {};
  const { gate, seen, paid } = setup({ timeoutMs: 30, wallet: { startLevel: async () => {}, pay: () => new Promise((r) => { land = r; }) } });
  gate.start(1);
  assert.equal(await gate.level(1), 'ad');
  land(paid(1)); await new Promise((r) => setTimeout(r, 5));
  assert.equal(gate.spent, 5);
  assert.deepEqual(seen.ads, ['slow']);
});
