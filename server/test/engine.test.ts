import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup, token } from './fake.ts';

const T = token(1);

test('session: leases a main and a reserve channel, and a retry returns the same session', async () => {
  const { engine, store } = await setup();
  const a = engine.start(T), b = engine.start(T);
  assert.equal(a.status, 'active');
  assert.equal(a.id, b.id);
  assert.equal(store.all("SELECT * FROM channels WHERE state = 'leased'").length, 2);
});

test('pool: never refills while someone is playing, then refills to the target and no further', async () => {
  const { engine, fiber, store, play, clock, cfg } = await setup();
  assert.equal(fiber.opened, 4);
  engine.start(T);
  await play(T, 1);
  await engine.tick(); await engine.tick();
  assert.equal(fiber.opened, 4);
  clock.t += cfg.quietMs + 1;
  await engine.tick(); await engine.tick(); await engine.tick();
  assert.equal(fiber.opened, 6);
  assert.equal(store.all("SELECT * FROM channels WHERE state = 'ready'").length, 4);
});

test('pool: waits for a quiet spell after the player stops, so a second game is not slowed down', async () => {
  const { engine, fiber, play, clock, cfg } = await setup();
  engine.start(T);
  await play(T, 1);
  engine.close(T);
  await engine.tick(); await engine.tick();
  assert.equal(fiber.opened, 4);
  clock.t += cfg.quietMs + 1;
  await engine.tick(); await engine.tick();
  assert.ok(fiber.opened > 4);
});

test('pool: does not refill while someone pays from their own wallet', async () => {
  const { engine, fiber, clock, cfg } = await setup();
  engine.start(T); engine.startLevel(T, 1);
  clock.t += cfg.quietMs + 1;
  const own = token(50);
  engine.startOwn(own, false, true); engine.startLevel(own, 1);
  await engine.tick(); await engine.tick();
  assert.equal(fiber.opened, 4);
});

test('pool: when low it refills during play, one channel at a time', async () => {
  const { engine, fiber } = await setup({ poolLow: 2 });
  fiber.ready = false;
  engine.start(T);
  await engine.tick(); await engine.tick();
  assert.equal(fiber.opened, 5);
});

test('queue: when none are free visitors wait in order and are served without an error', async () => {
  const { engine, fiber } = await setup({ poolTarget: 2 });
  fiber.ready = false;
  assert.equal(engine.start(token(1)).status, 'active');
  const second = engine.start(token(2)), third = engine.start(token(3));
  assert.deepEqual([second.status, (second as any).position, (third as any).position], ['waiting', 1, 2]);
  await engine.tick();
  for (const c of [...fiber.channels.values()].slice(-2)) c.state = 'ChannelReady';
  fiber.ready = true;
  await engine.tick();
  assert.equal(engine.read(token(2)).status, 'active');
});

test('queue: a visitor who leaves gives up the place', async () => {
  const { engine, fiber, clock, cfg } = await setup({ poolTarget: 2 });
  fiber.ready = false;
  engine.start(token(1)); engine.start(token(2));
  clock.t += cfg.queueIdleMs + 1;
  engine.start(token(3));
  assert.equal((engine.read(token(3)) as any).position, 1);
});

test('pay: one level writes one receipt and spends only this session\'s channel', async () => {
  const { engine, fiber, play, cfg, store } = await setup();
  const s = engine.start(T);
  const r = await play(T, 1);
  assert.equal(r.status, 'paid');
  assert.equal(engine.receipts(s.id).length, 1);
  assert.equal((engine.read(T) as any).balance, cfg.funding - cfg.reserved - cfg.price);
  const main = store.get<any>('SELECT c.outpoint FROM sessions s JOIN channels c ON c.id = s.main')!;
  assert.equal(fiber.sends[0].outpoint, main.outpoint);
});

test('receipts: the same payment never unlocks a second level', async () => {
  const { engine, fiber } = await setup();
  const s = engine.start(T);
  engine.startLevel(T, 1); engine.startLevel(T, 2);
  const i = await engine.invoice(T, 1) as any;
  await engine.pay(T, 1, i.invoice);
  assert.deepEqual(await engine.pay(T, 2, i.invoice), { status: 'refused', reason: 'invoice_already_used' });
  assert.equal(engine.verify({ paymentHash: i.paymentHash, session: s.id, level: 1 }).valid, true);
  assert.equal(engine.verify({ paymentHash: i.paymentHash, session: s.id, level: 2 }).valid, false);
  assert.equal(fiber.sends.length, 1);
});

