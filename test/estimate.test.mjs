// The desk's own price (lib/estimate.mjs) while Chainlink's stream is missing. No network.
import { PriceEstimator, twap, soft } from '../lib/estimate.mjs';
import { ChainlinkFeed } from '../lib/feeds.mjs';
import { FiveMinEngine } from '../lib/fivemin.mjs';
let pass = 0, fail = 0; const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL', m); } }, near = (a, b, e, m) => ok(a != null && Math.abs(a / b - 1) * 1e4 <= e, `${m}: ${a} vs ${b}`);
const Series = new ChainlinkFeed({ start: false }).series.btc.constructor;
const make = (opt = {}) => {
  const chainlink = new ChainlinkFeed({ start: false }); let t = 1_798_000_200, on = true; const logs = [];
  const binance = { status: 'live', lastMsg: Date.now(), reconnects: 0, series: Object.fromEntries(chainlink.assets.map(a => [a, new Series()])), last: () => null, seed(a, p) { return this.series[a].merge(p); } };
  const e = new PriceEstimator({ chainlink, binance, enabled: () => on, clock: () => t, start: false, log: m => logs.push(m), fetchBars: opt.bars || (async () => []) });
  return { chainlink, binance, e, logs, at: x => { t = x; binance.lastMsg = Date.now(); }, off: () => { on = false; } };
};
const S0 = 1_798_000_200, true_ = x => 100 + Math.sin(x / 40) * 0.1, B = 1.0012;   // Binance sits 12 bps above
// twap: seconds without a trade keep the previous price; a missing start or a stale end gives nothing
{ const s = new Series(); s.push(100, 10); s.push(130, 20); s.push(160, 30); near(twap(s, 100, 160), (29 * 10 + 30 * 20 + 30) / 60, 0.001, 'twap fills gaps'); ok(twap(s, 10, 70) === null, 'no start'); ok(twap(s, 160, 220) === null, 'stale end'); }
{ const s = new Series(); s.push(1, 10); s.push(2, 20); near(soft(s, 2), 17, 0.001, 'soft 70/30'); near(soft(s, 1), 10, 0.001, 'soft first'); ok(soft(s, 0) === null, 'soft before start'); }
// one opening price gives the correction, the last 15 minutes and then a price every second
{ const x = make(); for (let i = S0 - 1000; i <= S0 + 5; i++) x.binance.series.btc.push(i, true_(i) * B);
  let k = 0; for (let i = S0 - 59; i <= S0; i++) k += true_(i) / 60; x.at(S0 + 5);
  x.e.tick(); ok(!x.e.isEstimate('btc') && !x.chainlink.series.btc.last(), 'nothing before the first opening price');
  ok(x.e.opening('btc', S0, k), 'opening accepted'); near(x.e.basis.btc.v, 1 / B, 0.01, 'correction');
  ok(x.chainlink.series.btc.t.length >= 890 && x.chainlink.series.btc.sigma(900, S0 + 5), 'backfilled, σ ready at once');
  for (let i = S0 + 6; i <= S0 + 200; i++) { x.at(i); x.binance.series.btc.push(i, true_(i) * B); x.e.tick(); }
  const l = x.chainlink.series.btc.last(); ok(l.t === S0 + 200 && x.e.isEstimate('btc'), 'a price every second'); near(l.p, true_(S0 + 200), 0.3, 'price');
  let w = 0; for (let i = S0 + 141; i <= S0 + 200; i++) w += true_(i) / 60; near(x.chainlink.series.btc.mean(S0 + 140, S0 + 200).mean, w, 0.3, 'own 60 s TWAP');
  // real Chainlink prices win the moment they arrive, and the desk's own takes over when they stop
  x.chainlink.realAt.btc = Date.now(); const n = x.chainlink.series.btc.t.length; x.at(S0 + 201); x.binance.series.btc.push(S0 + 201, 105); x.e.tick(); ok(!x.e.isEstimate('btc') && x.chainlink.series.btc.t.length === n, 'real prices win');
  x.chainlink.realAt.btc = Date.now() - 60000; x.e.tick(); ok(x.e.isEstimate('btc'), 'own price again');
  // no price from: a dead Binance stream, a correction that is too old, or the setting off
  x.binance.lastMsg = Date.now() - 9000; x.e.tick(); ok(!x.e.isEstimate('btc'), 'Binance silent → no price'); x.at(S0 + 1000); x.binance.series.btc.push(S0 + 1000, 100); x.e.tick(); ok(!x.e.isEstimate('btc'), 'old correction → no price');
  x.at(S0 + 202); x.off(); x.e.tick(); ok(!x.e.isEstimate('btc'), 'setting off → no price'); }
// the desk's own average is scored against the next round's opening price, before the correction is renewed
{ const x = make(); const op = s0 => { let k = 0; for (let i = s0 - 59; i <= s0; i++) k += true_(i) / 60; return k; };
  for (let i = S0 - 100; i <= S0 + 302; i++) { x.at(i); x.binance.series.btc.push(i, true_(i) * B); if (i === S0 + 5) x.e.opening('btc', S0, op(S0)); x.e.tick(); }
  ok(x.e.opening('btc', S0 + 300, op(S0 + 300)) && x.e.accuracy()?.rounds === 1 && x.e.accuracy().bps < 0.3, 'accuracy against the next opening'); }
