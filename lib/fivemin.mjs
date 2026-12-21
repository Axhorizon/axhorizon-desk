// Five-minute Up/Down engine for all coins (Axhorizon Polymarket Desk). Each coin runs in one of three modes:
// off | watch (data, no buys) | paper (the user's models buy with paper money) | live (models switched on for
// Live place real orders with the user's own key; the other models keep trading paper on the same coin).
// The strategies are the user's own models (lib/models.mjs, Models tab): every enabled model is evaluated
// on every tick for every coin in Paper, buys at most once per market and keeps its own paper bankroll.
import { ASSETS } from './feeds.mjs';
import { upProb } from './model.mjs';
import * as pm from './polymarket.mjs';
import { now, errText, getJson, BINANCE } from './util.mjs';
import { signs as peerSigns, peersSplit, addPoint } from './peers.mjs';
import { evaluate, carry, frameSource, publicWait, restState, stockholmDayStart, marketActivity, restingReason, timeValues } from './models.mjs';
export { stockholmDayStart };

export const CHECKPOINTS = [240, 180, 150, 120, 90, 60, 45, 30, 20, 10];
// Own estimate of priceToBeat: mean of Chainlink 1 s ticks in (start-60, start].
// Verified against official values; see opening accuracy in the Analysis tab.
export const OPENING_WINDOW = [-60, 0];
export const TWAP_SEC = 60;   // settlement price = Chainlink 60 s TWAP

export class FiveMinEngine {
  constructor({ store, chainlink, binance, clob, models, live, cfg, log, getRound, tape, wake = null, estimator = null }) {
    Object.assign(this, { store, chainlink, binance, clob, models, live, cfg, log, getRound, tape, wake, estimator });
    this.st = Object.fromEntries(ASSETS.map(a => [a, this.blank(a)]));
    this.books = {}; this.booksErr = null; this.bookPolls = 0;
    for (const a of ASSETS) this.st[a].mode = store.mode('5m:' + a);
    this.barVol = {}; this.refreshBarVol(); setInterval(() => this.refreshBarVol(), 600000);
    setInterval(() => this.tick(), 100);
    this.pollBooks();
  }
  blank(asset) {
    return { asset, mode: 'off', spec: null, specErr: null, loading: false, lastSpecTry: 0, lastPtbTry: 0,
      live: null, reason: 'Stopped', profiles: {}, shadowDone: new Set(), busy: new Set(), attempts: {}, confirm: {}, frames: [], cur: null, mem: {}, prevK: null };
  }
  setMode(asset, mode) {
    const s = this.st[asset]; if (!s || !['off', 'watch', 'paper', 'live'].includes(mode)) throw new Error('Invalid mode');
    if (mode === 'live' && !(this.live.unlocked && this.live.armed)) throw new Error('Unlock the signer and switch Live on under Live → Live control first');
    s.mode = mode; this.store.setMode('5m:' + asset, mode === 'live' ? 'paper' : mode); // Live never resumes by itself after a restart
    const lp = this.live.liveProfiles().map(id => `${this.models.name(id)} $${this.live.stakeFor(id)}`).join(', ');
    const label = { off: 'stopped', watch: 'watching (no buys)', paper: `started in Paper (${this.models.enabled().map(m => m.name).join(', ') || 'no model switched on'})`, live: `started in LIVE (${lp || 'no model switched on for Live'}; other models paper)` }[mode];
    this.log(mode === 'live' ? 'warn' : 'info', '5m', asset, `${asset.toUpperCase()} ${label}`);
  }

  // ------------------------------------------------------------------ data
  // Volatility floor (setting volFromBars): how much the price really moved over 5-minute windows in the last
  // 24 hours of Binance bars, per √second. Keeps σ from collapsing in a quiet minute.
  async refreshBarVol() {
    for (const a of ASSETS) {
      try {
        const k = await getJson(BINANCE, `/api/v3/klines?symbol=${a.toUpperCase()}USDT&interval=5m&limit=288`);
        const c = k.map(r => Number(r[4])); let ss = 0;
        for (let i = 1; i < c.length; i++) ss += Math.log(c[i] / c[i - 1]) ** 2;
        this.barVol[a] = { sigma: Math.sqrt(ss / (c.length - 1) / 300), at: now() };
      } catch {}
    }
  }
  // BTC move in % over the last `hours` from the official 5-minute openings in the markets table, cached 60 s.
  // Market activity over the last `rounds` finished rounds (models.mjs marketActivity), every coin, cached per round.
  // Only openings before S are read (see marketActivity), so the value does not depend on when it is computed.
  // Re-read every 30 s while it is still unknown (a round's opening can arrive a little late).
  activity(rounds = 36) {
    const t = now(), S = Math.floor(t / 300) * 300, c = this.actCache;
    if (c && c.S === S && c.rounds === rounds && (c.v != null || t - c.at < 30)) return c.v;
    const K = new Map();
    for (const r of this.store.db.prepare("SELECT asset, start, COALESCE(price_to_beat, own_opening) k FROM markets WHERE kind='5m' AND start < ? AND start >= ?").all(S, S - rounds * 300))
      if (r.k) K.set(r.asset + '|' + r.start, r.k);
    const v = marketActivity((a, s) => K.get(a + '|' + s) ?? null, ASSETS, S, rounds);
    this.actCache = { S, rounds, v, at: t }; return v;
  }
  // The same average for the chart header over several spans (1–24 h), from one read per round; cached like activity().
  activityTable(hours = [1, 2, 3, 6, 12, 24]) {
    const t = now(), S = Math.floor(t / 300) * 300, c = this.actTable;
    if (c && c.S === S && (Object.values(c.v).every(x => x != null) || t - c.at < 30)) return c.v;
    const K = new Map(), max = Math.max(...hours) * 12;
    for (const r of this.store.db.prepare("SELECT asset, start, COALESCE(price_to_beat, own_opening) k FROM markets WHERE kind='5m' AND start < ? AND start >= ?").all(S, S - max * 300))
      if (r.k) K.set(r.asset + '|' + r.start, r.k);
    const v = {}; for (const h of hours) { const x = marketActivity((a, s) => K.get(a + '|' + s) ?? null, ASSETS, S, h * 12); v[h] = x == null ? null : Math.round(x * 10) / 10; }
    this.actTable = { S, v, at: t }; return v;
  }

