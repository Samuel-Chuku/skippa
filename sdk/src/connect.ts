import type { PayResult, Wallet } from './index.ts';

export interface Connection {
  wallet: Wallet;
  requestInvoice(level: number): Promise<{ status: 'paid' } | { status: 'open'; invoice: string; amount: number }>;
  /** Session id, for verifyLevelPayment on your server. */
  session: string;
  /** Keep this to resume the same session later. Treat it like a password. */
  token: string;
  /** In shannons. */
  price: number;
  alreadySpent: number;
  /** The last level this session started, so a resumed game carries on counting from there. */
  level: number;
  /** Tells the server an ad was shown, for the developer's dashboard. */
  adShown(level: number): Promise<unknown>;
}

/**
 * Opens a hosted wallet session on a Skippa server you run. Rejects if none is free,
 * in which case keep showing ads and try again later.
 */
export async function connect(server: string, o: { token?: string; test?: boolean } = {}): Promise<Connection> {
  const base = server.replace(/\/$/, '');
  const token = o.token ?? [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const post = async (path: string, body: unknown = {}): Promise<any> => {
    const res = await fetch(base + path, {
      method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body), signal: AbortSignal.timeout(11_000),
    });
    const data: any = await res.json();
    if (!res.ok) throw new Error(data.error ?? `Skippa server answered ${res.status}`);
    return data;
  };
  const s = await post('/session', o.test ? { test: true } : {});
  // A saved session that has ended is replaced with a new one.
  if (o.token && (s.status === 'closing' || s.status === 'closed')) return connect(server, { test: o.test });
  if (s.status !== 'active') throw new Error(`No wallet is free yet (session is ${s.status}).`);
  return {
    token, session: s.id, price: s.price, alreadySpent: s.spent ?? 0, level: s.level ?? 0,
    adShown: (level) => post('/ad', { level }),
    requestInvoice: (level) => post('/invoice', { level }),
    wallet: {
      startLevel: (level) => post('/level', { level }),
      pay: (level, invoice): Promise<PayResult> => post('/pay', { level, invoice }),
    },
  };
}
