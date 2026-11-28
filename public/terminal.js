// Axhorizon Polymarket Desk – main window. Every market, the selected coin in detail, and how each of the user's models
// is checking its rules right now; paper and Live. The Models & backtest panel lives in models.js.
const $ = id => document.getElementById(id);
const ASSETS = ['btc', 'eth', 'sol', 'xrp', 'doge', 'bnb', 'hype'];
let S = null, sel = 'btc', CH = null, hover = null, BOOT = null, UI = null, MCAT = null;

const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const px = v => v == null ? '–' : v >= 1000 ? v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : v >= 10 ? v.toFixed(3) : v >= 1 ? v.toFixed(4) : v.toFixed(5);
const usd = (v, d = 2) => v == null ? '–' : (v < 0 ? '−$' : '$') + Math.abs(v).toFixed(d);
const sgn = (v, d = 2) => v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
const pc = (v, d = 1) => v == null ? '–' : (v * 100).toFixed(d) + '%';
const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
const mmss = s => s == null ? '–' : `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const hhmm = t => new Date(t * 1000).toLocaleTimeString('sv-SE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const get = async u => { const r = await fetch(u, { cache: 'no-store' }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const post = async (u, b) => { try { const r = await fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return await r.json(); } catch (e) { return { error: e.message }; } };
let toastT = null;
const toast = m => { const t = $('toast'); t.textContent = m; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 3500); };
const MODELS = () => S?.models || [];
const mcol = id => MODELS().find(m => m.id === id)?.color || '#94a3b8';
const mname = id => MODELS().find(m => m.id === id)?.name || 'Removed model';
const mtag = id => `<span class="tag" style="color:${mcol(id)};border:1px solid ${mcol(id)}55">${esc(mname(id))}</span>`;

// ---------------------------------------------------------------- top + model strip
function topBar() {
  $('clock').textContent = hhmm(S.t);
  const f = S.feeds || {}, ch = [];
  const age = Math.max(...Object.values(f.chainlink?.ages || { x: 99 }));
  ch.push(chip('Chainlink', `${age.toFixed(1)} s`, age > 8 ? 'bad' : age > 5 ? 'warn' : ''));
  ch.push(chip('Binance', f.binance?.status || '–', f.binance?.status === 'live' ? '' : 'bad'));
  const storm = EV.filter(e => /Order book connection/.test(e.message) && S.t - e.at < 3600).length;
  ch.push(chip('Order books', `${f.clob?.books ?? 0} · ${storm}/h drops`, storm > 20 ? 'bad' : storm > 5 ? 'warn' : ''));
  if (S.recording?.active) ch.push(chip('REC', `${S.recording.sizeMB ?? 0} MB`, 'rec'));
  const b = S.backtest; if (b?.status === 'running') ch.push(chip('Backtest', b.progress?.share != null ? Math.round(b.progress.share * 100) + ' %' : 'starting', 'warn'));
  $('health').innerHTML = ch.join('');
}
const chip = (name, val, st) => `<span class="chip ${st}" title="${esc(name)}"><i class="dot"></i>${esc(name)} <span class="mono">${esc(val)}</span></span>`;

const phoneStatusText = ph => !ph ? '–' : ph.status === 'on' ? 'On' : ph.status === 'starting' ? 'Starting… (a few seconds)' : ph.status === 'error' ? 'Stopped' : 'Off';

function modelStrip() {
  const R = S.results?.models || {}, kv = (k, v, c = '') => `<div class="kv"><b class="${c}">${v}</b><span>${k}</span></div>`;
  const l = S.live || {}, u = l.usage || {}, lim = l.limits || {}, el = $('modelstrip');
  el.className = 'livestrip ' + (l.paused ? 'paused' : l.armed ? 'armed' : '');
  const state = l.paused ? 'PAUSED' : l.armed ? 'LIVE ON' : 'LIVE OFF';
  const liveCoins = (S.assets || []).filter(a => a.mode === 'live').map(a => a.asset.toUpperCase());
  const on = MODELS().filter(m => m.enabled);
  const liveMode = !!(l.armed || l.paused), LR = S.results?.live?.models || {};
  // Polymarket account balance, always in view (read by the signer every 20 s while it is unlocked)
  const sn = l.snapshot, bal = sn && sn.cash != null
    ? `<div class="kv${l.armed || l.paused ? ' big' : ''}"><b>${usd(sn.cash)}</b><span>Wallet cash</span></div>` + kv('Positions', usd(sn.position_value || 0))
    : kv('Wallet cash', '<span class="dim">unlock signer</span>');
  el.innerHTML = `<span class="ls-state">${state}</span>` + bal +
    (l.armed || l.paused ? kv('Live today', `${usd(u.spentToday)} <span class="dim">/ ${usd(lim.maxDailySpend, 0)}</span>`) + kv('Live loss today', usd(u.lossToday), u.lossToday > 0 ? 'neg' : '') + kv('Live coins', liveCoins.join(' ') || 'none') : '') +
    (on.length ? on.map(m => { const r = R[m.id] || {}, lv = (l.liveProfiles || []).includes(m.id), x = LR[m.id] || {};
      const paperLine = `<b>${usd(r.cash)}</b><span class="dim"> paper</span> · <span class="pl ${cls(r.pnl)}">${sgn(r.pnl)}</span> · <span class="dim">${r.trades || 0} trades</span>`;
      const small = `<div class="msp mono">${usd(r.cash)} paper · ${sgn(r.pnl)} · ${r.trades || 0} trades</div>`;
      // Live on: the live result is the big figure, paper shrinks to a small grey line underneath
      const body = !liveMode ? `<div class="msv mono">${paperLine}</div>`
        : lv ? `<div class="msv mono"><b class="${cls(x.pnl)}">${sgn(x.pnl ?? 0)}</b><span class="dim"> live</span> · <span class="dim">${x.trades || 0} trades</span></div>` + small
        : small;
      return `<div class="ms${liveMode && !lv ? ' paperonly' : ''}"><i class="sw" style="background:${m.color}"></i><div><b>${esc(m.name)}</b>${lv ? ' <span class="tag live">LIVE</span>' : ''}${body}</div></div>`; }).join('')
      : '<span class="dim">No model switched on – open Models &amp; backtest to build one.</span>') +
    `<span class="ls-note">${l.paused ? esc(l.paused.reason) : ''}</span>` +
    (liveMode ? kv('Live P&amp;L, all live trades', sgn(S.results?.live?.all?.pnl ?? 0), cls(S.results?.live?.all?.pnl)) + `<div class="kv small"><b class="${cls(S.results?.all?.pnl)}">${sgn(S.results?.all?.pnl ?? 0)}</b><span>Paper P&amp;L</span></div>`
      : kv('All models P&amp;L (paper)', sgn(S.results?.all?.pnl ?? 0), cls(S.results?.all?.pnl))) +
    `<button class="btn live" id="liveBtn">${l.paused ? 'Check &amp; lift pause…' : 'Live…'}</button><button class="btn" id="stripModels">Models &amp; backtest…</button>`;
}

// ---------------------------------------------------------------- watchlist
const sigState = p => !p ? '' : p.go ? 'go' : p.side ? 'w' : '';
const modeLabel = m => m === 'live' ? 'LIVE' : m ? m[0].toUpperCase() + m.slice(1) : '–';
function watchlist() {
  const on = MODELS().filter(m => m.enabled);
  $('watchlist').innerHTML = (S.assets || []).map((a, i) => {
    const pr = a.tw ?? a.cl, d = a.k && pr ? (pr / a.k - 1) * 1e4 : null;
    const left = a.remaining, frac = left == null ? 0 : 1 - Math.max(0, Math.min(300, left)) / 300;
    return `<div class="wl ${a.asset === sel ? 'sel' : ''} ${a.mode === 'live' ? 'islive' : ''}" data-a="${a.asset}">
      <div class="coin">${a.asset.toUpperCase()}<small>${i + 1}</small></div>
      <div class="r">${px(pr)}</div>
      <div class="r ${cls(d)}">${d == null ? '–' : sgn(d, 1)}</div>
      <div class="r">${a.askUp == null ? '–' : a.askUp.toFixed(2)} <span class="dim">/</span> ${a.askDown == null ? '–' : a.askDown.toFixed(2)}</div>
      <div>${mmss(left)}<div class="bar"><i style="width:${(frac * 100).toFixed(1)}%"></i></div></div>
      <div class="sig" title="${esc(on.map(m => m.name).join(' · '))}">${on.slice(0, 6).map(m => `<i class="${sigState(a.profiles?.[m.id])}" style="${sigState(a.profiles?.[m.id]) === 'go' ? `background:${m.color}` : ''}"></i>`).join('')}</div>
      <div class="mode ${a.mode}" data-a="${a.asset}" title="Change mode">${modeLabel(a.mode)}</div></div>`;
  }).join('');
}
const pick = a => { sel = a; CH = null; render(); loadChart(); };
$('watchlist').addEventListener('click', e => { if (e.target.closest('.mode')) return; const r = e.target.closest('.wl'); if (r) pick(r.dataset.a); });
addEventListener('keydown', e => {
  if (e.target.closest('input, select, textarea')) return;
  if (e.key === 'Escape') { closeMenus(); closeDrawer(); window.closeModels?.(); return; }
  const n = +e.key; if (n >= 1 && n <= ASSETS.length) pick(ASSETS[n - 1]);
});

async function setMode(target, mode) {
  if (mode === 'live') {
    const l = S.live || {};
    if (!(l.unlocked && l.armed)) { toast('Unlock the signer and switch Live on under ⚙ Settings → Live trading first'); return; }
    const L = l.limits, list = (l.liveProfiles || []).map(id => `${mname(id)} $${L.strategies[id].stake}/order`).join(', ') || 'no model is switched on for Live';
    if (!confirm(`Start ${target === 'all' ? 'ALL coins' : target.toUpperCase()} in LIVE?\n\nReal orders with real money: ${list}.\nOther switched-on models keep trading paper on the coin.\nTotal limits: $${L.maxDailySpend}/day, $${L.maxOpenCost} open, loss stop $${L.maxDailyLoss}/day.`)) return;
  }
  const r = await post('/api/mode', { target, mode });
  if (r.error) toast(r.error); else { toast(`${target === 'all' ? 'All coins' : target.toUpperCase()} → ${modeLabel(mode)}`); loadState(); }
}
function openModeMenu(target, el) {
  const cur = (S.assets || []).find(a => a.asset === target)?.mode, m = $('modeMenu'), l = S.live || {}, liveOk = l.unlocked && l.armed;
  m.innerHTML = `<h5>${target.toUpperCase()} mode</h5>` + ['off', 'watch', 'paper'].map(x => `<button class="mi ${cur === x ? 'cur' : ''}" data-m="${x}">${modeLabel(x)}${cur === x ? ' ✓' : ''}</button>`).join('') +
    `<hr><button class="mi live ${liveOk ? '' : 'dis'}" data-m="live">LIVE – real orders${cur === 'live' ? ' ✓' : ''}</button>` +
    (liveOk ? '<div class="note">Models switched on for Live buy with real money; the others keep trading paper.</div>' : '<div class="note">Live is off: switch it on under ⚙ Settings → Live trading first.</div>');
  m.dataset.t = target; showMenu(m, el);
}
$('modeMenu').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (!b) return; const t = $('modeMenu').dataset.t; closeMenus(); setMode(t, b.dataset.m); });
document.addEventListener('click', e => {
  if (e.target.closest('#stripModels') || e.target.closest('#modelsBtn')) { window.openModels?.(); return; }
  if (e.target.closest('#liveBtn')) { openDrawer('live'); return; }
  const md = e.target.closest('.mode[data-a]'); if (md) { e.stopPropagation(); openModeMenu(md.dataset.a, md); return; }
  const all = e.target.closest('[data-all]'); if (all) { setMode('all', all.dataset.all); return; }
  if (!e.target.closest('.menu')) closeMenus();
});
function showMenu(m, el) {
  closeMenus(); m.hidden = false;
  const r = el.getBoundingClientRect(), w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  m.style.top = (r.bottom + h + 8 > innerHeight ? Math.max(8, r.top - h - 4) : r.bottom + 4) + 'px';
}
const closeMenus = () => { for (const m of document.querySelectorAll('.menu')) m.hidden = true; };

// ---------------------------------------------------------------- settings drawer
const tstr = t => t ? new Date(t * 1000).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
const D = id => document.getElementById(id);
let drawerOpen = false, SET = null;
const liveAct = async (act, body = {}) => { const r = await post('/api/live/' + act, body); if (r.error) toast(r.error); return r; };
function openDrawer(focus) { window.closeModels?.(); drawerOpen = true; $('drawer').hidden = false; $('gear').classList.add('on'); buildDrawer(focus); }
function closeDrawer() { drawerOpen = false; $('drawer').hidden = true; $('gear').classList.remove('on'); }
$('gear').addEventListener('click', () => drawerOpen ? closeDrawer() : openDrawer());

async function buildDrawer(focus) {
  if (!S) return;
  let c = null; try { c = await get('/api/config'); } catch {}
  try { SET = await get('/api/settings'); } catch {}
  const li = (l, v) => `<tr><td>${l}</td><td>${v}</td></tr>`, ac = S.account || {}, L = S.live.limits, wl = S.live.wallet || '';
  const getP = (o, k) => k.split('.').reduce((x, p) => x?.[p], o);
  const REC_KEYS = ['tapeFile', 'tapeHz', 'keepTapeDays', 'backtestTape', 'backtestDb', 'recordTape'];
  const setRows = (SET?.settings || []).filter(x => !REC_KEYS.includes(x.key) && x.group !== 'Recording & backtests').map(x => {
    if (x.group) return `<tr class="grp"><td colspan="2">${esc(x.group)}</td></tr>`;
    const v = getP(SET.values, x.key) ?? getP(SET.defaults, x.key), shown = x.type === 'num' && x.scale ? +(v * x.scale).toFixed(6) : v;
    const input = x.type === 'bool' ? `<label class="tg"><input type="checkbox" data-set="${x.key}" ${v ? 'checked' : ''}><span></span></label>`
      : `<input data-set="${x.key}" ${x.type === 'num' ? `type="number" step="any" min="${x.min}" max="${x.max}"` : 'type="text"'} value="${esc(shown)}">`;
    return `<tr><td>${esc(x.label)}${x.restart ? ' <span class="dim">(restart)</span>' : ''}${x.note ? ` <span class="dim">(${esc(x.note)})</span>` : ''}${x.help ? `<div class="note">${esc(x.help)}</div>` : ''}</td><td>${input}</td></tr>`;
  }).join('');
  $('drawer').innerHTML = `
    <div class="dh"><b>Settings</b><button class="gear" id="drawerClose">Close ✕</button></div>
    <div class="db">
    <section id="sec-live"><h4>Live trading <span class="dim" id="dSdk"></span></h4>
      <div class="warnbox"><b>Real money.</b> In Live the desk places real fill-or-kill orders on Polymarket with your own account: they fill at or below the model's limit at once, or not at all. The key is typed here and held only by a separate signer process; it is saved only if you tick <b>Remember on this PC</b> (encrypted by Windows for your user account). Live is always off after a restart. Trading involves risk – nothing in this app is financial advice.</div>
      <div class="kvg" id="dStatus"></div>
      <h5>1. Wallet and signer</h5>
      <label>Public wallet address (Polymarket → profile)</label>
      <div class="rowg"><input id="dWallet" value="${esc(wl)}" placeholder="0x…"><button class="btn" id="dWalletSave">Save</button></div>
      <label>Private key (Polymarket → Settings → Export private key)</label>
      <div class="rowg"><input id="dKey" type="password" autocomplete="off" placeholder="Paste the key"><button class="btn" id="dUnlock">Unlock</button><button class="btn" id="dLock">Lock</button></div>
      <label class="chk"><input type="checkbox" id="dRemember"> Remember on this PC (unlocks by itself at start; Live stays off)</label>
      <div id="dSaved"></div>
      <div class="note" id="dSdkNote"></div>
      <h5>2. Master switch</h5>
      <div id="dArm"></div><div id="dPause"></div>
      <h5>3. Models on Live and their limits</h5>
      <table class="dt lim"><tr><th>Live</th><th>Model</th><th>Stake $</th><th>Spend/day $</th><th>Open $</th><th>Loss stop $</th></tr>
        ${MODELS().map(m => `<tr><td><input type="checkbox" id="lp_${m.id}_on" ${m.enabled ? '' : 'disabled title="Switch the model on first"'}></td><td>${mtag(m.id)}</td>${['stake', 'maxDailySpend', 'maxOpenCost', 'maxDailyLoss'].map(f => `<td><input id="lp_${m.id}_${f}" type="number" min="1" step="1"></td>`).join('')}</tr>`).join('')}</table>
      <div class="note" id="dUse"></div>
      <div class="note">Totals for every model live together:</div>
      <div class="rowg"><label>Max spend/day $<input id="lpDay" type="number" min="1"></label><label>Max open $<input id="lpOpen" type="number" min="1"></label><label>Loss stop/day $<input id="lpLoss" type="number" min="1"></label></div>
      <button class="btn" id="dLimitsSave">Save limits</button>
      <div class="kvg" id="dUsage"></div>
      <h5>Polymarket account</h5>
      <div class="kvg" id="dSnap"></div><table class="dt" id="dPos"></table>
      <button class="btn" id="dRefresh">Refresh</button>
    </section>

    <section id="sec-rec"><h4>Recording &amp; backtests</h4>
      <div class="note">The recording is what backtests run on: every coin on Watch, Paper or LIVE, sampled many times a second around the buying windows. Coins on Off are not recorded.</div>
      <div class="recrow" id="recRow"></div>
      <table class="dt sets">
        <tr><td>Record to this file<div class="note">A path; relative to the app folder. Changing it while recording switches to the new file.</div></td><td><input data-rec="tapeFile" type="text"></td></tr>
        <tr><td>Samples a second (3:30 → 0:30 left)<div class="note">More = finer backtests and a bigger file (2/s ≈ 0.3–0.4 GB a day).</div></td><td><input data-rec="tapeHz" type="number" min="1" max="10" step="1"></td></tr>
        <tr><td>Keep recording (days)</td><td><input data-rec="keepTapeDays" type="number" min="1" max="365" step="1"></td></tr>
        <tr><td>Backtests read this recording<div class="note">Any recording file, also one from another desk.</div></td><td><input data-rec="backtestTape" type="text"></td></tr>
        <tr><td>… with outcomes from this database</td><td><input data-rec="backtestDb" type="text"></td></tr>
      </table>
      <div class="rowg"><button class="btn primary" id="recSave">Save</button><button class="btn" id="recUse">Backtest the file I record to</button></div>
    </section>

    <section id="sec-phone"><h4>Phone link</h4>
      <div class="note">Follow the Desk from your phone, anywhere: wallet cash, today's live trades, and Live on/off. The Desk opens a secure Cloudflare link to a small page on this PC; the link carries a secret, so only someone with the link can use it. Keys, limits and stakes stay on this PC. The link works while the Desk runs and the phone link is on; it changes every time you create it.</div>
      <div class="kvg"><span>Status</span><span id="phStatus">${esc(phoneStatusText(S.phone))}</span></div>
      ${S.phone?.link ? `<label>Your link (open it on the phone and bookmark it)</label><div class="rowg"><input id="phLink" readonly value="${esc(S.phone.link)}"><button class="btn" id="phCopy">Copy</button></div>` : ''}
      <div class="rowg">${S.phone?.status === 'on' || S.phone?.status === 'starting' ? '<button class="btn" id="phStop">Switch phone link off</button>' : '<button class="btn primary" id="phStart">Create phone link</button>'}<button class="btn" id="phRenew" title="Old links stop working">New secret</button></div>
      <div class="note" id="phErr">${esc(S.phone?.error || '')}</div>
    </section>

    <section><h4>Axhorizon account</h4>
      <div class="note">Sign in with your Axhorizon account – the same e-mail and password as on axhorizon.se. A strategy key from Axhorizon unlocks Axhorizon's models; they run like your own models and are never saved on this PC.</div>
      ${ac.email ? `<div class="kvg"><span>Signed in as</span><span class="ok">${esc(ac.email)}</span></div>
      ${ac.keyExpires ? `<div class="kvg"><span>Strategy key valid until</span><span>${esc(new Date(ac.keyExpires * 1000).toISOString().slice(0, 10))}</span></div>` : `
      <label>Strategy key</label><input id="acKey" type="text" autocomplete="off" spellcheck="false" placeholder="AXH-XXXXX-XXXXX-XXXXX-XXXXX">
      <div class="rowg"><button class="btn" id="acUnlock">Unlock</button></div>`}
      ${ac.remembered ? '<div class="kvg"><span>Remembered on this PC</span><span>yes – signs in by itself at start</span></div>' : ''}
      <div class="rowg"><button class="btn" id="acOut">Sign out</button></div>` : `
      <label>E-mail</label><input id="acEmail" type="email" autocomplete="username" placeholder="you@example.com">
      <label>Password</label><input id="acPass" type="password" autocomplete="current-password">
      <label class="chk"><input type="checkbox" id="acRemember" checked> Keep me signed in on this PC (the password is never saved)</label>
      <div class="rowg"><button class="btn" id="acIn">Sign in</button></div>
      <div class="note">No account yet? <a href="https://axhorizon.se/register.php" target="_blank" rel="noopener">Create one at axhorizon.se</a> – then confirm your e-mail and sign in here.</div>`}
      <div class="note" id="acMsg">${esc(ac.message || '')}</div>
    </section>

    <section><h4>Paper money</h4>
      <table class="dt">${li('Round', esc(S.round.name))}${li('Started', tstr(S.round.started))}${li('Start balance per model', usd(S.round.startingBalance))}</table>
      <h5>Balance per model</h5>
      <div class="note">Every model has its own paper bankroll. Setting it by hand is booked as an adjustment; trades and results are not touched.</div>
      <table class="dt">${MODELS().map(m => `<tr><td>${mtag(m.id)}</td><td class="mono">${usd(S.results?.models?.[m.id]?.cash)}</td><td><input id="bal_${m.id}" type="number" min="0" step="1" placeholder="New $"></td><td><button class="btn" data-bal="${m.id}">Set</button></td></tr>`).join('')}</table>
      <h5>Start over</h5>
      <div class="note">Ends the current paper round and starts a new one from zero. Old rounds and their trades are kept.</div>
      <div class="rowg"><input id="dRoundName" placeholder="Name of the new round"><input id="dRoundBal" type="number" min="1" step="1" placeholder="Start balance per model $"><button class="btn" id="dNewRound">Start new round</button></div>
      <h5>Rounds</h5>
      <table class="dt"><tr><th>#</th><th>Name</th><th>Started</th><th>Ended</th><th>Start $</th></tr>${(c?.rounds || []).map(r => `<tr><td>${r.id}</td><td>${esc(r.name)}</td><td>${tstr(r.started_at)}</td><td>${r.ended_at ? tstr(r.ended_at) : '<b class="pos">running</b>'}</td><td>${usd(r.starting_balance)}</td></tr>`).join('')}</table>
    </section>

    <section id="sec-settings"><h4>All settings</h4>
      <div class="note">Everything the desk uses, saved in config.json next to the app. Most changes apply at once; the ones marked (restart) at the next start.</div>
      <table class="dt sets">${setRows}</table>
      <div class="rowg"><button class="btn primary" id="setSave">Save settings</button><button class="btn" id="setDefaults">Fill in defaults</button></div>
    </section>
    <div class="axbanner wide bottom"><img src="brand/logo.svg" alt="Axhorizon"><b>POLYMARKET DESK</b><p>Your models, your rules – paper, backtest and Live.</p></div>
    </div>`;
  for (const m of MODELS()) { const st = L.strategies?.[m.id] || { on: false, stake: 5, maxDailySpend: 100, maxOpenCost: 50, maxDailyLoss: 50 };
    D(`lp_${m.id}_on`).checked = !!st.on; for (const f of ['stake', 'maxDailySpend', 'maxOpenCost', 'maxDailyLoss']) D(`lp_${m.id}_${f}`).value = st[f] ?? ''; }
  D('lpDay').value = L.maxDailySpend; D('lpOpen').value = L.maxOpenCost; D('lpLoss').value = L.maxDailyLoss;
  D('drawerClose').onclick = closeDrawer;
  D('dWalletSave').onclick = async () => { const r = await liveAct('wallet', { wallet: D('dWallet').value }); if (r.ok) toast('Wallet saved'); };
  D('dUnlock').onclick = async () => {
    const key = D('dKey').value, remember = D('dRemember').checked; D('dKey').value = '';
    if (!key) return toast('Paste the key first');
    if (remember && !confirm('Remember the key on this PC?\n\nIt is saved encrypted for your Windows user account and the signer unlocks by itself when the app starts. Live itself stays off until you switch it on.')) return;
    toast('Unlocking…'); const r = await liveAct('unlock', { key, remember }); if (r.ok) toast(remember ? 'Signer unlocked – key remembered on this PC' : 'Signer unlocked');
  };
  D('dLock').onclick = async () => { const r = await liveAct('lock'); if (r.ok) toast('Signer locked'); };
  D('dLimitsSave').onclick = async () => {
    const strategies = Object.fromEntries(MODELS().map(m => [m.id, { on: D(`lp_${m.id}_on`).checked, ...Object.fromEntries(['stake', 'maxDailySpend', 'maxOpenCost', 'maxDailyLoss'].map(f => [f, D(`lp_${m.id}_${f}`).value])) }]));
    const r = await liveAct('limits', { strategies, maxDailySpend: D('lpDay').value, maxOpenCost: D('lpOpen').value, maxDailyLoss: D('lpLoss').value });
    if (r.ok) toast('Live limits saved');
  };
  D('dRefresh').onclick = () => liveAct('refresh');
  const phoneAct = async (a, msg) => { const r = await post('/api/phone/' + a, {}); if (r.error) return toast(r.error); if (msg) toast(msg); await loadState(); buildDrawer();
    if (a === 'start') for (let i = 0; i < 30; i++) { await new Promise(z => setTimeout(z, 1500)); await loadState(); if (S.phone?.status !== 'starting') { buildDrawer(); break; } } };
  if (D('phStart')) D('phStart').onclick = () => phoneAct('start');
  if (D('phStop')) D('phStop').onclick = () => phoneAct('stop', 'Phone link switched off');
  if (D('phRenew')) D('phRenew').onclick = () => confirm('Make a new secret? Links you already opened on a phone stop working.') && phoneAct('renew', 'New secret – copy the new link');
  if (D('phCopy')) D('phCopy').onclick = async () => { try { await navigator.clipboard.writeText(D('phLink').value); toast('Link copied'); } catch { D('phLink').select(); toast('Select the link and copy it'); } };
  if (D('acIn')) D('acIn').onclick = async () => { const r = await post('/api/account/signin', { email: D('acEmail').value, password: D('acPass').value, remember: D('acRemember').checked }); D('acPass').value = ''; if (r.error) { toast(r.error); D('acMsg').textContent = r.error; } else { await loadState(); buildDrawer(); } };
  if (D('acUnlock')) D('acUnlock').onclick = async () => { const r = await post('/api/account/unlock', { key: D('acKey').value }); if (r.error) { toast(r.error); D('acMsg').textContent = r.error; } else { D('acKey').value = ''; await loadState(); buildDrawer(); } };
  if (D('acOut')) D('acOut').onclick = async () => { await post('/api/account/signout', {}); await loadState(); buildDrawer(); };
  for (const b of document.querySelectorAll('[data-bal]')) b.onclick = async () => {
    const id = b.dataset.bal, v = D('bal_' + id).value; if (v === '' || !(Number(v) >= 0)) return toast('Enter a balance in dollars');
    if (!confirm(`Set ${mname(id)}'s paper balance to $${Number(v).toFixed(2)}?`)) return;
    const r = await post('/api/balance', { model: id, balance: Number(v) }); if (r.error) return toast(r.error);
    toast('Balance set'); await loadState(); buildDrawer();
  };
  D('dNewRound').onclick = async () => {
    const bal = D('dRoundBal').value;
    if (!confirm(`End the current paper round and start a new one from zero${bal ? ` with $${Number(bal).toFixed(2)} per model` : ''}? Old trades are kept.`)) return;
    const r = await post('/api/round', { name: D('dRoundName').value, startingBalance: bal === '' ? null : Number(bal) }); if (r.error) return toast(r.error);
    toast('New round started'); await loadState(); buildDrawer();
  };
  D('setSave').onclick = async () => {
    const values = {};
    for (const el of document.querySelectorAll('[data-set]')) { const x = SET.settings.find(y => y.key === el.dataset.set); values[x.key] = x.type === 'bool' ? el.checked : x.type === 'num' ? Number(el.value) : el.value; }
    const r = await post('/api/settings', { values }); if (r.error) return toast(r.error);
    toast(r.restart?.length ? `Saved – restart the app for: ${r.restart.join(', ')}` : 'Settings saved');
  };
  D('setDefaults').onclick = () => { for (const el of document.querySelectorAll('[data-set]')) { const x = SET.settings.find(y => y.key === el.dataset.set), v = getP(SET.defaults, x.key);
    if (x.type === 'bool') el.checked = !!v; else el.value = x.type === 'num' && x.scale ? +(v * x.scale).toFixed(6) : v ?? ''; } toast('Defaults filled in – press Save to keep them'); };
  for (const el of document.querySelectorAll('[data-rec]')) el.value = getP(SET.values, el.dataset.rec) ?? getP(SET.defaults, el.dataset.rec) ?? '';
  const recValues = () => Object.fromEntries([...document.querySelectorAll('[data-rec]')].map(el => [el.dataset.rec, el.type === 'number' ? Number(el.value) : el.value]));
  D('recSave').onclick = async () => { const r = await post('/api/settings', { values: recValues() }); if (r.error) return toast(r.error); toast('Recording settings saved'); };
  D('recUse').onclick = () => { D(document.querySelector('[data-rec=backtestTape]').id = 'recBt').value = D(document.querySelector('[data-rec=tapeFile]').id = 'recTf').value; toast('Backtests will read the file you record to – press Save'); };
  updateDrawer();
  if (focus === 'live') D('sec-live')?.scrollIntoView();
  if (focus === 'rec') D('sec-rec')?.scrollIntoView();
}

