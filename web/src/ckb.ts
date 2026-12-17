// CKB testnet addresses (RFC 0021, full format) and balances.
export type Script = { code_hash: `0x${string}`; hash_type: 'data' | 'type' | 'data1' | 'data2'; args: string };

const LETTERS = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
const TYPES = { data: 0, type: 1, data1: 2, data2: 4 } as const;
const PREFIX = 'ckt';
const BECH32M = 0x2bc830a3;

const toHex = (b: number[]): `0x${string}` => `0x${b.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
const fromHex = (h: string) => (h.slice(2).match(/../g) ?? []).map((x) => parseInt(x, 16));

function checksum(words: number[]): number {
  const codes = [...PREFIX].map((c) => c.charCodeAt(0));
  return [...codes.map((c) => c >> 5), 0, ...codes.map((c) => c & 31), ...words].reduce((c, x) => {
    const top = c >>> 25;
    c = ((c & 0x1ffffff) << 5) ^ x;
    [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3].forEach((g, i) => { if ((top >> i) & 1) c ^= g; });
    return c;
  }, 1);
}

function regroup(input: number[], from: number, to: number, pad: boolean): number[] | null {
  const out: number[] = [];
  let acc = 0, bits = 0;
  for (const x of input) {
    acc = ((acc << from) | x) & 0xfff; bits += from;
    while (bits >= to) { bits -= to; out.push((acc >> bits) & ((1 << to) - 1)); }
  }
  const rest = acc & ((1 << bits) - 1);
  if (pad) { if (bits) out.push((rest << (to - bits)) & ((1 << to) - 1)); } else if (bits >= from || rest) return null;
  return out;
}

export function toAddress(s: Script): string {
  const words = regroup([0, ...fromHex(s.code_hash), TYPES[s.hash_type], ...fromHex(s.args)], 8, 5, true)!;
  const sum = checksum([...words, 0, 0, 0, 0, 0, 0]) ^ BECH32M;
  for (let i = 0; i < 6; i++) words.push((sum >>> (5 * (5 - i))) & 31);
  return `${PREFIX}1${words.map((w) => LETTERS[w]).join('')}`;
}

/** The script behind a testnet address, or null when the address is mistyped, for mainnet, or in an old format. */
export function fromAddress(text: string): Script | null {
  const a = text.trim();
  if (!a.startsWith(`${PREFIX}1`)) return null;
  const words = [...a.slice(PREFIX.length + 1)].map((c) => LETTERS.indexOf(c));
  if (words.length < 7 || words.includes(-1) || checksum(words) !== BECH32M) return null;
  const b = regroup(words.slice(0, -6), 5, 8, false);
  if (!b || b.length < 34 || b[0] !== 0) return null;
  const hash_type = (Object.keys(TYPES) as (keyof typeof TYPES)[]).find((k) => TYPES[k] === b[33]);
  return hash_type ? { code_hash: toHex(b.slice(1, 33)), hash_type, args: toHex(b.slice(34)) } : null;
}

export const CKB_RPC = 'https://testnet.ckbapp.dev/';

async function rpc(method: string, params: unknown[]): Promise<any> {
  const r = await fetch(CKB_RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(10_000),
  });
  const b: any = await r.json();
  if (b.error) throw new Error(b.error.message);
  return b.result;
}
export const onChain = async (s: Script): Promise<number> =>
  Number(BigInt((await rpc('get_cells_capacity', [{ script: s, script_type: 'lock', filter: { output_data_len_range: ['0x0', '0x1'] } }])).capacity));
export const txStatus = async (tx: string): Promise<string | undefined> => (await rpc('get_transaction', [tx]))?.tx_status?.status;
export const committed = async (tx: string): Promise<boolean> => (await txStatus(tx)) === 'committed';
