// Axhorizon Polymarket Desk – main window. Six pages in the top bar:
//   Paper    every market, the selected coin in detail, the models' paper results, paper money
//   Live     the same market view with only Live in it: live results, live trades and Live control
//   Backtest recording and backtests (backtest part in models.js)
//   Models   the model builder (models.js)
//   Health   each model's real buys against its backtest (health.js; also a tab under Paper and Live)
//   Account  Axhorizon sign-in, strategy key, Axhorizon's models
//   Settings updates and the settings every page shares
const $ = id => document.getElementById(id);
const D = $;
const ASSETS = ['btc', 'eth', 'sol', 'xrp', 'doge', 'bnb', 'hype'];
let S = null, sel = 'btc', CH = null, hover = null, BOOT = null, UI = null, MCAT = null, SET = null;

const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const px = v => v == null ? '–' : v >= 1000 ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v >= 10 ? v.toFixed(3) : v >= 1 ? v.toFixed(4) : v.toFixed(5);
const usd = (v, d = 2) => v == null ? '–' : (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(d);
const sgn = (v, d = 2) => v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
const pc = (v, d = 1) => v == null ? '–' : (v * 100).toFixed(d) + '%';
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const mmss = s => s == null ? '–' : `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const hhmm = t => new Date(t * 1000).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const tstr = t => t ? new Date(t * 1000).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
const get = async u => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const post = async (u, b) => { try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return await r.json(); } catch (e) { return { error: e.message }; } };
let toastT = null;
const toast = m => { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); };
const MODELS = () => S?.models || [];
window.__deskModels = MODELS;   // for the Health page (health.js)
const mcol = id => MODELS().find(m => m.id === id)?.color || '#94a3b8';
const mname = id => MODELS().find(m => m.id === id)?.name || 'Removed model';
const mtag = id => `<span class="tag" style="color:${mcol(id)};border:1px solid ${mcol(id)}55">${esc(mname(id))}</span>`;
const liveIds = () => S?.live?.liveProfiles || [];
const paperOffIds = () => S?.paperOff || [];
const typing = () => document.activeElement?.closest?.('input, select, textarea');

// ---------------------------------------------------------------- pages
const PAGES = ['paper', 'live', 'backtest', 'models', 'health', 'account', 'settings'];
let PAGE = PAGES.includes(location.hash.slice(1)) ? location.hash.slice(1) : PAGES.includes(store.get('axPage')) ? store.get('axPage') : 'paper';
const market = () => PAGE === 'paper' || PAGE === 'live';
// The side panel of the two market pages has two tabs each; the choice is remembered per page.
const RP_TABS = { paper: [['fills', 'Fills & events'], ['paper', 'Paper money']], live: [['live', 'Live control'], ['fills', 'Fills & events']] };
const rpTab = { paper: store.get('axRpPaper') === 'paper' ? 'paper' : 'fills', live: store.get('axRpLive') === 'fills' ? 'fills' : 'live' };

function showPage(p, focus) {
  if (!PAGES.includes(p)) p = 'paper';
  const was = PAGE; PAGE = p; store.set('axPage', p);
  try { history.replaceState(null, '', '#' + p); } catch {}
  document.body.dataset.page = p; closeMenus();
  for (const b of $('pages').children) b.classList.toggle('on', b.dataset.page === p);
  if (market()) {
    if (trView !== p) { trView = p; TR = []; trChips(); loadTrades(); }
    rpShow(focus); render(); loadFills(); requestAnimationFrame(drawChart);
  }
  if (p === 'backtest') { buildRec(); window.openBacktest?.(); }
  if (p === 'models') window.openModels?.();
  if (p === 'health') window.__healthShow?.();
  if (p === 'account') buildAccount();
  if (p === 'settings') { if (focus !== 'keep') buildSettings(); }
  if (was !== p) document.querySelector('.page:not([hidden]) .pgb')?.scrollTo?.(0, 0);
}
$('pages').addEventListener('click', e => { const b = e.target.closest('[data-page]'); if (b) showPage(b.dataset.page); });

function rpShow(focus) {
  if (!market()) return;
  if (focus && RP_TABS[PAGE].some(([k]) => k === focus)) { rpTab[PAGE] = focus; store.set(PAGE === 'paper' ? 'axRpPaper' : 'axRpLive', focus); }
  const cur = rpTab[PAGE];
  $('rpTabs').innerHTML = RP_TABS[PAGE].map(([k, l]) => `<button class="tb ${k === cur ? 'on' : ''}" data-rp="${k}">${l}</button>`).join('');
  $('rp-fills').hidden = cur !== 'fills'; $('rp-paper').hidden = cur !== 'paper'; $('rp-live').hidden = cur !== 'live';
  if (cur === 'paper') buildPaper();
  if (cur === 'live') buildLive();
  if (cur === 'fills') right();
}
$('rpTabs').addEventListener('click', e => { const b = e.target.closest('[data-rp]'); if (b) { document.body.classList.remove('noright'); rpShow(b.dataset.rp); } });

// Top-bar page tabs: Live shows its state (amber = on, red = paused), Backtest a thin progress bar while it runs,
// Account a green dot when signed in, Settings a blue dot when an update is ready. Fixed sizes – nothing moves.
function nav() {
  const l = S.live || {}, b = S.backtest;
  $('pdLive').className = 'pd ' + (l.paused ? 'bad' : l.armed ? 'live' : '');
  $('pdLive').title = l.paused ? 'Live is paused' : l.armed ? 'Live is on' : 'Live is off';
  $('pbBt').style.width = b?.status === 'running' ? Math.max(4, Math.round((b.progress?.share ?? 0) * 100)) + '%' : '0';
  $('pdAcct').className = 'pd ' + (S.account?.email ? 'ok' : '');
  $('pdSet').className = 'pd ' + (S.update?.available ? 'info' : '');
}

// ---------------------------------------------------------------- top bar
function topBar() {
  $('clock').textContent = hhmm(S.t);
  const f = S.feeds || {}, ch = [];
  const age = Math.max(...Object.values(f.chainlink?.ages || { x: Infinity }).map(v => v == null ? Infinity : v));   // no price yet = no data, not 0 s
  const cl = f.chainlink || {};
  if (cl.own?.active?.length) ch.push(chip('Price', 'own TWAP', '', 'Chainlink\'s own stream needs an API key of your own, so the desk works out the price itself: Binance every second, corrected each round by Polymarket\'s opening price, averaged over 60 s' + (cl.own.accuracy ? `. Last hour: ${cl.own.accuracy.bps.toFixed(1)} bps from the official price in the middle round (${cl.own.accuracy.rounds} rounds)` : '')));
  else if (cl.needsKey) ch.push(chip('Chainlink', 'needs key', 'bad', 'Polymarket now requires a Chainlink API key – Live → Live control → Wallet and signer → Chainlink API key'));
  else ch.push(chip('Chainlink', Number.isFinite(age) && age < 1e5 ? `${age.toFixed(1)} s` : 'no data', !(age <= 8) ? 'bad' : age > 5 ? 'warn' : '', cl.authError ? 'No Polymarket API key for the price stream: ' + cl.authError : 'Age of the newest Chainlink price'));
  ch.push(chip('Binance', f.binance?.status || '–', f.binance?.status === 'live' ? '' : 'bad'));
  const pcl = S.clock; if (pcl?.off) ch.unshift(chip('PC clock', `${pcl.offset > 0 ? '+' : ''}${pcl.offset.toFixed(1)} s`, 'bad', `Your PC clock is ${Math.abs(pcl.offset).toFixed(1)} s ${pcl.offset > 0 ? 'ahead' : 'behind'} – Windows Settings → Time & language → Date & time → Sync now`));
  const storm = EV.filter(e => /Order book connection/.test(e.message) && S.t - e.at < 3600).length;
  ch.push(chip('Order books', `${f.clob?.books ?? 0} · ${storm}/h drops`, storm > 20 ? 'bad' : storm > 5 ? 'warn' : ''));
  if (S.recording?.active) ch.push(chip('REC', `${S.recording.sizeMB ?? 0} MB`, 'rec', 'Recording the markets – Backtest page'));
  const u = S.update;
  if (u && (u.available || u.state === 'installing')) {
    const val = u.state === 'downloading' && u.progress != null ? Math.round(u.progress * 100) + ' %' : u.latest || '';
    ch.unshift(`<span class="chip upd" data-upd title="A new version of Axhorizon Desk is ready – click to update"><i class="dot"></i>${u.state === 'installing' ? 'Updating' : u.state === 'downloading' ? 'Downloading' : 'Update'} <span class="mono">${esc(val)}</span></span>`);
  }
  $('health').innerHTML = ch.join('');
  if (D('updBox')) updBox();
}
const chip = (name, val, st, title = name) => `<span class="chip ${st}" title="${esc(title)}"><i class="dot"></i>${esc(name)} <span class="mono">${esc(val)}</span></span>`;
const phoneStatusText = ph => !ph ? '–' : ph.status === 'on' ? (ph.via === 'axhorizon' ? 'On – Axhorizon link' : 'On – Cloudflare backup') : ph.status === 'starting' ? 'Starting… (a few seconds)' : ph.status === 'error' ? 'Cannot connect – trying again' : 'Off';

// ---------------------------------------------------------------- strip under the top bar (one per market page)
// A model's state, clear at a glance: Active (green), Resting with why (amber), Stop-loss hit with when it trades again (red).
const hm = t => new Date(t * 1000).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit' });
function modelStatus(s) {
  if (!s) return '';
  const tip = s.state === 'on' ? 'The model trades when its rules hold.'
    : s.state === 'stop' ? 'Its daily stop-loss was hit – it buys nothing until the time shown.'
    : s.why === 'US market hours' ? 'Its rules keep it out during US stock market hours.'
    : s.why === 'unstable market' ? 'The market has been busy and choppy over the last 3 hours – its rules keep it out until it calms down.'
    : 'Its rules keep it out right now.';
  const txt = s.state === 'stop' ? `${esc(s.text)}${s.until ? ` · back ${hm(s.until)}` : ''}` : `${esc(s.text)}${s.why ? ` (${esc(s.why)})` : ''}`;
  return ` <span class="mst ${s.state}" title="${esc(tip)}"><i></i>${txt}</span>`;
}
const kv = (k, v, c = '') => `<div class="kv"><b class="${c}">${v}</b><span>${k}</span></div>`;
function modelStrip() { if (PAGE === 'live') liveStrip(); else paperStrip(); }

function paperStrip() {
  const R = S.results?.models || {}, el = $('modelstrip'), on = MODELS().filter(m => m.enabled && !paperOffIds().includes(m.id));
  el.className = 'livestrip paper';
  el.innerHTML = `<span class="ls-state">PAPER</span>` + kv('Round', esc(S.round?.name || '–')) +
    (on.length ? on.map(m => { const r = R[m.id] || {};
      return `<div class="ms"><i class="sw" style="background:${m.color}"></i><div><b>${esc(m.name)}</b>${modelStatus(m.status)}<div class="msv mono"><b>${usd(r.cash)}</b><span class="dim"> paper</span> · <span class="pl ${cls(r.pnl)}">${sgn(r.pnl)}</span> · <span class="dim">${r.trades || 0} trades</span></div></div></div>`; }).join('')
      : `<span class="dim">${MODELS().some(m => m.enabled) ? 'No model on Paper – tick one under Paper money → Models on Paper.' : 'No model switched on – build one on the Models page and switch it on.'}</span>`) +
    `<span class="ls-note"></span>` + kv('All models P&amp;L (paper)', sgn(S.results?.all?.pnl ?? 0), cls(S.results?.all?.pnl));
}

function liveStrip() {
  const l = S.live || {}, u = l.usage || {}, lim = l.limits || {}, el = $('modelstrip'), LR = S.results?.live?.models || {};
  el.className = 'livestrip ' + (l.paused ? 'paused' : l.armed ? 'armed' : '');
  const liveCoins = (S.assets || []).filter(a => a.mode === 'live').map(a => a.asset.toUpperCase());
  const sn = l.snapshot, bal = sn && sn.cash != null
    ? `<div class="kv big"><b>${usd(sn.cash)}</b><span>Wallet cash</span></div>` + kv('Positions', usd(sn.position_value || 0))
    : kv('Wallet cash', '<span class="dim">unlock signer</span>');
  const lv = MODELS().filter(m => liveIds().includes(m.id));
  el.innerHTML = `<span class="ls-state">${l.paused ? 'PAUSED' : l.armed ? 'LIVE ON' : 'LIVE OFF'}</span>` + bal +
    kv('Live today', `${usd(u.spentToday)} <span class="dim">/ ${usd(lim.maxDailySpend, 0)}</span>`) + kv('Live loss today', usd(u.lossToday), u.lossToday > 0 ? 'neg' : '') + kv('Live coins', liveCoins.join(' ') || 'none') +
    (lv.length ? lv.map(m => { const x = LR[m.id] || {};
      return `<div class="ms"><i class="sw" style="background:${m.color}"></i><div><b>${esc(m.name)}</b>${modelStatus(m.status)}<div class="msv mono"><b class="${cls(x.pnl)}">${sgn(x.pnl ?? 0)}</b><span class="dim"> live</span> · <span class="dim">${x.trades || 0} trades</span></div></div></div>`; }).join('')
      : '<span class="dim">No model on Live – tick one under Live control.</span>') +
    `<span class="ls-note">${l.paused ? esc(l.paused.reason) : ''}</span>` +
    kv('Live P&amp;L, all live trades', sgn(S.results?.live?.all?.pnl ?? 0), cls(S.results?.live?.all?.pnl)) +
    (l.paused ? '<button class="btn live" id="stripPause">Check &amp; lift pause…</button>'
      : l.armed ? '<button class="btn danger" id="stripOff" title="No new real orders from now on">Switch Live off</button>'
      : '<button class="btn live" id="stripCtl">Live control…</button>');
}

// ---------------------------------------------------------------- watchlist
const sigState = p => !p ? '' : p.go ? 'go' : p.side ? 'w' : '';
const modeLabel = m => m === 'live' ? 'LIVE' : m ? m[0].toUpperCase() + m.slice(1) : '–';
// The models a market page is about: Paper = every switched-on model; Live = the ones ticked for Live.
const pageModels = () => MODELS().filter(m => m.enabled && (PAGE === 'live' ? liveIds().includes(m.id) : !paperOffIds().includes(m.id)));
const HOWTO = {
  paper: 'Build models on the <b>Models</b> page and switch them on, then set coins to <b>Paper</b>: every switched-on model checks its rules on every coin many times a second and buys with paper money when all of them hold. <b>Watch</b> records a coin without trading. Start the recording on the <b>Backtest</b> page to test any model on the history. When a model is ready, put it on the <b>Live</b> page.',
  live: 'Tick the models for Live under <b>Live control</b>, set their stakes and limits, switch Live on and set coins to <b>LIVE</b>: the ticked models then buy with your own Polymarket account. The other switched-on models keep trading paper on the same coins – their results are on the Paper page. Live is always off after a restart.',
};
function watchlist() {
  const on = pageModels();
  const btns = PAGE === 'live' ? '<button data-alloff title="Every coin on LIVE goes back to Paper">All off Live</button>'
    : '<button data-all="paper">Paper all</button><button data-all="watch">Watch all</button><button data-all="off">Stop all</button>';
  if ($('wlBtns').dataset.p !== PAGE) { $('wlBtns').innerHTML = btns; $('wlBtns').dataset.p = PAGE; $('howto').innerHTML = HOWTO[PAGE]; $('wlTitle').textContent = PAGE === 'live' ? 'Coins' : 'Markets'; }
  $('watchlist').innerHTML = (S.assets || []).map((a, i) => {
    const pr = a.tw ?? a.cl, d = a.k && pr ? (pr / a.k - 1) * 1e4 : null;
    const left = a.remaining, frac = left == null ? 0 : 1 - Math.max(0, Math.min(300, left)) / 300;
    // Arrow: where the settling price (TWAP, else spot) stands against the price to beat right now.
    const arrow = d == null ? '<i class="ar na">·</i>' : d > 0 ? '<i class="ar up">▲</i>' : d < 0 ? '<i class="ar dn">▼</i>' : '<i class="ar na">=</i>';
    // Meter: Down on the left, Up on the right; market and fair-value chances as marks, Binance's 60 s move as a strip from the middle (full half at |z| = 3).
    const mk = (p, c) => p == null ? '' : `<span class="mk ${c}" style="left:${(Math.max(0, Math.min(1, p)) * 100).toFixed(2)}%"></span>`;
    const mw = a.momZ == null ? 0 : Math.min(Math.abs(a.momZ) / 3, 1) * 50;
    const mom = a.momZ == null ? '' : `<span class="mom" style="left:${a.momZ >= 0 ? 50 : 50 - mw}%;width:${mw}%"></span>`;
    const mtitle = `Fair value Up ${pc(a.pUp)} · Market Up ${pc(a.midUp)} · Binance 60 s ${a.momBps == null ? '–' : sgn(a.momBps, 1) + ' bps, z ' + sgn(a.momZ, 2)}`;
    return `<div class="wl ${a.asset === sel ? 'sel' : ''} ${a.mode === 'live' ? 'islive' : ''}" data-a="${a.asset}">
      <div class="coin">${a.asset.toUpperCase()}${arrow}<small>${i + 1}</small></div>
      <div class="r">${px(pr)}</div>
      <div class="r ${cls(d)}">${d == null ? '–' : sgn(d, 1)}</div>
      <div class="r">${a.askUp == null ? '–' : a.askUp.toFixed(2)} <span class="dim">/</span> ${a.askDown == null ? '–' : a.askDown.toFixed(2)}</div>
      <div>${mmss(left)}<div class="bar"><i style="width:${(frac * 100).toFixed(1)}%"></i></div></div>
      <div class="sig" title="${esc(on.map(m => m.name).join(' · '))}">${on.slice(0, 6).map(m => `<i class="${sigState(a.profiles?.[m.id])}" style="${sigState(a.profiles?.[m.id]) === 'go' ? `background:${m.color}` : ''}"></i>`).join('')}</div>
      <div class="mode ${a.mode}" data-a="${a.asset}" title="Change mode">${modeLabel(a.mode)}</div>
      <div class="pm" title="${esc(mtitle)}"><span class="mid"></span><span class="lbl l">Down</span><span class="lbl r">Up</span>${mom}${mk(a.midUp, 'market')}${mk(a.pUp, 'model')}</div>
      <div class="pmv mono"><span class="f">${a.pUp == null ? '–' : (a.pUp * 100).toFixed(0)}</span><span class="m">${a.midUp == null ? '–' : (a.midUp * 100).toFixed(0)}</span></div></div>`;
  }).join('');
}
const pick = a => { sel = a; CH = null; render(); loadChart(); };
$('watchlist').addEventListener('click', e => { if (e.target.closest('.mode')) return; const r = e.target.closest('.wl'); if (r) pick(r.dataset.a); });
addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.key === 'Escape') { closeMenus(); return; }
  const n = +e.key; if (market() && n >= 1 && n <= ASSETS.length) pick(ASSETS[n - 1]);
});

async function setMode(target, mode, quiet) {
  if (mode === 'live') {
    const l = S.live || {};
    if (!(l.unlocked && l.armed)) { toast('Unlock the signer and switch Live on under Live control first'); showPage('live', 'live'); return; }
    const L = l.limits, list = liveIds().map(id => `${mname(id)} $${L.strategies[id].stake}/order`).join(', ') || 'no model is switched on for Live';
    if (!confirm(`Start ${target === 'all' ? 'ALL coins' : target.toUpperCase()} in LIVE?\n\nReal orders with real money: ${list}.\nOther switched-on models keep trading paper on the coin.\nTotal limits: $${L.maxDailySpend}/day, $${L.maxOpenCost} open, loss stop $${L.maxDailyLoss}/day.`)) return;
  }
  const r = await post('/api/mode', { target, mode });
  if (r.error) toast(r.error); else { if (!quiet) toast(`${target === 'all' ? 'All coins' : target.toUpperCase()} → ${modeLabel(mode)}`); loadState(); }
  return r;
}
// Paper page: Paper all / Watch all / Stop all leave the coins on LIVE alone – those are changed on the Live page.
async function setAllPaperPage(mode) {
  const list = (S.assets || []).filter(a => a.mode !== 'live'), kept = (S.assets || []).filter(a => a.mode === 'live').map(a => a.asset.toUpperCase());
  for (const a of list) if (a.mode !== mode) await setMode(a.asset, mode, true);
  toast(`${list.length === ASSETS.length ? 'All coins' : list.map(a => a.asset.toUpperCase()).join(' ') || 'No coin'} → ${modeLabel(mode)}${kept.length ? ` · ${kept.join(' ')} stay on Live (Live page)` : ''}`);
}
async function allOffLive() {
  const list = (S.assets || []).filter(a => a.mode === 'live'); if (!list.length) return toast('No coin is on LIVE');
  for (const a of list) await setMode(a.asset, 'paper', true);
  toast(`${list.map(a => a.asset.toUpperCase()).join(' ')} back to Paper – no new real orders`);
}
function openModeMenu(target, el) {
  const cur = (S.assets || []).find(a => a.asset === target)?.mode, m = $('modeMenu'), l = S.live || {}, liveOk = l.unlocked && l.armed;
  const item = (x, label = modeLabel(x)) => `<button class="mi ${cur === x ? 'cur' : ''}" data-m="${x}">${label}${cur === x ? ' ✓' : ''}</button>`;
  if (PAGE === 'live') {
    m.innerHTML = `<h5>${target.toUpperCase()} on Live</h5>` + (cur === 'live'
      ? `<button class="mi live cur" data-m="live">LIVE – real orders ✓</button><hr>${item('paper', 'Off Live – back to Paper')}${item('off', 'Off – stop the coin')}<div class="note">Back to Paper: no new real orders; the models keep trading paper.</div>`
      : `<button class="mi live ${liveOk ? '' : 'dis'}" data-m="live">LIVE – real orders</button><div class="note">${liveOk ? `Now ${esc(modeLabel(cur))}. The models ticked for Live buy with real money; the others keep trading paper.` : 'Live is off: switch it on under Live control first.'}</div>`);
  } else {
    m.innerHTML = `<h5>${target.toUpperCase()} mode</h5>` + ['off', 'watch', 'paper'].map(x => item(x)).join('') +
      (cur === 'live' ? '<hr><div class="note"><b class="lvtag">LIVE</b> This coin is on Live. Picking a mode above takes it off Live.</div>' : '');
  }
  m.dataset.t = target; showMenu(m, el);
}
$('modeMenu').addEventListener('click', e => {
  const b = e.target.closest('[data-m]'); if (!b || b.classList.contains('dis')) return;
  const t = $('modeMenu').dataset.t, cur = (S.assets || []).find(a => a.asset === t)?.mode; closeMenus();
  if (b.dataset.m === cur) return;
  if (cur === 'live' && PAGE === 'paper' && !confirm(`${t.toUpperCase()} is on LIVE. Take it off Live and set it to ${modeLabel(b.dataset.m)}?`)) return;
  setMode(t, b.dataset.m);
});
document.addEventListener('click', e => {
  if (e.target.closest('[data-upd]')) { showPage('settings'); return; }
  if (e.target.closest('#stripCtl')) { showPage('live', 'live'); D('sec-arm')?.scrollIntoView({ block: 'start' }); return; }
  if (e.target.closest('#stripPause')) { showPage('live', 'live'); D('dPause')?.scrollIntoView({ block: 'center' }); return; }
  if (e.target.closest('#stripOff')) { liveAct('arm', { on: false }).then(r => r.ok && toast('Live switched off – no new real orders')); return; }
  const md = e.target.closest('.mode[data-a]'); if (md) { e.stopPropagation(); openModeMenu(md.dataset.a, md); return; }
  const all = e.target.closest('[data-all]'); if (all) { setAllPaperPage(all.dataset.all); return; }
  if (e.target.closest('[data-alloff]')) { allOffLive(); return; }
  const go = e.target.closest('[data-go]'); if (go) { e.preventDefault(); const [p, f] = go.dataset.go.split(':'); showPage(p, f); if (f) setTimeout(() => D(f)?.scrollIntoView({ block: 'start' }), 50); return; }
  if (!e.target.closest('.menu')) closeMenus();
});
function showMenu(m, el) {
  closeMenus(); m.hidden = false;
  const r = el.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = (r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
}
const closeMenus = () => { for (const m of document.querySelectorAll('.menu')) m.hidden = true; };

// ---------------------------------------------------------------- settings tables (shared by every page)
// A page shows the settings of its own groups: Paper → Paper money + Paper fills, Backtest → Recording & backtests,
// Settings → everything else. Save collects only the fields inside that page.
const getP = (o, k) => k.split('.').reduce((x, p) => x?.[p], o);
const OWN_GROUPS = ['Paper money', 'Paper fills', 'Recording & backtests'];
async function loadSet() { try { SET = await get('/api/settings'); } catch {} return SET; }
function setRows(groups, heads = true) {
  let g = null, out = '';
  for (const x of SET?.settings || []) {
    if (x.group) { g = x.group; continue; }
    if (!groups(g)) continue;
    if (heads && !out.includes(`data-g="${esc(g)}"`)) out += `<tr class="grp" data-g="${esc(g)}"><td colspan="2">${esc(g)}</td></tr>`;
    const v = getP(SET.values, x.key) ?? getP(SET.defaults, x.key), shown = x.type === 'num' && x.scale ? +(v * x.scale).toFixed(6) : v;
    const input = x.type === 'bool' ? `<label class="tg"><input type="checkbox" data-set="${x.key}" ${v ? 'checked' : ''}><span></span></label>`
      : `<input data-set="${x.key}" ${x.type === 'num' ? `type="number" step="any" min="${x.min}" max="${x.max}"` : 'type="text"'} value="${esc(shown)}">`;
    out += `<tr><td>${esc(x.label)}${x.restart ? ' <span class="dim">(restart)</span>' : ''}${x.note ? ` <span class="dim">(${esc(x.note)})</span>` : ''}${x.help ? `<div class="note">${esc(x.help)}</div>` : ''}</td><td>${input}</td></tr>`;
  }
  return out;
}
async function saveSets(box, what = 'Settings') {
  const values = {};
  for (const el of box.querySelectorAll('[data-set]')) { const x = SET.settings.find(y => y.key === el.dataset.set); values[x.key] = x.type === 'bool' ? el.checked : x.type === 'num' ? Number(el.value) : el.value; }   // the server divides scaled numbers back
  const r = await post('/api/settings', { values }); if (r.error) return toast(r.error);
  await loadSet(); toast(r.restart?.length ? `Saved – restart the app for: ${r.restart.join(', ')}` : `${what} saved`);
}
function fillDefaults(box) {
  for (const el of box.querySelectorAll('[data-set]')) { const x = SET.settings.find(y => y.key === el.dataset.set), v = getP(SET.defaults, x.key);
    if (x.type === 'bool') el.checked = !!v; else el.value = x.type === 'num' && x.scale ? +(v * x.scale).toFixed(6) : v ?? ''; }
  toast('Defaults filled in – press Save to keep them');
}

// ---------------------------------------------------------------- Settings page: updates + shared settings
let updKey = '';
function updBox() {
  const u = S?.update, box = D('updBox'); if (!u || !box) return;
  const pct = Math.round((u.progress || 0) * 100);
  const key = JSON.stringify([u.state, u.available, u.latest, u.error, u.checkedAt, u.state === 'downloading' ? pct : 0]);
  if (key === updKey && box.childElementCount) return; updKey = key;
  const mb = u.size ? ` (${Math.round(u.size / 1048576)} MB)` : '';
  let h = `<div class="kvg"><span>This version</span><span class="mono">${esc(u.current)}</span></div>`;
  if (u.state === 'installing') h += '<div class="note upd-on">Installing the update – the Desk closes and starts again on the new version in about a minute.</div>';
  else if (u.state === 'downloading') h += `<div class="kvg"><span>Downloading ${esc(u.latest)}</span><span class="mono">${u.progress != null ? pct + ' %' : '…'}</span></div><div class="updbar"><i style="width:${pct}%"></i></div>`;
  else if (u.available) {
    h += `<div class="kvg"><span>New version</span><span class="mono upd-on">${esc(u.latest)}</span></div>`;
    if (u.canInstall) {
      h += `<div class="rowg"><button class="btn primary" id="updGo">Update to ${esc(u.latest)}</button>${u.page ? `<a class="btn" href="${esc(u.page)}" target="_blank" rel="noopener">What's new</a>` : ''}</div>`;
      h += `<div class="note">Downloads the installer${mb}, checks it against the SHA-256 published with the release, switches Live off, installs over this copy and starts the Desk again. Settings, recordings, models, results and logs are kept. Switch Live on again afterwards.</div>`;
    } else h += '<div class="note">This copy runs from source – update it with the installer or from the source code.</div>';
  } else h += `<div class="kvg"><span>Status</span><span>${u.latest ? 'You have the latest version' : u.checkedAt ? 'No release found' : 'Not checked yet'}</span></div>`;
  if (u.checkedAt) h += `<div class="kvg"><span>Last checked</span><span>${tstr(u.checkedAt)}</span></div>`;
  if (u.state !== 'installing' && u.state !== 'downloading') h += '<div class="rowg"><button class="btn" id="updCheck">Check now</button></div>';
  if (u.error) h += `<div class="note neg">${esc(u.error)}</div>`;
  box.innerHTML = h;
  if (D('updCheck')) D('updCheck').onclick = async () => { toast('Checking for updates…'); await post('/api/update/check', {}); await loadState(); updKey = ''; updBox(); };
  if (D('updGo')) D('updGo').onclick = async () => {
    const msg = S.live?.armed
      ? `Update to ${u.latest} now?\n\nLive is ON. The update switches Live off, closes the Desk and starts it again on the new version (about a minute). Switch Live on again afterwards.`
      : `Update to ${u.latest} now?\n\nThe Desk closes and starts again on the new version (about a minute). Settings, recordings, models and results are kept.`;
    if (!confirm(msg)) return;
    const r = await post('/api/update/install', {}); if (r.error) toast(r.error); await loadState(); updKey = ''; updBox();
  };
}
async function buildSettings() {
  await loadSet(); if (!S) return;
  const where = (p, t) => `<a href="#" data-go="${p}" class="go">${t}</a>`;
  $('setPage').innerHTML = `
    <section class="pgcol"><h4>Updates</h4><div id="updBox"></div>
      <h4 class="gap">Where the other settings are</h4>
      <table class="dt where">
        <tr><td>Paper money, start balance, paper fills</td><td>${where('paper:paper', 'Paper → Paper money')}</td></tr>
        <tr><td>Live on/off, wallet and signer, stakes and limits, phone link</td><td>${where('live:live', 'Live → Live control')}</td></tr>
        <tr><td>Recording and the files backtests read</td><td>${where('backtest', 'Backtest → Recording')}</td></tr>
        <tr><td>Your models' rules, orders and risk</td><td>${where('models', 'Models')}</td></tr>
        <tr><td>Axhorizon sign-in and strategy key</td><td>${where('account', 'Account')}</td></tr>
      </table>
      <div class="axbanner wide bottom"><img src="brand/logo.svg" alt="Axhorizon"><b>POLYMARKET DESK</b><p>Your models, your rules – paper, backtest and Live.</p></div></section>
    <section class="pgcol" id="setBox"><h4>Shared settings</h4>
      <div class="note">Settings every page uses, saved in config.json next to the app. Most changes apply at once; the ones marked (restart) at the next start.</div>
      <table class="dt sets">${setRows(g => !OWN_GROUPS.includes(g))}</table>
      <div class="rowg"><button class="btn primary" id="setSave">Save settings</button><button class="btn" id="setDefaults">Fill in defaults</button></div></section>`;
  updKey = ''; updBox();
  D('setSave').onclick = () => saveSets(D('setBox'));
  D('setDefaults').onclick = () => fillDefaults(D('setBox'));
}

// ---------------------------------------------------------------- Paper page: Paper money (side panel)
async function buildPaper() {
  if (!S) return;
  let c = null; try { c = await get('/api/config'); } catch {}
  await loadSet();
  const li = (l, v) => `<tr><td>${l}</td><td>${v}</td></tr>`;
  $('rp-paper').innerHTML = `
    <section><h4>This round</h4>
      <table class="dt">${li('Round', esc(S.round.name))}${li('Started', tstr(S.round.started))}${li('Start balance per model', usd(S.round.startingBalance))}</table></section>
    <section id="paperModels"><h4>Models on Paper</h4>
      <div class="note">Tick the models that trade paper money. An unticked model buys nothing on paper; whether it trades real money is set separately under Live control → Models on Live.</div>
      ${MODELS().map(m => `<div class="lpm"><label class="chk"><input type="checkbox" id="pp_${m.id}" ${paperOffIds().includes(m.id) ? '' : 'checked'} ${m.enabled ? '' : 'disabled title="Switch the model on first (Models page)"'}>${mtag(m.id)}${m.enabled ? '' : '<span class="dim">switched off</span>'}${liveIds().includes(m.id) ? '<span class="dim">on Live</span>' : ''}</label></div>`).join('')}
      <div class="rowg"><button class="btn primary" id="paperModelsSave">Save models on Paper</button></div></section>
    <section><h4>Balance per model</h4>
      <div class="note">Every model has its own paper bankroll. Setting it by hand is booked as an adjustment; trades and results are not touched.</div>
      <table class="dt bal">${MODELS().map(m => `<tr><td>${mtag(m.id)}</td><td class="mono">${usd(S.results?.models?.[m.id]?.cash)}</td><td><input id="bal_${m.id}" type="number" min="0" step="1" placeholder="New $"></td><td><button class="btn" data-bal="${m.id}">Set</button></td></tr>`).join('')}</table></section>
    <section><h4>Start over</h4>
      <div class="note">Ends the current paper round and starts a new one from zero. Old rounds and their trades are kept.</div>
      <label>Name of the new round</label><input id="dRoundName" placeholder="Round ${(c?.rounds?.length || 0) + 1}">
      <label>Start balance per model $</label><div class="rowg"><input id="dRoundBal" type="number" min="1" step="1" placeholder="${esc(S.round.startingBalance)}"><button class="btn" id="dNewRound">Start new round</button></div></section>
    <section id="paperSets"><h4>Paper settings</h4>
      <table class="dt sets">${setRows(g => g === 'Paper money' || g === 'Paper fills', false)}</table>
      <div class="rowg"><button class="btn primary" id="paperSave">Save</button></div></section>
    <section><h4>Rounds</h4>
      <table class="dt"><tr><th>#</th><th>Name</th><th>Started</th><th>Start $</th></tr>${(c?.rounds || []).slice().reverse().map(r => `<tr><td>${r.id}</td><td>${esc(r.name)}${r.ended_at ? '' : ' <b class="pos">running</b>'}</td><td>${tstr(r.started_at)}</td><td>${usd(r.starting_balance, 0)}</td></tr>`).join('')}</table></section>`;
  for (const b of document.querySelectorAll('[data-bal]')) b.onclick = async () => {
    const id = b.dataset.bal, v = D('bal_' + id).value; if (v === '' || !(Number(v) >= 0)) return toast('Enter a balance in dollars');
    if (!confirm(`Set ${mname(id)}'s paper balance to $${Number(v).toFixed(2)}?`)) return;
    const r = await post('/api/balance', { model: id, balance: Number(v) }); if (r.error) return toast(r.error);
    toast('Balance set'); await loadState(); buildPaper();
  };
  D('dNewRound').onclick = async () => {
    const bal = D('dRoundBal').value;
    if (!confirm(`End the current paper round and start a new one from zero${bal ? ` with $${Number(bal).toFixed(2)} per model` : ''}? Old trades are kept.`)) return;
    const r = await post('/api/round', { name: D('dRoundName').value, startingBalance: bal === '' ? null : Number(bal) }); if (r.error) return toast(r.error);
    toast('New round started'); await loadState(); buildPaper();
  };
  D('paperSave').onclick = () => saveSets(D('paperSets'), 'Paper settings');
  D('paperModelsSave').onclick = async () => {
    const off = MODELS().filter(m => m.enabled ? !D('pp_' + m.id).checked : paperOffIds().includes(m.id)).map(m => m.id);
    const r = await post('/api/paper-models', { off }); if (r.error) return toast(r.error);
    toast('Models on Paper saved'); await loadState(); buildPaper();
  };
}