function updateDrawer() {
  if (!drawerOpen || !D('dStatus')) return;
  const rc = S.recording || {}, since = rc.started ? Math.round((S.t - rc.started) / 60) : 0;
  const rec = `<div class="recstate ${rc.active ? 'on' : ''}"><i class="dot"></i><div><b>${rc.active ? 'Recording' : 'Not recording'}</b><div class="dim">${rc.active ? `${(S.assets || []).filter(a => a.mode !== 'off').length} coins · ${since} min · ${rc.rows.toLocaleString('en-US')} samples this session` : 'Backtests use what has been recorded so far.'} · ${esc(rc.file || '')}${rc.sizeMB != null ? ` (${rc.sizeMB} MB)` : ''}</div></div>
    <button class="btn ${rc.active ? 'danger' : 'primary'}" id="recBtn">${rc.active ? 'Stop recording' : 'Start recording'}</button></div>`;
  if (D('recRow') && D('recRow').dataset.h !== rec) {
    D('recRow').innerHTML = rec; D('recRow').dataset.h = rec;
    D('recBtn').onclick = async () => {
      if (!rc.active && !(S.assets || []).some(a => a.mode !== 'off') && !confirm('All coins are on Off, so nothing would be recorded yet. Start anyway? (Set coins to Watch to record without trading.)')) return;
      const r = await post('/api/recording', { on: !rc.active }); if (r.error) return toast(r.error); toast(rc.active ? 'Recording stopped' : 'Recording started'); loadState();
    };
  }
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
  const arm = `<div class="armrow ${v.armed ? 'on' : ''}"><div><b>${v.armed ? 'LIVE IS ON' : 'Live is off'}</b><div class="dim">${v.armed ? 'Coins set to Live place real orders for the models ticked below.' : v.unlocked ? 'No real orders are sent.' : 'Unlock the signer first.'}</div></div>
    <button class="btn ${v.armed ? 'danger' : 'primary'}" id="dArmBtn" ${!v.unlocked && !v.armed ? 'disabled' : ''}>${v.armed ? 'Switch Live off' : 'Switch Live on'}</button></div>`;
  if (D('dArm').dataset.h !== arm) {
    D('dArm').innerHTML = arm; D('dArm').dataset.h = arm;
    D('dArmBtn').onclick = async () => { if (!v.armed && !confirm('Switch Live on? You then choose LIVE per coin in the Markets list. No orders are sent until a coin is set to Live.')) return; await liveAct('arm', { on: !v.armed }); };
  }
  const pause = v.paused ? `<div class="warnbox bad"><b>Live paused.</b> ${esc(v.paused.reason)}<br>Check the order and your positions on Polymarket before continuing.<br><button class="btn" id="dResume">I have checked – lift the pause</button></div>` : '';
  if (D('dPause').dataset.h !== pause) {
    D('dPause').innerHTML = pause; D('dPause').dataset.h = pause;
    if (v.paused) D('dResume').onclick = () => confirm('Have you checked on Polymarket that no order is duplicated or missing from the app?') && liveAct('resume');
  }
  const sk = v.savedKey ? '<span class="ok">Key remembered on this PC</span> <button class="btn" id="dForget">Forget key</button>' : '<span class="dim">No key remembered on this PC</span>';
  if (D('dSaved').dataset.h !== sk) {
    D('dSaved').innerHTML = sk; D('dSaved').dataset.h = sk;
    if (v.savedKey) D('dForget').onclick = async () => { if (!confirm('Delete the remembered key from this PC? The signer stays unlocked until you lock it or close the app.')) return; const r = await liveAct('forget'); if (r.ok) toast('Key deleted from this PC'); };
  }
  D('dUse').innerHTML = MODELS().filter(m => v.usageBy?.[m.id]).map(m => { const q = v.usageBy[m.id]; return `${esc(m.name)} today: spent ${usd(q.spentToday)} · open ${usd(q.openCost)} · lost ${usd(q.lossToday)} <span class="dim">(min stake ${usd(v.minStake?.[m.id])})</span>`; }).join('<br>');
  const u = v.usage, L = v.limits;
  D('dUsage').innerHTML = row('Spent today', `${usd(u.spentToday)} of ${usd(L.maxDailySpend)}`) + row('Open', `${usd(u.openCost)} of ${usd(L.maxOpenCost)}`) +
    row('Loss today', `${usd(u.lossToday)} of ${usd(L.maxDailyLoss)}`, u.lossToday >= L.maxDailyLoss ? 'bad' : '');
  D('dSnap').innerHTML = sn
    ? row('Cash (pUSD)', sn.cash == null ? 'unlock to see' : usd(sn.cash)) + row('Position value', usd(sn.position_value)) +
      row('Realised, all time', sgn(sn.realized_pnl), cls(sn.realized_pnl)) + row('Unrealised', sgn(sn.unrealized_pnl), cls(sn.unrealized_pnl)) +
      (sn.errors?.length ? row('Note', esc(sn.errors.join(', ')), 'wait') : '') + row('Updated', tstr(sn.at))
    : row('Status', esc(v.snapErr || 'Set a wallet to see the account'), 'wait');
  D('dPos').innerHTML = (sn?.positions || []).filter(p => p.value > 0).slice(0, 12).map(p => `<tr><td>${esc(p.market)}</td><td>${esc(p.outcome)}</td><td>${(+p.shares).toFixed(2)}</td><td>${usd(p.value)}</td><td class="${cls(p.pnl)}">${sgn(p.pnl)}</td></tr>`).join('');
}

