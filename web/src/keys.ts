// What the play page and the connect page share. Both are on this site, so both see the same storage.
export const KEYS = 'skippa.wallet';
const FUNDING = 'skippa.funding', HOME = 'skippa.home', ABLE = 'skippa.able';

export const CKB = 100_000_000;
const SMALLEST = 141 * CKB;          // the least our game node accepts in a channel
export const CHANGE = 64 * CKB;      // a coin needs 61 CKB to exist, or 63 at a JoyID address, plus room for fees
export const NEEDED = SMALLEST + CHANGE;
export const SPENDABLE = SMALLEST - 100 * CKB; // the rest of it is the deposit

export const hasWallet = () => localStorage.getItem(KEYS) !== null;

/** The browser wallet's keys, made here the first time. They never leave this device. */
export function savedKeys(): { node: string; ckb: string } {
  let saved = localStorage.getItem(KEYS);
  if (!saved) {
    const random = () => [...crypto.getRandomValues(new Uint8Array(32))].map((x) => x.toString(16).padStart(2, '0')).join('');
    saved = JSON.stringify({ node: random(), ckb: random() });
    localStorage.setItem(KEYS, saved);
  }
  return JSON.parse(saved);
}

/** A payment from the connected wallet that is on its way to the browser wallet. */
export const funding = {
  get: (): { hash: string; at: number } | null => JSON.parse(localStorage.getItem(FUNDING) ?? 'null'),
  set: (hash: string) => localStorage.setItem(FUNDING, JSON.stringify({ hash, at: Date.now() })),
  clear: () => localStorage.removeItem(FUNDING),
};

/** Where the rest goes at the end: the wallet that paid. */
export const home = { get: () => localStorage.getItem(HOME) ?? '', set: (address: string) => localStorage.setItem(HOME, address) };

/** Only the play page can tell whether this browser can run the wallet. Nobody should fund one that can't start. */
export const markAble = () => localStorage.setItem(ABLE, '1');
export const isAble = () => localStorage.getItem(ABLE) !== null;

/** The wallet the player connected, to show and copy its address. */
const CONNECTED = 'skippa.connected';
export const connected = {
  get: (): { name: string; address: string } | null => JSON.parse(localStorage.getItem(CONNECTED) ?? 'null'),
  set: (name: string, address: string) => localStorage.setItem(CONNECTED, JSON.stringify({ name, address })),
  /** Skippa forgets the wallet. The wallet itself may still list this site until you remove it there. */
  forget: () => { for (const k of [CONNECTED, HOME, 'skippa.wallet-name']) localStorage.removeItem(k); },
};

/** How far the connect window has got. The play page can't talk to that window directly, so it reads this. */
export const CONNECT_STATE = 'skippa.connect-state';
export type ConnectState = { stage: 'open' | 'connected' | 'sent' | 'byhand' | 'closed'; name?: string; address?: string; hash?: string; at: number };
export const connectState = {
  get: (): ConnectState | null => JSON.parse(localStorage.getItem(CONNECT_STATE) ?? 'null'),
  set: (s: Omit<ConnectState, 'at'>) => localStorage.setItem(CONNECT_STATE, JSON.stringify({ ...s, at: Date.now() })),
};
