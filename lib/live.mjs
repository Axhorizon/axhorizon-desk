// LIVE broker. Talks to the isolated Python signer (live_worker.py) and guards
// every real order with: main switch, unlocked signer, one order at a time,
// daily spend / open exposure / daily loss limits (per strategy and in total), and a
// pause when orders get no answer several times in a row.
// Every order without an answer is checked against Polymarket afterwards; a fill found there pauses at once.
// Every user model can be switched on for Live with its own stake and limits; the key can be remembered on
// this PC (Windows DPAPI, in the signer). Paper trading of the same model goes on for coins in Paper.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { now, errText } from './util.mjs';

export const liveDefault = () => ({ on: false, stake: 5, maxDailySpend: 100, maxOpenCost: 50, maxDailyLoss: 50 });
// maxDailySpend / maxOpenCost / maxDailyLoss at the top level are the totals for every model live together.
export const LIVE_DEFAULTS = { maxDailySpend: 200, maxOpenCost: 100, maxDailyLoss: 100, strategies: {} };
// Polymarket needs at least 5 shares per order: the stake must cover 5 shares at the model's max price (+ fee margin).
export const minStakeFor = maxPrice => Math.ceil(5 * (maxPrice || 0.99) * 1.03 * 100) / 100;
// Orders without an answer from Polymarket in a row before Live pauses.
export const UNCERTAIN_PAUSE_AFTER = 3;
export const AUTO_RESUME_MAX = 3; // automatic restarts per day after a "no answer" pause; after that the user lifts it
const DATA_API = 'https://data-api.polymarket.com/v2';

export function migrateLimits(l = {}) {
  const out = structuredClone(LIVE_DEFAULTS);
  for (const k of ['maxDailySpend', 'maxOpenCost', 'maxDailyLoss']) if (l[k] != null) out[k] = l[k];
  for (const [id, v] of Object.entries(l.strategies || {})) out.strategies[id] = { ...liveDefault(), ...v };
  return out;
}

export class LiveBroker {
  constructor({ root, home = root, store, log, models, spawnWorker = true, fillCheck = null, checkDelaysMs = [60000, 180000, 600000] }) {
    Object.assign(this, { root, home, store, log, models, checkDelaysMs });
    this.fillCheck = fillCheck || (u => this.checkFill(u));
    this.uncertainStreak = 0; this.uncertain = []; // orders sent without an answer, until Polymarket shows whether they filled
    this.fills = []; // fills the desk got an answer for {token, shares, at} – so the fill check never mistakes them for an unanswered order
    this.onAutoResume = null; this.autoResumes = { day: -1, n: 0 }; // server puts the coins back in Live after an automatic restart
    this.file = join(home, 'data', 'live.json');
    const saved = existsSync(this.file) ? JSON.parse(readFileSync(this.file, 'utf8')) : {};
    this.wallet = saved.wallet || null;
    this.limits = migrateLimits(saved.limits || {});
    this.savedKey = false; // a remembered key exists (data/live-key.dpapi, readable only by this Windows user)
    this.armed = false; this.unlocked = false; this.pending = null; this.paused = saved.paused || null;
    this.sdk = null; this.snapshot = null; this.snapErr = null;
    this.proc = null; this.seq = 0; this.waiters = new Map();
    if (spawnWorker) { this.start(); setInterval(() => this.refresh(), 20000).unref(); }
  }
  save() {
    try { mkdirSync(dirname(this.file), { recursive: true }); writeFileSync(this.file, JSON.stringify({ wallet: this.wallet, limits: this.limits, paused: this.paused }, null, 2)); }
    catch (e) { this.log('error', 'system', null, 'Could not save live settings: ' + errText(e)); }
  }

