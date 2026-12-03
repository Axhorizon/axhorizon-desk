// Axhorizon phone link: keeps this Desk reachable at a fixed address, https://m.axhorizon.se/<id>/m#<phone secret>.
// The Desk asks the Axhorizon relay for the phone page's requests (outbound HTTPS only – nothing is opened on this PC)
// and answers them from its own phone page on 127.0.0.1. The relay only passes requests on: the phone secret is checked
// here, by lib/phone.mjs, on every call. Needs a signed-in Axhorizon account (the site signs a ticket for the relay);
// without one, or while the relay cannot be reached, server.mjs falls back to a Cloudflare quick tunnel.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { errText, sleep } from './util.mjs';

const PATH_OK = /^\/m(\/api\/[a-z]+)?$/;

export class Relay {
  constructor({ phonePort, dataDir, log, getTicket }) {
    Object.assign(this, { phonePort, dataDir, log, getTicket });
    this.on = false; this.status = 'off'; this.url = null; this.error = null; this.since = null; this.t = null; this.ctrl = null;
  }
  // One id per Desk install; together with the account it gives the fixed link.
  deskId() {
    const f = join(this.dataDir, 'relay-desk.txt');
    let id = existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
    if (!/^[a-f0-9]{32}$/.test(id)) { id = randomBytes(16).toString('hex'); writeFileSync(f, id); }
    return id;
  }
  view() { return { status: this.status, url: this.url, error: this.error, since: this.since }; }
  start() { if (this.on) return; this.on = true; this.status = 'starting'; this.error = null; this.loop(); }
  stop() {
    this.on = false; this.ctrl?.abort();
    if (this.status === 'on') this.log('info', 'system', null, 'Axhorizon phone link is off.');
    this.status = 'off'; this.error = null; this.since = null;
  }
  // The account changed (sign-out, another account): the next poll asks for a new ticket.
  reset() { this.t = null; this.url = null; }

  async loop() {
    let fails = 0;
    while (this.on) {
      try {
        if (!this.t || this.t.exp - Date.now() / 1000 < 6 * 3600) this.t = await this.getTicket(this.deskId());
        this.ctrl = new AbortController();
        const r = await fetch(this.t.base + '/_relay/poll', { method: 'POST', headers: { Authorization: 'Ticket ' + this.t.ticket },
          signal: AbortSignal.any([this.ctrl.signal, AbortSignal.timeout(40000)]) });
        if (r.status === 401) { this.t = null; throw new Error('the relay did not accept the ticket'); }
        if (!r.ok) throw new Error(`the relay answered ${r.status}`);
        const j = await r.json();
        if (!this.on) break;
        if (this.status !== 'on') {
          this.status = 'on'; this.error = null; this.since = Date.now() / 1000; this.url = `${this.t.base}/${this.t.rid}`;
          this.log('info', 'system', null, 'Axhorizon phone link is on.');
        }
        fails = 0;
        for (const q of j.reqs || []) this.answer(q);
      } catch (e) {
        if (!this.on) break;
        fails++;
        if (this.status === 'on') this.log('warn', 'system', null, 'Axhorizon phone link lost its connection: ' + errText(e));
        this.status = 'error'; this.error = errText(e);
        await sleep(Math.min(30000, 1500 * fails));
      }
    }
  }

  // One request from the phone: ask the phone page on this PC and send the answer back through the relay.
  async answer(q) {
    let status = 502, type = 'application/json; charset=utf-8', body = Buffer.from('{"error":"The Desk could not answer."}');
    try {
      if (!PATH_OK.test(String(q.path)) || !['GET', 'POST'].includes(q.method)) { status = 404; body = Buffer.from('{"error":"Not found"}'); }
      else {
        const r = await fetch(`http://127.0.0.1:${this.phonePort}${q.path}`, {
          method: q.method, signal: AbortSignal.timeout(15000),
          headers: { 'X-Desk-Token': String(q.token || ''), 'Content-Type': String(q.type || 'application/json'), 'Cf-Connecting-Ip': String(q.ip || 'relay') },
          body: q.method === 'POST' ? Buffer.from(String(q.body || ''), 'base64') : undefined });
        status = r.status; type = r.headers.get('content-type') || type; body = Buffer.from(await r.arrayBuffer());
      }
    } catch {}
    try {
      await fetch(this.t.base + '/_relay/reply', { method: 'POST', signal: AbortSignal.timeout(15000),
        headers: { Authorization: 'Ticket ' + this.t.ticket, 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: q.id, status, type, body: body.toString('base64') }) });
    } catch {}
  }
}
