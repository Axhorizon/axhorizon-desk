// Live price feeds: Chainlink (via Polymarket PolyBolt, with the price-only API key from the signer process) and
// Binance aggTrades (public). Both reconnect on silence with growing back-off.
import { EventEmitter } from 'node:events';

export const ASSETS = ['btc', 'eth', 'sol', 'xrp', 'doge', 'bnb', 'hype'];
const KEEP_SEC = 1800;

class Series {
  // Time-ordered [t, price]; one point per second (last value wins).
  constructor() { this.t = []; this.p = []; }
  push(t, p) {
    const n = this.t.length;
    if (n && t < this.t[n - 1]) return;
    if (n && t === this.t[n - 1]) { this.p[n - 1] = p; return; }
    this.t.push(t); this.p.push(p);
    if (this.t.length > KEEP_SEC + 200) { const cut = this.t.length - KEEP_SEC; this.t.splice(0, cut); this.p.splice(0, cut); }
  }
  // Fill in missing seconds (points = [[t, price], …] in time order); seconds already there keep their value.
  merge(points) {
    const have = new Set(this.t), add = points.filter(x => !have.has(x[0])); if (!add.length) return 0;
    const all = this.t.map((t, i) => [t, this.p[i]]).concat(add).sort((x, y) => x[0] - y[0]).slice(-KEEP_SEC);
    this.t = all.map(x => x[0]); this.p = all.map(x => x[1]); return add.length;
  }
  last() { const n = this.t.length; return n ? { t: this.t[n - 1], p: this.p[n - 1] } : null; }
  // Last value at or before time t.
  at(t) {
    let lo = 0, hi = this.t.length - 1, best = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (this.t[m] <= t) { best = m; lo = m + 1; } else hi = m - 1; }
    return best < 0 ? null : { t: this.t[best], p: this.p[best] };
  }
  // Mean of points with lo < t <= hi.
  mean(lo, hi) {
    let s = 0, n = 0;
    for (let i = this.t.length - 1; i >= 0 && this.t[i] > lo; i--) if (this.t[i] <= hi) { s += this.p[i]; n++; }
    return n ? { mean: s / n, n } : null;
  }
  // Per-second log volatility over the last `win` seconds (gaps scaled by sqrt(dt)).
  sigma(win, nowT) {
    const r = [];
    for (let i = this.t.length - 1; i > 0 && this.t[i] > nowT - win; i--) {
      const dt = this.t[i] - this.t[i - 1];
      if (dt <= 0 || dt > 30) continue;
      r.push(Math.log(this.p[i] / this.p[i - 1]) / Math.sqrt(dt));
    }
    if (r.length < 60) return null;
    const ss = r.reduce((s, x) => s + x * x, 0);
    return { sigma: Math.sqrt(ss / r.length), n: r.length };
  }
}

// Chainlink prices come from Polymarket's PolyBolt stream (wss://ws-live-v2.polymarket.com/ws; the old RTDS price
// topics were switched off on 30 Nov 2026). It needs Polymarket API credentials: getAuth() returns those of the
// signer process's price-only key ({ apiKey, secret, passphrase, chainlink_api_key? }). Two independent connections
// run side by side and feed the same price series (a tick is keyed by its own timestamp, so duplicates collapse).
// If one stalls or is dropped, the other keeps the prices flowing while the first reconnects.
export const BOLT_URL = 'wss://ws-live-v2.polymarket.com/ws';
export const boltSymbol = a => `${a}usd`;
const KEY_HELP = 'Live → Live control → Wallet and signer → Chainlink API key (create "Data Streams" credentials at app.chain.link and paste the value called Username)';

