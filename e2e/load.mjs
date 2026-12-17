// Several players at once against a running API, each paying for every level their wallet can cover.
// Usage: node e2e/load.mjs <api> <players> [--json file]
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2), j = args.indexOf('--json'), json = j < 0 ? null : args.splice(j, 2)[1];
const api = args[0] ?? 'http://127.0.0.1:8787', players = Number(args[1] ?? 1);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function player(n) {
  const token = randomBytes(32).toString('hex');
  const call = async (method, path, body) => {
    const r = await fetch(api + path, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const data = await r.json();
    if (!r.ok) throw new Error(`${path} ${r.status}: ${data.error}`);
    return data;
  };
  const out = { player: n, waitedMs: 0, skips: [], problems: [] };
  try {
    const t = performance.now();
    let s = await call('POST', '/session', { test: true });
    while (s.status === 'waiting' && performance.now() - t < 300_000) { await sleep(2000); s = await call('GET', '/session'); }
    out.waitedMs = Math.round(performance.now() - t);
    for (let level = 1; level <= 10; level++) {
      await call('POST', '/level', { level });
      const { invoice } = await call('POST', '/invoice', { level }); // the game asks for it while the level is being played
      const began = performance.now();
      let r;
      // The SDK shows the ad after 12 s. This keeps asking, to learn how long the payment really took.
      for (;;) { r = await call('POST', '/pay', { level, invoice }); if (r.status !== 'pending' || performance.now() - began > 60_000) break; await sleep(1000); }
      out.skips.push(Math.round(performance.now() - began));
      if (r.status !== 'paid') out.problems.push(`level ${level}: ${r.status} ${r.reason ?? ''}`);
      await sleep(1000); // a very fast player
    }
    const { receipts } = await call('GET', `/receipts?session=${s.id}`);
    if (new Set(receipts.map((x) => x.payment_hash)).size !== 10) out.problems.push(`${receipts.length} receipts for 10 levels`);
  } catch (e) { out.problems.push(e.message); }
  await call('POST', '/close', {}).catch((e) => out.problems.push(e.message));
  return out;
}

const startedAt = new Date().toISOString();
const all = await Promise.all(Array.from({ length: players }, (_, i) => player(i + 1)));
const ms = all.flatMap((p) => p.skips).sort((a, b) => a - b), at = (q) => ms[Math.min(ms.length - 1, Math.ceil(q * ms.length) - 1)];
const report = { api, players, startedAt, skips: ms.length, medianMs: at(0.5), p95Ms: at(0.95), slowestMs: at(1), overTwoSeconds: ms.filter((x) => x > 2000).length, adShownInstead: ms.filter((x) => x > 12_000).length, problems: all.flatMap((p) => p.problems), detail: all };
console.log({ ...report, detail: undefined });
if (json) writeFileSync(json, JSON.stringify(report, null, 2) + '\n');
process.exit(report.problems.length ? 1 : 0);
