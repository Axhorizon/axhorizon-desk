// Desk updates from the GitHub releases. The Desk checks for a newer release, and when the user presses Update it
// downloads the installer, checks its SHA-256 against the one GitHub publishes for the file, switches Live off and
// hands over to a small helper outside the Desk: it waits for the Desk to close, installs silently over the same
// folder and starts the Desk again. It never installs on its own. Settings, recordings, models, results and logs live
// in the user's folder (%APPDATA%\Axhorizon Desk); the installer only replaces the program files.
import { createWriteStream, mkdirSync, existsSync, statSync, unlinkSync, renameSync, writeFileSync, readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve, basename } from 'node:path';
import { spawn } from 'node:child_process';
import { errText } from './util.mjs';

const FEED = 'https://api.github.com/repos/Axhorizon/axhorizon-desk/releases/latest';
const ASSET = /^Axhorizon-Desk-Setup-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/;

/** Semver compare (major.minor.patch, a pre-release such as 1.2.0-test.1 is older than 1.2.0). */
export function cmpVersion(a, b) {
  const p = v => { const [core, pre] = String(v).replace(/^v/, '').split('-', 2); return { n: core.split('.').map(x => parseInt(x, 10) || 0), pre: pre ?? null }; };
  const x = p(a), y = p(b);
  for (let i = 0; i < 3; i++) if ((x.n[i] || 0) !== (y.n[i] || 0)) return (x.n[i] || 0) > (y.n[i] || 0) ? 1 : -1;
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  const xs = x.pre.split('.'), ys = y.pre.split('.');
  for (let i = 0; i < Math.max(xs.length, ys.length); i++) {
    if (xs[i] === undefined) return -1; if (ys[i] === undefined) return 1;
    const xn = /^\d+$/.test(xs[i]), yn = /^\d+$/.test(ys[i]);
    if (xn && yn && +xs[i] !== +ys[i]) return +xs[i] > +ys[i] ? 1 : -1;
    if (xn !== yn) return xn ? -1 : 1;
    if (xs[i] !== ys[i]) return xs[i] > ys[i] ? 1 : -1;
  }
  return 0;
}

/** Picks the installer and its SHA-256 out of a GitHub release (asset digest, or the "SHA-256:" line in the notes). */
export function parseRelease(rel) {
  const asset = (rel.assets || []).find(a => ASSET.test(a.name));
  if (!asset) return null;
  const version = asset.name.match(ASSET)[1];
  const fromDigest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '')?.[1];
  const fromNotes = /SHA-256:\s*`?([0-9a-f]{64})`?/i.exec(rel.body || '')?.[1];
  if (fromDigest && fromNotes && fromDigest.toLowerCase() !== fromNotes.toLowerCase()) throw new Error('The release lists two different checksums – not installing it');
  const sha256 = (fromDigest || fromNotes || '').toLowerCase();
  return { version, tag: rel.tag_name, name: asset.name, url: asset.browser_download_url, size: asset.size, sha256: sha256 || null,
    page: rel.html_url, notes: String(rel.body || '').replace(/\r/g, '').slice(0, 4000), published: rel.published_at };
}

