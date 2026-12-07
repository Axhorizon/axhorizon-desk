// Models page: list of the user's models, an editor for one model (side, window, signal rules, order and risk
// settings), add / duplicate / remove. Backtest page (right part): backtests on the recorded markets – the Recording
// column on its left is built by terminal.js. Unsaved changes to the open model stay while you switch pages, and a
// backtest uses them.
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
  let CAT = null, cur = null, dirty = false, BT = null, btDays = '0', btPick = new Set();
  const page = () => document.body.dataset.page;
  const open = { get models() { return page() === 'models'; }, get bt() { return page() === 'backtest'; } };

  window.openModels = async () => { if (CAT && dirty) render(); else await load(); };
  window.openBacktest = async () => { if (!CAT) await load(); else { await loadBt(); renderBt(); } };
  // A page switch never loses unsaved edits; only a reload of the window would, so the window asks first.
  addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

  async function load(keepId) {
    CAT = await get('/api/models');
    const id = keepId || cur?.id;
    const m = CAT.models.find(x => x.id === id) || CAT.models[0] || null;
    cur = m ? structuredClone(m) : null; dirty = false;
    if (!btPick.size) for (const x of CAT.models.filter(x => x.enabled)) btPick.add(x.id);
    await loadBt(); render(); renderBt();
  }
  async function loadBt() { try { BT = await get('/api/backtest'); } catch {} }

  // ------------------------------------------------------------ layout
  function render() {
    if (!CAT) return;
    const keep = $('medit')?.scrollTop || 0;
    $('mpanel').innerHTML = `
        <aside class="mlist">
          <div class="mlh"><span>Your models</span><span class="mlb"><button class="btn" id="mImp" title="Add models from .axmodel.json files – they arrive switched off">Import</button><button class="btn" id="mAdd">+ New</button></span></div>
          <input type="file" id="mFile" accept=".json,application/json" multiple hidden>
          ${CAT.models.map(m => `<div class="mli ${cur?.id === m.id ? 'sel' : ''}" data-id="${m.id}">
            <i class="sw" style="background:${m.color}"></i><span class="nm">${esc(m.name)}</span>
            <label class="tg" title="Switched on for paper trading"><input type="checkbox" data-on="${m.id}" ${m.enabled ? 'checked' : ''}><span></span></label></div>`).join('') || '<div class="dim pad">No models yet.</div>'}
          <div class="mlh sub"><span>Axhorizon strategies</span></div>
          ${(CAT.member || []).map(m => `<div class="mli lock" title="From your Axhorizon account – the rules stay on Axhorizon's server"><i class="sw" style="background:${m.color}"></i><span class="nm">${esc(m.name)} 🔒</span>
            <label class="tg"><input type="checkbox" data-on="${m.id}" ${m.enabled ? 'checked' : ''}><span></span></label></div>`).join('') || '<div class="note pad">Members sign in on the <a href="#" data-go="account">Account</a> page to get Axhorizon\'s own models here. They are read from Axhorizon\'s server and never saved on this PC.</div>'}
        </aside>
        <section class="medit" id="medit">${cur ? editor() : '<div class="dim pad">Create a model with “+ New”.</div>'}</section>`;
    if ($('medit')) $('medit').scrollTop = keep;
    wire();
  }

  function editor() {
    const m = cur, sig = CAT.signals, opt = (o, v) => Object.entries(o).map(([k, x]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(typeof x === 'string' ? x : x.label)}</option>`).join('');
    return `
      <div class="eh"><input id="eName" class="big" value="${esc(m.name)}" maxlength="40"><input id="eColor" type="color" value="${m.color}" title="Colour">
        <span class="sp"></span><button class="btn" id="eBt" title="Run this model – with any unsaved changes – on the recording">Backtest ▸</button><button class="btn" id="eExp" title="Save this model – as it is on screen – to a file you can share or import on another Desk">Export</button><button class="btn" id="eDup">Duplicate</button><button class="btn danger" id="eDel">Remove</button><button class="btn primary" id="eSave">${dirty ? 'Save changes ●' : 'Saved'}</button></div>
      <div class="egrid">
        <div class="card"><h5>1 · Which side to buy</h5><select id="eSide">${opt(CAT.sides, m.side)}</select>
          <div class="note">Every rule below is measured for this side: a positive move is in our favour.</div></div>
        <div class="card"><h5>2 · When in the round</h5>
          <div class="rowg"><label>From<input id="eFrom" value="${mmss(m.window.from)}" size="5"></label><label>to<input id="eTo" value="${mmss(m.window.to)}" size="5"></label><span class="dim">left (m:ss)</span></div>
          <div class="rowg"><label>Follow-on after the window (s)<input id="eCarry" type="number" min="0" max="60" step="1" value="${m.order.carrySeconds || 0}"></label></div>
          <div class="note">Follow-on: a signal that started inside the window may still buy up to this many seconds after it closes, if it holds without a break on the same side. 0 = off.</div>
          <div class="note">A round lasts 5:00. The model may buy only between these times left.</div></div>
      </div>
      <div class="card conds"><h5>3 · Conditions</h5>
        <div class="note how">A condition compares one signal – or two combined with − + × ÷ – with a number or with another signal. Each signal can be read now, as it was N seconds ago, as its change over N seconds, or as its lowest, highest or average over N seconds, always inside the current round. Signals of another coin are measured in the direction of this coin's side, so "BTC spot vs price to beat" is positive when BTC moves our way. A condition can also be turned around (NOT), use the size of a value whichever way it points (|x|), or need to hold for a number of seconds before it counts.</div>
        <div class="cgh"><span></span><span>Coin</span><span>Signal</span><span>Read</span><span>Seconds</span><span></span></div>
        <div class="cgt">All of these must hold <span class="dim mono">${m.conditions.length}</span></div>
        ${m.conditions.map((c, i) => cblock(c, 'm.' + i, i + 1)).join('')}
        <div class="cadd"><button class="btn" data-addc="m">+ Add condition</button></div>
        ${(m.anyOf || []).map((g, gi) => `<div class="cgt grp">Any of group ${gi + 1} – at least one must hold <span class="dim mono">${g.length}</span><button class="btn x" data-delg="${gi}" title="Remove this group">Remove group</button></div>
          ${g.map((c, i) => cblock(c, 'g.' + gi + '.' + i, (gi + 1) + '.' + (i + 1))).join('')}
          <div class="cadd"><button class="btn" data-addc="g.${gi}">+ Add condition to group ${gi + 1}</button></div>`).join('')}
        <div class="cadd"><button class="btn" id="eAddG">+ Add an any-of group</button><span class="dim">A group holds when one of its conditions holds – for "this or that" rules.</span></div>
        <details class="cat"><summary>What the signals mean</summary>${Object.values(sig).map(x => `<div><b>${esc(x.label)}</b> <span class="dim">${esc(x.unit)}</span> – ${esc(x.help)}</div>`).join('')}</details></div>
      <div class="egrid">
        <div class="card"><h5>4 · Order</h5>
          <div class="rowg"><label>Stake $<input id="oStake" type="number" min="1" step="1" value="${m.order.stake}"></label><label>Max price<input id="oMax" type="number" min="0.02" max="0.99" step="0.01" value="${m.order.maxPrice}"></label></div>
          <div class="rowg"><label>Limit + cents<input id="oExtra" type="number" min="0" max="20" step="1" value="${m.order.extraCents}"></label><label>Signal must hold (s)<input id="oConf" type="number" min="0" max="30" step="1" value="${m.order.confirmSeconds}"></label></div>
          <div class="rowg"><label>Take up to % of each level<input id="oFill" type="number" min="1" max="100" step="1" value="${Math.round(m.order.fillShare * 100)}"></label><label>Minimum $<input id="oMin" type="number" min="0" step="1" value="${m.order.minSpend}"></label></div>
          <div class="rowg"><label>Highest limit (empty = max price)<input id="oMaxLim" type="number" min="0.02" max="0.99" step="0.01" value="${m.order.maxLimit ?? ''}"></label><label></label></div>
          <div class="note">Max price caps the ask a signal accepts. Highest limit lets the order itself go higher (e.g. max price 0.65, limit + 3 cents, highest limit 0.68), so a fast-moving signal still fills. In Live the minimum stake follows the highest limit.</div>
          <h5 class="sub">Exit (paper and backtest)</h5>
          <div class="rowg"><label class="chk"><input id="xOn" type="checkbox" ${m.exit?.on ? 'checked' : ''}> Sell a losing buy</label><label>If our best bid is at or below<input id="xBid" type="number" min="0.01" max="0.99" step="0.01" value="${m.exit?.maxBid ?? 0.2}"></label></div>
          <div class="rowg"><label>Sell window from (m:ss left)<input id="xFrom" value="${mmss(m.exit?.from ?? 299)}"></label><label>until (m:ss left)<input id="xTo" value="${mmss(m.exit?.to ?? 5)}"></label></div>
          <div class="rowg"><label>Take up to % of each bid level<input id="xShare" type="number" min="1" max="100" step="1" value="${Math.round((m.exit?.share ?? 0.5) * 100)}"></label><label></label></div>
          <div class="note">Any time inside the sell window after the buy: the first moment our side's best bid is at or below the price, the open paper buy is sold into the bids (what does not sell settles as usual). 4:59 to 0:05 = any time in the round. Live buys are not sold.</div></div>
        <div class="card"><h5>5 · Risk</h5>
          <div class="rowg"><label>Daily stop $ (0 = off)<input id="rStop" type="number" min="0" step="1" value="${m.risk.dailyStopUsd}"></label><label>Max buys a day (0 = off)<input id="rMax" type="number" min="0" step="1" value="${m.risk.maxBuysPerDay}"></label></div>
          <div class="rowg"><label>Rest after the stop, hours (0 = until midnight)<input id="rRest" type="number" min="0" max="72" step="1" value="${m.risk.restHours || 0}"></label><label>Max buys per round (0 = off)<input id="rRound" type="number" min="0" max="7" step="1" value="${m.risk.maxBuysPerRound || 0}" title="How many coins the model may buy in one 5-minute round. The first coins to give a signal get the slots."></label></div>
          <div class="note">Daily stop: no new buys once today's settled result is at or below minus this amount (Stockholm day). It is set at the model's stake; in Live it follows your Live stake with the same ratio (e.g. 20 $ at a 7 $ stake → 22.86 $ at 8 $). One buy per market and model, always. With a rest set, the model stops for that many hours from the moment the stop is reached (even past midnight), then counts from 0 again; the count also restarts at midnight.</div></div>
      </div>`;
  }

  // One condition: row 1 the first term, row 2 an optional second term (− + × ÷), row 3 the comparison (a number,
  // or a signal plus an offset), row 4 NOT / |x| / hold and the condition as text. Fields that do not apply are
  // hidden in place, so a block never changes size.
  const OPS_TXT = { '>=': '≥', '<=': '≤', '>': '>', '<': '<' }, MATH_TXT = { '-': '−', '+': '+', '*': '×', '/': '÷' };
  const FN_SHORT = { ago: x => x + ' s ago', change: x => 'change ' + x + ' s', min: x => 'low ' + x + ' s', max: x => 'high ' + x + ' s', avg: x => 'avg ' + x + ' s' };
  const termTxt = t => (t.coin && t.coin !== 'self' ? t.coin.toUpperCase() + ' ' : '') + (CAT.signals[t.signal]?.label || t.signal) + (t.fn && t.fn !== 'now' ? ' · ' + FN_SHORT[t.fn](t.secs) : '');
  const condTxt = c => { let e = termTxt(c.a) + (c.math ? ' ' + MATH_TXT[c.math] + ' ' + termTxt(c.b) : ''); if (c.abs) e = '|' + e + '|';
    const r = c.vs ? termTxt(c.vs) + (c.value ? (c.value < 0 ? ' − ' : ' + ') + Math.abs(c.value) : '') : String(c.value);
    return (c.not ? 'NOT ' : '') + e + ' ' + OPS_TXT[c.op] + ' ' + r + (c.hold ? ' · held ' + c.hold + ' s' : ''); };
  const coinOpt = v => CAT.coins.map(k => `<option value="${k}" ${k === v ? 'selected' : ''}>${k === 'self' ? 'This coin' : k.toUpperCase()}</option>`).join('');
  const sigOpt = v => { const g = {}; for (const [k, x] of Object.entries(CAT.signals)) (g[x.g] ||= []).push([k, x]);
    return Object.entries(g).map(([n, l]) => `<optgroup label="${esc(n)}">${l.map(([k, x]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(x.label)}${x.unit && !x.label.includes('(' + x.unit + ')') ? ' (' + esc(x.unit) + ')' : ''}</option>`).join('')}</optgroup>`).join(''); };
  const fnOpt = v => Object.entries(CAT.fns).map(([k, x]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${esc(x)}</option>`).join('');
  const T = (t, p) => { t = t || { signal: 'spotBps', coin: 'self', fn: 'now', secs: 0 };
    return `<select data-t="${p}.coin" class="tc">${coinOpt(t.coin || 'self')}</select><select data-t="${p}.signal" class="ts">${sigOpt(t.signal)}</select><select data-t="${p}.fn" class="tf">${fnOpt(t.fn || 'now')}</select><input data-t="${p}.secs" class="tn mono ${!t.fn || t.fn === 'now' ? 'off' : ''}" type="number" min="1" max="300" step="1" value="${t.secs || 30}">`; };
  function cblock(c, path, label) {
    const kind = c.vs ? (c.vs.coin || 'self') : 'num';
    return `<div class="cb ${c.math ? '' : 'nomath'} ${c.vs ? 'vs' : 'num'}" data-path="${path}">
      <span class="cn mono">${label}</span>${T(c.a, 'a')}<button class="btn x" data-delc="${path}" title="Remove condition">✕</button>
      <select data-f="math" class="cm" title="Combine with a second signal: minus, plus, times or divided by">${Object.entries(CAT.math).map(([k, x]) => `<option value="${k}" ${k === (c.math || '') ? 'selected' : ''}>${k ? MATH_TXT[k] : '—'}</option>`).join('')}</select><span class="bt">${T(c.b, 'b')}</span><span></span>
      <select data-f="op" class="co">${CAT.ops.map(o => `<option value="${o}" ${o === c.op ? 'selected' : ''}>${OPS_TXT[o]}</option>`).join('')}</select>
      <select data-f="kind" class="ck"><option value="num" ${kind === 'num' ? 'selected' : ''}>Number</option>${CAT.coins.map(k => `<option value="${k}" ${kind === k ? 'selected' : ''}>${k === 'self' ? 'This coin' : k.toUpperCase()}</option>`).join('')}</select>
      <span class="cv"><input data-f="value" class="mono" type="number" step="any" value="${c.value ?? 0}"><span class="vsx"><select data-t="vs.signal" class="ts">${sigOpt(c.vs?.signal || 'spotBps')}</select></span></span><span class="vsx"><select data-t="vs.fn" class="tf">${fnOpt(c.vs?.fn || 'now')}</select></span><span class="vsx"><input data-t="vs.secs" class="tn mono ${!c.vs?.fn || c.vs.fn === 'now' ? 'off' : ''}" type="number" min="1" max="300" step="1" value="${c.vs?.secs || 30}"></span><span class="vsx plus mono" title="Added to the compared signal">+ <input data-f="offset" class="mono" type="number" step="any" value="${c.vs ? c.value : 0}"></span>
      <span class="opts"><button class="btn tog ${c.not ? 'on' : ''}" data-f="not" title="Turn the condition around">NOT</button><button class="btn tog ${c.abs ? 'on' : ''}" data-f="abs" title="Size of the value, whichever way it points">|x|</button></span>
      <span class="ctx dim" title="${esc(condTxt(c))}">${esc(condTxt(c))}</span><span class="hl">held for</span><input data-f="hold" class="mono tn" type="number" min="0" max="120" step="1" value="${c.hold || 0}"><span class="dim">s</span>
    </div>`;
  }
  function readBlock(el) {
    const q = k => el.querySelector(`[data-t="${k}"]`), f = k => el.querySelector(`[data-f="${k}"]`);
    const t = p => { const fn = q(p + '.fn').value; return { coin: q(p + '.coin')?.value || 'self', signal: q(p + '.signal').value, fn, secs: fn === 'now' ? 0 : Number(q(p + '.secs').value) }; };
    const math = f('math').value, kind = f('kind').value;
    const c = { a: t('a'), math, b: math ? t('b') : null, abs: f('abs').classList.contains('on'), op: f('op').value, not: f('not').classList.contains('on'), hold: Number(f('hold').value) || 0 };
    if (kind === 'num') { c.vs = null; const v = f('value').value.trim(); c.value = v === '' ? null : Number(v); }
    else { c.vs = { coin: kind, signal: q('vs.signal').value, fn: q('vs.fn').value, secs: q('vs.fn').value === 'now' ? 0 : Number(q('vs.secs').value) }; c.value = Number(f('offset').value) || 0; }
    return c;
  }
  // Shows and hides the fields of a block in place after a choice changed, and refreshes its text.
  function syncBlock(el) {
    const f = k => el.querySelector(`[data-f="${k}"]`);
    el.classList.toggle('nomath', !f('math').value);
    el.classList.toggle('num', f('kind').value === 'num'); el.classList.toggle('vs', f('kind').value !== 'num');
    for (const sel of el.querySelectorAll('select.tf')) { const n = sel.parentElement.querySelector(`[data-t="${sel.dataset.t.replace('.fn', '.secs')}"]`) || el.querySelector(`[data-t="${sel.dataset.t.replace('.fn', '.secs')}"]`); if (n) n.classList.toggle('off', sel.value === 'now'); }
    try { const x = el.querySelector('.ctx'), t = condTxt(readBlock(el)); x.textContent = t; x.title = t; } catch {}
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
    const unsaved = dirty && cur ? `<div class="warnbox">“${esc(cur.name)}” has unsaved changes on the Models page – the backtest uses them.</div>` : '';
    return `<h4>Backtest</h4>
      <div class="note">Runs the ticked models over the recording (left) – exactly their rules, including unsaved changes to the model open on the Models page.</div>${unsaved}
      <div class="btpick">${pick}</div>
      <div class="rowg"><select id="btDays"><option value="0" ${btDays === '0' ? 'selected' : ''}>All recorded days</option>${[1, 3, 7, 14, 30].map(d => `<option value="${d}" ${btDays === String(d) ? 'selected' : ''}>Last ${d} day${d > 1 ? 's' : ''}</option>`).join('')}</select>
        ${run ? '<button class="btn danger" id="btStop">Stop</button>' : '<button class="btn primary" id="btRun">Run backtest</button>'}</div>
      ${prog}${b.status === 'error' ? `<div class="warnbox bad">${esc(b.error)}</div>` : ''}${sum}${days}`;
  }

  // ------------------------------------------------------------ editing
  function readEditor() {
    if (!cur || !$('eName')) return;
    cur.name = $('eName').value; cur.color = $('eColor').value; cur.side = $('eSide').value;
    cur.window = { from: toSec($('eFrom').value), to: toSec($('eTo').value) };
    const blocks = [...document.querySelectorAll('#medit .cb')];
    cur.conditions = blocks.filter(el => el.dataset.path.startsWith('m.')).map(readBlock);
    cur.anyOf = (cur.anyOf || []).map((g, gi) => blocks.filter(el => el.dataset.path.startsWith('g.' + gi + '.')).map(readBlock));
    cur.order = { stake: +$('oStake').value, maxPrice: +$('oMax').value, extraCents: +$('oExtra').value, confirmSeconds: +$('oConf').value, carrySeconds: +$('eCarry').value, fillShare: +$('oFill').value / 100, minSpend: +$('oMin').value, maxLimit: $('oMaxLim').value === '' ? null : +$('oMaxLim').value };
    cur.exit = { on: $('xOn').checked, from: toSec($('xFrom').value), to: toSec($('xTo').value), maxBid: +$('xBid').value, share: +$('xShare').value / 100 };
    cur.risk = { dailyStopUsd: +$('rStop').value, maxBuysPerDay: +$('rMax').value, restHours: +$('rRest').value, maxBuysPerRound: +$('rRound').value };
  }
  const markDirty = () => { dirty = true; const b = $('eSave'); if (b) b.textContent = 'Save changes ●'; };
  async function save() {
    readEditor(); const r = await post('/api/models', cur);
    if (r.error) return say(r.error);
    dirty = false; say(`Saved “${r.model.name}”`); await load(r.model.id); window.loadSlow?.();
  }
  function renderBt() { const el = $('btMain'); if (!el || !CAT) return; el.innerHTML = backtest(); wireBt(); }
  async function runBt() {
    if (cur && $('eName')) readEditor();
    const list = CAT.models.filter(m => btPick.has(m.id)).map(m => m.id === cur?.id ? cur : m);
    if (!list.length) return say('Tick at least one model to test');
    const r = await post('/api/backtest', { models: list, days: Number(btDays) }); if (r.error) return say(r.error);
    await loadBt(); renderBt();
  }
  // ------------------------------------------------------------ import / export
  // A model file holds the rules only: no id, no on/off state, no trades. Axhorizon's own models are never in it –
  // they are not in this list and their rules never reach this PC.
  const FORMAT = 'axhorizon-model';
  const KEYS = ['name', 'color', 'side', 'window', 'conditions', 'anyOf', 'order', 'risk'];
  const rules = m => Object.fromEntries(KEYS.filter(k => m[k] !== undefined).map(k => [k, structuredClone(m[k])]));
  function exportModel() {
    readEditor();
    if (!cur || cur.locked || /^ax_/.test(cur.id)) return say('Axhorizon models cannot be exported');
    const file = { format: FORMAT, version: 1, exported: new Date().toISOString(), model: rules(cur) };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    a.download = (cur.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'model') + '.axmodel.json';
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    say(`Exported “${cur.name}”${dirty ? ' – with the unsaved changes on screen' : ''}`);
  }
  // Reads one file: an exported model, a list of them, or a bare model object.
  function modelsIn(text) {
    let j; try { j = JSON.parse(text); } catch { throw new Error('not a JSON file'); }
    const list = j?.format === FORMAT ? (j.models || [j.model]) : Array.isArray(j) ? j : j?.models || [j];
    const ok = list.filter(m => m && typeof m === 'object' && m.side && m.window);
    if (!ok.length) throw new Error('no model in it');
    return ok;
  }
  async function importFiles(files) {
    if (dirty && !confirm('Discard unsaved changes?')) return;
    const names = new Set(CAT.models.map(m => m.name.toLowerCase()));
    const free = n => { n = String(n || 'Imported model').trim().slice(0, 40); let x = n, i = 2;
      while (names.has(x.toLowerCase())) x = `${n.slice(0, 34)} (${i++})`; names.add(x.toLowerCase()); return x; };
    let added = 0, last = null; const bad = [];
    for (const f of files) {
      let list; try { if (f.size > 512 * 1024) throw new Error('file too big'); list = modelsIn(await f.text()); } catch (e) { bad.push(`${f.name}: ${e.message}`); continue; }
      for (const m of list) {
        const r = await post('/api/models', { ...rules(m), name: free(m.name), enabled: false });
        if (r.error) bad.push(`${f.name}${list.length > 1 ? ' – ' + (m.name || 'model') : ''}: ${r.error}`); else { added++; last = r.model.id; }
      }
    }
    if (added) await load(last);
    say(added ? `Imported ${added} model${added > 1 ? 's' : ''} (switched off)${bad.length ? ' · not imported: ' + bad.join(' · ') : ''}` : 'Nothing imported – ' + bad.join(' · '));
  }

  function wire() {
    $('mImp').onclick = () => $('mFile').click();
    $('mFile').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) importFiles(f); };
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
      for (const el of $('medit').querySelectorAll('.cb')) {
        el.addEventListener('change', () => syncBlock(el)); el.addEventListener('input', () => syncBlock(el));
        for (const b of el.querySelectorAll('.tog')) b.onclick = () => { b.classList.toggle('on'); syncBlock(el); markDirty(); };
      }
      $('eSave').onclick = save;
      $('eBt').onclick = () => { readEditor(); btPick = new Set([cur.id]); window.showPage('backtest'); runBt(); };
      const blank = () => ({ a: { signal: 'spotSigma', coin: 'self', fn: 'now', secs: 0 }, math: '', b: null, abs: false, op: '>=', vs: null, value: 1, not: false, hold: 0 });
      for (const b of document.querySelectorAll('[data-addc]')) b.onclick = () => { readEditor(); const p = b.dataset.addc;
        if (p === 'm') { if (cur.conditions.length >= CAT.limits.conditions) return say('At most ' + CAT.limits.conditions + ' conditions'); cur.conditions.push(blank()); }
        else { const g = cur.anyOf[+p.split('.')[1]]; if (g.length >= CAT.limits.perGroup) return say('At most ' + CAT.limits.perGroup + ' conditions in a group'); g.push(blank()); }
        dirty = true; render(); };
      for (const b of document.querySelectorAll('[data-delc]')) b.onclick = () => { readEditor(); const p = b.dataset.delc.split('.');
        if (p[0] === 'm') cur.conditions.splice(+p[1], 1); else { cur.anyOf[+p[1]].splice(+p[2], 1); if (!cur.anyOf[+p[1]].length) cur.anyOf.splice(+p[1], 1); }
        dirty = true; render(); };
      for (const b of document.querySelectorAll('[data-delg]')) b.onclick = () => { readEditor(); cur.anyOf.splice(+b.dataset.delg, 1); dirty = true; render(); };
      $('eAddG').onclick = () => { readEditor(); cur.anyOf ||= []; if (cur.anyOf.length >= CAT.limits.groups) return say('At most ' + CAT.limits.groups + ' groups'); cur.anyOf.push([blank(), blank()]); dirty = true; render(); };
      $('eExp').onclick = exportModel;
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
  }
  function wireBt() {
    for (const el of document.querySelectorAll('[data-bt]')) el.onchange = () => { el.checked ? btPick.add(el.dataset.bt) : btPick.delete(el.dataset.bt); };
    if ($('btDays')) $('btDays').onchange = () => { btDays = $('btDays').value; };
    if ($('btRun')) $('btRun').onclick = runBt;
    if ($('btStop')) $('btStop').onclick = async () => { await post('/api/backtest/stop', {}); await loadBt(); renderBt(); };
  }

  // refreshed from the main loop: only the backtest part, so typing in the editor is never disturbed
  let lastBt = '';
  window.modelsTick = async () => {
    if (!open.bt) return;
    const s = typeof S !== 'undefined' ? S?.backtest : null; const key = JSON.stringify(s);
    if (key === lastBt) return; lastBt = key;
    await loadBt(); renderBt();
  };
  window.__modelsOk = true;
})();
