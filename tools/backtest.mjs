// Backtest: runs one or more user models over the recorded market tape exactly like the desk trades them –
// the same evaluate() as live (with the same look-backs inside the round and the same other-coin data), the same confirmation (signal held for N s with the same side and no higher
// price), one buy per market, a fill on the recorded book ~0.8 s later (ask levels up to the limit, a share
// of each level), the official outcomes, and the daily stop / max buys per day.
// Started by the server as a child process: node tools/backtest.mjs <job.json>. Prints JSON lines:
// {"progress":…} while running and {"result":…} at the end. Reads one sequential pass of the tape.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { loadWakeHours, wakeLookup } from '../lib/wake.mjs';
import { evaluate, carry, validate, frameSource, lookback, restState, marketActivity, ASSETS, setUtcOffset } from '../lib/models.mjs';
import { feePerShare } from '../lib/util.mjs';
import { signs as peerSigns, peersSplit, addPoint } from '../lib/peers.mjs';

// The job comes from a file, or from stdin when the path is '-' (Model health passes locked models that way, never via disk).
const job = JSON.parse(readFileSync(process.argv[2] === '-' ? 0 : process.argv[2], 'utf8'));
const models = job.models.map(validate);
setUtcOffset(job.utcOffset ?? 0);   // the user's time zone (Settings → Time), for 'Hour of day (your time zone)'
const out = x => process.stdout.write(JSON.stringify(x) + '\n');
const SETTLE = 180, LATENCY = 0.8, MAX_ATTEMPTS = 3;

// A recorded row as an engine frame; the order book is parsed only when something reads it.
class Frame {
  constructor(r) { Object.assign(this, { t: r.t, remaining: r.rem, k: r.k, kSource: r.ksrc, cl: r.cl, bin: r.bin, sigma: r.sigma, momBps: r.mom_bps, momZ: r.mom_z, pUp: r.p_up, midUp: r.mid_up }); this._r = r; }
  get _b() { if (this.__b === undefined) this.__b = this._r.book ? JSON.parse(this._r.book) : null; return this.__b; }
  get bookUp() { const b = this._b, r = this._r; return b ? (this.__u ||= { bid: r.bid_up, ask: r.ask_up, asks: b.ua, bids: b.ub }) : null; }
  get bookDown() { const b = this._b, r = this._r; return b ? (this.__d ||= { bid: r.bid_dn, ask: r.ask_dn, asks: b.da, bids: b.db }) : null; }
}
const snap = r => new Frame(r);
function fill(rows, i, side, limit, stake, share, minCost) {
  const t0 = rows[i].t; let j = i;
  while (j < rows.length - 1 && rows[j].t < t0 + LATENCY) j++;
  const r = rows[j], asks = (side === 'Up' ? r.bookUp : r.bookDown)?.asks; if (!asks) return null;
  let cost = 0, shares = 0;
  for (const [p, size] of asks) {
    if (p > limit + 1e-9 || cost >= stake - 0.01) break;
    const unit = p + feePerShare(r.rate ?? 0.07, p), take = Math.min(size * share, (stake - cost) / unit);
    cost += take * unit; shares += take;
  }
  return shares > 0 && cost >= minCost ? { cost, shares } : null;
}
// Early exit (the model's Exit setting), the same rule as live paper: on every frame after the buy while the round has
// between exit.from and exit.to seconds left, the first time our side's best bid is at or below exit.maxBid, sell into
// the bids ~0.8 s later, taking exit.share of each level. Returns the shares sold and the proceeds after fees.
function exitSale(m, rows, i, side, shares, rate) {
  const x = m.exit; if (!x?.on) return { sold: 0, proceeds: 0 };
  for (let k = i + 1; k < rows.length; k++) {
    const r = rows[k]; if (r.remaining > x.from) continue; if (r.remaining < x.to) break;
    const bid = (side === 'Up' ? r.bookUp : r.bookDown)?.bid;
    if (bid == null || bid > x.maxBid + 1e-9) continue;
    let j = k; while (j < rows.length - 1 && rows[j].t < r.t + LATENCY) j++;
    const bids = [...((side === 'Up' ? rows[j].bookUp : rows[j].bookDown)?.bids || [])].sort((a, b) => b[0] - a[0]);
    let sold = 0, proceeds = 0;
    for (const [p, size] of bids) {
      const q = Math.floor(Math.min(size * x.share, shares - sold) * 100) / 100; if (q <= 0) continue;
      sold += q; proceeds += q * (p - feePerShare(rate ?? 0.07, p)); if (shares - sold < 0.01) break;
    }
    return { sold, proceeds };
  }
  return { sold: 0, proceeds: 0 };
}
// One market, one model: the first confirmed signal that fills.
function runMarket(m, mk, outcome, peers) {
  const rows = mk.frames, s = { spec: { rate: mk.rate, tick: mk.tick, lite: true } };
  let conf = null, attempts = 0; const chain = {}, mem = {}, last = m.window.to - (m.order.carrySeconds || 0);
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], d = r;
    if (r.remaining > m.window.from || r.remaining < last) { if (r.remaining < last) break; conf = null; delete chain.k; continue; }
    const src = frameSource(rows, d, coin => { const p = peers[coin]; if (!p) return null; const j = p.idx(d.t); return j >= 0 && d.t - p.frames[j].t <= 2 ? frameSource(p.frames, p.frames[j]) : null; });
    let ev = evaluate(m, d, s.spec, src, mem);
    if (m.order.carrySeconds) ev = carry(chain, 'k', ev);
    if (!ev.go) { conf = null; continue; }
    const need = m.order.confirmSeconds;
    if (need && (!conf || conf.side !== ev.side || ev.ask > conf.ask + 1e-9)) { conf = { side: ev.side, ask: ev.ask, limit: ev.limit, t: r.t }; continue; }
    if (need && r.t - conf.t < need) continue;
    const limit = conf ? Math.min(ev.limit, conf.limit) : ev.limit;
    const f = fill(rows, i, ev.side, limit, ev.stake, m.order.fillShare, Math.min(m.order.minSpend, ev.stake * 0.98));
    attempts++;
    if (!f) { if (attempts >= MAX_ATTEMPTS) return null; conf = null; continue; }
    const won = ev.side === outcome, ex = exitSale(m, rows, i, ev.side, f.shares, mk.rate);
    return { t: r.t, rem: r.remaining, side: ev.side, ask: ev.ask, avg: f.cost / f.shares, cost: f.cost, shares: f.shares, won,
      sold: ex.sold, pnl: ex.proceeds + (won ? f.shares - ex.sold : 0) - f.cost };
  }
  return null;
}

