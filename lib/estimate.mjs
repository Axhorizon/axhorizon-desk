// Free price for the 5-minute markets when Chainlink's own stream is missing (since 21 Dec 2026 it needs a paid key).
// Every second: Binance's last price × a correction per coin. The correction is worked out anew each round from the
// round's OFFICIAL opening price (eventMetadata.priceToBeat): Chainlink's 60 s average (TWAP) at the start of the round, so
//   correction = opening price / Binance's own average over the same 60 seconds, mean of the last 4 rounds
// (1008 rounds 21 Dec 2026: right winner in 98.4 % at the end of the round, against 97.2 % with the last round alone).
// It covers the USDT/USD difference and any lasting gap between the two prices. The desk then averages these prices
// itself, exactly as it does with Chainlink's. While real Chainlink prices arrive they are used, and the correction follows them.
import { getJson, BINANCE, now } from './util.mjs';

export const TWAP = 60;
const FRESH_MS = 10000;        // real Chainlink ticks newer than this always win
const ROUNDS = 4;              // corrections averaged
const RANGE = [0.97, 1.03];    // a correction outside this is a data error, not a price difference

// Chainlink's price is a blend of many exchanges and moves a little more softly than Binance alone. 70 % of this second and 30 %
// of the one before gives the same volatility (σ) as the real stream; Binance alone reads 19–53 % higher (recordings 4 Dec 2026).
const NOW_SHARE = 0.7;
export function soft(series, t) { const a = series.at(t); if (!a) return null; const b = series.at(t - 1); return b ? NOW_SHARE * a.p + (1 - NOW_SHARE) * b.p : a.p; }

// Time-weighted mean of a per-second series over (lo, hi]: a second without a trade keeps the previous price.
export function twap(series, lo, hi) {
  const first = series.at(lo + 1), end = series.last(); if (!first || !end || end.t < hi - 5 || lo + 1 - first.t > 60) return null;
  let s = 0, n = 0; for (let t = lo + 1; t <= hi; t++) { const x = series.at(t); if (x) { s += x.p; n++; } }
  return n === hi - lo ? s / n : null;
}

