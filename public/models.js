// Models & backtest panel: list of the user's models, an editor for one model (side, window, signal rules,
// order and risk settings), add / duplicate / remove, and backtests on the recorded markets.
(() => {
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const get = async u => { const r = await fetch(u, { cache: 'no-store' }); return r.json(); };
  const post = async (u, b) => { try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return await r.json(); } catch (e) { return { error: e.message }; } };
  const say = m => typeof toast === 'function' ? toast(m) : alert(m);
  const usd = v => v == null ? '–' : (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(2);
  const sgn = v => v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
  const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
  const mmss = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const toSec = v => { const m = String(v).trim().match(/^(\d+):(\d{1,2})$/); return m ? +m[1] * 60 + +m[2] : Number(v); };
  let CAT = null, cur = null, dirty = false, open = false, BT = null, btDays = '0', btPick = new Set();

  window.openModels = async () => { if (typeof closeDrawer === 'function') closeDrawer(); open = true; $('mpanel').hidden = false; await load(); };
  window.closeModels = () => { if (!open) return; if (dirty && !confirm('Close without saving your changes?')) return; open = false; dirty = false; $('mpanel').hidden = true; };

  async function load(keepId) {
    CAT = await get('/api/models');
    const id = keepId || cur?.id;
    const m = CAT.models.find(x => x.id === id) || CAT.models[0] || null;
    cur = m ? structuredClone(m) : null; dirty = false;
    if (!btPick.size) for (const x of CAT.models.filter(x => x.enabled)) btPick.add(x.id);
    await loadBt(); render();
  }
  async function loadBt() { try { BT = await get('/api/backtest'); } catch {} }

  // ------------------------------------------------------------ layout
  function render() {
    if (!open || !CAT) return;
    $('mpanel').innerHTML = `
      <div class="mph"><b>Models &amp; backtest</b><span class="dim">Build your own rules, switch them on for paper trading, and test them on the recorded markets.</span><button class="gear" id="mpClose">Close ✕</button></div>
      <div class="mpb">
        <aside class="mlist">
          <div class="mlh"><span>Your models</span><button class="btn" id="mAdd">+ New</button></div>
          ${CAT.models.map(m => `<div class="mli ${cur?.id === m.id ? 'sel' : ''}" data-id="${m.id}">
            <i class="sw" style="background:${m.color}"></i><span class="nm">${esc(m.name)}</span>
            <label class="tg" title="Switched on for paper trading"><input type="checkbox" data-on="${m.id}" ${m.enabled ? 'checked' : ''}><span></span></label></div>`).join('') || '<div class="dim pad">No models yet.</div>'}
          <div class="mlh sub"><span>Axhorizon strategies</span></div>
          ${(CAT.member || []).map(m => `<div class="mli lock" title="From your Axhorizon account – the rules stay on Axhorizon's server"><i class="sw" style="background:${m.color}"></i><span class="nm">${esc(m.name)} 🔒</span>
            <label class="tg"><input type="checkbox" data-on="${m.id}" ${m.enabled ? 'checked' : ''}><span></span></label></div>`).join('') || '<div class="note pad">Members sign in under ⚙ Settings to get Axhorizon\'s own models here. They are read from Axhorizon\'s server and never saved on this PC.</div>'}
        </aside>
        <section class="medit" id="medit">${cur ? editor() : '<div class="dim pad">Create a model with “+ New”.</div>'}</section>
        <section class="mbt" id="mbt">${backtest()}</section>
      </div>`;
    wire();
  }

  function editor() {
    const m = cur, sig = CAT.signals, opt = (o, v) => Object.entries(o).map(([k, x]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(typeof x === 'string' ? x : x.label)}</option>`).join('');
    return `
      <div class="eh"><input id="eName" class="big" value="${esc(m.name)}" maxlength="40"><input id="eColor" type="color" value="${m.color}" title="Colour">
        <span class="sp"></span><button class="btn" id="eDup">Duplicate</button><button class="btn danger" id="eDel">Remove</button><button class="btn primary" id="eSave">${dirty ? 'Save changes ●' : 'Saved'}</button></div>
      <div class="egrid">
        <div class="card"><h5>1 · Which side to buy</h5><select id="eSide">${opt(CAT.sides, m.side)}</select>
          <div class="note">Every rule below is measured for this side: a positive move is in our favour.</div></div>
        <div class="card"><h5>2 · When in the round</h5>
          <div class="rowg"><label>From<input id="eFrom" value="${mmss(m.window.from)}" size="5"></label><label>to<input id="eTo" value="${mmss(m.window.to)}" size="5"></label><span class="dim">left (m:ss)</span></div>
          <div class="rowg"><label>Follow-on after the window (s)<input id="eCarry" type="number" min="0" max="60" step="1" value="${m.order.carrySeconds || 0}"></label></div>
          <div class="note">Follow-on: a signal that started inside the window may still buy up to this many seconds after it closes, if it holds without a break on the same side. 0 = off.</div>
          <div class="note">A round lasts 5:00. The model may buy only between these times left.</div></div>
      </div>
      <div class="card"><h5>3 · Signals – all must hold <span class="dim">(${m.conditions.length})</span></h5>
        <table class="ct">${m.conditions.map((c, i) => `<tr data-i="${i}">
          <td><select data-f="signal">${opt(sig, c.signal)}</select></td>
          <td><select data-f="op">${CAT.ops.map(o => `<option ${o === c.op ? 'selected' : ''}>${o}</option>`).join('')}</select></td>
          <td><input data-f="value" type="number" step="any" value="${c.value}"></td>
          <td class="dim u">${esc(sig[c.signal]?.unit || '')}</td>
          <td class="dim hlp" title="${esc(sig[c.signal]?.help || '')}">ⓘ</td>
          <td><button class="btn x" data-del="${i}" title="Remove signal">✕</button></td></tr>`).join('')}</table>
        <button class="btn" id="eAddC">+ Add signal</button>
        <details class="cat"><summary>What the signals mean</summary>${Object.values(sig).map(s => `<div><b>${esc(s.label)}</b> <span class="dim">${esc(s.unit)}</span> – ${esc(s.help)}</div>`).join('')}</details></div>
      <div class="egrid">
        <div class="card"><h5>4 · Order</h5>
          <div class="rowg"><label>Stake $<input id="oStake" type="number" min="1" step="1" value="${m.order.stake}"></label><label>Max price<input id="oMax" type="number" min="0.02" max="0.99" step="0.01" value="${m.order.maxPrice}"></label></div>
          <div class="rowg"><label>Limit + cents<input id="oExtra" type="number" min="0" max="20" step="1" value="${m.order.extraCents}"></label><label>Signal must hold (s)<input id="oConf" type="number" min="0" max="30" step="1" value="${m.order.confirmSeconds}"></label></div>
          <div class="rowg"><label>Take up to % of each level<input id="oFill" type="number" min="1" max="100" step="1" value="${Math.round(m.order.fillShare * 100)}"></label><label>Minimum $<input id="oMin" type="number" min="0" step="1" value="${m.order.minSpend}"></label></div></div>
        <div class="card"><h5>5 · Risk</h5>
          <div class="rowg"><label>Daily stop $ (0 = off)<input id="rStop" type="number" min="0" step="1" value="${m.risk.dailyStopUsd}"></label><label>Max buys a day (0 = off)<input id="rMax" type="number" min="0" step="1" value="${m.risk.maxBuysPerDay}"></label></div>
          <div class="note">Daily stop: no new buys once today's settled result is at or below minus this amount (Stockholm day). It is set at the model's stake; in Live it follows your Live stake with the same ratio (e.g. 20 $ at a 7 $ stake → 22.86 $ at 8 $). One buy per market and model, always.</div></div>
      </div>`;
  }

  function backtest() {
    const b = BT || {}, res = b.result, run = b.status === 'running';
    const pick = CAT.models.map(m => `<label class="chk"><input type="checkbox" data-bt="${m.id}" ${btPick.has(m.id) ? 'checked' : ''}><i class="sw" style="background:${m.color}"></i>${esc(m.name)}</label>`).join('');
    const prog = run ? `<div class="prog"><i style="width:${Math.round((b.progress?.share ?? 0) * 100)}%"></i></div><div class="dim">Reading the recording… ${b.progress?.markets ?? 0} markets, ${b.progress?.seconds ?? 0} s</div>` : '';
    const sum = !res ? '' : `<table class="dt bt"><tr><th>Model</th><th>Trades</th><th>Won</th><th>P&amp;L</th><th>ROI</th><th>Days +</th><th>Worst day</th><th>Max drawdown</th></tr>${Object.entries(res.models).map(([id, r]) =>
      `<tr><td><i class="sw" style="background:${r.color}"></i>${esc(r.name)}</td><td>${r.trades}</td><td>${r.winRate == null ? '–' : (r.winRate * 100).toFixed(1) + '%'}</td><td class="${cls(r.pnl)}">${sgn(r.pnl)}</td><td class="${cls(r.roi)}">${r.roi == null ? '–' : (r.roi * 100).toFixed(1) + '%'}</td><td>${r.daysPlus}/${r.daysTraded}</td><td class="${cls(r.worstDay)}">${sgn(r.worstDay)}</td><td class="neg">${sgn(r.maxDrawdown)}</td></tr>`).join('')}</table>
      <div class="dim">${res.markets} markets · ${res.seconds} s</div>`;
    const days = !res ? '' : (() => {
      const ids = Object.keys(res.models), all = [...new Set(ids.flatMap(id => res.models[id].days.map(d => d.day)))].sort().reverse();
      return `<h5>Day by day</h5><table class="dt bt"><tr><th>Day</th>${ids.map(id => `<th style="color:${res.models[id].color}">${esc(res.models[id].name)}</th>`).join('')}</tr>${all.map(d => `<tr><td>${d}</td>${ids.map(id => { const x = res.models[id].days.find(y => y.day === d); return `<td>${x ? `${x.n}/${x.lost} <span class="${cls(x.pnl)}">${sgn(x.pnl)}</span>${x.skipped ? ` <span class="dim" title="buys skipped by daily stop / max buys">(${x.skipped} stopped)</span>` : ''}` : '<span class="dim">–</span>'}</td>`; }).join('')}</tr>`).join('')}</table>
      <div class="note">Cell = buys / lost · result. Same rules, confirmation and fills on the recorded order book as paper trading; outcomes are Polymarket's official results.</div>`;
    })();
    return `<h4>Backtest</h4>
      <div class="note">Runs the chosen models over the recording (⚙ Settings → Recording &amp; backtests) – exactly the rules you see, including unsaved changes to the open model.</div>
      <div class="btpick">${pick}</div>
      <div class="rowg"><select id="btDays"><option value="0" ${btDays === '0' ? 'selected' : ''}>All recorded days</option>${[1, 3, 7, 14, 30].map(d => `<option value="${d}" ${btDays === String(d) ? 'selected' : ''}>Last ${d} day${d > 1 ? 's' : ''}</option>`).join('')}</select>
        ${run ? '<button class="btn danger" id="btStop">Stop</button>' : '<button class="btn primary" id="btRun">Run backtest</button>'}</div>
      ${prog}${b.status === 'error' ? `<div class="warnbox bad">${esc(b.error)}</div>` : ''}${sum}${days}
      <div class="axbanner wide bottom"><img src="brand/logo.svg" alt="Axhorizon"><b>POLYMARKET DESK</b><p>Test your models on everything the desk has recorded.</p></div>`;
  }

  // ------------------------------------------------------------ editing
  function readEditor() {
    if (!cur || !$('eName')) return;
    cur.name = $('eName').value; cur.color = $('eColor').value; cur.side = $('eSide').value;
    cur.window = { from: toSec($('eFrom').value), to: toSec($('eTo').value) };
    cur.conditions = [...document.querySelectorAll('.ct tr')].map(tr => ({ signal: tr.querySelector('[data-f=signal]').value, op: tr.querySelector('[data-f=op]').value, value: Number(tr.querySelector('[data-f=value]').value) }));
    cur.order = { stake: +$('oStake').value, maxPrice: +$('oMax').value, extraCents: +$('oExtra').value, confirmSeconds: +$('oConf').value, carrySeconds: +$('eCarry').value, fillShare: +$('oFill').value / 100, minSpend: +$('oMin').value };
    cur.risk = { dailyStopUsd: +$('rStop').value, maxBuysPerDay: +$('rMax').value };
  }
  const markDirty = () => { dirty = true; const b = $('eSave'); if (b) b.textContent = 'Save changes ●'; };
  async function save() {
    readEditor(); const r = await post('/api/models', cur);
    if (r.error) return say(r.error);
    dirty = false; say(`Saved “${r.model.name}”`); await load(r.model.id); window.loadSlow?.();
  }
  function wire() {
    $('mpClose').onclick = window.closeModels;
    $('mAdd').onclick = async () => {
      if (dirty && !confirm('Discard unsaved changes?')) return;
      const r = await post('/api/models', { ...CAT.blank, enabled: false }); if (r.error) return say(r.error);
      say('New model added (switched off) – set its rules and save'); await load(r.model.id);
    };
    for (const el of document.querySelectorAll('.mli:not(.lock)')) el.onclick = async e => {
      if (e.target.closest('label.tg')) return;
      if (dirty && !confirm('Discard unsaved changes?')) return;
      cur = structuredClone(CAT.models.find(x => x.id === el.dataset.id)); dirty = false; render();
    };
    for (const el of document.querySelectorAll('[data-on]')) el.onchange = async () => {
      const m = CAT.models.find(x => x.id === el.dataset.on) || (CAT.member || []).find(x => x.id === el.dataset.on); const r = await post('/api/models', { ...m, enabled: el.checked });
      if (r.error) { el.checked = !el.checked; return say(r.error); }
      say(`${m.name} ${el.checked ? 'switched on – it trades paper on coins set to Paper' : 'switched off'}`); await load(cur?.id); window.loadSlow?.();
    };
    if (cur && $('eName')) {
      for (const el of $('medit').querySelectorAll('input, select')) { el.addEventListener('input', markDirty); el.addEventListener('change', markDirty); }
      for (const el of $('medit').querySelectorAll('[data-f=signal]')) el.addEventListener('change', () => { readEditor(); render(); markDirty(); });
      $('eSave').onclick = save;
      $('eAddC').onclick = () => { readEditor(); cur.conditions.push({ signal: 'spotSigma', op: '>=', value: 1 }); dirty = true; render(); };
      for (const b of document.querySelectorAll('[data-del]')) b.onclick = () => { readEditor(); cur.conditions.splice(+b.dataset.del, 1); dirty = true; render(); };
      $('eDup').onclick = async () => {
        readEditor(); const copy = { ...structuredClone(cur), id: undefined, name: (cur.name + ' copy').slice(0, 40), enabled: false };
        const r = await post('/api/models', copy); if (r.error) return say(r.error); say('Copy added (switched off)'); await load(r.model.id);
      };
      $('eDel').onclick = async () => {
        if (!confirm(`Remove “${cur.name}”? Its past trades stay in the history.`)) return;
        const r = await post('/api/models/delete', { id: cur.id }); if (r.error) return say(r.error);
        btPick.delete(cur.id); cur = null; say('Model removed'); await load(); window.loadSlow?.();
      };
    }
    wireBt();
  }
  function wireBt() {
    for (const el of document.querySelectorAll('[data-bt]')) el.onchange = () => { el.checked ? btPick.add(el.dataset.bt) : btPick.delete(el.dataset.bt); };
    if ($('btDays')) $('btDays').onchange = () => { btDays = $('btDays').value; };
    if ($('btRun')) $('btRun').onclick = async () => {
      if (cur && $('eName')) readEditor();
      const list = CAT.models.filter(m => btPick.has(m.id)).map(m => m.id === cur?.id ? cur : m);
      if (!list.length) return say('Tick at least one model to test');
      const r = await post('/api/backtest', { models: list, days: Number(btDays) }); if (r.error) return say(r.error);
      await loadBt(); render();
    };
    if ($('btStop')) $('btStop').onclick = async () => { await post('/api/backtest/stop', {}); await loadBt(); render(); };
  }

  // refreshed from the main loop: only the backtest part, so typing in the editor is never disturbed
  let lastBt = '';
  window.modelsTick = async () => {
    if (!open) return;
    const s = typeof S !== 'undefined' ? S?.backtest : null; const key = JSON.stringify(s);
    if (key === lastBt) return; lastBt = key;
    await loadBt(); const el = $('mbt'); if (el) { el.innerHTML = backtest(); wireBt(); }
  };
  window.__modelsOk = true;
})();