const tape = new DatabaseSync(job.tape, { readOnly: true }), desk = new DatabaseSync(job.db, { readOnly: true });
const outcomes = new Map(desk.prepare("SELECT slug, outcome FROM markets WHERE kind='5m' AND outcome IN ('Up','Down')").all().map(r => [r.slug, r.outcome]));
// BTC openings for the 'BTC move last 12 h' signal (same source as live: the official 5-minute openings)
const btcK = new Map(desk.prepare("SELECT start, price_to_beat k FROM markets WHERE kind='5m' AND asset='btc' AND price_to_beat IS NOT NULL").all().map(r => [r.start, r.k]));
const kAt = t => { for (let s0 = Math.floor(t / 300) * 300, i = 0; i < 6; i++, s0 -= 300) if (btcK.has(s0)) return btcK.get(s0); return null; };
const btcMove12h = t => { const a = kAt(t), b = kAt(t - 43200); return a && b ? (a / b - 1) * 100 : null; };
// Openings per coin and round, for "last round's move" (official, else our own; the recording fills gaps).
const kMap = new Map(desk.prepare("SELECT asset, start, COALESCE(price_to_beat, own_opening) k FROM markets WHERE kind='5m'").all().filter(r => r.k).map(r => [r.asset + '|' + r.start, r.k]));
// Market activity of the last 3 h at each round start (same calculation as live), once per round.
const actCache = new Map();
const activityAt = start => { if (!actCache.has(start)) actCache.set(start, marketActivity((a, s) => kMap.get(a + '|' + s) ?? null, ASSETS, start)); return actCache.get(start); };
// Rows needed per round: the longest window start plus the longest look-back (inside the round), down to the last entry.
const HI = Math.min(300, Math.max(...models.map(m => m.window.from + lookback(m)))) + 15, LO = Math.min(...models.map(m => Math.min(m.window.to - (m.order.carrySeconds || 0), m.exit?.on ? m.exit.to : 999))) - 2;
const from = job.from || 0, to = job.to || 1e12;
// Market wake-up per UTC hour (lib/wake.mjs): the history the live desk keeps in data/wake-hours.json next to the database.
const wakeAt = wakeLookup(loadWakeHours(job.wakeFile || join(dirname(job.db), 'wake-hours.json')));
const NEED_PEERS = models.some(m => [...m.conditions, ...(m.anyOf || []).flat()].some(c => [c.a, c.b, c.vs].some(t => t?.signal === 'peersSplit')));
const cand = Object.fromEntries(models.map(m => [m.id, []])), buf = new Map();   // start → Map(asset → rows)
let markets = 0, rowsN = 0; const t0 = Date.now();
// One coin's round as frames (rows with a book and no wait), with the spot 10 s earlier and the previous opening.
function frames(asset, start, rows) {
  rows.sort((x, y) => x.t - y.t);
  const prevK = kMap.get(asset + '|' + (start - 300)) ?? null, out = [];
  for (const r of rows) { if (r.k && !kMap.has(asset + '|' + start)) kMap.set(asset + '|' + start, r.k); }
  const act = activityAt(start);
  for (const r of rows) { if (r.wait || !r.book) continue; const d = snap(r); d.rate = r.rate; d.prevK = prevK; d.btcMove12h = btcMove12h(r.t); d.activity3h = act; d.wakeIndex = wakeAt(r.t); out.push(d); }
  for (let i = 0, j = 0; i < out.length; i++) { const want = out[i].t - 10; while (j + 1 < i && out[j + 1].t <= want) j++; out[i].cl10 = out[j] && out[j].t <= want && want - out[j].t < 2 ? out[j].cl : null; }
  return { frames: out, rate: rows[0]?.rate ?? 0.07, tick: rows[0]?.tick ?? 0.01, n: rows.length,
    idx(t) { let lo = 0, hi = out.length - 1, best = -1; while (lo <= hi) { const k = (lo + hi) >> 1; if (out[k].t <= t + 1e-9) { best = k; lo = k + 1; } else hi = k - 1; } return best; } };
}
// A whole round: every coin's frames first, so a model can read other coins at the same moment.
function finish(start) {
  const byAsset = buf.get(start); buf.delete(start);
  const mk = Object.fromEntries([...byAsset].map(([asset, rows]) => [asset, frames(asset, start, rows)]));
  if (NEED_PEERS) {   // Other coins split (lib/peers.mjs): signs of every coin this round, then the value on each frame
    const sg = {};
    for (const [asset, rows] of byAsset) { const b = new Float64Array(300).fill(NaN); for (const r of rows) addPoint(b, start, r.t, r.k, r.cl); sg[asset] = peerSigns(b); }
    for (const [asset, x] of Object.entries(mk)) for (const d of x.frames) d.peersSplit = peersSplit(sg, asset, d.t - start);
  }
  if (start < from || start >= to) return;
  for (const [asset, x] of Object.entries(mk)) {
    const outcome = outcomes.get(`${asset}-updown-5m-${start}`);
    if (!outcome || x.n < 10 || !x.frames.length) continue;
    markets++;
    for (const m of models) { const tr = runMarket(m, x, outcome, mk); if (tr) cand[m.id].push({ asset, start, ...tr }); }
  }
}
const span = desk.prepare("SELECT MIN(start) a, MAX(start) b FROM markets WHERE kind='5m'").get();
// Start at the first recorded row a few minutes before job.from (rows are written in time order), not at the top of the file.
let row0 = 0;
if (from) {
  const at = tape.prepare('SELECT rowid id, t FROM tape WHERE rowid >= ? ORDER BY rowid LIMIT 1'), want = from - 400;
  let lo = tape.prepare('SELECT MIN(rowid) a FROM tape').get().a ?? 0, hi = tape.prepare('SELECT MAX(rowid) b FROM tape').get().b ?? 0;
  while (lo < hi) { const mid = Math.floor((lo + hi) / 2), r = at.get(mid); if (!r || r.t >= want) hi = mid; else lo = mid + 1; }
  row0 = lo;
}
for (const r of tape.prepare('SELECT * FROM tape WHERE rowid >= ? AND rem <= ? AND rem >= ?').iterate(row0, HI, LO)) {
  let g = buf.get(r.start); if (!g) buf.set(r.start, g = new Map());
  let l = g.get(r.asset); if (!l) g.set(r.asset, l = []); l.push(r);
  if (++rowsN % 200000 === 0) {
    for (const st of [...buf.keys()].sort((x, y) => x - y)) if (st + 330 < r.t) finish(st);
    out({ progress: { at: r.t, markets, seconds: Math.round((Date.now() - t0) / 1000), share: span?.b > span?.a ? Math.min(1, (r.t - span.a) / (span.b - span.a)) : null } });
  }
}
for (const st of [...buf.keys()].sort((x, y) => x - y)) finish(st);

