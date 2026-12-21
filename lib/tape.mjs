// Dense market tape: every coin hz times a second (default 2) from 3:30 to 0:30 left, once a second otherwise – book (top 5 levels both sides), Chainlink,
// Binance, opening price, volatility and the model's chance. Kept in its own file
// (data/tape.sqlite) so the main database stays small. Used to replay strategies exactly
// as the engine would have traded them (tools/replay.mjs).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

const LEVELS = 5;
const r4 = x => (x == null ? null : Math.round(x * 1e4) / 1e4);
const lv = xs => (xs || []).slice(0, LEVELS).map(([p, s]) => [p, Math.round(s * 100) / 100]);

const PRUNE = { first: 20, most: 200, ms: 25, pause: 50 };   // rows in the first step, most rows a step, target ms a step, ms between steps
const WAL_PAGES = [1000, 200];   // pages between checkpoints: normally (SQLite default) and while deleting
export class Tape {
  constructor(path, { hz = 2, slowHz = 1, denseFrom = 210, denseTo = 30, keepDays = 14, log } = {}) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path, { timeout: 15000 });   // wait (not crash) while another process recovers or reads the file
    this.db.exec(`
      PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
      CREATE TABLE IF NOT EXISTS tape(t REAL, asset TEXT, start INTEGER, rem REAL, k REAL, ksrc TEXT, cl REAL, cl_age REAL,
        bin REAL, mom_bps REAL, mom_z REAL, sigma REAL, p_up REAL, mid_up REAL,
        bid_up REAL, ask_up REAL, bid_dn REAL, ask_dn REAL, rate REAL, tick REAL, book TEXT, wait TEXT);
      CREATE INDEX IF NOT EXISTS tape_round ON tape(asset, start, t);
      -- Rounds where 'cl' is the desk's own price (lib/estimate.mjs), not Chainlink's stream.
      CREATE TABLE IF NOT EXISTS tape_own(start INTEGER, asset TEXT, PRIMARY KEY(start, asset)) WITHOUT ROWID;
    `);
    this.ins = this.db.prepare('INSERT INTO tape VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    this.insOwn = this.db.prepare('INSERT OR IGNORE INTO tape_own VALUES (?,?)'); this.own = new Map(); this.ownAt = {};
    this.step = 1 / hz; this.slow = 1 / slowHz; this.dense = [denseTo, denseFrom]; this.last = {}; this.buf = []; this.log = log; this.failed = false;
    this.path = path; this.hz = hz; this.active = true; this.started = Date.now() / 1000; this.rows = 0;
    this.timers = [setInterval(() => this.flush(), 5000)];
    // Keep the recording to the last keepDays days (checked hourly).
    // Rows are written in time order, so the cut is found by rowid (a few page reads) instead of scanning the whole file:
    // 'DELETE … WHERE t < ?' read every row of a multi-GB tape and froze the Desk for minutes after a restart (3 Dec).
    this.keepDays = keepDays; const prune = () => { if (this.keepDays > 0) try { this.prune(Date.now() / 1000 - this.keepDays * 86400); } catch {} };
    this.timers.push(setTimeout(prune, 60000), setInterval(prune, 3600000));
  }
  // Delete in small steps between the engine's ticks. One DELETE of everything old ran in the engine's own thread: 14 days of
  // backlog after the Desk had been off for two days stopped the whole Desk for 5 minutes (21 Dec 2026). The step size follows
  // the disk: it starts small, grows while a step is quick and shrinks at once when it is slow.
  prune(cut) {
    if (this.job) { this.job.cut = Math.max(this.job.cut, cut); return this.job.done; }
    const job = this.job = { cut, n: PRUNE.first, rows: 0, steps: 0, maxMs: 0 };
    // Rows are written in time order: oldest first, stop at the first row that is kept.
    const next = this.db.prepare('SELECT rowid id, t FROM tape ORDER BY rowid LIMIT ?'), del = this.db.prepare('DELETE FROM tape WHERE rowid <= ?');
    this.db.exec(`PRAGMA wal_autocheckpoint=${WAL_PAGES[1]}`);
    return job.done = new Promise(resolve => {
      const end = () => { this.job = null; if (this.active) this.db.exec(`PRAGMA wal_autocheckpoint=${WAL_PAGES[0]}`); this.lastPrune = { rows: job.rows, steps: job.steps, maxMs: job.maxMs }; resolve(job.rows); };
      const step = () => {
        if (!this.active) return end();
        const t0 = performance.now(), n = job.n; let k = 0;
        try { let id = null; for (const r of next.all(n)) { if (r.t >= job.cut) break; id = r.id; } if (id != null) k = Number(del.run(id).changes); }
        catch (e) { if (!this.pruneFailed) { this.pruneFailed = true; this.log?.('warn', 'system', null, `Old recording rows not deleted: ${e.message}`); } return end(); }
        const ms = performance.now() - t0; job.rows += k; job.steps++; job.maxMs = Math.max(job.maxMs, ms);
        if (k < n) return end();
        if (ms > PRUNE.ms) job.n = Math.max(1, Math.floor(n * PRUNE.ms / ms / 2)); else if (ms < PRUNE.ms / 3) job.n = Math.min(PRUNE.most, n * 2);
        setTimeout(step, Math.max(PRUNE.pause, ms * 4));   // at most a fifth of the time, also on a slow disk
      };
      step();
    });
  }
  // Stop recording: write what is buffered and close the file.
  close() { this.active = false; this.flush(); for (const x of this.timers) clearInterval(x); try { this.db.close(); } catch {} }
  add(s, d, t) {
    const a = s.asset, dense = d.remaining >= this.dense[0] && d.remaining <= this.dense[1];
    // Dense part: hz samples a second; the rest once a second.
    const slot = dense ? 'd' + Math.floor(t / this.step) : 's' + Math.floor(t / this.slow);
    if (!this.active || this.last[a] === slot || !s.spec) return;
    this.last[a] = slot;
    const bu = d.bookUp, bd = d.bookDown;
    if (d.estimate && d.cl != null && this.ownAt[a] !== s.spec.start) { this.ownAt[a] = s.spec.start; this.own.set(a, s.spec.start); }
    this.buf.push([Math.round(t * 1000) / 1000, a, s.spec.start, r4(d.remaining), d.k ?? null, d.kSource ?? null, d.cl ?? null, r4(d.clAge),
      d.bin ?? null, r4(d.momBps), r4(d.momZ), d.sigma ?? null, r4(d.pUp), r4(d.midUp),
      bu?.bid ?? null, bu?.ask ?? null, bd?.bid ?? null, bd?.ask ?? null, s.spec.rate ?? null, s.spec.tick ?? null,
      bu && bd ? JSON.stringify({ ua: lv(bu.asks), ub: lv(bu.bids), da: lv(bd.asks), db: lv(bd.bids) }) : null, d.wait ?? null]);
  }
  flush() {
    if (!this.buf.length) return;
    const rows = this.buf, own = [...this.own]; this.buf = []; this.own.clear();
    try {
      this.db.exec('BEGIN');
      for (const r of rows) this.ins.run(...r);
      for (const [a, start] of own) this.insOwn.run(start, a);
      this.rows += rows.length;
      this.db.exec('COMMIT');
    } catch (e) {
      try { this.db.exec('ROLLBACK'); } catch {}
      if (!this.failed) { this.failed = true; this.log?.('warn', 'system', null, `Tape recording failed: ${e.message}`); }
    }
  }
}
