// Axhorizon Polymarket Desk – local web UI + engine for the user's own models: paper trading, backtests and Live with the
// user's own Polymarket key (held by the separate signer process live_worker.py, never by this server's files).
import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync, statSync, readdirSync, mkdirSync, unlinkSync } from 'node:fs';
import { join, dirname, extname, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { setPriority, constants as osc } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { Store } from './lib/store.mjs';
import { ChainlinkFeed, BinanceFeed, ASSETS } from './lib/feeds.mjs';
import { FiveMinEngine } from './lib/fivemin.mjs';
import { Tape } from './lib/tape.mjs';
import { RedundantBooks } from './lib/clobws.mjs';
import { LiveBroker } from './lib/live.mjs';
import { SETTINGS, applySettings } from './lib/settings.mjs';
import { PriceEstimator } from './lib/estimate.mjs';
import { ModelBook, SIGNALS, SIDES, OPS, FNS, MATH, COINS, LIMITS, blankModel, validate, setUtcOffset } from './lib/models.mjs';
import * as pm from './lib/polymarket.mjs';
import { stats, equity } from './lib/analysis.mjs';
import { now, errText, getJson, BINANCE } from './lib/util.mjs';
import { DEFAULTS } from './lib/defaults.mjs';
import { startPhone } from './lib/phone.mjs';
import { Tunnel } from './lib/tunnel.mjs';
import { Relay } from './lib/relay.mjs';
import { saveSecret, loadSecret, dropSecret } from './lib/secret.mjs';
import { ClockWatch } from './lib/clock.mjs';
import { WakeFeed } from './lib/wake.mjs';
import { Updater, appVersion } from './lib/updater.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
// Where config.json and data/ live: the user's own folder when the Desk is installed (AXH_HOME, set by the
// desktop shell), the app folder when it runs from source.
const HOME = process.env.AXH_HOME || ROOT;
const BOOT = Date.now();
const merge = (a, b) => {
  if (Array.isArray(a) || typeof a !== 'object' || a === null) return b === undefined ? a : b;
  const o = { ...a };
  for (const k of Object.keys(b || {})) o[k] = k in a ? merge(a[k], b[k]) : b[k];
  return o;
};
const cfgPath = join(HOME, 'config.json');
if (!existsSync(cfgPath)) writeFileSync(cfgPath, JSON.stringify(DEFAULTS, null, 2));
const fileCfg = merge(DEFAULTS, JSON.parse(readFileSync(cfgPath, 'utf8')));
setUtcOffset(fileCfg.utcOffset);
const abs = p => isAbsolute(p) ? p : join(HOME, p);
mkdirSync(join(HOME, 'data'), { recursive: true });

const store = new Store(join(HOME, 'data', 'desk.sqlite'));
let round = store.currentRound();
if (!round) round = store.newRound('Round 1', fileCfg.startingBalance, {});
const cfg5 = structuredClone(fileCfg.fiveMin);

const listeners = new Set();
function log(level, bot, asset, message, data) {
  const e = store.event(level, bot, asset, message, data);
  for (const fn of listeners) fn(e);
}
const models = new ModelBook(join(HOME, 'data', 'models.json'), { log });
// Chainlink prices need Polymarket API credentials: those of the signer process's price-only key (see live_worker.py).
const chainlink = new ChainlinkFeed({ getAuth: refresh => live.priceAuth(refresh) }), binance = new BinanceFeed(), clob = new RedundantBooks();
// The desk's own price while Chainlink's stream is missing (no key): Binance, corrected by Polymarket's opening price every round.
const estimator = new PriceEstimator({ chainlink, binance, fetchOpening: async (a, start) => (await pm.event(`${a}-updown-5m-${start}`, true))?.eventMetadata?.priceToBeat ?? null, enabled: () => cfg5.freePrice !== false, log: m => log('warn', 'system', null, m) });
for (const f of [chainlink, binance, clob]) f.on('log', m => log('warn', 'system', null, m));
// PC clock vs exchange time (a wrong Windows clock makes every price look stale). AXH_TEST_CLOCK_SKEW_SEC only fakes a
// wrong clock for testing the warning.
const pcClock = new ClockWatch({ log, pcNow: () => Date.now() / 1000 + (Number(process.env.AXH_TEST_CLOCK_SKEW_SEC) || 0) });
pcClock.start();
const getRound = () => round;
const live = new LiveBroker({ root: ROOT, home: HOME, store, log, models });
// Market recording: started and stopped by the user (Backtest page → Recording); records every coin on
// Watch, Paper or LIVE (coins on Off are not recorded). On at start if it was on when the app closed.
let tape = null;
// Market wake-up per hour (Binance 1-minute bars of all coins), kept in data/wake-hours.json for live and the backtest.
const wake = new WakeFeed({ file: join(HOME, 'data', 'wake-hours.json'), getJson, host: BINANCE, log: m => log('warn', 'system', null, m) });
wake.start();
const five = new FiveMinEngine({ store, chainlink, binance, clob, models, live, cfg: cfg5, log, getRound, tape: null, wake, estimator });
function saveCfg(patch) { const cur = JSON.parse(readFileSync(cfgPath, 'utf8')); writeFileSync(cfgPath, JSON.stringify(Object.assign(cur, patch), null, 2)); Object.assign(fileCfg, patch); }
const recorder = {
  start() {
    if (tape?.active) return;
    const file = abs(fileCfg.tapeFile || 'data/tape.sqlite');
    tape = new Tape(file, { log, hz: fileCfg.tapeHz, keepDays: fileCfg.keepTapeDays }); five.tape = tape;
    saveCfg({ recordTape: true });
    log('info', 'system', null, `Recording started: coins on Watch, Paper or LIVE, ${fileCfg.tapeHz}/s from 3:30 to 0:30 left → ${fileCfg.tapeFile || 'data/tape.sqlite'}`);
  },
  stop() {
    if (!tape) return; const rows = tape.rows; tape.close(); tape = null; five.tape = null;
    saveCfg({ recordTape: false });
    log('info', 'system', null, `Recording stopped (${rows.toLocaleString('en-US')} samples this session).`);
  },
  view() {
    const file = abs(fileCfg.tapeFile || 'data/tape.sqlite'); let size = null; try { size = statSync(file).size + (existsSync(file + '-wal') ? statSync(file + '-wal').size : 0); } catch {}
    return { active: !!tape?.active, file: fileCfg.tapeFile || 'data/tape.sqlite', started: tape?.started ?? null, rows: tape?.rows ?? 0, hz: fileCfg.tapeHz, keepDays: fileCfg.keepTapeDays, sizeMB: size == null ? null : +(size / 1048576).toFixed(1), backtestTape: fileCfg.backtestTape };
  },
};
if (fileCfg.recordTape) recorder.start();
// Every coin in Live drops back to Paper when Live is switched off, locked or paused.
function stopLive(why) {
  for (const a of ASSETS) if (five.st[a].mode === 'live') five.setMode(a, 'paper');
  log('warn', 'system', null, `${why}: all Live coins are back on Paper.`);
}
// Phone link (Live page → Live control → Phone link): a token-protected page on this PC, reached from the phone through
// the fixed Axhorizon link (m.axhorizon.se, while signed in) or, as backup, a Cloudflare quick tunnel.
const phone = startPhone({ root: ROOT, home: HOME, port: fileCfg.phonePort || 8812, live, five, assets: ASSETS, store, models, log, stopLive,
  statusOf: m => modelStatus(m), liveTotals: () => results().live.models });
const tunnel = new Tunnel({ port: phone.port, log });
const relay = new Relay({ phonePort: phone.port, dataDir: join(HOME, 'data'), log,
  getTicket: desk => account.call('/v1/relay', { method: 'POST', body: JSON.stringify({ desk }) }) });
// Which way the phone reaches the Desk: the Axhorizon link whenever it works; Cloudflare when the Desk is not signed in,
// or after the Axhorizon link has been unreachable for 30 s – and off again once the Axhorizon link has been back 30 s.
// The phone link stays on across restarts (data/phone-on.txt) so a bookmarked link keeps working; Live itself is
// always off after a restart, as before.
const PHONE_ON = join(HOME, 'data', 'phone-on.txt');
const phoneLink = {
  want: existsSync(PHONE_ON), down: 0, cfTry: 0,
  start() { this.want = true; writeFileSync(PHONE_ON, '1'); this.tick(); },
  stop() { this.want = false; try { unlinkSync(PHONE_ON); } catch {} relay.stop(); tunnel.stop(); this.down = 0; },
  tick() {
    if (!this.want) return;
    const signedIn = account.status === 'signed-in' && !!account.token;
    if (signedIn) relay.start(); else if (relay.on) { relay.stop(); relay.reset(); }
    const now = Date.now();
    if (relay.status === 'on') {
      this.down = 0;
      if (tunnel.status !== 'off' && now - relay.since * 1000 > 30000) { tunnel.stop(); log('info', 'system', null, 'Phone link: the Axhorizon link is back – the Cloudflare backup is off.'); }
      return;
    }
    if (!this.down) this.down = now;
    if ((!signedIn || now - this.down > 30000) && !tunnel.proc && now - this.cfTry > 60000 && tunnel.available()) {
      this.cfTry = now; tunnel.start();
      log('info', 'system', null, signedIn ? 'Phone link: the Axhorizon link cannot be reached – using the Cloudflare backup.' : 'Phone link: using a Cloudflare link – sign in to Axhorizon for your fixed link.');
    }
  },
};
setInterval(() => phoneLink.tick(), 5000);
const phoneView = () => {
  const r = relay.view(), t = tunnel.view(), tok = phone.token();
  const via = r.status === 'on' && r.url ? 'axhorizon' : t.url ? 'cloudflare' : null;
  const link = via === 'axhorizon' ? `${r.url}/m#${tok}` : via ? `${t.url}/m#${tok}` : null;
  const status = !phoneLink.want ? 'off' : link ? 'on' : r.status === 'error' && t.status === 'error' ? 'error' : 'starting';
  return { status, via, link, error: via === 'axhorizon' ? null : r.error || t.error, relay: r.status, backup: t.status, available: t.available };
};
for (const sig of ['exit', 'SIGINT', 'SIGTERM']) process.on(sig, () => { try { tunnel.stop(); relay.stop(); } catch {} if (sig !== 'exit') process.exit(0); });
// Updates (Settings page → Updates): check GitHub for a newer release; install only when the user presses Update.
const updater = new Updater({ version: appVersion(ROOT), root: ROOT, home: HOME, feed: fileCfg.updateFeed || process.env.AXH_UPDATE_FEED, log,
  canStart: () => live.pending ? 'A Live order is being placed – try again in a few seconds' : live.uncertain.length ? 'A Live order is still waiting for an answer from Polymarket – try again shortly' : null,
  beforeInstall: v => { if (live.armed) { live.arm(false); stopLive(`Live switched off for the update to ${v}`); } } });
updater.start();
// After an automatic restart (every unanswered order confirmed NOT filled) the coins that were in Live go back to Live.
live.onAutoResume = coins => { const list = coins.filter(a => ASSETS.includes(a)); for (const a of (list.length ? list : ASSETS)) five.setMode(a, 'live'); };
log('info', 'system', null, `Desk started. Round "${round.name}". Models switched on: ${models.enabled().map(m => m.name).join(', ') || 'none'}.`);

// ----------------------------------------------------------------- settlement
async function settleLoop() {
  for (;;) {
    try {
      for (const mk of store.unresolvedMarkets(now() - 20).slice(0, 25)) {
        if (mk.kind !== '5m') continue;
        const ev = await pm.event(mk.slug, true); const m = ev?.markets?.[0];
        const outcome = pm.resolution(m);
        if (ev?.eventMetadata?.priceToBeat) store.setPriceToBeat(mk.slug, ev.eventMetadata.priceToBeat);
        if (outcome) store.resolveMarket(mk.slug, outcome, ev.eventMetadata?.finalPrice, ev.eventMetadata?.priceToBeat);
      }
      for (const t of store.openTrades()) {
        const mk = store.market(t.slug); if (!mk?.outcome) continue;
        const won = mk.outcome === t.side; store.settleTrade(t.id, won, now());
        const pnl = won ? t.shares - t.cost : -t.cost;
        log(won ? 'win' : 'loss', t.bot, t.asset, `${t.mode === 'live' ? 'LIVE ' : ''}${models.name(t.profile)}: ${won ? 'WIN' : 'LOSS'} ${pnl >= 0 ? '+' : '-'}$${Math.abs(pnl).toFixed(2)} (${t.side}, outcome ${mk.outcome}) ${t.slug}`);
      }
    } catch (e) { log('warn', 'system', null, 'Settlement waiting: ' + errText(e)); }
    await new Promise(r => setTimeout(r, 15000));
  }
}
settleLoop();

// --------------------------------------------------------------- views
let statCache = { at: 0 };
function results() {
  if (Date.now() - statCache.at < 1000) return statCache.v;
  const paper = store.trades(round.id, 'paper'), st = stats(paper, store.missCount(round.id, 'paper'));
  const lv = store.trades(null, 'live'), sl = stats(lv, store.missCount(null, 'live'));
  const ids = [...new Set([...models.all().map(m => m.id), ...paper.map(t => t.profile), ...lv.map(t => t.profile)])];
  const blank = { trades: 0, settled: 0, open: 0, wins: 0, pnl: 0, cost: 0 };
  const per = Object.fromEntries(ids.map(id => [id, { ...(st[`*|*|${id}`] || blank), cash: store.paperCash(round.id, id), adjusted: store.adjusted(round.id, id) }]));
  const perLive = Object.fromEntries(ids.filter(id => sl[`*|*|${id}`]).map(id => [id, sl[`*|*|${id}`]]));
  const v = { all: st.ALL || {}, models: per, live: { all: sl.ALL || {}, models: perLive }, startingBalance: round.starting_balance };
  statCache = { at: Date.now(), v }; return v;
}
const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
const lag = { maxMs: 0, p99Ms: 0, stalls: 0, worstMs: 0 };
let lastBeat = performance.now();
setInterval(() => { const n = performance.now(), drift = n - lastBeat - 100; lastBeat = n; if (drift > 500) { lag.stalls++; lag.worstMs = Math.max(lag.worstMs, Math.round(drift)); } }, 100);
setInterval(() => { lag.maxMs = Math.round(loop.max / 1e6); lag.p99Ms = Math.round(loop.percentile(99) / 1e6); loop.reset(); }, 10000);
let uiVer = { at: 0, v: 0 };
function uiVersion() {
  if (Date.now() - uiVer.at < 2000) return uiVer.v;
  let v = 0; try { for (const f of readdirSync(join(ROOT, 'public'))) v = Math.max(v, statSync(join(ROOT, 'public', f)).mtimeMs); } catch {}
  uiVer = { at: Date.now(), v }; return v;
}
const modelList = () => models.all().map(m => ({ id: m.id, name: m.name, color: m.color, enabled: m.enabled, locked: !!m.locked, window: m.locked ? null : m.window, status: modelStatus(m) }));
const marketTable = () => { try { return five.activityTable(); } catch { return null; } };   // chart header: market average over 1–24 h
const modelStatus = m => { try { return five.status(m); } catch { return null; } };   // a status problem never stops the state
function state() {
  return {
    t: now(), boot: BOOT, ui: uiVersion(), round: { id: round.id, name: round.name, started: round.started_at, startingBalance: round.starting_balance },
    feeds: { chainlink: { ...chainlink.info(), own: estimator.info() }, binance: binance.info(), clob: clob.info(), wake: wake.view(), books: { error: five.booksErr, polls: five.bookPolls }, engine: lag }, clock: pcClock.view(),
    assets: five.view(), market: { activity: marketTable() }, results: results(), models: modelList(), paperOff: cfg5.paperOff || [], account: account.view(), backtest: bt.view(), live: live.view(), recording: recorder.view(), phone: phoneView(), update: { ...updater.view(), notes: undefined },
  };
}

// --------------------------------------------------------------- backtest (child process)
const bt = {
  proc: null, status: 'idle', progress: null, result: null, error: null, started: null, ids: [],
  view() { return { status: this.status, progress: this.progress, error: this.error, started: this.started, ids: this.ids, hasResult: !!this.result }; },
  start(list, { from, to } = {}) {
    if (this.proc) throw new Error('A backtest is already running');
    const tapeFile = abs(fileCfg.backtestTape), db = abs(fileCfg.backtestDb);
    if (!existsSync(tapeFile)) throw new Error('No recording in that file yet – start the recording on the Backtest page');
    const jobFile = join(HOME, 'data', 'backtest-job.json');
    writeFileSync(jobFile, JSON.stringify({ models: list, tape: tapeFile, db, from, to, utcOffset: fileCfg.utcOffset }));
    Object.assign(this, { status: 'running', progress: null, result: null, error: null, started: now(), ids: list.map(m => m.id) });
    const p = spawn(process.execPath, [join(ROOT, 'tools', 'backtest.mjs'), jobFile], { cwd: ROOT, windowsHide: true });
    this.proc = p; let buf = '', err = '';
    p.stdout.on('data', c => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const x = JSON.parse(line); if (x.progress) this.progress = x.progress; if (x.result) this.result = x.result; } catch {} } });
    p.stderr.on('data', c => { err += c; });
    p.on('exit', code => {
      this.proc = null;
      if (this.status === 'stopped') return;
      if (this.result) { this.status = 'done'; log('info', 'system', null, `Backtest done: ${Object.values(this.result.models).map(m => `${m.name} ${m.trades} trades ${m.pnl >= 0 ? '+' : ''}${m.pnl.toFixed(2)} $`).join(' · ')}`); }
      else { this.status = 'error'; this.error = (err.trim().split('\n').pop() || `exit code ${code}`).slice(0, 300); }
    });
  },
  stop() { if (this.proc) { this.status = 'stopped'; this.proc.kill(); this.proc = null; } },
};

