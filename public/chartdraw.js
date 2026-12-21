// Round chart drawing, shared by the desk's own chart and every separate chart window (chart.html).
// Top: Chainlink 60 s TWAP (settles), spot, price to beat, buys; bottom: market and desk-model Up %.
window.AXChart = (() => {
  const px = v => v == null ? '–' : v >= 1000 ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v >= 10 ? v.toFixed(3) : v >= 1 ? v.toFixed(4) : v.toFixed(5);
  const sgn = (v, d = 2) => v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
  const pc = (v, d = 1) => v == null ? '–' : (v * 100).toFixed(d) + '%';
  const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const hhmm = t => new Date(t * 1000).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // cv: canvas, d: /api/chart data, hover: mouse x or null, tip: tooltip element, mcol: model id → colour.
  function draw(cv, d, hover, tip, mcol) {
    const g = cv.getContext('2d'), r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
    if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height);
    if (!d || d.error || !d.price) { if (tip) tip.style.display = 'none'; return; }
    const W = r.width, H = r.height, padR = 78, padL = 10, top = 10, h1 = (H - 34) * 0.72, gap = 14, h2 = (H - 34) - h1 - gap, top2 = top + h1 + gap;
    const x = t => padL + (t - d.from) / (d.to - d.from) * (W - padL - padR);
    const vals = [...d.price.map(p => p[1]), ...(d.spot || []).map(p => p[1])]; if (d.k) vals.push(d.k);
    if (!vals.length) return;
    let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.12 || hi * 1e-4; lo -= pad; hi += pad;
    const y = v => top + (1 - (v - lo) / (hi - lo)) * h1, y2 = v => top2 + (1 - v) * h2;
    g.font = '10px "JetBrains Mono", Consolas, monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
    for (const [id, w] of Object.entries(d.windows || {})) { g.fillStyle = mcol(id) + '14'; g.fillRect(x(d.expiry - w[0]), top, x(d.expiry - w[1]) - x(d.expiry - w[0]), h1); }
    for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4, yy = y(v); g.strokeStyle = '#1a212b'; g.lineWidth = 1; g.beginPath(); g.moveTo(padL, yy); g.lineTo(W - padR, yy); g.stroke(); g.fillStyle = '#566173'; g.fillText(px(v), W - padR + 6, yy); }
    const step = (d.to - d.from) > 1800 ? 600 : (d.to - d.from) > 900 ? 120 : 60;
    for (let t = Math.ceil(d.from / step) * step; t <= d.to; t += step) { g.strokeStyle = '#1a212b'; g.beginPath(); g.moveTo(x(t), top); g.lineTo(x(t), top2 + h2); g.stroke(); g.fillStyle = '#566173'; g.textAlign = 'center'; g.fillText(hhmm(t).slice(0, 5), x(t), H - 9); g.textAlign = 'left'; }
    g.strokeStyle = '#3b4656'; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(x(d.start), top); g.lineTo(x(d.start), top + h1); g.stroke(); g.setLineDash([]);
    const line = (ps, f = p => y(p[1])) => { g.beginPath(); ps.forEach((p, i) => i ? g.lineTo(x(p[0]), f(p)) : g.moveTo(x(p[0]), f(p))); };
    const cur = d.price.filter(p => p[0] >= d.start);
    if (d.k && cur.length > 1) {
      const yk = y(d.k);
      for (const [col, clipTop] of [['rgba(46,189,133,.13)', true], ['rgba(240,97,109,.13)', false]]) {
        g.save(); g.beginPath(); clipTop ? g.rect(0, 0, W, yk) : g.rect(0, yk, W, H); g.clip();
        line(cur); g.lineTo(x(cur[cur.length - 1][0]), yk); g.lineTo(x(cur[0][0]), yk); g.closePath(); g.fillStyle = col; g.fill(); g.restore();
      }
    }
    if (d.spot?.length) { line(d.spot); g.strokeStyle = 'rgba(148,163,184,.4)'; g.lineWidth = 1; g.stroke(); }
    const old = d.price.filter(p => p[0] < d.start); if (cur.length && old.length) old.push(cur[0]);
    if (old.length) { line(old); g.strokeStyle = '#6b7687'; g.lineWidth = 1.4; g.stroke(); }
    if (cur.length) { line(cur); g.strokeStyle = '#e6ecf5'; g.lineWidth = 1.8; g.stroke(); }
    const tag = (v, bg, fg) => { const yy = y(v); g.fillStyle = bg; g.fillRect(W - padR + 2, yy - 8, padR - 4, 16); g.fillStyle = fg; g.fillText(px(v), W - padR + 6, yy); };
    if (d.k) { g.strokeStyle = '#cbd5e1'; g.setLineDash([5, 4]); g.lineWidth = 1; g.beginPath(); g.moveTo(padL, y(d.k)); g.lineTo(W - padR, y(d.k)); g.stroke(); g.setLineDash([]); tag(d.k, '#cbd5e1', '#0b0e13'); }
    const last = d.price[d.price.length - 1];
    if (last) tag(last[1], d.k && last[1] < d.k ? '#f0616d' : '#2ebd85', '#0b0e13');
    for (const t of d.trades || []) {
      const p = d.price.find(q => q[0] >= Math.floor(t.t)) || last; if (!p) continue;
      const xx = x(t.t), yy = y(p[1]), up = t.side === 'Up';
      g.fillStyle = mcol(t.profile); g.beginPath();
      if (up) { g.moveTo(xx, yy - 9); g.lineTo(xx - 5, yy - 1); g.lineTo(xx + 5, yy - 1); } else { g.moveTo(xx, yy + 9); g.lineTo(xx - 5, yy + 1); g.lineTo(xx + 5, yy + 1); }
      g.fill(); if (t.won != null) { g.strokeStyle = t.won ? '#2ebd85' : '#f0616d'; g.lineWidth = 1.5; g.stroke(); }
    }
    g.strokeStyle = '#1f2630'; g.strokeRect(padL, top2, W - padL - padR, h2);
    g.strokeStyle = '#3b4656'; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(padL, y2(0.5)); g.lineTo(W - padR, y2(0.5)); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#566173'; g.fillText('Up %', W - padR + 6, top2 + 8); g.fillText('50', W - padR + 6, y2(0.5));
    const pr = (d.prob || []).filter(p => p[0] >= d.from);
    const m = pr.filter(p => p[1] != null), md = pr.filter(p => p[2] != null);
    if (m.length) { line(m, p => y2(p[1])); g.strokeStyle = 'rgba(230,236,245,.75)'; g.lineWidth = 1.3; g.stroke(); }
    if (md.length) { line(md, p => y2(p[2])); g.strokeStyle = '#5b9cff'; g.lineWidth = 1.3; g.stroke(); }
    if (!tip) return;
    if (hover != null && hover > padL && hover < W - padR) {
      const t = d.from + (hover - padL) / (W - padL - padR) * (d.to - d.from);
      g.strokeStyle = '#4b5563'; g.beginPath(); g.moveTo(hover, top); g.lineTo(hover, top2 + h2); g.stroke();
      const near = arr => arr.reduce((b, p) => Math.abs(p[0] - t) < Math.abs(b[0] - t) ? p : b, arr[0] || [0, null]);
      const tw = near(d.price), sp = near(d.spot || []), pb = near(d.prob || []);
      const bps = d.k && tw[1] && tw[0] >= d.start ? (tw[1] / d.k - 1) * 1e4 : null;
      tip.style.display = 'block';
      tip.innerHTML = `${hhmm(tw[0])}<br>TWAP ${px(tw[1])}${bps == null ? '' : ` <span class="${cls(bps)}">${sgn(bps, 1)} bps</span>`}<br><span class="dim">spot ${px(sp[1])}</span><br>Up ${pc(pb[1])} <span class="dim">model ${pc(pb[2])}</span>`;
      tip.style.left = Math.min(hover + 12, W - 170) + 'px'; tip.style.top = '14px';
    } else tip.style.display = 'none';
  }
  // Puts the newest price (/api/price) at the end of both lines. d: /api/chart data. Returns false when d belongs to another round or coin.
  function head(d, h) {
    if (!d?.price || !h || h.error || h.asset !== d.asset || h.start !== d.start) return false;
    if (h.k != null) d.k = h.k; if (h.t == null) return true;
    const put = (a, v) => { if (!a || v == null) return; if (a.length && a[a.length - 1][2]) a.pop(); if (!a.length || h.t > a[a.length - 1][0]) a.push([h.t, v, 1]); };
    put(d.price, h.tw); put(d.spot, h.spot);
    if (d.to !== d.expiry) { const w = d.to - d.from; d.to = h.now; d.from = h.now - w; }
    return true;
  }
  return { draw, head, px, sgn, pc, cls, hhmm };
})();
