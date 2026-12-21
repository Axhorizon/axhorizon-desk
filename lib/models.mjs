// User models: each model is a set of rules the user builds in the app (Models tab) – which side to buy,
// when in the round, which conditions must hold and how to order. Saved in data/models.json. The same
// evaluate() runs live (paper and Live) and in the backtest, so a backtest trades exactly like the desk would.
//
// A condition compares an expression with a number or with another expression:
//   [NOT]  [|]  A  [− + × ÷  B]  [|]   ≥ ≤ > <   number   or   C + number      [held N s]
// where A, B and C are terms: a signal, on this coin or on any other coin, read now, N seconds ago, as the
// change over N seconds, or as the lowest / highest / average over N seconds (inside the current round).
// All conditions of a model must hold; each "any of" group adds a set where at least one must hold.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { feePerShare } from './util.mjs';
import { ASSETS } from './feeds.mjs';
export { ASSETS };

// Which side a model buys. Every signal below is measured for that side (a positive move = in our favour).
export const SIDES = {
  favourite: 'Market favourite (the side priced above 50 %)',
  spot: 'Spot side (where Chainlink spot is vs the price to beat)',
  binance: 'Binance momentum (direction of the last 60 s on Binance)',
  model: 'Desk model (the side the fair-value model favours)',
};

// Signal catalogue: key → label, unit, group, short help. Values are computed per tick for the chosen side.
export const SIGNALS = {
  secondsLeft:   { g: 'Time', label: 'Seconds left', unit: 's', help: 'Time left in the 5-minute round.' },
  hourUtc:       { g: 'Time', label: 'Hour of day (UTC)', unit: 'h', help: 'UTC time as hours, 13.5 = 13:30. Lets a model trade only part of the day.' },
  weekday:       { g: 'Time', label: 'Weekday (UTC)', unit: '', help: '1 = Monday … 7 = Sunday, UTC.' },
  hourLocal:     { g: 'Time', label: 'Hour of day (your time zone)', unit: 'h', help: 'The time in the time zone you set in Settings (UTC ± hours) as hours, 15.5 = 15:30. There is no automatic summer time: change the setting yourself when the clocks change.' },
  usTradingDay:  { g: 'Time', label: 'US stock market open today', unit: '', help: '1 on days the New York Stock Exchange trades (New York date), 0 on weekends and NYSE holidays (New Year, Martin Luther King Day, Presidents Day, Good Friday, Memorial Day, Juneteenth, Independence Day, Labor Day, Thanksgiving, Christmas). ≥ 1 = only US trading days.' },

  price:         { g: 'Price & book', label: 'Price incl. fee', unit: '', help: 'Best ask on our side plus the taker fee per share (what one share costs).' },
  ask:           { g: 'Price & book', label: 'Best ask', unit: '', help: 'Best ask on our side, without the fee.' },
  otherAsk:      { g: 'Price & book', label: 'Best ask, other side', unit: '', help: 'Best ask on the opposite side.' },
  askSum:        { g: 'Price & book', label: 'Both asks added', unit: '', help: 'Best ask Up plus best ask Down: what buying both sides costs (above 1 = the book\'s margin).' },
  marketProb:    { g: 'Price & book', label: 'Market chance', unit: '', help: 'Our side\'s mid price as a chance (0–1).' },
  spreadCents:   { g: 'Price & book', label: 'Spread', unit: 'c', help: 'Best ask minus best bid on our side, in cents.' },
  depthUsd:      { g: 'Price & book', label: 'Ask depth', unit: '$', help: 'Dollars offered on our side (top 5 ask levels) up to the model\'s max price.' },
  bestAskUsd:    { g: 'Price & book', label: 'Size at best ask', unit: '$', help: 'Dollars offered at the best ask on our side.' },
  bidDepthUsd:   { g: 'Price & book', label: 'Bid depth', unit: '$', help: 'Dollars bid on our side (top 5 bid levels).' },
  buyerShare:    { g: 'Price & book', label: 'Buyers on our side', unit: '%', help: 'Share of resting bids (top 5 levels) on our side vs the other side.' },
  bookPressure:  { g: 'Price & book', label: 'Book pressure', unit: '%', help: 'Bids as a share of bids + asks on our side (top 5 levels, in dollars). Above 50 = more buyers than sellers.' },

  spotSigma:     { g: 'Spot & price to beat', label: 'Spot vs price to beat (σ)', unit: 'σ', help: 'How many expected moves spot is past the price to beat on our side: ln(spot/open) / (σ·√seconds left). Negative = on the wrong side.' },
  spotBps:       { g: 'Spot & price to beat', label: 'Spot vs price to beat (bps)', unit: 'bps', help: 'Distance from the price to beat in basis points (0.01 %), positive on our side. Its change over N s is the spot move.' },
  spotMove10s:   { g: 'Spot & price to beat', label: 'Spot move last 10 s', unit: 'bps', help: 'Chainlink spot change over the last 10 s, positive in our direction.' },
  volatility:    { g: 'Spot & price to beat', label: 'Volatility', unit: 'bps/√s', help: 'Recent Chainlink volatility per √second, in bps.' },
  lastRoundMove: { g: 'Spot & price to beat', label: 'Last round\'s move', unit: 'bps', help: 'How far the previous round moved, opening to opening, positive in our direction.' },

  binanceMove:   { g: 'Binance', label: 'Binance move', unit: 'bps', help: 'Binance price change over the move window (Settings, default 60 s), positive in our direction.' },
  binanceSigma:  { g: 'Binance', label: 'Binance move (σ)', unit: 'σ', help: 'The same move in expected moves.' },
  binanceBps:    { g: 'Binance', label: 'Binance vs price to beat', unit: 'bps', help: 'Binance price against the price to beat, in bps, positive on our side.' },
  binanceGap:    { g: 'Binance', label: 'Binance vs Chainlink', unit: 'bps', help: 'Binance price minus Chainlink spot, in bps, positive in our direction. Binance often moves first.' },

  modelProb:     { g: 'Model', label: 'Model chance', unit: '', help: 'The desk\'s fair-value chance for our side (0–1).' },
  edge:          { g: 'Model', label: 'Edge', unit: '', help: 'Model chance minus price incl. fee.' },
  modelVsMarket: { g: 'Model', label: 'Model vs market', unit: '', help: 'Model chance minus market chance.' },

  btcMove12h:    { g: 'Market', label: 'BTC move last 12 h', unit: '%', help: 'How much Bitcoin has moved over the last 12 hours (official 5-minute openings), up = positive. The same for every coin.' },
  btcMove12hAbs: { g: 'Market', label: 'BTC move last 12 h, either way', unit: '%', help: 'The size of that move whichever way it went – e.g. ≥ 2 to trade only when the market moves strongly.' },
  wakeIndex:     { g: 'Market', label: 'Market wake-up, last hour', unit: '', help: 'How suddenly the market woke up in the last full hour compared with its last 24 h: volatility, volume, number of trades, range and the biggest 1-minute jump on Binance (all seven coins) against fixed reference levels, minus the taker-buy share. 0 ≈ an ordinary hour, above 0.5 = a busy, sudden hour, below 0 = calm. One value per UTC hour, from bars that closed before the hour began. The same for every coin.' },
  peersSplit:    { g: 'Other coins', label: 'Other coins split', unit: 'coins', help: 'How divided the other six coins have been this round: every second from 10 s into the round, how many of them sit on the minority side of their price to beat (1 bps dead band), averaged. 0 = all agree, 3 = a 3–3 split. The same for both sides.' },
  activity3h:    { g: 'Market', label: 'Market activity, last 3 h', unit: 'bps', help: 'How busy the market has been: the average size of every coin\'s 5-minute moves over the last 3 hours (official openings), in bps. The same for every coin. Low = a calm market, high = a busy, choppy one.' },
};
export const OPS = ['>=', '<=', '>', '<'];
// How a term reads its signal over time. Look-backs stay inside the current round (at most 300 s).
export const FNS = { now: 'now', ago: 'N s ago', change: 'change over N s', min: 'lowest over N s', max: 'highest over N s', avg: 'average over N s' };
export const MATH = { '': 'nothing', '-': 'minus', '+': 'plus', '*': 'times', '/': 'divided by' };
export const COINS = ['self', ...ASSETS];
// spanSeconds: the lowest / highest / average terms of one model may cover at most this many seconds in total
// (e.g. 4 × 300 s or 20 × 60 s), so a heavy model cannot slow the engine for every other model.
export const LIMITS = { conditions: 30, groups: 6, perGroup: 12, lookback: 300, hold: 120, spanSeconds: 1200 };

