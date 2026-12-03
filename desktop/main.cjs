// Axhorizon Polymarket Desk – desktop shell. Starts the trading engine (Node 24) as a
// background process, shows the desk in its own window and keeps running in the
// system tray when the window is closed, so the bots keep trading.
const { app, BrowserWindow, Tray, Menu, nativeImage, dialog, Notification, shell } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');

const ROOT = path.resolve(__dirname, '..');
// Installed (packaged): the engine runs on the Node.js and the signer on the Python that ship with the Desk, and
// settings, recordings and results go to the user's own folder (%APPDATA%\Axhorizon Desk). From source: system
// Node/Python and the app folder.
const PACKED = app.isPackaged;
const HOME = PACKED ? app.getPath('userData') : ROOT;
const NODE = PACKED ? path.join(process.resourcesPath, 'runtime', 'node.exe') : 'node';
const PYTHON = PACKED ? path.join(process.resourcesPath, 'python', 'python.exe') : null;
const CLOUDFLARED = PACKED ? path.join(process.resourcesPath, 'cloudflared', 'cloudflared.exe') : null;
// The port comes from the user's settings (Settings → Local port), 8810 by default.
const PORT = (() => { try { return JSON.parse(fs.readFileSync(path.join(HOME, 'config.json'), 'utf8')).port || 8810; } catch { return 8810; } })();
const URL = `http://127.0.0.1:${PORT}/`;
const ICON = path.join(__dirname, 'icon.png');

let win = null, tray = null, engine = null, quitting = false, notifiedTray = false, restarts = 0;

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => showWindow());
app.setAppUserModelId('AxhorizonDesk');

function ping() {
  return new Promise(resolve => {
    const req = http.get(URL + 'api/config', { timeout: 1500 }, res => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false)); req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}
const wait = ms => new Promise(r => setTimeout(r, ms));

function startEngine() {
  const logFile = fs.createWriteStream(path.join(HOME, 'data', 'engine.log'), { flags: 'a' });
  const env = { ...process.env, AXH_HOME: HOME, ...(PYTHON ? { AXH_PYTHON: PYTHON } : {}), ...(CLOUDFLARED ? { AXH_CLOUDFLARED: CLOUDFLARED } : {}) };
  engine = spawn(NODE, [path.join(ROOT, 'server.mjs')], { cwd: ROOT, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  engine.stdout.pipe(logFile); engine.stderr.pipe(logFile);
  engine.on('error', err => {
    dialog.showErrorBox('Axhorizon Polymarket Desk', `Could not start the engine.\n\n${PACKED ? 'Reinstall Axhorizon Desk.' : 'Node.js 24 or later must be installed and on PATH.'}\n\n${err.message}`);
    quitting = true; app.quit();
  });
  engine.on('exit', code => {
    engine = null;
    if (quitting) return;
    restarts++;
    notify('Engine stopped', `The trading engine exited (code ${code}). Restarting…`);
    setTimeout(() => { if (!quitting) startEngine(); }, Math.min(30000, 2000 * restarts));
  });
}

async function ensureEngine() {
  if (await ping()) return true;              // already running (e.g. started separately)
  fs.mkdirSync(path.join(HOME, 'data'), { recursive: true });
  startEngine();
  for (let i = 0; i < 60; i++) { await wait(500); if (await ping()) return true; }
  return false;
}

function notify(title, body) { if (Notification.isSupported()) new Notification({ title, body, icon: ICON }).show(); }

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 980, minWidth: 900, minHeight: 600, backgroundColor: '#0b0f17',
    title: 'Axhorizon Polymarket Desk', icon: ICON, autoHideMenuBar: true, show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadURL(URL);
  win.once('ready-to-show', () => { win.maximize(); win.show(); });
  // External links open in the normal browser, never inside the desk.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(URL + 'chart.html')) return { action: 'allow', overrideBrowserWindowOptions: { width: 1100, height: 680, minWidth: 560, minHeight: 360, backgroundColor: '#0d1117',
      title: 'Chart – Axhorizon Polymarket Desk', icon: ICON, autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } } };
    if (!url.startsWith(URL)) shell.openExternal(url);
    return { action: 'deny' };
  });
  // Chart windows: no menu, and links inside them follow the same rules.
  win.webContents.on('did-create-window', child => {
    child.removeMenu();
    child.webContents.setWindowOpenHandler(({ url }) => { if (!url.startsWith(URL)) shell.openExternal(url); return { action: 'deny' }; });
    child.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(URL + 'chart.html')) { e.preventDefault(); if (!url.startsWith(URL)) shell.openExternal(url); } });
  });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(URL)) { e.preventDefault(); shell.openExternal(url); } });
  // CSV and model exports: save dialog instead of navigating away.
  win.webContents.session.on('will-download', (e, item) => {
    item.setSaveDialogOptions({ title: /\.axmodel\.json$/.test(item.getFilename()) ? 'Export model' : 'Save trades', defaultPath: path.join(app.getPath('documents'), item.getFilename()) });
  });
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault(); win.hide();
    if (!notifiedTray) { notifiedTray = true; notify('Axhorizon Polymarket Desk is still running', 'Your models keep paper trading in the background. Use the tray icon to open or quit.'); }
  });
}

function showWindow() { if (!win) createWindow(); win.show(); if (win.isMinimized()) win.restore(); win.focus(); }

function post(pathname, body) {
  return new Promise(resolve => {
    const data = JSON.stringify(body);
    const req = http.request(URL + pathname.replace(/^\//, ''), { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', resolve); req.end(data);
  });
}

async function quitAll() {
  const r = await dialog.showMessageBox({ type: 'question', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, title: 'Quit Axhorizon Polymarket Desk',
    message: 'Quit Axhorizon Polymarket Desk?', detail: 'All models stop until you start the app again. Open paper trades are settled when the app runs again.' });
  if (r.response !== 0) return;
  quitting = true;
  if (engine) { engine.kill(); await wait(500); }
  app.quit();
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Axhorizon Polymarket Desk');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Axhorizon Polymarket Desk', click: showWindow },
    { type: 'separator' },
    { label: 'Watch all (no buys)', click: () => post('/api/mode', { target: 'all', mode: 'watch' }) },
    { label: 'Stop all bots', click: () => post('/api/mode', { target: 'all', mode: 'off' }) },
    { label: 'Switch Live off', click: () => post('/api/live/arm', { on: false }) },
    { type: 'separator' },
    { label: 'Quit', click: quitAll },
  ]));
  tray.on('double-click', showWindow);
}

app.whenReady().then(async () => {
  createTray();
  const ok = await ensureEngine();
  if (!ok) {
    dialog.showErrorBox('Axhorizon Polymarket Desk', 'The engine did not start. See data\\engine.log for details.');
    quitting = true; if (engine) engine.kill(); app.quit(); return;
  }
  createWindow();
});
app.on('window-all-closed', e => { /* stay in tray */ });
app.on('before-quit', () => { quitting = true; if (engine) engine.kill(); });
