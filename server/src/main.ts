import { CKB, env, loadConfig } from './config.ts';
import { createEngine } from './engine.ts';
import { connectFiber } from './fiber.ts';
import { createApi } from './http.ts';
import { openStore } from './store.ts';

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);
const cfg = loadConfig();
const fiber = await connectFiber(env);
const store = openStore(env.dbPath);
const engine = createEngine(store, fiber, cfg, log);

let quote: { usdPerCkb: number; at: number } | null = null;
async function refreshQuote() {
  try {
    const r = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=nervos-network&vs_currencies=usd', { signal: AbortSignal.timeout(10_000) });
    const usd = ((await r.json()) as any)?.['nervos-network']?.usd;
    if (typeof usd === 'number' && usd > 0) quote = { usdPerCkb: usd, at: Date.now() };
  } catch (e) { log('quote', e instanceof Error ? e.message : e); }
}

const alertedAt = new Map<string, number>();
async function alert(kind: string, text: string) {
  if (Date.now() - (alertedAt.get(kind) ?? 0) < 3600_000) return; // at most once an hour each
  alertedAt.set(kind, Date.now());
  log('ALERT', text);
  if (!env.alertWebhook) return;
  try {
    const r = await fetch(env.alertWebhook, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text }), signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) log('alert webhook answered', r.status);
  } catch { log('alert webhook did not answer'); }
}

async function watch() {
  if (!engine.healthy()) await alert('node', 'Skippa: the Fiber nodes have not answered for over a minute.');
  else if (engine.stats().freeWallets === 0) await alert('pool', 'Skippa: no demo wallet is free right now.');
  try {
    const low = Object.entries(await fiber.funds()).filter(([, v]) => v < env.lowFundsCkb * CKB);
    if (low.length) await alert('funds', `Skippa funds are low: ${low.map(([k, v]) => `${k} ${(v / CKB).toFixed(0)} CKB`).join(', ')}`);
  } catch (e) { log('funds', e instanceof Error ? e.message : 'check failed'); }
}

void refreshQuote(); setInterval(refreshQuote, 10 * 60_000);
setInterval(watch, 60_000);
void engine.tick(); setInterval(() => void engine.tick(), 2000);

const server = createApi(engine, cfg, { allowOrigins: env.allowOrigins, trustProxy: env.trustProxy, quote: () => quote, log });
server.listen(env.port, env.host, () => log(`api on ${env.host}:${env.port}, pool target ${cfg.poolTarget}`));

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { server.close(); setTimeout(() => { store.close(); process.exit(0); }, 500); });
}
