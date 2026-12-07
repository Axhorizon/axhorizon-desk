// Model health – a separate, read-only process. Started by the server every 15 minutes (and on Refresh) with a job on
// stdin. It reads the Desk's database and the market recording read-only, runs the Desk's own backtest
// (tools/backtest.mjs) on the newest part of the recording, compares what each model really bought (paper and Live)
// with what the backtest would have bought, and writes the statistics to data/health.json.
// It cannot trade: it never loads the Live module, the signer or any key, and it opens every database read-only.
// Locked (Axhorizon) models arrive on stdin and go to the backtest on stdin – their rules are never written to disk;
// the output holds statistics only (counts, prices, results), never rules or thresholds.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { restState, stockholmDayStart } from '../lib/models.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const job = JSON.parse(readFileSync(0, 'utf8'));
const NOW = Date.now() / 1000, KEEP = 30 * 86400;
const day = t => new Date(t * 1000).toLocaleDateString('sv-SE');
const hash = m => createHash('sha256').update(JSON.stringify({ c: m.conditions, a: m.anyOf, w: m.window, s: m.side, o: m.order, r: m.risk, x: m.expr ?? null })).digest('hex').slice(0, 16);

// ---------------------------------------------------------------- 1. backtest candidates (incremental, cached)
const cache = existsSync(job.cache) ? JSON.parse(readFileSync(job.cache, 'utf8')) : { v: 1, models: {} };
let btNote = null;
if (job.tape && existsSync(job.tape)) {
  const want = {};
  for (const m of job.models) {
    const c = cache.models[m.id], h = hash(m) + '|' + (job.utcOffset || 0);   // a new time zone redoes the backtest
    if (!c || c.hash !== h) { cache.models[m.id] = { hash: h, changedAt: c ? NOW : null, upto: 0, cand: [] }; }
    want[m.id] = Math.max(NOW - KEEP, (cache.models[m.id].upto || 0) - 7200);
  }
  const from = Math.floor(Math.min(...Object.values(want), NOW) / 300) * 300;
  const r = spawnSync(process.execPath, [join(ROOT, 'tools', 'backtest.mjs'), '-'], {
    input: JSON.stringify({ models: job.models, tape: job.tape, db: job.db, from, candidates: true, utcOffset: job.utcOffset || 0 }), encoding: 'utf8', maxBuffer: 1 << 29, windowsHide: true });
  const line = (r.stdout || '').trim().split('\n').pop();
  const res = r.status === 0 && line ? JSON.parse(line).result : null;
  if (!res) btNote = 'Backtest failed: ' + ((r.stderr || '').trim().split('\n').pop() || 'exit ' + r.status).slice(0, 200);
  else for (const m of job.models) {
    const c = cache.models[m.id], f = Math.floor(want[m.id] / 300) * 300;
    c.cand = [...c.cand.filter(x => x.start < f && x.t >= NOW - KEEP), ...(res.models[m.id]?.cand || []).filter(x => x.start >= f)].sort((a, b) => a.t - b.t);
    c.upto = NOW;
  }
  for (const id of Object.keys(cache.models)) if (!job.models.some(m => m.id === id)) delete cache.models[id];
  writeFileSync(job.cache + '.tmp', JSON.stringify(cache)); renameSync(job.cache + '.tmp', job.cache);
} else btNote = 'No market recording – start it on the Backtest page to compare with the backtest.';

// ---------------------------------------------------------------- 2. what the models really did (read-only)
const db = new DatabaseSync(job.db, { readOnly: true });
const since = NOW - KEEP;
const TR = db.prepare('SELECT mode, profile, asset, slug, side, opened_at, settled_at, decision_ask, avg_price, cost, won, pnl FROM trades WHERE opened_at >= ? AND settled_at IS NOT NULL').all(since);
const MS = db.prepare('SELECT mode, profile, asset, slug, at, details FROM misses WHERE at >= ?').all(since);
const OUT = new Map(db.prepare("SELECT slug, outcome FROM markets WHERE kind='5m' AND outcome IN ('Up','Down') AND start >= ?").all(since - 600).map(r => [r.slug, r.outcome]));
const DEC = new Map(db.prepare('SELECT slug, profile, decision FROM decisions WHERE start >= ?').all(since - 600).map(r => [r.slug + '|' + r.profile, r.decision]));
db.close();
const startOf = slug => +String(slug).split('-').pop();