// ---------------------------------------------------------------- Live page: Live control (side panel)
const liveAct = async (act, body = {}) => { const r = await post('/api/live/' + act, body); if (r.error) toast(r.error); else loadState(); return r; };
let liveBuilt = false;
function buildLive() {
  if (!S) return;
  const L = S.live.limits, wl = S.live.wallet || '';
  $('rp-live').innerHTML = `
    <section id="sec-arm"><h4>Live <span class="dim" id="dSdk"></span></h4>
      <div id="dArm"></div><div id="dPause"></div>
      <div class="kvg" id="dStatus"></div></section>
    <section><h4>Models on Live</h4>
      <div class="note">Tick a model to let it trade real money on coins set to LIVE. Stake per order and its own day limits; the totals below cap all of them together.</div>
      ${MODELS().map(m => `<div class="lpm"><label class="chk"><input type="checkbox" id="lp_${m.id}_on" ${m.enabled ? '' : 'disabled title="Switch the model on first (Models page)"'}>${mtag(m.id)}${m.enabled ? '' : '<span class="dim">switched off</span>'}</label>
        <div class="lpg">${[['stake', 'Stake $'], ['maxDailySpend', 'Spend/day $'], ['maxOpenCost', 'Open $'], ['maxDailyLoss', 'Loss stop $']].map(([f, l]) => `<label>${l}<input id="lp_${m.id}_${f}" type="number" min="1" step="1"></label>`).join('')}</div></div>`).join('')}
      <div class="note" id="dUse"></div>
      <h5>Totals, every model together</h5>
      <div class="lpg"><label>Spend/day $<input id="lpDay" type="number" min="1"></label><label>Open $<input id="lpOpen" type="number" min="1"></label><label>Loss stop/day $<input id="lpLoss" type="number" min="1"></label><label></label></div>
      <div class="rowg"><button class="btn primary" id="dLimitsSave">Save models and limits</button></div>
      <div class="kvg" id="dUsage"></div></section>
    <section><h4>Polymarket account</h4>
      <div class="kvg" id="dSnap"></div><table class="dt pos" id="dPos"></table>
      <div class="rowg"><button class="btn" id="dRefresh">Refresh</button></div></section>
    <section id="sec-signer"><h4>Wallet and signer</h4>
      <div class="warnbox"><b>Real money.</b> In Live the desk places real fill-or-kill orders on Polymarket with your own account: they fill at or below the model's limit at once, or not at all. The key is typed here and held only by a separate signer process; it is saved only if you tick <b>Remember on this PC</b> (encrypted by Windows for your user account). Live is always off after a restart. Trading involves risk – nothing in this app is financial advice.</div>
      <label>Public wallet address (Polymarket → profile)</label>
      <div class="rowg"><input id="dWallet" value="${esc(wl)}" placeholder="0x…"><button class="btn" id="dWalletSave">Save</button></div>
      <label>Private key (Polymarket → Settings → Export private key)</label>
      <div class="rowg"><input id="dKey" type="password" autocomplete="off" placeholder="Paste the key"><button class="btn" id="dUnlock">Unlock</button><button class="btn" id="dLock">Lock</button></div>
      <label class="chk"><input type="checkbox" id="dRemember"> Remember on this PC (unlocks by itself at start; Live stays off)</label>
      <div id="dSaved"></div>
      <div class="note" id="dSdkNote"></div>
      <h5>Chainlink API key <span class="dim">(optional)</span></h5>
      <div class="note">Not needed: without a key the desk works out the price itself from Binance and Polymarket's opening prices. If you have a key ("Data Streams" credentials at app.chain.link), paste the value called Username and the desk uses Chainlink's own stream. Saved encrypted for your Windows account.</div>
      <div class="rowg"><input id="dCl" type="password" autocomplete="off" placeholder="Paste the Chainlink API key"><button class="btn" id="dClSave">Save</button><button class="btn" id="dClDel">Remove</button></div>
      <div id="dClState" class="note"></div></section>
    <section id="sec-phone"><h4>Phone link</h4><div id="phBox"></div></section>`;
  for (const m of MODELS()) { const st = L.strategies?.[m.id] || { on: false, stake: 5, maxDailySpend: 100, maxOpenCost: 50, maxDailyLoss: 50 };
    D(`lp_${m.id}_on`).checked = !!st.on; for (const f of ['stake', 'maxDailySpend', 'maxOpenCost', 'maxDailyLoss']) D(`lp_${m.id}_${f}`).value = st[f] ?? ''; }
  D('lpDay').value = L.maxDailySpend; D('lpOpen').value = L.maxOpenCost; D('lpLoss').value = L.maxDailyLoss;
  D('dWalletSave').onclick = async () => { const r = await liveAct('wallet', { wallet: D('dWallet').value }); if (r.ok) toast('Wallet saved'); };
  D('dUnlock').onclick = async () => {
    const key = D('dKey').value, remember = D('dRemember').checked; D('dKey').value = '';
    if (!key) return toast('Paste the key first');
    if (remember && !confirm('Remember the key on this PC?\n\nIt is saved encrypted for your Windows user account and the signer unlocks by itself when the app starts. Live itself stays off until you switch it on.')) return;
    toast('Unlocking…'); const r = await liveAct('unlock', { key, remember }); if (r.ok) toast(remember ? 'Signer unlocked – key remembered on this PC' : 'Signer unlocked');
  };
  D('dLock').onclick = async () => { const r = await liveAct('lock'); if (r.ok) toast('Signer locked'); };
  D('dClSave').onclick = async () => { const key = D('dCl').value.trim(); D('dCl').value = ''; if (!key) return toast('Paste the Chainlink API key first'); const r = await liveAct('chainlink-key', { key }); if (r.ok) toast('Chainlink API key saved – reconnecting'); };
  D('dClDel').onclick = async () => { if (!confirm('Remove the Chainlink API key from this PC?')) return; const r = await liveAct('chainlink-key', { key: '' }); if (r.ok) toast('Chainlink API key removed'); };
  D('dLimitsSave').onclick = async () => {
    const strategies = Object.fromEntries(MODELS().map(m => [m.id, { on: D(`lp_${m.id}_on`).checked, ...Object.fromEntries(['stake', 'maxDailySpend', 'maxOpenCost', 'maxDailyLoss'].map(f => [f, D(`lp_${m.id}_${f}`).value])) }]));
    const r = await liveAct('limits', { strategies, maxDailySpend: D('lpDay').value, maxOpenCost: D('lpOpen').value, maxDailyLoss: D('lpLoss').value });
    if (r.ok) toast('Live models and limits saved');
  };
  D('dRefresh').onclick = () => liveAct('refresh');
  liveBuilt = true; phKey = ''; phoneBox(); updateLive();
}
function updateLive() {
  if (!liveBuilt || !D('dStatus')) return;
  const v = S.live, sn = v.snapshot, c = sn?.checks;
  const row = (l, val, c2) => `<span>${l}</span><span class="${c2 || ''}">${val}</span>`;
  D('dSdk').textContent = v.sdk || '';
  D('dSdkNote').innerHTML = v.sdk ? '' : 'The Polymarket signer is not installed yet: run <b>INSTALL-LIVE-SDK.bat</b> in the app folder once (needs Python 3.12), then restart the app.';
  D('dStatus').innerHTML =
    row('Wallet', v.wallet ? v.wallet.slice(0, 6) + '…' + v.wallet.slice(-4) : 'not set', v.wallet ? 'ok' : 'wait') +
    row('Signer', v.unlocked ? 'unlocked' : 'locked', v.unlocked ? 'ok' : 'wait') +
    row('Location allowed', c ? (c.geoblocked ? 'NO (geoblocked)' : 'yes') : '–', c ? (c.geoblocked ? 'bad' : 'ok') : '') +
    row('Trading approvals', c ? (c.approved ? 'complete' : 'missing – complete on Polymarket') : '–', c ? (c.approved ? 'ok' : 'bad') : '') +
    row('Account mode', c ? (c.close_only ? 'close-only' : 'normal') : '–', c ? (c.close_only ? 'bad' : 'ok') : '');
  const arm = `<div class="armrow ${v.armed ? 'on' : ''}"><div><b>${v.armed ? 'LIVE IS ON' : 'Live is off'}</b><div class="dim">${v.armed ? 'Coins set to LIVE place real orders for the ticked models.' : v.unlocked ? 'No real orders are sent.' : 'Unlock the signer first (Wallet and signer, below).'}</div></div>
    <button class="btn ${v.armed ? 'danger' : 'primary'}" id="dArmBtn" ${!v.unlocked && !v.armed ? 'disabled' : ''}>${v.armed ? 'Switch Live off' : 'Switch Live on'}</button></div>`;
  if (D('dArm').dataset.h !== arm) {
    D('dArm').innerHTML = arm; D('dArm').dataset.h = arm;
    D('dArmBtn').onclick = async () => { if (!v.armed && !confirm('Switch Live on? You then choose LIVE per coin in the Coins list. No orders are sent until a coin is set to LIVE.')) return; await liveAct('arm', { on: !v.armed }); };
  }
  const pause = v.paused ? `<div class="warnbox bad"><b>Live paused.</b> ${esc(v.paused.reason)}<br>Check the order and your positions on Polymarket before continuing.<br><button class="btn" id="dResume">I have checked – lift the pause</button></div>` : '';
  if (D('dPause').dataset.h !== pause) {
    D('dPause').innerHTML = pause; D('dPause').dataset.h = pause;
    if (v.paused) D('dResume').onclick = () => confirm('Have you checked on Polymarket that no order is duplicated or missing from the app?') && liveAct('resume');
  }
  D('dClState').innerHTML = v.chainlinkKey ? '<span class="ok">Chainlink API key saved on this PC</span>' : '<span class="dim">No Chainlink API key saved</span>';
  const sk = v.savedKey ? '<span class="ok">Key remembered on this PC</span> <button class="btn" id="dForget">Forget key</button>' : '<span class="dim">No key remembered on this PC</span>';
  if (D('dSaved').dataset.h !== sk) {
    D('dSaved').innerHTML = sk; D('dSaved').dataset.h = sk;
    if (v.savedKey) D('dForget').onclick = async () => { if (!confirm('Delete the remembered key from this PC? The signer stays unlocked until you lock it or close the app.')) return; const r = await liveAct('forget'); if (r.ok) toast('Key deleted from this PC'); };
  }
  D('dUse').innerHTML = MODELS().filter(m => v.usageBy?.[m.id]).map(m => { const q = v.usageBy[m.id]; return `${esc(m.name)} today: spent ${usd(q.spentToday)} · open ${usd(q.openCost)} · lost ${usd(q.lossToday)} ${v.minStake?.[m.id] != null ? `<span class="dim">(min stake ${usd(v.minStake[m.id])})</span>` : ''}`; }).join('<br>');
  const u = v.usage, L = v.limits;
  D('dUsage').innerHTML = row('Spent today', `${usd(u.spentToday)} of ${usd(L.maxDailySpend)}`) + row('Open', `${usd(u.openCost)} of ${usd(L.maxOpenCost)}`) +
    row('Loss today', `${usd(u.lossToday)} of ${usd(L.maxDailyLoss)}`, u.lossToday >= L.maxDailyLoss ? 'bad' : '');
  D('dSnap').innerHTML = sn
    ? row('Cash (pUSD)', sn.cash == null ? 'unlock to see' : usd(sn.cash)) + row('Position value', usd(sn.position_value)) +
      row('Realised, all time', sgn(sn.realized_pnl), cls(sn.realized_pnl)) + row('Unrealised', sgn(sn.unrealized_pnl), cls(sn.unrealized_pnl)) +
      (sn.errors?.length ? row('Note', esc(sn.errors.join(', ')), 'wait') : '') + row('Updated', tstr(sn.at))
    : row('Status', esc(v.snapErr || 'Set a wallet to see the account'), 'wait');
  D('dPos').innerHTML = (sn?.positions || []).filter(p => p.value > 0).slice(0, 12).map(p => `<tr><td title="${esc(p.market)}">${esc(p.market)}</td><td>${esc(p.outcome)}</td><td>${usd(p.value)}</td><td class="${cls(p.pnl)}">${sgn(p.pnl)}</td></tr>`).join('');
  phoneBox();
}
// Phone link: its own box, so starting or stopping it never clears what is typed in the limits above.
let phKey = '';
function phoneBox() {
  const box = D('phBox'); if (!box) return;
  const ph = S.phone || {}, key = JSON.stringify([ph.status, ph.via, ph.link, ph.error, !!S.account?.email]); if (key === phKey) return; phKey = key;
  box.innerHTML = `<div class="note">Follow the Desk from your phone, anywhere: wallet cash, today's live trades, and Live on/off. The link carries a secret, so only someone with the link can use it; keys, limits and stakes stay on this PC. ${S.account?.email ? 'Signed in, you get a fixed Axhorizon link (m.axhorizon.se) that stays the same – bookmark it once. It also shows on axhorizon.se → Account → Mobile desk. If the Axhorizon link cannot be reached, the Desk switches to a Cloudflare link until it is back.' : 'Sign in to Axhorizon (Account page) for a fixed link that stays the same. Without an account the Desk uses a Cloudflare link, which changes every time it starts.'} The link works while the Desk runs, and stays on after a restart until you switch it off.</div>
    <div class="kvg"><span>Status</span><span>${esc(phoneStatusText(ph))}</span></div>
    ${ph.link ? `<label>${ph.via === 'axhorizon' ? 'Your fixed link (open it on the phone and bookmark it)' : 'Your link for now (Cloudflare – it changes when it restarts)'}</label><div class="rowg"><input id="phLink" readonly value="${esc(ph.link)}"><button class="btn" id="phCopy">Copy</button></div>` : ''}
    <div class="rowg">${ph.status === 'on' || ph.status === 'starting' ? '<button class="btn" id="phStop">Switch phone link off</button>' : '<button class="btn primary" id="phStart">Create phone link</button>'}<button class="btn" id="phRenew" title="Old links stop working">New secret</button></div>
    <div class="note neg">${esc(ph.error || '')}</div>`;
  const act = async (a, msg) => { const r = await post('/api/phone/' + a, {}); if (r.error) return toast(r.error); if (msg) toast(msg); await loadState(); };
  if (D('phStart')) D('phStart').onclick = () => act('start');
  if (D('phStop')) D('phStop').onclick = () => act('stop', 'Phone link switched off');
  D('phRenew').onclick = () => confirm('Make a new secret? Links you already opened on a phone stop working.') && act('renew', 'New secret – copy the new link');
  if (D('phCopy')) D('phCopy').onclick = async () => { try { await navigator.clipboard.writeText(D('phLink').value); toast('Link copied'); } catch { D('phLink').select(); toast('Select the link and copy it'); } };
}