// ---------------------------------------------------------------- rule checks for the selected coin
function matrix() {
  const a = (S.assets || []).find(x => x.asset === sel); if (!a) { $('matrix').innerHTML = ''; return; }
  const on = MODELS().filter(m => m.enabled), full = window.MODEL_FULL || {};
  if (!on.length) { $('matrix').innerHTML = '<div class="dim pad">No model switched on.</div>'; }
  else $('matrix').innerHTML = on.map(m => {
    const p = a.profiles?.[m.id], fm = full[m.id], v = p?.values || {};
    const dec = p?.go ? `<b class="go">BUY ${p.side}</b>` : `<span class="dim" title="${esc(p?.wait)}">${esc(p?.wait || (a.mode === 'paper' ? '–' : 'coin not in Paper'))}</span>`;
    const conds = (fm?.conditions || []).map(c => {
      const x = v[c.signal], ok = x == null ? null : c.op === '>=' ? x >= c.value - 1e-9 : c.op === '<=' ? x <= c.value + 1e-9 : c.op === '>' ? x > c.value : x < c.value;
      const lab = MCAT?.signals?.[c.signal]?.label || c.signal;
      return `<tr><td>${esc(lab)} ${c.op} ${c.value}</td><td class="r mono">${x == null ? '–' : (Math.abs(x) >= 100 ? x.toFixed(0) : x.toFixed(2))}</td><td>${ok == null ? '<span class="na">·</span>' : ok ? '<span class="ok">✓</span>' : '<span class="no">✕</span>'}</td></tr>`;
    }).join('');
    const win = fm ? `<tr><td>Window ${mmss(fm.window.from)}–${mmss(fm.window.to)} left</td><td class="r mono">${mmss(a.remaining)}</td><td>${a.remaining == null ? '' : a.remaining <= fm.window.from && a.remaining >= fm.window.to ? '<span class="ok">✓</span>' : '<span class="no">✕</span>'}</td></tr>` : '';
    return `<div class="mxm"><div class="mxh"><i class="sw" style="background:${m.color}"></i><b>${esc(m.name)}</b><span class="dim">${p?.side ? '· ' + p.side : ''}</span>${p?.mode === 'live' ? '<span class="tag live">LIVE</span>' : ''}<span class="dec">${dec}</span></div><table class="mx mono">${win}${conds}</table></div>`;
  }).join('');
  const row = (l, b, k) => `<div class="bk"><span class="l">${l}</span><span>${b == null ? '–' : b.toFixed(2)}</span><span>${k == null ? '–' : k.toFixed(2)}</span></div>`;
  $('book').innerHTML = `<div class="bk dim"><span></span><span>Bid</span><span>Ask</span></div>` + row('Up', a.bidUp, a.askUp) + row('Down', a.bidDown, a.askDown) +
    `<div class="prob">Market Up <b>${pc(a.midUp)}</b> · Model <b>${pc(a.pUp)}</b><br>Price to beat <b>${px(a.k)}</b> <span class="dim">(${a.kSource || '–'})</span><br>Spot <b>${px(a.cl)}</b>${a.tw != null ? ` · TWAP <b>${px(a.tw)}</b>` : ''}</div>`;
}