export class Updater {
  /** version: running version; root: app folder (…\resources\app when installed); home: user folder; onInstall(): switch Live off etc. */
  constructor({ version, root, home, feed, log, beforeInstall, canStart }) {
    Object.assign(this, { version, root, home, feed: feed || FEED, log, beforeInstall, canStart });
    this.dir = join(home, 'data', 'updates');
    this.st = { state: 'idle', latest: null, error: null, checkedAt: null, progress: null };
    // Installed copy: …\<install dir>\resources\app → the Desk's exe sits in the install dir.
    const inst = resolve(root, '..', '..');
    this.installDir = basename(resolve(root, '..')).toLowerCase() === 'resources' && existsSync(join(inst, 'Axhorizon Desk.exe')) ? inst : null;
    this.appExe = this.installDir ? join(this.installDir, 'Axhorizon Desk.exe') : null;
  }
  view() {
    const L = this.st.latest, available = !!(L && cmpVersion(L.version, this.version) > 0);
    return { current: this.version, latest: L?.version ?? null, available, page: L?.page ?? null, notes: available ? L.notes : null, size: L?.size ?? null,
      state: this.st.state, progress: this.st.progress, error: this.st.error, checkedAt: this.st.checkedAt, canInstall: !!this.appExe };
  }
  start() {
    setTimeout(() => this.check().catch(() => {}), 60_000);
    this.timer = setInterval(() => this.check().catch(() => {}), 6 * 3600_000);
  }
  async check() {
    if (this.st.state === 'downloading' || this.st.state === 'installing') return this.view();
    try {
      const r = await fetch(this.feed, { headers: { 'User-Agent': `Axhorizon-Desk/${this.version}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
      if (r.status === 404) { this.st.latest = null; this.st.checkedAt = Date.now() / 1000; return this.view(); }
      if (!r.ok) throw new Error(`GitHub answered ${r.status}`);
      const rel = parseRelease(await r.json());
      const was = this.st.latest?.version;
      this.st.latest = rel; this.st.checkedAt = Date.now() / 1000; this.st.error = null;
      if (this.st.state === 'ready' && rel?.version !== this.ready?.version) this.st.state = 'idle';
      if (rel && cmpVersion(rel.version, this.version) > 0 && was !== rel.version) this.log('info', 'system', null, `Update available: Axhorizon Desk ${rel.version} (you have ${this.version}) – Settings → Updates.`);
    } catch (e) { this.st.error = 'Could not check for updates: ' + errText(e); this.st.checkedAt = Date.now() / 1000; }
    return this.view();
  }
  async download() {
    const L = this.st.latest;
    if (!L || cmpVersion(L.version, this.version) <= 0) throw new Error('No newer version to download');
    if (!L.sha256) throw new Error('The release has no SHA-256 checksum – not downloading it');
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, L.name);
    if (this.ready?.file === file && existsSync(file)) { this.st.state = 'ready'; return file; }
    for (const f of readdirSync(this.dir)) if (f !== L.name) try { unlinkSync(join(this.dir, f)); } catch {}   // old installers
    this.st.state = 'downloading'; this.st.progress = 0; this.st.error = null;
    const part = file + '.part', hash = createHash('sha256');
    try {
      const r = await fetch(L.url, { headers: { 'User-Agent': `Axhorizon-Desk/${this.version}` }, redirect: 'follow', signal: AbortSignal.timeout(30 * 60_000) });
      if (!r.ok || !r.body) throw new Error(`download answered ${r.status}`);
      const total = Number(r.headers.get('content-length')) || L.size || 0;
      const out = createWriteStream(part);
      let got = 0;
      for await (const chunk of r.body) {
        hash.update(chunk); got += chunk.length; this.st.progress = total ? got / total : null;
        if (!out.write(chunk)) await new Promise(z => out.once('drain', z));
      }
      await new Promise((z, f) => out.end(err => err ? f(err) : z()));
      const sum = hash.digest('hex');
      if (sum !== L.sha256) { try { unlinkSync(part); } catch {} throw new Error('The downloaded file does not match the published SHA-256 – it was deleted'); }
      if (L.size && statSync(part).size !== L.size) { try { unlinkSync(part); } catch {} throw new Error('The downloaded file has the wrong size – it was deleted'); }
      renameSync(part, file);
      this.ready = { version: L.version, file }; this.st.state = 'ready'; this.st.progress = 1;
      this.log('info', 'system', null, `Update ${L.version} downloaded and checked (SHA-256 ok).`);
      return file;
    } catch (e) { try { unlinkSync(part); } catch {} this.st.state = 'idle'; this.st.progress = null; this.st.error = errText(e); throw e; }
  }
  /** One click: download if needed, check, switch Live off, install over this copy and start again. */
  async update() {
    if (!this.appExe) throw new Error('This copy runs from source – install updates with the installer');
    if (this.st.state === 'downloading' || this.st.state === 'installing') return this.view();
    const why = this.canStart?.(); if (why) { this.st.error = why; throw new Error(why); }
    this.st.error = null;
    const file = await this.download();
    const why2 = this.canStart?.(); if (why2) { this.st.error = why2; throw new Error(why2); }
    this.st.state = 'installing';
    this.beforeInstall?.(this.ready.version);
    const helper = join(this.dir, 'install-update.ps1'), logf = join(this.dir, 'install-update.log');
    const q = s => "'" + String(s).replace(/'/g, "''") + "'";
    writeFileSync(helper, [
      '# Written by Axhorizon Desk: waits for the Desk to close, installs the update silently over the same folder, starts it again.',
      `$dir = ${q(this.installDir)}; $setup = ${q(file)}; $exe = ${q(this.appExe)}; $log = ${q(logf)}`,
      '"$(Get-Date -Format s) update: waiting for the Desk to close" | Out-File $log -Encoding utf8',
      'Start-Sleep -Seconds 3',
      '$mine = { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($dir + "\\", [StringComparison]::OrdinalIgnoreCase) } }',
      '& $mine | Stop-Process -Force -ErrorAction SilentlyContinue',
      '$until = (Get-Date).AddSeconds(15); while ((& $mine) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 500 }',
      'Start-Sleep -Seconds 2',
      '$p = Start-Process -FilePath $setup -ArgumentList "/S", "/D=$dir" -Wait -PassThru',
      '"$(Get-Date -Format s) installer exit $($p.ExitCode)" | Out-File $log -Append -Encoding utf8',
      'Start-Process explorer.exe -ArgumentList (\'"\' + $exe + \'"\')',
      '"$(Get-Date -Format s) Desk started again" | Out-File $log -Append -Encoding utf8',
    ].join('\r\n'));
    // Started through WMI so the helper is not part of the Desk's process tree and survives the Desk closing.
    const cmd = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${helper}"`;
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
      `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${q(cmd)} }; exit [int]$r.ReturnValue`], { windowsHide: true });
    const code = await new Promise(z => { ps.on('exit', z); ps.on('error', () => z(-1)); });
    if (code !== 0) { this.st.state = 'ready'; this.st.error = `Could not start the installer helper (${code})`; throw new Error(this.st.error); }
    this.log('warn', 'system', null, `Installing update ${this.ready.version} – the Desk closes and starts again in about a minute. Switch Live on again afterwards.`);
    return this.view();
  }
}

/** The version in the app's package.json. */
export const appVersion = root => { try { return JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version; } catch { return '0.0.0'; } };
