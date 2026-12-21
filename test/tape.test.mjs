// The hourly clean-up of the recording: old rows go, new rows stay, and the engine's thread is never held for long.
import test from 'node:test'; import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs'; import { join, dirname } from 'node:path'; import { fileURLToPath } from 'node:url';
import * as T from '../lib/tape.mjs';
const Tape = Object.values(T).find(x => typeof x === 'function' && x.prototype?.prune);
test('prune deletes in small steps and keeps everything after the cut', async () => {
  const dir = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), 'tmp-tape-')), tape = new Tape(join(dir, 'tape.sqlite'), { keepDays: 0 });
  try {
    const now = 1_798_000_000, book = 'x'.repeat(1500), N = 6000, old = 4000;
    tape.db.exec('BEGIN'); for (let i = 0; i < N; i++) tape.ins.run(now - (N - i), 'btc', 0, 1, 1, '', 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, book, null); tape.db.exec('COMMIT');
    let last = performance.now(), gap = 0, beats = 0; const beat = setInterval(() => { beats++; const n = performance.now(); gap = Math.max(gap, n - last); last = n; }, 5);
    const cut = now - (N - old), a = tape.prune(cut), b = tape.prune(cut - 5);   // a second call joins the running job
    assert.equal(a, b); assert.equal(await a, old); clearInterval(beat);
    const r = tape.db.prepare('SELECT COUNT(*) n, MIN(t) a FROM tape').get(); assert.equal(r.n, N - old); assert.equal(r.a, cut);
    assert.ok(tape.lastPrune.steps >= old / 200); assert.ok(beats > tape.lastPrune.steps / 2, 'the timer must run between the steps'); assert.equal(await tape.prune(cut), 0);
    console.log('steg', tape.lastPrune, 'längsta stopp', gap.toFixed(0), 'ms');
  } finally { tape.close(); rmSync(dir, { recursive: true, force: true }); }
});