// ---------------------------------------------------------------- right column + results
let EV = [], FILLS = [];
function right() {
  $('fills').innerHTML = FILLS.slice(0, 14).map(t => `<div class="it"><span class="t">${hhmm(t.opened_at).slice(0, 5)}</span>
    <span class="m">${mtag(t.profile)}${t.asset.toUpperCase()} ${t.side} @ ${t.avg_price.toFixed(3)}</span>
    <span class="mono ${t.won == null ? 'dim' : cls(t.pnl)}">${t.won == null ? 'open' : sgn(t.pnl)}</span></div>`).join('') || '<div class="it dim"><span></span><span>No fills yet</span></div>';
  const evs = EV.filter(e => !/Order book connection|Chainlink connection/.test(e.message)).slice(0, 40);
  const storm = EV.filter(e => /Order book connection/.test(e.message) && S.t - e.at < 3600).length;
  $('evsum').textContent = storm ? `${storm} order-book drops last hour (folded)` : 'connection noise folded';
  $('events').innerHTML = evs.map(e => `<div class="it ${e.level}"><span class="t">${hhmm(e.at).slice(0, 5)}</span><span class="m">${esc(e.message)}</span><span></span></div>`).join('');
}
function results() {
  const R = S.results?.models || {};
  const line = (label, x) => !x ? '' : `<tr><td>${label}</td><td>${x.trades ?? 0}</td><td>${x.open ?? 0}</td><td>${pc(x.winRate)}</td><td>${pc(x.breakeven)}</td><td>${usd(x.cost)}</td><td class="${cls(x.pnl)}">${sgn(x.pnl ?? 0)}</td><td class="${cls(x.roi)}">${x.roi == null ? '–' : sgn(x.roi * 100, 1) + '%'}</td><td>${x.misses ?? 0}</td><td>${usd(x.cash)}</td></tr>`;
  let h = '<tr><th>Model</th><th>Trades</th><th>Open</th><th>Win</th><th>Break-even</th><th>Staked</th><th>P&amp;L</th><th>ROI</th><th>Missed</th><th>Cash</th></tr>';
  for (const id of Object.keys(R)) h += line(mtag(id), R[id]);
  h += line('<b>All paper</b>', S.results?.all);
  const LR = S.results?.live?.models || {};
  if (Object.keys(LR).length) { h += '<tr class="grp"><td colspan="10">Live (all rounds)</td></tr>'; for (const id of Object.keys(LR)) h += line(mtag(id) + '<span class="tag live">LIVE</span>', LR[id]); h += line('<b>All live</b>', S.results.live.all); }
  $('results').innerHTML = h;
}