test('receipts: one session\'s payment is worth nothing in another', async () => {
  const { engine, play } = await setup();
  engine.start(T);
  const other = engine.start(token(2));
  const r = await play(T, 1) as any;
  assert.equal(engine.verify({ paymentHash: r.receipt.payment_hash, session: other.id, level: 1 }).valid, false);
});

test('receipts: the database itself rejects a reused hash or level', async () => {
  const { store } = await setup();
  store.run("INSERT INTO receipts VALUES ('h1', 's', 1, 1, 1)");
  assert.throws(() => store.run("INSERT INTO receipts VALUES ('h1', 's', 2, 1, 1)"));
  assert.throws(() => store.run("INSERT INTO receipts VALUES ('h2', 's', 1, 1, 1)"));
});

test('pay: sending the same request twice at once moves money once', async () => {
  const { engine, fiber } = await setup();
  engine.start(T); engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  const [a, b] = await Promise.all([engine.pay(T, 1, i.invoice), engine.pay(T, 1, i.invoice)]);
  assert.deepEqual([a.status, b.status], ['paid', 'paid']);
  assert.equal(fiber.sends.length, 1);
});

test('pay: refuses a level that was never started, a wrong price and a foreign invoice', async () => {
  const { engine, fiber, cfg } = await setup();
  const s = engine.start(T); engine.startLevel(T, 1);
  const unplayed = fiber.makeInvoice(cfg.price, `skippa:${s.id}:2`);
  const dear = fiber.makeInvoice(cfg.price * 3, `skippa:${s.id}:1`);
  const foreign = fiber.makeInvoice(cfg.price, 'skippa:someone-else:1');
  assert.deepEqual(await engine.pay(T, 2, unplayed.invoice), { status: 'refused', reason: 'level_not_started' });
  assert.deepEqual(await engine.pay(T, 1, dear.invoice), { status: 'refused', reason: 'wrong_price' });
  assert.deepEqual(await engine.pay(T, 1, foreign.invoice), { status: 'refused', reason: 'wrong_invoice' });
  assert.equal(fiber.sends.length, 0);
});

test('budget: never spends past the session cap', async () => {
  const { engine, fiber, play } = await setup({ capLevels: 3 });
  engine.start(T);
  for (let l = 1; l <= 3; l++) assert.equal((await play(T, l)).status, 'paid');
  assert.deepEqual(await play(T, 4), { status: 'refused', reason: 'over_budget' });
  assert.equal(fiber.sends.length, 3);
});

test('limit: the player\'s own limit stops payments, the game cannot pass it, and raising it resumes', async () => {
  const { engine, fiber, play, cfg } = await setup();
  engine.start(T);
  assert.equal(engine.setLimit(T, cfg.price * 2).limit, cfg.price * 2);
  for (let l = 1; l <= 2; l++) assert.equal((await play(T, l)).status, 'paid');
  assert.deepEqual(await play(T, 3), { status: 'refused', reason: 'over_limit' });
  assert.equal(fiber.sends.length, 2);
  engine.setLimit(T, cfg.price * 3);
  assert.equal((await play(T, 4)).status, 'paid');
  engine.setLimit(T, null);
  assert.equal((await play(T, 5)).status, 'paid');
});

test('live balance: read from the node, it falls with each payment and matches our records', async () => {
  const { engine, play, cfg } = await setup();
  engine.start(T);
  const before = (await engine.liveBalance(T)).channels[0];
  await play(T, 1);
  const after = (await engine.liveBalance(T)).channels[0];
  assert.equal(before.balance! - after.balance!, cfg.price);
  assert.equal(after.balance, after.recorded);
});

