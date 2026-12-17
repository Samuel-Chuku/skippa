// The only file that talks to the Fiber nodes and the CKB chain.
// Methods are those documented for fnn v0.10.1 (crates/fiber-lib/src/rpc/README.md).
import { createHash } from 'node:crypto';

export type Script = { code_hash: string; hash_type: string; args: string };
export type NodeChannel = {
  id: string; outpoint: string | null; state: string; localBalance: number;
  closeTx: string | null; failure: string | null; createdAt: number;
};
export type ParsedInvoice = { paymentHash: string; amount: number; description: string };
export type PaymentState = 'Created' | 'Inflight' | 'Success' | 'Failed';

export interface Fiber {
  ensureConnected(): Promise<void>;
  channels(): Promise<NodeChannel[]>;
  openChannel(funding: number): Promise<void>;
  closeChannel(id: string): Promise<void>;
  /** The most the game node can receive from the public Fiber network right now. */
  publicInbound(): Promise<number>;
  /** Channels the game node has with anyone other than our own player node. */
  outsideChannels(): Promise<number>;
  newInvoice(amount: number, description: string, seconds: number): Promise<{ invoice: string; paymentHash: string }>;
  parseInvoice(invoice: string): Promise<ParsedInvoice>;
  invoicePaid(paymentHash: string): Promise<boolean>;
  pay(invoice: string, amount: number, outpoint: string): Promise<void>;
  paymentState(paymentHash: string): Promise<PaymentState | null>;
  /** The secret our payer node learned when the payment completed. Its SHA-256 is the payment hash. */
  paymentSecret(paymentHash: string): Promise<string | null>;
  committed(tx: string): Promise<boolean>;
  funds(): Promise<{ game: number; payer: number }>;
}

/** The node answered and said no. Anything else (timeout, dropped connection) has an unknown outcome. */
export class RpcError extends Error {}

const hex = (n: number) => '0x' + BigInt(n).toString(16);

async function rpc(url: string, method: string, params: unknown[] = []): Promise<any> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    signal: AbortSignal.timeout(10_000),
  });
  const body: any = await res.json();
  if (body.error) throw new RpcError(`${method}: ${body.error.message}`);
  return body.result;
}

export function peerId(pubkey: string): string {
  const digest = createHash('sha256').update(Buffer.from(pubkey, 'hex')).digest();
  let n = BigInt('0x1220' + digest.toString('hex'));
  let out = '';
  for (; n > 0n; n /= 58n) out = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'[Number(n % 58n)] + out;
  return out;
}

