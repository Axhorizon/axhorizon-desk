// Default settings for Axhorizon Polymarket Desk. config.json (created on first start) overrides these.
export const DEFAULTS = {
  port: 8810,
  // Phone link: the phone page listens on this PC only; Live → Live control → Phone link opens a Cloudflare link to it.
  phonePort: 8812,
  // Market recording for backtests (started by the user in Settings; `tapeFile`): every coin, `tapeHz` times a second
  // from 3:30 to 0:30 left, once a second otherwise. 2/s ≈ 0.3–0.4 GB per day for 7 coins; older days deleted after `keepTapeDays`.
  recordTape: false, tapeFile: 'data/tape.sqlite', tapeHz: 2, keepTapeDays: 14,
  // Backtests read this recording (and the outcomes in this database). Point them at another desk's files to test on its history.
  backtestTape: 'data/tape.sqlite', backtestDb: 'data/desk.sqlite',
  startingBalance: 1000,
  utcOffset: 0,   // hours added to UTC for the 'Hour of day (your time zone)' signal (Settings → Time)
  fiveMin: {
    bookPollMs: 500, maxDataAgeSec: 5, chainlinkMaxAgeSec: 8, volWindowSec: 900, sigmaFloor: 0.2e-4,
    freePrice: true,   // work out the price from Binance and Polymarket's opening prices while Chainlink's own stream is missing
    volFromBars: true, momentumSec: 60, allowOwnOpening: true,
    latencyMs: 800, maxAttempts: 3,
    paperOff: [],   // model ids unticked under Paper → Models on Paper
  },
};
