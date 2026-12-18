import { createServer, type IncomingMessage } from 'node:http';
import type { Config } from './config.ts';
import { UserError, type Engine } from './engine.ts';
import { limiter } from './limit.ts';

type Quote = () => { usdPerCkb: number; at: number } | null;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 4096) throw new UserError(413, 'Request is too large.');
    chunks.push(c);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString());
    if (v && typeof v === 'object' && !Array.isArray(v)) return v;
  } catch {}
  throw new UserError(400, 'Expected a JSON object.');
}

const asLevel = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 10_000) throw new UserError(400, 'level must be a whole number from 1.');
  return v;
};
const asText = (v: unknown, name: string, pattern: RegExp): string => {
  if (typeof v !== 'string' || !pattern.test(v)) throw new UserError(400, `${name} is missing or malformed.`);
  return v;
};

export function createApi(engine: Engine, cfg: Config, o: { allowOrigins: string[]; trustProxy: boolean; quote?: Quote; log?: (...a: unknown[]) => void }) {
  const perMinute = limiter(cfg.requestsPerIpMinute, 60_000);
  const newSessions = limiter(cfg.sessionsPerIpHour, 3600_000);
  const log = o.log ?? console.log;

  const server = createServer(async (req, res) => {
    const reply = (code: number, data: unknown) => {
      res.writeHead(code, {
        'content-type': 'application/json', 'cache-control': 'no-store',
        'vary': 'origin',
        ...(o.allowOrigins.includes(req.headers.origin ?? '') ? {
          'access-control-allow-origin': req.headers.origin, 'access-control-max-age': '7200',
          'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST',
        } : {}),
      });
      res.end(code === 204 ? undefined : JSON.stringify(data));
    };
    try {
      if (req.method === 'OPTIONS') return reply(204, null);
      const forwarded = o.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : '';
      const ip = forwarded || req.socket.remoteAddress || 'unknown';
      if (!perMinute(ip)) throw new UserError(429, 'Too many requests. Try again in a minute.');
      const url = new URL(req.url ?? '/', 'http://x');
      const token = () => asText((req.headers.authorization ?? '').replace(/^Bearer /, ''), 'Session token', /^[0-9a-f]{64}$/);

      switch (`${req.method} ${url.pathname}`) {
        case 'GET /health': { const ok = engine.healthy(); return reply(ok ? 200 : 503, { ok }); }
        case 'GET /stats': return reply(200, { ...engine.stats(), quote: o.quote?.() ?? null });
        case 'GET /session': return reply(200, engine.read(token()));
        case 'GET /receipts': return reply(200, { receipts: engine.receipts(asText(url.searchParams.get('session'), 'session', /^[0-9a-f]{24}$/)) });
        case 'GET /proof': return reply(200, await engine.proof(asText(url.searchParams.get('hash'), 'hash', /^0x[0-9a-f]{64}$/)));
        case 'GET /dashboard': {
          const id = url.searchParams.get('session');
          return reply(200, { ...engine.dashboard(id === null ? null : asText(id, 'session', /^[0-9a-f]{24}$/)), quote: o.quote?.() ?? null });
        }
        case 'POST /session': {
          const t = token();
          try { return reply(200, engine.read(t)); } catch (e) { if (!(e instanceof UserError)) throw e; }
          if (!newSessions(ip)) throw new UserError(429, 'That is a lot of demo wallets from one place. Try again later, or play with ads.');
          const b = await body(req);
          return reply(200, b.own === true ? engine.startOwn(t, b.test === true, b.direct === true) : engine.start(t, b.test === true));
        }
        case 'POST /level': return reply(200, engine.startLevel(token(), asLevel((await body(req)).level)));
        case 'POST /invoice': return reply(200, await engine.invoice(token(), asLevel((await body(req)).level)));
        case 'POST /check': return reply(200, await engine.check(token(), asLevel((await body(req)).level)));
        case 'POST /pay': {
          const b = await body(req);
          return reply(200, await engine.pay(token(), asLevel(b.level), asText(b.invoice, 'invoice', /^fibt[0-9a-z]{20,3000}$/)));
        }
        case 'POST /verify': {
          const b = await body(req);
          return reply(200, engine.verify({
            paymentHash: asText(b.paymentHash, 'paymentHash', /^0x[0-9a-f]{64}$/),
            session: asText(b.session, 'session', /^[0-9a-f]{24}$/), level: asLevel(b.level),
          }));
        }
        case 'POST /ad': return reply(200, engine.adShown(token(), asLevel((await body(req)).level)));
        case 'POST /overcharge': return reply(200, await engine.overcharge(token()));
        case 'POST /topup': return reply(200, engine.topup(token()));
        case 'POST /limit': {
          const a = (await body(req)).amount;
          if (a !== null && !(typeof a === 'number' && Number.isSafeInteger(a) && a >= 0 && a <= 1e12)) throw new UserError(400, 'amount must be a whole number of shannons, or null.');
          return reply(200, engine.setLimit(token(), a as number | null));
        }
        case 'GET /channel': return reply(200, await engine.liveBalance(token()));
        case 'POST /close': return reply(200, engine.close(token()));
        default: throw new UserError(404, 'Not found.');
      }
    } catch (e) {
      if (e instanceof UserError) return reply(e.code, { error: e.message });
      log('request', req.method, req.url?.split('?')[0], e instanceof Error ? e.message : e);
      reply(503, { error: 'The payment node did not answer. You can keep playing with ads.' });
    }
  });
  server.requestTimeout = 15_000;
  return server;
}
