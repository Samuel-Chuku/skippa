const num = (name: string, fallback: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${name} must be a non-negative number`);
  return n;
};

export const CKB = 100_000_000; // shannons

export const defaults = {
  price: 404_000_000,          // 4.04 CKB per level, about half a cent
  funding: 141 * CKB,          // payer side of each pool channel; leaves 41, enough for 10 levels
  reserved: 100 * CKB,         // locked per side by fnn 0.10.1 (99 + 1 for the closing fee)
  capLevels: 20,               // hard budget per session
  poolTarget: 12,              // unleased channels to keep ready
  poolLow: 1,                  // at or below this many ready channels the next visitor would wait, so refill even while people play
  quietMs: 3 * 60_000,         // nobody did anything for this long, so a refill won't slow a payment
  maxOpening: 2,
  openBackoffMs: 30_000,
  idleMs: 20 * 60_000,         // no action for this long ends the session
  queueIdleMs: 45_000,         // a queued visitor who stops polling loses the place
  maxQueue: 50,
  sessionsPerDay: 150,
  sessionsPerIpHour: 10,
  requestsPerIpMinute: 240,
  invoiceSeconds: 120,
  ownInvoiceSeconds: 600,      // a person has to open their wallet and paste it
  payWaitMs: 10_000,
  doorTotal: 40,               // browser wallets connected to the game node at once
  doorPerIp: 3,
  doorPerIpHour: 60,
  doorIdleMs: 5 * 60_000,
  outsideChannels: 15,         // channels strangers may hold with us before new wallets are refused
  outsideChannelsHard: 25,     // and before connected ones are let go; each locks 100 CKB of ours
};
export type Config = typeof defaults;

export function loadConfig(): Config {
  return {
    ...defaults,
    poolTarget: num('POOL_TARGET', defaults.poolTarget),
    maxOpening: num('MAX_OPENING', defaults.maxOpening),
    sessionsPerDay: num('SESSIONS_PER_DAY', defaults.sessionsPerDay),
    sessionsPerIpHour: num('SESSIONS_PER_IP_HOUR', defaults.sessionsPerIpHour),
  };
}

export const env = {
  host: process.env.HOST || '127.0.0.1',
  port: num('PORT', 8787),
  dbPath: process.env.DB_PATH ?? 'data/skippa.db',
  gameRpc: process.env.GAME_RPC ?? 'http://127.0.0.1:8227',
  payerRpc: process.env.PAYER_RPC ?? 'http://127.0.0.1:8237',
  gameP2p: process.env.GAME_P2P ?? '/ip4/127.0.0.1/tcp/8228',
  ckbRpc: process.env.CKB_RPC ?? 'https://testnet.ckbapp.dev/',
  allowOrigins: (process.env.ALLOW_ORIGINS ?? '').split(',').map((o) => o.trim()).filter(Boolean),
  trustProxy: process.env.TRUST_PROXY === '1',
  alertWebhook: process.env.ALERT_WEBHOOK_URL ?? '',
  lowFundsCkb: num('LOW_FUNDS_CKB', 2000),
};