// ---------------------------------------------------------------- Backtest page: Recording (left column)
async function buildRec() {
  await loadSet(); if (!S) return;
  $('btRec').innerHTML = `<h4>Recording</h4>
    <div class="note">The recording is what backtests run on: every coin on Watch, Paper or LIVE, sampled many times a second around the buying windows. Coins on Off are not recorded.</div>
    <div class="recrow" id="recRow"></div>
    <table class="dt sets" id="recSets">${setRows(g => g === 'Recording & backtests', false)}</table>
    <div class="rowg"><button class="btn primary" id="recSave">Save</button><button class="btn" id="recUse">Backtest the file I record to</button></div>
    <div class="axbanner wide bottom"><img src="brand/logo.svg" alt="Axhorizon"><b>POLYMARKET DESK</b><p>Test your models on everything the desk has recorded.</p></div>`;
  D('recSave').onclick = () => saveSets(D('recSets'), 'Recording settings');
  D('recUse').onclick = () => { document.querySelector('#recSets [data-set=backtestTape]').value = document.querySelector('#recSets [data-set=tapeFile]').value; toast('Backtests will read the file you record to – press Save'); };
  D('recRow').dataset.h = ''; updateRec();
}
function updateRec() {
  if (!D('recRow')) return;
  const rc = S.recording || {}, since = rc.started ? Math.round((S.t - rc.started) / 60) : 0;
  const rec = `<div class="recstate ${rc.active ? 'on' : ''}"><i class="dot"></i><div><b>${rc.active ? 'Recording' : 'Not recording'}</b><div class="dim">${rc.active ? `${(S.assets || []).filter(a => a.mode !== 'off').length} coins · ${since} min · ${(rc.rows || 0).toLocaleString('en-US')} samples this session` : 'Backtests use what has been recorded so far.'} · ${esc(rc.file || '')}${rc.sizeMB != null ? ` (${rc.sizeMB} MB)` : ''}</div></div>
    <button class="btn ${rc.active ? 'danger' : 'primary'}" id="recBtn">${rc.active ? 'Stop recording' : 'Start recording'}</button></div>`;
  if (D('recRow').dataset.h === rec) return;
  D('recRow').innerHTML = rec; D('recRow').dataset.h = rec;
  D('recBtn').onclick = async () => {
    if (!rc.active && !(S.assets || []).some(a => a.mode !== 'off') && !confirm('All coins are on Off, so nothing would be recorded yet. Start anyway? (Set coins to Watch on the Paper page to record without trading.)')) return;
    const r = await post('/api/recording', { on: !rc.active }); if (r.error) return toast(r.error); toast(rc.active ? 'Recording stopped' : 'Recording started'); loadState();
  };
}