test('run dry: falls back to the ad, then top-up resumes at once on the reserve without opening a channel', async () => {
  const { engine, fiber, play, store } = await setup();
  engine.start(T);
  await engine.tick(); await engine.tick();
  for (let l = 1; l <= 10; l++) assert.equal((await play(T, l)).status, 'paid');
  assert.deepEqual(await play(T, 11), { status: 'ad', reason: 'low_balance' });
  const opened = fiber.opened;
  engine.topup(T); engine.topup(T);
  assert.equal((await play(T, 11)).status, 'paid');
  assert.equal(fiber.opened, opened);
  const reserve = store.get<any>('SELECT c.outpoint FROM sessions s JOIN channels c ON c.id = s.reserve')!;
  assert.equal(fiber.sends.at(-1)!.outpoint, reserve.outpoint);
});

test('pay: a clear refusal from the node gives the ad, and the level can be paid again', async () => {
  const { engine, fiber, play } = await setup();
  engine.start(T);
  fiber.payMode = 'reject';
  assert.deepEqual(await play(T, 1), { status: 'ad', reason: 'payment_failed' });
  fiber.payMode = 'ok';
  assert.equal((await play(T, 1)).status, 'paid');
});

test('pay: a timeout after the money moved still ends in exactly one receipt', async () => {
  const { engine, fiber, play } = await setup();
  const s = engine.start(T);
  fiber.payMode = 'timeout-but-paid';
  assert.equal((await play(T, 1)).status, 'paid');
  assert.equal((await play(T, 1)).status, 'paid');
  assert.equal(engine.receipts(s.id).length, 1);
  assert.equal(fiber.sends.length, 1);
});

test('restart: a payment left pending is settled from the node, not sent again', async () => {
  const { engine, fiber, store, cfg } = await setup();
  const s = engine.start(T); engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  const main = store.get<any>('SELECT main FROM sessions')!.main;
  store.run("INSERT INTO payments VALUES (?, ?, 1, ?, ?, 'pending', ?)", i.paymentHash, s.id, main, cfg.price, Date.now());
  fiber.invoices.get(i.invoice)!.paid = true;
  await engine.tick();
  assert.equal(engine.receipts(s.id).length, 1);
  assert.equal(fiber.sends.length, 0);
});

test('close: returns the balance at once, the link only when on chain, and closes once', async () => {
  const { engine, fiber, play, cfg } = await setup();
  engine.start(T);
  await play(T, 1);
  fiber.landed = false;
  const c = engine.close(T) as any;
  assert.equal(c.status, 'closing');
  assert.equal(c.returned, cfg.funding - cfg.reserved - cfg.price);
  engine.close(T);
  await engine.tick(); await engine.tick();
  assert.equal((engine.read(T) as any).channels[0].closeTx, null);
  fiber.landed = true;
  await engine.tick();
  const done = engine.read(T) as any;
  assert.equal(done.status, 'closed');
  assert.match(done.channels[0].closeTx, /^0xclose/);
  assert.equal(fiber.closed.length, 1);
});

test('close: an unused reserve returns to the pool, a used one is closed too', async () => {
  const { engine, fiber, play, store } = await setup();
  engine.start(T);
  for (let l = 1; l <= 10; l++) await play(T, l);
  engine.topup(T);
  await play(T, 11);
  engine.close(T);
  await engine.tick(); await engine.tick();
  assert.equal(fiber.closed.length, 2);
  engine.start(token(2));
  const reserve = store.get<any>("SELECT reserve FROM sessions WHERE status = 'active'")!.reserve;
  engine.close(token(2));
  assert.equal(store.get<any>('SELECT state FROM channels WHERE id = ?', reserve)!.state, 'ready');
});

test('close: no payment is accepted after Stop', async () => {
  const { engine } = await setup();
  engine.start(T); engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  engine.close(T);
  await assert.rejects(engine.pay(T, 1, i.invoice), /session is closing/);
});

test('idle: an abandoned session gives its channels back', async () => {
  const { engine, store, clock, cfg } = await setup();
  engine.start(T);
  clock.t += cfg.idleMs + 1;
  await engine.tick();
  assert.equal(engine.read(T).status, 'closed');
  assert.equal(store.all("SELECT * FROM channels WHERE state = 'leased'").length, 0);
});

test('limits: the daily cap refuses new sessions', async () => {
  const { engine } = await setup({ sessionsPerDay: 1 });
  engine.start(T);
  assert.throws(() => engine.start(token(2)), /used up/);
});