const r2 = x => Math.round(x * 100) / 100;
const fmtT = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;
export const fmtNum = (v, unit = '') => v == null || !Number.isFinite(v) ? '–' : unit === '$' ? '$' + v.toFixed(0) : (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2)) + (unit && unit !== '' ? ' ' + unit : '');

// ------------------------------------------------------------------ conditions
export const term = (signal, extra = {}) => ({ signal, coin: 'self', fn: 'now', secs: 0, ...extra });
export const cond = (signal, op, value, extra = {}) => ({ a: term(signal), math: '', b: null, abs: false, op, vs: null, value, not: false, hold: 0, ...extra });

export function blankModel(n = 1) {
  return {
    id: 'm' + Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36), name: `My model ${n}`, color: ['#5b9cff', '#c084fc', '#22d3ee', '#34d399', '#f472b6', '#f5a524', '#f87171'][(n - 1) % 7],
    enabled: true, side: 'favourite', window: { from: 240, to: 180 },
    conditions: [cond('marketProb', '>=', 0.55), cond('price', '<=', 0.65), cond('spreadCents', '<=', 2)], anyOf: [],
    order: { stake: 5, extraCents: 1, maxPrice: 0.7, fillShare: 0.25, minSpend: 5, confirmSeconds: 1 },
    risk: { dailyStopUsd: 0, maxBuysPerDay: 0, restHours: 0, maxBuysPerRound: 0 },
  };
}

