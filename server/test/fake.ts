// Test double for the two Fiber nodes. Used only by the unit tests, never by the server.
import { defaults, type Config } from '../src/config.ts';
import { createEngine } from '../src/engine.ts';
import { RpcError, type Fiber, type NodeChannel, type PaymentState } from '../src/fiber.ts';
import { openStore } from '../src/store.ts';

export function fakeFiber() {
  let n = 0;
  const channels = new Map<string, NodeChannel>();
  const invoices = new Map<string, { hash: string; amount: number; description: string; paid: boolean }>();
  const payments = new Map<string, PaymentState>();
  const f = {
    channels, invoices, payments,
    opened: 0, closed: [] as string[], sends: [] as { hash: string; outpoint: string }[],
    payMode: 'ok' as 'ok' | 'reject' | 'timeout-but-paid',
    ready: true, landed: true, inbound: 15_000_000_000,
    makeInvoice(amount: number, description: string) {
      const hash = '0x' + (++n).toString(16).padStart(64, '0');
      const invoice = 'fibt' + hash.slice(2);
      invoices.set(invoice, { hash, amount, description, paid: false });
      return { invoice, paymentHash: hash };
    },
  };
  const api: Fiber = {
    async ensureConnected() {},
    async channels() { return [...channels.values()].map((c) => ({ ...c })); },
    async openChannel(funding) {
      f.opened++;
      const id = `ch${++n}`;
      channels.set(id, { id, outpoint: '0x' + n.toString(16).padStart(72, '0'), state: f.ready ? 'ChannelReady' : 'AwaitingTxSignatures', localBalance: funding - defaults.reserved, closeTx: null, failure: null, createdAt: Date.now() });
    },
    async closeChannel(id) { f.closed.push(id); Object.assign(channels.get(id)!, { state: 'Closed', closeTx: '0xclose' + id }); },
    async publicInbound() { return f.inbound; },
    async outsideChannels() { return 0; },
    async newInvoice(amount, description) { return f.makeInvoice(amount, description); },
    async parseInvoice(text) {
      const i = invoices.get(text);
      if (!i) throw new RpcError('parse_invoice: invalid');
      return { paymentHash: i.hash, amount: i.amount, description: i.description };
    },
    async invoicePaid(hash) { return [...invoices.values()].some((i) => i.hash === hash && i.paid); },
    async pay(text, _amount, outpoint) {
      const i = invoices.get(text)!;
      f.sends.push({ hash: i.hash, outpoint });
      await new Promise((r) => setTimeout(r, 5));
      if (f.payMode === 'reject') throw new RpcError('no route');
      i.paid = true;
      for (const c of channels.values()) if (c.outpoint === outpoint) c.localBalance -= _amount;
      payments.set(i.hash, 'Success');
      if (f.payMode === 'timeout-but-paid') throw new Error('timed out');
    },
    async paymentState(hash) { return payments.get(hash) ?? null; },
    async paymentSecret(hash) { return payments.get(hash) === 'Success' ? '0x' + 'ab'.repeat(32) : null; },
    async committed() { return f.landed; },
    async funds() { return { game: 0, payer: 0 }; },
  };
  return Object.assign(f, { api });
}

export async function setup(over: Partial<Config> = {}) {
  const fiber = fakeFiber();
  const store = openStore(':memory:');
  const clock = { t: Date.now() };
  const cfg: Config = { ...defaults, poolTarget: 4, poolLow: 0, maxOpening: 4, payWaitMs: 500, ...over };
  const engine = createEngine(store, fiber.api, cfg, () => {}, () => clock.t);
  await engine.tick();
  await engine.tick();
  const play = async (token: string, level: number) => {
    engine.startLevel(token, level);
    const i = await engine.invoice(token, level);
    if (i.status === 'paid') return i;
    return engine.pay(token, level, i.invoice);
  };
  return { fiber, store, clock, cfg, engine, play };
}
export const token = (n: number) => n.toString(16).padStart(64, '0');
