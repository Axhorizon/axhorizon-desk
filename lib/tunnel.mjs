// Cloudflare quick tunnel to the phone page, started and stopped from Live → Live control → Phone link.
// Uses cloudflared (shipped with the installed Desk; AXH_CLOUDFLARED points to it). A quick tunnel needs no
// Cloudflare account; its address (https://….trycloudflare.com) is new every time it starts.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { errText } from './util.mjs';

export class Tunnel {
  constructor({ port, log, exe = process.env.AXH_CLOUDFLARED || 'cloudflared' }) {
    Object.assign(this, { port, log, exe });
    this.proc = null; this.url = null; this.status = 'off'; this.error = null; this.started = null;
  }
  view() { return { status: this.status, url: this.url, error: this.error, started: this.started, available: this.available() }; }
  available() { return this.exe === 'cloudflared' || existsSync(this.exe); }
  start() {
    if (this.proc) return this.view();
    this.status = 'starting'; this.url = null; this.error = null; this.started = Date.now() / 1000;
    let p;
    try {
      p = spawn(this.exe, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${this.port}`], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { this.status = 'error'; this.error = errText(e); return this.view(); }
    this.proc = p;
    const scan = d => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m && !this.url) { this.url = m[0]; this.status = 'on'; this.log('info', 'system', null, 'Phone link is on (Cloudflare quick tunnel).'); }
    };
    p.stdout.on('data', scan); p.stderr.on('data', scan);
    p.on('error', e => { this.status = 'error'; this.error = e.code === 'ENOENT' ? 'cloudflared was not found' : errText(e); this.proc = null; });
    p.on('exit', code => {
      const was = this.status; this.proc = null; this.url = null;
      if (was !== 'off') { this.status = 'error'; this.error = `The tunnel stopped (code ${code}). Create a new link.`; this.log('warn', 'system', null, 'Phone link stopped: ' + this.error); }
    });
    setTimeout(() => { if (this.status === 'starting') { this.stop(); this.status = 'error'; this.error = 'Cloudflare did not answer – check the internet connection and try again.'; } }, 45000).unref();
    return this.view();
  }
  stop() {
    const p = this.proc; this.status = 'off'; this.url = null; this.proc = null;
    if (p) { try { p.kill(); } catch {} this.log('info', 'system', null, 'Phone link switched off.'); }
    return this.view();
  }
}