// --------------------------------------------------------------- model health (separate read-only process)
// tools/health.mjs compares what each model really bought (paper and Live) with the backtest on the recording and
// writes data/health.json. It runs at low priority every 15 minutes and on Refresh; it opens the databases read-only
// and has no access to Live. The models go to it on stdin, so locked models are never written to disk.
const health = {
  proc: null, at: null, error: null, started: null, lastSeconds: null,
  file: join(HOME, 'data', 'health.json'),
  view() { return { running: !!this.proc, started: this.started, error: this.error, lastSeconds: this.lastSeconds }; },
  run() {
    if (this.proc) return false;
    const list = models.all().filter(m => m.enabled !== false);
    const tapeFile = abs(fileCfg.backtestTape);
    const job = { models: list, db: abs(fileCfg.backtestDb), tape: existsSync(tapeFile) ? tapeFile : null, cache: join(HOME, 'data', 'health-cache.json'), out: this.file, utcOffset: fileCfg.utcOffset,
      liveLoss: Object.fromEntries(Object.entries(live.limits?.strategies || {}).map(([id, v]) => [id, v.maxDailyLoss ?? null])) };
    this.started = now(); this.error = null;
    const p = spawn(process.execPath, [join(ROOT, 'tools', 'health.mjs')], { cwd: ROOT, windowsHide: true });
    try { setPriority(p.pid, osc.priority.PRIORITY_BELOW_NORMAL); } catch {}
    this.proc = p; let out = '', err = '';
    p.stdout.on('data', c => { out += c; }); p.stderr.on('data', c => { err += c; });
    p.stdin.end(JSON.stringify(job));
    p.on('exit', code => {
      this.proc = null;
      if (code === 0) { try { this.lastSeconds = JSON.parse(out.trim().split('\n').pop()).seconds; } catch {} }
      else { this.error = (err.trim().split('\n').pop() || `exit code ${code}`).slice(0, 300); log('warn', 'system', null, 'Model health not updated: ' + this.error); }
    });
    return true;
  },
  read() { try { return JSON.parse(readFileSync(this.file, 'utf8')); } catch { return null; } },
};
setTimeout(() => health.run(), 90000);
setInterval(() => health.run(), 900000);

