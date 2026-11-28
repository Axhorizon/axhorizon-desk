// Live public price feeds: Chainlink (via Polymarket RTDS) and Binance aggTrades.
// No keys, no accounts. Both reconnect on silence with growing back-off.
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

// Two independent connections to Polymarket's live data stream run side by side and feed the
// same price series (a tick is keyed by its own timestamp, so duplicates collapse). If one
// stalls or is dropped, the other keeps the prices flowing while the first reconnects.
class RtdsSocket {
  constructor(feed, name) {
    Object.assign(this, { feed, name, ws: null, status: 'connecting', lastMsg: 0, reconnects: 0, backoff: 1000, ticks: 0 });
    this.connect();
  }
  connect() {
    this.status = 'connecting';
    const ws = new WebSocket('wss://ws-live-data.polymarket.com');
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ action: 'subscribe', subscriptions: [{ topic: 'crypto_prices_chainlink', type: '*', filters: '' }] }));
      this.status = 'open'; this.lastMsg = Date.now();
      this.ping = setInterval(() => { try { ws.send('PING'); } catch {} }, 5000);
    };
    ws.onmessage = e => {
      if (this.ws !== ws) return;
      const s = String(e.data);
      if (s[0] !== '{') return;
      let m; try { m = JSON.parse(s); } catch { return; }
      if (m.topic !== 'crypto_prices_chainlink' || m.type !== 'update' || !m.payload) return;
      const a = String(m.payload.symbol || '').split('/')[0];
      const p = Number(m.payload.value), t = Number(m.payload.timestamp) / 1000;
      if (!this.feed.series[a] || !(p > 0) || !Number.isFinite(t)) return;
      this.lastMsg = Date.now(); this.ticks++;
      this.feed.series[a].push(Math.round(t), p);
      this.backoff = 1000; this.status = 'live';
    };
    ws.onclose = e => { clearInterval(this.ping); if (this.ws === ws) this.retry(`closed (code ${e.code}${e.reason ? ' ' + e.reason : ''})`); };
    ws.onerror = () => {};
  }
  retry(why) {
    this.status = 'reconnecting'; this.reconnects++;
    const other = this.feed.sockets.find(x => x !== this && x.status === 'live');
    this.feed.emit('log', `Chainlink connection ${this.name} ${why}; reconnecting in ${Math.round(this.backoff / 1000)} s${other ? ` – connection ${other.name} keeps prices flowing` : ' – NO backup connection live'}`);
    const old = this.ws; this.ws = null; try { old && old.close(); } catch {}
    setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(15000, this.backoff * 2);
  }
  // Chainlink ticks about every second, so 6 s without a price means this stream has stalled.
  watch() { if (this.ws && this.status !== 'connecting' && Date.now() - this.lastMsg > 6000) this.retry('silent for 6 s'); }
}

export class ChainlinkFeed extends EventEmitter {
  constructor(connections = 2) {
    super();
    this.series = Object.fromEntries(ASSETS.map(a => [a, new Series()]));
    this.sockets = [];
    for (let k = 0; k < connections; k++) setTimeout(() => this.sockets.push(new RtdsSocket(this, 'ABCD'[k])), k * 1500);
    setInterval(() => this.sockets.forEach(x => x.watch()), 1000);
  }
  get status() { return this.sockets.some(x => x.status === 'live') ? 'live' : this.sockets.some(x => x.status === 'reconnecting') ? 'reconnecting' : 'connecting'; }
  get reconnects() { return this.sockets.reduce((n, x) => n + x.reconnects, 0); }
  info() {
    const ages = Object.fromEntries(ASSETS.map(a => { const l = this.series[a].last(); return [a, l ? Date.now() / 1000 - l.t : null]; }));
    return { status: this.status, reconnects: this.reconnects, ages, connections: this.sockets.map(x => ({ name: x.name, status: x.status, reconnects: x.reconnects })) };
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
  info() {
    const ages = Object.fromEntries(this.assets.map(a => [a, this.lastTrade[a] ? Date.now() / 1000 - this.lastTrade[a].t : null]));
    return { status: this.status, reconnects: this.reconnects, ages };
  }
}