  btcMove(hours) {
    const t = now(), c = (this.moveCache ||= {})[hours];
    if (c && t - c.at < 60) return c.v;
    const k = at => this.store.one("SELECT price_to_beat k FROM markets WHERE kind='5m' AND asset='btc' AND price_to_beat IS NOT NULL AND start <= ? AND start > ? ORDER BY start DESC LIMIT 1", at, at - 1800)?.k;
    const a = k(t), b = k(t - hours * 3600), v = a && b ? (a / b - 1) * 100 : null;
    this.moveCache[hours] = { v, at: t }; return v;
  }

  // Books arrive by WebSocket in real time for coins that can trade (Paper / Live); REST fills in when a
  // pushed book is missing. Coins on Watch only need books for display, so they get one REST batch every
  // 2 s instead of the stream: each coin's stream is ~300–800 msg/s, and the full set on two
  // connections per desk overloaded the line – Polymarket closed the sockets with 1013 "slow consumer".
  async pollBooks() {
    for (;;) {
      const streamed = [], watched = [];
      // While recording, Watch coins stream their books too (the recording needs them fresh); otherwise they poll every 2 s.
      // Coins on Off are neither traded nor recorded.
      const rec = this.recording();
      for (const s of Object.values(this.st)) if (s.mode !== 'off' && s.spec) (s.mode === 'watch' && !rec ? watched : streamed).push(s.spec.up, s.spec.down);
      this.clob.want(streamed);
      const missing = streamed.filter(t => !this.clob.get(t));
      const watchDue = watched.length && Date.now() - (this.lastWatchPoll || 0) >= 2000;
      const fetchNow = watchDue ? [...missing, ...watched] : missing;
      if (fetchNow.length) {
        try { Object.assign(this.books, await pm.books(fetchNow)); this.booksErr = null; this.bookPolls++; if (watchDue) this.lastWatchPoll = Date.now(); }
        catch (e) { this.booksErr = errText(e); }
      }
      await new Promise(r => setTimeout(r, missing.length ? this.cfg.bookPollMs : 250));
    }
  }
  recording() { return !!this.tape?.active; }
  book(token) {
    const ws = this.clob.get(token);
    if (ws) return ws;
    const b = this.books[token];
    return b && Date.now() / 1000 - b.fetched <= 3 ? b : null;
  }

  async loadSpec(s, start) {
    s.loading = true; s.lastSpecTry = Date.now();
    try {
      const ev = await pm.event(`${s.asset}-updown-5m-${start}`);
      const spec = pm.fiveMinSpec(ev, s.asset, start);
      if (Math.floor(now() / 300) * 300 !== start) return;
      s.spec = spec; s.specErr = null; s.shadowDone = new Set(); s.attempts = {}; s.busy = new Set(); s.confirm = {}; s.lastPtbTry = 0;
      s.frames = []; s.cur = null; s.mem = {}; s.prevK = null; s.prevKTry = 0; s.bps = new Float64Array(300).fill(NaN);
      this.store.upsertMarket({ slug: spec.slug, asset: s.asset, kind: '5m', start, expiry: spec.expiry, condition: spec.condition });
      s.ownOpening = this.store.market(spec.slug)?.own_opening ?? null; // survives an engine restart mid-round
      if (spec.priceToBeat) this.store.setPriceToBeat(spec.slug, spec.priceToBeat);
    } catch (e) { s.specErr = errText(e); }
    finally { s.loading = false; }
  }

  // The official opening price (Chainlink's 60 s TWAP, the number the round is settled on; equal to the previous round's final
  // price). Published about 20–30 s into the round. The price on Polymarket's own page is NOT it (1.7 bps off in the middle round,
  // up to 7; 21 Dec 2026) and is never used.
  async refreshPriceToBeat(s) {
    s.lastPtbTry = Date.now();
    try {
      const ev = await pm.event(s.spec.slug, true);
      const v = ev?.eventMetadata?.priceToBeat;
      if (v && s.spec && ev.slug === s.spec.slug) { s.spec.priceToBeat = v; this.store.setPriceToBeat(s.spec.slug, v); }
    } catch {}
  }

  // True while the desk works out the price itself (lib/estimate.mjs) because Chainlink's own stream gives nothing.
  ownPrice(a) { return !!this.estimator && !this.estimator.realFresh(a); }