const num = (v, lo, hi, what) => { const x = Number(v); if (!Number.isFinite(x) || x < lo || x > hi) throw new Error(`${what} must be between ${lo} and ${hi}`); return x; };
function normTerm(t, what) {
  if (!t || !SIGNALS[t.signal]) throw new Error(`${what}: unknown signal`);
  const coin = t.coin && t.coin !== 'self' ? String(t.coin).toLowerCase() : 'self';
  if (!COINS.includes(coin)) throw new Error(`${what}: unknown coin`);
  const fn = FNS[t.fn] ? t.fn : 'now';
  const secs = fn === 'now' ? 0 : Math.round(num(t.secs, 1, LIMITS.lookback, `${what}: seconds`));
  return { signal: t.signal, coin, fn, secs };
}
// Accepts the old one-line form { signal, op, value } as well as the full form.
export function normCond(c, what) {
  if (!c) throw new Error(`${what}: empty`);
  if (c.signal && !c.a) c = { a: { signal: c.signal }, op: c.op, value: c.value, not: c.not, abs: c.abs, hold: c.hold };
  if (!OPS.includes(c.op)) throw new Error(`${what}: unknown comparison`);
  const math = MATH[c.math] != null && c.math ? c.math : '';
  return {
    a: normTerm(c.a, what), math, b: math ? normTerm(c.b, what + ' (second term)') : null, abs: !!c.abs,
    op: c.op, vs: c.vs && c.vs.signal ? normTerm(c.vs, what + ' (compared signal)') : null,
    value: c.vs ? num(c.value ?? 0, -1e9, 1e9, `${what}: offset`) : (c.value == null || c.value === '' ? (() => { throw new Error(`${what}: enter a number`); })() : num(c.value, -1e9, 1e9, `${what}: value`)), not: !!c.not, hold: num(c.hold ?? 0, 0, LIMITS.hold, `${what}: held for`),
  };
}

// Clean and check a model from the UI; throws with a readable message.
export function validate(m) {
  const name = String(m.name || '').trim().slice(0, 40); if (!name) throw new Error('Give the model a name');
  if (!SIDES[m.side]) throw new Error('Unknown side');
  const from = num(m.window?.from, 1, 299, 'Window start'), to = num(m.window?.to, 0, 298, 'Window end');
  if (to >= from) throw new Error('The window must start before it ends (seconds left: start > end)');
  if ((m.conditions || []).length > LIMITS.conditions) throw new Error(`At most ${LIMITS.conditions} conditions`);
  const conditions = (m.conditions || []).map((c, i) => normCond(c, `Condition ${i + 1}`));
  const groups = (m.anyOf || []).filter(g => Array.isArray(g) && g.length);
  if (groups.length > LIMITS.groups) throw new Error(`At most ${LIMITS.groups} any-of groups`);
  const anyOf = groups.map((g, gi) => { if (g.length > LIMITS.perGroup) throw new Error(`Group ${gi + 1}: at most ${LIMITS.perGroup} conditions`); return g.map((c, i) => normCond(c, `Group ${gi + 1}, condition ${i + 1}`)); });
  let span = 0; for (const c of [...conditions, ...anyOf.flat()]) for (const t of [c.a, c.b, c.vs]) if (t && ['min', 'max', 'avg'].includes(t.fn)) span += t.secs;
  if (span > LIMITS.spanSeconds) throw new Error(`Lowest / highest / average terms cover ${span} s in total – at most ${LIMITS.spanSeconds} s per model`);
  const o = m.order || {}, r = m.risk || {}, x = m.exit || {};
  const maxPrice = num(o.maxPrice ?? 0.99, 0.02, 0.99, 'Max price');
  // Highest limit (optional): the order's limit may go up to this, above the max price; the max price still caps the
  // ask a signal accepts and the ask depth. Empty or 0 = the max price (as before).
  const maxLimit = o.maxLimit == null || o.maxLimit === '' || +o.maxLimit === 0 || +o.maxLimit <= maxPrice + 1e-9 ? null : num(o.maxLimit, maxPrice, 0.99, 'Highest limit');
  return {
    id: String(m.id || blankModel().id).slice(0, 40), name, color: /^#[0-9a-f]{6}$/i.test(m.color) ? m.color : '#5b9cff', enabled: m.enabled !== false,
    side: m.side, window: { from, to }, conditions, anyOf,
    order: { stake: num(o.stake, 1, 10000, 'Stake'), extraCents: num(o.extraCents ?? 0, 0, 20, 'Extra cents'), maxPrice, maxLimit,
      fillShare: num(o.fillShare ?? 0.25, 0.01, 1, 'Fill share'), minSpend: num(o.minSpend ?? 5, 0, 10000, 'Minimum spend'), confirmSeconds: num(o.confirmSeconds ?? 1, 0, 30, 'Confirmation'),
      carrySeconds: num(o.carrySeconds ?? 0, 0, 60, 'Follow-on') },
    risk: { dailyStopUsd: num(r.dailyStopUsd ?? 0, 0, 100000, 'Daily stop'), maxBuysPerDay: Math.round(num(r.maxBuysPerDay ?? 0, 0, 10000, 'Max buys per day')),
      restHours: num(r.restHours ?? 0, 0, 72, 'Rest after the stop'),   // 0 = rest until midnight
      maxBuysPerRound: Math.round(num(r.maxBuysPerRound ?? 0, 0, 7, 'Max buys per round')) },   // 0 = off; coins bought in one 5-minute round
    // Early exit (paper and backtest): while the round has between exit.from and exit.to seconds left, an open buy is sold
    // into the bids the first moment our side's best bid is at or below maxBid (checked on every tick, any time after the
    // buy) – the buy is heading for a loss. share = part of each bid level taken. Off unless on is set.
    exit: exitOf(x),
  };
}

function exitOf(x) {
  const on = !!x.on, from = Math.round(num(x.from ?? 299, 1, 299, 'Exit: from seconds left')), to = Math.round(num(x.to ?? 5, 1, 298, 'Exit: until seconds left'));
  if (on && to >= from) throw new Error('Exit: the sell window must start before it ends (seconds left: from > until)');
  return { on, from, to, maxBid: num(x.maxBid ?? 0.2, 0.01, 0.99, 'Exit: best bid at or below'), share: num(x.share ?? 0.5, 0.01, 1, 'Exit: share of each bid level') };
}