// the correction is the mean of the last 4 rounds; older rounds and repeats change nothing; order does not matter
{ const x = make(); for (let i = S0 - 2000; i <= S0; i++) x.binance.series.btc.push(i, 100); x.at(S0 + 30); for (const [n, k] of [[0, 100.04], [3, 100.01], [1, 100.03], [2, 100.02], [4, 100.5], [0, 100.04]]) x.e.opening('btc', S0 - n * 300, k);
  near(x.e.basis.btc.v, 1.00025, 0.001, 'mean of four'); ok(x.e.basis.btc.rounds === 4 && x.e.basis.btc.start === S0, 'newest round leads'); ok(!x.e.accuracy(), 'nothing scored for minutes the desk did not price itself'); }
// at a start the desk fetches the official opening prices of the last rounds itself
{ const asked = [], x = make({ bars: async () => Array.from({ length: 1700 }, (_, i) => [(S0 + 5 - 1700 + i) * 1000, 0, 0, 0, '100']) }); x.e.fetchOpening = async (a, g) => { asked.push(a + (S0 - g)); return g === S0 ? null : 100.1; }; x.at(S0 + 5); await x.e.seedAll();
  ok(asked.filter(k => k.startsWith('btc')).length === 4 && x.e.basis.btc.rounds === 3, 'past openings fetched'); near(x.e.basis.btc.v, 1.001, 0.001, 'past correction'); x.e.tick(); ok(x.e.isEstimate('btc'), 'price before this round\'s opening is known'); }
// the engine: no buys on the desk's own price until the official opening price is published, whatever else is known
{ const x = make(); for (let i = S0 - 1000; i <= S0 + 40; i++) x.binance.series.btc.push(i, 100); x.at(S0 + 40); x.e.opening('btc', S0 - 300, 100); x.e.tick();
  const eng = Object.assign(Object.create(FiveMinEngine.prototype), { cfg: { allowOwnOpening: true, volWindowSec: 900, sigmaFloor: 1e-6, maxDataAgeSec: 5 }, chainlink: x.chainlink, binance: { ...x.binance, last: () => null }, estimator: x.e, barVol: {}, wake: null, store: { market: () => null, setOwnOpening() { throw new Error('own opening must not be stored'); } }, btcMove: () => 0, activity: () => 0, book: () => null });
  const st = { asset: 'btc', spec: { start: S0, expiry: S0 + 300, slug: 'x', priceToBeat: null, rate: 0 }, ownOpening: 100.3, prevKTry: Date.now() };
  let d = eng.snapshot(st, S0 + 40); ok(/official opening/.test(d.wait) && d.k == null, 'waits for the official opening: ' + d.wait); st.spec.priceToBeat = 100.02; d = eng.snapshot(st, S0 + 40); ok(d.k === 100.02 && d.kSource === 'official' && !/opening/.test(d.wait || ''), 'official opening used: ' + d.wait); }
// a wrong opening price is refused and logged; the previous correction stays
{ const x = make(); for (let i = S0 - 200; i <= S0; i++) x.binance.series.eth.push(i, 100); x.at(S0); ok(x.e.opening('eth', S0, 100.05), 'first'); ok(!x.e.opening('eth', S0 + 300, 100), 'no Binance data for that minute'); for (let i = S0 + 1; i <= S0 + 300; i++) x.binance.series.eth.push(i, 100); x.at(S0 + 301); ok(!x.e.opening('eth', S0 + 300, 150) && x.logs.length === 1 && Math.abs(x.e.basis.eth.v - 1.0005) < 1e-9, 'absurd opening refused'); }
// while Chainlink is live the correction follows it, so a dropped stream continues without a jump
{ const x = make(); for (let i = S0; i <= S0 + 100; i++) { x.binance.series.sol.push(i, true_(i) * B); x.chainlink.series.sol.push(i, true_(i)); } x.at(S0 + 101); x.chainlink.realAt.sol = Date.now(); x.e.tick(); near(x.e.basis.sol?.v, 1 / B, 0.01, 'follows Chainlink'); }
// Binance's recorded seconds fill the start and a gap, but never overwrite what was heard live
{ const x = make({ bars: async () => [[(S0 - 2) * 1000, 0, 0, 0, '7'], [(S0 - 1) * 1000, 0, 0, 0, '8'], [S0 * 1000, 0, 0, 0, '9']] }); x.binance.series.btc.push(S0 - 1, 50); x.at(S0 + 5); await x.e.seedAll(); ok(x.binance.series.btc.t.join() === [S0 - 2, S0 - 1, S0].join() && x.binance.series.btc.p.join() === '7,50,9', 'seed merges'); x.binance.reconnects = 1; await x.e.seedAll(); ok(x.e.seedRec === 1, 'seeded again after a break'); }
console.log(`estimate: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