// ---------------------------------------------------------------- Account page
let acctKey = '';
function buildAccount(force) {
  if (!S) return;
  const ac = S.account || {}, ph = S.phone || {}, member = MCAT?.member || [];
  const key = JSON.stringify([ac.email, ac.keyExpires, ac.remembered, ac.message, member.map(m => [m.id, m.enabled]), ph.status, !!ph.link]);
  if (!force && key === acctKey && $('acctPage').childElementCount) return; acctKey = key;
  if (typing() && $('acctPage').contains(document.activeElement) && !force) return;
  const st = id => MODELS().find(m => m.id === id)?.status;
  $('acctPage').innerHTML = `
    <section class="pgcol"><h4>Axhorizon account</h4>
      <div class="note">Sign in with your Axhorizon account – the same e-mail and password as on axhorizon.se. A strategy key from Axhorizon unlocks Axhorizon's models; they run like your own models and are never saved on this PC.</div>
      ${ac.email ? `<div class="kvg"><span>Signed in as</span><span class="ok">${esc(ac.email)}</span></div>
      ${ac.remembered ? '<div class="kvg"><span>Remembered on this PC</span><span>yes – signs in by itself at start</span></div>' : ''}
      ${ac.keyExpires ? `<div class="kvg"><span>Strategy key valid until</span><span>${esc(new Date(ac.keyExpires * 1000).toISOString().slice(0, 10))}</span></div>` : `
      <label>Strategy key</label><div class="rowg"><input id="acKey" type="text" autocomplete="off" spellcheck="false" placeholder="AXH-XXXXX-XXXXX-XXXXX-XXXXX"><button class="btn primary" id="acUnlock">Unlock</button></div>`}
      <div class="rowg"><a class="btn" href="https://axhorizon.se/account.php" target="_blank" rel="noopener">Open my account on axhorizon.se</a><button class="btn" id="acOut">Sign out</button></div>` : `
      <label>E-mail</label><input id="acEmail" type="email" autocomplete="username" placeholder="you@example.com">
      <label>Password</label><input id="acPass" type="password" autocomplete="current-password">
      <label class="chk"><input type="checkbox" id="acRemember" checked> Keep me signed in on this PC (the password is never saved)</label>
      <div class="rowg"><button class="btn primary" id="acIn">Sign in</button></div>
      <div class="note">No account yet? <a href="https://axhorizon.se/register.php" target="_blank" rel="noopener">Create one at axhorizon.se</a> – then confirm your e-mail and sign in here.</div>`}
      <div class="note" id="acMsg">${esc(ac.message || '')}</div>
      <div class="axbanner wide bottom"><img src="brand/logo.svg" alt="Axhorizon"><b>POLYMARKET DESK</b><p>Axhorizon's models run on your Desk; their rules stay on Axhorizon's server.</p></div></section>
    <section class="pgcol"><h4>Axhorizon models</h4>
      ${member.length ? `<div class="note">Switched on, they trade paper on coins set to Paper. To trade them with real money, tick them under Live → Live control.</div>
      <table class="dt amod">${member.map(m => `<tr><td><i class="sw" style="background:${m.color}"></i>${esc(m.name)} <span class="dim">🔒</span></td><td>${modelStatus(st(m.id)) || ''}</td><td>${liveIds().includes(m.id) ? '<span class="tag live">LIVE</span>' : ''}</td><td><label class="tg" title="Switched on for paper trading"><input type="checkbox" data-mon="${m.id}" ${m.enabled ? 'checked' : ''}><span></span></label></td></tr>`).join('')}</table>`
        : `<div class="note">${ac.email ? 'No Axhorizon models yet – unlock them with a strategy key.' : 'Sign in to get Axhorizon\'s models here. They are read from Axhorizon\'s server and never saved on this PC.'}</div>`}
      <h4 class="gap">Mobile desk</h4>
      <div class="kvg"><span>Phone link</span><span>${esc(phoneStatusText(ph))}</span></div>
      <div class="note">${ac.email ? 'While the phone link is on, your link also shows on axhorizon.se → Account → Mobile desk, so you can open it there on your phone.' : 'Signed in, your phone link also shows on axhorizon.se → Account → Mobile desk.'} The phone link itself is set up under Live → Live control.</div>
      <div class="rowg"><a href="#" class="btn" data-go="live:sec-phone">Phone link on the Live page</a></div></section>`;
  if (D('acIn')) D('acIn').onclick = async () => { const r = await post('/api/account/signin', { email: D('acEmail').value, password: D('acPass').value, remember: D('acRemember').checked }); D('acPass').value = ''; if (r.error) { toast(r.error); D('acMsg').textContent = r.error; } else { await loadState(); await loadCatalog(); buildAccount(true); } };
  if (D('acUnlock')) D('acUnlock').onclick = async () => { const r = await post('/api/account/unlock', { key: D('acKey').value }); if (r.error) { toast(r.error); D('acMsg').textContent = r.error; } else { D('acKey').value = ''; await loadState(); await loadCatalog(); buildAccount(true); } };
  if (D('acOut')) D('acOut').onclick = async () => { if (!confirm('Sign out of Axhorizon? Axhorizon\'s models are removed from this Desk until you sign in again.')) return; await post('/api/account/signout', {}); await loadState(); await loadCatalog(); buildAccount(true); };
  for (const el of document.querySelectorAll('[data-mon]')) el.onchange = async () => {
    const m = member.find(x => x.id === el.dataset.mon); const r = await post('/api/models', { ...m, enabled: el.checked });
    if (r.error) { el.checked = !el.checked; return toast(r.error); }
    toast(`${m.name} ${el.checked ? 'switched on – it trades paper on coins set to Paper' : 'switched off'}`); await loadCatalog(); await loadState(); buildAccount(true);
  };
}

