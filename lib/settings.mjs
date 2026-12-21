// Every setting of the desk, as the Settings panel shows it. Values live in config.json next to the app.
// type: num | bool | text; scale: the panel shows value × scale; restart: takes effect at the next start.
export const SETTINGS = [
  { group: 'Paper money' },
  { key: 'startingBalance', label: 'Start balance per model ($)', type: 'num', min: 1, max: 1e6, help: 'Paper cash each model starts a new round with.', note: 'used for the next new round' },
  { group: 'Market data' },
  { key: 'fiveMin.freePrice', label: 'Own price when Chainlink is missing', type: 'bool', help: 'Chainlink\'s own stream needs an API key of your own. Without it the desk works out the price every second from Binance and the official opening prices of the last rounds, and averages it itself. The price to beat is always the official one: no model buys before it is published (about 25 s into the round). Off: no trading without Chainlink.' },
  { key: 'fiveMin.volWindowSec', label: 'Volatility window (s)', type: 'num', min: 60, max: 7200, help: 'How far back the Chainlink volatility (σ) is measured.' },
  { key: 'fiveMin.sigmaFloor', label: 'Volatility floor (bps/√s)', type: 'num', min: 0, max: 100, scale: 1e4, help: 'σ is never taken lower than this.' },
  { key: 'fiveMin.volFromBars', label: 'Volatility floor from Binance 5-minute bars (24 h)', type: 'bool', help: 'σ is never lower than what the last 24 hours of Binance 5-minute bars show.' },
  { key: 'fiveMin.momentumSec', label: 'Binance move window (s)', type: 'num', min: 5, max: 600, help: 'The "Binance move" signals compare the price now with this many seconds ago.' },
  { key: 'fiveMin.chainlinkMaxAgeSec', label: 'Chainlink price may be at most (s) old', type: 'num', min: 1, max: 60, help: 'Older than this and no model trades the coin.' },
  { key: 'fiveMin.maxDataAgeSec', label: 'Binance data may be at most (s) old', type: 'num', min: 1, max: 60, help: 'Older than this and the Binance signals have no value.' },
  { key: 'fiveMin.bookPollMs', label: 'Order book refresh when the stream is missing (ms)', type: 'num', min: 100, max: 5000 },
  { key: 'fiveMin.allowOwnOpening', label: 'Use own opening price until the official one is published', type: 'bool', help: 'The desk measures the price to beat itself (mean of the first minute) so models can trade before Polymarket publishes it.' },
  { group: 'Paper fills' },
  { key: 'fiveMin.latencyMs', label: 'Paper fill delay (ms)', type: 'num', min: 0, max: 5000, help: 'A paper buy fills on the order book this long after the decision, like a real order would.' },
  { key: 'fiveMin.maxAttempts', label: 'Paper attempts per market', type: 'num', min: 1, max: 10, help: 'How often a paper buy that did not fill is retried in the same round (Live never retries).' },
  { group: 'Recording & backtests' },
  { key: 'tapeFile', label: 'Record to this file', type: 'text', help: 'A path; relative to the app folder. Changing it while recording switches to the new file.' },
  { key: 'tapeHz', label: 'Samples a second (3:30 → 0:30 left)', type: 'num', min: 1, max: 10, help: 'More = finer backtests and a bigger file (2/s ≈ 0.3–0.4 GB a day). Applies from the next start of the recording.' },
  { key: 'keepTapeDays', label: 'Keep recording (days)', type: 'num', min: 1, max: 365 },
  { key: 'backtestTape', label: 'Backtests read this recording', type: 'text', help: 'A path; relative to the app folder.' },
  { key: 'backtestDb', label: '… with outcomes from this database', type: 'text' },
  { group: 'Time' },
  { key: 'utcOffset', label: 'Your time zone (UTC ± hours)', type: 'num', min: -12, max: 14, help: 'Used by the signal "Hour of day (your time zone)": UTC plus this many hours, e.g. 1 for Central Europe in winter and 2 in summer, −5 for New York in winter. There is no automatic summer time: change it yourself when the clocks change. Applies at once, to live models and backtests.' },
  { group: 'App' },
  { key: 'port', label: 'Local port', type: 'num', min: 1024, max: 65535, restart: true },
  { key: 'phonePort', label: 'Phone page port (this PC only)', type: 'num', min: 1024, max: 65535, restart: true },
];

const getPath = (o, k) => k.split('.').reduce((x, p) => x?.[p], o);
const setPath = (o, k, v) => { const ps = k.split('.'); let x = o; for (const p of ps.slice(0, -1)) x = x[p] ||= {}; x[ps.at(-1)] = v; };

// Validate the values from the panel (already unscaled) into a new config; lists settings that need a restart.
export function applySettings(cur, values) {
  const next = structuredClone(cur), restart = [];
  for (const s of SETTINGS) {
    if (!s.key || !(s.key in values)) continue;
    let v = values[s.key];
    if (s.type === 'num') { v = Number(v); if (!Number.isFinite(v) || v < s.min || v > s.max) throw new Error(`${s.label}: enter a number between ${s.min} and ${s.max}`); v = s.scale ? v / s.scale : v; }
    else if (s.type === 'bool') v = !!v;
    else v = String(v ?? '').trim().slice(0, 300);
    if (getPath(next, s.key) !== v) { setPath(next, s.key, v); if (s.restart) restart.push(s.label); }
  }
  return { next, restart };
}
export { getPath };
