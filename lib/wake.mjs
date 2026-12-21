// Market wake-up index: how suddenly the crypto market woke up in the last hour, compared with its own last 24 h.
// One value per UTC hour H, from Binance 1-minute bars of all seven coins that closed BEFORE H (nothing from hour H
// itself), so a round inside hour H reads a value that was fully known when the hour began. The same for every coin.
// It averages eight standardised measures: last-hour volatility vs 24 h, last-6-h volatility vs 24 h, last-hour quote
// volume vs the 24 h hourly average, last-hour number of trades vs the same, last-hour high/low range, the biggest
// 1-minute jump vs the 24 h volatility, BTC's last-hour quote volume (millions), and minus the taker-buy share of the last
// 6 h. Each measure is scaled with fixed reference levels (mean, spread), so 0 ≈ an ordinary hour, above 0 = busier
// and more sudden than usual, below 0 = calmer. Live (WakeFeed) and the backtest (data/wake-hours.json) use the same code.
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';

export const WAKE_COINS = ['btc', 'eth', 'sol', 'xrp', 'bnb', 'doge', 'hype'];
const POS = ['volRatio1', 'volRatio6', 'qvRatio1', 'trRatio1', 'range1', 'jump1', 'btcQv1'], NEG = ['takerBuy6'];
// Reference levels [mean, spread] per measure (fixed; hourly values 2–20 Nov 2026).
const REF = { volRatio1: [0.9432730994342147, 0.4118557955673836], volRatio6: [0.9826994261553665, 0.27815845014554486],
  qvRatio1: [1.068948657596946, 0.8204245325995677], trRatio1: [1.0701055392377037, 0.7183941665942338],
  range1: [102.53830312589447, 67.38371637255838], jump1: [2.987972298351754, 1.8242027489855865],
  btcQv1: [58.93586907749746, 51.03739460939464], takerBuy6: [0.4917580466401513, 0.029226443440197935] };