// ---------------------------------------------------------------- rule checks for the selected coin
// A condition as text when the engine has not checked it yet (before the window).
const condLabel = c => { const L = k => MCAT?.signals?.[k]?.label || k, O = { '>=': '≥', '<=': '≤', '>': '>', '<': '<' }, M = { '-': '−', '+': '+', '*': '×', '/': '÷' };
  const tt = x => (x.coin && x.coin !== 'self' ? x.coin.toUpperCase() + ' ' : '') + L(x.signal) + (x.fn && x.fn !== 'now' ? ' · ' + x.fn + ' ' + x.secs + ' s' : '');
  const a = c.a ? tt(c.a) + (c.math ? ' ' + M[c.math] + ' ' + tt(c.b) : '') : L(c.signal);
  return (c.not ? 'NOT ' : '') + (c.abs ? '|' + a + '|' : a) + ' ' + O[c.op] + ' ' + (c.vs ? tt(c.vs) + (c.value ? ' + ' + c.value : '') : c.value) + (c.hold ? ' · held ' + c.hold + ' s' : ''); };
function matrix() {
  const a = (S.assets || []).find(x => x.asset === sel); if (!a) { $('matrix').innerHTML = ''; return; }
  const on = pageModels(), full = window.MODEL_FULL || {};
  $('mxnote').textContent = PAGE === 'live' ? 'the Live models\' rules on this coin, right now' : 'each model\'s rules on this coin, right now';
  // Two columns filled top to bottom: the left column takes the first half of the models, the right one the rest
  // (4 models: 1 3 / 2 4; 10 models: 1 6 / 2 7 / … / 5 10). One model uses the whole width.
  const rows = Math.ceil(on.length / 2), mx = $('matrix');
  mx.classList.toggle('two', on.length > 1); mx.style.gridTemplateRows = on.length > 1 ? `repeat(${rows}, auto)` : '';
  if (!on.length) { $('matrix').innerHTML = `<div class="dim pad">${PAGE === 'live' ? 'No model on Live – tick one under Live control.' : 'No model switched on.'}</div>`; }
  else $('matrix').innerHTML = on.map(m => {
    const p = a.profiles?.[m.id], fm = full[m.id], v = p?.values || {};
    const dec = p?.go ? `<b class="go">BUY ${p.side}</b>` : `<span class="dim" title="${esc(p?.wait)}">${esc(p?.wait || (a.mode === 'paper' ? '–' : 'coin not in Paper'))}</span>`;
    const mark = ok => ok == null ? '<span class="na">·</span>' : ok ? '<span class="ok">✓</span>' : '<span class="no">✕</span>';
    const fmtv = (x, u) => x == null || !Number.isFinite(x) ? '–' : u === '$' ? '$' + x.toFixed(0) : (Math.abs(x) >= 100 ? x.toFixed(0) : Math.abs(x) >= 10 ? x.toFixed(1) : x.toFixed(2));
    // Locked (Axhorizon) models: checks without names or values. Own models: each condition, its value now and whether it holds.
    const conds = p?.locked ? (p.checks || []).map((c, i) => `<tr><td>Check ${i + 1}</td><td class="r mono"></td><td>${mark(c.ok)}</td></tr>`).join('')
      : p?.checks ? p.checks.map(c => c.group ? `<tr class="grp"><td>${esc(c.text)}</td><td class="r mono"></td><td>${mark(c.ok)}</td></tr>`
          : `<tr class="${c.sub ? 'sub' : ''}"><td title="${esc(c.text)}">${esc(c.text)}</td><td class="r mono">${c.holding ? Math.ceil(c.holding) + ' s' : fmtv(c.value, c.unit)}</td><td>${mark(c.ok)}</td></tr>`).join('')
      : (fm?.conditions || []).map(c => `<tr><td>${esc(condLabel(c))}</td><td class="r mono">–</td><td><span class="na">·</span></td></tr>`).join('');
    const win = fm?.window ? `<tr><td>Window ${mmss(fm.window.from)}–${mmss(fm.window.to)} left</td><td class="r mono">${mmss(a.remaining)}</td><td>${a.remaining == null ? '' : a.remaining <= fm.window.from && a.remaining >= fm.window.to ? '<span class="ok">✓</span>' : '<span class="no">✕</span>'}</td></tr>` : '';
    return `<div class="mxm"><div class="mxh"><i class="sw" style="background:${m.color}"></i><b>${esc(m.name)}</b><span class="dim">${p?.side ? '· ' + p.side : ''}</span>${p?.mode === 'live' ? '<span class="tag live">LIVE</span>' : ''}<span class="dec">${dec}</span></div><table class="mx mono">${win}${conds}</table></div>`;
  }).join('');
  const row = (l, b, k) => `<div class="bk"><span class="l">${l}</span><span>${b == null ? '–' : b.toFixed(2)}</span><span>${k == null ? '–' : k.toFixed(2)}</span></div>`;
  $('book').innerHTML = `<div class="bk dim"><span></span><span>Bid</span><span>Ask</span></div>` + row('Up', a.bidUp, a.askUp) + row('Down', a.bidDown, a.askDown) +
    `<div class="prob">Market Up <b>${pc(a.midUp)}</b> · Model <b>${pc(a.pUp)}</b><br>Price to beat <b>${px(a.k)}</b> <span class="dim">(${a.kSource || '–'})</span><br>Spot <b>${px(a.cl)}</b>${a.tw != null ? ` · TWAP <b>${px(a.tw)}</b>` : ''}</div>`;
}