  // Everything the strategies need, or a reason why it is not available.
  snapshot(s, t) {
    const a = s.asset, spec = s.spec, c = this.cfg;
    const cls = this.chainlink.series[a], bs = this.binance.series[a];
    const cl = cls.last();
    const out = { t, remaining: spec.expiry - t, elapsed: t - spec.start };
    out.prevK = this.prevOpening(s);
    // Chainlink reaches us ~4 s after its own timestamp (measured), so it gets its own limit.
    const own = this.ownPrice(a); out.estimate = own;
    if (!cl || t - cl.t > (c.chainlinkMaxAgeSec ?? 8)) return { ...out, wait: own && c.freePrice !== false ? 'Price not ready yet (needs a round\'s official opening price)' : 'Chainlink price missing or stale' };
    out.cl = cl.p; out.clAge = t - cl.t;
    // The markets settle on Chainlink's 60 s TWAP (market rules), not on the spot tick: computed here as the
    // mean of the per-second Chainlink prices over the last 60 s (chart).
    const tw = cls.mean(cl.t - TWAP_SEC, cl.t);
    out.tw = tw && tw.n >= TWAP_SEC - 10 ? tw.mean : null;
    // Chainlink spot `sec` seconds before the latest tick (for the reversal filter).
    out.clAgo = sec => cls.at(cl.t - sec)?.p ?? null;

    // Opening (priceToBeat): official when published, else our own estimate.
    if (!own && s.ownOpening == null && t >= spec.start + 2) {
      const m = cls.mean(spec.start + OPENING_WINDOW[0], spec.start + OPENING_WINDOW[1]);
      if (m && m.n >= (t >= spec.start + 4 ? 30 : 50)) { s.ownOpening = m.mean; this.store.setOwnOpening(spec.slug, m.mean); }
    }
    // The order book is shown from the first second, also while the opening price is awaited.
    const bu = this.book(spec.up), bd = this.book(spec.down);
    if (bu && bd) {
      out.bookUp = bu; out.bookDown = bd;
      if (bu.bid != null && bu.ask != null && bd.bid != null && bd.ask != null) { const mu = (bu.bid + bu.ask) / 2, md = (bd.bid + bd.ask) / 2; out.midUp = mu / (mu + md); }
    }
    let K = spec.priceToBeat, kSource = 'official';
    if (!K && s.ownOpening != null) { K = s.ownOpening; kSource = 'own'; }
    // With the desk's own price only the official opening counts: no buys before it is published.
    if (!K || (own && kSource !== 'official')) return { ...out, wait: 'Waiting for the official opening price' };
    if (kSource === 'own' && !c.allowOwnOpening) return { ...out, wait: 'Waiting for the official opening price' };
    out.k = K; out.kSource = kSource;

    const sg = cls.sigma(c.volWindowSec, cl.t);
    const bv = c.volFromBars !== false ? this.barVol[a]?.sigma || 0 : 0;
    if (!sg && !bv) return { ...out, wait: 'Warming up volatility (needs ~2 min of data)' };
    out.sigma = Math.max(sg?.sigma || 0, bv, c.sigmaFloor);

    // Binance move over momentumSec (default 60 s): price now vs the last trade at or before then (not older than 2 min extra).
    const bl = this.binance.last(a);
    const binanceLive = this.binance.status === 'live' && Date.now() - (this.binance.lastMsg || 0) <= c.maxDataAgeSec * 1000;
    let momZ = null, momBps = null;
    if (bl && binanceLive && t - bl.t <= 120) {
      const W = c.momentumSec || 60, ago = bs.at(Math.floor(t) - W);
      if (ago && t - ago.t <= W + 120) { momBps = Math.log(bl.p / ago.p) * 1e4; momZ = (momBps / 1e4) / (out.sigma * Math.sqrt(W)); }
    }
    out.momZ = momZ; out.momBps = momBps; out.bin = bl && binanceLive ? bl.p : null;
    out.pUp = upProb({ K, S: cl.p, t: out.remaining, sigma: out.sigma });
    out.btcMove12h = this.btcMove(12);
    out.activity3h = this.activity(36);
    out.wakeIndex = this.wake ? this.wake.at(t) : null;

    if (!bu || !bd) return { ...out, wait: 'Order book missing or stale' };
    return out;
  }

  // Number of unnamed checks a locked model shows (the same inside and outside its window).
  checkCount(id) { const m = this.models.get(id); return m ? m.conditions.length + (m.anyOf || []).reduce((n, g) => n + g.length, 0) : 0; }

