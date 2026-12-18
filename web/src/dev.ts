import './style.css';
import { api, token, type Dashboard } from './api.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });
const EMERGING: [number, number] = [1, 6];
const RATES: Record<string, [number, number]> = { Nigeria: EMERGING, Indonesia: EMERGING, India: EMERGING, Brazil: EMERGING, 'United States': [12, 25] };
const PRICE = 404_000_000;

let mine: string | undefined = new URLSearchParams(location.search).get('session') ?? undefined;
let scope: 'mine' | 'all' = mine ? 'mine' : 'all';
let data: Dashboard | null = null;
let loadedAt = 0;

const usd = (shannons: number) => (data?.quote ? (shannons / 1e8) * data.quote.usdPerCkb : null);
const dollars = (n: number) => (n < 0.1 ? `${(n * 100).toFixed(2)}¢` : `$${n.toFixed(2)}`);
const ckb = (n: number) => `${(n / 1e8).toFixed(2)} CKB`;

function render() {
  const picks = [...(mine ? [['mine', 'Your session']] : []), ['all', 'All players']] as ['mine' | 'all', string][];
  $('scope').replaceChildren(...picks.map(([key, label]) => {
    const b = el('button', label, `nes-btn ${scope === key ? 'is-primary' : ''}`) as HTMLButtonElement;
    b.type = 'button'; b.setAttribute('aria-pressed', String(scope === key));
    b.onclick = () => { scope = key; void load(); };
    return b;
  }));
  if (!data) return;
  const d = data, value = usd(d.earned);
  const tile = (name: string, main: string, sub = '') => {
    const box = el('div'); const dd = el('dd', main);
    if (sub) dd.append(el('small', sub));
    box.append(el('dt', name), dd);
    return box;
  };
  const empty = d.paid + d.ads === 0;
  $('tiles').hidden = empty;
  $('tiles').replaceChildren(
    tile('Earned', d.paid === 0 ? 'Nothing yet' : value === null ? ckb(d.earned) : dollars(value), value === null || d.paid === 0 ? '' : `${ckb(d.earned)}, at today's price`),
    tile('Skips paid', d.paid ? String(d.paid) : 'None yet'), tile('Ads shown', d.ads ? String(d.ads) : 'None'));
  $('status').textContent = empty
    ? (scope === 'mine' ? 'Nothing here yet. Clear a level and it shows up.' : 'No players yet. Take the tour and be the first.')
    : `Updated ${new Date(loadedAt).toLocaleTimeString()}. Testnet coins.`;
  $('by-level').hidden = empty;
  $('rows').replaceChildren(...d.levels.map((l) => {
    const tr = el('tr'); tr.append(el('td', String(l.level)), el('td', String(l.paid)), el('td', String(l.ads)), el('td', l.earned ? ckb(l.earned) : 'Ad shown instead'));
    return tr;
  }));

  const [lo, hi] = RATES[$<HTMLSelectElement>('country').value];
  const perThousand = usd(PRICE * 1000), ends = d.paid + d.ads;
  const lines = [`1,000 ads pay about $${lo} to $${hi}. 1,000 skips pay ${perThousand === null ? '4,040 CKB' : `$${perThousand.toFixed(2)} at today's CKB price`}.`];
  if (ends && value !== null) lines.push(`Here, ${ends} ${ends === 1 ? 'level' : 'levels'} ended. All ads would have paid about ${dollars((ends * lo) / 1000)} to ${dollars((ends * hi) / 1000)}. The ${d.paid} ${d.paid === 1 ? 'skip' : 'skips'} alone paid ${dollars(value)}.`);
  $('compare').replaceChildren(...lines.map((t) => el('p', t)));
}

async function load() {
  render();
  try { data = await api.dashboard(scope === 'mine' ? mine : undefined); loadedAt = Date.now(); render(); } catch {
    $('status').textContent = data ? `Can't reach the server. These numbers are from ${new Date(loadedAt).toLocaleTimeString()}.` : 'Can\'t reach the server right now. Trying again.';
  }
}

$('country').append(...Object.keys(RATES).map((c) => el('option', c)));
$('country').onchange = render;
if (!mine && token.get()) mine = await api.session().then((s) => (s.channels ? s.id : undefined)).catch(() => undefined);
await load();
if (scope === 'all' && mine && data && (data as Dashboard).paid + (data as Dashboard).ads === 0) { scope = 'mine'; await load(); }
setInterval(load, 10_000);