// ---------------------------------------------------------------- side panel fills + results
// Not settled yet: 'open' while its 5-minute round runs, 'awaiting' once the round has ended and the result is not in yet.
const trStatus = t => t.settled_at == null ? (t.expiry && Date.now() / 1000 >= t.expiry ? 'awaiting' : 'open') : t.won ? 'won' : 'lost';
const ST_HTML = { open: '<span class="st-open">Open</span>', awaiting: '<span class="st-wait">Awaiting result</span>' };
let EV = [], FILLS = [];
function right() {
  const live = PAGE === 'live', list = FILLS.filter(t => (t.mode === 'live') === live);
  $('fillsTitle').textContent = live ? 'Recent live fills' : 'Recent paper fills';
  $('fills').innerHTML = list.slice(0, 14).map(t => `<div class="it"><span class="t">${hhmm(t.opened_at).slice(0, 5)}</span>
    <span class="m">${t.mode === 'live' ? '<span class="tag live">LIVE</span>' : ''}${mtag(t.profile)}${t.asset.toUpperCase()} ${t.side} @ ${t.avg_price.toFixed(3)}</span>
    <span class="mono ${t.won == null ? (trStatus(t) === 'awaiting' ? 'st-wait' : 'st-open') : cls(t.pnl)}">${t.won == null ? (trStatus(t) === 'awaiting' ? 'awaiting' : 'open') : sgn(t.pnl)}</span></div>`).join('') || `<div class="it dim"><span></span><span>No ${live ? 'live' : 'paper'} fills yet</span></div>`;
  const evs = EV.filter(e => !/Order book connection|Chainlink connection/.test(e.message)).slice(0, 40);
  const storm = EV.filter(e => /Order book connection/.test(e.message) && S.t - e.at < 3600).length;
  $('evsum').textContent = storm ? `${storm} order-book drops last hour (folded)` : 'connection noise folded';
  $('events').innerHTML = evs.map(e => `<div class="it ${e.level}"><span class="t">${hhmm(e.at).slice(0, 5)}</span><span class="m">${esc(e.message)}</span><span></span></div>`).join('');
}
function results() {
  const line = (label, x) => !x ? '' : `<tr><td>${label}</td><td>${x.trades ?? 0}</td><td>${x.open ?? 0}</td><td>${pc(x.winRate)}</td><td>${pc(x.breakeven)}</td><td>${usd(x.cost)}</td><td class="${cls(x.pnl)}">${sgn(x.pnl ?? 0)}</td><td class="${cls(x.roi)}">${x.roi == null ? '–' : sgn(x.roi * 100, 1) + '%'}</td><td>${x.misses ?? 0}</td><td>${x.cash == null ? '' : usd(x.cash)}</td></tr>`;
  let h = `<tr><th>Model</th><th>Trades</th><th>Open</th><th>Win</th><th>Break-even</th><th>Staked</th><th>P&amp;L</th><th>ROI</th><th>Missed</th><th>${PAGE === 'live' ? '' : 'Cash'}</th></tr>`;
  if (PAGE === 'live') {
    const LR = S.results?.live?.models || {};
    for (const id of Object.keys(LR)) h += line(mtag(id), LR[id]);
    h += Object.keys(LR).length ? line('<b>All live</b>', S.results.live.all) : '<tr><td class="dim" colspan="10">No live trades yet.</td></tr>';
    $('resnote').textContent = 'live · all rounds';
  } else {
    const R = S.results?.models || {};
    for (const id of Object.keys(R)) h += line(mtag(id), R[id]);
    h += line('<b>All paper</b>', S.results?.all);
    $('resnote').textContent = 'paper · this round';
  }
  $('results').innerHTML = h;
}