  // ------------------------------------------------------------- history for conditions
  // The current round's frames per coin (4 a second): what a condition reads N seconds ago or over N seconds.
  // Other coins split (lib/peers.mjs) for this coin now: signs of every coin in the same round, cached per second.
  peerSplit(s, t) {
    const start = s.spec.start, sec = Math.floor(t - start), key = start + '|' + sec, c = this.psCache;
    let sg = c?.key === key ? c.sg : null;
    if (!sg) { sg = {}; for (const o of Object.values(this.st)) if (o.spec?.start === start && o.bps) sg[o.asset] = peerSigns(o.bps); this.psCache = { key, sg }; }
    return peersSplit(sg, s.asset, t - start);
  }
  frame(s, d) {
    const cp = b => b ? { bid: b.bid, ask: b.ask, asks: (b.asks || []).slice(0, 5).map(x => [x[0], x[1]]), bids: (b.bids || []).slice(0, 5).map(x => [x[0], x[1]]) } : null;
    const f = { t: d.t, remaining: d.remaining, k: d.k, kSource: d.kSource, cl: d.cl, cl10: d.clAgo ? d.clAgo(10) : null, sigma: d.sigma, momBps: d.momBps, momZ: d.momZ,
      bin: d.bin, pUp: d.pUp, midUp: d.midUp, prevK: d.prevK, btcMove12h: d.btcMove12h, activity3h: d.activity3h, wakeIndex: d.wakeIndex, bookUp: cp(d.bookUp), bookDown: cp(d.bookDown) };
    f.peersSplit = this.peerSplit(s, d.t);
    const fr = s.frames, last = fr[fr.length - 1];
    if (!last || f.t - last.t >= 0.25) { fr.push(f); if (fr.length > 1400) fr.splice(0, fr.length - 1300); }
    s.cur = f; return f;
  }
  peerSource(s, coin, t) {
    const o = this.st[coin]; if (!o || !o.cur || !o.spec || !s.spec || o.spec.start !== s.spec.start || t - o.cur.t > 2) return null;
    return frameSource(o.frames, o.cur);
  }
  // Opening of the previous round (official, else our own), for "last round's move"; looked up every 15 s until found.
  prevOpening(s) {
    if (s.prevK != null || !s.spec) return s.prevK;
    if (Date.now() - (s.prevKTry || 0) < 15000) return null;
    s.prevKTry = Date.now();
    const m = this.store.market(`${s.asset}-updown-5m-${s.spec.start - 300}`);
    s.prevK = m ? (m.price_to_beat ?? m.own_opening ?? null) : null;
    return s.prevK;
  }

  // ------------------------------------------------------------- models
  // A signal must hold continuously for the model's confirmation time with the same side and no higher price.
  confirm(s, key, ev, t, need) {
    if (!ev.go || !need) { delete s.confirm[key]; return ev; }
    const p = s.confirm[key];
    if (!p || p.side !== ev.side || ev.ask > p.ask + 1e-9) {
      s.confirm[key] = { side: ev.side, ask: ev.ask, limit: ev.limit, at: t };
      return { ...ev, go: false, wait: !p || p.side !== ev.side ? `Confirming ${ev.side} signal (${need} s)` : 'Price rose during confirmation – restarting' };
    }
    if (t - p.at < need) return { ...ev, go: false, wait: `Confirming ${ev.side} signal (${need} s)` };
    return { ...ev, limit: Math.min(ev.limit, p.limit) };
  }

  // Today's settled paper result and buys (Stockholm day) for one model, cached 5 s (daily stop / max buys).
  today(roundId, id, mode = 'paper') {
    const key = roundId + ':' + id + ':' + mode, c = (this.dayCache ||= {})[key];
    if (c && Date.now() - c.at < 5000) return c.v;
    const from = stockholmDayStart(now());
    const v = mode === 'live'
      ? this.store.one("SELECT COALESCE(SUM(CASE WHEN settled_at IS NOT NULL THEN pnl END), 0) pnl, COUNT(*) n FROM trades WHERE profile=? AND mode='live' AND opened_at>=?", id, from)
      : this.store.one("SELECT COALESCE(SUM(CASE WHEN settled_at IS NOT NULL THEN pnl END), 0) pnl, COUNT(*) n FROM trades WHERE round_id=? AND profile=? AND mode='paper' AND opened_at>=?", roundId, id, from);
    this.dayCache[key] = { v, at: Date.now() }; return v;
  }
  // Daily stop: set at the model's own stake; in Live it follows the Live stake with the same ratio, so the stop
  // stays at the same level for every stake (e.g. −20 $ at 7 $ → −22.86 $ at an 8 $ Live stake).
  stopFor(m, mode = 'paper') {
    const stop = m.risk.dailyStopUsd, base = m.order.stake; if (!stop) return 0;
    const stake = mode === 'live' ? this.live?.stakeFor?.(m.id) : base;
    return stake > 0 && base > 0 ? Math.round(stop * stake / base * 100) / 100 : stop;
  }
  // Stop with a rest (risk.restHours > 0): the model's settled results since the last count start (midnight or the
  // end of a rest), cached 5 s. Worked out from the trades every time, so a restart never shortens a rest.
  rest(m, roundId, mode, stop) {
    const key = roundId + ':' + m.id + ':' + mode + ':rest', c = (this.dayCache ||= {})[key];
    if (c && Date.now() - c.at < 5000) return c.v;
    const t = now(), since = stockholmDayStart(t) - (m.risk.restHours + 26) * 3600;
    const rows = mode === 'live'
      ? this.store.q("SELECT opened_at, settled_at, pnl FROM trades WHERE profile=? AND mode='live' AND opened_at>=? AND settled_at IS NOT NULL", m.id, since)
      : this.store.q("SELECT opened_at, settled_at, pnl FROM trades WHERE round_id=? AND profile=? AND mode='paper' AND opened_at>=? AND settled_at IS NOT NULL", roundId, m.id, since);
    const v = restState(rows, stop, m.risk.restHours, t, stockholmDayStart);
    this.dayCache[key] = { v, at: Date.now() }; return v;
  }
  // A model's state for the top strip: 'on' (active), 'rest' (a market-wide rule holds it back, with why) or
  // 'stop' (its daily stop-loss was hit, with when it trades again). Live models are read from their Live trades.
  status(m) {
    if (!m.enabled) return null;
    const t = now(), round = this.getRound();
    const mode = (this.live?.armed || this.live?.paused) && this.live?.liveProfiles?.().includes(m.id) ? 'live' : 'paper';
    if (round) {
      const stop = this.stopFor(m, mode);
      if (stop && m.risk.restHours > 0) { const r = this.rest(m, round.id, mode, stop); if (r.until) return { state: 'stop', text: 'Stop-loss hit', until: r.until }; }
      else if (stop && this.today(round.id, m.id, mode).pnl <= -stop + 1e-9) return { state: 'stop', text: 'Stop-loss hit', until: stockholmDayStart(stockholmDayStart(t) + 30 * 3600) };
      if (m.risk.maxBuysPerDay && this.today(round.id, m.id, mode).n >= m.risk.maxBuysPerDay) return { state: 'rest', text: 'Resting', why: 'max buys today' };
    }
    const move = this.btcMove(12);
    const why = restingReason(m, { ...timeValues(t), activity3h: this.activity(36), btcMove12h: move, btcMove12hAbs: move == null ? null : Math.abs(move), wakeIndex: this.wake ? this.wake.at(t) : null }, t);
    return why ? { state: 'rest', text: 'Resting', why } : { state: 'on', text: 'Active' };
  }
  limits(m, roundId, mode = 'paper') {
    if (!m.risk.dailyStopUsd && !m.risk.maxBuysPerDay) return null;
    const d = this.today(roundId, m.id, mode), stop = this.stopFor(m, mode);
    if (stop && m.risk.restHours > 0) {
      const r = this.rest(m, roundId, mode, stop);
      if (r.until) return `Daily stop: −${stop} $ reached at ${hhmm(r.hit)} – resting ${m.risk.restHours} h until ${hhmm(r.until)}`;
    } else if (stop && d.pnl <= -stop + 1e-9) return `Daily stop: ${d.pnl.toFixed(2)} $ today (limit −${stop} $)`;
    if (m.risk.maxBuysPerDay && d.n >= m.risk.maxBuysPerDay) return `Max ${m.risk.maxBuysPerDay} buys today reached`;
    return null;
  }