// A bar: [openTimeSec, open, high, low, close, volume, takerBuyVolume, trades, quoteVolume].
const mins = (bars, H, n) => { const r = []; for (let t = H - n * 60; t < H; t += 60) { const x = bars.get(t); if (x) r.push(x); } return r; };
const rets = l => { const r = []; for (let i = 1; i < l.length; i++) if (l[i][0] - l[i - 1][0] === 60) r.push(Math.log(l[i][4] / l[i - 1][4]) * 1e4); return r; };
const sd = r => { if (r.length < 5) return null; const m = r.reduce((s, x) => s + x, 0) / r.length; return Math.sqrt(r.reduce((s, x) => s + (x - m) ** 2, 0) / r.length); };
const avg = a => { const v = a.filter(x => x != null && Number.isFinite(x)); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

// The eight measures for hour H. get(coin) → Map(openTimeSec → bar). Null when fewer than 5 coins have ≥ 50 bars in the
// last hour and ≥ 1200 in the last 24 h.
export function wakeMeasures(get, H) {
  const per = {};
  for (const c of WAKE_COINS) {
    const bars = get(c); if (!bars) continue;
    const m1 = mins(bars, H, 60), m6 = mins(bars, H, 360), m24 = mins(bars, H, 1440); if (m1.length < 50 || m24.length < 1200) continue;
    const r1 = rets(m1), r6 = rets(m6), r24 = rets(m24);
    const qv = l => l.reduce((s, x) => s + x[8], 0), tr = l => l.reduce((s, x) => s + x[7], 0), tb = l => { const v = l.reduce((s, x) => s + x[5], 0); return v ? l.reduce((s, x) => s + x[6], 0) / v : null; };
    const s24 = sd(r24);
    per[c] = { rv1: sd(r1), rv6: sd(r6), rv24: s24, qv1: qv(m1), qv24h: qv(m24) / 24, tr1: tr(m1), tr24h: tr(m24) / 24, tb6: tb(m6),
      jump1: s24 ? Math.max(...r1.map(Math.abs)) / s24 : null, range1: (Math.max(...m1.map(x => x[2])) / Math.min(...m1.map(x => x[3])) - 1) * 1e4 };
  }
  const cs = Object.keys(per); if (cs.length < 5) return null;
  const P = k => avg(cs.map(c => per[c][k]));
  return { volRatio1: avg(cs.map(c => per[c].rv1 / per[c].rv24)), volRatio6: avg(cs.map(c => per[c].rv6 / per[c].rv24)),
    qvRatio1: avg(cs.map(c => per[c].qv1 / per[c].qv24h)), trRatio1: avg(cs.map(c => per[c].tr1 / per[c].tr24h)),
    range1: P('range1'), jump1: P('jump1'), btcQv1: per.btc ? per.btc.qv1 / 1e6 : null, takerBuy6: P('tb6') };
}
export function wakeFromMeasures(f) {
  if (!f) return null; let s = 0, n = 0;
  for (const k of POS) if (Number.isFinite(f[k])) { s += (f[k] - REF[k][0]) / REF[k][1]; n++; }
  for (const k of NEG) if (Number.isFinite(f[k])) { s -= (f[k] - REF[k][0]) / REF[k][1]; n++; }
  return n ? s / n : null;
}
export const wakeAtHour = (get, H) => wakeFromMeasures(wakeMeasures(get, H));

// History file: { "<H>": value } for every UTC hour computed so far (live keeps adding to it; the backtest reads it).
export function loadWakeHours(file) {
  try { const o = JSON.parse(readFileSync(file, 'utf8')); const m = new Map(); for (const [h, v] of Object.entries(o)) if (Number.isFinite(v)) m.set(+h, v); return m; }
  catch { return new Map(); }
}
export const wakeLookup = hours => t => { const v = hours.get(Math.floor(t / 3600) * 3600); return v == null ? null : v; };

// Live: keeps the last ~3 days of closed 1-minute bars per coin (Binance REST), computes each new hour's value a few
// seconds after the hour starts, and saves the history file. at(t) = the value of the hour that contains t, or null.
export class WakeFeed {
  constructor({ file, getJson, host, log = () => {}, keepDays = 120 }) {
    Object.assign(this, { file, getJson, host, log, keepDays });
    this.hours = loadWakeHours(file); this.bars = Object.fromEntries(WAKE_COINS.map(c => [c, new Map()]));
    this.last = Object.fromEntries(WAKE_COINS.map(c => [c, 0])); this.busy = false; this.error = null; this.timer = null;
  }
  at(t) { const v = this.hours.get(Math.floor(t / 3600) * 3600); return v == null ? null : v; }
  view() { const H = Math.floor(Date.now() / 3600000) * 3600; return { now: this.hours.get(H) ?? null, hours: this.hours.size, error: this.error }; }
  start() { if (this.timer) return; const tick = () => this.update().catch(e => { this.error = e.message || String(e); }); setTimeout(tick, 3000); this.timer = setInterval(tick, 30000); }
  stop() { clearInterval(this.timer); this.timer = null; }
  // Closed bars only: a bar is kept once its minute has ended (+2 s).
  async fetchCoin(c, nowMs) {
    const closedBefore = Math.floor((nowMs - 2000) / 60000) * 60000;            // open time of the first bar not yet closed
    let from = this.last[c] ? (this.last[c] + 60) * 1000 : closedBefore - 4400 * 60000;
    for (let guard = 0; from < closedBefore && guard < 8; guard++) {
      const k = await this.getJson(this.host, `/api/v3/klines?symbol=${c.toUpperCase()}USDT&interval=1m&startTime=${from}&limit=1000`);
      if (!Array.isArray(k) || !k.length) break;
      for (const x of k) { if (x[0] >= closedBefore) break; const t = x[0] / 1000; this.bars[c].set(t, [t, +x[1], +x[2], +x[3], +x[4], +x[5], +x[9], +x[8], +x[7]]); this.last[c] = Math.max(this.last[c], t); }
      from = k[k.length - 1][0] + 60000;
    }
    const cut = nowMs / 1000 - 4500 * 60; for (const t of this.bars[c].keys()) { if (t < cut) this.bars[c].delete(t); else break; }
  }
  async update(nowMs = Date.now()) {
    if (this.busy) return; this.busy = true;
    try {
      const H = Math.floor(nowMs / 3600000) * 3600; if (nowMs / 1000 - H < 5) return;   // let the last bar of the hour close
      const want = []; for (let h = H - 48 * 3600; h <= H; h += 3600) if (!this.hours.has(h)) want.push(h);
      if (!want.length) return;
      for (const c of WAKE_COINS) await this.fetchCoin(c, nowMs);
      let added = 0;
      for (const h of want) { const v = wakeAtHour(c => this.bars[c], h); if (v != null) { this.hours.set(h, v); added++; } }
      if (added) { this.prune(H); this.save(); }
      this.error = this.hours.has(H) ? null : 'Not enough Binance bars for this hour yet';
    } finally { this.busy = false; }
  }
  prune(H) { const cut = H - this.keepDays * 86400; for (const h of [...this.hours.keys()]) if (h < cut) this.hours.delete(h); }
  save() {
    const o = {}; for (const h of [...this.hours.keys()].sort((a, b) => a - b)) o[h] = this.hours.get(h);
    const tmp = this.file + '.tmp'; writeFileSync(tmp, JSON.stringify(o)); renameSync(tmp, this.file);
  }
}
export const wakeFileExists = f => existsSync(f);
