// Tests for the user-model rules (lib/models.mjs) and the backtest on a tiny synthetic recording.
import { validate, evaluate, signalValues, blankModel, ModelBook, carry, cond, term, frameSource, publicWait, lookback, condText, marketActivity } from '../lib/models.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
const ROOT = fileURLToPath(new URL('..', import.meta.url));

// ---- validation
const m = validate({ ...blankModel(1), name: ' Test ', side: 'spot', window: { from: 250, to: 150 },
  conditions: [{ signal: 'price', op: '>=', value: 0.6 }, { signal: 'price', op: '<', value: 0.9 }, { signal: 'spotSigma', op: '>=', value: 0.5 }, { signal: 'spreadCents', op: '<=', value: 3 }],
  order: { stake: 6, extraCents: 3, maxPrice: 0.98, fillShare: 0.25, minSpend: 5, confirmSeconds: 1 } });
ok(m.name === 'Test' && m.conditions.length === 4, 'validate trims the name and keeps the signals');
const bad = f => { try { validate(f({ ...blankModel(1) })); return false; } catch { return true; } };
ok(bad(x => ({ ...x, name: '' })), 'a model needs a name');
ok(bad(x => ({ ...x, side: 'moon' })), 'unknown side is rejected');
ok(bad(x => ({ ...x, window: { from: 100, to: 200 } })), 'window must start before it ends');
ok(bad(x => ({ ...x, conditions: [{ signal: 'nope', op: '>=', value: 1 }] })), 'unknown signal is rejected');
ok(bad(x => ({ ...x, order: { ...x.order, maxPrice: 1.5 } })), 'max price above 0.99 is rejected');

// ---- evaluation (sigma 1e-4, 200 s left → 1σ = 0.1414 %; spot +0.20 % = 1.41σ)
const bk = (bid, ask, bids = [[bid, 600]], asks = [[ask, 600]]) => ({ bid, ask, bids, asks });
const d = { remaining: 200, k: 100, cl: 100.2, sigma: 1e-4, pUp: 0.9, midUp: 0.86, momBps: 3, momZ: 1, bookUp: bk(0.86, 0.87), bookDown: bk(0.12, 0.14, [[0.12, 400]]) };
let e = evaluate(m, d, { rate: 0.07, tick: 0.01 });
ok(e.go && e.side === 'Up' && Math.abs(e.limit - 0.90) < 1e-9 && e.stake === 6, 'buys the spot side, limit ask + 3 c');
{ // the limit is sent exactly on the tick grid (0.94, never 0.9400000000000001 – Polymarket refuses that)
  const lm = validate({ ...m, conditions: [], order: { ...m.order, extraCents: 2, maxPrice: 0.99 } }); const offGrid = [];
  for (let c = 30; c <= 98; c++) { const ask = c / 100, x = evaluate(lm, { ...d, bookUp: bk(ask - 0.01, ask) }, { rate: 0.07, tick: 0.01 }); const want = Math.min(0.99, (c + 2) / 100).toFixed(2); if (!x.go || String(x.limit) !== String(+want)) offGrid.push(ask + '→' + x.limit); }
  ok(!offGrid.length, 'every limit from ask 0.30 to 0.98 is written exactly on the 0.01 grid ' + offGrid.join(' '));
  const fine = evaluate(lm, { ...d, bookUp: bk(0.93, 0.931) }, { rate: 0.07, tick: 0.001 });
  ok(fine.go && String(fine.limit) === String(Math.round(fine.limit * 1000) / 1000) && String(fine.limit).length <= 5, 'with a 0.001 tick the limit is written exactly too (' + fine.limit + ')');
}
ok(Math.abs(e.values.spotSigma - 1.414) < 0.01 && Math.abs(e.values.price - (0.87 + 0.07 * 0.87 * 0.13)) < 1e-9 && Math.abs(e.values.buyerShare - 60) < 1e-9, 'signal values: σ distance, price incl. fee, buyer share');
ok(/Waiting for 4:10/.test(evaluate(m, { ...d, remaining: 260 }).wait) && /Window closed/.test(evaluate(m, { ...d, remaining: 140 }).wait), 'window is respected');
ok(/Spot vs price to beat/.test(evaluate(m, { ...d, cl: 100.05 }).wait), '0.35σ fails the σ rule');
ok(/Spread/.test(evaluate(m, { ...d, bookUp: bk(0.83, 0.87) }).wait), '4 c spread fails');
ok(/Price incl. fee/.test(evaluate(m, { ...d, bookUp: bk(0.89, 0.90) }).wait), 'price incl. fee at 0.90 or more fails');
e = evaluate(m, { ...d, cl: 99.8, midUp: 0.14, bookUp: bk(0.12, 0.14), bookDown: bk(0.86, 0.87) });
ok(e.go && e.side === 'Down', 'buys Down when spot is below the price to beat');
const fav = validate({ ...m, side: 'favourite' }), bin = validate({ ...m, side: 'binance', conditions: [] }), mdl = validate({ ...m, side: 'model', conditions: [] });
ok(evaluate(fav, { ...d, cl: 99.9 }).side === 'Up' && evaluate(bin, { ...d, momBps: -2 }).side === 'Down' && evaluate(mdl, d).side === 'Up', 'side choices: favourite, Binance, model');
ok(/no data/.test(evaluate(validate({ ...m, conditions: [{ signal: 'spotMove10s', op: '>=', value: 0 }] }), d).wait), 'a signal without data waits');
const v = signalValues({ ...d, clAgo: () => 100.1 }, 'Down', 0.07);
ok(v.spotSigma < 0 && v.spotMove10s < 0 && v.binanceMove === -3, 'values are signed for the chosen side');

