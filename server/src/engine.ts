import { createHash, randomBytes } from 'node:crypto';
import type { Config } from './config.ts';
import { RpcError, type Fiber } from './fiber.ts';
import type { Channel, Invoice, Payment, Receipt, Session, Store } from './store.ts';

export type Refusal = 'level_not_started' | 'wrong_price' | 'wrong_invoice' | 'invoice_already_used' | 'over_budget' | 'over_limit';
export type PayResult =
  | { status: 'paid'; receipt: Receipt }
  | { status: 'ad'; reason: 'low_balance' | 'payment_failed' }
  | { status: 'refused'; reason: Refusal }
  | { status: 'pending' };

export class UserError extends Error {
  code: number;
  constructor(code: number, message: string) { super(message); this.code = code; }
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function createEngine(store: Store, fiber: Fiber, cfg: Config, log: (...a: unknown[]) => void = console.log, now = Date.now) {
  const { get, all, run, tx } = store;
  const inflight = new Map<string, Promise<PayResult>>();
  const seen = new Map<string, number>();       // queued sessions: last poll
  let opens: number[] = [];                     // opens requested, not yet ready or failed
  let knownFailures: Set<string> | null = null;
  let backoffUntil = 0;
  let lastGoodPass = now();
  let inbound = 0;                              // what outside wallets can still pay us
  let ticking: Promise<void> | null = null;
  let again = false;

  const byId = (id: string) => get<Session>('SELECT * FROM sessions WHERE id = ?', id)!;
  const channel = (id: string) => get<Channel>('SELECT * FROM channels WHERE id = ?', id)!;
  const free = () => get<{ n: number }>("SELECT count(*) n FROM channels WHERE state = 'ready'")!.n;
  const touch = (s: Session) => run('UPDATE sessions SET last_action = ? WHERE id = ?', now(), s.id);
  const spentOn = (id: string) =>
    get<{ n: number }>("SELECT coalesce(sum(amount), 0) n FROM payments WHERE channel = ? AND status != 'failed'", id)!.n;
  const left = (id: string) => channel(id).capacity - spentOn(id);
  const inUse = (s: Session) => (s.topped_up ? [s.main!, s.reserve!] : [s.main!]);

  function auth(token: string): Session {
    const s = get<Session>('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
    if (!s) throw new UserError(401, 'This session is not known. Start a new one.');
    return s;
  }
  function active(token: string): Session {
    const s = auth(token);
    if (s.status !== 'active') throw new UserError(409, `This session is ${s.status}.`);
    touch(s);
    return s;
  }

  // Oldest visitor first. Each gets a main channel and a reserve, or keeps waiting.
  function assign() {
    for (const s of all<Session>("SELECT * FROM sessions WHERE status = 'waiting' ORDER BY created_at, rowid")) {
      if (now() - (seen.get(s.id) ?? s.created_at) > cfg.queueIdleMs) {
        run("UPDATE sessions SET status = 'closed' WHERE id = ?", s.id);
        seen.delete(s.id);
        continue;
      }
      const leased = tx(() => {
        const pair = all<Channel>("SELECT * FROM channels WHERE state = 'ready' ORDER BY rowid LIMIT 2");
        if (pair.length < 2) return false;
        for (const c of pair) run("UPDATE channels SET state = 'leased', session = ? WHERE id = ?", s.id, c.id);
        run("UPDATE sessions SET status = 'active', main = ?, reserve = ?, last_action = ? WHERE id = ?", pair[0].id, pair[1].id, now(), s.id);
        return true;
      });
      if (!leased) break;
      seen.delete(s.id);
      wake();
    }
  }

  function view(s: Session) {
    const base = { id: s.id, status: s.status, price: cfg.price, cap: cfg.price * cfg.capLevels, limit: s.player_limit };
    if (s.status === 'waiting') {
      const queue = all<{ id: string }>("SELECT id FROM sessions WHERE status = 'waiting' ORDER BY created_at, rowid");
      return { ...base, position: queue.findIndex((q) => q.id === s.id) + 1 };
    }
    if (s.own) {
      const paid = all<Receipt>('SELECT * FROM receipts WHERE session = ? ORDER BY level', s.id);
      return {
        ...base, own: true, level: s.started_level, levelsPaid: paid.length, spent: paid.reduce((n, r) => n + r.amount, 0),
        adsSeen: get<{ n: number }>('SELECT count(*) n FROM ads WHERE session = ?', s.id)!.n,
        lastPayment: paid.length ? paid.reduce((a, b) => (b.paid_at >= a.paid_at ? b : a)) : null,
      };
    }
    if (!s.main) return base;
    const used = inUse(s).map(channel);
    const receipts = all<Receipt>('SELECT * FROM receipts WHERE session = ? ORDER BY level', s.id);
    return {
      ...base,
      balance: s.status === 'active' ? left(used.at(-1)!.id) : 0,
      spent: receipts.reduce((n, r) => n + r.amount, 0),
      levelsPaid: receipts.length,
      adsSeen: get<{ n: number }>('SELECT count(*) n FROM ads WHERE session = ?', s.id)!.n,
      level: s.started_level,
      lastPayment: receipts.length ? receipts.reduce((a, b) => (b.paid_at >= a.paid_at ? b : a)) : null,
      toppedUp: s.topped_up === 1,
      returned: s.returned,
      closingAt: s.closing_at,
      channels: used.map((c) => ({ id: c.id, openTx: c.outpoint.slice(0, 66), state: c.state, closeTx: c.state === 'closed' ? c.close_tx : null })),
    };
  }

  function start(token: string, test = false) {
    const known = get<Session>('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
    if (known) return view(known);
    const since = now() - 24 * 3600_000;
    if (get<{ n: number }>('SELECT count(*) n FROM sessions WHERE own = 0 AND created_at > ?', since)!.n >= cfg.sessionsPerDay) {
      throw new UserError(429, 'Today\'s demo wallets are used up. You can still play with ads.');
    }
    if (get<{ n: number }>("SELECT count(*) n FROM sessions WHERE status = 'waiting'")!.n >= cfg.maxQueue) {
      throw new UserError(429, 'The queue is full right now. You can still play with ads.');
    }
    const id = randomBytes(12).toString('hex');
    run("INSERT INTO sessions (id, token_hash, status, created_at, last_action, test) VALUES (?, ?, 'waiting', ?, ?, ?)", id, sha(token), now(), now(), test ? 1 : 0);
    seen.set(id, now());
    assign();
    return view(byId(id));
  }

  // The player pays from their own Fiber wallet, so no channel is leased and nothing of ours is at stake.
  /** direct: the player has a channel with our node, so the public network does not matter. */
  function startOwn(token: string, test = false, direct = false) {
    const known = get<Session>('SELECT * FROM sessions WHERE token_hash = ?', sha(token));
    if (known) return view(known);
    if (!direct && inbound < cfg.price) throw new UserError(503, 'Payments from outside wallets are not available right now. The demo wallet still works.');
    const id = randomBytes(12).toString('hex');
    run("INSERT INTO sessions (id, token_hash, status, created_at, last_action, test, own) VALUES (?, ?, 'active', ?, ?, ?, 1)", id, sha(token), now(), now(), test ? 1 : 0);
    return view(byId(id));
  }

  // Asks the game's node whether an outside wallet has paid this level's invoice.
  async function check(token: string, level: number): Promise<{ status: 'paid'; receipt: Receipt } | { status: 'open' }> {
    const s = active(token);
    const done = get<Receipt>('SELECT * FROM receipts WHERE session = ? AND level = ?', s.id, level);
    if (done) return { status: 'paid', receipt: done };
    for (const i of all<Invoice>('SELECT * FROM invoices WHERE session = ? AND level = ? ORDER BY expires_at DESC LIMIT 3', s.id, level)) {
      if (await fiber.invoicePaid(i.payment_hash)) return { status: 'paid', receipt: writeReceipt(i.payment_hash) };
    }
    return { status: 'open' };
  }

  const demoOnly = (s: Session) => { if (s.own) throw new UserError(409, 'This only works with a demo wallet.'); return s; };

  function read(token: string) {
    const s = auth(token);
    if (s.status === 'waiting') { seen.set(s.id, now()); assign(); }
    return view(byId(s.id));
  }

  // Player side: the wallet only ever pays for a level recorded here.
  function startLevel(token: string, level: number) {
    const s = active(token);
    // The first level may be any number: a player can pick up a wallet mid-game.
    if (s.started_level > 0 && level > s.started_level + 1) throw new UserError(409, 'Levels start in order.');
    if (level > s.started_level) run('UPDATE sessions SET started_level = ? WHERE id = ?', level, s.id);
    return { level };
  }

  // Game side: one open invoice per level.
  async function invoice(token: string, level: number): Promise<{ status: 'paid'; receipt: Receipt } | { status: 'open'; invoice: string; paymentHash: string; amount: number }> {
    const s = active(token);
    const receipt = get<Receipt>('SELECT * FROM receipts WHERE session = ? AND level = ?', s.id, level);
    if (receipt) return { status: 'paid', receipt };
    const old = get<Invoice>(`SELECT i.* FROM invoices i LEFT JOIN payments p USING (payment_hash)
      WHERE i.session = ? AND i.level = ? AND (p.status = 'pending' OR (p.status IS NULL AND i.expires_at > ?)) LIMIT 1`, s.id, level, now() + 15_000);
    if (old) return { status: 'open', invoice: old.invoice, paymentHash: old.payment_hash, amount: old.amount };
    const seconds = s.own ? cfg.ownInvoiceSeconds : cfg.invoiceSeconds;
    const made = await fiber.newInvoice(cfg.price, `skippa:${s.id}:${level}`, seconds);
    run('INSERT INTO invoices VALUES (?, ?, ?, ?, ?, ?)', made.paymentHash, s.id, level, cfg.price, made.invoice, now() + seconds * 1000);
    return { status: 'open', ...made, amount: cfg.price };
  }

  // Player side. Every refusal happens before any money can move.
  async function pay(token: string, level: number, invoiceText: string): Promise<PayResult> {
    demoOnly(active(token));
    let parsed;
    try { parsed = await fiber.parseInvoice(invoiceText); } catch (e) {
      if (e instanceof RpcError) return { status: 'refused', reason: 'wrong_invoice' };
      throw e;
    }
    const s = active(token); // may have changed while we waited
    const hash = parsed.paymentHash;
    const running = inflight.get(hash);
    const decision = tx((): PayResult | 'join' | { channel: Channel } => {
      const refuse = (reason: Refusal): PayResult => ({ status: 'refused', reason });
      if (level > s.started_level) return refuse('level_not_started');
      if (parsed.description !== `skippa:${s.id}:${level}`) {
        return refuse(get('SELECT 1 FROM payments WHERE payment_hash = ?', hash) ? 'invoice_already_used' : 'wrong_invoice');
      }
      if (parsed.amount !== cfg.price) return refuse('wrong_price');
      const receipt = get<Receipt>('SELECT * FROM receipts WHERE session = ? AND level = ?', s.id, level);
      if (receipt) return { status: 'paid', receipt };
      const prior = get<Payment>("SELECT * FROM payments WHERE session = ? AND level = ? AND status != 'failed'", s.id, level);
      if (prior) return prior.payment_hash === hash && running ? 'join' : { status: 'pending' };
      if (get('SELECT 1 FROM payments WHERE payment_hash = ?', hash)) return refuse('invoice_already_used');
      const spent = get<{ n: number }>("SELECT coalesce(sum(amount), 0) n FROM payments WHERE session = ? AND status != 'failed'", s.id)!.n;
      if (spent + cfg.price > cfg.price * cfg.capLevels) return refuse('over_budget');
      if (s.player_limit !== null && spent + cfg.price > s.player_limit) return refuse('over_limit');
      const c = channel(inUse(s).at(-1)!);
      if (c.capacity - spentOn(c.id) < cfg.price) return { status: 'ad', reason: 'low_balance' };
      run("INSERT INTO payments VALUES (?, ?, ?, ?, ?, 'pending', ?)", hash, s.id, level, c.id, cfg.price, now());
      return { channel: c };
    });
    if (decision === 'join') return running!;
    if (!('channel' in decision)) return decision;
    const began = performance.now();
    const job = send(hash, invoiceText, decision.channel).finally(() => {
      const ms = Math.round(performance.now() - began);
      if (ms > 1000) log('slow payment', ms, 'ms, channels opening:', opens.length);
      inflight.delete(hash);
    });
    inflight.set(hash, job);
    return job;
  }

  async function send(hash: string, invoiceText: string, c: Channel): Promise<PayResult> {
    try {
      await fiber.pay(invoiceText, cfg.price, c.outpoint);
    } catch (e) {
      log('pay', hash, errText(e));
      // A clear "no" from the node is final. After a timeout the money may have moved, so leave it to reconcile.
      if (e instanceof RpcError) return fail(hash);
    }
    const end = performance.now() + cfg.payWaitMs;
    while (performance.now() < end) {
      try {
        const r = await settle(hash);
        if (r) return r;
      } catch (e) { log('settle', hash, errText(e)); await sleep(250); }
      await sleep(20);
    }
    return { status: 'pending' };
  }

  function fail(hash: string): PayResult {
    run("UPDATE payments SET status = 'failed' WHERE payment_hash = ? AND status = 'pending'", hash);
    return { status: 'ad', reason: 'payment_failed' };
  }

  function writeReceipt(hash: string): Receipt {
    return tx(() => {
      const i = get<Invoice>('SELECT * FROM invoices WHERE payment_hash = ?', hash)!;
      run('INSERT OR IGNORE INTO receipts VALUES (?, ?, ?, ?, ?)', hash, i.session, i.level, i.amount, now());
      run("UPDATE payments SET status = 'paid' WHERE payment_hash = ?", hash);
      return get<Receipt>('SELECT * FROM receipts WHERE session = ? AND level = ?', i.session, i.level)!;
    });
  }

  // The receipt comes from the game node's own invoice record, never from what a client claims.
  async function settle(hash: string): Promise<PayResult | null> {
    if (await fiber.invoicePaid(hash)) {
      return { status: 'paid', receipt: writeReceipt(hash) };
    }
    if ((await fiber.paymentState(hash)) === 'Failed') return fail(hash);
    return null;
  }

  function verify(q: { paymentHash: string; session: string; level: number }) {
    const ok = get('SELECT 1 FROM receipts WHERE payment_hash = ? AND session = ? AND level = ?', q.paymentHash, q.session, q.level);
    return { valid: ok !== undefined };
  }

  /** Public proof of one payment. Asks both nodes again, so it never just repeats our own database. */
  async function proof(hash: string) {
    const r = get<Receipt>('SELECT * FROM receipts WHERE payment_hash = ?', hash);
    if (!r) throw new UserError(404, 'We have no paid skip with that payment hash.');
    const p = get<Payment>('SELECT * FROM payments WHERE payment_hash = ?', hash);
    const [received, secret] = await Promise.all([fiber.invoicePaid(hash), p ? fiber.paymentSecret(hash) : null]);
    const c = p && channel(p.channel);
    return {
      paymentHash: hash, session: r.session, level: r.level, amount: r.amount, paidAt: r.paid_at,
      received, secret, payer: p ? 'demo' : 'own',
      openTx: c ? c.outpoint.slice(0, 66) : null, closeTx: c && c.state === 'closed' ? c.close_tx : null,
    };
  }

  // The game shows an ad for a level. Levels already paid are never counted.
  function adShown(token: string, level: number) {
    const s = active(token);
    if (level > s.started_level) throw new UserError(409, 'That level has not started.');
    if (!get('SELECT 1 FROM receipts WHERE session = ? AND level = ?', s.id, level)) {
      run('INSERT OR IGNORE INTO ads VALUES (?, ?, ?)', s.id, level, now());
    }
    return view(byId(s.id));
  }

  // The refusal demo: the game side bills three levels nobody played, through the same pay path as a real level.
  async function overcharge(token: string) {
    const s = demoOnly(active(token));
    const id = inUse(s).at(-1)!;
    const balance = async () => (await fiber.channels()).find((c) => c.id === id)?.localBalance ?? null;
    const before = await balance();
    const attempts = [];
    for (let level = s.started_level + 1; level <= s.started_level + 3; level++) {
      const i = await invoice(token, level);
      if (i.status !== 'open') continue;
      attempts.push({ level, amount: i.amount, paymentHash: i.paymentHash, result: await pay(token, level, i.invoice) });
    }
    return { attempts, channel: id, balanceBefore: before, balanceAfter: await balance() };
  }

  // Instant: the reserve was leased with the session.
  /** The player's own spending limit. The wallet refuses to pay past it, whatever the game asks. */
  function setLimit(token: string, amount: number | null) {
    const s = active(token);
    run('UPDATE sessions SET player_limit = ? WHERE id = ?', amount, s.id);
    return view(byId(s.id));
  }

  /** The balance as the Fiber node reports it right now, for each channel this session uses. */
  async function liveBalance(token: string) {
    const s = demoOnly(auth(token));
    if (!s.main) return { channels: [], at: now() };
    const ids = inUse(s);
    const nodes = await fiber.channels();
    return {
      at: now(),
      channels: ids.map((id) => {
        const c = channel(id), n = nodes.find((x) => x.id === id);
        return { id, capacity: c.capacity, balance: n ? n.localBalance : null, recorded: c.capacity - spentOn(id) };
      }),
    };
  }

  function topup(token: string) {
    const s = demoOnly(active(token));
    run('UPDATE sessions SET topped_up = 1 WHERE id = ?', s.id);
    return view(byId(s.id));
  }

  function close(token: string) {
    const s = auth(token);
    if (s.status === 'waiting') run("UPDATE sessions SET status = 'closed' WHERE id = ?", s.id);
    if (s.status === 'active' && s.own) run("UPDATE sessions SET status = 'closed' WHERE id = ?", s.id);
    else if (s.status === 'active') end(s);
    return view(byId(s.id));
  }

  function end(s: Session) {
    tx(() => {
      const touched = inUse(s);
      const used = touched.filter((id) => spentOn(id) > 0 || id === s.main);
      const returned = touched.reduce((n, id) => n + left(id), 0);
      for (const id of [s.main!, s.reserve!]) {
        // An untouched reserve goes back to the pool as it is.
        if (used.includes(id)) run("UPDATE channels SET state = 'closing' WHERE id = ?", id);
        else run("UPDATE channels SET state = 'ready', session = NULL WHERE id = ?", id);
      }
      run("UPDATE sessions SET status = 'closing', returned = ?, closing_at = ? WHERE id = ?", returned, now(), s.id);
    });
    wake();
  }

  // One pass of the background job: reconcile payments, finish closes, adopt and refill channels, serve the queue.
  async function pass() {
    for (const p of all<Payment>("SELECT * FROM payments WHERE status = 'pending'")) {
      if (inflight.has(p.payment_hash)) continue;
      const r = await settle(p.payment_hash);
      // Never sent, and the invoice has expired, so it can no longer be paid.
      if (!r && now() - p.created_at > (cfg.invoiceSeconds + 60) * 1000 && (await fiber.paymentState(p.payment_hash)) === null) fail(p.payment_hash);
    }

    // Payments from outside wallets can land after the player closed the tab or chose the ad.
    for (const i of all<Invoice>(`SELECT i.* FROM invoices i JOIN sessions s ON s.id = i.session
      WHERE s.own = 1 AND i.expires_at > ? AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.session = i.session AND r.level = i.level)
      ORDER BY i.expires_at DESC LIMIT 100`, now() - 120_000)) {
      if (await fiber.invoicePaid(i.payment_hash)) writeReceipt(i.payment_hash);
    }

    for (const s of all<Session>("SELECT * FROM sessions WHERE status = 'active' AND last_action < ?", now() - cfg.idleMs)) {
      if (s.own) run("UPDATE sessions SET status = 'closed' WHERE id = ?", s.id);
      else if (spentOn(s.main!) + spentOn(s.reserve!) > 0) end(s);
      else tx(() => {
        run("UPDATE channels SET state = 'ready', session = NULL WHERE session = ?", s.id);
        run("UPDATE sessions SET status = 'closed', returned = 0 WHERE id = ?", s.id);
      });
    }

    inbound = await fiber.publicInbound();
    const live = await fiber.channels();
    const node = new Map(live.map((c) => [c.id, c]));

    for (const c of all<Channel>("SELECT * FROM channels WHERE state = 'closing'")) {
      const n = node.get(c.id);
      if (n?.closeTx) {
        if (await fiber.committed(n.closeTx)) run("UPDATE channels SET state = 'closed', close_tx = ? WHERE id = ?", n.closeTx, c.id);
      } else if (n?.state === 'ChannelReady' && now() - (c.close_sent_at ?? 0) > 60_000) {
        if (get("SELECT 1 FROM payments WHERE channel = ? AND status = 'pending'", c.id)) continue;
        run('UPDATE channels SET close_sent_at = ? WHERE id = ?', now(), c.id);
        await fiber.closeChannel(c.id).catch((e) => log('close', c.id, errText(e)));
      }
    }
    run(`UPDATE sessions SET status = 'closed' WHERE status = 'closing'
      AND NOT EXISTS (SELECT 1 FROM channels WHERE session = sessions.id AND state = 'closing')`);

    for (const c of all<Channel>("SELECT * FROM channels WHERE state = 'ready'")) {
      if (node.get(c.id)?.state !== 'ChannelReady') {
        log('ALERT pool channel is not usable', c.id);
        run("UPDATE channels SET state = 'lost' WHERE id = ?", c.id);
      }
    }
    knownFailures ??= new Set(live.filter((n) => n.failure).map((n) => n.id)); // old news after a restart
    for (const n of live) {
      if (n.failure && !knownFailures.has(n.id)) {
        knownFailures.add(n.id);
        log('open failed', n.id, n.failure);
        opens.shift();
        backoffUntil = now() + cfg.openBackoffMs;
      }
      if (n.state !== 'ChannelReady' || !n.outpoint || channel(n.id)) continue;
      if (n.localBalance !== cfg.funding - cfg.reserved) continue; // not one of ours, or already spent from
      run("INSERT INTO channels (id, outpoint, capacity, state) VALUES (?, ?, ?, 'ready')", n.id, n.outpoint, n.localBalance);
      opens.shift();
      log('pool channel ready', n.id);
    }
    assign();

    const fresh = opens.filter((t) => now() - t < 5 * 60_000);
    if (fresh.length < opens.length) log('ALERT channel opens are stalling:', opens.length - fresh.length, 'not ready after 5 minutes');
    opens = fresh;
    const pending = live.filter((c) => !c.failure && !['ChannelReady', 'ShuttingDown', 'Closed', 'Stale'].includes(c.state)
      && now() - c.createdAt < 5 * 60_000).length;
    const waiting = get<{ n: number }>("SELECT count(*) n FROM sessions WHERE status = 'waiting'")!.n;
    let opening = Math.max(opens.length, pending);
    // Starting an open can freeze the payer node for over ten seconds, and payments wait behind it.
    // So refill only after a quiet spell. Someone who just pressed Stop may start again, and payments from
    // players' own wallets reach the game's node, which an open slows down too. A nearly empty pool can't wait,
    // but then open one at a time. Someone in the queue needs two channels, so they get both at once.
    const playing = get("SELECT 1 FROM sessions WHERE last_action > ? LIMIT 1", now() - cfg.quietMs) !== undefined;
    const most = !playing || waiting > 0 ? cfg.maxOpening : free() <= cfg.poolLow ? 1 : 0;
    while (opening < most && free() + opening < cfg.poolTarget + 2 * waiting && now() >= backoffUntil) {
      try {
        await fiber.ensureConnected();
        await fiber.openChannel(cfg.funding);
        opens.push(now());
        opening++;
      } catch (e) {
        log('open', errText(e));
        backoffUntil = now() + cfg.openBackoffMs;
      }
    }
  }

  function tick(): Promise<void> {
    if (ticking) { again = true; return ticking; }
    ticking = (async () => {
      do {
        again = false;
        try { await pass(); lastGoodPass = now(); } catch (e) { log('tick', errText(e)); }
      } while (again);
    })().finally(() => { ticking = null; });
    return ticking;
  }
  function wake() { if (ticking) again = true; else queueMicrotask(() => void tick()); }

  function receipts(id: string) {
    return all<Receipt>('SELECT * FROM receipts WHERE session = ? ORDER BY level', id);
  }
  function stats() {
    const r = get<{ n: number; total: number; last: number | null }>('SELECT count(*) n, coalesce(sum(amount), 0) total, max(paid_at) last FROM receipts WHERE session IN (SELECT id FROM sessions WHERE test = 0)')!;
    return { levelsSkipped: r.n, paidToDevelopers: r.total, lastPaidAt: r.last, freeWallets: Math.floor(free() / 2), ownWallet: inbound >= cfg.price };
  }

  // What the developer sees: per level, how often it was paid for and how often the ad was shown.
  function dashboard(session: string | null) {
    const scope = session ? 'session = ?' : 'session IN (SELECT id FROM sessions WHERE test = 0)';
    const args = session ? [session, session] : [];
    const levels = all<{ level: number; paid: number; ads: number; earned: number }>(`
      SELECT level, sum(paid) paid, sum(ad) ads, sum(amount) earned FROM (
        SELECT level, 1 paid, 0 ad, amount FROM receipts WHERE ${scope}
        UNION ALL SELECT level, 0, 1, 0 FROM ads WHERE ${scope}
      ) GROUP BY level ORDER BY level LIMIT 200`, ...args);
    const sum = (k: 'paid' | 'ads' | 'earned') => levels.reduce((n, l) => n + l[k], 0);
    return { levels, paid: sum('paid'), ads: sum('ads'), earned: sum('earned') };
  }

  /** False when the nodes have not answered for a minute. */
  const healthy = () => now() - lastGoodPass < 60_000;

  return { healthy, dashboard, start, startOwn, check, read, startLevel, invoice, pay, adShown, overcharge, verify, proof, setLimit, liveBalance, topup, close, tick, receipts, stats };
}
export type Engine = ReturnType<typeof createEngine>;