// The highest price a model's order may pay (its highest limit, else its max price) – for the Live minimum stake.
export const payCap = m => Math.max(m?.order?.maxPrice || 0.99, m?.order?.maxLimit || 0);

// The longest look-back a model uses (seconds), so the backtest reads enough of each round.
export function lookback(m) {
  let s = 0; const see = t => { if (t) s = Math.max(s, t.secs || 0); };
  for (const c of [...m.conditions, ...(m.anyOf || []).flat()]) { see(c.a); see(c.b); see(c.vs); s = Math.max(s, c.hold || 0); }
  // peersSplit reads the whole round from 10 s in, so the backtest must load it from the start.
  if ([...m.conditions, ...(m.anyOf || []).flat()].some(c => [c.a, c.b, c.vs].some(t => t?.signal === 'peersSplit'))) s = Math.max(s, 300);
  return s;
}

// Readable text of a term / condition, e.g. "SOL Spot vs price to beat (bps) · change 30 s".
const FN_SHORT = { ago: s => `${s} s ago`, change: s => `change ${s} s`, min: s => `low ${s} s`, max: s => `high ${s} s`, avg: s => `avg ${s} s` };
export const termText = t => (t.coin && t.coin !== 'self' ? t.coin.toUpperCase() + ' ' : '') + (SIGNALS[t.signal]?.label || t.signal) + (t.fn && t.fn !== 'now' ? ' · ' + FN_SHORT[t.fn](t.secs) : '');
const OPS_TXT = { '>=': '≥', '<=': '≤', '>': '>', '<': '<' }, MATH_TXT = { '-': '−', '+': '+', '*': '×', '/': '÷' };
export function exprText(c) { const e = termText(c.a) + (c.math ? ` ${MATH_TXT[c.math]} ${termText(c.b)}` : ''); return c.abs ? `|${e}|` : e; }
export function rhsText(c) { return c.vs ? termText(c.vs) + (c.value ? ` ${c.value < 0 ? '−' : '+'} ${Math.abs(c.value)}` : '') : String(c.value); }
const TXT = new WeakMap();
export function condText(c) { let x = TXT.get(c); if (x == null) TXT.set(c, x = `${c.not ? 'NOT ' : ''}${exprText(c)} ${OPS_TXT[c.op]} ${rhsText(c)}${c.hold ? ` · held ${c.hold} s` : ''}`); return x; }
const unitOf = c => !c.math || c.math === '-' || c.math === '+' ? SIGNALS[c.a.signal]?.unit ?? '' : '';

// ------------------------------------------------------------------ values
// Market activity: the average size (bps) of every coin's official 5-minute moves over the `rounds` rounds before the
// round that starts at S (36 = 3 h). getK(asset, start) gives a round's opening (price to beat, or the desk's own
// opening) or null. A move is opening → next opening, and only moves whose both openings lie before S count: the move
// into S would need round S's own opening, which is not there yet when round S starts (live computes the value then,
// once per round). So 36 rounds give at most 35 moves per coin, and the opening at S never changes the value, whether
// live computes it at the round start, after a restart mid-round or on a recompute. Live and the backtest still match only
// as far as they see the same earlier openings: a late opening, or the desk's own opening later replaced by the
// official one, can still make them differ. Needs 60 % of rounds × coins moves, else null. Live and the backtest share it.
export function marketActivity(getK, assets, S, rounds = 36) {
  let sum = 0, n = 0;
  for (let i = 2; i <= rounds; i++) for (const a of assets) {   // i = 1 (opening at S) is never used, see above
    const p = getK(a, S - 300 * i), q = getK(a, S - 300 * (i - 1));
    if (p && q) { sum += Math.abs(q / p - 1) * 1e4; n++; }
  }
  return n >= rounds * assets.length * 0.6 ? sum / n : null;
}

