// User models: each model is a set of rules the user builds in the app (Models tab) – which side to buy,
// when in the round, which signals must hold and how to order. Saved in data/models.json. The same
// evaluate() runs live (paper) and in the backtest, so a backtest trades exactly like the desk would.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { feePerShare } from './util.mjs';

// Which side a model buys. Every signal below is measured for that side (a positive move = in our favour).
export const SIDES = {
  favourite: 'Market favourite (the side priced above 50 %)',
  spot: 'Spot side (where Chainlink spot is vs the price to beat)',
  binance: 'Binance momentum (direction of the last 60 s on Binance)',
  model: 'Desk model (the side the fair-value model favours)',
};

// Signal catalogue: key → label, unit, short help. Values are computed per tick for the chosen side.
export const SIGNALS = {
  secondsLeft:   { label: 'Seconds left', unit: 's', help: 'Time left in the 5-minute round.' },
  price:         { label: 'Price incl. fee', unit: '', help: 'Best ask on our side plus the taker fee per share (what one share costs).' },
  ask:           { label: 'Best ask', unit: '', help: 'Best ask on our side, without the fee.' },
  marketProb:    { label: 'Market chance', unit: '', help: 'Our side\'s mid price as a chance (0–1).' },
  spreadCents:   { label: 'Spread', unit: 'c', help: 'Best ask minus best bid on our side, in cents.' },
  spotSigma:     { label: 'Spot vs price to beat (σ)', unit: 'σ', help: 'How many expected moves spot is past the price to beat on our side: ln(spot/open) / (σ·√seconds left). Negative = on the wrong side.' },
  spotBps:       { label: 'Spot vs price to beat (bps)', unit: 'bps', help: 'Distance from the price to beat in basis points (0.01 %), positive on our side.' },
  volatility:    { label: 'Volatility', unit: 'bps/√s', help: 'Recent Chainlink volatility per √second, in bps.' },
  binanceMove:   { label: 'Binance move', unit: 'bps', help: 'Binance price change over the move window (Settings, default 60 s), positive in our direction.' },
  binanceSigma:  { label: 'Binance move (σ)', unit: 'σ', help: 'The same move in expected moves.' },
  spotMove10s:   { label: 'Spot move last 10 s', unit: 'bps', help: 'Chainlink spot change over the last 10 s, positive in our direction.' },
  buyerShare:    { label: 'Buyers on our side', unit: '%', help: 'Share of resting bids (top 5 levels) on our side vs the other side.' },
  modelProb:     { label: 'Model chance', unit: '', help: 'The desk\'s fair-value chance for our side (0–1).' },
  edge:          { label: 'Edge', unit: '', help: 'Model chance minus price incl. fee.' },
  depthUsd:      { label: 'Ask depth', unit: '$', help: 'Dollars offered on our side (top 5 ask levels) up to the model\'s max price.' },
  btcMove12h:    { label: 'BTC move last 12 h', unit: '%', help: 'How much Bitcoin has moved over the last 12 hours (official 5-minute openings), up = positive. The same for every coin.' },
  btcMove12hAbs: { label: 'BTC move last 12 h, either way', unit: '%', help: 'The size of that move whichever way it went – e.g. ≥ 2 to trade only when the market moves strongly.' },
};
export const OPS = ['>=', '<=', '>', '<'];

const r2 = x => Math.round(x * 100) / 100;
const fmtV = (k, v) => v == null ? '–' : (SIGNALS[k]?.unit === '' ? v.toFixed(2) : SIGNALS[k]?.unit === '$' ? '$' + v.toFixed(0) : v.toFixed(1) + (SIGNALS[k]?.unit ? ' ' + SIGNALS[k].unit : ''));
const fmtT = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

export function blankModel(n = 1) {
  return {
    id: 'm' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), name: `My model ${n}`, color: ['#5b9cff', '#c084fc', '#22d3ee', '#34d399', '#f472b6', '#f5a524', '#f87171'][(n - 1) % 7],
    enabled: true, side: 'favourite', window: { from: 240, to: 180 },
    conditions: [{ signal: 'marketProb', op: '>=', value: 0.55 }, { signal: 'price', op: '<=', value: 0.65 }, { signal: 'spreadCents', op: '<=', value: 2 }],
    order: { stake: 5, extraCents: 1, maxPrice: 0.7, fillShare: 0.25, minSpend: 5, confirmSeconds: 1 },
    risk: { dailyStopUsd: 0, maxBuysPerDay: 0 },
  };
}