test('overcharge: three unplayed levels are billed, all refused, and nothing is sent', async () => {
  const { engine, fiber, play } = await setup();
  engine.start(T);
  await play(T, 1);
  const r = await engine.overcharge(T);
  assert.deepEqual(r.attempts.map((a) => a.level), [2, 3, 4]);
  for (const a of r.attempts) assert.deepEqual(a.result, { status: 'refused', reason: 'level_not_started' });
  assert.equal(r.balanceBefore, r.balanceAfter);
  assert.equal(fiber.sends.length, 1);
  assert.equal((await play(T, 2)).status, 'paid'); // the real level still works afterwards
});

test('levels: a wallet can join mid-game, but levels cannot be jumped after that', async () => {
  const { engine } = await setup();
  engine.start(T);
  engine.startLevel(T, 5);
  assert.throws(() => engine.startLevel(T, 7), /in order/);
  engine.startLevel(T, 6);
});

test('ads: counted once per level, and never for a paid level', async () => {
  const { engine, play } = await setup();
  engine.start(T);
  await play(T, 1);
  engine.adShown(T, 1);
  engine.startLevel(T, 2);
  engine.adShown(T, 2); engine.adShown(T, 2);
  assert.equal((engine.read(T) as any).adsSeen, 1);
});

test('stats: test sessions stay out of the public numbers but keep their own dashboard', async () => {
  const { engine, play } = await setup();
  const mine = engine.start(T, true);
  await play(T, 1);
  assert.equal(engine.stats().levelsSkipped, 0);
  assert.equal(engine.dashboard(null).paid, 0);
  assert.equal(engine.dashboard(mine.id).paid, 1);
  engine.start(token(2));
  await play(token(2), 1);
  engine.startLevel(token(2), 2); engine.adShown(token(2), 2);
  assert.equal(engine.stats().levelsSkipped, 1);
  const d = engine.dashboard(null);
  assert.deepEqual([d.paid, d.ads, d.levels.length], [1, 1, 2]);
});

test('own wallet: the level opens only when the game node says the invoice is paid, and uses no pool channel', async () => {
  const { engine, fiber, store } = await setup();
  const s = engine.startOwn(T);
  engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  assert.deepEqual(await engine.check(T, 1), { status: 'open' });
  assert.equal(engine.receipts(s.id).length, 0);
  fiber.invoices.get(i.invoice)!.paid = true; // an outside wallet pays
  assert.equal((await engine.check(T, 1)).status, 'paid');
  assert.equal((await engine.check(T, 1)).status, 'paid');
  assert.equal(engine.receipts(s.id).length, 1);
  engine.startLevel(T, 2);
  assert.deepEqual(await engine.check(T, 2), { status: 'open' });
  assert.equal(store.all("SELECT * FROM channels WHERE state = 'leased'").length, 0);
});

test('own wallet: never touches our demo funds, and closes cleanly', async () => {
  const { engine, fiber, clock, cfg } = await setup();
  engine.startOwn(T); engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  await assert.rejects(engine.pay(T, 1, i.invoice), /demo wallet/);
  await assert.rejects(engine.overcharge(T), /demo wallet/);
  assert.throws(() => engine.topup(T), /demo wallet/);
  assert.equal(fiber.sends.length, 0);
  assert.equal(engine.close(T).status, 'closed');
  engine.startOwn(token(2));
  clock.t += cfg.idleMs + 1;
  await engine.tick();
  assert.equal(engine.read(token(2)).status, 'closed');
});

test('own wallet: refused politely when the public network cannot reach us', async () => {
  const { engine, fiber } = await setup();
  fiber.inbound = 0;
  await engine.tick();
  assert.throws(() => engine.startOwn(T), /demo wallet still works/);
  assert.equal(engine.stats().ownWallet, false);
  assert.equal(engine.startOwn(token(7), false, true).status, 'active', 'a direct channel does not need the public network');
});

test('own wallet: a payment that lands after the player left is still recorded, once', async () => {
  const { engine, fiber } = await setup();
  const s = engine.startOwn(T); engine.startLevel(T, 1);
  const i = await engine.invoice(T, 1) as any;
  engine.close(T);
  fiber.invoices.get(i.invoice)!.paid = true;
  await engine.tick(); await engine.tick();
  assert.equal(engine.receipts(s.id).length, 1);
});