// Signal values for one side of one frame. d = engine snapshot (same shape live and in the backtest).
export function signalValues(d, side, rate, maxPrice = 0.99) {
  const o = side === 'Up' ? 1 : -1, our = side === 'Up' ? d.bookUp : d.bookDown, opp = side === 'Up' ? d.bookDown : d.bookUp;
  const ask = our?.ask ?? null, bid = our?.bid ?? null, rem = d.remaining;
  const top = l => (l || []).slice(0, 5).reduce((a, x) => a + x[1], 0), usd = l => (l || []).slice(0, 5).reduce((a, [p, q]) => a + p * q, 0);
  const v = { secondsLeft: rem };
  v.price = ask != null ? ask + feePerShare(rate, ask) : null;
  v.ask = ask;
  v.otherAsk = opp?.ask ?? null;
  v.askSum = ask != null && opp?.ask != null ? ask + opp.ask : null;
  v.marketProb = d.midUp != null ? (o > 0 ? d.midUp : 1 - d.midUp) : null;
  v.spreadCents = ask != null && bid != null ? (ask - bid) * 100 : null;
  v.spotSigma = d.cl && d.k && d.sigma && rem > 0 ? o * Math.log(d.cl / d.k) / (d.sigma * Math.sqrt(rem)) : null;
  v.spotBps = d.cl && d.k ? o * (d.cl / d.k - 1) * 1e4 : null;
  v.volatility = d.sigma ? d.sigma * 1e4 : null;
  v.binanceMove = d.momBps != null ? o * d.momBps : null;
  v.binanceSigma = d.momZ != null ? o * d.momZ : null;
  v.binanceBps = d.bin && d.k ? o * (d.bin / d.k - 1) * 1e4 : null;
  v.binanceGap = d.bin && d.cl ? o * (d.bin / d.cl - 1) * 1e4 : null;
  const past = d.cl10 !== undefined ? d.cl10 : d.clAgo ? d.clAgo(10) : null; v.spotMove10s = past && d.cl ? o * (d.cl / past - 1) * 1e4 : null;
  const a = top(our?.bids), b = top(opp?.bids); v.buyerShare = a + b > 0 ? 100 * a / (a + b) : null;
  const bu = usd(our?.bids), au = usd(our?.asks); v.bookPressure = bu + au > 0 ? 100 * bu / (bu + au) : null;
  v.bidDepthUsd = our?.bids ? bu : null;
  v.bestAskUsd = our?.asks?.[0] ? our.asks[0][0] * our.asks[0][1] : null;
  v.modelProb = d.pUp != null ? (o > 0 ? d.pUp : 1 - d.pUp) : null;
  v.edge = v.modelProb != null && v.price != null ? v.modelProb - v.price : null;
  v.modelVsMarket = v.modelProb != null && v.marketProb != null ? v.modelProb - v.marketProb : null;
  v.depthUsd = (our?.asks || []).slice(0, 5).filter(([p]) => p <= maxPrice + 1e-9).reduce((s, [p, q]) => s + p * q, 0);
  v.lastRoundMove = d.prevK && d.k ? o * (d.k / d.prevK - 1) * 1e4 : null;
  v.btcMove12h = d.btcMove12h ?? null; v.btcMove12hAbs = d.btcMove12h != null ? Math.abs(d.btcMove12h) : null;
  v.activity3h = d.activity3h ?? null;
  v.wakeIndex = d.wakeIndex ?? null;
  v.peersSplit = d.peersSplit ?? null;
  Object.assign(v, timeValues(d.t));
  return v;
}
// Values are computed once per frame, side and order setting.
const MEMO = new WeakMap();
function valuesFor(f, side, rate, maxPrice) {
  let m = MEMO.get(f); if (!m) MEMO.set(f, m = {});
  const k = side + '|' + rate + '|' + maxPrice;
  return m[k] ||= signalValues(f, side, rate, maxPrice);
}

// A frame source: { now, at(secAgo), span(secs) } plus peer(coin) for the frame's own coin. Live and the
// backtest build these from the frames of the current round; a plain snapshot (tests) has no history.
export function frameSource(frames, now, peer = null) {
  // frames: time-ordered list of this round's frames for one coin (the newest may be `now` itself).
  const idx = t => { let lo = 0, hi = frames.length - 1, best = -1; while (lo <= hi) { const k = (lo + hi) >> 1; if (frames[k].t <= t + 1e-9) { best = k; lo = k + 1; } else hi = k - 1; } return best; };
  return {
    now,
    at(sec) { const want = now.t - sec, i = idx(want); return i >= 0 && want - frames[i].t <= 2 ? frames[i] : null; },
    span(sec) {
      const from = now.t - sec, i0 = idx(from);
      if (i0 < 0 || from - frames[i0].t > 2) return null;          // the round does not reach back that far yet
      const out = []; for (let i = i0; i < frames.length && frames[i].t <= now.t + 1e-9; i++) out.push(frames[i]);
      if (out[out.length - 1] !== now) out.push(now);
      return out;
    },
    peer,
  };
}

function termValue(t, src, side, rate, maxPrice) {
  if (t.fn !== 'now') { const key = t.coin + '|' + t.signal + '|' + t.fn + '|' + t.secs + '|' + side + '|' + rate + '|' + maxPrice, memo = (src.memo ||= new Map());
    if (memo.has(key)) return memo.get(key); const v = termCalc(t, src, side, rate, maxPrice); memo.set(key, v); return v; }
  return termCalc(t, src, side, rate, maxPrice);
}
function termCalc(t, src, side, rate, maxPrice) {
  const s = t.coin === 'self' ? src : src.peer?.(t.coin); if (!s?.now) return null;
  const val = f => f ? valuesFor(f, side, rate, maxPrice)[t.signal] ?? null : null;
  if (t.fn === 'now') return val(s.now);
  if (t.fn === 'ago') return val(s.at?.(t.secs));
  if (t.fn === 'change') { const a = val(s.now), b = val(s.at?.(t.secs)); return a == null || b == null ? null : a - b; }
  const list = s.span?.(t.secs); if (!list) return null;
  let n = 0, sum = 0, lo = Infinity, hi = -Infinity;
  for (const f of list) { const x = val(f); if (x == null) continue; n++; sum += x; if (x < lo) lo = x; if (x > hi) hi = x; }
  if (!n) return null;
  return t.fn === 'min' ? lo : t.fn === 'max' ? hi : sum / n;
}
function exprValue(c, src, side, rate, maxPrice) {
  const a = termValue(c.a, src, side, rate, maxPrice); if (a == null) return null;
  let x = a;
  if (c.math) {
    const b = termValue(c.b, src, side, rate, maxPrice); if (b == null) return null;
    x = c.math === '-' ? a - b : c.math === '+' ? a + b : c.math === '*' ? a * b : Math.abs(b) < 1e-12 ? null : a / b;
    if (x == null) return null;
  }
  return c.abs ? Math.abs(x) : x;
}
const cmp = (x, op, y) => op === '>=' ? x >= y - 1e-9 : op === '<=' ? x <= y + 1e-9 : op === '>' ? x > y : x < y;

