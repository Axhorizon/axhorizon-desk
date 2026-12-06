// "Other coins split": how divided the other six coins have been in this round. For every elapsed second from 10 s
// into the round up to the second before now, count how many of the OTHER coins sit on the minority side of their price
// to beat (sign of spot − price to beat, with a 1 bps dead band that keeps the previous sign), then average.
// 0 = all other coins agree, 3 = a 3–3 split. Shared by the live engine (lib/fivemin.mjs) and the backtester
// (tools/backtest.mjs), so paper, Live and backtests compute it the same way.
export const DEADBAND_BPS = 1, FIRST_SEC = 10;

// bps per elapsed second (Float64Array(300), NaN = no price that second) → signs, forward-filled with the dead band.
export function signs(bps) {
  const sg = new Int8Array(300); let last = 0, v = NaN;
  for (let s = 0; s < 300; s++) {
    if (!Number.isNaN(bps[s])) v = bps[s];
    if (!Number.isNaN(v)) { if (v > DEADBAND_BPS) last = 1; else if (v < -DEADBAND_BPS) last = -1; }
    sg[s] = last;
  }
  return sg;
}

// The split for `self` at `elapsed` seconds into the round. sg = { coin: Int8Array(300) }. Null before FIRST_SEC + 1.
export function peersSplit(sg, self, elapsed) {
  const k = Math.min(299, Math.floor(elapsed) - 1); if (k < FIRST_SEC) return null;
  let m = 0, c = 0;
  for (let s = FIRST_SEC; s <= k; s++) {
    let u = 0, d = 0;
    for (const a in sg) if (a !== self && sg[a]) { const x = sg[a][s]; if (x > 0) u++; else if (x < 0) d++; }
    m += Math.min(u, d); c++;
  }
  return c ? m / c : null;
}

// Fill a coin's bps-per-second array from points with t, k (price to beat) and cl (Chainlink spot).
export function addPoint(bps, start, t, k, cl) {
  if (!(k > 0) || cl == null) return;
  const s = Math.floor(t - start); if (s >= 0 && s < 300) bps[s] = (cl - k) / k * 1e4;
}