const day = t => new Date(t * 1000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Stockholm' });
const result = { markets, seconds: Math.round((Date.now() - t0) / 1000), models: {} };
for (const m of models) {
  const list = cand[m.id].sort((a, b) => a.t - b.t), taken = [], days = {};
  for (const x of list) {
    const d = day(x.t), r = (days[d] ||= { n: 0, lost: 0, pnl: 0, skipped: 0 });
    const done = taken.filter(y => day(y.t) === d);
    const settled = done.filter(y => y.start + 300 + SETTLE <= x.t).reduce((s, y) => s + y.pnl, 0);
    let stopped = false;
    if (m.risk.dailyStopUsd && m.risk.restHours > 0) {   // stop with a rest: the same rule as live (restState)
      const back = x.t - (m.risk.restHours + 50) * 3600;
      const rows = taken.filter(y => y.t >= back).map(y => ({ opened_at: y.t, settled_at: y.start + 300 + SETTLE, pnl: y.pnl }));
      stopped = !!restState(rows, m.risk.dailyStopUsd, m.risk.restHours, x.t).until;
    } else stopped = m.risk.dailyStopUsd && settled <= -m.risk.dailyStopUsd + 1e-9;
    if (stopped || (m.risk.maxBuysPerDay && done.length >= m.risk.maxBuysPerDay)) { r.skipped++; continue; }
    if (m.risk.maxBuysPerRound && taken.filter(y => y.start === x.start).length >= m.risk.maxBuysPerRound) { r.skipped++; continue; }   // first coins in time get the slots, as live
    taken.push(x); r.n++; r.lost += x.won ? 0 : 1; r.pnl += x.pnl;
  }
  const n = taken.length, wins = taken.filter(x => x.won).length, cost = taken.reduce((s, x) => s + x.cost, 0), pnl = taken.reduce((s, x) => s + x.pnl, 0);
  let eq = 0, peak = 0, dd = 0; for (const x of taken) { eq += x.pnl; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  const dv = Object.values(days);
  result.models[m.id] = { name: m.name, color: m.color, trades: n, wins, winRate: n ? wins / n : null, sales: taken.filter(x => x.sold > 0).length, cost, pnl, roi: cost ? pnl / cost : null,
    daysPlus: dv.filter(x => x.pnl > 0).length, daysTraded: dv.filter(x => x.n).length, worstDay: dv.length ? Math.min(...dv.map(x => x.pnl)) : 0, maxDrawdown: dd,
    days: Object.entries(days).sort().map(([d, x]) => ({ day: d, ...x })),
    last: taken.slice(-300).reverse().map(x => ({ ...x, cost: +x.cost.toFixed(2), shares: +x.shares.toFixed(2), avg: +x.avg.toFixed(3), pnl: +x.pnl.toFixed(2) })) };
  // Model health: every confirmed, filled signal before any stop – prices and outcomes only, never the model's rules.
  if (job.candidates) result.models[m.id].cand = list.map(x => ({ asset: x.asset, start: x.start, t: +x.t.toFixed(3), side: x.side, ask: x.ask, avg: +x.avg.toFixed(4), cost: +x.cost.toFixed(4), pnl: +x.pnl.toFixed(4), won: x.won }));
}
out({ result });