// One condition: value, what it needs, whether it holds (incl. its own hold time), and a short status.
function check(c, key, src, side, rate, maxPrice, t, mem) {
  const x = exprValue(c, src, side, rate, maxPrice);
  const y = c.vs ? (() => { const v = termValue(c.vs, src, side, rate, maxPrice); return v == null ? null : v + c.value; })() : c.value;
  let raw = x == null || y == null ? null : cmp(x, c.op, y);
  if (raw != null && c.not) raw = !raw;
  let ok = raw, holding = null;
  if (c.hold > 0 && mem) {
    if (raw) { const since = (mem.since[key] ??= t); holding = Math.max(0, c.hold - (t - since)); ok = holding <= 1e-9; }
    else delete mem.since[key];
  }
  return { key, c, value: x, need: y, ok: ok === true, raw, holding };
}
function waitFor(r) {
  const txt = condText(r.c);
  if (r.value == null || r.need == null) return `${txt}: no data yet`;
  if (r.raw && r.holding != null) return `${txt}: holding, ${Math.ceil(r.holding)} s to go`;
  return `${txt} – now ${fmtNum(r.value, unitOf(r.c))}`;
}

function pickSide(model, d) {
  if (model.side === 'favourite') return d.midUp == null ? null : d.midUp > 0.5 ? 'Up' : d.midUp < 0.5 ? 'Down' : null;
  if (model.side === 'spot') return d.cl && d.k ? (d.cl > d.k ? 'Up' : d.cl < d.k ? 'Down' : null) : null;
  if (model.side === 'binance') return d.momBps ? (d.momBps > 0 ? 'Up' : 'Down') : null;
  if (model.side === 'model') return d.pUp == null ? null : d.pUp > 0.5 ? 'Up' : d.pUp < 0.5 ? 'Down' : null;
  return null;
}