  // Max buys per round (risk.maxBuysPerRound): how many coins the model may buy in one 5-minute round. Counts the
  // round's recorded buys of the model in this mode plus orders still in flight, so buys placed in the same second on
  // several coins cannot pass the cap together. The first coins to give a signal get the slots.
  roundBuys(id, roundId, mode, expiry) {
    const n = mode === 'live'
      ? this.store.one("SELECT COUNT(*) n FROM trades WHERE profile=? AND mode='live' AND expiry=?", id, expiry).n
      : this.store.one("SELECT COUNT(*) n FROM trades WHERE round_id=? AND profile=? AND mode='paper' AND expiry=?", roundId, id, expiry).n;
    return n + ((this.inflight ||= new Map()).get(id + ':' + mode + ':' + expiry) || 0);
  }
  roundCap(m, roundId, mode, expiry) {
    const cap = m.risk.maxBuysPerRound; if (!cap) return null;
    return this.roundBuys(m.id, roundId, mode, expiry) >= cap ? `Max ${cap} buy${cap > 1 ? 's' : ''} this round reached` : null;
  }

  // ------------------------------------------------------------------ loop
  tick() {
    const t = now(), start = Math.floor(t / 300) * 300, round = this.getRound();
    for (const s of Object.values(this.st)) {
      if (s.mode === 'off') { s.live = null; s.reason = 'Stopped'; s.profiles = {}; continue; }
      if (!s.spec || s.spec.start !== start) {
        if (s.spec && s.spec.start !== start) { s.spec = null; s.live = null; s.profiles = {}; }
        if (!s.loading && Date.now() - s.lastSpecTry > 2000) this.loadSpec(s, start);
        s.reason = s.specErr ? `Market: ${s.specErr}` : 'Loading market…';
        continue;
      }
      if (!s.spec.priceToBeat && t > start + 8 && Date.now() - s.lastPtbTry > (t < start + 120 ? 2000 : 6000)) this.refreshPriceToBeat(s);
      if (s.spec.priceToBeat && this.ownPrice(s.asset)) this.estimator.opening(s.asset, start, s.spec.priceToBeat);
      const d = this.snapshot(s, t);
      s.live = d;
      if (s.bps && d.k) addPoint(s.bps, s.spec.start, t, d.k, d.cl);
      if (this.tape && d.remaining >= 0) this.tape.add(s, d, t);
      if (Math.floor(t) !== s.histT && (d.midUp != null || d.pUp != null)) {
        s.histT = Math.floor(t); (s.hist ||= []).push([s.histT, d.midUp ?? null, d.pUp ?? null]);
        if (s.hist.length > 1900) s.hist.splice(0, s.hist.length - 1800);
      }
      if (d.wait) { s.reason = d.wait; s.profiles = {}; this.trackDecision(s, d, null, round); continue; }
      this.recordShadow(s, d, round);
      s.profiles = {};
      if (s.mode === 'live' && !this.live.armed) { this.live.noteSwitchedOff?.(s.asset); this.setMode(s.asset, 'paper'); this.log('warn', '5m', s.asset, `${s.asset.toUpperCase()}: Live was switched off – back to paper`); }
      const f = this.frame(s, d);
      const peers = {}, src = frameSource(s.frames, f, coin => coin in peers ? peers[coin] : (peers[coin] = this.peerSource(s, coin, f.t)));
      const liveIds = s.mode === 'live' ? this.live.liveProfiles() : [];
      const trades = s.mode === 'paper' || s.mode === 'live';
      for (const m of this.models.enabled()) {
        const mode = liveIds.includes(m.id) ? 'live' : 'paper';
        if (mode === 'paper' && this.paperOff(m.id)) continue;   // unticked under Paper → Models on Paper
        const key = s.spec.condition + ':' + m.id + ':' + mode;
        let ev = evaluate(m, f, { rate: s.spec.rate, tick: s.spec.tick || 0.01 }, src, (s.mem[key] ||= {}));
        if (ev.go && mode === 'live') ev = { ...ev, stake: this.live.stakeFor(m.id) };
        if (m.order.carrySeconds) ev = carry((s.chain ||= {}), key, ev);
        ev = this.confirm(s, key, ev, t, m.order.confirmSeconds || 0);
        if (round && trades && this.store.hasTrade(round.id, s.spec.condition, m.id, mode)) { s.profiles[m.id] = { ...ev, go: false, wait: mode === 'live' ? 'Bought live this round' : 'Bought this round', mode }; continue; }
        if (trades && ev.go && round) {
          const block = this.limits(m, round.id, mode) || this.roundCap(m, round.id, mode, s.spec.expiry); if (block) { s.profiles[m.id] = { ...ev, go: false, wait: block, mode }; continue; }
          if (mode === 'live') { const lb = this.live.canTrade(ev.stake, m.id); if (lb) { s.profiles[m.id] = { ...ev, go: false, wait: lb, mode }; continue; } }
          else { const cash = this.store.paperCash(round.id, m.id); if (cash < (ev.stake || 0)) { s.profiles[m.id] = { ...ev, go: false, wait: `Not enough paper cash ($${cash.toFixed(2)} left)`, mode }; continue; } }
        }
        s.profiles[m.id] = { ...ev, mode };
        this.trackDecision(s, d, { m, ev, mode }, round);
        const maxAttempts = mode === 'live' ? 1 : this.cfg.maxAttempts;   // never retry a real order
        if (ev.go && trades && round && !s.busy.has(key) && (s.attempts[key] || 0) < maxAttempts) this.enter(s, m, ev, d, round, key, mode);
      }
      if (round && trades) this.checkExits(s, d, round);
      const fk = Object.keys(s.profiles)[0], first = fk ? s.profiles[fk] : null;
      s.reason = first ? ((this.models.get(fk)?.locked ? publicWait(first.wait, first.phase) : first.wait) || 'Buy signal') : (s.mode === 'watch' ? 'Watching' : 'No model switched on');
    }
  }

