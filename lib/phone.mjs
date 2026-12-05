// Phone link: a small page the user opens on the phone, through a Cloudflare quick tunnel that the Desk starts
// on request (lib/tunnel.mjs). The page shows status, wallet cash and today's live trades, and can switch Live on
// or off. Every call needs the secret token that is part of the link (#token); keys, limits and stakes stay on the
// PC. The page server listens on this PC only (127.0.0.1); the tunnel is the only way in from outside.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { errText } from './util.mjs';

export function phoneToken(dataDir, renew = false) {
  const f = join(dataDir, 'phone-token.txt');
  if (!renew && existsSync(f)) { const t = readFileSync(f, 'utf8').trim(); if (t.length >= 24) return t; }
  const t = randomBytes(24).toString('base64url');
  writeFileSync(f, t + '\n');
  return t;
}

export function tokenOk(given, token) {
  const a = Buffer.from(String(given || '')), b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Through the tunnel every request comes from this PC; the visitor's own address is in CF-Connecting-IP.
const visitorIp = (sock, headers = {}) => String(headers['cf-connecting-ip'] || '').trim().slice(0, 64) || sock;

/** Phone status: what is live, why it is paused, wallet cash, today's live trades. */
export function phoneState({ live, five, assets, store, models, statusOf = () => null, liveTotals = () => ({}) }) {
  const v = live.view(), day = Math.floor(Date.now() / 86400000) * 86400;
  const name = id => models.name(id);
  const trades = store.q("SELECT asset, profile, side, cost, pnl, won, opened_at, settled_at FROM trades WHERE mode='live' AND opened_at >= ? ORDER BY opened_at DESC", day);
  const settled = trades.filter(t => t.settled_at != null);
  return {
    armed: v.armed, unlocked: v.unlocked, paused: v.paused, pending: v.pending,
    // Each Live model as in the Desk's top strip: status (Active / Resting (why) / Stop-loss hit), all-time live P&L and trades.
    strategies: (() => { const T = liveTotals() || {}; return live.liveProfiles().map(p => { const m = models.get?.(p), x = T[p] || {};
      return { id: p, name: name(p), color: m?.color || null, stake: live.stakeFor(p), status: m ? statusOf(m) : null, pnl: x.pnl ?? 0, trades: x.trades || 0 }; }); })(),
    // dir: where the settling price (TWAP, else spot) stands against the price to beat in the running round (+1 up, -1 down).
    coins: assets.map(a => { const d = five.st[a].live || {}, pr = d.tw ?? d.cl; return { asset: a, live: five.st[a].mode === 'live', start: five.st[a].spec?.start ?? null, dir: d.k && pr ? Math.sign(pr - d.k) : null }; }),
    cash: v.snapshot?.cash ?? null, positions: v.snapshot?.position_value ?? null,
    today: { trades: trades.length, open: trades.length - settled.length, wins: settled.filter(t => t.won).length,
      losses: settled.filter(t => !t.won).length, pnl: settled.reduce((s, t) => s + (t.pnl || 0), 0) },
    recent: trades.slice(0, 30).map(t => ({ asset: t.asset, name: name(t.profile), side: t.side, cost: t.cost, pnl: t.pnl, won: t.won, at: t.opened_at })),
  };
}

/** Switch Live on: optionally lift the pause, arm, put every coin in Live (models not ticked for Live keep paper). */
export function phoneStart({ live, five, assets, log, models }, { liftPause = false, ip = '' } = {}) {
  if (live.paused && !liftPause) { const e = new Error('Live is paused: ' + live.paused.reason); e.code = 409; throw e; }
  if (!live.unlocked) throw new Error('The signer is locked – unlock it on the PC');
  if (!live.liveProfiles().length) throw new Error('No model is ticked for Live – tick one on the PC');
  if (live.paused) live.resume();
  live.arm(true);
  for (const a of assets) five.setMode(a, 'live');
  log('warn', 'system', null, `Live switched on from the phone (${ip}): ${live.liveProfiles().map(p => models.name(p)).join(' + ')} on ${assets.length} coins, the rest paper.`);
}

export function startPhone({ root, home, port, live, five, assets, store, models, log, stopLive, statusOf, liveTotals }) {
  let token = phoneToken(join(home, 'data'));
  const page = () => readFileSync(join(root, 'public', 'phone.html'));
  const fails = new Map(); // ip -> { n, until }
  const send = (res, code, body, type = 'application/json; charset=utf-8') => {
    res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const server = createServer(async (req, res) => {
    const ip = visitorIp(String(req.socket.remoteAddress || '').replace(/^::ffff:/, ''), req.headers);
    const p = new URL(req.url, 'http://x').pathname;
    try {
      if (req.method === 'GET' && (p === '/' || p === '/m')) return send(res, 200, page(), 'text/html; charset=utf-8');
      if (!p.startsWith('/m/api/')) return send(res, 404, { error: 'Not found' });
      const f = fails.get(ip);
      if (f && f.until > Date.now()) return send(res, 429, { error: 'Too many wrong links – wait 15 minutes' });
      if (!tokenOk(req.headers['x-desk-token'], token)) {
        const n = (f?.n || 0) + 1; fails.set(ip, { n, until: n >= 10 ? Date.now() + 15 * 60000 : 0 });
        if (n === 10) log('warn', 'system', null, `Phone link: 10 wrong links from ${ip}, blocked for 15 minutes.`);
        return send(res, 401, { error: 'Wrong or old link – create a new phone link on the PC' });
      }
      fails.delete(ip);
      const ctx = { live, five, assets, store, log, models, statusOf, liveTotals };
      if (req.method === 'GET' && p === '/m/api/state') return send(res, 200, phoneState(ctx));
      if (req.method !== 'POST') return send(res, 405, { error: 'Not allowed' });
      const b = await new Promise(r => { let s = ''; req.on('data', c => { s += c; if (s.length > 2000) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });
      if (p === '/m/api/start') { phoneStart(ctx, { liftPause: b.liftPause === true, ip }); return send(res, 200, phoneState(ctx)); }
      if (p === '/m/api/stop') { live.arm(false); stopLive(`Live switched off from the phone (${ip})`); return send(res, 200, phoneState(ctx)); }
      return send(res, 404, { error: 'Not found' });
    } catch (e) { send(res, e.code === 409 ? 409 : 400, { error: errText(e) }); }
  });
  server.on('error', e => log('warn', 'system', null, `Phone page could not start on port ${port}: ${errText(e)}`));
  server.listen(port, '127.0.0.1');
  return {
    port,
    token: () => token,
    renew() { token = phoneToken(join(home, 'data'), true); log('info', 'system', null, 'Phone link: new secret – old links no longer work.'); return token; },
  };
}
