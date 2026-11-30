// Tests for the PC clock check (lib/clock.mjs) with fake time sources and a faked wrong PC clock.
import { measureOffset, ClockWatch, CLOCK_WARN_SEC, CLOCK_CLEAR_SEC } from '../lib/clock.mjs';

let pass = 0, fail = 0;
const ok = (c, name) => { if (c) pass++; else { fail++; console.log('FAIL', name); } };
const real = () => Date.now() / 1000;
const exact = { name: 'Fake', get: async () => real() };

{ // offset sign and size
  const r = await measureOffset([exact], () => real() + 12);
  ok(Math.abs(r.offset - 12) < 0.2 && r.source === 'Fake', 'a PC clock 12 s ahead reads as +12 s');
  const b = await measureOffset([exact], () => real() - 5);
  ok(Math.abs(b.offset + 5) < 0.2, 'a PC clock 5 s behind reads as -5 s');
  const z = await measureOffset([exact], real);
  ok(Math.abs(z.offset) < 0.2, 'a right clock reads as about 0 s');
}
{ // the next source is used when the first does not answer; all failing throws
  const down = { name: 'Down', get: async () => { throw new Error('offline'); } };
  const r = await measureOffset([down, exact], () => real() + 3);
  ok(r.source === 'Fake' && Math.abs(r.offset - 3) < 0.2, 'falls back to the second source');
  let threw = false; try { await measureOffset([down]); } catch { threw = true; }
  ok(threw, 'no source answering is an error');
  const junk = { name: 'Junk', get: async () => NaN };
  threw = false; try { await measureOffset([junk]); } catch { threw = true; }
  ok(threw, 'an answer without a time is not used');
}
{ // the shortest round trip wins (a slow answer would add half its delay)
  let n = 0; const uneven = { name: 'Uneven', get: async () => { const t = real(); if (n++ === 0) await new Promise(r => setTimeout(r, 400)); return t; } };
  const r = await measureOffset([uneven], real);
  ok(r.rtt < 0.1 && Math.abs(r.offset) < 0.1, 'uses the quickest of the round trips');
}
{ // the watch warns once when the clock goes off, and says so when it is back
  let skew = 12; const logs = [];
  const w = new ClockWatch({ log: (lv, bot, a, msg) => logs.push([lv, msg]), sources: [exact], pcNow: () => real() + skew });
  let v = await w.check();
  ok(v.off && v.offset > 11 && logs.length === 1 && logs[0][0] === 'warn' && /12\.0 s ahead of real time/.test(logs[0][1]) && /Sync now/.test(logs[0][1]), 'warns when the clock is 12 s ahead');
  await w.check();
  ok(logs.length === 1, 'does not repeat the warning while it stays off');
  skew = 0; v = await w.check();
  ok(!v.off && logs.length === 2 && logs[1][0] === 'info' && /in sync again/.test(logs[1][1]), 'says when the clock is right again');
  skew = -(CLOCK_WARN_SEC + 1); v = await w.check();
  ok(v.off && /behind real time/.test(logs[2]?.[1] || ''), 'warns when the clock is behind');
  skew = CLOCK_WARN_SEC - 0.5; v = await w.check();
  ok(v.off && logs.length === 3, 'stays off until the clock is under the clear limit (no flapping)');
  skew = CLOCK_CLEAR_SEC - 0.5; v = await w.check();
  ok(!v.off && logs.length === 4, 'clears under the clear limit');
  const fresh = new ClockWatch({ log: () => {}, sources: [exact], pcNow: () => real() + CLOCK_WARN_SEC - 0.5 });
  ok(!(await fresh.check()).off, `under ${CLOCK_WARN_SEC} s is fine`);
  ok(w.timer === null || w.timer === undefined || !w.running, 'check() alone schedules nothing');
}
{ // offline: keeps the last reading and reports the error, no warning
  const logs = [];
  const w = new ClockWatch({ log: (...x) => logs.push(x), sources: [{ name: 'Down', get: async () => { throw new Error('offline'); } }] });
  const v = await w.check();
  ok(!v.off && v.error === 'offline' && logs.length === 0, 'no network gives no clock warning');
}

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