  // Models the user unticked under Paper → Models on Paper: they trade nothing on paper (Live is ticked separately).
  paperOff(id) { return (this.cfg.paperOff || []).includes(id); }

  // Remember the last reason a model waited inside its window and record one decision per market when it has passed.
  trackDecision(s, d, item, round) {
    if (s.mode !== 'paper' && s.mode !== 'live') return;
    s.lastWait ||= {}; s.decided ||= {};
    const liveIds = s.mode === 'live' ? this.live.liveProfiles() : [];
    const list = item ? [item.m] : this.models.enabled().filter(m => liveIds.includes(m.id) || !this.paperOff(m.id));
    for (const m of list) {
      if (s.decided[m.id] === s.spec.slug) continue;
      const wait = item ? item.ev?.wait : d.wait, w = m.window;
      if (d.remaining <= w.from && d.remaining >= w.to && wait) s.lastWait[m.id] = { slug: s.spec.slug, reason: wait };
      if (d.remaining < w.to) {
        s.decided[m.id] = s.spec.slug;
        let last = s.lastWait[m.id]?.slug === s.spec.slug ? s.lastWait[m.id].reason : wait;
        if (m.locked) last = publicWait(last) || 'No signal';
        if (!this.store.hasTrade(round?.id, s.spec.condition, m.id, item?.mode || 'paper'))
          this.store.decide({ slug: s.spec.slug, profile: m.id, asset: s.asset, start: s.spec.start, round_id: round?.id ?? null, decision: 'skipped', reason: last || 'No signal' });
      }
    }
  }

  recordShadow(s, d, round) {
    for (const cp of CHECKPOINTS) {
      if (s.shadowDone.has(cp) || d.remaining > cp || d.remaining < cp - 3) continue;
      s.shadowDone.add(cp);
      const bu = d.bookUp, bd = d.bookDown;
      this.store.addShadow({ round_id: round?.id ?? null, slug: s.spec.slug, asset: s.asset, start: s.spec.start, checkpoint: cp, at: now(),
        remaining: d.remaining, k: d.k, k_source: d.kSource, cl: d.cl, s_eff: null, sigma: d.sigma, p_up: d.pUp, mid_up: d.midUp ?? null,
        bid_up: bu.bid, ask_up: bu.ask, bid_down: bd.bid, ask_down: bd.ask, mom_z: d.momZ, mom_bps: d.momBps, rate: s.spec.rate });
    }
  }

