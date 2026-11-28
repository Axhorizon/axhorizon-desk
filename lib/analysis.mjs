// Results per model, paper account and cumulative P&L.

export function stats(trades, misses = []) {
  const groups = new Map();
  const add = (key, t) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(t); };
  for (const t of trades) { add('ALL', t); add(`${t.bot}|${t.asset}|${t.profile}`, t); add(`${t.bot}|${t.asset}|*`, t); add(`*|*|${t.profile}`, t); }
  const missMap = {};
  for (const m of misses) for (const k of [`${m.bot}|${m.asset}|${m.profile}`, `${m.bot}|${m.asset}|*`, `*|*|${m.profile}`, 'ALL']) missMap[k] = (missMap[k] || 0) + m.n;
  const out = {};
  for (const [key, list] of groups) {
    const settled = list.filter(t => t.settled_at != null);
    const wins = settled.filter(t => t.won === 1).length;
    const cost = settled.reduce((s, t) => s + t.cost, 0), payout = settled.reduce((s, t) => s + t.payout, 0);
    const shares = settled.reduce((s, t) => s + t.shares, 0);
    out[key] = {
      trades: list.length, settled: settled.length, open: list.length - settled.length, wins,
      winRate: settled.length ? wins / settled.length : null, cost, pnl: payout - cost, roi: cost ? (payout - cost) / cost : null,
      breakeven: shares ? cost / shares : null, openCost: list.filter(t => t.settled_at == null).reduce((s, t) => s + t.cost, 0),
      misses: missMap[key] || 0,
    };
  }
  return out;
}

export function account(trades, startingBalance) {
  const spent = trades.reduce((s, t) => s + t.cost, 0);
  const paid = trades.reduce((s, t) => s + (t.payout || 0), 0);
  const open = trades.filter(t => t.settled_at == null);
  const settled = trades.filter(t => t.settled_at != null);
  const today = Math.floor(Date.now() / 86400000) * 86400;
  return {
    startingBalance, cash: startingBalance - spent + paid, openCost: open.reduce((s, t) => s + t.cost, 0), openCount: open.length,
    realized: settled.reduce((s, t) => s + t.pnl, 0), today: settled.filter(t => t.settled_at >= today).reduce((s, t) => s + t.pnl, 0),
  };
}

export function equity(trades) {
  const settled = trades.filter(t => t.settled_at != null).sort((a, b) => a.settled_at - b.settled_at);
  const series = {}; const run = {};
  for (const t of settled) {
    for (const k of ['ALL', t.asset + (t.bot === 'daily' ? '·daily' : ''), 'profile:' + t.profile]) {
      run[k] = (run[k] || 0) + t.pnl; (series[k] ||= []).push([t.settled_at, Math.round(run[k] * 100) / 100]);
    }
  }
  return series;
}

