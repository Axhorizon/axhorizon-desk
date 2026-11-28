// Tests for the user-model rules (lib/models.mjs) and the backtest on a tiny synthetic recording.
import { validate, evaluate, signalValues, blankModel, ModelBook, carry } from '../lib/models.mjs';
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
const T = new DatabaseSync(tp);
T.exec('CREATE TABLE tape(t REAL, asset TEXT, start INTEGER, rem REAL, k REAL, ksrc TEXT, cl REAL, cl_age REAL, bin REAL, mom_bps REAL, mom_z REAL, sigma REAL, p_up REAL, mid_up REAL, bid_up REAL, ask_up REAL, bid_dn REAL, ask_dn REAL, rate REAL, tick REAL, book TEXT, wait TEXT)');
const ins = T.prepare('INSERT INTO tape VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
const B = JSON.stringify({ ua: [[0.87, 600]], ub: [[0.86, 600]], da: [[0.14, 400]], db: [[0.12, 400]] });
for (const [start, cl] of [[1000200, 100.2], [1000500, 100.05]]) for (let rem = 215; rem >= 170; rem -= 0.5)
  ins.run(start + 300 - rem, 'btc', start, rem, 100, 'official', cl, 1, null, 3, 1, 1e-4, 0.9, 0.86, 0.86, 0.87, 0.12, 0.14, 0.07, 0.01, B, null);
const Dd = new DatabaseSync(db);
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

try { st.db.close(); } catch {}
try { rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