// ---------------------------------------------------------------- trades (filterable)
const COINCOL = { btc: '#f7931a', eth: '#8c9eff', sol: '#14f195', xrp: '#9aa5b1', doge: '#c2a633', bnb: '#f3ba2f', hype: '#50e3c2' };
let trAsset = 'all', TR = [], btab = 'trades', trView = store.get('trView') === 'live' ? 'live' : 'paper';
const trStatus = t => t.settled_at == null ? 'open' : t.won ? 'won' : 'lost';
function trChips() {
  $('trChips').innerHTML = [['all', 'All'], ...ASSETS.map(a => [a, a.toUpperCase()])].map(([v, l]) => `<button data-v="${v}" class="${trAsset === v ? 'on' : ''}">${l}</button>`).join('');
  for (const x of $('trView').children) x.classList.toggle('on', x.dataset.v === trView);
  $('trExport').href = '/api/export.csv?mode=' + trView;
}
function trModels() {
  const sel2 = $('trProfile'), want = `<option value="all">All models</option>${MODELS().map(m => `<option value="${m.id}">${esc(m.name)}</option>`).join('')}`;
  if (sel2.dataset.h !== want) { const v = sel2.value; sel2.innerHTML = want; sel2.dataset.h = want; sel2.value = [...sel2.options].some(o => o.value === v) ? v : 'all'; }
}
async function loadTrades() {
  try { TR = ((await get(`/api/trades?mode=${trView}&asset=${trAsset}`)).trades || []).sort((a, b) => b.opened_at - a.opened_at); } catch { TR = []; }
  renderTrades();
}
function renderTrades() {
  const prof = $('trProfile').value, res = $('trStatus').value;
  const list = TR.filter(t => (prof === 'all' || t.profile === prof) && (res === 'all' || trStatus(t) === res));
  const settled = list.filter(t => t.settled_at != null), won = settled.filter(t => t.won).length, pnl = settled.reduce((a, t) => a + (t.pnl || 0), 0);
  $('trCount').innerHTML = `${list.length}` + (settled.length ? ` · ${Math.round(won / settled.length * 100)}% · <span class="${cls(pnl)}">${sgn(pnl)}</span>` : '');
  const when = t => new Date(t.opened_at * 1000).toLocaleString('sv-SE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  $('trTable').innerHTML = `<thead><tr><th class="l">Bought</th><th class="l">Coin</th><th class="l">Model</th><th class="l">Market</th><th>Side</th><th>Left</th><th>Signal ask</th><th>Avg</th><th>Shares</th><th>Stake</th><th>Model %</th><th>Market %</th><th>Edge</th><th>Status</th><th>P&amp;L</th></tr></thead><tbody>` +
    (list.map(t => `<tr><td class="l">${when(t)}</td>
      <td class="l"><b style="color:${COINCOL[t.asset] || '#ccc'}">${t.asset.toUpperCase()}</b></td>
      <td class="l">${mtag(t.profile)}${t.mode === 'live' ? '<span class="tag live">LIVE</span>' : ''}</td>
      <td class="l dim" title="${esc(t.question)}">${hhmm(t.expiry - 300).slice(0, 5)}–${hhmm(t.expiry).slice(0, 5)}</td><td>${t.side}</td><td>${t.remaining == null ? '–' : mmss(t.remaining)}</td>
      <td>${t.decision_ask?.toFixed(2) ?? '–'}</td><td>${t.avg_price?.toFixed(3) ?? '–'}</td><td>${t.shares?.toFixed(2) ?? '–'}</td><td>${usd(t.cost)}</td>
      <td>${pc(t.p_model)}</td><td>${pc(t.p_market)}</td><td class="${cls(t.edge)}">${t.edge == null ? '–' : sgn(t.edge * 100, 1) + '%'}</td>
      <td>${trStatus(t) === 'open' ? '<span class="dim">Open</span>' : t.won ? '<b class="pos">Won</b>' : '<b class="neg">Lost</b>'}</td>
      <td class="${cls(t.pnl)}">${t.pnl == null ? '–' : sgn(t.pnl)}</td></tr>`).join('')
      || '<tr><td class="l dim" colspan="15">No trades match the filters.</td></tr>') + '</tbody>';
}
$('trChips').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { trAsset = b.dataset.v; trChips(); loadTrades(); } });
$('trView').addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (!b) return; trView = b.dataset.v; store.set('trView', trView); trChips(); loadTrades(); });
$('trProfile').addEventListener('change', renderTrades); $('trStatus').addEventListener('change', renderTrades);
document.querySelector('.tabbar').addEventListener('click', e => { const b = e.target.closest('[data-tab]'); if (!b) return;
  const f = document.querySelector('footer.results'); if (b.dataset.tab === btab && !f.classList.contains('collapsed')) { f.classList.add('collapsed'); requestAnimationFrame(drawChart); return; }
  f.classList.remove('collapsed'); requestAnimationFrame(drawChart); btab = b.dataset.tab;
  for (const x of document.querySelectorAll('.tb')) x.classList.toggle('on', x === b);
  $('tab-trades').hidden = btab !== 'trades'; $('tab-results').hidden = btab !== 'results'; $('trFilters').hidden = btab !== 'trades'; $('resnote').hidden = btab !== 'results'; });
