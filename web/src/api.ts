import type { PayResult } from 'skippa-sdk';

const BASE: string = import.meta.env.VITE_API_URL ?? (import.meta.env.DEV ? '/api' : 'https://api-skippa.hirving.dev');
export const EXPLORER = 'https://testnet.explorer.nervos.org/transaction/';

export type Session = {
  id: string; status: 'waiting' | 'active' | 'closing' | 'closed'; price: number; cap: number; limit?: number | null; position?: number;
  balance?: number; spent?: number; levelsPaid?: number; adsSeen?: number; level?: number; toppedUp?: boolean; own?: boolean;
  lastPayment?: { payment_hash: string; level: number; amount: number } | null;
  returned?: number | null; closingAt?: number | null;
  channels?: { id: string; openTx: string; state: string; closeTx: string | null }[];
};
export type Stats = { levelsSkipped: number; paidToDevelopers: number; freeWallets: number; ownWallet: boolean; quote: { usdPerCkb: number; at: number } | null };
export type Dashboard = { levels: { level: number; paid: number; ads: number; earned: number }[]; paid: number; ads: number; earned: number; quote: Stats['quote'] };
export type Proof = {
  paymentHash: string; session: string; level: number; amount: number; paidAt: number;
  received: boolean; secret: string | null; payer: 'demo' | 'own'; openTx: string | null; closeTx: string | null;
};
export type Overcharge = {
  attempts: { level: number; amount: number; paymentHash: string; result: PayResult }[];
  balanceBefore: number | null; balanceAfter: number | null;
};
export type Live = { at: number; channels: { id: string; capacity: number; balance: number | null; recorded: number }[] };
export class ApiError extends Error { constructor(readonly code: number, message: string) { super(message); } }

// The tour keeps its own session, so it always uses a demo wallet, whatever was chosen on the play page.
const KEY = location.pathname.startsWith('/try') ? 'skippa.tour-token' : 'skippa.token';
export const token = {
  get: () => localStorage.getItem(KEY),
  create() {
    const t = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(KEY, t);
    return t;
  },
  clear: () => localStorage.removeItem(KEY),
};

// Every request is safe to repeat, so a dropped connection gets one more try.
async function call<T>(method: 'GET' | 'POST', path: string, body?: unknown, timeout = 7000): Promise<T> {
  try { return await once<T>(method, path, body, timeout); } catch (e) {
    if (e instanceof ApiError) throw e;
    await new Promise((r) => setTimeout(r, 400));
    return once<T>(method, path, body, timeout);
  }
}
async function once<T>(method: 'GET' | 'POST', path: string, body: unknown, timeout: number): Promise<T> {
  const res = await fetch(BASE + path, {
    method, signal: AbortSignal.timeout(timeout),
    headers: token.get() ? { authorization: `Bearer ${token.get()}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'Something went wrong.');
  return data;
}

export const api = {
  stats: () => call<Stats>('GET', '/stats'),
  session: () => call<Session>('GET', '/session'),
  // Add ?test to the address to keep a session out of the public counter.
  openSession: () => call<Session>('POST', '/session', { test: new URLSearchParams(location.search).has('test') }),
  dashboard: (session?: string) => call<Dashboard>('GET', '/dashboard' + (session ? `?session=${session}` : '')),
  proof: (hash: string) => call<Proof>('GET', `/proof?hash=${hash}`),
  openOwn: (direct: boolean) => call<Session>('POST', '/session', { own: true, direct, test: new URLSearchParams(location.search).has('test') }),
  check: (level: number) => call<{ status: 'open' } | Extract<PayResult, { status: 'paid' }>>('POST', '/check', { level }),
  startLevel: (level: number) => call('POST', '/level', { level }),
  invoice: (level: number) => call<{ status: 'paid' } | { status: 'open'; invoice: string; amount: number }>('POST', '/invoice', { level }),
  pay: (level: number, invoice: string) => once<PayResult>('POST', '/pay', { level, invoice }, 11_000),
  ad: (level: number) => call<Session>('POST', '/ad', { level }),
  topup: () => call<Session>('POST', '/topup', {}),
  overcharge: () => call<Overcharge>('POST', '/overcharge', {}, 20_000),
  close: () => call<Session>('POST', '/close', {}),
  limit: (amount: number | null) => call<Session>('POST', '/limit', { amount }),
  live: () => call<Live>('GET', '/channel'),
};