// ---------------------------------------------------------------- trades (filterable; paper on the Paper page, live on the Live page)
const COINCOL = { btc: '#f7931a', eth: '#8c9eff', sol: '#14f195', xrp: '#9aa5b1', doge: '#c2a633', bnb: '#f3ba2f', hype: '#50e3c2' };
let trAsset = 'all', TR = [], btab = 'trades', trView = PAGE === 'live' ? 'live' : 'paper';
function trChips() {
  $('trChips').innerHTML = [['all', 'All'], ...ASSETS.map(a => [a, a.toUpperCase()])].map(([v, l]) => `<button data-v="${v}" class="${trAsset === v ? 'on' : ''}">${l}</button>`).join('');
  $('trExport').href = '/api/export.csv?mode=' + trView;
  $('trLabel').textContent = trView === 'live' ? 'Live trades' : 'Paper trades';
}
function trModels() {
  const sel2 = $('trProfile'), want = `<option value="all">All models</option>${MODELS().map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}`;
  if (sel2.dataset.h !== want) { const v = sel2.value; sel2.innerHTML = want; sel2.dataset.h = want; sel2.value = [...sel2.options].some(o => o.value === v) ? v : 'all'; }
}
async function loadTrades() {
  const v = trView;
  try { const t = ((await get(`/api/trades?mode=${v}&asset=${trAsset}`)).trades || []).sort((a, b) => b.opened_at - a.opened_at); if (v === trView) TR = t; } catch { TR = []; }
  renderTrades();
}
function renderTrades() {
  const prof = $('trProfile').value, res = $('trStatus').value;
  const list = TR.filter(t => (prof === 'all' || t.profile === prof) && (res === 'all' || trStatus(t) === res));
  const settled = list.filter(t => t.settled_at != null), won = settled.filter(t => t.won).length, pnl = settled.reduce((a, t) => a + (t.pnl || 0), 0);
  $('trCount').innerHTML = `${list.length}` + (settled.length ? ` · ${Math.round(won / settled.length * 100)}% · <span class="${cls(pnl)}">${sgn(pnl)}</span>` : '');
  const opn = list.filter(t => trStatus(t) === 'open'), wait = list.filter(t => trStatus(t) === 'awaiting'), sum = l => l.reduce((x, t) => x + (t.cost || 0), 0);
  if (opn.length) $('trCount').innerHTML += ` · <span class="st-open">${opn.length} open ${usd(sum(opn))}</span>`;
  if (wait.length) $('trCount').innerHTML += ` · <span class="st-wait">${wait.length} awaiting ${usd(sum(wait))}</span>`;
  const when = t => new Date(t.opened_at * 1000).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('trTable').innerHTML = `<thead><tr><th class="l">Bought</th><th class="l">Coin</th><th class="l">Model</th><th class="l">Market</th><th>Side</th><th>Left</th><th>Signal ask</th><th>Avg</th><th>Shares</th><th>Stake</th><th>Model %</th><th>Market %</th><th>Edge</th><th>Status</th><th>P&amp;L</th></tr></thead><tbody>` +
    (list.map(t => `<tr><td class="l">${when(t)}</td>
      <td class="l"><b style="color:${COINCOL[t.asset] || '#ccc'}">${t.asset.toUpperCase()}</b></td>
      <td class="l">${mtag(t.profile)}${t.mode === 'live' ? '<span class="tag live">LIVE</span>' : ''}</td>
      <td class="l dim" title="${esc(t.question)}">${hhmm(t.expiry - 300).slice(0, 5)}–${hhmm(t.expiry).slice(0, 5)}</td><td>${t.side}</td><td>${t.remaining == null ? '–' : mmss(t.remaining)}</td>
      <td>${t.decision_ask?.toFixed(2) ?? '–'}</td><td>${t.avg_price?.toFixed(3) ?? '–'}</td><td>${t.shares?.toFixed(2) ?? '–'}</td><td>${usd(t.cost)}</td>
      <td>${pc(t.p_model)}</td><td>${pc(t.p_market)}</td><td class="${cls(t.edge)}">${t.edge == null ? '–' : sgn(t.edge * 100, 1) + '%'}</td>
      <td>${ST_HTML[trStatus(t)] || (t.won ? '<b class="pos">Won</b>' : '<b class="neg">Lost</b>')}</td>
      <td class="${cls(t.pnl)}">${t.pnl == null ? '–' : sgn(t.pnl)}</td></tr>`).join('')
      || `<tr><td class="l dim" colspan="15">No ${trView} trades match the filters.</td></tr>`) + '</tbody>';
}
$('trChips').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { trAsset = b.dataset.v; trChips(); loadTrades(); } });
$('trProfile').addEventListener('change', renderTrades); $('trStatus').addEventListener('change', renderTrades);
document.querySelector('footer .tabbar').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return;
  const f = document.querySelector('footer.results'); if (b.dataset.tab === btab && !f.classList.contains('collapsed')) { f.classList.add('collapsed'); requestAnimationFrame(drawChart); return; }
  f.classList.remove('collapsed'); requestAnimationFrame(drawChart); btab = b.dataset.tab;
  for (const x of document.querySelectorAll('footer .tb')) x.classList.toggle('on', x === b);
  $('tab-trades').hidden = btab !== 'trades'; $('tab-results').hidden = btab !== 'results'; $('trFilters').hidden = btab !== 'trades'; $('resnote').hidden = btab !== 'results'; });
