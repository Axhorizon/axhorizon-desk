// Real-time Polymarket order books over the public CLOB market WebSocket.
// Every level change is pushed as it happens, so the local book is as fresh as
// Polymarket publishes it, without spending any REST rate limit.
import { EventEmitter } from 'node:events';

class LocalBook {
  constructor(token) { this.token = token; this.bids = new Map(); this.asks = new Map(); this.updated = 0; this.ready = false; this.tick = 0.01; this.minSize = 5; }
  snapshot(m) {
    this.bids = new Map((m.bids || []).map(x => [Number(x.price), Number(x.size)]));
    this.asks = new Map((m.asks || []).map(x => [Number(x.price), Number(x.size)]));
    if (m.tick_size) this.tick = Number(m.tick_size);
    if (m.min_order_size) this.minSize = Number(m.min_order_size);
    this.ready = true; this.updated = Date.now() / 1000;
  }
  change(c) {
    const side = c.side === 'BUY' ? this.bids : this.asks, p = Number(c.price), s = Number(c.size);
    if (s > 0) side.set(p, s); else side.delete(p);
    this.updated = Date.now() / 1000;
  }
  view() {
    const bids = [...this.bids].filter(([p, s]) => s > 0).sort((a, b) => b[0] - a[0]);
    const asks = [...this.asks].filter(([p, s]) => s > 0).sort((a, b) => a[0] - b[0]);
    return { token: this.token, bids, asks, bid: bids[0]?.[0] ?? null, ask: asks[0]?.[0] ?? null, tick: this.tick, minSize: this.minSize, fetched: this.updated, source: 'ws' };
  }
}

export class ClobBooks extends EventEmitter {
  constructor() {
    super();
    this.books = new Map(); this.wanted = new Set(); this.status = 'idle'; this.lastMsg = 0; this.msgs = 0; this.reconnects = 0; this.backoff = 1000;
    setInterval(() => this.watch(), 2000);
  }
  // Keep exactly these tokens subscribed (reconnects when the set changes).
  want(tokens) {
    const next = new Set(tokens.map(String));
    const same = next.size === this.wanted.size && [...next].every(t => this.wanted.has(t));
    if (same) return;
    this.wanted = next;
    for (const t of [...this.books.keys()]) if (!next.has(t)) this.books.delete(t);
    this.reopen();
  }
  reopen() {
    const old = this.ws; this.ws = null; try { old && old.close(); } catch {}
    if (!this.wanted.size) { this.status = 'idle'; return; }
    this.connect();
  }
  connect() {
    this.status = 'connecting';
    const ws = new WebSocket('wss://ws-subscriptions-clob.polymarket.com/ws/market');
    this.ws = ws;
    ws.onopen = () => {
      ws.send(JSON.stringify({ assets_ids: [...this.wanted], type: 'market' }));
      this.status = 'open'; this.lastMsg = Date.now();
      this.ping = setInterval(() => { try { ws.send('PING'); } catch {} }, 10000);
    };
    ws.onmessage = e => {
      if (this.ws !== ws) return;
      this.lastMsg = Date.now(); this.msgs++;
      const s = String(e.data); if (s[0] !== '{' && s[0] !== '[') return;
      let m; try { m = JSON.parse(s); } catch { return; }
      for (const x of Array.isArray(m) ? m : [m]) this.apply(x);
      this.status = 'live'; this.backoff = 1000;
    };
    ws.onclose = e => { clearInterval(this.ping); if (this.ws === ws) this.retry(`closed (code ${e.code}${e.reason ? ' ' + e.reason : ''})`); };
    ws.onerror = () => {};
  }
  apply(x) {
    if (x.event_type === 'book') {
      const t = String(x.asset_id); if (!this.wanted.has(t)) return;
      if (!this.books.has(t)) this.books.set(t, new LocalBook(t));
      this.books.get(t).snapshot(x);
    } else if (x.event_type === 'price_change') {
      for (const c of x.price_changes || []) { const b = this.books.get(String(c.asset_id)); if (b?.ready) b.change(c); }
    } else if (x.event_type === 'tick_size_change') {
      const b = this.books.get(String(x.asset_id)); if (b) b.tick = Number(x.new_tick_size) || b.tick;
    }
  }
  retry(why) {
    this.status = 'reconnecting'; this.reconnects++;
    this.emit('log', `Order book connection ${this.name || ''} ${why}; reconnecting in ${Math.round(this.backoff / 1000)} s`);
    const old = this.ws; this.ws = null; try { old && old.close(); } catch {}
    for (const b of this.books.values()) b.ready = false;
    setTimeout(() => { if (!this.ws && this.wanted.size) this.connect(); }, this.backoff);
    this.backoff = Math.min(30000, this.backoff * 2);
  }
  watch() { if (this.ws && this.status === 'live' && Date.now() - this.lastMsg > 20000) this.retry('silent for 20 s'); }
  // A pushed book is current while the socket is live (a quiet book is an unchanged book).
  get(token) {
    const b = this.books.get(String(token));
    if (!b?.ready || this.status !== 'live') return null;
    return b.view();
  }
  info() { return { status: this.status, msgs: this.msgs, reconnects: this.reconnects, books: [...this.books.values()].filter(b => b.ready).length }; }
}

// Two independent order-book connections side by side. Each keeps its own complete book from its
// own snapshot + updates; reads take whichever copy was updated most recently. When one
// connection drops (Polymarket closes them now and then), the other still has live books.
export class RedundantBooks extends EventEmitter {
  constructor() {
    super();
    this.a = new ClobBooks(); this.b = new ClobBooks(); this.a.name = 'A'; this.b.name = 'B';
    for (const x of [this.a, this.b]) x.on('log', m => this.emit('log', m + (this.other(x).status === 'live' ? ' – the other connection keeps books live' : '')));
    this.wantTimer = null;
  }
  other(x) { return x === this.a ? this.b : this.a; }
  want(tokens) {
    this.a.want(tokens);
    // Stagger the second connection so both never reconnect in the same instant. want() is called
    // several times a second, so only (re)schedule when the token set actually changes.
    const key = tokens.map(String).sort().join(',');
    if (key === this.bKey) return;
    this.bKey = key; clearTimeout(this.wantTimer);
    this.wantTimer = setTimeout(() => this.b.want(tokens), 1500);
  }
  get(token) {
    const x = this.a.get(token), y = this.b.get(token);
    if (!x) return y; if (!y) return x;
    return y.fetched > x.fetched ? y : x;
  }
  get status() { return this.a.status === 'live' || this.b.status === 'live' ? 'live' : this.a.status; }
  info() {
    const a = this.a.info(), b = this.b.info();
    return { status: this.status, msgs: a.msgs + b.msgs, reconnects: a.reconnects + b.reconnects, books: Math.max(a.books, b.books), connections: [{ name: 'A', status: a.status, reconnects: a.reconnects }, { name: 'B', status: b.status, reconnects: b.reconnects }] };
  }
}
