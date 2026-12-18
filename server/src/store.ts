import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export type Session = {
  id: string; token_hash: string; status: 'waiting' | 'active' | 'closing' | 'closed';
  main: string | null; reserve: string | null; topped_up: number; started_level: number;
  returned: number | null; created_at: number; last_action: number; closing_at: number | null; test: number;
  own: number; // 1 when the player pays from their own Fiber wallet
  player_limit: number | null; // the most the player allows this session to spend, in shannons
};
export type Channel = {
  id: string; outpoint: string; capacity: number; state: 'ready' | 'leased' | 'closing' | 'closed' | 'lost';
  session: string | null; close_sent_at: number | null; close_tx: string | null;
};
export type Payment = {
  payment_hash: string; session: string; level: number; channel: string; amount: number;
  status: 'pending' | 'paid' | 'failed'; created_at: number;
};
export type Invoice = { payment_hash: string; session: string; level: number; amount: number; invoice: string; expires_at: number };
export type Receipt = { payment_hash: string; session: string; level: number; amount: number; paid_at: number };

export type Store = ReturnType<typeof openStore>;

export function openStore(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, status TEXT NOT NULL,
      main TEXT, reserve TEXT, topped_up INTEGER NOT NULL DEFAULT 0, started_level INTEGER NOT NULL DEFAULT 0,
      returned INTEGER, created_at INTEGER NOT NULL, last_action INTEGER NOT NULL, closing_at INTEGER);
    CREATE INDEX IF NOT EXISTS sessions_status ON sessions (status, created_at);
    CREATE TABLE IF NOT EXISTS channels (
      id TEXT PRIMARY KEY, outpoint TEXT NOT NULL, capacity INTEGER NOT NULL, state TEXT NOT NULL,
      session TEXT, close_sent_at INTEGER, close_tx TEXT);
    CREATE TABLE IF NOT EXISTS invoices (
      payment_hash TEXT PRIMARY KEY, session TEXT NOT NULL, level INTEGER NOT NULL,
      amount INTEGER NOT NULL, invoice TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS invoices_level ON invoices (session, level);
    CREATE TABLE IF NOT EXISTS payments (
      payment_hash TEXT PRIMARY KEY, session TEXT NOT NULL, level INTEGER NOT NULL, channel TEXT NOT NULL,
      amount INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS one_payment_per_level ON payments (session, level) WHERE status != 'failed';
    CREATE TABLE IF NOT EXISTS receipts (
      payment_hash TEXT PRIMARY KEY, session TEXT NOT NULL, level INTEGER NOT NULL,
      amount INTEGER NOT NULL, paid_at INTEGER NOT NULL, UNIQUE (session, level));
    CREATE TABLE IF NOT EXISTS ads (
      session TEXT NOT NULL, level INTEGER NOT NULL, shown_at INTEGER NOT NULL, PRIMARY KEY (session, level));
  `);
  // Everything recorded before this column existed was our own testing.
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c: any) => c.name === 'test')) {
    db.exec('ALTER TABLE sessions ADD COLUMN test INTEGER NOT NULL DEFAULT 0; UPDATE sessions SET test = 1;');
  }
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c: any) => c.name === 'own')) {
    db.exec('ALTER TABLE sessions ADD COLUMN own INTEGER NOT NULL DEFAULT 0');
  }
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((c: any) => c.name === 'player_limit')) {
    db.exec('ALTER TABLE sessions ADD COLUMN player_limit INTEGER');
  }
  const get = <T>(sql: string, ...p: any[]) => db.prepare(sql).get(...p) as T | undefined;
  const all = <T>(sql: string, ...p: any[]) => db.prepare(sql).all(...p) as T[];
  const run = (sql: string, ...p: any[]) => Number(db.prepare(sql).run(...p).changes);
  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return { get, all, run, tx, close: () => db.close() };
}