// --------------------------------------------------------------- Axhorizon account (axhorizon.se)
// Sign in with the same e-mail and password as on axhorizon.se. A strategy key issued by the site (valid for a set
// time) unlocks Axhorizon's models for the account; it is entered once and checked by the site, not by this PC.
// The models are kept in memory only, read again every 15 min, and disappear when the key expires or on sign-out.
// Protocol (axhorizon.se, api/index.php):
//   POST {ACCOUNT_SERVER}/v1/session {email, password}          -> {token, strategies, keyExpires}
//   POST {ACCOUNT_SERVER}/v1/unlock  {key}       + Bearer token -> {ok, keyExpires}
//   GET  {ACCOUNT_SERVER}/v1/models              + Bearer token -> {models: [model, ...], keyExpires}
// The account service is always axhorizon.se – users never set an address.
const ACCOUNT_SERVER = process.env.AXH_ACCOUNT_TEST_SERVER || 'https://axhorizon.se/api'; // the variable is only for the local test site
// "Keep me signed in": the session token from axhorizon.se (never the password) is saved encrypted for this Windows
// user in data/account.dpapi and used again at the next start. It lasts as long as the site's session (30 days).
const ACCOUNT_FILE = join(HOME, 'data', 'account.dpapi');
const account = {
  email: null, token: null, status: 'signed-out', message: null, timer: null, keyExpires: null, remembered: false,
  view() { return { email: this.email, status: this.status, message: this.message, server: true, models: (models.remote || []).length, keyExpires: this.keyExpires, remembered: this.remembered }; },
  async call(path, opts = {}) {
    // X-Desk-Version lets the service leave out rule signals this version does not know yet.
    const r = await fetch(ACCOUNT_SERVER + path, { ...opts, headers: { 'Content-Type': 'application/json', 'X-Desk-Version': appVersion(ROOT), ...(this.token ? { Authorization: 'Bearer ' + this.token } : {}), ...(opts.headers || {}) }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 && this.token) this.signOut(j.error || 'Signed out by axhorizon.se – sign in again.');
    if (!r.ok) throw new Error(j.error || `axhorizon.se answered ${r.status}`);
    return j;
  },
  describe(n) {
    if (!this.keyExpires) return 'Signed in. Enter a strategy key to unlock Axhorizon models.';
    const until = new Date(this.keyExpires * 1000).toISOString().slice(0, 10);
    return `${n} Axhorizon model${n === 1 ? '' : 's'} loaded – switch them on on the Account or Models page. Key valid until ${until}.`;
  },
  async loadModels() {
    const had = (models.remote || []).length;
    const j = await this.call('/v1/models'); const was = new Map((models.remote || []).map(m => [m.id, m.enabled]));
    models.setRemote(j.models || []); this.keyExpires = j.keyExpires || null;
    for (const m of models.remote) if (was.has(m.id)) m.enabled = was.get(m.id);
    if (had && !models.remote.length) log('warn', 'system', null, 'Axhorizon models removed: the strategy key has expired or was revoked. A new key is needed.');
    this.message = this.describe(models.remote.length);
    statCache.at = 0; return models.remote.length;
  },
  async signIn(email, password, remember = true) {
    email = String(email || '').trim().slice(0, 160); password = String(password || '');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter the e-mail address of your Axhorizon account');
    if (!password) throw new Error('Enter your password (the same as on axhorizon.se)');
    const j = await this.call('/v1/session', { method: 'POST', body: JSON.stringify({ email, password }) });
    this.token = j.token; this.email = email; this.status = 'signed-in'; this.phoneSent = undefined; relay.reset();
    const n = await this.loadModels();
    log('info', 'system', null, `Signed in to Axhorizon as ${email}` + (n ? `: ${n} model(s) loaded (kept in memory only).` : '.'));
    this.refresh();
    if (remember) {
      try { await saveSecret(ACCOUNT_FILE, { email, token: j.token, expires: j.expires || null }); this.remembered = true; log('info', 'system', null, 'Axhorizon sign-in remembered on this PC (encrypted for your Windows user) – the Desk signs in by itself at the next start.'); }
      catch (e) { this.remembered = false; log('warn', 'system', null, 'The sign-in could not be remembered: ' + errText(e)); }
    } else { dropSecret(ACCOUNT_FILE); this.remembered = false; }
  },
  refresh() { clearInterval(this.timer); this.timer = setInterval(() => this.loadModels().catch(e => log('warn', 'system', null, 'Axhorizon models not refreshed: ' + errText(e))), 900000); },
  // At start: sign in again with the remembered session, if there is one.
  async restore() {
    let s; try { s = await loadSecret(ACCOUNT_FILE); } catch (e) { log('warn', 'system', null, 'Remembered Axhorizon sign-in could not be read – sign in again: ' + errText(e)); dropSecret(ACCOUNT_FILE); return; }
    if (!s?.token) return;
    if (s.expires && s.expires < now()) { dropSecret(ACCOUNT_FILE); this.message = 'The remembered sign-in has expired – sign in again.'; return; }
    Object.assign(this, { token: s.token, email: s.email, status: 'signed-in', remembered: true });
    try { const n = await this.loadModels(); log('info', 'system', null, `Signed in to Axhorizon as ${s.email} (remembered)` + (n ? `: ${n} model(s) loaded.` : '.')); }
    catch (e) { if (!this.token) return; this.message = 'axhorizon.se did not answer – the Desk tries again every 15 min.'; log('warn', 'system', null, 'Axhorizon models not loaded yet: ' + errText(e)); }
    if (this.token) this.refresh();
  },
  async unlock(key) {
    key = String(key || '').trim();
    if (!this.token) throw new Error('Sign in first');
    if (!key) throw new Error('Enter your strategy key');
    await this.call('/v1/unlock', { method: 'POST', body: JSON.stringify({ key }) });
    const n = await this.loadModels();
    log('info', 'system', null, `Strategy key accepted: ${n} Axhorizon model(s) loaded (kept in memory only).`);
  },
  // Mobile desk on axhorizon.se: while signed in, the Desk tells the site its current phone link (the fixed Axhorizon
  // link, or the Cloudflare backup, + secret), so Account → Mobile desk on the site opens this Desk's phone page. Sent when the link changes and every
  // 15 min; null when the phone link is off. The phone page itself talks to this PC directly, never through the site.
  phoneSent: undefined, phoneAt: 0,
  async syncPhone() {
    if (!this.token || this.status !== 'signed-in') return;
    const link = phoneView().link || null;
    if (link === this.phoneSent && Date.now() - this.phoneAt < 900000) return;
    this.phoneSent = link; this.phoneAt = Date.now();
    try { await this.call('/v1/phone', { method: 'POST', body: JSON.stringify({ link }) }); }
    catch (e) { if (this.token && !/answered 404|Unknown request/.test(e.message)) log('warn', 'system', null, 'The phone link could not be sent to axhorizon.se: ' + errText(e)); }
  },
  signOut(message = null) {
    // A sign-out from this Desk also takes its phone link off the site (the request is built before the token goes).
    if (message == null && this.token && this.phoneSent) this.call('/v1/phone', { method: 'POST', body: JSON.stringify({ link: null }) }).catch(() => {});
    this.phoneSent = undefined;
    clearInterval(this.timer); this.email = null; this.token = null; this.status = 'signed-out'; this.message = message; this.keyExpires = null;
    dropSecret(ACCOUNT_FILE); this.remembered = false;
    models.setRemote([]); statCache.at = 0; log('info', 'system', null, 'Signed out of Axhorizon – Axhorizon models removed.');
  },
};

// ----------------------------------------------------------------------- HTTP
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const send = (res, code, body, type = 'application/json; charset=utf-8') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body)); };
const body = req => new Promise(r => { let s = ''; req.on('data', c => (s += c)); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'), p = url.pathname;
  try {
    if (req.method === 'GET' && p === '/api/state') return send(res, 200, state());
    if (req.method === 'GET' && p === '/api/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      const push = () => res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
      const onLog = e => res.write(`event: log\ndata: ${JSON.stringify(e)}\n\n`);
      push(); const iv = setInterval(push, 250); listeners.add(onLog);
      req.on('close', () => { clearInterval(iv); listeners.delete(onLog); });
      return;
    }
    if (req.method === 'GET' && p === '/api/trades') {
      const mode = url.searchParams.get('mode') === 'live' ? 'live' : 'paper';
      let t = store.trades(round.id, mode);
      const a = url.searchParams.get('asset'); if (a && a !== 'all') t = t.filter(x => x.asset === a);
      return send(res, 200, { trades: t.reverse(), equity: equity(store.trades(round.id, mode)) });
    }
    if (req.method === 'GET' && p === '/api/events') {
      const sp = url.searchParams;
      return send(res, 200, store.events({ asset: sp.get('asset'), level: sp.get('level'), q: sp.get('q'), before: Number(sp.get('before')) || null, limit: 300 }));
    }
    if (req.method === 'GET' && p === '/api/price') return send(res, 200, five.head(url.searchParams.get('asset') || 'btc'));
    if (req.method === 'GET' && p === '/api/chart') return send(res, 200, five.chart(url.searchParams.get('asset') || 'btc', url.searchParams.get('range') || 'round', round.id));
    if (req.method === 'GET' && p === '/api/config') return send(res, 200, { round: { ...round }, fiveMin: cfg5, rounds: store.rounds(), tape: { record: fileCfg.recordTape !== false, hz: fileCfg.tapeHz, keepDays: fileCfg.keepTapeDays, backtestTape: fileCfg.backtestTape } });
    if (req.method === 'GET' && p === '/api/export.csv') {
      const mode = url.searchParams.get('mode') === 'live' ? 'live' : 'paper';
      const t = store.trades(round.id, mode);
      const cols = ['id', 'mode', 'order_id', 'asset', 'profile', 'slug', 'side', 'opened_at', 'expiry', 'remaining', 'decision_ask', 'avg_price', 'shares', 'cost', 'fees', 'p_model', 'p_market', 'edge', 'settled_at', 'won', 'payout', 'pnl', 'sold_shares', 'sold_proceeds', 'sold_at'];
      const csv = [[...cols, 'model'].join(',')].concat(t.map(r => [...cols.map(c => r[c] ?? ''), JSON.stringify(models.name(r.profile))].join(','))).join('\n');
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${mode === 'live' ? 'live-trades' : 'paper-trades-round' + round.id}.csv"` });
      return res.end(csv);
    }
    // ---- live
    if (req.method === 'POST' && p.startsWith('/api/live/')) {
      const b = await body(req), act = p.slice(10);
      if (act === 'wallet') await live.setWallet(String(b.wallet || '').trim());
      else if (act === 'unlock') { const key = String(b.key || '').trim(); b.key = null; await live.unlock(key, !!b.remember); }
      else if (act === 'forget') await live.forgetKey();
      else if (act === 'chainlink-key') { const key = String(b.key || '').trim(); b.key = null; await live.setChainlinkKey(key); chainlink.reconnect('reconnects with the new Chainlink API key'); }
      else if (act === 'lock') { await live.lock(); stopLive('Signer locked'); }
      else if (act === 'arm') { live.arm(!!b.on); if (!b.on) stopLive('Live switched off'); }
      else if (act === 'limits') live.setLimits(b);
      else if (act === 'resume') live.resume();
      else if (act === 'refresh') await live.refresh();
      else return send(res, 400, { error: 'Unknown action' });
      return send(res, 200, { ok: true, live: live.view() });
    }
    // ---- settings: every setting of the desk, adjustable by the user
    if (req.method === 'GET' && p === '/api/settings') return send(res, 200, { settings: SETTINGS, values: JSON.parse(readFileSync(cfgPath, 'utf8')), defaults: DEFAULTS });
    if (req.method === 'POST' && p === '/api/settings') {
      const b = await body(req), cur = JSON.parse(readFileSync(cfgPath, 'utf8'));
      const { next, restart } = applySettings(merge(DEFAULTS, cur), b.values || {});
      writeFileSync(cfgPath, JSON.stringify(next, null, 2));
      const wasRec = !!tape?.active, fileChanged = (cur.tapeFile || 'data/tape.sqlite') !== next.tapeFile || cur.tapeHz !== next.tapeHz;
      Object.assign(fileCfg, next); Object.assign(cfg5, next.fiveMin);   // engine settings apply at once; the rest at the next start
      setUtcOffset(next.utcOffset);
      if (tape) tape.keepDays = next.keepTapeDays;
      if (next.recordTape && (!wasRec || fileChanged)) { recorder.stop(); recorder.start(); } else if (!next.recordTape && wasRec) recorder.stop();
      log('info', 'system', null, `Settings saved${restart.length ? ` – restart the app for: ${restart.join(', ')}` : ''}.`);
      return send(res, 200, { ok: true, restart });
    }
    // ---- recording
    // ---- phone link
    if (req.method === 'POST' && p === '/api/phone/start') { phoneLink.start(); return send(res, 200, { ok: true, phone: phoneView() }); }
    if (req.method === 'POST' && p === '/api/phone/stop') { phoneLink.stop(); return send(res, 200, { ok: true, phone: phoneView() }); }
    if (req.method === 'POST' && p === '/api/phone/renew') { phone.renew(); return send(res, 200, { ok: true, phone: phoneView() }); }
    if (req.method === 'POST' && p === '/api/recording') { const b = await body(req); if (b.on) recorder.start(); else recorder.stop(); return send(res, 200, { ok: true, recording: recorder.view() }); }
    // ---- models
    if (req.method === 'GET' && p === '/api/models') return send(res, 200, { models: models.list, member: (models.remote || []).map(m => ({ id: m.id, name: m.name, color: m.color, enabled: m.enabled, locked: true })), signals: SIGNALS, sides: SIDES, ops: OPS, fns: FNS, math: MATH, coins: COINS, limits: LIMITS, blank: blankModel(models.list.length + 1) });
    if (req.method === 'POST' && p === '/api/models') { const m = models.upsert(await body(req)); statCache.at = 0; return send(res, 200, { ok: true, model: m }); }
    // Models on Paper: the models ticked off here trade nothing on paper (Live has its own ticks under Live control).
    if (req.method === 'POST' && p === '/api/paper-models') {
      const b = await body(req), off = [...new Set((Array.isArray(b.off) ? b.off : []).map(String).filter(x => x && x.length <= 64))];
      const cur = JSON.parse(readFileSync(cfgPath, 'utf8')); cur.fiveMin = { ...(cur.fiveMin || {}), paperOff: off };
      writeFileSync(cfgPath, JSON.stringify(cur, null, 2)); cfg5.paperOff = off; fileCfg.fiveMin = { ...(fileCfg.fiveMin || {}), paperOff: off };
      const on = modelList().filter(m => m.enabled && !off.includes(m.id)).map(m => m.name);
      log('info', 'system', null, `Models on Paper saved: ${on.join(', ') || 'none'}`); statCache.at = 0;
      return send(res, 200, { ok: true, paperOff: off });
    }
    if (req.method === 'POST' && p === '/api/models/delete') { const { id } = await body(req); if (live.liveProfiles().includes(String(id))) return send(res, 400, { error: 'Switch the model off for Live first (Live → Live control → Models on Live)' }); models.remove(String(id)); statCache.at = 0; return send(res, 200, { ok: true }); }
    // ---- backtest
    if (req.method === 'GET' && p === '/api/backtest') return send(res, 200, { ...bt.view(), result: bt.result });
    if (req.method === 'POST' && p === '/api/backtest') {
      const b = await body(req);
      const list = (Array.isArray(b.models) ? b.models : []).map(validate);
      if (!list.length) return send(res, 400, { error: 'Pick at least one model' });
      const days = Number(b.days) || 0; bt.start(list, { from: days ? now() - days * 86400 : 0 });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/backtest/stop') { bt.stop(); return send(res, 200, { ok: true }); }
    // ---- model health (read-only statistics)
    if (req.method === 'GET' && p === '/api/health') {
      const d = health.read(), ids = new Set(models.all().map(m => m.id));
      if (d) for (const k of Object.keys(d.modes || {})) d.modes[k] = d.modes[k].filter(m => ids.has(m.id));
      return send(res, 200, { ...health.view(), data: d });
    }
    if (req.method === 'GET' && p === '/api/update') return send(res, 200, updater.view());
    if (req.method === 'POST' && p === '/api/update/check') return send(res, 200, await updater.check());
    if (req.method === 'POST' && p === '/api/update/install') { updater.update().catch(e => log('warn', 'system', null, 'Update not installed: ' + errText(e))); await new Promise(z => setTimeout(z, 300)); return send(res, 200, updater.view()); }
    if (req.method === 'POST' && p === '/api/health/refresh') return send(res, 200, { ok: true, started: health.run() });
    // ---- Axhorizon account (sign-in + strategy key)
    if (req.method === 'POST' && p === '/api/account/signin') { const b = await body(req); await account.signIn(b.email, b.password, b.remember !== false); return send(res, 200, { ok: true, account: account.view() }); }
    if (req.method === 'POST' && p === '/api/account/unlock') { const b = await body(req); await account.unlock(b.key); return send(res, 200, { ok: true, account: account.view() }); }
    if (req.method === 'POST' && p === '/api/account/signout') { account.signOut(); return send(res, 200, { ok: true, account: account.view() }); }
    // ---- coins, rounds, balances
    if (req.method === 'POST' && p === '/api/mode') {
      const { target, mode } = await body(req);
      if (target === 'all5m' || target === 'all') for (const a of ASSETS) five.setMode(a, mode);
      else if (ASSETS.includes(target)) five.setMode(target, mode);
      else return send(res, 400, { error: 'Unknown coin' });
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/round') {
      const { name, startingBalance } = await body(req);
      const bal = startingBalance == null || startingBalance === '' ? fileCfg.startingBalance : Number(startingBalance);
      if (!(bal > 0 && bal <= 1e6)) return send(res, 400, { error: 'Start balance must be between $1 and $1,000,000' });
      round = store.newRound(String(name || `Round ${store.rounds().length + 1}`).slice(0, 60), Math.round(bal * 100) / 100, {});
      statCache.at = 0;
      log('info', 'system', null, `New round "${round.name}" started: every model starts with $${round.starting_balance}.`);
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && p === '/api/balance') {
      const { model, balance } = await body(req), b = Number(balance);
      if (!models.get(model)) return send(res, 400, { error: 'Unknown model' });
      if (!(b >= 0 && b <= 1e6)) return send(res, 400, { error: 'Balance must be between $0 and $1,000,000' });
      const cur = store.paperCash(round.id, model), amount = Math.round((b - cur) * 100) / 100;
      if (amount) store.adjust(round.id, model, amount, 'manual');
      statCache.at = 0;
      log('info', 'system', null, `${models.name(model)}: paper balance set by hand $${cur.toFixed(2)} → $${b.toFixed(2)}.`);
      return send(res, 200, { ok: true, amount });
    }
    const file = join(ROOT, 'public', p === '/' ? 'index.html' : p.replace(/\.\./g, ''));
    if (req.method === 'GET' && existsSync(file) && statSync(file).isFile()) return send(res, 200, readFileSync(file), MIME[extname(file)] || 'application/octet-stream');
    send(res, 404, { error: 'Not found' });
  } catch (e) { send(res, 400, { error: errText(e) }); }
});
server.listen(fileCfg.port, '127.0.0.1', () => console.log(`Axhorizon Polymarket Desk on http://localhost:${fileCfg.port}`));
account.restore().catch(e => log('warn', 'system', null, 'Remembered sign-in: ' + errText(e)));
setInterval(() => account.syncPhone(), 10000);   // phone link → axhorizon.se (Account → Mobile desk)
