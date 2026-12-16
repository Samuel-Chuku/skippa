// Skippa level gate. The player pushes one small payment per level, or watches the ad.
// There is deliberately no way for a game to pull money: it can only ask for a level the gate saw start.

export type PayResult =
  | { status: 'paid'; receipt: { payment_hash: string; session: string; level: number; amount: number } }
  | { status: 'ad'; reason: string }
  | { status: 'refused'; reason: string }
  | { status: 'pending' };

export { connect, type Connection } from './connect.ts';
import { toShannons, type Price } from './price.ts';
export { toShannons, type Price };

export interface Wallet {
  /** Tells the wallet that the player really started this level. */
  startLevel(level: number): Promise<unknown>;
  pay(level: number, invoice: string): Promise<PayResult>;
}

export interface GateOptions {
  wallet: Wallet;
  /** Asks the game's node for an invoice for one level. */
  requestInvoice(level: number): Promise<{ status: 'paid' } | { status: 'open'; invoice: string; amount: number }>;
  /** '4.04 CKB', '0.005 USD' (needs usdPerCkb), or a number of shannons. */
  pricePerLevel: Price;
  /** The most this gate will ever spend. */
  sessionCap: Price;
  /** Today's CKB price, only needed for prices in USD. */
  usdPerCkb?: number;
  /** Already spent in this session, when resuming. */
  alreadySpent?: number;
  /** The free fallback. Always available. */
  showAd(level: number, reason: string): Promise<void>;
  /** Asks the player. Leave out to skip whenever possible. */
  choose?(level: number): Promise<'skip' | 'ad'>;
  now?(): number;
}

const INVOICE_FRESH_MS = 90_000;

export function createLevelGate(o: GateOptions) {
  const now = o.now ?? Date.now;
  const started = new Map<number, { invoice: ReturnType<GateOptions['requestInvoice']>; at: number }>();
  const confirmed = new Set<number>();
  const done = new Map<number, Promise<'paid' | 'ad'>>();
  const price = toShannons(o.pricePerLevel, o.usdPerCkb), cap = toShannons(o.sessionCap, o.usdPerCkb);
  let spent = o.alreadySpent ?? 0;

  // The wallet wants levels in order, so any start that got lost on the way is sent again first.
  async function confirm(level: number) {
    for (const n of [...started.keys()].sort((a, b) => a - b)) {
      if (n > level || confirmed.has(n)) continue;
      await o.wallet.startLevel(n);
      confirmed.add(n);
    }
  }

  /** Call when a level begins. Fetches the invoice early so the skip feels instant. */
  function start(level: number) {
    if (started.has(level)) return;
    const invoice = Promise.resolve().then(() => confirm(level)).then(() => o.requestInvoice(level));
    invoice.catch(() => {});
    started.set(level, { invoice, at: now() });
  }

  async function tryPay(level: number): Promise<string | null> {
    const s = started.get(level)!;
    if (spent + price > cap) return 'over_budget';
    let invoice;
    try {
      if (now() - s.at > INVOICE_FRESH_MS) throw new Error('stale');
      invoice = await s.invoice;
    } catch {
      await confirm(level);
      invoice = await o.requestInvoice(level);
    }
    if (invoice.status === 'paid') return null;
    if (invoice.amount > price) return 'wrong_price';
    let r: PayResult;
    // Asking again with the same invoice is safe: the same invoice can only be paid once.
    try { r = await o.wallet.pay(level, invoice.invoice); } catch { r = await o.wallet.pay(level, invoice.invoice); }
    if (r.status === 'pending') r = await o.wallet.pay(level, invoice.invoice);
    if (r.status === 'paid') { spent += r.receipt.amount; return null; }
    return r.status === 'pending' ? 'slow' : r.reason;
  }

  async function run(level: number): Promise<'paid' | 'ad'> {
    if ((await o.choose?.(level)) === 'ad') { await o.showAd(level, 'chosen'); return 'ad'; }
    const problem = await tryPay(level).catch(() => 'unreachable');
    if (problem === null) return 'paid';
    await o.showAd(level, problem);
    return 'ad';
  }

  /** Call when a level ends. Each level is settled once, however often this is called. */
  function level(n: number): Promise<'paid' | 'ad'> {
    if (!started.has(n)) return Promise.reject(new Error(`Level ${n} was never started, so it can't be paid for.`));
    if (!done.has(n)) done.set(n, run(n));
    return done.get(n)!;
  }

  return { start, level, get spent() { return spent; } };
}
export type LevelGate = ReturnType<typeof createLevelGate>;
