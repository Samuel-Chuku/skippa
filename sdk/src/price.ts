/** '4.04 CKB', '0.005 USD', or a whole number of shannons (1 CKB = 100,000,000). */
export type Price = number | `${number} CKB` | `${number} USD`;

export function toShannons(price: Price, usdPerCkb?: number): number {
  if (typeof price === 'number') {
    if (!Number.isSafeInteger(price) || price <= 0) throw new Error('A price in shannons must be a positive whole number.');
    return price;
  }
  const m = /^(\d+(?:\.\d+)?) (CKB|USD)$/.exec(price);
  if (!m || Number(m[1]) <= 0) throw new Error(`Can't read the price "${price}". Use "4.04 CKB" or "0.005 USD".`);
  if (m[2] === 'CKB') return Math.round(Number(m[1]) * 1e8);
  if (!usdPerCkb || usdPerCkb <= 0) throw new Error('Prices in USD need usdPerCkb.');
  return Math.round((Number(m[1]) / usdPerCkb) * 1e8);
}
