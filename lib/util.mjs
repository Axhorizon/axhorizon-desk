// Small shared helpers: public HTTP with per-host pacing, numbers, time.
export const GAMMA = 'https://gamma-api.polymarket.com';
export const CLOB = 'https://clob.polymarket.com';
export const BINANCE = 'https://api.binance.com';
export const DERIBIT = 'https://www.deribit.com';
export const POLYSITE = 'https://polymarket.com';
const HOSTS = new Set([GAMMA, CLOB, BINANCE, DERIBIT, POLYSITE]);

// Requests per 10 s we allow ourselves, well under the published limits.
const BUDGET = { [GAMMA]: 250, [CLOB]: 400, [BINANCE]: 300, [DERIBIT]: 50, [POLYSITE]: 100 };
const recent = new Map(); // host -> timestamps (ms)
const pausedUntil = new Map();

export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const now = () => Date.now() / 1000;

async function pace(host) {
  for (;;) {
    const t = Date.now();
    const pause = pausedUntil.get(host) || 0;
    if (pause > t) { await sleep(pause - t); continue; }
    const list = (recent.get(host) || []).filter(x => t - x < 10000);
    recent.set(host, list);
    if (list.length < BUDGET[host]) { list.push(t); return; }
    await sleep(10000 - (t - list[0]) + 5);
  }
}

export class HttpError extends Error {
  constructor(status, url) { super(`HTTP ${status}`); this.status = status; this.url = url; }
}

export async function getJson(host, path, { method = 'GET', body, timeoutMs = 7000 } = {}) {
  if (!HOSTS.has(host)) throw new Error('Unexpected host');
  await pace(host);
  const res = await fetch(host + path, {
    method,
    headers: { Accept: 'application/json', 'User-Agent': 'paper-desk/1.0', ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after')) || 5;
    pausedUntil.set(host, Date.now() + wait * 1000);
  }
  if (!res.ok) throw new HttpError(res.status, host + path);
  return res.json();
}

export const arr = x => (typeof x === 'string' ? JSON.parse(x) : x);
export const num = x => { const n = Number(x); if (!Number.isFinite(n)) throw new Error('Invalid number'); return n; };
export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const round = (x, d = 4) => (x == null || !Number.isFinite(x) ? x : Math.round(x * 10 ** d) / 10 ** d);
export const errText = e => (e && e.message) || String(e);

// Polymarket taker fee per share: rate * p * (1 - p).
export const feePerShare = (rate, p) => rate * p * (1 - p);