export async function connectFiber(o: { gameRpc: string; payerRpc: string; gameP2p: string; ckbRpc: string }): Promise<Fiber> {
  const [game, payer] = await Promise.all([rpc(o.gameRpc, 'node_info'), rpc(o.payerRpc, 'node_info')]);
  for (const n of [game, payer]) {
    if (!n.version.startsWith('0.10.1')) throw new Error(`expected fnn 0.10.1, found ${n.version}`);
  }
  const payerScript: Script = payer.default_funding_lock_script;
  const gameScript: Script = game.default_funding_lock_script;

  const toChannel = (c: any): NodeChannel => ({
    id: c.channel_id, outpoint: c.channel_outpoint ?? null, state: c.state.state_name,
    localBalance: Number(BigInt(c.local_balance)), closeTx: c.shutdown_transaction_hash ?? null,
    failure: c.failure_detail ?? null, createdAt: Number(BigInt(c.created_at)),
  });

  return {
    async ensureConnected() {
      const { peers } = await rpc(o.payerRpc, 'list_peers');
      if (!peers.some((p: any) => p.pubkey === game.pubkey)) {
        await rpc(o.payerRpc, 'connect_peer', [{ address: `${o.gameP2p}/p2p/${peerId(game.pubkey)}` }]);
      }
    },
    async channels() {
      const [all, pending] = await Promise.all([
        rpc(o.payerRpc, 'list_channels', [{ pubkey: game.pubkey, include_closed: true }]),
        rpc(o.payerRpc, 'list_channels', [{ pubkey: game.pubkey, only_pending: true }]),
      ]);
      const byId = new Map<string, NodeChannel>();
      for (const c of [...pending.channels, ...all.channels]) byId.set(c.channel_id, toChannel(c));
      return [...byId.values()];
    },
    async openChannel(funding) {
      await rpc(o.payerRpc, 'open_channel', [{ pubkey: game.pubkey, funding_amount: hex(funding), public: false }]);
    },
    async closeChannel(id) {
      await rpc(o.payerRpc, 'shutdown_channel', [{ channel_id: id, close_script: payerScript, fee_rate: '0x3fc' }]);
    },
    async publicInbound() {
      const { channels } = await rpc(o.gameRpc, 'list_channels', [{}]);
      return channels
        .filter((c: any) => c.is_public && c.enabled && c.state.state_name === 'ChannelReady' && !c.funding_udt_type_script)
        .reduce((most: number, c: any) => Math.max(most, Number(BigInt(c.remote_balance))), 0);
    },
    async outsideChannels() {
      const [open, pending] = await Promise.all([
        rpc(o.gameRpc, 'list_channels', [{}]), rpc(o.gameRpc, 'list_channels', [{ only_pending: true }]),
      ]);
      return new Set([...open.channels, ...pending.channels].filter((c: any) => c.pubkey !== payer.pubkey).map((c: any) => c.channel_id)).size;
    },
    async newInvoice(amount, description, seconds) {
      const r = await rpc(o.gameRpc, 'new_invoice', [{
        amount: hex(amount), currency: 'Fibt', description, expiry: hex(seconds), hash_algorithm: 'sha256',
      }]);
      return { invoice: r.invoice_address, paymentHash: r.invoice.data.payment_hash };
    },
    async parseInvoice(invoice) {
      const { invoice: i } = await rpc(o.payerRpc, 'parse_invoice', [{ invoice }]);
      const description = i.data.attrs.find((a: any) => typeof a.description === 'string')?.description ?? '';
      return { paymentHash: i.data.payment_hash, amount: Number(BigInt(i.amount ?? 0)), description };
    },
    async invoicePaid(paymentHash) {
      return (await rpc(o.gameRpc, 'get_invoice', [{ payment_hash: paymentHash }])).status === 'Paid';
    },
    async pay(invoice, amount, outpoint) {
      // A plain send_payment may spend from any channel to the game. Naming the channel keeps sessions apart.
      const { router_hops } = await rpc(o.payerRpc, 'build_router', [{
        amount: hex(amount), hops_info: [{ pubkey: game.pubkey, channel_outpoint: outpoint }],
      }]);
      await rpc(o.payerRpc, 'send_payment_with_router', [{ invoice, router: router_hops }]);
    },
    async paymentState(paymentHash) {
      try {
        return (await rpc(o.payerRpc, 'get_payment', [{ payment_hash: paymentHash }])).status;
      } catch (e) {
        if (e instanceof RpcError && /not found/i.test(e.message)) return null;
        throw e;
      }
    },
    async paymentSecret(paymentHash) {
      const r = await rpc(o.payerRpc, 'get_payment', [{ payment_hash: paymentHash }]);
      return r.status === 'Success' ? r.payment_preimage ?? null : null;
    },
    async committed(tx) {
      return (await rpc(o.ckbRpc, 'get_transaction', [tx]))?.tx_status?.status === 'committed';
    },
    async funds() {
      const of = async (script: Script) =>
        Number(BigInt((await rpc(o.ckbRpc, 'get_cells_capacity', [{ script, script_type: 'lock' }])).capacity));
      const [g, p] = await Promise.all([of(gameScript), of(payerScript)]);
      return { game: g, payer: p };
    },
  };
}
