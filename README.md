# Axhorizon Polymarket Desk

[![Release](https://img.shields.io/github/v/release/Axhorizon/axhorizon-desk)](https://github.com/Axhorizon/axhorizon-desk/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2)](https://discord.gg/GcMbDjgXe7)
![Windows](https://img.shields.io/badge/platform-Windows-lightgrey)

A desktop tool for Polymarket's 5-minute crypto Up/Down markets (BTC, ETH, SOL, XRP, DOGE, BNB, HYPE):
build your own models, paper-trade them, backtest them on the markets the desk has recorded, and run them
Live with your own Polymarket account. The app ships with no trading strategy of its own – only a neutral example
model. Paper trading and backtests need no account, sign-in or key of any kind.

![Axhorizon Polymarket Desk](docs/desk.jpg)

**[Download the Windows installer](https://github.com/Axhorizon/axhorizon-desk/releases/latest)** – free, open source.

- **Models without code** – side, time window, any number of signals (spot vs price to beat, volatility, Binance move, spread, depth, edge …) and order settings.
- **Paper first** – every switched-on model trades on its own paper bankroll, side by side.
- **Backtests on real order books** – the desk records the books and prices it watches; backtests replay them through the same rules the live engine uses.
- **Live from your own wallet** – official Polymarket SDK, key encrypted on your PC, per-model stakes, daily spend and loss limits, automatic pause when orders get no answer.
- **Phone link** – follow the desk and switch Live on or off from your phone.

Website: https://axhorizon.se · Community: https://discord.gg/GcMbDjgXe7

> Axhorizon Desk is an independent project, not affiliated with or endorsed by Polymarket.
> It is software, not financial advice. Prediction markets and automated trading carry real risk and you
> can lose the money you trade with. Backtests and paper results do not predict live results. Polymarket is not
> available in every country – follow its terms and the law where you live.

## Install

Download `Axhorizon-Desk-Setup-<version>.exe` from [Releases](https://github.com/Axhorizon/axhorizon-desk/releases) and run it.
Everything the Desk needs ships with it (its own Node.js and, for Live, Python with the official Polymarket SDK).
Settings, recordings and results are kept in `%APPDATA%\Axhorizon Desk`. The installer is not code-signed yet, so
Windows may show "Windows protected your PC" the first time: choose *More info → Run anyway*.

On first start nothing is recorded yet: start the recording under ⚙ Settings → *Recording & backtests* and let it run
for a while before you backtest. Paper trading works at once.

## Run from source

`START-DESK.bat` (or `npm start`) opens the app; the engine runs at http://127.0.0.1:8810 (Settings → Local port).
Needs Node.js 24+ (`npm install` first). For Live, run `INSTALL-LIVE-SDK.bat` once (Python 3.12; installs the official
Polymarket SDK into `.trading-lib`, pinned in `live-sdk.lock.txt`). From source, settings and data stay in the app folder.

## Build the installer

`npm run dist` (electron-builder, NSIS). Before building, put a Node.js 24 `node.exe` in `build-extra/runtime/`, the
Python 3.12 embeddable package (amd64) in `build-extra/python/`, and install the SDK into `.trading-lib` as above.

## Models (◧ Models & backtest)

A model is a set of rules – no code:

1. **Side** – what it buys: the market favourite, the spot side (Chainlink spot vs the price to beat),
   the Binance move direction, or the desk model's side.
2. **Window** – when in the round it may buy (time left).
3. **Signals** – any number of rules that must all hold. Every signal is measured for the chosen side
   (positive = in our favour): seconds left, price incl. fee, best ask, market chance, spread, spot vs price to beat
   (σ and bps), volatility, Binance move (bps and σ), spot move last 10 s, buyers on our side, desk model chance, edge,
   ask depth, BTC move last 12 h (signed and either way).
4. **Order** – stake, max price, limit + cents, how long the signal must hold, share of each book level, minimum $,
   and follow-on: a signal that began inside the window may still buy up to N s after it closes while it holds unbroken on the same side.
5. **Risk** – daily stop (no new buys once today's settled result ≤ −X $, Stockholm day, per paper / Live) and max buys a day.

Models can be added, duplicated, edited, switched on/off and removed. Each model has its own paper bankroll.
One buy per market and model. Saved in `data/models.json`. The main window shows, for the selected coin, every
switched-on model's rules with the live value and ✓ / ✕. The desk model chance is the textbook estimate
Φ(ln(spot / price to beat) / (σ·√seconds left)).

## Backtest

⚙ Settings → *Recording & backtests*: **Start / Stop recording**, the file to record to, samples a second, days kept,
and which recording (and outcomes database) backtests read. It records every coin on Watch, Paper or LIVE – coins on
Off are not recorded – and stays on across restarts until it is stopped. A REC chip in the top bar shows it is running.
A backtest runs the chosen models over that recording with exactly the live rules: the same signals, the same
confirmation, one buy per market, a fill on the recorded book ~0.8 s later (ask levels up to the limit, the model's
share of each level), the official outcomes, daily stop and max buys. It runs in its own process and reports per day.

## Live

⚙ Settings → *Live trading*: wallet address, private key (held only by the signer process `live_worker.py`;
remembered encrypted with Windows DPAPI only if ticked), master switch, and per model: Live on/off, stake, spend a
day, open exposure and loss stop, plus totals for all models. A coin set to **LIVE** (coin menu) places real
fill-or-kill orders for the models ticked for Live; the other switched-on models keep trading paper on the coin.
Safety: one order at a time, never a retry of a real order, limits per model and in total, Live off after every
restart, a pause after 3 orders in a row without an answer – lifted automatically (at most 3 times a day) once
Polymarket confirms none of them filled; a found fill keeps the pause until it is checked by hand.
The stake must cover Polymarket's minimum of 5 shares at the model's max price.

## Phone link

⚙ Settings → *Phone link* → **Create phone link** starts a Cloudflare quick tunnel (cloudflared ships with the
installer; no Cloudflare account needed) to a small page on this PC: wallet cash, today's live trades and Live on/off.
The link carries a secret token; **New secret** makes old links stop working. The page itself listens on 127.0.0.1 only.

## Settings

Every setting is in ⚙ Settings → *All settings* (saved to `config.json`): start balance, volatility window and
floors, Binance move window, data age limits, opening price, paper fill delay and attempts, recording on/off,
port (the recording settings are in their own card). Most apply at once; the ones marked
(restart) at the next start.

## Axhorizon account

⚙ Settings → *Axhorizon account*: sign in with an Axhorizon account (the same e-mail and password as on
axhorizon.se). A strategy key issued by Axhorizon, valid for a set time, unlocks Axhorizon's own models for the account;
it is entered once and checked by axhorizon.se. The models then run like your own models (paper and Live). They are
kept in memory only – never written to `models.json` or anywhere else on the PC, never shown as rules, never
backtested here – read again every 15 minutes, and removed at sign-out, restart, or when the key expires.
*Keep me signed in on this PC* (on by default) saves the session token from axhorizon.se – never the password –
encrypted for your Windows user (DPAPI) in `data/account.dpapi`; at the next start the Desk signs in by itself and
loads the models again. The session lasts 30 days; *Sign out* deletes the file.
The Desk talks to `https://axhorizon.se/api` only for this sign-in:
`POST /v1/session {email, password}`, `POST /v1/unlock {key}` and `GET /v1/models` (Bearer token).
It never sends your trades, wallet or Polymarket key to Axhorizon.

## Network

The engine runs on your PC at `127.0.0.1`. It connects to Polymarket (`clob.polymarket.com`, `gamma-api.polymarket.com`,
`data-api.polymarket.com` and their WebSocket feeds, including Chainlink prices), Binance (`api.binance.com`,
`stream.binance.com`) for price moves, and `axhorizon.se` only when you sign in to an Axhorizon account. The window
loads its fonts from Google Fonts. Live orders are signed on your PC by `live_worker.py` with the official Polymarket SDK.

## Brand

Header logo, banner and favicon: `public/brand/`. App icon (window, tray, shortcut):
`desktop/icon.png` / `icon.ico`, generated from the mark by `node desktop/make-icon.mjs`.

## Files

- `lib/models.mjs` – signals, sides, validation, `evaluate()` (shared by live and backtest), model storage incl. Axhorizon account models
- `lib/fivemin.mjs` – data per coin, snapshot, model loop, paper fills and Live orders
- `lib/live.mjs` + `live_worker.py` – Live broker and the separate signer process
- `lib/settings.mjs` – the settings catalogue
- `tools/backtest.mjs` – the backtest (child process)
- `server.mjs` – HTTP API (`/api/models`, `/api/backtest`, `/api/live/*`, `/api/settings`, `/api/account/*`, …) and settlement
- `public/terminal.js` – main window and Settings; `public/models.js` – Models & backtest panel
- `test/models.test.mjs` – `npm test`

## License

GPL-3.0 – see `LICENSE`. You may use, study, change and share the Desk; versions you distribute must stay
under the same license with their source code.
