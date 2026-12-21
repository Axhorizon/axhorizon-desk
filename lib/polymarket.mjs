// Read-only Polymarket access: market metadata, order books, resolution, and
// a conservative simulated (paper) taker fill. There is no order-signing code.
import { GAMMA, CLOB, getJson, arr, num, sleep, feePerShare, HttpError } from './util.mjs';

export function normBook(b) {
  const lv = xs => xs.map(x => [Number(x.price), Number(x.size)]).filter(([p, s]) => p > 0 && p < 1 && s > 0);
  const bids = lv(b.bids || []).sort((a, c) => c[0] - a[0]);
  const asks = lv(b.asks || []).sort((a, c) => a[0] - c[0]);
  return {
    token: String(b.asset_id), bids, asks, ts: Number(b.timestamp) / 1000,
    tick: Number(b.tick_size) || 0.01, minSize: Number(b.min_order_size) || 5,
    bid: bids[0]?.[0] ?? null, ask: asks[0]?.[0] ?? null, fetched: Date.now() / 1000,
  };
}

export async function books(tokens) {
  const out = {};
  for (let i = 0; i < tokens.length; i += 100) {
    const part = tokens.slice(i, i + 100);
    const data = await getJson(CLOB, '/books', { method: 'POST', body: part.map(t => ({ token_id: t })) });
    for (const b of data) out[String(b.asset_id)] = normBook(b);
  }
  return out;
}

export async function book(token) {
  return normBook(await getJson(CLOB, `/book?token_id=${encodeURIComponent(token)}`));
}

// fresh: Polymarket's cache serves an answer for up to 5 minutes, so an opening price published 20–30 s into the round
// would stay hidden behind the copy from the round's start. A unique address always gets the current answer.
export async function event(slug, fresh = false) {
  try { return await getJson(GAMMA, `/events/slug/${encodeURIComponent(slug)}${fresh ? '?_=' + Date.now() : ''}`); }
  catch (e) { if (e instanceof HttpError && e.status === 404) return null; throw e; }
}

export async function marketBySlug(slug) {
  try { return await getJson(GAMMA, `/markets/slug/${encodeURIComponent(slug)}`); }
  catch (e) { if (e instanceof HttpError && e.status === 404) return null; throw e; }
}

/** Validate and extract a five-minute Up/Down market. Throws on anything unexpected. */
export function fiveMinSpec(ev, asset, start) {
  const slug = `${asset}-updown-5m-${start}`;
  if (!ev || ev.slug !== slug || (ev.markets || []).length !== 1) throw new Error('Market missing or ambiguous');
  const m = ev.markets[0], cm = m.cryptoMarketConfig || {};
  if (cm.asset !== asset || cm.duration !== '5m' || cm.twapEnabled !== true || cm.twapLookbackSeconds !== 60)
    throw new Error('TWAP configuration changed – not trading');
  const outcomes = arr(m.outcomes), ids = arr(m.clobTokenIds).map(String);
  if (outcomes[0] !== 'Up' || outcomes[1] !== 'Down' || ids.length !== 2) throw new Error('Unexpected outcomes');
  const fee = m.feeSchedule || {};
  if (m.feesEnabled && (fee.exponent !== 1 || fee.takerOnly !== true)) throw new Error('Unknown fee model');
  return {
    asset, slug, start, expiry: start + 300, condition: m.conditionId, question: m.question,
    up: ids[0], down: ids[1], rate: m.feesEnabled ? num(fee.rate) : 0,
    tick: Number(m.orderPriceMinTickSize) || 0.01, minSize: Number(m.orderMinSize) || 5,
    accepting: m.acceptingOrders === true && m.closed !== true,
    priceToBeat: ev.eventMetadata?.priceToBeat ?? null,
  };
}

/** One-hot official resolution, or null while unresolved. */
export function resolution(m) {
  if (!m || m.closed !== true) return null;
  const prices = arr(m.outcomePrices || '[]').map(Number), labels = arr(m.outcomes || '[]');
  const i = prices.findIndex(p => p === 1);
  if (i < 0 || prices.filter(p => p === 0).length !== prices.length - 1) return null;
  return labels[i];
}

/**
 * Simulated taker order. Waits `latencyMs` (our reaction + network), re-reads the
 * book and fills only at or below `limit`, taking at most `participation` of
 * each visible level. Returns null-ish miss reasons instead of pretending.
 */
export async function paperFill({ token, limit, stakeUsd, rate, minSize, participation = 0.5, latencyMs = 800, minCost = 0 }) {
  await sleep(latencyMs);
  const b = await book(token);
  let shares = 0, cost = 0, fees = 0; const fills = [];
  for (const [p, size] of b.asks) {
    if (p > limit + 1e-9) break;
    const unit = p + feePerShare(rate, p);
    const qty = Math.floor(Math.min(size * participation, (stakeUsd - cost) / unit) * 100) / 100;
    if (qty <= 0) break;
    shares += qty; cost += qty * unit; fees += qty * feePerShare(rate, p); fills.push([p, qty]);
    if (stakeUsd - cost < 0.01) break;
  }
  if (shares < minSize || cost < minCost) {
    return { ok: false, reason: b.ask == null ? 'Empty order book at fill' : `Price moved (best ${b.ask.toFixed(2)} > limit ${limit.toFixed(2)}) or too little size`, bestAsk: b.ask };
  }
  return { ok: true, shares: Math.round(shares * 100) / 100, cost, fees, avg: fills.reduce((s, [p, q]) => s + p * q, 0) / shares, fills, bestAsk: b.ask };
}

/**
 * Simulated early sale (a model's exit, paper only): waits `latencyMs`, re-reads the book and sells into the bids,
 * taking at most `participation` of each level, fee per share deducted. Unsold shares stay and settle as usual.
 */
export async function paperSell({ token, shares, rate, participation = 0.5, latencyMs = 800 }) {
  await sleep(latencyMs);
  const b = await book(token);
  let sold = 0, proceeds = 0, fees = 0; const fills = [];
  for (const [p, size] of b.bids) {
    const qty = Math.floor(Math.min(size * participation, shares - sold) * 100) / 100;
    if (qty <= 0) continue;
    sold += qty; proceeds += qty * (p - feePerShare(rate, p)); fees += qty * feePerShare(rate, p); fills.push([p, qty]);
    if (shares - sold < 0.01) break;
  }
  if (sold <= 0) return { ok: false, reason: b.bid == null ? 'No bids' : 'Too little size on the bids', bestBid: b.bid };
  return { ok: true, shares: Math.round(sold * 100) / 100, proceeds, fees, avg: fills.reduce((s, [p, q]) => s + p * q, 0) / sold, fills, bestBid: b.bid };
}
