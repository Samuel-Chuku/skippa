export interface LevelPayment {
  /** Your game node's RPC address. Keep it private. */
  nodeRpc: string;
  paymentHash: string;
  session: string;
  level: number;
  /** The least you accept, in shannons. */
  minAmount: number;
}

/**
 * Asks your own Fiber node whether this exact level of this exact session was paid for.
 * The session and level are written into the invoice, so one payment can't unlock anything else.
 */
export async function verifyLevelPayment(p: LevelPayment): Promise<boolean> {
  if (!/^0x[0-9a-f]{64}$/.test(p.paymentHash)) return false;
  const res = await fetch(p.nodeRpc, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'get_invoice', params: [{ payment_hash: p.paymentHash }] }),
  });
  const { result, error }: any = await res.json();
  if (error) {
    if (/not found/i.test(error.message)) return false;
    throw new Error(error.message);
  }
  const description = result.invoice.data.attrs.find((a: any) => typeof a.description === 'string')?.description;
  return result.status === 'Paid'
    && description === `skippa:${p.session}:${p.level}`
    && BigInt(result.invoice.amount ?? 0) >= BigInt(p.minAmount);
}