// ---------------------------------------------------------------- 3. statistics
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// Edge = win rate − average price paid. 90 % interval by resampling whole 5-minute rounds (coins in one round move together).
function edgeCI(list) {
  const by = new Map(); for (const x of list) { const g = by.get(x.start) || { w: 0, p: 0, n: 0 }; g.w += x.won ? 1 : 0; g.p += x.price; g.n++; by.set(x.start, g); }
  const G = [...by.values()]; if (G.length < 5) return null;
  const est = []; for (let k = 0; k < 1500; k++) { let w = 0, p = 0, n = 0; for (let i = 0; i < G.length; i++) { const g = G[Math.floor(rnd() * G.length)]; w += g.w; p += g.p; n += g.n; } est.push((w - p) / n); }
  est.sort((a, b) => a - b); return { lo: est[75], hi: est[1424], rounds: G.length };
}
function stats(list) {
  const n = list.length; if (!n) return { n: 0 };
  const wins = list.filter(x => x.won).length, price = list.reduce((s, x) => s + x.price, 0) / n, pnl = list.reduce((s, x) => s + x.pnl, 0), cost = list.reduce((s, x) => s + x.cost, 0);
  const gw = list.filter(x => x.pnl > 0).reduce((s, x) => s + x.pnl, 0), gl = -list.filter(x => x.pnl < 0).reduce((s, x) => s + x.pnl, 0);
  let eq = 0, pk = 0, dd = 0; for (const x of [...list].sort((a, b) => a.st - b.st)) { eq += x.pnl; pk = Math.max(pk, eq); dd = Math.min(dd, eq - pk); }
  return { n, wins, winRate: wins / n, price, edge: wins / n - price, ci: edgeCI(list), pnl, cost, pf: gl ? gw / gl : null, dd };
}
const BUCKETS = [[0, 0.5], [0.5, 0.7], [0.7, 0.8], [0.8, 0.85], [0.85, 0.9], [0.9, 0.95], [0.95, 1.01]];
const calib = list => BUCKETS.map(([a, b]) => { const l = list.filter(x => x.price >= a && x.price < b), n = l.length, w = l.filter(x => x.won).length, p = n ? l.reduce((s, x) => s + x.price, 0) / n : null; return { range: [a, b], n, winRate: n ? w / n : null, edge: n ? w / n - p : null }; }).filter(x => x.n);
const worst = (...xs) => xs.reduce((a, b) => ['grey', 'green', 'yellow', 'red'].indexOf(b) > ['grey', 'green', 'yellow', 'red'].indexOf(a) ? b : a, 'green');