// Clean and check a model from the UI; throws with a readable message.
export function validate(m) {
  const num = (v, lo, hi, what) => { const x = Number(v); if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`${what} must be between ${lo} and ${hi}`); return x; };
  const name = String(m.name || '').trim().slice(0, 40); if (!name) throw new Error('Give the model a name');
  if (!SIDES[m.side]) throw new Error('Unknown side');
  const from = num(m.window?.from, 1, 299, 'Window start'), to = num(m.window?.to, 0, 298, 'Window end');
  if (to >= from) throw new Error('The window must start before it ends (seconds left: start > end)');
  const conditions = (m.conditions || []).slice(0, 20).map((c, i) => {
    if (!SIGNALS[c.signal]) throw new Error(`Condition ${i + 1}: unknown signal`);
    if (!OPS.includes(c.op)) throw new Error(`Condition ${i + 1}: unknown comparison`);
    return { signal: c.signal, op: c.op, value: num(c.value, -1e6, 1e6, `Condition ${i + 1} value`) };
  });
  const o = m.order || {}, r = m.risk || {};
  return {
    id: String(m.id || blankModel().id).slice(0, 40), name, color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#5b9cff', enabled: m.enabled !== false,
    side: m.side, window: { from, to }, conditions,
    order: { stake: num(o.stake, 1, 10000, 'Stake'), extraCents: num(o.extraCents ?? 0, 0, 20, 'Extra cents'), maxPrice: num(o.maxPrice ?? 0.99, 0.02, 0.99, 'Max price'),
      fillShare: num(o.fillShare ?? 0.25, 0.01, 1, 'Fill share'), minSpend: num(o.minSpend ?? 5, 0, 10000, 'Minimum spend'), confirmSeconds: num(o.confirmSeconds ?? 1, 0, 30, 'Confirmation'),
      carrySeconds: num(o.carrySeconds ?? 0, 0, 60, 'Follow-on') },
    risk: { dailyStopUsd: num(r.dailyStopUsd ?? 0, 0, 100000, 'Daily stop'), maxBuysPerDay: Math.round(num(r.maxBuysPerDay ?? 0, 0, 10000, 'Max buys per day')) },
  };
}

// Signal values for one side. d = engine snapshot (same shape live and in the backtest), rate = fee rate.
export function signalValues(d, side, rate, maxPrice = 0.99) {
  const o = side === 'Up' ? 1 : -1, our = side === 'Up' ? d.bookUp : d.bookDown, opp = side === 'Up' ? d.bookDown : d.bookUp;
  const ask = our?.ask ?? null, bid = our?.bid ?? null, rem = d.remaining;
  const top = l => (l || []).slice(0, 5).reduce((a, x) => a + x[1], 0);
  const v = { secondsLeft: rem };
  v.price = ask != null ? ask + feePerShare(rate, ask) : null;
  v.ask = ask;
  v.marketProb = d.midUp != null ? (o > 0 ? d.midUp : 1 - d.midUp) : null;
  v.spreadCents = ask != null && bid != null ? (ask - bid) * 100 : null;
  v.spotSigma = d.cl && d.k && d.sigma && rem > 0 ? o * Math.log(d.cl / d.k) / (d.sigma * Math.sqrt(rem)) : null;
  v.spotBps = d.cl && d.k ? o * (d.cl / d.k - 1) * 1e4 : null;
  v.volatility = d.sigma ? d.sigma * 1e4 : null;
  v.binanceMove = d.momBps != null ? o * d.momBps : null;
  v.binanceSigma = d.momZ != null ? o * d.momZ : null;
  const past = d.clAgo ? d.clAgo(10) : null; v.spotMove10s = past && d.cl ? o * (d.cl / past - 1) * 1e4 : null;
  const a = top(our?.bids), b = top(opp?.bids); v.buyerShare = a + b > 0 ? 100 * a / (a + b) : null;
  v.modelProb = d.pUp != null ? (o > 0 ? d.pUp : 1 - d.pUp) : null;
  v.edge = v.modelProb != null && v.price != null ? v.modelProb - v.price : null;
  v.depthUsd = (our?.asks || []).slice(0, 5).filter(([p]) => p <= maxPrice + 1e-9).reduce((s, [p, q]) => s + p * q, 0);
  v.btcMove12h = d.btcMove12h ?? null; v.btcMove12hAbs = d.btcMove12h != null ? Math.abs(d.btcMove12h) : null;
  return v;
}

function pickSide(model, d) {
  if (model.side === 'favourite') return d.midUp == null ? null : d.midUp > 0.5 ? 'Up' : d.midUp < 0.5 ? 'Down' : null;
  if (model.side === 'spot') return d.cl && d.k ? (d.cl > d.k ? 'Up' : d.cl < d.k ? 'Down' : null) : null;
  if (model.side === 'binance') return d.momBps ? (d.momBps > 0 ? 'Up' : 'Down') : null;
  if (model.side === 'model') return d.pUp == null ? null : d.pUp > 0.5 ? 'Up' : d.pUp < 0.5 ? 'Down' : null;
  return null;
}