  // Early exit (a model's Exit setting, paper only): on every tick while the round has between exit.from and exit.to
  // seconds left, an open paper buy of the model is sold into the bids the first moment our side's best bid is at or
  // below exit.maxBid - the buy is heading for a loss. At most one sale and 3 tries per market. Live buys are never sold.
  checkExits(s, d, round) {
    if (d.remaining == null) return;
    for (const m of this.models.enabled()) {
      const x = m.exit; if (m.locked || !x?.on || d.remaining > x.from || d.remaining < x.to) continue;
      const st = ((s.exitState ||= {})[m.id] ||= { slug: null, tries: 0, busy: false });
      if (st.slug !== s.spec.slug) Object.assign(st, { slug: s.spec.slug, tries: 0, busy: false, done: false });
      if (st.done || st.busy || st.tries >= 3) continue;
      const t = this.store.one("SELECT id, side, token, shares, cost FROM trades WHERE round_id=? AND condition=? AND profile=? AND mode='paper' AND settled_at IS NULL AND sold_shares IS NULL", round.id, s.spec.condition, m.id);
      if (!t) continue;
      const bid = (t.side === 'Up' ? d.bookUp : d.bookDown)?.bid;
      if (bid == null || bid > x.maxBid + 1e-9) continue;
      st.busy = true; st.tries++;
      this.sell(s, m, t, bid, d.remaining).then(ok => { st.busy = false; if (ok) st.done = true; });
    }
  }
  async sell(s, m, t, bid, remaining) {
    const slug = s.spec.slug;
    try {
      const f = await pm.paperSell({ token: t.token, shares: t.shares, rate: s.spec.rate, participation: m.exit.share, latencyMs: this.cfg.latencyMs });
      if (!f.ok) { this.log('warn', '5m', s.asset, `${m.name}: exit at ${fmt(remaining)} left – could not sell (${f.reason}) ${slug}`); return false; }
      this.store.sellTrade(t.id, f.shares, f.proceeds, now());
      this.log('trade', '5m', s.asset, `${m.name}: SOLD ${t.side} ${f.shares} of ${t.shares} shares @ ${f.avg.toFixed(3)} ($${f.proceeds.toFixed(2)}, bought for $${t.cost.toFixed(2)}) at ${fmt(remaining)} left – best bid ${bid.toFixed(2)} ≤ ${m.exit.maxBid} ${slug}`);
      return true;
    } catch (e) { this.log('error', '5m', s.asset, `${m.name}: error while selling – ${errText(e)}`); return false; }
  }

  async enter(s, m, ev, d, round, key, mode = 'paper') {
    s.busy.add(key); s.attempts[key] = (s.attempts[key] || 0) + 1;
    const fk = m.id + ':' + mode + ':' + s.spec.expiry, fl = (this.inflight ||= new Map()); fl.set(fk, (fl.get(fk) || 0) + 1);   // counts toward maxBuysPerRound until it ends
    const spec = s.spec, token = ev.side === 'Up' ? spec.up : spec.down, label = (mode === 'live' ? 'LIVE ' : '') + m.name;
    try {
      const f = mode === 'live'
        ? await this.live.buy({ token, limit: ev.limit, stake: ev.stake, rate: spec.rate, minSize: spec.minSize, deadline: now() + 3, label: `${s.asset.toUpperCase()} ${ev.side} ${spec.slug}`, profile: m.id })
        : await pm.paperFill({ token, limit: ev.limit, stakeUsd: ev.stake, rate: spec.rate, minSize: spec.minSize,
            participation: m.order.fillShare, minCost: Math.min(m.order.minSpend, ev.stake * 0.98), latencyMs: this.cfg.latencyMs });
      if (!f.ok) {
        // Axhorizon (locked) models: the reason must not show the model's limit (e.g. "best 0.66 > limit 0.65").
        const why = m.locked && /limit|price moved|\d\.\d/i.test(f.reason || '') && !f.uncertain ? 'the price moved past the model\'s limit' : f.reason;
        this.store.addMiss({ round_id: round.id, mode, bot: '5m', asset: s.asset, profile: m.id, slug: spec.slug, at: now(), reason: why, details: m.locked ? { side: ev.side } : { side: ev.side, limit: ev.limit } });
        this.log(f.uncertain ? 'error' : 'warn', '5m', s.asset, `${label}: missed buy ${ev.side} – ${why}`);
        return;
      }
      if (this.store.hasTrade(round.id, spec.condition, m.id, mode)) return;
      this.store.addTrade({ round_id: round.id, mode, order_id: f.orderId ?? null, bot: '5m', asset: s.asset, profile: m.id, slug: spec.slug, condition: spec.condition,
        question: spec.question, side: ev.side, token, opened_at: now(), expiry: spec.expiry, decision_ask: ev.ask, avg_price: f.avg,
        shares: f.shares, cost: f.cost, fees: f.fees ?? null, p_model: ev.values?.modelProb ?? null, p_market: ev.values?.marketProb ?? null, edge: ev.edge ?? null, remaining: d.remaining,
        details: { k: d.k, kSource: d.kSource, cl: d.cl, clSource: d.estimate ? 'own' : 'chainlink', sigma: d.sigma, momBps: d.momBps, fills: f.fills, limit: ev.limit, values: ev.values, model: m.name, status: f.status ?? null } });
      this.store.decide({ slug: spec.slug, profile: m.id, asset: s.asset, start: spec.start, round_id: round.id, decision: 'bought', side: ev.side, reason: null });
      this.log('trade', '5m', s.asset, `${label}: bought ${ev.side} ${f.shares} shares @ ${f.avg.toFixed(3)} ($${f.cost.toFixed(2)}), ${fmt(d.remaining)} left`);
    } catch (e) {
      this.log('error', '5m', s.asset, `${label}: error while buying – ${errText(e)}`);
    } finally { s.busy.delete(key); const left = (fl.get(fk) || 1) - 1; if (left > 0) fl.set(fk, left); else fl.delete(fk); }
  }

