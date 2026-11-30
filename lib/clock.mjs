// PC clock check. The Desk times prices and rounds by the PC clock: Chainlink and Binance ticks carry their own
// timestamps, and a price older than a few seconds counts as stale. A PC clock a few seconds ahead therefore makes
// every price look stale (the models never buy), and a clock behind shifts the entry windows. The Desk compares
// the PC clock with exchange time and says so in the event log and the top bar when it is off.
import { getJson, BINANCE, CLOB, errText, round } from './util.mjs';

// Warn at 3 s off (a price then looks 3 s older and the windows move 3 s); clear below 2 s so a clock near the
// limit does not flap. Many PCs run 1–2 s off between Windows' weekly syncs, which is harmless.
export const CLOCK_WARN_SEC = 3, CLOCK_CLEAR_SEC = 2;

// Exchange time in seconds. Binance answers in milliseconds; Polymarket in whole seconds (+0.5 = the middle of
// that second, so the error is at most ±0.5 s).
export const CLOCK_SOURCES = [
  { name: 'Binance', get: async () => (await getJson(BINANCE, '/api/v3/time', { timeoutMs: 5000 })).serverTime / 1000 },
  { name: 'Polymarket', get: async () => Number(await getJson(CLOB, '/time', { timeoutMs: 5000 })) + 0.5 },
];

// PC time minus exchange time in seconds (positive = the PC is ahead), from the quickest of a few round trips.
// The first source that answers is used.
export async function measureOffset(sources = CLOCK_SOURCES, pcNow = () => Date.now() / 1000, tries = 3) {
  let lastErr = null;
  for (const src of sources) {
    let best = null;
    for (let i = 0; i < tries; i++) {
      try {
        const a = pcNow(), server = await src.get(), b = pcNow();
        if (!Number.isFinite(server) || server <= 0) throw new Error('no time in the answer');
        if (!best || b - a < best.rtt) best = { offset: (a + b) / 2 - server, rtt: b - a, source: src.name };
      } catch (e) { lastErr = e; }
    }
    if (best) return best;
  }
  throw lastErr || new Error('no time source answered');
}

export const clockAdvice = 'Fix: Windows Settings → Time & language → Date & time → turn on "Set time automatically" and press "Sync now".';

export class ClockWatch {
  constructor({ log, sources = CLOCK_SOURCES, pcNow = () => Date.now() / 1000, everySec = 600, offEverySec = 60 }) {
    Object.assign(this, { log, sources, pcNow, everySec, offEverySec, offset: null, rtt: null, source: null, checkedAt: null, off: false, error: null, timer: null, running: false });
  }
  start(firstAfterMs = 3000) { this.running = true; this.timer = setTimeout(() => this.check(), firstAfterMs); }
  stop() { this.running = false; clearTimeout(this.timer); this.timer = null; }
  async check() {
    clearTimeout(this.timer);
    try {
      const r = await measureOffset(this.sources, this.pcNow);
      Object.assign(this, { offset: r.offset, rtt: r.rtt, source: r.source, checkedAt: this.pcNow(), error: null });
      const off = Math.abs(r.offset) >= (this.off ? CLOCK_CLEAR_SEC : CLOCK_WARN_SEC), s = Math.abs(r.offset).toFixed(1);
      if (off && !this.off) this.log('warn', 'system', null, `Your PC clock is ${s} s ${r.offset > 0 ? 'ahead of' : 'behind'} real time (${r.source}). The Desk times prices and rounds by the PC clock, so the models may not buy, or buy at the wrong moment. ${clockAdvice}`);
      if (!off && this.off) this.log('info', 'system', null, `PC clock in sync again (${s} s from ${r.source} time).`);
      this.off = off;
    } catch (e) { this.error = errText(e); }
    // While the clock is off, check every minute so the warning clears soon after the user syncs it.
    if (this.running) this.timer = setTimeout(() => this.check(), (this.off ? this.offEverySec : this.everySec) * 1000);
    return this.view();
  }
  view() { return { offset: round(this.offset, 2), off: this.off, source: this.source, checkedAt: this.checkedAt, warnAt: CLOCK_WARN_SEC, error: this.error }; }
}