// One decision: { go, side, ask, limit, stake, wait, values }.
export function evaluate(model, d, { rate = 0.07, tick = 0.01 } = {}) {
  const w = model.window;
  if (d.remaining > w.from) return { wait: `Waiting for ${fmtT(w.from)} left` };
  if (d.remaining < w.to - (model.order.carrySeconds || 0)) return { wait: 'Window closed' };
  const side = pickSide(model, d);
  if (!side) return { wait: 'No side yet (' + model.side + ')' };
  const book = side === 'Up' ? d.bookUp : d.bookDown;
  if (!book || book.ask == null) return { side, wait: 'No ask on ' + side };
  const values = signalValues(d, side, rate, model.order.maxPrice);
  const r = { side, ask: book.ask, values, edge: values.edge };
  for (const c of model.conditions) {
    const x = values[c.signal];
    if (x == null) return { ...r, wait: `${SIGNALS[c.signal].label}: no data` };
    const ok = c.op === '>=' ? x >= c.value - 1e-9 : c.op === '<=' ? x <= c.value + 1e-9 : c.op === '>' ? x > c.value : x < c.value;
    if (!ok) return { ...r, wait: `${SIGNALS[c.signal].label} ${fmtV(c.signal, x)} (needs ${c.op} ${c.value})` };
  }
  if (book.ask > model.order.maxPrice + 1e-9) return { ...r, wait: `Ask ${book.ask.toFixed(2)} above max ${model.order.maxPrice}` };
  const limit = Math.min(model.order.maxPrice, r2(book.ask + model.order.extraCents / 100));
  return { ...r, go: true, limit: Math.round(Math.max(limit, book.ask) / tick) * tick, stake: model.order.stake, late: d.remaining < w.to };
}

// Follow-on (order.carrySeconds): a signal that began inside the window may keep holding and buy up to carrySeconds
// after the window closes, as long as it holds on every tick without a break and keeps its side. A signal that first
// appears after the window, or flips side there, never buys. `chain` is per market and model.
export function carry(chain, key, ev) {
  if (!ev.go) { delete chain[key]; return ev; }
  if (!ev.late) { chain[key] = ev.side; return ev; }
  if (chain[key] === ev.side) return { ...ev, carried: true };
  delete chain[key];
  return { ...ev, go: false, wait: 'Entry window closed' };
}

// ------------------------------------------------------------------ storage
export class ModelBook {
  constructor(path, { log } = {}) {
    this.path = path; this.log = log; mkdirSync(dirname(path), { recursive: true });
    this.list = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).models || [] : [];
    if (!existsSync(path)) { this.list = [validate({ ...blankModel(1), name: 'Example: cheap favourite' })]; this.save(); }
  }
  // Members' models (Axhorizon strategies) come from the member service after sign-in and live only in memory:
  // never written to models.json, never shown as rules, never backtested here. Sign-out or a restart removes them.
  setRemote(list = []) { this.remote = list.map(m => ({ ...validate({ ...m, id: 'ax_' + String(m.id || '').replace(/[^\w-]/g, '').slice(0, 30) }), locked: true, source: 'axhorizon' })); }
  all() { return [...this.list, ...(this.remote || [])]; }
  save() { writeFileSync(this.path, JSON.stringify({ models: this.list }, null, 2)); }
  get(id) { return this.all().find(m => m.id === id) || null; }
  enabled() { return this.all().filter(m => m.enabled); }
  upsert(raw) {
    const rm = (this.remote || []).find(x => x.id === raw.id);
    if (rm) { rm.enabled = raw.enabled !== false; this.log?.('info', 'system', null, `Axhorizon model "${rm.name}" switched ${rm.enabled ? 'on' : 'off'}.`); return { id: rm.id, name: rm.name, enabled: rm.enabled, locked: true }; }
    const m = validate(raw), i = this.list.findIndex(x => x.id === m.id);
    if (i >= 0) this.list[i] = m; else { if (this.list.length >= 30) throw new Error('At most 30 models'); this.list.push(m); }
    this.save(); this.log?.('info', 'system', null, `Model "${m.name}" ${i >= 0 ? 'saved' : 'added'}.`); return m;
  }
  remove(id) {
    const m = this.get(id); if (!m) throw new Error('Unknown model');
    if (m.locked) throw new Error('Axhorizon models come from your Axhorizon account – switch them off instead');
    this.list = this.list.filter(x => x.id !== id); this.save(); this.log?.('info', 'system', null, `Model "${m.name}" removed (its trades stay in the history).`);
  }
  name(id) { return this.get(id)?.name || id; }
}