  // Data for the big live chart: Chainlink price (1 s) for the chosen range, the price to beat
  // of the current round, the round's Up-chance history (market and model) and this coin's buys.
  // The newest price only, for drawing the chart several times a second (/api/price). With the desk's own price the TWAP is
  // carried on within the second: the newest price comes in and the one 60 s back goes out.
  head(asset) {
    const s = this.st[asset]; if (!s) return { error: 'Unknown coin' };
    const t = now(), ser = this.chainlink.series[asset], l = ser.last(), start = s.spec?.start ?? Math.floor(t / 300) * 300;
    const o = { asset, now: t, start, k: s.live?.k ?? s.spec?.priceToBeat ?? s.ownOpening ?? null, t: null, tw: null, spot: null };
    if (!l || t - l.t > 15) return o;
    const m = ser.mean(l.t - TWAP_SEC, l.t); o.t = l.t; o.spot = l.p; o.tw = m && m.n >= TWAP_SEC - 10 ? m.mean : null;
    if (o.tw != null && this.ownPrice(asset)) { const f = Math.min(1, Math.max(0, t - l.t)), old = ser.at(l.t - TWAP_SEC + 1); o.t = l.t + f; if (old) o.tw += f * (l.p - old.p) / TWAP_SEC; }
    return o;
  }
  chart(asset, range, roundId) {
    const s = this.st[asset]; if (!s) return { error: 'Unknown coin' };
    const t = now(), start = s.spec?.start ?? Math.floor(t / 300) * 300;
    const from = range === 'round' ? start - 60 : t - Number(range || 900);
    // price = own 60 s TWAP (what the market settles on and what Polymarket shows); spot = raw Chainlink ticks.
    const ser = this.chainlink.series[asset], spot = [], price = [];
    let j = ser.t.length - 1; while (j > 0 && ser.t[j - 1] >= from - TWAP_SEC) j--;
    let sum = 0, lo = j;
    for (let i = j; i < ser.t.length; i++) {
      sum += ser.p[i];
      while (ser.t[lo] <= ser.t[i] - TWAP_SEC) sum -= ser.p[lo++];
      if (ser.t[i] < from) continue;
      spot.push([ser.t[i], ser.p[i]]);
      if (i - lo + 1 >= TWAP_SEC - 10) price.push([ser.t[i], sum / (i - lo + 1)]);
    }
    const prob = (s.hist || []).filter(h => h[0] >= from);
    const trades = roundId == null ? [] : this.store.q(
      "SELECT opened_at t, side, profile, avg_price price, won FROM trades WHERE asset=? AND bot='5m' AND (mode='live' OR round_id=?) AND opened_at>=? ORDER BY opened_at",
      asset, roundId, from);
    const k = s.live?.k ?? s.spec?.priceToBeat ?? s.ownOpening ?? null;
    // Previous round's price to beat (official if known, else our own opening).
    const pm = this.store.q("SELECT price_to_beat, own_opening FROM markets WHERE asset=? AND kind='5m' AND start=?", asset, start - 300)[0];
    const lastK = pm ? (pm.price_to_beat ?? pm.own_opening ?? null) : null;
    return { asset, now: t, from, to: range === 'round' ? start + 300 : t, start, expiry: start + 300, k, lastK, price, spot, prob, trades,
      windows: Object.fromEntries(this.models.enabled().filter(m => !m.locked).map(m => [m.id, [m.window.from, m.window.to]])) };
  }

  view() {
    return Object.values(this.st).map(s => {
      const d = s.live || {};
      return { asset: s.asset, mode: s.mode, reason: s.reason, slug: s.spec?.slug ?? null, start: s.spec?.start ?? null, expiry: s.spec?.expiry ?? null,
        remaining: d.remaining ?? null, k: d.k ?? null, kSource: d.kSource ?? null, cl: d.cl ?? null, tw: d.tw ?? null, 
        sigma: d.sigma ?? null, pUp: d.pUp ?? null, midUp: d.midUp ?? null, momZ: d.momZ ?? null, momBps: d.momBps ?? null,
        askUp: d.bookUp?.ask ?? null, askDown: d.bookDown?.ask ?? null, bidUp: d.bookUp?.bid ?? null, bidDown: d.bookDown?.bid ?? null,
        profiles: Object.fromEntries(Object.entries(s.profiles).map(([k, v]) => [k, this.models.get(k)?.locked
          ? { side: v.go || /^Bought/.test(v.wait || '') ? v.side ?? null : null, edge: null, p: v.values?.marketProb ?? null, go: !!v.go, wait: publicWait(v.wait, v.phase), stake: v.stake ?? null, values: null, mode: v.mode ?? null, locked: true,
              checks: v.checks ? v.checks.filter(c => !c.group).map(c => ({ ok: c.ok })) : Array.from({ length: this.checkCount(k) }, () => ({ ok: null })) }
          : { side: v.side ?? null, edge: v.edge ?? null, p: v.values?.marketProb ?? null, go: !!v.go, wait: v.wait ?? null, stake: v.stake ?? null, values: v.values ?? null, mode: v.mode ?? null, checks: v.checks || null }])) };
    });
  }
}

const fmt = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

const hhmm = t => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Stockholm', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(t * 1000));