function analyse(m, mode) {
  const live = TR.filter(t => t.mode === mode && t.profile === m.id).map(t => ({ asset: t.asset, start: startOf(t.slug), t: t.opened_at, st: t.settled_at, side: t.side, price: t.avg_price, ask: t.decision_ask, cost: t.cost, pnl: t.pnl, won: !!t.won }));
  const c = cache.models[m.id], bt = (c?.cand || []).filter(x => x.won != null).map(x => ({ ...x, st: x.start + 480, price: x.avg }));
  const misses = MS.filter(x => x.mode === mode && x.profile === m.id).map(x => { let side = null; try { side = JSON.parse(x.details || '{}').side ?? null; } catch {} return { ...x, side, outcome: OUT.get(x.slug) ?? null }; });
  const stakeAt = t => { let b = null, bd = Infinity; for (const x of live) { const d = Math.abs(x.t - t); if (d < bd) { bd = d; b = x; } } return b ? b.cost : m.order.stake; };
  const lossLimit = mode === 'live' ? job.liveLoss?.[m.id] ?? null : null;
  const why = x => {
    const slug = `${x.asset}-updown-5m-${x.start}`;
    if (misses.some(y => y.slug === slug)) return 'miss';
    const S = stakeAt(x.t), stop = (m.risk?.dailyStopUsd || 0) * S / (m.order.stake || S), done = live.filter(y => y.st <= x.t);
    if (stop) {
      if (m.risk.restHours > 0) { if (restState(done.filter(y => y.t >= x.t - (m.risk.restHours + 50) * 3600).map(y => ({ opened_at: y.t, settled_at: y.st, pnl: y.pnl })), stop, m.risk.restHours, x.t).until) return 'stop'; }
      else { const ds = stockholmDayStart(x.t); if (done.filter(y => y.t >= ds).reduce((s, y) => s + y.pnl, 0) <= -stop + 1e-9) return 'stop'; }
    }
    if (m.risk?.maxBuysPerRound && live.filter(y => y.start === x.start && y.t < x.t).length >= m.risk.maxBuysPerRound) return 'cap';
    if (lossLimit) { const u = Math.floor(x.t / 86400) * 86400; if (-Math.min(0, done.filter(y => y.st >= u).reduce((s, y) => s + y.pnl, 0)) >= lossLimit) return 'limit'; }
    const d = DEC.get(slug + '|' + m.id);
    if (d === 'bought' && TR.some(t => t.mode !== mode && t.profile === m.id && t.slug === slug)) return 'othermode';
    return !d ? 'off' : d === 'skipped' ? 'nosignal' : 'other';
  };
  const first = live.length ? Math.min(...live.map(x => x.t)) : NOW;
  const windows = { d1: NOW - 86400, d7: NOW - 7 * 86400, all: Math.max(NOW - KEEP, first - 1) };
  if (c?.changedAt && c.changedAt > windows.all) windows.change = c.changedAt;   // since the model's rules last changed
  const out = { id: m.id, changedAt: c?.changedAt ?? null, windows: {} };
  for (const [wid, a] of Object.entries(windows)) {
    const lw = live.filter(x => x.t >= a), bw = bt.filter(x => x.t >= a && x.t <= NOW - 600), mw = misses.filter(x => x.at >= a);
    const B = new Map(bw.map(x => [x.asset + '|' + x.start, x])), L = new Set(lw.map(x => x.asset + '|' + x.start));
    const matched = lw.filter(x => B.has(x.asset + '|' + x.start)).map(x => ({ l: x, b: B.get(x.asset + '|' + x.start) }));
    const liveOnly = lw.filter(x => !B.has(x.asset + '|' + x.start));
    const btOnly = bw.filter(x => !L.has(x.asset + '|' + x.start) && x.t >= first - 600).map(x => ({ ...x, why: why(x), scaled: x.pnl / x.cost * stakeAt(x.t) }));
    const reasons = {}; for (const x of btOnly) { const r = reasons[x.why] ||= { n: 0, won: 0, pnl: 0 }; r.n++; r.won += x.won ? 1 : 0; r.pnl += x.scaled; }
    const R = new Map(); for (const x of lw) { const g = R.get(x.start) || { n: 0, lost: 0, pnl: 0 }; g.n++; g.lost += x.won ? 0 : 1; g.pnl += x.pnl; R.set(x.start, g); }
    const Rv = [...R.values()], multi = Rv.filter(g => g.lost >= 2), known = mw.filter(x => x.side && x.outcome);
    const days = {}; const D = k => days[k] ||= { n: 0, pnl: 0, same: 0, sameBt: 0, only: 0 };
    for (const x of lw) { const d = D(day(x.t)); d.n++; d.pnl += x.pnl; }
    for (const { l, b } of matched) { const d = D(day(l.t)); d.same += l.pnl; d.sameBt += b.pnl / b.cost * l.cost; }
    for (const x of liveOnly) D(day(x.t)).only += x.pnl;
    const eq = []; let el = 0, eb = 0; for (const { l, b } of [...matched].sort((p, q) => p.l.st - q.l.st)) { el += l.pnl; eb += b.pnl / b.cost * l.cost; eq.push([Math.round(l.st), +el.toFixed(2), +eb.toFixed(2)]); }
    // backtest drawdown over the window, every signal scaled to this model's stake – the yardstick for the drawdown light
    let e2 = 0, p2 = 0, dd2 = 0; for (const x of bw) { e2 += x.pnl / x.cost * stakeAt(x.t); p2 = Math.max(p2, e2); dd2 = Math.min(dd2, e2 - p2); }
    const s = stats(lw), st = { live: s, bt: stats(bw), btDD: dd2,
      match: { n: matched.length, livePnl: matched.reduce((q, p) => q + p.l.pnl, 0), btPnl: matched.reduce((q, p) => q + p.b.pnl / p.b.cost * p.l.cost, 0), priceDiff: matched.length ? matched.reduce((q, p) => q + p.l.price - p.b.price, 0) / matched.length : null },
      liveOnly: { n: liveOnly.length, share: lw.length ? liveOnly.length / lw.length : 0, won: liveOnly.filter(x => x.won).length, pnl: liveOnly.reduce((q, x) => q + x.pnl, 0) },
      btOnly: { n: btOnly.length, share: bw.length ? btOnly.length / bw.length : 0, reasons },
      exec: { slip: lw.length ? lw.reduce((q, x) => q + x.price - x.ask, 0) / lw.length : null, misses: mw.length, missRate: mw.length + lw.length ? mw.length / (mw.length + lw.length) : 0, missedKnown: known.length, missedWon: known.filter(x => x.side === x.outcome).length },
      rounds: { n: Rv.length, perRound: Rv.length ? lw.length / Rv.length : 0, multiLoss: multi.length, lossesInMulti: multi.reduce((q, g) => q + g.lost, 0), losses: Rv.reduce((q, g) => q + g.lost, 0), worst: Rv.length ? Math.min(...Rv.map(g => g.pnl)) : 0 },
      calib: calib(lw), calibBt: calib(bw),
      days: Object.entries(days).sort().reverse().slice(0, 14).map(([d, v]) => ({ day: d, n: v.n, pnl: +v.pnl.toFixed(2), same: +v.same.toFixed(2), sameBt: +v.sameBt.toFixed(2), only: +v.only.toFixed(2) })),
      eq: eq.length > 400 ? eq.filter((_, i) => i % Math.ceil(eq.length / 400) === 0 || i === eq.length - 1) : eq };
    // lights: grey until there are 20 rounds
    const L2 = {};
    if ((s.ci?.rounds ?? 0) < 20) Object.assign(L2, { edge: 'grey', drift: 'grey', exec: 'grey', dd: 'grey' });
    else {
      L2.edge = s.ci.hi < 0 ? 'red' : s.edge < 0 ? 'yellow' : 'green';
      if (!bw.length) L2.drift = 'grey';
      else {
        const un = ((reasons.nosignal?.n || 0) + (reasons.other?.n || 0)) / bw.length, sh = Math.max(st.liveOnly.share, un);
        const loRoi = st.liveOnly.n ? st.liveOnly.pnl / (st.liveOnly.n * s.cost / s.n) : 0;
        L2.drift = sh > 0.30 || (st.liveOnly.n >= 40 && loRoi < -0.05) ? 'red' : sh > 0.10 || (st.liveOnly.n >= 10 && loRoi < -0.02) ? 'yellow' : 'green';
      }
      const pd = (st.match.priceDiff ?? 0) * 100, mr = st.exec.missRate;
      L2.exec = pd > 1.5 || mr >= 0.25 ? 'red' : pd > 0.5 || mr >= 0.10 ? 'yellow' : 'green';
      L2.dd = !dd2 ? 'grey' : s.dd < 2.5 * dd2 ? 'red' : s.dd < 1.5 * dd2 ? 'yellow' : 'green';
    }
    st.lights = L2; st.overall = Object.values(L2).every(v => v === 'grey') ? 'grey' : worst(...Object.values(L2).filter(v => v !== 'grey'));
    out.windows[wid] = st;
  }
  return out;
}

const result = { at: NOW, btNote, btUpto: Math.max(0, ...Object.values(cache.models).map(c => c.upto || 0)), modes: {} };
for (const mode of ['live', 'paper']) result.modes[mode] = job.models.filter(m => TR.some(t => t.mode === mode && t.profile === m.id)).map(m => analyse(m, mode));
writeFileSync(job.out + '.tmp', JSON.stringify(result)); renameSync(job.out + '.tmp', job.out);
process.stdout.write(JSON.stringify({ ok: true, seconds: Math.round(Date.now() / 1000 - NOW) }) + '\n');