trChips();
// Drag the top edge of the rule checks to give them more or less room under the chart; the height is remembered.
// Double-click: back to the automatic height (as tall as the checks need, at most about half the window).
(() => {
  const b = $('below'), h = $('mrsz'), MIN = 80;
  const max = () => Math.max(MIN, b.parentElement.getBoundingClientRect().height - 200 - 60);
  const set = px => { b.style.setProperty('--mh', Math.round(Math.min(max(), Math.max(MIN, px))) + 'px'); b.classList.add('sized'); requestAnimationFrame(drawChart); };
  const saved = Number(store.get('checksH')); if (saved) set(saved);
  let y0 = 0, h0 = 0;
  const move = e => set(h0 + (y0 - e.clientY));
  const up = () => { h.classList.remove('drag'); document.body.classList.remove('resizing'); removeEventListener('pointermove', move); removeEventListener('pointerup', up); store.set('checksH', parseInt(getComputedStyle(b).height)); };
  h.addEventListener('pointerdown', e => { e.preventDefault(); y0 = e.clientY; h0 = b.getBoundingClientRect().height; h.classList.add('drag'); document.body.classList.add('resizing'); addEventListener('pointermove', move); addEventListener('pointerup', up); });
  h.addEventListener('dblclick', () => { b.style.removeProperty('--mh'); b.classList.remove('sized'); store.set('checksH', ''); requestAnimationFrame(drawChart); });
  addEventListener('resize', () => { const v = parseInt(b.style.getPropertyValue('--mh')); if (v > max()) set(max()); });
})();
// Drag the top edge of the bottom pane to make the list longer or shorter; the height is remembered.
(() => {
  const f = document.querySelector('footer.results'), h = $('rsz'), MIN = 90;
  const max = () => Math.max(MIN, innerHeight - 46 - 220);
  const set = px => { f.style.setProperty('--rh', Math.round(Math.min(max(), Math.max(MIN, px))) + 'px'); requestAnimationFrame(drawChart); };
  const saved = Number(store.get('resultsH')); if (saved) set(saved);
  let y0 = 0, h0 = 0;
  const move = e => set(h0 + (y0 - e.clientY));
  const up = () => { h.classList.remove('drag'); document.body.classList.remove('resizing'); removeEventListener('pointermove', move); removeEventListener('pointerup', up); store.set('resultsH', parseInt(getComputedStyle(f).height)); };
  h.addEventListener('pointerdown', e => { e.preventDefault(); f.classList.remove('collapsed'); y0 = e.clientY; h0 = f.getBoundingClientRect().height; h.classList.add('drag'); document.body.classList.add('resizing'); addEventListener('pointermove', move); addEventListener('pointerup', up); });
  h.addEventListener('dblclick', () => { f.style.removeProperty('--rh'); store.set('resultsH', ''); requestAnimationFrame(drawChart); });
  addEventListener('resize', () => { const v = parseInt(f.style.getPropertyValue('--rh')); if (v > max()) set(max()); });
})();

// ---------------------------------------------------------------- chart (TWAP, spot, price to beat, Up % pane)
function legend() {
  $('legend').innerHTML = '<i class="lg tw"></i>TWAP 60 s (settles) <i class="lg sp"></i>Spot price <i class="lg ptb"></i>Price to beat <i class="lg up"></i>Market Up % <i class="lg mdl"></i>Desk model Up %' +
    ' <span style="margin-left:auto">shaded: your models\' windows</span>';
}
legend();
const cv = $('chart');
function drawChart() { if (market()) AXChart.draw(cv, CH, hover, $('tip'), mcol); }
cv.addEventListener('mousemove', e => { hover = e.offsetX; drawChart(); });
cv.addEventListener('mouseleave', () => { hover = null; drawChart(); });
addEventListener('resize', drawChart);

function chartTitle() {
  const a = (S?.assets || []).find(x => x.asset === sel), d = CH;
  $('chartMarket').innerHTML = marketAvg();
  if (!a || !d || !d.price) { $('chartTitle').textContent = sel.toUpperCase(); return; }
  const last = d.price[d.price.length - 1]?.[1], bps = d.k && last ? (last / d.k - 1) * 1e4 : null;
  $('chartTitle').innerHTML = `${sel.toUpperCase()} <span class="dim mono">${hhmm(d.start).slice(0, 5)}–${hhmm(d.expiry).slice(0, 5)}</span> · PTB <span class="mono">${px(d.k)}</span> · now <span class="mono">${px(last)}</span> <span class="mono ${cls(bps)}">${bps == null ? '' : sgn(bps, 1) + ' bps'}</span> · <span class="mono">${mmss(a.remaining)}</span> left · last PTB <span class="mono dim">${px(d.lastK)}</span>`;
}

// Market average move, in bps (chart header, right side, left of New chart window). now = this round so far: the 7 coins' distance to their price to beat
// (TWAP, else spot), averaged. N h = the finished 5-minute rounds of the last N hours (the "Market activity" rule
// signal uses 3 h). Click the hours to step through 1, 2, 3, 6, 12 and 24 h; the choice is remembered on this PC.
const ACT_H = [1, 2, 3, 6, 12, 24];
let actH = 3; try { const v = +localStorage.getItem('axActHours'); if (ACT_H.includes(v)) actH = v; } catch {}
function marketAvg() {
  const v = (S?.assets || []).map(a => { const pr = a.tw ?? a.cl; return a.k && pr ? Math.abs(pr / a.k - 1) * 1e4 : null; }).filter(x => x != null);
  const now = v.length ? v.reduce((s, x) => s + x, 0) / v.length : null, h = S?.market?.activity?.[actH];
  return `Market avg <span class="mono" title="This round so far: the coins' average distance to their price to beat">now ${now == null ? '–' : now.toFixed(1)}</span>`
    + ` · <button class="acth" title="Average move of every coin's finished 5-minute rounds over the last ${actH} h (the Market activity signal uses 3 h). Click to change the span.">${actH} h</button>`
    + ` <span class="mono">${h == null ? '–' : h.toFixed(1)}</span> bps`;
}
document.addEventListener('click', e => {
  if (!e.target.closest?.('#chartMarket .acth')) return;
  actH = ACT_H[(ACT_H.indexOf(actH) + 1) % ACT_H.length]; try { localStorage.setItem('axActHours', String(actH)); } catch {}
  chartTitle();
});

// ---------------------------------------------------------------- round clock
// Time left in the current 5-minute round with hundredths. Between server updates it runs on the browser clock from the
// server's time; window.CLOCK_FROZEN keeps it exactly at the server time (replays, where the time is set per frame).
let clockBase = 0, lastClock = '';
function roundClock() {
  if (S?.t != null) {
    const t = window.CLOCK_FROZEN ? S.t : S.t + (performance.now() - clockBase) / 1000;
    const start = Math.floor(t / 300) * 300, left = Math.max(0, start + 300 - t), cs = Math.floor(left * 100);
    const txt = `${Math.floor(cs / 6000)}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`;
    if (txt !== lastClock) {
      lastClock = txt; $('rcLeft').textContent = txt;
      $('rcRange').textContent = `${hhmm(start).slice(0, 5)}–${hhmm(start + 300).slice(0, 5)}`;
      $('rcBar').style.width = ((300 - left) / 3).toFixed(2) + '%';
      $('rclock').classList.toggle('end', left < 30);
    }
  }
  requestAnimationFrame(roundClock);
}
requestAnimationFrame(roundClock);

// ---------------------------------------------------------------- loop
function render() {
  if (!S) return; topBar(); nav(); trModels();
  if (market()) { modelStrip(); watchlist(); matrix(); if (rpTab[PAGE] === 'fills') right(); results(); chartTitle(); if (PAGE === 'live') updateLive(); }
  if (PAGE === 'backtest') updateRec();
  if (PAGE === 'account') buildAccount();
  window.modelsTick?.();
}
async function loadState() {
  try {
    S = await get('/api/state'); clockBase = performance.now();
    if ((BOOT && S.boot !== BOOT) || (UI && S.ui && S.ui !== UI)) { location.reload(); return; }
    BOOT = S.boot; UI = S.ui; render();
  } catch {}
}
// The chart moves four times a second: /api/chart gives the whole line every second, /api/price the newest point in between.
let HEAD = null;
async function liveChart() {
  if (S && market() && !document.hidden) try { HEAD = await get('/api/price?asset=' + sel); if (HEAD.asset === sel) { if (AXChart.head(CH, HEAD)) drawChart(); else await loadChart(); } } catch {}
  setTimeout(liveChart, 250);
}
async function loadChart() { if (!market() && CH) return; try { CH = await get(`/api/chart?asset=${sel}&range=round`); AXChart.head(CH, HEAD); chartTitle(); drawChart(); } catch {} }
async function loadFills() {
  try { const [p, l] = await Promise.all([get('/api/trades'), get('/api/trades?mode=live')]); FILLS = [...(p.trades || []), ...(l.trades || [])].sort((a, b) => b.opened_at - a.opened_at); } catch {}
  if (S && market() && rpTab[PAGE] === 'fills') right();
}
async function loadCatalog() {
  try { MCAT = await get('/api/models'); window.MODEL_FULL = Object.fromEntries(MCAT.models.map(m => [m.id, m])); } catch {}
}
async function loadSlow() {
  try { EV = await get('/api/events?limit=300'); } catch {}
  await loadCatalog(); loadFills(); if (market()) loadTrades(); render();
}
window.loadSlow = loadSlow; window.showPage = showPage;
// Side panel: hide / show (remembered on this PC; the page works the same without storage).
function rightPane(hide) {
  document.body.classList.toggle('noright', hide);
  try { localStorage.setItem('axd.noright', hide ? '1' : '0'); } catch {}
  requestAnimationFrame(drawChart);
}
try { if (localStorage.getItem('axd.noright') === '1') document.body.classList.add('noright'); } catch {}
$('rpHide').onclick = () => rightPane(true); $('rpShow').onclick = () => rightPane(false);
// Separate chart windows: as many as wanted, each starts on the coin selected here.
let chartWins = 0;
$('chartWin').onclick = () => { chartWins++; window.open('chart.html?asset=' + sel, 'axchart' + Date.now() + chartWins, 'width=1100,height=680'); };

(async () => {
  await loadState(); await loadSlow(); showPage(PAGE); loadChart(); liveChart();
  setInterval(loadState, 1000); setInterval(loadChart, 1000); setInterval(loadSlow, 5000);
})();
window.__termOk = true;
