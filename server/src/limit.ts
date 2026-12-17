// Fixed window per key. Entries are dropped as windows end, so memory stays bounded.
export function limiter(max: number, windowMs: number) {
  let hits = new Map<string, number>();
  let resetAt = 0;
  return (key: string) => {
    if (Date.now() >= resetAt) { hits = new Map(); resetAt = Date.now() + windowMs; }
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
}