export class BoltSocket {
  constructor(feed, name, WS = globalThis.WebSocket) {
    Object.assign(this, { feed, name, WS, ws: null, status: 'connecting', lastMsg: 0, opened: 0, reconnects: 0, backoff: 1000, ticks: 0, timer: null, stopped: false });
    this.connect();
  }
  async connect() {
    this.timer = null; if (this.stopped) return;
    this.status = 'connecting'; this.opened = Date.now();
    let auth;
    try { auth = await this.feed.auth(); }
    catch (e) { this.feed.authError = e.message || String(e); this.feed.once('auth ' + this.feed.authError, `Chainlink prices: could not get the Polymarket API key for the price stream (${this.feed.authError}) – retrying every 10 s`); return this.retry('', 10000, true); }
    if (this.stopped) return;
    const ws = new this.WS(BOLT_URL);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      const frame = { op: 'auth', rid: 'a1', auth: { apiKey: auth.apiKey, secret: auth.secret, passphrase: auth.passphrase } };
      if (auth.chainlink_api_key) frame.chainlink_api_key = auth.chainlink_api_key;
      ws.send(JSON.stringify(frame));
    };
    ws.onmessage = e => { if (this.ws === ws) this.onMessage(ws, String(e.data)); };
    ws.onclose = e => { if (this.ws === ws) this.closed(e.code, e.reason); };
    ws.onerror = () => {};
  }
  onMessage(ws, s) {
    let m; try { m = JSON.parse(s); } catch { return; }
    if (m.op === 'authed') {
      this.status = 'open'; this.lastMsg = Date.now(); this.feed.authError = null;
      ws.send(JSON.stringify({ op: 'subscribe', rid: 's1', subscriptions: this.feed.assets.map(a => ({ channel: 'price.crypto', filter: { symbol: boltSymbol(a), provider: 'chainlink' } })) }));
      return;
    }
    if (m.op === 'subscribed') { if (m.provider && m.provider !== 'chainlink') this.feed.once(`served ${m.provider}`, `Chainlink connection ${this.name}: Polymarket serves ${m.provider} instead of Chainlink – those prices are ignored`); return; }
    if (m.op === 'error') return this.onError(m.code);
    if (m.op) return;                                                // pong and other acknowledgements
    if (m.channel !== 'price.crypto' || !m.payload) return;
    const p = m.payload;
    if (p.source && p.source !== 'chainlink') return;                // only Chainlink settles these markets
    const a = String(p.symbol || '').replace(/usd$/, ''), series = this.feed.series[a];
    if (!series) return;
    const pts = Array.isArray(p.data) ? p.data : [p];                // snapshot = the last 2 minutes; live = one point
    let got = 0;
    for (const x of pts) {
      const v = Number(x.full_accuracy_value ?? x.value), t = Number(x.timestamp) / 1000;
      if (!(v > 0) || !Number.isFinite(t)) continue;
      series.push(Math.round(t), v); got++;
    }
    if (!got) return;
    this.feed.realAt[a] = Date.now();                                // real prices: they win over the desk's own (lib/estimate.mjs)
    this.lastMsg = Date.now(); this.ticks += got;
    this.backoff = 1000; this.status = 'live'; this.feed.needsKey = false;
  }
  onError(code) {
    if (code === 'chainlink_key_required') {
      this.feed.needsKey = true;
      this.feed.once('needs key', `Chainlink's own price stream now needs a Chainlink API key of your own. The desk works out the price itself from Binance and Polymarket's opening prices (Settings → Market data). With a key: ${KEY_HELP}`);
      return this.retry('was refused: a Chainlink API key is required', 60000, true);
    }
    if (code === 'auth_invalid' || code === 'auth_expired') { this.feed.dropAuth(); return this.retry(`was refused (${code}); getting a new API key`, 10000); }
    if (code === 'auth_unavailable') return this.retry('could not be checked by Polymarket right now (auth_unavailable)', 5000);
    this.feed.once(`error ${code}`, `Chainlink connection ${this.name}: Polymarket answered "${code}"`);
    if (['bad_op', 'bad_filter', 'bad_channel', 'provider_required', 'auth_required'].includes(code)) return this.retry(`request refused (${code})`, 60000);
  }
  closed(code, reason) {
    if (code === 4001) { this.feed.dropAuth(); return this.retry('closed: API key refused (4001); getting a new one', 10000); }
    if (code === 4003) return this.retry('closed: Polymarket server restarting (4003)', Math.random() * 10000);
    if (code === 4008) return this.retry(`closed: request refused (4008${reason ? ' ' + reason : ''})`, 60000);
    this.retry(`closed (code ${code}${reason ? ' ' + reason : ''})`);
  }
  retry(why, delayMs = null, quiet = false) {
    if (this.timer || this.stopped) return;
    this.status = this.feed.needsKey ? 'needs-key' : 'reconnecting'; this.reconnects++;
    const wait = delayMs ?? Math.random() * this.backoff;            // full jitter
    const other = this.feed.sockets.find(x => x !== this && x.status === 'live');
    if (!quiet) this.feed.emit('log', `Chainlink connection ${this.name} ${why}; reconnecting in ${Math.max(1, Math.round(wait / 1000))} s${other ? ` – connection ${other.name} keeps prices flowing` : ' – NO backup connection live'}`);
    const old = this.ws; this.ws = null; try { old && old.close(); } catch {}
    if (delayMs == null) this.backoff = Math.min(30000, this.backoff * 2);
    this.timer = setTimeout(() => this.connect(), wait);
  }
  // Chainlink ticks about every second, so 6 s without a price means this stream has stalled.
  watch() {
    if (!this.ws || this.timer) return;
    if (this.status === 'live' || this.status === 'open') { if (Date.now() - this.lastMsg > 6000) this.retry('silent for 6 s'); }
    else if (Date.now() - this.opened > 20000) this.retry('got no answer for 20 s');
  }
  stop() { this.stopped = true; clearTimeout(this.timer); const ws = this.ws; this.ws = null; try { ws && ws.close(); } catch {} }
}

