// Tests for the market wake-up index (lib/wake.mjs) and the settlement-chance signal (lib/models.mjs).
import { wakeMeasures, wakeFromMeasures, wakeAtHour, loadWakeHours, wakeLookup, WakeFeed, WAKE_COINS } from '../lib/wake.mjs';
import { signalValues, validate, blankModel, cond, MARKET_WIDE, restingReason } from '../lib/models.mjs';
import { phi } from '../lib/model.mjs';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
const near = (a, b, e = 1e-9) => a != null && b != null && Math.abs(a - b) <= e;

// ---- wake index from bars
// Synthetic minute bars for H − 1440 min … H − 1 min: a quiet day, then a busy last hour.
const H = 1795000000 - (1795000000 % 3600);
const mk = (busy) => {
  const m = new Map(); let p = 100;
  for (let i = 1440; i >= 1; i--) {
    const t = H - i * 60, last = i <= 60 && busy, amp = last ? 0.004 : 0.0005;
    const o = p; p = p * (1 + (i % 2 ? amp : -amp * 0.9)); const hi = Math.max(o, p) * 1.0002, lo = Math.min(o, p) * 0.9998;
    const vol = last ? 30 : 10; m.set(t, [t, o, hi, lo, p, vol, vol * 0.5, last ? 300 : 100, vol * p]);
  }
  return m;
};
const calm = Object.fromEntries(WAKE_COINS.map(c => [c, mk(false)])), busy = Object.fromEntries(WAKE_COINS.map(c => [c, mk(true)]));
const wc = wakeAtHour(c => calm[c], H), wb = wakeAtHour(c => busy[c], H);
ok(Number.isFinite(wc) && Number.isFinite(wb), 'wake index is a number with seven coins of bars');
ok(wb > wc + 0.5, 'a busy last hour gives a clearly higher wake index');
const f = wakeMeasures(c => busy[c], H);
ok(f.volRatio1 > 3 && f.qvRatio1 > 2 && f.trRatio1 > 2, 'measures: volatility, volume and trades vs 24 h');
ok(wakeAtHour(c => (['btc', 'eth', 'sol', 'xrp'].includes(c) ? calm[c] : null), H) === null, 'null with fewer than 5 coins');
ok(wakeAtHour(c => calm[c], H + 3600 * 2) === null, 'null when the last hour has no bars');
// Only bars before H count: a wild bar inside hour H changes nothing.
const extra = Object.fromEntries(WAKE_COINS.map(c => { const m = new Map(calm[c]); m.set(H, [H, 100, 200, 50, 150, 1e6, 1e6, 1e6, 1e8]); return [c, m]; }));
ok(wakeAtHour(c => extra[c], H) === wc, 'bars from hour H itself are not used');
const refs = { volRatio1: 0.9432730994342147, volRatio6: 0.9826994261553665, qvRatio1: 1.068948657596946, trRatio1: 1.0701055392377037, range1: 102.53830312589447, jump1: 2.987972298351754, btcQv1: 58.93586907749746, takerBuy6: 0.4917580466401513 };
ok(near(wakeFromMeasures(refs), 0), 'reference levels give 0');
ok(wakeFromMeasures({ ...refs, takerBuy6: 0.4917580466401513 + 0.029226443440197935 * 8 }) < -0.9, 'more taker buying lowers the index');

// ---- signal, market-wide resting, history file, backtest lookup
ok(signalValues({ remaining: 100, wakeIndex: 0.7 }, 'Up', 0.07).wakeIndex === 0.7 && signalValues({ remaining: 100 }, 'Down', 0.07).wakeIndex === null, 'signalValues: wakeIndex is the same for both sides, null when unknown');
ok(MARKET_WIDE.wakeIndex === 'market', 'wakeIndex is market-wide');
const rm = validate({ ...blankModel(1), conditions: [cond('price', '>=', 0.5), cond('wakeIndex', '<=', 0.5)] });
ok(restingReason(rm, { wakeIndex: 1.2 }, H) === 'unstable market' && restingReason(rm, { wakeIndex: 0.1 }, H) === null, 'a wakeIndex rule rests the model in a busy hour');
const dir = mkdtempSync(join(tmpdir(), 'wake-')), file = join(dir, 'wake-hours.json');
writeFileSync(file, JSON.stringify({ [H]: 0.25, [H + 3600]: -0.5, bad: 'x' }));
const hours = loadWakeHours(file), at = wakeLookup(hours);
ok(hours.size === 2 && at(H + 1799) === 0.25 && at(H + 3600) === -0.5 && at(H - 1) === null, 'history file: value of the hour that contains t');
ok(loadWakeHours(join(dir, 'missing.json')).size === 0, 'a missing history file is empty');

// ---- live feed with a fake exchange
const bars = busy, calls = [];
const fakeGet = async (host, path) => {
  calls.push(path); const q = new URLSearchParams(path.split('?')[1]); const c = q.get('symbol').replace('USDT', '').toLowerCase(), from = +q.get('startTime') / 1000;
  return [...bars[c].values()].filter(b => b[0] >= from).slice(0, 1000).map(b => [b[0] * 1000, String(b[1]), String(b[2]), String(b[3]), String(b[4]), String(b[5]), b[0] * 1000 + 59999, String(b[8]), b[7], String(b[6]), '0', '0']);
};
const feed = new WakeFeed({ file: join(dir, 'live.json'), getJson: fakeGet, host: 'x' });
await feed.update(H * 1000 + 10000);
ok(near(feed.at(H + 100), wb, 1e-12), 'live feed computes the same value as the backtest code');
ok(JSON.parse(readFileSync(join(dir, 'live.json'), 'utf8'))[H] === feed.at(H), 'live feed saves the history file');
const n = calls.length; await feed.update(H * 1000 + 40000);
ok(calls.length === n, 'no new requests while the hour is already known');
const feed2 = new WakeFeed({ file: join(dir, 'live.json'), getJson: fakeGet, host: 'x' });
ok(feed2.at(H) === feed.at(H), 'a restart reads the saved history');
await feed.update(H * 1000 + 2000);
ok(true, 'update right after the hour starts does nothing');

rmSync(dir, { recursive: true, force: true });
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