trChips();

// ---------------------------------------------------------------- chart (TWAP, spot, price to beat, Up % pane)
function legend() {
  $('legend').innerHTML = '<i class="lg tw"></i>TWAP 60 s (settles) <i class="lg sp"></i>Chainlink spot <i class="lg ptb"></i>Price to beat <i class="lg up"></i>Market Up % <i class="lg mdl"></i>Desk model Up %' +
    ' <span style="margin-left:auto">shaded: your models\' windows</span>';
}
legend();
const cv = $('chart'), g = cv.getContext('2d');
function drawChart() {
  const r = cv.getBoundingClientRect(), dpr = devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr) || cv.height !== Math.round(r.height * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, r.width, r.height);
  const d = CH; if (!d || d.error || !d.price) return;
  const W = r.width, H = r.height, padR = 78, padL = 10, top = 10, h1 = (H - 34) * 0.72, gap = 14, h2 = (H - 34) - h1 - gap, top2 = top + h1 + gap;
  const x = t => padL + (t - d.from) / (d.to - d.from) * (W - padL - padR);
  const vals = [...d.price.map(p => p[1]), ...(d.spot || []).map(p => p[1])]; if (d.k) vals.push(d.k);
  if (!vals.length) return;
  let lo = Math.min(...vals), hi = Math.max(...vals); const pad = (hi - lo) * 0.12 || hi * 1e-4; lo -= pad; hi += pad;
  const y = v => top + (1 - (v - lo) / (hi - lo)) * h1, y2 = v => top2 + (1 - v) * h2;
  g.font = '10px "JetBrains Mono", Consolas, monospace'; g.textAlign = 'left'; g.textBaseline = 'middle';
  for (const [id, w] of Object.entries(d.windows || {})) { g.fillStyle = mcol(id) + '14'; g.fillRect(x(d.expiry - w[0]), top, x(d.expiry - w[1]) - x(d.expiry - w[0]), h1); }
  for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4, yy = y(v); g.strokeStyle = '#1a212b'; g.lineWidth = 1; g.beginPath(); g.moveTo(padL, yy); g.lineTo(W - padR, yy); g.stroke(); g.fillStyle = '#566173'; g.fillText(px(v), W - padR + 6, yy); }
  for (let t = Math.ceil(d.from / 60) * 60; t <= d.to; t += 60) { g.strokeStyle = '#1a212b'; g.beginPath(); g.moveTo(x(t), top); g.lineTo(x(t), top2 + h2); g.stroke(); g.fillStyle = '#566173'; g.textAlign = 'center'; g.fillText(hhmm(t).slice(0, 5), x(t), H - 9); g.textAlign = 'left'; }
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
  if (hover != null && hover > padL && hover < W - padR) {
    const t = d.from + (hover - padL) / (W - padL - padR) * (d.to - d.from);
    g.strokeStyle = '#4b5563'; g.beginPath(); g.moveTo(hover, top); g.lineTo(hover, top2 + h2); g.stroke();
    const near = arr => arr.reduce((b, p) => Math.abs(p[0] - t) < Math.abs(b[0] - t) ? p : b, arr[0] || [0, null]);
    const tw = near(d.price), sp = near(d.spot || []), pb = near(d.prob || []);
    const bps = d.k && tw[1] && tw[0] >= d.start ? (tw[1] / d.k - 1) * 1e4 : null;
    const tip = $('tip'); tip.style.display = 'block';
    tip.innerHTML = `${hhmm(tw[0])}<br>TWAP ${px(tw[1])}${bps == null ? '' : ` <span class="${cls(bps)}">${sgn(bps, 1)} bps</span>`}<br><span class="dim">spot ${px(sp[1])}</span><br>Up ${pc(pb[1])} <span class="dim">model ${pc(pb[2])}</span>`;
    tip.style.left = Math.min(hover + 12, W - 170) + 'px'; tip.style.top = '14px';
  } else $('tip').style.display = 'none';
}
cv.addEventListener('mousemove', e => { hover = e.offsetX; drawChart(); });
cv.addEventListener('mouseleave', () => { hover = null; drawChart(); });
addEventListener('resize', drawChart);