  // ------------------------------------------------------------- worker
  start() {
    // AXH_PYTHON: the Python that ships with the installed Desk; from source the system Python 3.12 is used.
    const py = spawn(process.env.AXH_PYTHON || 'python', ['-I', join(this.root, 'live_worker.py')], { cwd: this.root, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, AXH_HOME: this.home } });
    this.proc = py; let buf = '';
    py.stdout.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id === 0) { this.sdk = m.ok ? 'ok' : m.error; if (m.ok) this.afterStart(); continue; }
        const w = this.waiters.get(m.id); if (w) { this.waiters.delete(m.id); w(m); }
      }
    });
    py.on('exit', () => {
      for (const w of this.waiters.values()) w({ ok: false, stage: 'post', error: 'Signer process stopped' });
      this.waiters.clear(); this.unlocked = false; this.armed = false;
      if (this.proc === py) { this.proc = null; this.sdk = 'Signer process stopped – restarting'; setTimeout(() => this.start(), 3000); }
    });
  }
  async afterStart() {
    try {
      const r = await this.call('ping'); this.sdk = `SDK ${r.sdk}`; this.savedKey = !!r.saved_key; this.chainlinkKey = !!r.chainlink_key;
      if (this.wallet) {
        await this.call('connect', { wallet: this.wallet });
        // Remembered key: unlock the signer by itself. Live itself stays OFF until switched on.
        if (this.savedKey) {
          try { const u = await this.call('unlock_saved', { wallet: this.wallet }, 60000); this.unlocked = true;
            this.log('info', 'system', null, `Live: signer unlocked with the key remembered on this PC (${u.wallet_type}). Live is still off.`); }
          catch (e) { this.log('warn', 'system', null, 'Live: the remembered key could not be used – ' + errText(e)); }
        }
        this.refresh();
      }
    } catch (e) { this.sdk = errText(e); }
  }
  call(cmd, args = {}, timeoutMs = 30000) {
    if (!this.proc) return Promise.reject(Object.assign(new Error('Signer is not running'), { stage: 'pre' }));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(id); reject(Object.assign(new Error('No response from the signer'), { stage: cmd === 'buy' ? 'post' : 'pre' })); }, timeoutMs);
      this.waiters.set(id, m => { clearTimeout(timer); m.ok ? resolve(m.result) : reject(Object.assign(new Error(m.error), { stage: m.stage || 'pre' })); });
      this.proc.stdin.write(JSON.stringify({ id, cmd, args }) + '\n');
    });
  }

  // ------------------------------------------------------------- account
  async setWallet(wallet) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(wallet || '')) throw new Error('Enter a valid public wallet address (0x…)');
    if (this.unlocked) throw new Error('Lock the signer before changing wallet');
    await this.call('connect', { wallet }); this.wallet = wallet; this.save(); this.refresh();
  }
  async unlock(key, remember = false) {
    if (!this.wallet) throw new Error('Enter the wallet address first');
    const r = await this.call('unlock', { wallet: this.wallet, private_key: key, remember: !!remember }, 60000);
    this.unlocked = true; if (r.saved_key != null) this.savedKey = !!r.saved_key;
    this.log('info', 'system', null, `Live: signer unlocked (${r.wallet_type}). ${remember ? 'The key is remembered on this PC, encrypted for your Windows account.' : 'The key is held in memory only until the app closes.'}`);
    this.refresh(); return r;
  }
  async forgetKey() {
    await this.call('forget_key'); this.savedKey = false;
    this.log('info', 'system', null, 'Live: the remembered key was deleted from this PC. The signer stays unlocked until it is locked or the app closes.');
  }
  // Polymarket API credentials of the signer's price-only key, for the Chainlink price stream (never the trading key's).
  async priceAuth(refresh = false) {
    for (let i = 0; i < 60 && !(this.proc && /^SDK /.test(this.sdk || '')); i++) await new Promise(r => setTimeout(r, 500));
    return this.call('price_auth', { refresh: !!refresh }, 60000);
  }
  async setChainlinkKey(key) {
    const r = await this.call('set_chainlink_key', { key }); this.chainlinkKey = !!r.chainlink_key;
    this.log('info', 'system', null, this.chainlinkKey ? 'Chainlink API key saved on this PC (encrypted for your Windows account).' : 'Chainlink API key removed from this PC.');
    return r;
  }
  async lock() { this.armed = false; await this.call('lock'); this.unlocked = false; this.log('info', 'system', null, 'Live: signer locked.'); }
  async refresh() {
    if (!this.wallet || !this.proc) return;
    try { this.snapshot = await this.call('snapshot', {}, 45000); this.snapErr = null; } catch (e) { this.snapErr = errText(e); }
  }
  arm(on) {
    if (on && !this.unlocked) throw new Error('Unlock the signer first');
    if (on && this.paused) throw new Error('Live is paused: ' + this.paused.reason);
    this.armed = !!on;
    this.log(on ? 'warn' : 'info', 'system', null, on ? 'LIVE SWITCHED ON – currencies in Live mode place real orders.' : 'Live switched off – no real orders are sent.');
  }
  ids() { return (this.models?.all?.() || this.models?.list || []).map(m => m.id); }
  name(id) { return this.models?.name(id) || id; }
  lim(id) { return this.limits.strategies[id] ||= liveDefault(); }
  setLimits(l) {
    const n = (v, lo, hi, what) => { const x = Number(v); if (!(x >= lo && x <= hi)) throw new Error(`${what}: enter a number between ${lo} and ${hi}`); return x; };
    const strategies = {};
    for (const id of this.ids()) {
      const s = l.strategies?.[id] || {}, cur = this.lim(id), m = this.models.get(id);
      const stake = n(s.stake ?? cur.stake, 1, 10000, 'Stake');
      // Axhorizon (locked) models never reveal their max price, so their stake is not checked against it here; an order
      // below Polymarket's 5-share minimum is refused by the signer before anything is sent.
      const minS = minStakeFor(Math.max(m?.order?.maxPrice || 0.99, m?.order?.maxLimit || 0));   // highest limit when set
      if (!m?.locked && (s.on ?? cur.on) && stake < minS) throw new Error(`${this.name(id)} needs at least $${minS.toFixed(2)} per order (Polymarket's minimum is 5 shares, and it may pay up to ${Math.max(m?.order?.maxPrice || 0.99, m?.order?.maxLimit || 0)})`);
      strategies[id] = { on: s.on == null ? cur.on : !!s.on, stake, maxDailySpend: n(s.maxDailySpend ?? cur.maxDailySpend, 1, 1e6, 'Spend a day'),
        maxOpenCost: n(s.maxOpenCost ?? cur.maxOpenCost, 1, 1e6, 'Open'), maxDailyLoss: n(s.maxDailyLoss ?? cur.maxDailyLoss, 1, 1e6, 'Loss stop') };
    }
    this.limits = { maxDailySpend: n(l.maxDailySpend ?? this.limits.maxDailySpend, 1, 1e6, 'Total spend a day'),
      maxOpenCost: n(l.maxOpenCost ?? this.limits.maxOpenCost, 1, 1e6, 'Total open'), maxDailyLoss: n(l.maxDailyLoss ?? this.limits.maxDailyLoss, 1, 1e6, 'Total loss stop'), strategies };
    this.save(); this.log('info', 'system', null, `Live limits updated: ${this.liveProfiles().map(id => `${this.name(id)} $${this.lim(id).stake}`).join(', ') || 'no model on Live'}`);
  }
  // Models switched on for Live (removed models never trade).
  liveProfiles() { return this.ids().filter(id => this.limits.strategies[id]?.on && this.models.get(id)?.enabled); }
  stakeFor(id) { return this.lim(id).stake; }
  resume() { this.paused = null; this.save(); this.log('warn', 'system', null, 'Live pause lifted after a manual check on Polymarket.'); }

  // --------------------------------------------------------------- orders
  usage(profile = null) {
    const day = Math.floor(Date.now() / 86400000) * 86400;
    const rows = profile ? this.store.q("SELECT cost, pnl, settled_at, opened_at FROM trades WHERE mode='live' AND profile=?", profile)
      : this.store.q("SELECT cost, pnl, settled_at, opened_at FROM trades WHERE mode='live'");
    return { spentToday: rows.filter(r => r.opened_at >= day).reduce((s, r) => s + r.cost, 0),
      openCost: rows.filter(r => r.settled_at == null).reduce((s, r) => s + r.cost, 0),
      lossToday: -Math.min(0, rows.filter(r => r.settled_at != null && r.settled_at >= day).reduce((s, r) => s + r.pnl, 0)) };
  }
  canTrade(stake, profile = null) {
    if (!this.armed) return 'Live is switched off';
    if (!this.unlocked) return 'Signer is locked';
    if (this.paused) return 'Live paused: ' + this.paused.reason;
    if (this.pending) return 'Waiting for the previous live order';
    const u = this.usage(), L = this.limits;
    if (u.lossToday >= L.maxDailyLoss) return `Daily loss limit reached ($${u.lossToday.toFixed(2)})`;
    const unc = this.uncertainCost(); // orders without an answer count until Polymarket shows they did not fill
    if (u.spentToday + unc + stake > L.maxDailySpend) return 'Daily spend limit reached';
    if (u.openCost + unc + stake > L.maxOpenCost) return 'Open exposure limit reached';
    const S = L.strategies?.[profile];
    if (S) {
      if (!S.on) return 'Not switched on for Live';
      const p = this.usage(profile), name = this.name(profile);
      if (p.lossToday >= S.maxDailyLoss) return `${name} daily loss limit reached ($${p.lossToday.toFixed(2)})`;
      const pu = this.uncertainCost(profile);
      if (p.spentToday + pu + stake > S.maxDailySpend) return `${name} daily spend limit reached`;
      if (p.openCost + pu + stake > S.maxOpenCost) return `${name} open exposure limit reached`;
    }
    return null;
  }
  /** Returns {ok, shares, cost, avg, orderId} or {ok:false, reason, uncertain}. */
  async buy({ token, limit, stake, rate, minSize, deadline, label, profile = null }) {
    const block = this.canTrade(stake, profile);
    if (block) return { ok: false, reason: block };
    this.pending = { label, at: now() };
    try {
      const r = await this.call('buy', { token, limit, stake, rate, min_size: minSize, deadline }, 25000);
      this.uncertainStreak = 0; // Polymarket answered
      if (!r.accepted) return { ok: false, reason: `Order not filled (${r.code})` };
      if (!(r.shares > 0)) return { ok: false, reason: `Order accepted without a fill (${r.status})`, orderId: r.order_id };
      const t = now(); this.fills = this.fills.filter(f => f.at > t - 3600); this.fills.push({ token: String(token), shares: r.shares, at: t });
      return { ok: true, shares: r.shares, cost: r.gross, avg: r.gross / r.shares, orderId: r.order_id, status: r.status };
    } catch (e) {
      if (e.stage === 'post') {
        const n = ++this.uncertainStreak, u = { label, token, stake, profile, at: now() };
        this.uncertain.push(u); this.watchUncertain(u);
        if (n >= UNCERTAIN_PAUSE_AFTER) {
          this.paused = { reason: `${n} orders in a row got no answer from Polymarket (last: ${label})`, at: now(), kind: 'noAnswer', coins: [] }; this.armed = false; this.save();
          this.log('error', 'system', null, `LIVE PAUSED: ${this.paused.reason}. Check on Polymarket, then lift the pause.`);
        } else this.log('warn', 'system', null, `Live: no answer for the order ${label} (${n} of ${UNCERTAIN_PAUSE_AFTER} in a row before a pause) – Live continues; checking Polymarket for a fill.`);
        return { ok: false, reason: errText(e), uncertain: true };
      }
      return { ok: false, reason: errText(e) };
    } finally { this.pending = null; }
  }
  // A pause for orders without an answer lifts itself once EVERY such order is confirmed NOT filled
  // A found fill or an order that cannot be
  // confirmed keeps the pause. At most AUTO_RESUME_MAX automatic restarts per day, then the user lifts it.
  noteSwitchedOff(asset) { if (this.paused?.kind === 'noAnswer' && !this.paused.coins.includes(asset)) { this.paused.coins.push(asset); this.save(); } }
  maybeAutoResume() {
    const p = this.paused;
    if (!p || p.kind !== 'noAnswer' || p.unconfirmed || this.uncertain.length || !this.unlocked) return false;
    const day = Math.floor(now() / 86400);
    if (this.autoResumes.day !== day) this.autoResumes = { day, n: 0 };
    if (this.autoResumes.n >= AUTO_RESUME_MAX) {
      if (!p.limitLogged) { p.limitLogged = true; this.save(); this.log('warn', 'system', null, `Live stays paused: already restarted automatically ${AUTO_RESUME_MAX} times today – lift the pause by hand.`); }
      return false;
    }
    this.autoResumes.n++;
    const coins = p.coins || [];
    this.paused = null; this.uncertainStreak = 0; this.save();
    this.arm(true);
    this.log('warn', 'system', null, `LIVE RESUMED automatically: every order without an answer is confirmed NOT filled on Polymarket (restart ${this.autoResumes.n} of ${AUTO_RESUME_MAX} today).`);
    try { this.onAutoResume?.(coins); } catch (e) { this.log('error', 'system', null, 'Live: could not put the coins back in Live – ' + errText(e)); }
    return true;
  }
  uncertainCost(profile = null) { return this.uncertain.filter(u => !profile || u.profile === profile).reduce((s, u) => s + u.stake, 0); }
  // Did an order without an answer fill on Polymarket after all? true / false / null (could not check).
  // Buys on the same token that the desk already has (e.g. two models in the same round) do not count:
  // only shares beyond the desk's own answered fills mean the unanswered order filled.
  async checkFill(u) {
    if (!this.wallet) return null;
    try {
      const r = await fetch(`${DATA_API}/activity?user=${this.wallet}&limit=50`, { signal: AbortSignal.timeout(15000) });
      if (!r.ok) return null;
      const j = await r.json(), list = Array.isArray(j) ? j : j.data || [];
      return this.unknownFill(list, u);
    } catch { return null; }
  }
  unknownFill(list, u) {
    const tok = String(u.token), since = u.at - 60;
    const buys = list.filter(a => a.type === 'TRADE' && String(a.token_id ?? a.asset) === tok && Number(a.timestamp) >= since && String(a.side ?? 'BUY').toUpperCase() === 'BUY');
    const known = this.fills.filter(f => f.token === tok && f.at >= since);
    if (buys.some(a => !(Number(a.size) > 0))) return buys.length > known.length; // no size given: compare counts
    return buys.reduce((s, a) => s + Number(a.size), 0) - known.reduce((s, f) => s + f.shares, 0) > 0.01;
  }
  // Checks after 1, 3 and 10 minutes. A fill found = pause at once (the trade is missing from the desk).
  watchUncertain(u, i = 0) {
    const t = setTimeout(async () => {
      const filled = await this.fillCheck(u), last = i >= this.checkDelaysMs.length - 1, drop = () => { this.uncertain = this.uncertain.filter(x => x !== u); };
      if (filled === true) {
        drop();
        this.paused = { reason: `Order ${u.label} got no answer but DID fill on Polymarket – it is missing from the desk's trades`, at: now(), kind: 'fill' }; this.armed = false; this.save();
        this.log('error', 'system', null, `LIVE PAUSED: ${this.paused.reason}. Check on Polymarket, then lift the pause.`);
      } else if (filled === false && (i >= 1 || last)) {
        drop(); this.log('info', 'system', null, `Live: order ${u.label} that got no answer is confirmed NOT filled on Polymarket.`);
        this.maybeAutoResume();
      } else if (last) {
        drop(); this.log('warn', 'system', null, `Live: could not confirm on Polymarket whether order ${u.label} filled – check it there.`);
        if (this.paused?.kind === 'noAnswer') { this.paused.unconfirmed = true; this.save(); this.log('warn', 'system', null, 'Live stays paused: not every order without an answer could be confirmed on Polymarket.'); }
      } else this.watchUncertain(u, i + 1);
    }, this.checkDelaysMs[i]);
    t.unref?.();
  }
  view() {
    return { sdk: this.sdk, wallet: this.wallet, unlocked: this.unlocked, armed: this.armed, paused: this.paused, pending: this.pending, savedKey: this.savedKey, chainlinkKey: !!this.chainlinkKey,
      uncertainStreak: this.uncertainStreak, uncertain: this.uncertain.length, pauseAfter: UNCERTAIN_PAUSE_AFTER,
      limits: this.limits, liveProfiles: this.liveProfiles(), usage: this.usage(), usageBy: Object.fromEntries(this.ids().map(p => [p, this.usage(p)])), minStake: Object.fromEntries((this.models?.all?.() || []).filter(m => !m.locked).map(m => [m.id, minStakeFor(Math.max(m.order.maxPrice, m.order.maxLimit || 0))])),
      snapshot: this.snapshot, snapErr: this.snapErr };
  }
}