export class ChainlinkFeed extends EventEmitter {
  // getAuth(refresh) → Promise<{ apiKey, secret, passphrase, chainlink_api_key? }>
  constructor({ getAuth = null, connections = 2, assets = ASSETS, WS = globalThis.WebSocket, start = true } = {}) {
    super();
    Object.assign(this, { getAuth, assets, WS, authP: null, refresh: false, authError: null, needsKey: false, said: new Map(), realAt: {} });
    this.series = Object.fromEntries(assets.map(a => [a, new Series()]));
    this.sockets = [];
    if (start) {
      for (let k = 0; k < connections; k++) setTimeout(() => this.sockets.push(new BoltSocket(this, 'ABCD'[k], WS)), k * 1500);
      this.watchTimer = setInterval(() => this.sockets.forEach(x => x.watch()), 1000);
    }
  }
  // One request for the credentials, shared by both connections; dropped (and fetched anew) when Polymarket refuses them.
  auth() {
    if (!this.getAuth) return Promise.reject(new Error('no API key source'));
    if (!this.authP) {
      const refresh = this.refresh; this.refresh = false;
      this.authP = Promise.resolve().then(() => this.getAuth(refresh)).then(a => { if (!a?.apiKey) throw new Error('no API key'); return a; });
      this.authP.catch(() => { this.authP = null; });
    }
    return this.authP;
  }
  dropAuth() { this.authP = null; this.refresh = true; }
  // A new Chainlink API key only counts on a new connection's first auth frame: reconnect both.
  reconnect(why = 'settings changed') {
    this.authP = null; this.needsKey = false;
    for (const s of this.sockets) { clearTimeout(s.timer); s.timer = null; s.retry(why, 500 + Math.random() * 1500); }
  }
  // the same message at most once every 10 minutes
  once(key, msg) { const t = this.said.get(key) || 0; if (Date.now() - t > 600000) { this.said.set(key, Date.now()); this.emit('log', msg); } }
  stop() { clearInterval(this.watchTimer); this.sockets.forEach(s => s.stop()); }
  get status() { return this.sockets.some(x => x.status === 'live') ? 'live' : this.needsKey ? 'needs-key' : this.sockets.some(x => x.status === 'reconnecting') ? 'reconnecting' : 'connecting'; }
  get reconnects() { return this.sockets.reduce((n, x) => n + x.reconnects, 0); }
  info() {
    const ages = Object.fromEntries(this.assets.map(a => { const l = this.series[a].last(); return [a, l ? Date.now() / 1000 - l.t : null]; }));
    return { status: this.status, reconnects: this.reconnects, ages, needsKey: this.needsKey, authError: this.authError, connections: this.sockets.map(x => ({ name: x.name, status: x.status, reconnects: x.reconnects })) };
  }
}

export class BinanceFeed extends EventEmitter {
  constructor(assets = ASSETS) {
    super();
    this.assets = assets;
    this.series = Object.fromEntries(assets.map(a => [a, new Series()]));
    this.lastTrade = {}; this.lastMsg = 0; this.status = 'connecting'; this.reconnects = 0; this.backoff = 1000;
    this.connect();
    setInterval(() => this.watch(), 2000);
  }
  connect() {
    this.status = 'connecting';
    const streams = this.assets.map(a => `${a}usdt@aggTrade`).join('/');
    const ws = new WebSocket(`wss://stream.binance.com:443/stream?streams=${streams}`);
    this.ws = ws;
    ws.onopen = () => { this.status = 'open'; this.lastMsg = Date.now(); };
    ws.onmessage = e => {
      this.lastMsg = Date.now();
      let m; try { m = JSON.parse(e.data); } catch { return; }
      const d = m.data; if (!d || d.e !== 'aggTrade') return;
      const a = d.s.slice(0, -4).toLowerCase();
      if (!this.series[a]) return;
      const p = Number(d.p), t = d.T / 1000;
      this.lastTrade[a] = { p, t };
      this.series[a].push(Math.floor(t), p);
      this.backoff = 1000; this.status = 'live';
    };
    ws.onclose = () => { if (this.ws === ws) this.retry('closed'); };
    ws.onerror = () => {};
  }
  retry(why) {
    this.status = 'reconnecting'; this.reconnects++;
    this.emit('log', `Binance feed ${why}; reconnecting in ${Math.round(this.backoff / 1000)} s`);
    const old = this.ws; this.ws = null; try { old && old.close(); } catch {}
    setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(30000, this.backoff * 2);
  }
  watch() { if (this.ws && this.status !== 'connecting' && Date.now() - this.lastMsg > 20000) this.retry('silent for 20 s'); }
  last(a) { return this.lastTrade[a] || null; }
  seed(a, points) { return this.series[a].merge(points); }
  info() {
    const ages = Object.fromEntries(this.assets.map(a => [a, this.lastTrade[a] ? Date.now() / 1000 - this.lastTrade[a].t : null]));
    return { status: this.status, reconnects: this.reconnects, ages };
  }
}
