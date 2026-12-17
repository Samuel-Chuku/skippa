// A real Fiber node inside the player's browser. Its keys are made here and never leave this device.
// It opens its own channel with the game and pays from it, so nobody else holds the player's coins.
import { committed, CKB_RPC, fromAddress, onChain, toAddress, type Script } from './ckb.ts';
import { CHANGE, CKB, KEYS, savedKeys } from './keys.ts';

export { hasWallet, NEEDED } from './keys.ts';

const GAME_PUBKEY = '03526d04040a1e73cfaf4ff19a574df1318b5b5820b6741a4e2e9bbd8e132be135';
const GAME_ADDRESS = '/dns4/node-skippa.hirving.dev/tcp/443/wss/p2p/QmRYfQZxfSG61yWtTDnjVrbbbbfiQMB6HBs3c2Bx1LkdKZ';

const LARGEST = 241 * CKB;     // enough for about 34 skips

const hex = (n: number): `0x${string}` => `0x${BigInt(Math.floor(n)).toString(16)}`;
const num = (h: string) => Number(BigInt(h));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fromHex = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));

/** Browsers only let a page run the node when it is isolated and this is the only tab doing so. */
export const canRun = () => typeof SharedArrayBuffer !== 'undefined' && crossOriginIsolated && 'locks' in navigator;

export class WalletError extends Error {}
export type ChannelView = { id: `0x${string}`; state: 'opening' | 'ready' | 'closing' | 'closed'; spendable: number; openTx: string | null; closeTx: string | null };

async function onlyTab(): Promise<() => void> {
  return new Promise((resolve, reject) => {
    void navigator.locks.request(KEYS, { ifAvailable: true }, (lock) => {
      if (!lock) { reject(new WalletError('Your browser wallet is already open, here or in another tab. If it is closing a channel, wait until that is done.')); return; }
      return new Promise<void>((release) => resolve(release));
    });
  });
}

export async function startWallet() {
  if (!canRun()) throw new WalletError('This browser cannot run a Fiber wallet. The demo wallet works everywhere.');
  const release = await onlyTab();
  try {
    const { Fiber } = await import('@nervosnetwork/fiber-js');
    const keys = savedKeys();
    const fiber = new Fiber();
    // It only ever talks to the game, so it needs no public nodes and announces nothing.
    const config = fiber.getDefaultConfig('testnet', CKB_RPC)
      .replace(/bootnode_addrs:\n(\s+- .*\n)+/, 'bootnode_addrs: []\n')
      .replace(/announce_listening_addr: true/, 'announce_listening_addr: false');
    await fiber.start(config, fromHex(keys.node), fromHex(keys.ckb), undefined, 'error', '/skippa-wallet');
    const lock = (await fiber.nodeInfo()).default_funding_lock_script as Script;

    async function connect(until = Date.now() + 20_000) {
      for (let i = 0; Date.now() < until; i++) {
        if ((await fiber.listPeers()).peers.some((p) => p.pubkey === GAME_PUBKEY)) return;
        if (i % 10 === 0) await fiber.connectPeer({ address: GAME_ADDRESS }).catch(() => {});
        await sleep(500);
      }
      throw new WalletError('The game is not answering right now. Please try again in a minute.');
    }

    /** Right after a reload the game is connected but the channel needs a moment to come back. */
    async function settled<T>(act: () => Promise<T>, ms: number, wanted = () => true): Promise<T> {
      const until = Date.now() + ms;
      for (;;) {
        await connect(until); // throws once time is up, so nothing is ever sent late
        if (!wanted()) throw new WalletError('No longer wanted.');
        try { return await act(); } catch (e) {
          if (Date.now() > until || !/offline|no path|not.{0,12}(established|ready)/i.test(String((e as Error)?.message ?? e))) throw e;
          await sleep(1000);
        }
      }
    }

    async function channel(): Promise<ChannelView | null> {
      const { channels } = await fiber.listChannels({ pubkey: GAME_PUBKEY, include_closed: true });
      const c = channels.sort((a, b) => num(b.created_at) - num(a.created_at))[0];
      if (!c) return null;
      const name = c.state.state_name;
      const closeTx = c.shutdown_transaction_hash ?? null;
      return {
        id: c.channel_id, spendable: num(c.local_balance), closeTx,
        openTx: c.channel_outpoint ? c.channel_outpoint.slice(0, 66) : null,
        state: name === 'ChannelReady' ? 'ready' : name === 'Closed' ? 'closed' : name === 'ShuttingDown' ? 'closing' : 'opening',
      };
    }

    return {
      address: toAddress(lock),
      /** For moving the wallet elsewhere. Testnet coins only. */
      secretKey: () => '0x' + keys.ckb,
      balance: () => onChain(lock),
      connect, channel, committed,
      async open(balance: number) {
        await connect();
        await fiber.openChannel({ pubkey: GAME_PUBKEY, funding_amount: hex(Math.min(LARGEST, balance - CHANGE)), public: false });
      },
      /** Resolves once the game has been paid, or to null if it was not. The secret proves the payment. */
      async pay(invoice: string, price: number, wanted: () => boolean): Promise<{ hash: string; secret: string | null } | null> {
        const asked = (await fiber.parseInvoice({ invoice })).invoice;
        if (num(asked.amount ?? '0x0') !== price) throw new WalletError('The game asked for a different price.');
        // Asking again with the same invoice can never pay it twice.
        const { payment_hash } = await settled(() => fiber.sendPayment({ invoice, max_fee_amount: '0x0' }), 6000, wanted);
        for (const until = Date.now() + 10_000; Date.now() < until;) {
          const { status, payment_preimage }: { status: string; payment_preimage?: string } = await fiber.getPayment({ payment_hash });
          if (status === 'Success') return { hash: payment_hash, secret: payment_preimage ?? null };
          if (status === 'Failed') return null;
          await sleep(100);
        }
        return null;
      },
      /** Closes the channel and sends what is left to the given address, or back to this wallet. */
      async close(id: `0x${string}`, to: string | null) {
        const script = to ? fromAddress(to) : lock;
        if (!script) throw new WalletError('That is not a CKB testnet address. It should start with ckt1.');
        await settled(() => fiber.shutdownChannel({ channel_id: id, close_script: script, fee_rate: '0x3fc' }), 20_000);
      },
      /** Sends every on-chain coin this wallet holds to the given address. Null when there is too little to send. */
      async sweep(to: string): Promise<string | null> {
        const script = fromAddress(to);
        if (!script) return null;
        const { ccc } = await import('@ckb-ccc/core');
        const signer = new ccc.SignerCkbPrivateKey(new ccc.ClientPublicTestnet({ url: CKB_RPC }), `0x${keys.ckb}`);
        const smallest = (8 + 33 + (script.args.length - 2) / 2) * CKB; // the least a coin at that address can hold
        if (await onChain(lock) < smallest + CKB / 100) return null;
        const t = ccc.Transaction.from({ outputs: [{ lock: { codeHash: script.code_hash, hashType: script.hash_type, args: script.args }, capacity: smallest }] });
        await t.completeInputsAll(signer);
        await t.completeFeeChangeToOutput(signer, 0, 1000);
        return signer.sendTransaction(t);
      },
      async stop() { await fiber.stop().catch(() => {}); release(); },
    };
  } catch (e) { release(); throw e; }
}
export type Wallet = Awaited<ReturnType<typeof startWallet>>;
