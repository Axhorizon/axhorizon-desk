// SQLite persistence: rounds, trades, markets (official outcomes), shadow snapshots, events, bot modes.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export class Store {
  constructor(path) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY, name TEXT, started_at REAL, ended_at REAL,
        starting_balance REAL, config TEXT);
      CREATE TABLE IF NOT EXISTS trades(id INTEGER PRIMARY KEY, round_id INTEGER, mode TEXT NOT NULL DEFAULT 'paper', order_id TEXT, bot TEXT, asset TEXT, profile TEXT,
        slug TEXT, condition TEXT, question TEXT, side TEXT, token TEXT, opened_at REAL, expiry REAL,
        decision_ask REAL, avg_price REAL, shares REAL, cost REAL, fees REAL, p_model REAL, p_market REAL, edge REAL,
        remaining REAL, details TEXT, settled_at REAL, won INTEGER, payout REAL, pnl REAL,
        UNIQUE(round_id, condition, profile, mode));
      CREATE TABLE IF NOT EXISTS misses(id INTEGER PRIMARY KEY, round_id INTEGER, mode TEXT NOT NULL DEFAULT 'paper', bot TEXT, asset TEXT, profile TEXT,
        slug TEXT, at REAL, reason TEXT, details TEXT);
      CREATE TABLE IF NOT EXISTS markets(slug TEXT PRIMARY KEY, asset TEXT, kind TEXT, start REAL, expiry REAL,
        condition TEXT, price_to_beat REAL, final_price REAL, own_opening REAL, outcome TEXT, resolved_at REAL);
      CREATE TABLE IF NOT EXISTS shadow(id INTEGER PRIMARY KEY, round_id INTEGER, slug TEXT, asset TEXT, start REAL,
        checkpoint INTEGER, at REAL, remaining REAL, k REAL, k_source TEXT, cl REAL, s_eff REAL, sigma REAL,
        p_up REAL, mid_up REAL, bid_up REAL, ask_up REAL, bid_down REAL, ask_down REAL, mom_z REAL, mom_bps REAL,
        rate REAL, UNIQUE(slug, checkpoint));
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, at REAL, level TEXT, bot TEXT, asset TEXT, message TEXT, data TEXT);
      CREATE TABLE IF NOT EXISTS modes(key TEXT PRIMARY KEY, mode TEXT);
      CREATE TABLE IF NOT EXISTS decisions(slug TEXT, profile TEXT, asset TEXT, start REAL, round_id INTEGER, at REAL,
        decision TEXT, side TEXT, reason TEXT, PRIMARY KEY(slug, profile));
      CREATE TABLE IF NOT EXISTS adjustments(id INTEGER PRIMARY KEY, round_id INTEGER, at REAL, pool TEXT, amount REAL, note TEXT);
      CREATE INDEX IF NOT EXISTS trades_round ON trades(round_id);
      CREATE INDEX IF NOT EXISTS trades_model ON trades(profile, mode, round_id);   -- the balances per model are read every second
      CREATE INDEX IF NOT EXISTS shadow_round ON shadow(round_id);
      CREATE INDEX IF NOT EXISTS events_at ON events(at);
    `);
    // Early sales (a model's exit, paper only): shares sold and what they paid after fees, before the market settled.
    const cols = new Set(this.q('PRAGMA table_info(trades)').map(c => c.name));
    for (const c of ['sold_shares', 'sold_proceeds', 'sold_at']) if (!cols.has(c)) this.db.exec(`ALTER TABLE trades ADD COLUMN ${c} REAL`);
  }
  q(sql, ...a) { return this.db.prepare(sql).all(...a); }
  one(sql, ...a) { return this.db.prepare(sql).get(...a); }
  run(sql, ...a) { return this.db.prepare(sql).run(...a); }

  // ---- rounds
  currentRound() { return this.one('SELECT * FROM rounds WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1'); }
  newRound(name, startingBalance, config) {
    const t = Date.now() / 1000;
    this.run('UPDATE rounds SET ended_at=? WHERE ended_at IS NULL', t);
    this.run('INSERT INTO rounds(name, started_at, starting_balance, config) VALUES (?,?,?,?)', name, t, startingBalance, JSON.stringify(config));
    return this.currentRound();
  }
  rounds() { return this.q('SELECT id, name, started_at, ended_at, starting_balance FROM rounds ORDER BY id DESC'); }

  // ---- modes
  mode(key) { return this.one('SELECT mode FROM modes WHERE key=?', key)?.mode || 'off'; }
  setMode(key, mode) { this.run('INSERT INTO modes VALUES (?,?) ON CONFLICT(key) DO UPDATE SET mode=excluded.mode', key, mode); }

  // ---- events
  event(level, bot, asset, message, data) {
    const at = Date.now() / 1000;
    const r = this.run('INSERT INTO events(at, level, bot, asset, message, data) VALUES (?,?,?,?,?,?)',
      at, level, bot, asset, message, data ? JSON.stringify(data) : null);
    return { id: Number(r.lastInsertRowid), at, level, bot, asset, message };
  }
  events({ asset, level, q, before, limit = 300 }) {
    const w = [], a = [];
    if (asset === 'daily') w.push("bot='daily'");
    else if (asset === 'system') w.push("bot='system'");
    else if (asset && asset !== 'all') { w.push('asset=?'); a.push(asset); }
    if (level && level !== 'all') { w.push('level=?'); a.push(level); }
    if (q) { w.push('message LIKE ?'); a.push('%' + q + '%'); }
    if (before) { w.push('id<?'); a.push(before); }
    return this.q(`SELECT id, at, level, bot, asset, message FROM events ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`, ...a, limit);
  }

  // ---- trades
  hasTrade(roundId, condition, profile, mode = 'paper') {
    // Live: one real order per market and strategy, across all rounds.
    return mode === 'live'
      ? !!this.one("SELECT 1 FROM trades WHERE mode='live' AND condition=? AND profile=?", condition, profile)
      : !!this.one("SELECT 1 FROM trades WHERE mode='paper' AND round_id=? AND condition=? AND profile=?", roundId, condition, profile);
  }
  addTrade(t) {
    this.run(`INSERT INTO trades(round_id, mode, order_id, bot, asset, profile, slug, condition, question, side, token, opened_at, expiry,
      decision_ask, avg_price, shares, cost, fees, p_model, p_market, edge, remaining, details)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      t.round_id, t.mode || 'paper', t.order_id ?? null, t.bot, t.asset, t.profile, t.slug, t.condition, t.question, t.side, t.token, t.opened_at, t.expiry,
      t.decision_ask, t.avg_price, t.shares, t.cost, t.fees, t.p_model, t.p_market, t.edge, t.remaining, JSON.stringify(t.details || {}));
  }
  addMiss(m) { this.run('INSERT INTO misses(round_id, mode, bot, asset, profile, slug, at, reason, details) VALUES (?,?,?,?,?,?,?,?,?)', m.round_id, m.mode || 'paper', m.bot, m.asset, m.profile, m.slug, m.at, m.reason, JSON.stringify(m.details || {})); }
  openTrades() { return this.q('SELECT * FROM trades WHERE settled_at IS NULL'); }
  // Paper cash left in a round for one model: every model keeps its own bankroll with the round's start balance,
  // so one model's losses never use up another's cash.
  paperCash(roundId, profile) {
    const r = this.one('SELECT starting_balance FROM rounds WHERE id=?', roundId);
    const t = this.one("SELECT COALESCE(SUM(cost),0) spent, COALESCE(SUM(CASE WHEN settled_at IS NULL THEN COALESCE(sold_proceeds,0) ELSE payout END),0) paid FROM trades WHERE round_id=? AND mode='paper' AND profile=?", roundId, profile);
    return (r?.starting_balance ?? 0) + this.adjusted(roundId, profile) - t.spent + t.paid;
  }
  // Manual paper balance changes (Models tab), per model.
  adjusted(roundId, pool) { return this.one('SELECT COALESCE(SUM(amount),0) a FROM adjustments WHERE round_id=? AND pool=?', roundId, pool).a; }
  adjust(roundId, pool, amount, note = null) { this.run('INSERT INTO adjustments(round_id, at, pool, amount, note) VALUES (?,?,?,?,?)', roundId, Date.now() / 1000, pool, amount, note); }
  // Early sale: the shares sold and their proceeds (after fees); the rest settles as usual.
  sellTrade(id, shares, proceeds, at) { this.run('UPDATE trades SET sold_shares=?, sold_proceeds=?, sold_at=? WHERE id=? AND settled_at IS NULL AND sold_shares IS NULL', shares, proceeds, at, id); }
  settleTrade(id, won, at) {
    const t = this.one('SELECT shares, cost, sold_shares, sold_proceeds FROM trades WHERE id=?', id);
    const payout = (t.sold_proceeds || 0) + (won ? Math.max(0, t.shares - (t.sold_shares || 0)) : 0);
    this.run('UPDATE trades SET settled_at=?, won=?, payout=?, pnl=? WHERE id=? AND settled_at IS NULL', at, won ? 1 : 0, payout, payout - t.cost, id);
  }
  trades(roundId, mode = 'paper') {
    const cols = 'id, mode, order_id, bot, asset,';
    return mode === 'live'
      ? this.q(`SELECT ${cols} profile, slug, question, side, opened_at, expiry, decision_ask, avg_price, shares, cost, fees, p_model, p_market, edge, remaining, settled_at, won, payout, pnl, sold_shares, sold_proceeds, sold_at FROM trades WHERE mode='live' ORDER BY opened_at`)
      : this.q(`SELECT ${cols} profile, slug, question, side, opened_at, expiry, decision_ask, avg_price, shares, cost, fees, p_model, p_market, edge, remaining, settled_at, won, payout, pnl, sold_shares, sold_proceeds, sold_at FROM trades WHERE mode='paper' AND round_id=? ORDER BY opened_at`, roundId);
  }
  // One row per market and strategy: what it did in its entry window (bought, or the last reason it waited).
  decide(d) {
    this.run(`INSERT INTO decisions(slug, profile, asset, start, round_id, at, decision, side, reason) VALUES (?,?,?,?,?,?,?,?,?)
      ON CONFLICT(slug, profile) DO UPDATE SET decision=excluded.decision, side=excluded.side, reason=excluded.reason, at=excluded.at
      WHERE decisions.decision <> 'bought'`, d.slug, d.profile, d.asset, d.start, d.round_id, Date.now() / 1000, d.decision, d.side ?? null, d.reason ?? null);
  }
  decisions(profile, since) { return this.q('SELECT * FROM decisions WHERE profile=? AND start>=? ORDER BY start', profile, since); }

  missCount(roundId, mode = 'paper') {
    return mode === 'live' ? this.q("SELECT bot, asset, profile, COUNT(*) n FROM misses WHERE mode='live' GROUP BY bot, asset, profile")
      : this.q("SELECT bot, asset, profile, COUNT(*) n FROM misses WHERE mode='paper' AND round_id=? GROUP BY bot, asset, profile", roundId);
  }

  // ---- markets
  upsertMarket(m) {
    this.run(`INSERT INTO markets(slug, asset, kind, start, expiry, condition) VALUES (?,?,?,?,?,?)
      ON CONFLICT(slug) DO NOTHING`, m.slug, m.asset, m.kind, m.start, m.expiry, m.condition);
  }
  setOwnOpening(slug, v) { this.run('UPDATE markets SET own_opening=? WHERE slug=? AND own_opening IS NULL', v, slug); }
  setPriceToBeat(slug, v) { this.run('UPDATE markets SET price_to_beat=? WHERE slug=?', v, slug); }
  resolveMarket(slug, outcome, finalPrice, priceToBeat) {
    this.run('UPDATE markets SET outcome=?, final_price=COALESCE(?, final_price), price_to_beat=COALESCE(?, price_to_beat), resolved_at=? WHERE slug=?',
      outcome, finalPrice ?? null, priceToBeat ?? null, Date.now() / 1000, slug);
  }
  unresolvedMarkets(before) { return this.q('SELECT * FROM markets WHERE outcome IS NULL AND expiry < ? ORDER BY expiry', before); }
  market(slug) { return this.one('SELECT * FROM markets WHERE slug=?', slug); }

  // ---- shadow
  addShadow(s) {
    this.run(`INSERT OR IGNORE INTO shadow(round_id, slug, asset, start, checkpoint, at, remaining, k, k_source, cl, s_eff, sigma,
      p_up, mid_up, bid_up, ask_up, bid_down, ask_down, mom_z, mom_bps, rate) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      s.round_id, s.slug, s.asset, s.start, s.checkpoint, s.at, s.remaining, s.k, s.k_source, s.cl, s.s_eff, s.sigma,
      s.p_up, s.mid_up, s.bid_up, s.ask_up, s.bid_down, s.ask_down, s.mom_z, s.mom_bps, s.rate);
  }
}