function chartTitle() {
  const a = (S?.assets || []).find(x => x.asset === sel), d = CH;
  if (!a || !d || !d.price) { $('chartTitle').textContent = sel.toUpperCase(); return; }
  const last = d.price[d.price.length - 1]?.[1], bps = d.k && last ? (last / d.k - 1) * 1e4 : null;
  $('chartTitle').innerHTML = `${sel.toUpperCase()} <span class="dim mono">${hhmm(d.start).slice(0, 5)}–${hhmm(d.expiry).slice(0, 5)}</span> · PTB <span class="mono">${px(d.k)}</span> · now <span class="mono">${px(last)}</span> <span class="mono ${cls(bps)}">${bps == null ? '' : sgn(bps, 1) + ' bps'}</span> · <span class="mono">${mmss(a.remaining)}</span> left · last PTB <span class="mono dim">${px(d.lastK)}</span>`;
}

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
function render() { if (!S) return; topBar(); modelStrip(); watchlist(); matrix(); right(); results(); chartTitle(); trModels(); updateDrawer(); window.modelsTick?.(); }
async function loadState() {
  try {
    S = await get('/api/state'); clockBase = performance.now();
    if ((BOOT && S.boot !== BOOT) || (UI && S.ui && S.ui !== UI)) { location.reload(); return; }
    BOOT = S.boot; UI = S.ui; render();
  } catch {}
}
async function loadChart() { try { CH = await get(`/api/chart?asset=${sel}&range=round`); chartTitle(); drawChart(); } catch {} }
async function loadFills() { try { FILLS = ((await get('/api/trades')).trades || []).sort((a, b) => b.opened_at - a.opened_at); } catch {} if (S) right(); }
async function loadCatalog() {
  try { MCAT = await get('/api/models'); window.MODEL_FULL = Object.fromEntries(MCAT.models.map(m => [m.id, m])); } catch {}
}
async function loadSlow() {
  try { EV = await get('/api/events?limit=300'); } catch {}
  await loadCatalog(); loadFills(); loadTrades(); render();
}
loadSlow(); loadState(); loadChart();
setInterval(loadState, 1000); setInterval(loadChart, 1000); setInterval(loadSlow, 5000);
window.__termOk = true;