// ---- model book
mkdirSync(join(ROOT, 'data'), { recursive: true }); const dir = mkdtempSync(join(ROOT, 'data', 'test-'));   // temp files stay next to the app
const book = new ModelBook(join(dir, 'models.json'));
ok(book.list.length === 1 && /Example/.test(book.list[0].name), 'a first start creates one example model');
const added = book.upsert({ ...m, id: undefined, name: 'Second' });
ok(book.list.length === 2 && book.get(added.id).name === 'Second', 'add a model');
book.upsert({ ...added, name: 'Renamed', enabled: false });
ok(book.get(added.id).name === 'Renamed' && !book.enabled().some(x => x.id === added.id), 'edit and switch off');
book.remove(added.id);
ok(book.list.length === 1 && JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')).models.length === 1, 'remove a model (saved to disk)');

// ---- backtest on a synthetic recording: one Up market that wins, one Down market the model skips
const tp = join(dir, 'tape.sqlite'), db = join(dir, 'desk.sqlite');
const T = new DatabaseSync(tp); T.exec('PRAGMA synchronous=OFF');
T.exec('CREATE TABLE tape(t REAL, asset TEXT, start INTEGER, rem REAL, k REAL, ksrc TEXT, cl REAL, cl_age REAL, bin REAL, mom_bps REAL, mom_z REAL, sigma REAL, p_up REAL, mid_up REAL, bid_up REAL, ask_up REAL, bid_dn REAL, ask_dn REAL, rate REAL, tick REAL, book TEXT, wait TEXT)');
const ins = T.prepare('INSERT INTO tape VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const B = JSON.stringify({ ua: [[0.87, 600]], ub: [[0.86, 600]], da: [[0.14, 400]], db: [[0.12, 400]] });
for (const [start, cl] of [[1000200, 100.2], [1000500, 100.05]]) for (let rem = 215; rem >= 170; rem -= 0.5)
  ins.run(start + 300 - rem, 'btc', start, rem, 100, 'official', cl, 1, null, 3, 1, 1e-4, 0.9, 0.86, 0.86, 0.87, 0.12, 0.14, 0.07, 0.01, B, null);
const Dd = new DatabaseSync(db); Dd.exec('PRAGMA synchronous=OFF');
Dd.exec("CREATE TABLE markets(slug TEXT PRIMARY KEY, asset TEXT, kind TEXT, start REAL, expiry REAL, condition TEXT, price_to_beat REAL, final_price REAL, own_opening REAL, outcome TEXT, resolved_at REAL)");
Dd.prepare("INSERT INTO markets(slug, asset, kind, start, expiry, outcome) VALUES (?,?,?,?,?,?)").run('btc-updown-5m-1000200', 'btc', '5m', 1000200, 1000500, 'Up');
Dd.prepare("INSERT INTO markets(slug, asset, kind, start, expiry, outcome) VALUES (?,?,?,?,?,?)").run('btc-updown-5m-1000500', 'btc', '5m', 1000500, 1000800, 'Down');
T.close(); Dd.close();
writeFileSync(join(dir, 'job.json'), JSON.stringify({ models: [m], tape: tp, db }));
const lines = execFileSync(process.execPath, [join(ROOT, 'tools', 'backtest.mjs'), join(dir, 'job.json')], { encoding: 'utf8' }).trim().split('\n');
const res = JSON.parse(lines[lines.length - 1]).result.models[m.id];
ok(res.trades === 1 && res.wins === 1 && res.last[0].side === 'Up', 'backtest buys the 1.41σ market and skips the 0.35σ one');
ok(Math.abs(res.cost - 6) < 0.01 && Math.abs(res.pnl - (res.last[0].shares - res.cost)) < 0.02 && res.last[0].avg > 0.87 && res.last[0].avg < 0.89, 'backtest fill: $6 at 0.87 + fee, win pays the shares');

// ---- member models: in memory only, run like models, never saved or removable
const { LiveBroker, minStakeFor } = await import('../lib/live.mjs');
const { Store } = await import('../lib/store.mjs');
const { applySettings } = await import('../lib/settings.mjs');
const { DEFAULTS } = await import('../lib/defaults.mjs');
book.setRemote([{ ...m, id: 'abc', name: 'Member model', enabled: true }]);
ok(book.enabled().some(x => x.id === 'ax_abc' && x.locked) && !readFileSync(join(dir, 'models.json'), 'utf8').includes('Member model'), 'member models run but are never written to disk');
let threw = false; try { book.remove('ax_abc'); } catch { threw = true; }
book.upsert({ id: 'ax_abc', enabled: false });
ok(threw && !book.enabled().some(x => x.id === 'ax_abc') && book.get('ax_abc').conditions.length === 4, 'member models cannot be removed, only switched off');
book.setRemote([{ ...m, id: 'good', name: 'Good', enabled: true }, { ...m, id: 'newer', name: 'Newer', conditions: [{ signal: 'signalFromTheFuture', op: '>=', value: 1 }] }]);
ok(book.remote.length === 1 && book.remote[0].id === 'ax_good', 'a member model this version cannot read is left out, the others still load');
book.setRemote([]);
ok(!book.get('ax_abc'), 'sign-out removes member models');

// ---- Live limits per model
const st = new Store(join(dir, 'live.sqlite'));
const lb = new LiveBroker({ root: dir, store: st, log: () => {}, models: book, spawnWorker: false });
const ex = book.list[0];
threw = false; try { lb.setLimits({ strategies: { [ex.id]: { on: true, stake: 2 } } }); } catch { threw = true; }
ok(threw && minStakeFor(0.7) === 3.61, 'Live stake must cover 5 shares at the model\'s max price');
lb.setLimits({ strategies: { [ex.id]: { on: true, stake: 5 } }, maxDailySpend: 50 });
ok(lb.liveProfiles().join() === ex.id && lb.stakeFor(ex.id) === 5 && lb.limits.maxDailySpend === 50, 'a model can be switched on for Live with its own stake');
ok(lb.canTrade(5, ex.id) === 'Live is switched off', 'nothing is sent while Live is off');
lb.unlocked = true; lb.arm(true);
ok(lb.canTrade(5, ex.id) === null && /Not switched on/.test(lb.canTrade(5, 'other') || 'Not switched on'), 'armed: the ticked model may trade');
lb.arm(false);

// ---- settings
const r1 = applySettings(structuredClone(DEFAULTS), { 'fiveMin.sigmaFloor': 0.5, tapeHz: 4, keepTapeDays: 7, port: 8811 });
ok(r1.next.fiveMin.sigmaFloor === 0.5e-4 && r1.next.tapeHz === 4 && r1.restart.length === 1, 'settings: scaled values, restart list');
threw = false; try { applySettings(structuredClone(DEFAULTS), { tapeHz: 99 }); } catch { threw = true; }
ok(threw, 'settings: out-of-range values are refused');

// ---- follow-on (carrySeconds): a signal that began in the window may buy up to N s after it, unbroken, same side
{
  const mc = validate({ ...m, window: { from: 250, to: 150 }, order: { ...m.order, carrySeconds: 15 } });
  ok(validate(m).order.carrySeconds === 0 && mc.order.carrySeconds === 15, 'follow-on: off by default, kept when set');
  ok(evaluate(m, { ...d, remaining: 145 }).wait === 'Window closed', 'follow-on off: closed right after the window');
  const late = evaluate(mc, { ...d, remaining: 145 }), out = evaluate(mc, { ...d, remaining: 134 });
  ok(late.go && late.late && out.wait === 'Window closed', 'follow-on 15 s: evaluates up to 15 s past the window, then closes');
  const ch = {}, inside = evaluate(mc, { ...d, remaining: 152 });
  ok(carry(ch, 'k', inside).go && carry(ch, 'k', late).go && carry(ch, 'k', late).carried, 'follow-on: a signal from inside the window keeps going after it');
  const ch2 = {};
  ok(!carry(ch2, 'k', late).go, 'follow-on: a signal that first appears after the window never buys');
  const ch3 = {}; carry(ch3, 'k', inside); carry(ch3, 'k', { go: false });
  ok(!carry(ch3, 'k', late).go, 'follow-on: a break ends it');
  const ch4 = {}; carry(ch4, 'k', inside);
  ok(!carry(ch4, 'k', { ...late, side: 'Down' }).go, 'follow-on: a side flip ends it');
}

// ---- max buys per round (risk.maxBuysPerRound, 1.1.8)
{
  const { FiveMinEngine } = await import('../lib/fivemin.mjs');
  ok(validate(m).risk.maxBuysPerRound === 0 && validate({ ...m, risk: { maxBuysPerRound: 2 } }).risk.maxBuysPerRound === 2, 'max per round: 0 by default, saved with the model');
  let bad = null; try { validate({ ...m, risk: { maxBuysPerRound: 8 } }); } catch (e) { bad = e; } ok(bad, 'max per round: above 7 is refused');
  const counts = { live: 1, paper: 2 };
  const fake = { store: { one: (sql) => ({ n: sql.includes("mode='live'") ? counts.live : counts.paper }) }, inflight: new Map([['x:live:600', 1]]) };
  fake.roundBuys = FiveMinEngine.prototype.roundBuys;
  const cap = FiveMinEngine.prototype.roundCap, m2 = validate({ ...m, id: 'x', risk: { maxBuysPerRound: 2 } });
  ok(cap.call(fake, m2, 1, 'live', 600) === 'Max 2 buys this round reached', 'max per round: a recorded buy + one in flight fill the 2 slots');
  ok(cap.call(fake, m2, 1, 'live', 900) === null, 'max per round: another round starts empty');
  ok(cap.call(fake, m2, 1, 'paper', 600) === 'Max 2 buys this round reached' && cap.call(fake, { ...m2, risk: { maxBuysPerRound: 3 } }, 1, 'paper', 600) === null, 'max per round: paper counts its own buys');
  ok(cap.call(fake, validate({ ...m, id: 'x' }), 1, 'live', 600) === null, 'max per round: 0 = off');
}

// ---- daily stop follows the Live stake with the same ratio
{
  const { FiveMinEngine } = await import('../lib/fivemin.mjs');
  const ms = validate({ ...m, order: { ...m.order, stake: 7 }, risk: { dailyStopUsd: 20, maxBuysPerDay: 0 } });
  const fake = { live: { stakeFor: () => 8 } };
  const stopFor = FiveMinEngine.prototype.stopFor;
  ok(stopFor.call(fake, ms, 'paper') === 20, 'daily stop: paper uses the model stop as set');
  ok(stopFor.call(fake, ms, 'live') === 22.86, 'daily stop: Live follows the stake (20 $ at 7 $ → 22.86 $ at 8 $)');
  ok(stopFor.call({ live: { stakeFor: () => 3.5 } }, ms, 'live') === 10, 'daily stop: a smaller Live stake gives a smaller stop');
  ok(stopFor.call(fake, { ...ms, risk: { dailyStopUsd: 0 } }, 'live') === 0, 'daily stop: 0 stays off');
}

// ---- daily stop with a rest (risk.restHours): latched from the moment it hits, fresh count after the rest and at midnight
{
  const { restState, stockholmDayStart } = await import('../lib/models.mjs');
  const { FiveMinEngine } = await import('../lib/fivemin.mjs');
  const m0 = stockholmDayStart(Date.parse('2026-11-20T12:00:00+01:00') / 1000), H = 3600;
  const tr = (o, s, pnl) => ({ opened_at: m0 + o, settled_at: m0 + s, pnl });
  const day1 = [tr(1 * H, 1 * H + 480, -8), tr(1.2 * H, 1.2 * H + 480, -5)];          // −13 at 01:20 → hit
  const hit = m0 + 1.2 * H + 480;
  ok(restState(day1, 10, 8, m0 + 2 * H).until === hit + 8 * H, 'rest: stop at −10 hit by −13 → rests 8 h from that moment');
  ok(restState(day1, 10, 8, m0 + 2 * H).hit === hit, 'rest: reports when it hit');
  ok(!restState(day1, 10, 8, hit + 8 * H + 1).until, 'rest: free again after 8 h');
  ok(restState([...day1, tr(14 * H, 14 * H + 480, -5)], 10, 8, m0 + 15 * H).sum === -5, 'rest: fresh count after the rest (old losses do not count)');
  ok(restState([...day1, tr(1.15 * H, 1.4 * H, 3)], 10, 8, m0 + 2 * H).until === hit + 8 * H, 'rest: a later win from a buy made before the hit does not lift the stop');
  ok(!restState(day1, 14, 8, m0 + 2 * H).until && restState(day1, 14, 8, m0 + 2 * H).sum === -13, 'rest: not hit above the stop');
  const late = [tr(22 * H, 22 * H + 480, -13)];                                         // hit 22:08 → rests until 06:08 next day
  ok(restState(late, 10, 8, m0 + 24.5 * H).until === m0 + 22 * H + 480 + 8 * H, 'rest: runs past midnight');
  const span = [tr(23 * H, 23 * H + 480, -8), tr(25 * H, 25 * H + 480, -5)];            // −8 on day 1, −5 on day 2
  ok(!restState(span, 10, 8, m0 + 26 * H).until && restState(span, 10, 8, m0 + 26 * H).sum === -5, 'rest: the count restarts at midnight');
  const cross = [tr(23.95 * H, 24.05 * H, -10), tr(25 * H, 25 * H + 480, -5)];           // bought 23:57, settled 00:03
  ok(!restState(cross, 10, 8, m0 + 26 * H).until, 'rest: a buy made before the count started does not count');
  const ms = validate({ ...m, risk: { dailyStopUsd: 9, maxBuysPerDay: 0, restHours: 8 } });
  ok(ms.risk.restHours === 8 && validate(m).risk.restHours === 0, 'rest: saved with the model, 0 by default');
  let bad = null; try { validate({ ...m, risk: { dailyStopUsd: 10, restHours: 99 } }); } catch (e) { bad = e; }
  ok(bad, 'rest: at most 72 h');
  const L = FiveMinEngine.prototype.limits;
  const eng = r => ({ today: () => ({ pnl: -13, n: 3 }), stopFor: () => 10, rest: () => r });
  const msg = L.call(eng({ until: m0 + 9 * H, hit: m0 + H }), ms, 1, 'live');
  ok(/^Daily stop: −10 \$ reached at \d\d:\d\d – resting 8 h until \d\d:\d\d$/.test(msg), 'rest: the coin row says until when');
  ok(publicWait(msg) === 'Daily stop reached', 'rest: Axhorizon models show only "Daily stop reached"');
  ok(L.call(eng({ sum: -13 }), ms, 1, 'live') === null, 'rest: no rest running → buys (the latched rest decides, not the day sum)');
  const m12 = validate({ ...m, risk: { dailyStopUsd: 10, maxBuysPerDay: 0 } });
  ok(/^Daily stop: -13\.00 \$ today/.test(L.call(eng({}), m12, 1, 'live')), 'no rest set: the stop works as before (until midnight)');
}

// ---- free conditions: look-backs, math, other coins, NOT, hold, any-of groups
{
  // a round of frames for BTC: spot climbs 1 bp a second from 100.00, the price to beat is 100
  const bkf = (bid, ask) => ({ bid, ask, bids: [[bid, 600]], asks: [[ask, 600]] });
  const mkFrames = (base, slope) => Array.from({ length: 121 }, (_, i) => ({ t: 1000 + i, remaining: 260 - i, k: 100, cl: base * (1 + slope * i / 1e4), sigma: 1e-4, pUp: 0.8, midUp: 0.8,
    bin: base * (1 + (slope * i + 2) / 1e4), bookUp: bkf(0.79, 0.8), bookDown: bkf(0.19, 0.2), prevK: 99.9 }));
  const F = mkFrames(100, 1), E = mkFrames(100, -1);
  const now = F[100], src = frameSource(F, now, coin => coin === 'eth' ? frameSource(E, E[100]) : null);
  const base = { ...blankModel(1), side: 'spot', window: { from: 250, to: 100 }, conditions: [], order: { ...blankModel(1).order, maxPrice: 0.95 } };
  const run = (conds, extra = {}, mem = null, at = now) => evaluate(validate({ ...base, conditions: conds, ...extra }), at, { rate: 0.07 }, at === now ? src : frameSource(F, at, src.peer), mem);
  ok(validate({ ...base, conditions: [{ signal: 'price', op: '<=', value: 0.9 }] }).conditions[0].a.signal === 'price', 'old one-line conditions load in the new form');
  // spotBps now = 100 bps (spot 1 % above), 30 s ago = 70, change over 30 s = 30, low over 60 s = 40, high = 100, avg = 70
  ok(run([cond('spotBps', '>=', 99.9)]).go, 'now: spot vs price to beat in bps');
  ok(run([cond('spotBps', '>=', 69.9, { a: term('spotBps', { fn: 'ago', secs: 30 }) }), cond('spotBps', '<=', 70.1, { a: term('spotBps', { fn: 'ago', secs: 30 }) })]).go, 'N s ago reads the frame from then');
  ok(run([cond('spotBps', '>=', 29.9, { a: term('spotBps', { fn: 'change', secs: 30 }) })]).go && !run([cond('spotBps', '>=', 31, { a: term('spotBps', { fn: 'change', secs: 30 }) })]).go, 'change over N s');
  const lo = run([cond('spotBps', '>=', 39.9, { a: term('spotBps', { fn: 'min', secs: 60 }) }), cond('spotBps', '<=', 40.1, { a: term('spotBps', { fn: 'min', secs: 60 }) })]);
  const hi = run([cond('spotBps', '>=', 99.9, { a: term('spotBps', { fn: 'max', secs: 60 }) })]);
  const av = run([cond('spotBps', '>=', 69.9, { a: term('spotBps', { fn: 'avg', secs: 60 }) }), cond('spotBps', '<=', 70.1, { a: term('spotBps', { fn: 'avg', secs: 60 }) })]);
  ok(lo.go && hi.go && av.go, 'lowest, highest and average over N s');
  ok(/no data yet/.test(run([cond('spotBps', '>=', 0, { a: term('spotBps', { fn: 'ago', secs: 200 }) })]).wait), 'a look-back before the round has no data yet');
  // math and comparison with another term (+ offset): spotBps − spreadCents = 100 − 1 = 99; Binance vs PTB = 102 ≥ spotBps + 1.9
  ok(run([cond('spotBps', '>=', 98.9, { math: '-', b: term('spreadCents') })]).go && !run([cond('spotBps', '>=', 99.1, { math: '-', b: term('spreadCents') })]).go, 'math between two signals');
  ok(run([cond('binanceBps', '>=', 1.9, { vs: term('spotBps') })]).go && !run([cond('binanceBps', '>=', 2.1, { vs: term('spotBps') })]).go, 'compare with another signal plus an offset');
  ok(run([cond('spotBps', '>=', 1.4, { math: '/', b: term('spotBps', { fn: 'ago', secs: 30 }) })]).go && !run([cond('spotBps', '>=', 1.5, { math: '/', b: term('spotBps', { fn: 'ago', secs: 30 }) })]).go, 'ratio of two terms');
  // other coin: ETH falls 1 bp a second – for our Up side ETH's spot is −100 bps
  ok(run([cond('spotBps', '<=', -99.9, { a: term('spotBps', { coin: 'eth' }) })]).go, 'another coin, measured for our side');
  ok(/no data yet/.test(run([cond('spotBps', '<=', 0, { a: term('spotBps', { coin: 'sol' }) })]).wait), 'a coin without data waits');
  ok(run([cond('spotBps', '>=', 99.9, { a: term('spotBps', { coin: 'eth' }), abs: true })]).go, 'absolute value');
  ok(run([cond('spotBps', '<', 0, { not: true })]).go && !run([cond('spotBps', '>', 0, { not: true })]).go, 'NOT turns a condition around');
  // hold: needs 3 s of holding, measured by the model's own memory
  const mem = {}, hm = validate({ ...base, conditions: [cond('spotBps', '>=', 50, { hold: 3 })] });
  const ev = (f, mm = mem, md = hm) => evaluate(md, f, { rate: 0.07 }, frameSource(F, f, src.peer), mm);
  const h0 = ev(F[100]), h1 = ev(F[101]), h3 = ev(F[103]);
  ok(!h0.go && /holding, 3 s to go/.test(h0.wait) && !h1.go && h3.go, 'a condition can have its own hold time');
  const m2 = {}; ev(F[95], m2); const gap = ev(F[100], m2);
  ok(!gap.go && /holding, 3 s to go/.test(gap.wait), 'hold timers restart after a gap of more than 2 s');
  const m3 = {}; ev(F[96], m3); ev(F[97], m3); const edited = ev(F[99], m3, validate({ ...hm }));
  ok(!edited.go, 'hold timers restart when the model is edited');
  const m4 = {}; ev(F[96], m4); ev({ ...F[97], midUp: 0.5, cl: 100, k: 100 }, m4); const after = ev(F[99], m4);
  ok(!after.go, 'hold timers restart after a tick without a side');
  // any-of groups: main conditions AND at least one per group
  const g1 = run([cond('spotBps', '>=', 0)], { anyOf: [[cond('spreadCents', '>=', 5), cond('marketProb', '>=', 0.7)]] });
  const g2 = run([cond('spotBps', '>=', 0)], { anyOf: [[cond('spreadCents', '>=', 5), cond('marketProb', '>=', 0.9)]] });
  ok(g1.go && !g2.go && /Any of group 1/.test(g2.wait), 'any-of groups: one condition in the group is enough');
  ok(g1.checks.length === 4 && g1.checks[1].group && g1.checks[3].sub, 'checks list conditions and groups for the rule panel');
  ok(condText(validate({ ...base, conditions: [cond('spotBps', '>=', 1, { a: term('spotBps', { coin: 'eth', fn: 'change', secs: 30 }), not: true, hold: 2 })] }).conditions[0]) === 'NOT ETH Spot vs price to beat (bps) · change 30 s ≥ 1 · held 2 s', 'conditions read as text');
  ok(lookback(validate({ ...base, conditions: [cond('spotBps', '>=', 1, { a: term('spotBps', { fn: 'max', secs: 120 }), hold: 5 })] })) === 120, 'look-back length for the backtest');
  // new signals
  const v2 = signalValues({ ...now, t: Date.UTC(2026, 10, 30, 13, 30) / 1000 }, 'Up', 0.07);
  ok(Math.abs(v2.binanceGap - 2 / 1.01) < 0.05 && Math.abs(v2.lastRoundMove - 10.01) < 0.05 && v2.hourUtc === 13.5 && v2.weekday === 1 && Math.abs(v2.askSum - 1) < 1e-9 && Math.abs(v2.bookPressure - 100 * 474 / (474 + 480)) < 0.01, 'new signals: Binance gap, last round, hour, weekday, both asks, book pressure');
  ok(Math.abs(v2.modelVsMarket) < 1e-9 && v2.otherAsk === 0.2 && Math.abs(v2.bidDepthUsd - 474) < 1e-9 && Math.abs(v2.bestAskUsd - 480) < 1e-9, 'new signals: model vs market, other ask, bid depth, size at best ask');
  ok(validate({ ...base, conditions: [], anyOf: [[], [cond('price', '<=', 1)]] }).anyOf.length === 1, 'empty groups are dropped');
  let thrown = false; try { validate({ ...base, conditions: [cond('price', '<=', 1, { a: term('price', { coin: 'moon' }) })] }); } catch { thrown = true; }
  ok(thrown, 'an unknown coin is refused');
  thrown = false; try { validate({ ...base, conditions: [cond('price', '<=', 1, { a: term('price', { fn: 'max', secs: 900 }) })] }); } catch { thrown = true; }
  ok(thrown, 'look-backs are limited to the round (300 s)');
  ok(validate({ ...base, conditions: [{ signal: 'price', op: '<=', value: 0.9, not: true, hold: 2 }] }).conditions[0].not === true, 'one-line conditions keep NOT and hold');
  thrown = false; try { validate({ ...base, conditions: [{ a: term('price'), op: '<=', value: null }] }); } catch { thrown = true; }
  ok(thrown, 'an empty number is refused, not saved as 0');
  thrown = false; try { validate({ ...base, conditions: Array.from({ length: 5 }, () => cond('spotBps', '>=', 0, { a: term('spotBps', { fn: 'max', secs: 300 }) })) }); } catch { thrown = true; }
  ok(thrown && validate({ ...base, conditions: Array.from({ length: 4 }, () => cond('spotBps', '>=', 0, { a: term('spotBps', { fn: 'max', secs: 300 }) })) }).conditions.length === 4, 'lowest / highest / average terms are capped at 1200 s per model');
  // locked models show no rule text
  ok(publicWait('Waiting for 3:30 left', 'before') === 'Waiting for a signal' && publicWait('Window closed', 'after') === 'Waiting for a signal' && publicWait('Spot vs price to beat (σ) ≥ 2.5 – now 1.20 σ') === 'Waiting for a signal'
    && publicWait('Confirming Up signal (3 s)') === 'Confirming signal' && publicWait('Daily stop: −23.00 $ today (limit −22.86 $)') === 'Daily stop reached'
    && publicWait('Ask 0.95 above max 0.93') === 'Waiting for a signal' && publicWait('Bought this round') === 'Bought this round', 'locked models: waits never show rules or numbers');
}

// ---- backtest with look-backs and another coin: buy BTC Up only when ETH also rose over the last 20 s
{
  const tp2 = join(dir, 'tape2.sqlite'), db2 = join(dir, 'desk2.sqlite');
  const T2 = new DatabaseSync(tp2); T2.exec('PRAGMA synchronous=OFF');
  T2.exec('CREATE TABLE tape(t REAL, asset TEXT, start INTEGER, rem REAL, k REAL, ksrc TEXT, cl REAL, cl_age REAL, bin REAL, mom_bps REAL, mom_z REAL, sigma REAL, p_up REAL, mid_up REAL, bid_up REAL, ask_up REAL, bid_dn REAL, ask_dn REAL, rate REAL, tick REAL, book TEXT, wait TEXT)');
  const ins2 = T2.prepare('INSERT INTO tape VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  // round 1: ETH climbs (BTC buys), round 2: ETH falls (BTC skips)
  for (const [start, ethSlope] of [[2000100, 1], [2000400, -1]]) for (let rem = 260; rem >= 170; rem -= 0.5) {
    const t = start + 300 - rem, i = 260 - rem;
    ins2.run(t, 'btc', start, rem, 100, 'official', 100.2, 1, null, 3, 1, 1e-4, 0.9, 0.86, 0.86, 0.87, 0.12, 0.14, 0.07, 0.01, B, null);
    ins2.run(t, 'eth', start, rem, 100, 'official', 100 * (1 + ethSlope * i / 1e4), 1, null, 0, 0, 1e-4, 0.5, 0.5, 0.49, 0.51, 0.49, 0.51, 0.07, 0.01, B, null);
  }
  const D2 = new DatabaseSync(db2); D2.exec('PRAGMA synchronous=OFF');
  D2.exec("CREATE TABLE markets(slug TEXT PRIMARY KEY, asset TEXT, kind TEXT, start REAL, expiry REAL, condition TEXT, price_to_beat REAL, final_price REAL, own_opening REAL, outcome TEXT, resolved_at REAL)");
  for (const [st0, o] of [[2000100, 'Up'], [2000400, 'Up']]) for (const a of ['btc', 'eth']) D2.prepare("INSERT INTO markets(slug, asset, kind, start, expiry, outcome) VALUES (?,?,?,?,?,?)").run(`${a}-updown-5m-${st0}`, a, '5m', st0, st0 + 300, o);
  T2.close(); D2.close();
  const mx = validate({ ...blankModel(1), name: 'Cross', side: 'spot', window: { from: 215, to: 170 }, conditions: [cond('spotBps', '>=', 5, { a: term('spotBps', { coin: 'eth', fn: 'change', secs: 20 }) })],
    order: { stake: 6, extraCents: 3, maxPrice: 0.98, fillShare: 0.25, minSpend: 5, confirmSeconds: 1 } });
  writeFileSync(join(dir, 'job2.json'), JSON.stringify({ models: [mx], tape: tp2, db: db2 }));
  const l2 = execFileSync(process.execPath, [join(ROOT, 'tools', 'backtest.mjs'), join(dir, 'job2.json')], { encoding: 'utf8' }).trim().split('\n');
  const r2b = JSON.parse(l2[l2.length - 1]).result.models[mx.id];
  const btcB = r2b.last.filter(x => x.asset === 'btc');
  ok(btcB.length === 1 && btcB[0].start === 2000100 && btcB[0].rem <= 215 && btcB[0].rem >= 213, "backtest: reads another coin's change over 20 s inside the round");
}

// ---- market activity (average size of every coin's 5-minute moves over the last N finished rounds)
{
  const K = new Map(), S = 3000000;
  // two coins, 36 rounds back: coin a moves 10 bps every round, coin b 30 bps (alternating up / down)
  for (let i = 0; i <= 36; i++) { K.set('a|' + (S - 300 * i), 100 * (i % 2 ? 1.001 : 1)); K.set('b|' + (S - 300 * i), 50 * (i % 2 ? 1.003 : 1)); }
  const get = (x, s) => K.get(x + '|' + s) ?? null;
  const v = marketActivity(get, ['a', 'b'], S, 36);
  ok(v != null && Math.abs(v - 20) < 0.2, 'marketActivity: average of 10 and 30 bps moves is ~20 bps');
  ok(marketActivity(get, ['a', 'b'], S, 36) === marketActivity(get, ['a', 'b'], S), 'marketActivity: 36 rounds is the default');
  const sparse = (x, s) => s > S - 300 * 10 ? get(x, s) : null;
  ok(marketActivity(sparse, ['a', 'b'], S, 36) == null, 'marketActivity: null with less than 60 % of the moves');
  // only moves whose both openings lie before S (8 Dec 2026): round S's own opening never counts, so normal start,
  // restart mid-round and the backtest all give the same value
  const noS = (x, s) => s >= S ? null : get(x, s), jump = (x, s) => s === S ? 999 : get(x, s);
  ok(marketActivity(noS, ['a', 'b'], S) === v && marketActivity(jump, ['a', 'b'], S) === v, 'marketActivity: the opening at S (known or not, any value) never changes it');
  let sum = 0, cnt = 0; for (let i = 2; i <= 36; i++) for (const x of ['a', 'b']) { sum += Math.abs(get(x, S - 300 * (i - 1)) / get(x, S - 300 * i) - 1) * 1e4; cnt++; }
  ok(cnt === 70 && Math.abs(v - sum / cnt) < 1e-9, 'marketActivity: 36 rounds = the 35 moves per coin that ended before S');
  const gap = (x, s) => x === 'a' && s === S - 600 ? null : get(x, s);
  ok(marketActivity(gap, ['a', 'b'], S) != null && marketActivity(gap, ['a', 'b'], S) !== v, 'marketActivity: a missing opening drops only its own moves');
  const edge = n => (x, s) => s > S - 300 * n ? get(x, s) : null;   // 60 % of 36 rounds × 2 coins = 43.2 moves
  ok(marketActivity(edge(23), ['a', 'b'], S) == null && marketActivity(edge(24), ['a', 'b'], S) != null, 'marketActivity: 21 moves per coin (42) is too few, 22 (44) is enough');
  const sv = signalValues({ remaining: 200, activity3h: 18.5 }, 'Up', 0.07);
  ok(sv.activity3h === 18.5 && signalValues({ remaining: 200 }, 'Down', 0.07).activity3h === null, 'signalValues: activity3h is the same for both sides, null when unknown');
}

{ // model status: why a model is resting, from its market-wide rules only
  const { restingReason, usMarketHours } = await import('../lib/models.mjs');
  const rm = validate({ ...blankModel(1), conditions: [cond('price', '>=', 0.7), cond('activity3h', '<=', 30)], anyOf: [[cond('hourUtc', '<', 13), cond('hourUtc', '>=', 17)]] });
  const at = (d, h) => Date.UTC(2026, 11, d, h) / 1000, vals = (t, act) => { const x = new Date(t * 1000); return { hourUtc: x.getUTCHours(), weekday: ((x.getUTCDay() + 6) % 7) + 1, activity3h: act }; };
  ok(usMarketHours(at(3, 15)) && !usMarketHours(at(3, 3)) && !usMarketHours(at(5, 15)), 'US market hours: Thursday 10:00 New York yes, night no, Saturday no');
  ok(restingReason(rm, vals(at(3, 3), 15), at(3, 3)) === null, 'status: calm market at night → active (the price rule is left out)');
  ok(restingReason(rm, vals(at(3, 3), 38), at(3, 3)) === 'unstable market', 'status: busy market → resting (unstable market)');
  ok(restingReason(rm, vals(at(3, 15), 15), at(3, 15)) === 'US market hours', 'status: inside the hour pause on a weekday → resting (US market hours)');
  ok(restingReason(rm, vals(at(5, 15), 15), at(5, 15)) === 'outside its hours', 'status: the same hours on a Saturday → resting (outside its hours)');
  ok(restingReason(rm, vals(at(3, 3), null), at(3, 3)) === null, 'status: no activity value yet → not called resting');
}

// ---- highest limit (order.maxLimit) and the early exit (paper + backtest)
{
  const base = { ...blankModel(1), side: 'spot', window: { from: 215, to: 170 }, conditions: [cond('price', '<=', 0.7)] };
  const hl = validate({ ...base, order: { ...base.order, stake: 6, maxPrice: 0.65, maxLimit: 0.68, extraCents: 3, confirmSeconds: 0 } });
  ok(hl.order.maxLimit === 0.68 && hl.exit.on === false, 'highest limit is kept; exit is off unless set');
  ok(validate({ ...base, order: { ...base.order, maxPrice: 0.65, maxLimit: '' } }).order.maxLimit === null
    && validate({ ...base, order: { ...base.order, maxPrice: 0.65, maxLimit: 0.6 } }).order.maxLimit === null, 'empty or below the max price = no highest limit');
  ok(bad(x => ({ ...x, order: { ...x.order, maxPrice: 0.65, maxLimit: 1.2 } })), 'highest limit above 0.99 is rejected');
  ok(bad(x => ({ ...x, exit: { on: true, from: 400 } })) && bad(x => ({ ...x, exit: { on: true, maxBid: 0 } })) && bad(x => ({ ...x, exit: { on: true, from: 60, to: 90 } })), 'exit values out of range are rejected');
  const dd = (ask) => ({ ...d, bookUp: bk(ask - 0.01, ask) });
  const a = evaluate(hl, dd(0.64), { rate: 0.07, tick: 0.01 }), b2 = evaluate(hl, dd(0.67), { rate: 0.07, tick: 0.01 });
  const old = evaluate(validate({ ...base, order: { ...base.order, maxPrice: 0.65, extraCents: 3, confirmSeconds: 0 } }), dd(0.64), { rate: 0.07, tick: 0.01 });
  ok(a.go && String(a.limit) === '0.67' && old.go && String(old.limit) === '0.65', 'limit may go above the max price up to the highest limit (0.64 + 3 c = 0.67; without it 0.65)');
  ok(!b2.go, 'the max price still caps the ask a signal accepts');
  const { minStakeFor } = await import('../lib/live.mjs');
  ok(minStakeFor(Math.max(hl.order.maxPrice, hl.order.maxLimit)) > minStakeFor(0.65), 'Live minimum stake follows the highest limit');

  // store: an early sale, then settlement and paper cash
  const s2 = new Store(join(dir, 'sell.sqlite'));
  s2.run('INSERT INTO rounds(id, name, started_at, starting_balance, config) VALUES (1, ?, 0, 100, ?)', 't', '{}');
  s2.addTrade({ round_id: 1, mode: 'paper', bot: '5m', asset: 'btc', profile: 'p', slug: 'x', condition: 'c1', question: 'q', side: 'Up', token: 'tk', opened_at: 1, expiry: 2, decision_ask: 0.6, avg_price: 0.6, shares: 10, cost: 6, fees: 0, p_model: null, p_market: null, edge: null, remaining: 120 });
  const id = s2.one('SELECT id FROM trades').id;
  s2.sellTrade(id, 10, 1.5, 3);
  ok(Math.abs(s2.paperCash(1, 'p') - (100 - 6 + 1.5)) < 1e-9, 'paper cash counts the sale before the market settles');
  s2.settleTrade(id, true, 4);
  const tr = s2.one('SELECT payout, pnl, won FROM trades WHERE id=?', id);
  ok(Math.abs(tr.payout - 1.5) < 1e-9 && Math.abs(tr.pnl + 4.5) < 1e-9 && Math.abs(s2.paperCash(1, 'p') - 95.5) < 1e-9, 'a sold buy settles at the sale only (won market pays nothing more for sold shares)');
  s2.db.close();

  // backtest: buy Up at 0.60, our bid falls to 0.15 at 75 s left → sold at once (any time in the window); market ends Down
  const tp3 = join(dir, 'tape3.sqlite'), db3 = join(dir, 'desk3.sqlite'), T3 = new DatabaseSync(tp3);
  T3.exec('CREATE TABLE tape(t REAL, asset TEXT, start INTEGER, rem REAL, k REAL, ksrc TEXT, cl REAL, cl_age REAL, bin REAL, mom_bps REAL, mom_z REAL, sigma REAL, p_up REAL, mid_up REAL, bid_up REAL, ask_up REAL, bid_dn REAL, ask_dn REAL, rate REAL, tick REAL, book TEXT, wait TEXT)');
  const i3 = T3.prepare('INSERT INTO tape VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
  const start = 3000000, Bin = JSON.stringify({ ua: [[0.60, 600]], ub: [[0.59, 600]], da: [[0.42, 400]], db: [[0.40, 400]] }), Bout = JSON.stringify({ ua: [[0.17, 600]], ub: [[0.15, 1000]], da: [[0.86, 400]], db: [[0.84, 400]] });
  for (let rem = 215; rem >= 40; rem -= 0.5) { const late = rem <= 75; i3.run(start + 300 - rem, 'btc', start, rem, 100, 'official', late ? 99.9 : 100.2, 1, null, 3, 1, 1e-4, 0.6, late ? 0.16 : 0.595, late ? 0.15 : 0.59, late ? 0.17 : 0.6, late ? 0.84 : 0.4, late ? 0.86 : 0.42, 0.07, 0.01, late ? Bout : Bin, null); }
  const D3 = new DatabaseSync(db3); D3.exec('PRAGMA synchronous=OFF');
  D3.exec("CREATE TABLE markets(slug TEXT PRIMARY KEY, asset TEXT, kind TEXT, start REAL, expiry REAL, condition TEXT, price_to_beat REAL, final_price REAL, own_opening REAL, outcome TEXT, resolved_at REAL)");
  D3.prepare("INSERT INTO markets(slug, asset, kind, start, expiry, outcome) VALUES (?,?,?,?,?,?)").run('btc-updown-5m-' + start, 'btc', '5m', start, start + 300, 'Down');
  T3.close(); D3.close();
  const withExit = { ...hl, id: 'withexit', exit: { on: true, from: 299, to: 5, maxBid: 0.2, share: 0.5 } }, late = { ...hl, id: 'late', exit: { on: true, from: 30, to: 5, maxBid: 0.2, share: 0.5 } }, noExit = { ...hl, id: 'noexit' };
  writeFileSync(join(dir, 'job3.json'), JSON.stringify({ models: [withExit, late, noExit], tape: tp3, db: db3 }));
  const l3 = execFileSync(process.execPath, [join(ROOT, 'tools', 'backtest.mjs'), join(dir, 'job3.json')], { encoding: 'utf8' }).trim().split('\n');
  const r3 = JSON.parse(l3[l3.length - 1]).result.models, x = r3.withexit, y = r3.noexit;
  const sh = y.last[0].shares, want = -y.cost + sh * (0.15 - 0.07 * 0.15 * 0.85);
  ok(y.trades === 1 && Math.abs(y.pnl + y.cost) < 1e-6, 'backtest without exit: the losing buy loses its whole cost');
  ok(x.trades === 1 && x.sales === 1 && Math.abs(x.pnl - want) < 0.02 && x.pnl > y.pnl, `backtest exit: sold at 0.15 as soon as the bid fell (${x.pnl.toFixed(2)} vs ${y.pnl.toFixed(2)})`);
  ok(r3.late.sales === 0 && Math.abs(r3.late.pnl - y.pnl) < 1e-9, 'backtest exit: nothing sold outside the sell window (tape ends at 0:40, window 0:30–0:05)');
}

// ---- time signals: hour in the chosen time zone (UTC ± hours) and US trading days (NYSE holidays)
{
  const { timeValues, nyseOpenDay, setUtcOffset } = await import('../lib/models.mjs');
  const T = (y, mo, d, h) => Date.UTC(y, mo - 1, d, h) / 1000;
  setUtcOffset(1); const w1 = timeValues(T(2026, 12, 5, 14)).hourLocal; setUtcOffset(2); const s2 = timeValues(T(2027, 6, 1, 13)).hourLocal;
  setUtcOffset(-5); const ny = timeValues(T(2026, 12, 5, 3)).hourLocal; setUtcOffset(5.5); const ind = timeValues(T(2026, 12, 5, 20)).hourLocal;
  ok(w1 === 15 && s2 === 15 && ny === 22 && ind === 1.5, `your time zone: UTC+1 → 15, UTC+2 → 15, UTC−5 wraps to the day before (22), UTC+5.5 wraps past midnight (1.5) – ${w1} ${s2} ${ny} ${ind}`);
  setUtcOffset(1);
  const closed = [[2026, 12, 25], [2026, 11, 26], [2027, 1, 1], [2027, 1, 18], [2027, 2, 15], [2027, 3, 26], [2027, 5, 31], [2027, 6, 18], [2027, 7, 5], [2027, 9, 6], [2027, 11, 25], [2027, 12, 24], [2026, 7, 3], [2026, 12, 5], [2026, 12, 6]];
  const open = [[2026, 12, 7], [2026, 12, 24], [2026, 12, 31], [2027, 12, 31], [2027, 3, 29], [2026, 11, 27], [2027, 7, 2]];
  const badC = closed.filter(x => nyseOpenDay(...x)), badO = open.filter(x => !nyseOpenDay(...x));
  ok(!badC.length, 'NYSE closed: holidays incl. observed ones and weekends ' + badC.join(' '));
  ok(!badO.length, 'NYSE open: ordinary days, 24/31 Dec, the day after Thanksgiving, 31 Dec 2027 (New Year on a Saturday) ' + badO.join(' '));
  ok(timeValues(T(2026, 12, 25, 15)).usTradingDay === 0 && timeValues(T(2026, 12, 23, 15)).usTradingDay === 1 && timeValues(T(2026, 12, 26, 3)).usTradingDay === 0, 'US trading day follows the New York date');
  const { restingReason } = await import('../lib/models.mjs');
  const hm = validate({ ...blankModel(1), conditions: [cond('hourLocal', '>=', 15), cond('hourLocal', '<', 21), cond('usTradingDay', '>=', 1)] });
  ok(restingReason(hm, timeValues(T(2026, 12, 25, 16)), T(2026, 12, 25, 16)) === 'US market closed today' && restingReason(hm, timeValues(T(2026, 12, 23, 16)), T(2026, 12, 23, 16)) === null
    && restingReason(hm, timeValues(T(2026, 12, 23, 10)), T(2026, 12, 23, 10)) === 'outside its hours', 'status: Christmas → "US market closed today", a weekday at 17:00 → active, 11:00 → outside its hours');
  setUtcOffset(0);
}

// ---- live engine: the exit checks every tick inside the sell window and sells once
{
  const { FiveMinEngine } = await import('../lib/fivemin.mjs');
  const em = validate({ ...blankModel(1), exit: { on: true, from: 240, to: 5, maxBid: 0.2, share: 0.5 } });
  const calls = [], openTrade = { id: 7, side: 'Up', token: 'tk', shares: 10, cost: 6 };
  const eng = { models: { enabled: () => [em, { ...em, id: 'locked', locked: true }] }, store: { one: () => openTrade },
    sell: (s, m, t, bid, rem) => { calls.push([m.id, bid, rem]); return Promise.resolve(true); } };
  const s = { spec: { slug: 'btc-updown-5m-1', condition: 'c' } }, tick = (rem, bid) => FiveMinEngine.prototype.checkExits.call(eng, s, { remaining: rem, bookUp: { bid } }, { id: 1 });
  tick(250, 0.1); tick(200, 0.5);
  ok(calls.length === 0, 'exit: nothing before the sell window or while the bid is above the price');
  tick(150, 0.18);
  ok(calls.length === 1 && calls[0][0] === em.id && calls[0][1] === 0.18 && calls[0][2] === 150, 'exit: sells the first moment inside the window the bid is at or below the price (not a fixed time)');
  await new Promise(r => setTimeout(r, 5)); tick(140, 0.1); tick(100, 0.05);
  ok(calls.length === 1, 'exit: one sale per market; Axhorizon (locked) models are never sold');
  s.spec = { slug: 'btc-updown-5m-2', condition: 'c2' }; tick(3, 0.1);
  ok(calls.length === 1, 'exit: nothing after the window ends');
}

try { st.db.close(); } catch {}
try { rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