export class PriceEstimator {
  constructor({ chainlink, binance, enabled = () => true, fetchBars = null, fetchOpening = null, log = () => {}, start = true, clock = now }) {
    Object.assign(this, { chainlink, binance, enabled, log, clock }); this.assets = chainlink.assets;
    this.fetchOpening = fetchOpening;
    const bars = (a, q) => getJson(BINANCE, `/api/v3/klines?symbol=${a.toUpperCase()}USDT&interval=1s&${q}`);
    this.fetchBars = fetchBars || (async a => { const t = Math.floor(this.clock()); return (await Promise.all([bars(a, `limit=800&endTime=${(t - 1000) * 1000}`), bars(a, 'limit=1000')])).flat(); });
    this.basis = {}; this.hist = {}; this.since = {}; this.miss = []; this.seeded = {}; this.active = Object.fromEntries(this.assets.map(a => [a, false]));
    if (start) { this.seedAll(); this.timer = setInterval(() => this.tick(), 200); this.seedTimer = setInterval(() => this.seedAll(), 20000); }
  }
  stop() { clearInterval(this.timer); clearInterval(this.seedTimer); }
  // The last 30 minutes of Binance seconds and the last rounds' official opening prices, so the desk is ready at once after a start (also after a break in the stream).
  async seedAll() {
    if (this.binance.reconnects !== this.seedRec) { this.seedRec = this.binance.reconnects; this.seeded = {}; }   // fill the gap after a break
    for (const a of this.assets) {
      if (this.seeded[a] || !this.enabled()) continue;
      try { const k = await this.fetchBars(a), t = this.clock(); this.seeded[a] = this.binance.seed(a, k.map(r => [Math.floor(Number(r[0]) / 1000), Number(r[4])]).filter(x => x[0] < Math.floor(t) - 1 && x[1] > 0)) || true; } catch {}
    }
    for (const a of this.assets) if (this.seeded[a] && this.fetchOpening && this.enabled() && !this.realFresh(a)) await this.pastOpenings(a);
  }
  // Official opening prices of this round and the three before it that the desk has not seen yet.
  async pastOpenings(a) {
    const cur = Math.floor(this.clock() / 300) * 300, h = this.hist[a] || []; if (h.length >= ROUNDS - 1 && cur - h[h.length - 1].start < 900) return;
    await Promise.all(Array.from({ length: ROUNDS }, (_, i) => cur - i * 300).filter(g => !h.some(x => x.start === g)).map(async g => { try { const k = await this.fetchOpening(a, g); if (k > 0) this.opening(a, g, k); } catch {} }));
  }
  isEstimate(a) { return !!this.active[a]; }
  realFresh(a) { return Date.now() - (this.chainlink.realAt[a] || 0) < FRESH_MS; }
  // Official opening price of the round that started at `start` (seconds): works out the coin's correction.
  opening(a, start, price) {
    const b = this.basis[a], h = this.hist[a] ||= []; if (!(price > 0) || h.some(x => x.start === start && x.price === price)) return !!b;
    const m = twap(this.binance.series[a], start - TWAP, start); if (!m) return false;
    const v = price / m;
    if (!(v > RANGE[0] && v < RANGE[1])) { this.log(`${a.toUpperCase()}: Polymarket's opening price and Binance differ by ${((v - 1) * 100).toFixed(1)} % – that round is not used for the estimated price`); return false; }
    // How close was the desk's own average for that minute, worked out before this answer was known? (one value a round)
    if (this.since[a] <= start - TWAP) { const o = this.chainlink.series[a].mean(start - TWAP, start); if (o && o.n >= 50) { this.miss.push({ a, start, bps: Math.abs(o.mean / price - 1) * 1e4 }); if (this.miss.length > 500) this.miss.shift(); } }
    const keep = h.filter(x => x.start !== start && x.start > start - 300 * (ROUNDS + 1)).concat({ start, price, v }).sort((x, y) => x.start - y.start).slice(-ROUNDS); this.hist[a] = keep;
    this.basis[a] = { v: keep.reduce((s, x) => s + x.v, 0) / keep.length, start: keep[keep.length - 1].start, rounds: keep.length, from: 'opening' }; this.backfill(a, this.basis[a].v); return true;
  }
  // First price after a start or a break: the last 15 minutes at once, so the average and σ are ready without a warm-up.
  backfill(a, v) {
    const s = this.chainlink.series[a], t = Math.floor(this.clock()), l = s.last(); if (l && t - l.t < 60) return;
    const b = this.binance.series[a], pts = []; for (let x = t - 900; x < t; x++) { const p = soft(b, x); if (p && (!l || x > l.t)) pts.push([x, p * v]); }
    s.merge(pts);
  }
  // Follow the real stream while it is there (mean of the last minute of both, on the same seconds).
  follow(a) {
    const c = this.chainlink.series[a].last(); if (!c || this.basis[a]?.at === c.t) return;
    const m = twap(this.binance.series[a], c.t - TWAP, c.t), r = this.chainlink.series[a].mean(c.t - TWAP, c.t);
    if (m && r && r.n >= 40) { const v = r.mean / m; if (v > RANGE[0] && v < RANGE[1]) this.basis[a] = { v, at: c.t, start: Math.floor(c.t / 300) * 300, from: 'chainlink' }; }
  }
  tick() {
    const on = this.enabled(), t = this.clock(), live = this.binance.status === 'live' && Date.now() - (this.binance.lastMsg || 0) <= 5000;
    for (const a of this.assets) {
      if (this.realFresh(a)) { this.active[a] = false; delete this.since[a]; if (Math.floor(t) !== this.lastFollow) this.follow(a); continue; }
      const b = this.basis[a], l = this.binance.series[a].last();
      // A correction is good for this round and the next one; older than that means Polymarket's opening prices are missing.
      const ok = on && live && b && l && t - b.start < 900 && t - l.t < 120;
      if (ok && !this.active[a]) this.since[a] = t; else if (!ok) delete this.since[a];
      this.active[a] = !!ok; if (ok) this.chainlink.series[a].push(Math.floor(t), soft(this.binance.series[a], Math.floor(t)) * b.v);
    }
    this.lastFollow = Math.floor(t);
  }
  // Median miss (bps) of the desk's own average against Polymarket's opening price, over the last hour.
  accuracy() { const x = this.miss.filter(m => m.start >= this.clock() - 3900).map(m => m.bps).sort((p, q) => p - q); return x.length ? { bps: Math.round(x[Math.floor((x.length - 1) / 2)] * 100) / 100, p95: Math.round(x[Math.floor((x.length - 1) * 0.95)] * 100) / 100, rounds: x.length } : null; }
  info() { return { accuracy: this.accuracy(), active: this.assets.filter(a => this.active[a]), correctionBps: Object.fromEntries(this.assets.map(a => [a, this.basis[a] ? Math.round((this.basis[a].v - 1) * 1e5) / 10 : null])) }; }
}
