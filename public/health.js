// Axhorizon Desk – Health page. Shows what tools/health.mjs (a separate read-only process) worked out: how each
// model's real buys compare with the backtest on the recording, its edge with an interval, execution and misses.
// Statistics only – no rules or thresholds of any model are shown.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sg = (v, d = 2) => v == null || !isFinite(v) ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
  const pp = v => v == null || !isFinite(v) ? '–' : sg(v * 100, 1);
  const pc = v => v == null || !isFinite(v) ? '–' : (v * 100).toFixed(1) + '%';
  const ct = v => v == null || !isFinite(v) ? '–' : sg(v * 100, 2) + '¢';
  const cl = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const tm = t => t ? new Date(t * 1000).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
  const st = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
  const LIGHTS = { edge: ['Edge', 'Win rate minus the average price paid. Below zero the model loses money over time; red when the whole 90 % interval is below zero.'],
    drift: ['Backtest', 'Buys only the model made, or only the backtest made, on the same recording. Many of them mean the model behaves differently from its backtest.'],
    exec: ['Execution', 'Price paid against the backtest on the same buys, and the share of orders Polymarket refused (missed).'],
    dd: ['Drawdown', 'Largest drop from a peak, against the backtest\'s drop over the same time at the same stake.'] };
  const WORD = { green: 'OK', yellow: 'Watch', red: 'Off track', grey: 'Too little data' };
  const WHY = { miss: 'Order missed', stop: 'Daily stop / rest', limit: 'Live loss limit', cap: 'Max buys per round', off: 'Desk was not running', nosignal: 'No signal in the Desk', othermode: 'Bought in the other mode', other: 'Other' };
  let D = null, win = st.get('hlWin') || 'd7', timer = null;
  const MODELS = () => window.__deskModels?.() || [];
  const mm = id => MODELS().find(m => m.id === id) || { name: 'Removed model', color: '#94a3b8' };
  const dot = c => `<i class="hl-dot hl-${c}"></i>`;

  function chart(eq) {
    if (!eq || eq.length < 2) return '<div class="dim hl-empty">Too few buys that both the model and the backtest made for a curve.</div>';
    const W = 560, H = 150, P = 8, xs = eq.map(e => e[0]), ys = eq.flatMap(e => [e[1], e[2], 0]);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const X = x => P + (x - x0) / (x1 - x0 || 1) * (W - 2 * P), Y = y => H - P - (y - y0) / (y1 - y0 || 1) * (H - 2 * P);
    const path = i => eq.map((e, k) => (k ? 'L' : 'M') + X(e[0]).toFixed(1) + ' ' + Y(e[i]).toFixed(1)).join(' ');
    return `<svg class="hl-chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="${P}" x2="${W - P}" y1="${Y(0)}" y2="${Y(0)}" class="z"/><path d="${path(2)}" class="b"/><path d="${path(1)}" class="l"/></svg>
      <div class="hl-leg dim"><span><i class="l"></i>Model ${sg(eq.at(-1)[1])} $</span><span><i class="b"></i>Backtest, same buys ${sg(eq.at(-1)[2])} $</span></div>`;
  }
  const kv = rows => `<table class="hl-kv mono">${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;

  // The sections of each model card.
  const S = {
    chart: w => `<h4>Model vs backtest on the same buys</h4>${chart(w.eq)}`,
    calib: w => `<h4>Edge by price paid</h4><table class="hl-t mono"><tr><th>Price</th><th>Buys</th><th>Win</th><th>Edge</th><th>Backtest buys</th><th>Backtest edge</th></tr>
        ${w.calib.map(c => { const b = (w.calibBt || []).find(x => x.range[0] === c.range[0]); return `<tr><td>${c.range[0].toFixed(2)}–${Math.min(1, c.range[1]).toFixed(2)}</td><td>${c.n}</td><td>${pc(c.winRate)}</td><td class="${cl(c.edge)}">${pp(c.edge)}</td><td>${b?.n ?? 0}</td><td class="${cl(b?.edge)}">${pp(b?.edge)}</td></tr>`; }).join('')}</table>
        <p class="dim">Edge in percentage points. 90 % interval: ${w.live.ci ? `${pp(w.live.ci.lo)} … ${pp(w.live.ci.hi)} over ${w.live.ci.rounds} rounds` : 'needs more rounds'}.</p>`,
    diff: w => { const reasons = Object.entries(w.btOnly.reasons || {}).sort((a, b) => b[1].n - a[1].n);
      return `<h4>Where model and backtest differ</h4>${kv([
        ['Same buys', `${w.match.n} · model <span class="${cl(w.match.livePnl)}">${sg(w.match.livePnl)}</span> · backtest <span class="${cl(w.match.btPnl)}">${sg(w.match.btPnl)}</span>`],
        ['Only the model', `${w.liveOnly.n} (${pc(w.liveOnly.share)}) · <span class="${cl(w.liveOnly.pnl)}">${sg(w.liveOnly.pnl)} $</span>`],
        ['Only the backtest', `${w.btOnly.n} (${pc(w.btOnly.share)})`]])}
        ${reasons.length ? `<table class="hl-t mono"><tr><th>Why the model did not buy</th><th>n</th><th>Would have won</th><th>Would have made</th></tr>${reasons.map(([k, r]) => `<tr><td>${WHY[k] || esc(k)}</td><td>${r.n}</td><td>${pc(r.n ? r.won / r.n : null)}</td><td class="${cl(r.pnl)}">${sg(r.pnl)} $</td></tr>`).join('')}</table>` : ''}`; },
    exec: w => `<h4>Execution</h4>${kv([
        ['Paid over the ask at the signal', ct(w.exec.slip)],
        ['Paid vs backtest, same buys', ct(w.match.priceDiff)],
        ['Orders missed', `${w.exec.misses} (${pc(w.exec.missRate)})${w.exec.missedKnown ? ` · would have won ${pc(w.exec.missedWon / w.exec.missedKnown)}` : ''}`]])}`,
    rounds: w => `<h4>Losses in the same round</h4>${kv([
        ['Rounds with buys', `${w.rounds.n} · ${w.rounds.perRound.toFixed(2)} buys per round`],
        ['Rounds with 2+ losses', `${w.rounds.multiLoss} · ${w.rounds.lossesInMulti} of ${w.rounds.losses} losses`],
        ['Worst round', `<span class="${cl(w.rounds.worst)}">${sg(w.rounds.worst)} $</span>`]])}`,
    days: w => `<h4>Per day <span class="dim">newest first</span></h4><table class="hl-t mono"><tr><th>Day</th><th>Buys</th><th>P&amp;L</th><th>Same buys: model</th><th>Same buys: backtest</th><th>Only the model</th></tr>
        ${w.days.map(d => `<tr><td>${d.day}</td><td>${d.n}</td><td class="${cl(d.pnl)}">${sg(d.pnl)}</td><td class="${cl(d.same)}">${sg(d.same)}</td><td class="${cl(d.sameBt)}">${sg(d.sameBt)}</td><td class="${cl(d.only)}">${sg(d.only)}</td></tr>`).join('')}</table>`,
  };
  // Health page: every model as a full card, all sections open – the same layout as the detailed monitor.
  const WINS = [['d1', '24 h'], ['d7', '7 days'], ['all', '30 days'], ['change', 'Since rules changed']];
  function keyFigures(m) {
    const ws = WINS.filter(([k]) => m.windows[k]);
    const row = (label, f, tip) => `<tr><td${tip ? ` title="${esc(tip)}"` : ''}>${label}</td>${ws.map(([k]) => `<td class="${k === win ? 'sel ' : ''}${f(m.windows[k]).c || ''}">${f(m.windows[k]).v}</td>`).join('')}</tr>`;
    const V = (v, c) => ({ v, c });
    return `<h4>Key figures</h4><table class="hl-t mono hc-kf"><tr><th></th>${ws.map(([k, l]) => `<th class="${k === win ? 'sel' : ''}">${l}</th>`).join('')}</tr>
      ${row('Buys', w => V(w.live.n || 0))}
      ${row('Win rate', w => V(pc(w.live.winRate)))}
      ${row('Avg price', w => V(w.live.price ? w.live.price.toFixed(3) : '–'))}
      ${row('Edge', w => V(pp(w.live.edge), cl(w.live.edge)), 'Win rate minus average price, percentage points')}
      ${row('90 % interval', w => V(w.live.ci ? pp(w.live.ci.lo) + ' … ' + pp(w.live.ci.hi) : '–', 'dim'), 'Resampling whole 5-minute rounds')}
      ${row('Backtest edge', w => V(pp(w.bt.edge), cl(w.bt.edge)))}
      ${row('P&amp;L $', w => V(sg(w.live.pnl), cl(w.live.pnl)))}
      ${row('Profit factor', w => V(w.live.pf ? w.live.pf.toFixed(2) : '–'))}
      ${row('Max drawdown $', w => V(sg(w.live.dd), w.live.dd < 0 ? 'neg' : ''))}
      ${row('Only the model', w => V(`${w.liveOnly.n} · ${pc(w.liveOnly.share)}`))}
      ${row('Only the backtest', w => V(`${w.btOnly.n} · ${pc(w.btOnly.share)}`))}
      ${row('Status', w => V(`<span class="hl-pill hl-${w.overall}">${WORD[w.overall]}</span>`))}
    </table>`;
  }
  function card(m, mode) {
    const w = m.windows[win] || m.windows.d7, s = w.live, md = mm(m.id), wl = (WINS.find(x => x[0] === win) || WINS[1])[1];
    return `<article class="hc">
      <header class="hc-h"><span class="hc-name"><span class="tag" style="color:${md.color};border:1px solid ${md.color}55">${esc(md.name)}</span></span>
        <span class="hl-pill hl-${w.overall}">${WORD[w.overall]}</span>
        <span class="hc-lights">${Object.entries(LIGHTS).map(([k, [l, h]]) => `<span title="${esc(h)}">${dot(w.lights[k])}${l}</span>`).join('')}</span>
        <span class="hc-k mono">
          <span><b class="${cl(s.pnl)}">${sg(s.pnl)}</b><small>P&amp;L $ · ${wl}</small></span>
          <span><b>${s.n || 0}</b><small>${mode === 'live' ? 'Live' : 'Paper'} buys</small></span>
          <span><b>${pc(s.winRate)}</b><small>Win · price ${s.price ? s.price.toFixed(3) : '–'}</small></span>
          <span><b class="${cl(s.edge)}">${pp(s.edge)}</b><small>Edge · backtest ${pp(w.bt.edge)}</small></span>
          <span><b class="dim">${s.ci ? pp(s.ci.lo) + ' … ' + pp(s.ci.hi) : '–'}</b><small>90 % interval</small></span>
        </span></header>
      ${m.changedAt ? `<div class="hc-note dim">Rules changed ${tm(m.changedAt)} – the "Since rules changed" column only counts buys after that.</div>` : ''}
      <div class="hc-b">
        <section class="hc-kf">${keyFigures(m)}</section>
        <section class="hc-ch">${S.chart(w)}</section>
        <section>${S.calib(w)}</section>
        <section>${S.diff(w)}</section>
        <section>${S.exec(w)}${S.rounds(w)}</section>
        <section class="hc-wide">${S.days(w)}</section>
      </div></article>`;
  }

  // The Health page in the top bar: every model as a full card, with its own Paper / Live switch.
  const V = {
    page: { t: 'hpCards', w: 'hpWin', n: 'hpNote', r: 'hpRefresh', seg: 'hpMode', mode: st.get('hpMode') === 'paper' ? 'paper' : 'live' },
  };
  const FOOT = `<footer class="hc-foot dim"><b>Edge</b> = win rate minus the average price paid; below zero a model loses money over time. The 90 % interval resamples whole 5-minute rounds, so several buys in one round count as one event. <b>Backtest</b> = the model's own backtest on the same recorded rounds: buys only the model made or only the backtest made show where they part. <b>Execution</b> = price paid against the ask and against the backtest, and orders Polymarket refused. Read only – this page cannot place orders or change models or settings.</footer>`;
  function render() { for (const v of Object.values(V)) view(v); }
  function view(v) {
    const box = $(v.t); if (!box) return;
    const mode = v.mode;
    if (v.seg) for (const x of $(v.seg).children) x.classList.toggle('on', x.dataset.v === mode);
    const list = D?.data?.modes?.[mode] || [];
    const hasChange = list.some(m => m.windows.change);
    $(v.w).innerHTML = [['d1', '24 h'], ['d7', '7 days'], ['all', '30 days'], ...(hasChange ? [['change', 'Since rules changed']] : [])].map(([k, l]) => `<button data-v="${k}" class="${win === k ? 'on' : ''}">${l}</button>`).join('');
    const d = D?.data;
    $(v.n).innerHTML = D?.running ? 'Updating…' : d ? `Updated ${tm(d.at)}${d.btNote ? ' · <span class="warn">' + esc(d.btNote) + '</span>' : d.btUpto ? ' · backtest to ' + tm(d.btUpto) : ''}` : 'Not computed yet – Refresh, or wait a minute after the Desk starts.';
    if (D?.error) $(v.n).innerHTML += ` · <span class="neg">${esc(D.error)}</span>`;
    if (!list.length) { box.innerHTML = `<p class="dim hc-none">No ${mode === 'live' ? 'Live' : 'paper'} buys in the last 30 days.</p>`; return; }
    box.innerHTML = list.map(m => card(m, mode)).join('') + FOOT;
  }

  async function load() {
    try { const r = await fetch('/api/health', { cache: 'no-store' }); D = await r.json(); } catch { D = null; }
    render();
  }
  function shown() { return document.body.dataset.page === 'health'; }
  window.__healthShow = () => { load(); clearInterval(timer); timer = setInterval(() => { if (shown()) load(); }, 30000); };

  for (const v of Object.values(V)) {
    if (!$(v.t)) continue;
    $(v.w).addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; win = b.dataset.v; st.set('hlWin', win); render(); });
    $(v.r).addEventListener('click', async () => { await fetch('/api/health/refresh', { method: 'POST' }); D = { ...(D || {}), running: true }; render(); setTimeout(load, 3000); });
    if (v.seg) $(v.seg).addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; v.mode = b.dataset.v; st.set('hpMode', v.mode); view(v); });
  }
  window.__healthOk = true;
})();