// One decision: { go, side, ask, limit, stake, wait, values, checks }. `src` (optional) is the frame source for
// look-backs and other coins; `mem` (optional, per market and model) keeps the hold timers of the conditions.
export function evaluate(model, d, { rate = 0.07, tick = 0.01, lite = false } = {}, src = null, mem = null) {
  const w = model.window, t = d.t ?? 0;
  // Hold timers count only time that was observed: they restart after a gap of more than 2 s, after any tick that
  // returned early (outside the window, no side, no ask), on a side change and when the model was edited.
  const reset = () => { if (mem) mem.since = {}; };
  if (mem) { if (mem.model !== model || (mem.lastT != null && t - mem.lastT > 2)) { mem.model = model; mem.since = {}; } mem.lastT = t; }
  if (d.remaining > w.from) { reset(); return { wait: `Waiting for ${fmtT(w.from)} left`, phase: 'before' }; }
  if (d.remaining < w.to - (model.order.carrySeconds || 0)) { reset(); return { wait: 'Window closed', phase: 'after' }; }
  const side = pickSide(model, d);
  if (!side) { reset(); return { wait: 'No side yet (' + model.side + ')' }; }
  const book = side === 'Up' ? d.bookUp : d.bookDown;
  if (!book || book.ask == null) { reset(); return { side, wait: 'No ask on ' + side }; }
  if (mem && mem.side !== side) { mem.side = side; mem.since = {}; }
  const S = src || { now: d, at: d.at, span: d.span, peer: d.peer }, mp = model.order.maxPrice;
  const values = valuesFor(d, side, rate, mp);
  const r = { side, ask: book.ask, values, edge: values.edge };
  const checks = model.conditions.map((c, i) => check(c, 'c' + i, S, side, rate, mp, t, mem));
  const groups = (model.anyOf || []).map((g, gi) => { const items = g.map((c, i) => check(c, `g${gi}.${i}`, S, side, rate, mp, t, mem)); return { gi, items, ok: items.some(x => x.ok) }; });
  if (!lite) r.checks = [...checks.map(x => ({ text: condText(x.c), value: x.value, unit: unitOf(x.c), ok: x.value == null ? null : x.ok, holding: x.holding })),
    ...groups.flatMap(g => [{ text: `Any of group ${g.gi + 1}`, group: true, ok: g.ok }, ...g.items.map(x => ({ text: condText(x.c), value: x.value, unit: unitOf(x.c), ok: x.value == null ? null : x.ok, holding: x.holding, sub: true }))])];
  const bad = checks.find(x => !x.ok);
  if (bad) return { ...r, wait: waitFor(bad) };
  const bg = groups.find(g => !g.ok);
  if (bg) return { ...r, wait: `Any of group ${bg.gi + 1}: none holds yet` };
  if (book.ask > mp + 1e-9) return { ...r, wait: `Ask ${book.ask.toFixed(2)} above max ${mp}` };
  const limit = Math.min(model.order.maxLimit || mp, r2(book.ask + model.order.extraCents / 100));
  // On the tick grid and written exactly (0.94, not 0.9400000000000001): Polymarket refuses a price off the grid.
  const ticks = Math.round(Math.max(limit, book.ask) / tick), dec = Math.max(0, Math.min(6, Math.round(-Math.log10(tick))));
  return { ...r, go: true, limit: +(ticks * tick).toFixed(dec), stake: model.order.stake, late: d.remaining < w.to };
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

// Stop with a rest. The count starts at 0 at midnight (Stockholm) and again when a rest ends. The stop hits the
// moment a settled result takes the count to −stop or below; the model then rests restHours from that moment, even
// if later results pull the count back up. trades: [{ opened_at, settled_at, pnl }] (settled only); only buys
// opened after the count started count. Returns { until, hit } while resting at time t, else { sum } (the count now).
export function restState(trades, stop, restHours, t, dayStart = stockholmDayStart) {
  const list = trades.filter(y => y.settled_at != null && y.settled_at <= t).sort((a, b) => a.settled_at - b.settled_at);
  let resume = 0, segment = null, sum = 0;
  for (const y of list) {
    const from = Math.max(dayStart(y.settled_at), resume);
    if (from !== segment) { segment = from; sum = 0; }
    if (y.opened_at < from) continue;
    sum += y.pnl;
    if (sum <= -stop + 1e-9) {
      resume = y.settled_at + restHours * 3600;
      if (resume > t) return { until: resume, hit: y.settled_at };
      segment = null; sum = 0;
    }
  }
  return { sum: segment === Math.max(dayStart(t), resume) ? sum : 0 };
}

// Market-wide signals: the same for every coin at one moment. A model whose rules on these do not hold is resting,
// whatever the coins do. kind: what the reason says.
export const MARKET_WIDE = { hourUtc: 'hours', weekday: 'hours', hourLocal: 'hours', usTradingDay: 'hours', activity3h: 'market', btcMove12h: 'market', btcMove12hAbs: 'market', wakeIndex: 'market' };

// The time signals at unix time t: UTC hour and weekday, the hour in the user's time zone (Settings: UTC ± hours,
// set with setUtcOffset) and whether the New York Stock Exchange trades that New York day. The NYSE day is cached per
// hour (the backtest calls this a lot).
let UTC_OFFSET = 0;
export function setUtcOffset(h) { const x = Number(h); UTC_OFFSET = Number.isFinite(x) ? x : 0; }
const NY_DATE = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric' });
const HOUR_CACHE = new Map();
export function timeValues(t) {
  if (t == null) return { hourUtc: null, weekday: null, hourLocal: null, usTradingDay: null };
  const dt = new Date(t * 1000), key = Math.floor(t / 3600), min = dt.getUTCMinutes() / 60;
  let h = HOUR_CACHE.get(key);
  if (!h) {
    const p = Object.fromEntries(NY_DATE.formatToParts(dt).map(x => [x.type, x.value]));
    h = { us: nyseOpenDay(+p.year, +p.month, +p.day) ? 1 : 0 };
    if (HOUR_CACHE.size > 5000) HOUR_CACHE.clear(); HOUR_CACHE.set(key, h);
  }
  const hourUtc = dt.getUTCHours() + min;
  return { hourUtc, weekday: ((dt.getUTCDay() + 6) % 7) + 1, hourLocal: (((hourUtc + UTC_OFFSET) % 24) + 24) % 24, usTradingDay: h.us };
}
// NYSE full-day holidays by rule (special closures, e.g. national days of mourning, cannot be known in advance).
// A Saturday holiday closes the Friday before, a Sunday one the Monday after – except New Year's Day on a Saturday,
// which closes nothing (the exchange stays open on 31 December).
function easter(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  return [Math.floor((h + l - 7 * m + 114) / 31), ((h + l - 7 * m + 114) % 31) + 1];
}
const dow = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();          // 0 = Sunday
const nthWeekday = (y, m, wd, n) => { const first = dow(y, m, 1); return 1 + ((wd - first + 7) % 7) + 7 * (n - 1); };
const lastWeekday = (y, m, wd) => { const last = new Date(Date.UTC(y, m, 0)).getUTCDate(); return last - ((dow(y, m, last) - wd + 7) % 7); };
export function nyseHolidays(y) {
  const out = new Set(), add = (m, d) => out.add(m * 100 + d);
  const fixed = (m, d, satToFri = true) => { const w = dow(y, m, d); if (w === 6) { if (satToFri) { const x = new Date(Date.UTC(y, m - 1, d - 1)); add(x.getUTCMonth() + 1, x.getUTCDate()); } } else if (w === 0) add(m, d + 1); else add(m, d); };
  fixed(1, 1, false); fixed(6, 19); fixed(7, 4); fixed(12, 25);
  add(1, nthWeekday(y, 1, 1, 3)); add(2, nthWeekday(y, 2, 1, 3)); add(5, lastWeekday(y, 5, 1)); add(9, nthWeekday(y, 9, 1, 1)); add(11, nthWeekday(y, 11, 4, 4));
  const [em, ed] = easter(y), gf = new Date(Date.UTC(y, em - 1, ed - 2)); add(gf.getUTCMonth() + 1, gf.getUTCDate());
  return out;
}
const HOLI = new Map();
export function nyseOpenDay(y, m, d) {
  const w = dow(y, m, d); if (w === 0 || w === 6) return false;
  if (!HOLI.has(y)) HOLI.set(y, nyseHolidays(y));
  return !HOLI.get(y).has(m * 100 + d);
}
// US stock market hours (with the pre-market), Monday–Friday 08:00–16:00 New York time.
const NEW_YORK = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', hourCycle: 'h23' });
export function usMarketHours(t) {
  const p = Object.fromEntries(NEW_YORK.formatToParts(new Date(t * 1000)).map(x => [x.type, x.value]));
  return !['Sat', 'Sun'].includes(p.weekday) && +p.hour >= 8 && +p.hour < 16;
}
// Why a model is resting at time t, from its market-wide rules alone (rules on a coin's own prices are left out):
// 'US market hours' / 'outside its hours' for time-of-day rules, 'unstable market' / 'quiet market' for market rules,
// or null when none of them holds the model back. vals: the market-wide signal values now (signalValues names).
export function restingReason(m, vals, t) {
  const wide = x => !!x && !!MARKET_WIDE[x.signal] && (x.fn || 'now') === 'now';
  const only = c => wide(c.a) && (!c.math || wide(c.b)) && (!c.vs || wide(c.vs));
  const val = x => vals[x.signal] ?? null;
  const holds = c => {
    let x = val(c.a); if (x == null) return null;
    if (c.math) { const b = val(c.b); if (b == null) return null; x = c.math === '-' ? x - b : c.math === '+' ? x + b : c.math === '*' ? x * b : Math.abs(b) < 1e-12 ? null : x / b; if (x == null) return null; }
    if (c.abs) x = Math.abs(x);
    const y = c.vs ? (val(c.vs) == null ? null : val(c.vs) + c.value) : c.value; if (y == null) return null;
    const r = cmp(x, c.op, y); return c.not ? !r : r;
  };
  const why = list => {
    const c = list.find(x => MARKET_WIDE[x.a.signal] === 'market');
    if (!c && list.some(x => x.a.signal === 'usTradingDay')) return 'US market closed today';
    if (!c) return usMarketHours(t) ? 'US market hours' : 'outside its hours';
    return (c.op === '<=' || c.op === '<') !== c.not ? 'unstable market' : 'quiet market';
  };
  const failed = (m.conditions || []).filter(c => only(c) && holds(c) === false);
  if (failed.length) return why(failed);
  for (const g of m.anyOf || []) if (g.length && g.every(only) && g.every(c => holds(c) === false)) return why(g);
  return null;
}

// Start of the Stockholm day (00:00 local, DST-aware) that contains unix time t.
// Stockholm midnights fall on whole UTC hours, so the answer is the same for every t in one UTC hour: kept per hour
// (the backtest asks this for every buy against every earlier buy).
const STOCKHOLM = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Stockholm', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const dayStarts = new Map();
export function stockholmDayStart(t) {
  const h = Math.floor(t / 3600); let v = dayStarts.get(h);
  if (v === undefined) {
    const t0 = h * 3600, parts = STOCKHOLM.formatToParts(new Date(t0 * 1000)), g = k => Number(parts.find(p => p.type === k).value);
    v = t0 - (g('hour') * 3600 + g('minute') * 60 + g('second'));
    if (dayStarts.size > 20000) dayStarts.clear();
    dayStarts.set(h, v);
  }
  return v;
}

// What a locked (Axhorizon member) model may show: never its rules, thresholds, window or timings – only
// whether it waits, which of its checks hold right now (unnamed) and when it buys.
export function publicWait(wait, phase) {
  const w = String(wait || '');
  if (phase === 'before' || phase === 'after' || /^Waiting for \d|Window closed|Entry window closed/.test(w)) return 'Waiting for a signal';
  if (/^Confirming|Price rose during confirmation/.test(w)) return 'Confirming signal';
  if (/^Bought/.test(w)) return w;
  if (/^Daily stop/.test(w)) return 'Daily stop reached';
  if (/^Max \d+ buys/.test(w)) return 'Max buys today reached';
  if (/^Not enough paper cash|^Live|limit|Not switched on|switched off|paused/i.test(w)) return w;
  return w ? 'Waiting for a signal' : null;
}

// ------------------------------------------------------------------ storage
export class ModelBook {
  constructor(path, { log } = {}) {
    this.path = path; this.log = log; mkdirSync(dirname(path), { recursive: true });
    const raw = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).models || [] : [];
    // Saved models are checked and brought to the current form at load (models from older versions keep working).
    this.bad = [];   // models this version cannot read are kept in models.json untouched
    this.list = raw.map(m => { try { return validate(m); } catch (e) { this.bad.push(m); this.log?.('warn', 'system', null, `Model "${m?.name}" could not be loaded: ${e.message}`); return null; } }).filter(Boolean);
    if (!existsSync(path)) { this.list = [validate({ ...blankModel(1), name: 'Example: cheap favourite' })]; this.save(); }
  }
  // Members' models (Axhorizon strategies) come from the member service after sign-in and live only in memory:
  // never written to models.json, never shown as rules, never backtested here. Sign-out or a restart removes them.
  // A model this version cannot read (e.g. a newer signal) is left out on its own – the others still load.
  setRemote(list = []) {
    const out = [];
    for (const m of list) {
      try { out.push({ ...validate({ ...m, id: 'ax_' + String(m.id || '').replace(/[^\w-]/g, '').slice(0, 30) }), locked: true, source: 'axhorizon' }); }
      catch (e) { this.log?.('warn', 'system', null, `An Axhorizon model could not be loaded by this version (${e.message}) – update the Desk.`); }
    }
    this.remote = out;
  }
  all() { return [...this.list, ...(this.remote || [])]; }
  save() { writeFileSync(this.path, JSON.stringify({ models: [...this.list, ...(this.bad || [])] }, null, 2)); }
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
