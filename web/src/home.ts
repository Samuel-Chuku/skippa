import './style.css';
import { api } from './api.ts';

// The live line. If the server is out of reach we show the last real numbers we saw, with their time.
const line = document.getElementById('live');
type Seen = { levels: number; usd: number | null; ckb: number; at: number };
const KEY = 'skippa.stats';

function show(s: Seen, old: boolean) {
  if (!line || s.levels === 0) return; // nothing has happened yet, so the plain sentence stays
  const paid = s.usd === null ? `${s.ckb.toFixed(2)} CKB` : s.usd < 0.1 ? `${(s.usd * 100).toFixed(1)}¢` : `$${s.usd.toFixed(2)}`;
  line.textContent = `${s.levels.toLocaleString('en')} ${s.levels === 1 ? 'level' : 'levels'} skipped · ${paid} in test coins paid to developers · no cards${old ? ` (as of ${new Date(s.at).toLocaleString()})` : ''}`;
}

async function refresh() {
  try {
    const s = await api.stats();
    const ckb = s.paidToDevelopers / 1e8;
    const seen: Seen = { levels: s.levelsSkipped, ckb, usd: s.quote ? ckb * s.quote.usdPerCkb : null, at: Date.now() };
    localStorage.setItem(KEY, JSON.stringify(seen));
    show(seen, false);
  } catch {
    const last = localStorage.getItem(KEY);
    if (last) show(JSON.parse(last), true);
  }
}
if (line) { void refresh(); setInterval(refresh, 15_000); }
