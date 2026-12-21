# Axhorizon Polymarket Desk

[![Release](https://img.shields.io/github/v/release/Axhorizon/axhorizon-desk)](https://github.com/Axhorizon/axhorizon-desk/releases/latest)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2)](https://discord.gg/GcMbDjgXe7)
![Windows](https://img.shields.io/badge/platform-Windows-lightgrey)

A desktop tool for Polymarket's 5-minute crypto Up/Down markets (BTC, ETH, SOL, XRP, DOGE, BNB, HYPE):
build your own models, paper-trade them, backtest them on the markets the desk has recorded, and run them
Live with your own Polymarket account. The app ships with no trading strategy of its own – only a neutral example
model. Paper trading and backtests need no account, sign-in or key of your own: the desk
works out the price itself from Binance and the rounds' official opening prices. With a Chainlink API key of your own it
uses Chainlink's stream instead.

![Axhorizon Polymarket Desk](docs/desk.jpg)

**[Download the Windows installer](https://github.com/Axhorizon/axhorizon-desk/releases/latest)** – free, open source.

- **Models without code** – side, time window and free conditions: 28 signals on any of the 7 coins, read now, N seconds ago, as a change or as the low / high / average over N seconds, combined with − + × ÷, compared with a number or another signal, with NOT, |x|, hold times and any-of groups.
- **Charts in their own windows** – open as many chart windows as you like, one coin each, next to the desk or on another screen.
- **Paper first** – every switched-on model trades on its own paper bankroll, side by side.
- **Backtests on real order books** – the desk records the books and prices it watches; backtests replay them through the same rules the live engine uses.
- **Live from your own wallet** – official Polymarket SDK, key encrypted on your PC, per-model stakes, daily spend and loss limits, automatic pause when orders get no answer.
- **Health page** – a read-only check of each model: live against its own backtest on the same rounds, edge with a 90 % interval, execution and drawdown, with simple lights.
- **Updates from inside the Desk** – a new release installs with one click and the Desk starts again on it; your settings, recordings, models and results stay.
- **Phone link** – follow the desk and switch Live on or off from your phone, on a fixed m.axhorizon.se link.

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

On first start nothing is recorded yet: start the recording on the **Backtest** page and let it run
for a while before you backtest. Paper trading works at once.

## Run from source

`START-DESK.bat` (or `npm start`) opens the app; the engine runs at http://127.0.0.1:8810 (Settings page → Local port).
Needs Node.js 24+ (`npm install` first). For Live, run `INSTALL-LIVE-SDK.bat` once (Python 3.12; installs the official
Polymarket SDK into `.trading-lib`, pinned in `live-sdk.lock.txt`). From source, settings and data stay in the app folder.

## Build the installer

`npm run dist` (electron-builder, NSIS). Before building, put a Node.js 24 `node.exe` in `build-extra/runtime/`, the
Python 3.12 embeddable package (amd64) in `build-extra/python/`, and install the SDK into `.trading-lib` as above.

## Pages

The top bar has seven pages, each with its own settings:

- **Paper** – the markets, the chart and rule checks for the selected coin, every switched-on model's paper results,
  paper trades, results and model health. Side panel: *Fills & events* and *Paper money* (balances, new round, start
  balance, paper fills).
- **Live** – the same market view with only Live in it: wallet cash, live results, the coins on LIVE, live trades,
  results and model health. Side panel: *Live control* (master switch, models on Live with stakes and limits, the
  Polymarket account, wallet and signer, phone link) and *Fills & events*.
- **Backtest** – the recording and its settings, and backtests.
- **Models** – the model builder.
- **Health** – each model's paper or live buys against its own backtest (also a tab under Paper and Live).
- **Account** – Axhorizon sign-in, strategy key and Axhorizon's models.
- **Settings** – updates and the settings every page shares (market data, ports).

## Models (Models page)

A model is a set of rules – no code:

1. **Side** – what it buys: the market favourite, the spot side (Chainlink spot vs the price to beat),
   the Binance move direction, or the desk model's side.
2. **Window** – when in the round it may buy (time left).
3. **Conditions** – up to 30 that must all hold, plus up to 6 *any-of* groups where one condition of the group is
   enough ("this or that"). A condition is

   `[NOT] [|] A [− + × ÷ B] [|]  ≥ ≤ > <  number  or  C + number   [held N s]`

   where A, B and C are terms: a signal on this coin or on any other of the 7 coins, read **now**, **N s ago**, as the
   **change over N s**, or as the **lowest / highest / average over N s** (look-backs stay inside the current round,
   up to 300 s). Every signal is measured for the chosen side (positive = in our favour); a signal of another coin
   is measured in the same direction (Up or Down) as this coin's side. *Held N s*: the condition must hold without a
   break for N seconds before it counts. Signals:
   - Time: seconds left, hour of day (UTC), weekday (UTC)
   - Price & book: price incl. fee, best ask, best ask on the other side, both asks added, market chance, spread,
     ask depth, size at best ask, bid depth, buyers on our side, book pressure (bids vs asks on our side)
   - Spot & price to beat: spot vs price to beat (σ and bps), spot move last 10 s, volatility, last round's move
   - Binance: move (bps and σ), Binance vs price to beat, Binance vs Chainlink
   - Model: desk model chance, edge, model vs market
   - Market: BTC move last 12 h (signed and either way), market wake-up in the last hour

   Models saved by earlier versions (one signal against one number) load unchanged.
4. **Order** – stake, max price, limit + cents, how long the signal must hold, share of each book level, minimum $,
   and follow-on: a signal that began inside the window may still buy up to N s after it closes while it holds unbroken on the same side.
   Highest limit (optional): the order's limit may go above the max price up to this (max price 0.65 + 3 cents, highest
   limit 0.68); the max price still caps the ask a signal accepts.
   Exit (paper and backtest): sell a losing buy - inside a sell window (m:ss left, e.g. 4:59 to 0:05 = any time), the first
   moment our side's best bid is at or below a price, the open paper buy is sold into the bids (a share of each level);
   what does not sell settles as usual. Live buys are not sold.
5. **Risk** – daily stop (no new buys once today's settled result ≤ −X $, Stockholm day, per paper / Live), optionally followed by a rest of N hours from the moment it is hit, and max buys a day.

Models can be added, duplicated, edited, switched on/off and removed. Each model has its own paper bankroll.
One buy per market and model. Saved in `data/models.json`. The main window shows, for the selected coin, every
switched-on model's conditions with the live value and ✓ / ✕ (any-of groups indented under their group). The desk model chance is the textbook estimate
Φ(ln(spot / price to beat) / (σ·√seconds left)).

## Backtest

Backtest page → *Recording*: **Start / Stop recording**, the file to record to, samples a second, days kept,
and which recording (and outcomes database) backtests read. It records every coin on Watch, Paper or LIVE – coins on
Off are not recorded – and stays on across restarts until it is stopped. A REC chip in the top bar shows it is running.
A backtest runs the chosen models over that recording with exactly the live rules: the same conditions (with the same
look-backs inside the round and the same data from the other coins at the same moment), the same
confirmation, one buy per market, a fill on the recorded book ~0.8 s later (ask levels up to the limit, the model's
share of each level), the official outcomes, daily stop and max buys. It runs in its own process and reports per day.

## Live

Live page → *Live control*: wallet address, private key (held only by the signer process `live_worker.py`;
remembered encrypted with Windows DPAPI only if ticked), master switch, and per model: Live on/off, stake, spend a
day, open exposure and loss stop, plus totals for all models. A coin set to **LIVE** (coin menu) places real
fill-or-kill orders for the models ticked for Live; the other switched-on models keep trading paper on the coin.
Safety: one order at a time, never a retry of a real order, limits per model and in total, Live off after every
restart, a pause after 3 orders in a row without an answer – lifted automatically (at most 3 times a day) once
Polymarket confirms none of them filled; a found fill keeps the pause until it is checked by hand.
The stake must cover Polymarket's minimum of 5 shares at the model's max price (its highest limit, when set).

## Health

The **Health** page compares what each switched-on model did (paper or Live) with what the backtest
would have done on the same recorded rounds: buys, win rate, average price, edge (win rate minus average price) with a
90 % interval that treats each 5-minute round as one event, profit factor, max drawdown, and the buys only one side
took (with the reason, e.g. a fill-or-kill miss or a stop). Four lights sum it up: edge, drift from the backtest,
execution and drawdown. Windows: 24 h, 7 days, 30 days or since the model's rules last changed. It runs as a separate
low-priority process every 15 minutes (or on **Refresh**), only reads the desk's data and cannot place orders or
change models. Every model gets a full card: key figures for each window side by side, the model against its backtest
on the same buys, edge by price paid, where model and backtest differ and why, execution, losses in the same round
and one row per day.

## Trades list

Drag the top edge of the bottom pane to make the trades list taller (double-click resets it). An unsettled buy shows
**Open** while its 5-minute round runs and **Awaiting result** once the round has ended and Polymarket has not settled
it yet; the header shows how many of each and their stakes.

## Updates

The Desk checks GitHub for a newer release when it starts and every 6 hours. When there is one, an **Update** chip shows in
the top bar and the Settings page → *Updates* offers **Update to x.y.z**. It downloads the installer, checks it against the
SHA-256 published with the release (and refuses it if they differ), switches Live off, closes the Desk, installs over
the same folder and starts the Desk again – about a minute. It never updates on its own, and not while a Live order is
being placed. Settings, recordings, models, results and logs live in `%APPDATA%\Axhorizon Desk` and are kept. Switch
Live on again afterwards.

## Chart windows

**⧉ New chart window** in the chart's header opens the round chart in a window of its own: coin buttons (or keys 1–7),
Round / 15 min / 30 min, the price, price to beat, distance in bps, time left, Up / Down asks and the round. Open as
many as you like – one per coin, side by side or on another screen. The side panel on the right can be
hidden (**Hide ›**) to give the desk's own chart more room; the choice is remembered on this PC.

## Phone link

Live page → *Live control* → *Phone link* → **Create phone link** opens a small page on this PC to your phone: wallet
cash, today's live trades and Live on/off. Signed in to Axhorizon, the link is fixed – `https://m.axhorizon.se/<id>/m#…`
– and stays the same across restarts, so it can be bookmarked once; it also shows on axhorizon.se → Account → Mobile
desk. The Desk reaches the Axhorizon relay with outbound HTTPS only (nothing is opened on this PC) and answers the phone
page's requests itself. Not signed in, or while the Axhorizon link cannot be reached for 30 s, the Desk uses a
Cloudflare quick tunnel as backup (cloudflared ships with the installer; no Cloudflare account needed) and switches back
once the Axhorizon link has worked again for 30 s. The phone link stays on after a restart until it is switched off;
Live itself is always off after a restart. The link carries a secret token, checked by the Desk on every request;
**New secret** makes old links stop working. The page itself listens on 127.0.0.1 only.

## Settings

Settings are saved to `config.json` and shown on the page they belong to: start balance and paper fills under
Paper → *Paper money*, the recording under Backtest, and the shared ones (volatility window and floors, Binance move
window, data age limits, opening price, ports) on the Settings page. Most apply at once; the ones marked (restart) at
the next start.

## Axhorizon account

Account page: sign in with an Axhorizon account (the same e-mail and password as on
axhorizon.se). A strategy key issued by Axhorizon, valid for a set time, unlocks Axhorizon's own models for the account;
it is entered once and checked by axhorizon.se. The models then run like your own models (paper and Live). They are
kept in memory only – never written to `models.json` or anywhere else on the PC, never shown as rules, never
backtested here. On screen they show only whether they wait or buy and an unnamed ✓ / ✕ per check: no condition
text, values, thresholds, window, max price or stop – read again every 15 minutes, and removed at sign-out, restart, or when the key expires.
*Keep me signed in on this PC* (on by default) saves the session token from axhorizon.se – never the password –
encrypted for your Windows user (DPAPI) in `data/account.dpapi`; at the next start the Desk signs in by itself and
loads the models again. The session lasts 30 days; *Sign out* deletes the file.
The Desk talks to `https://axhorizon.se/api` only for this sign-in:
`POST /v1/session {email, password}`, `POST /v1/unlock {key}` and `GET /v1/models` (Bearer token).
It never sends your trades, wallet or Polymarket key to Axhorizon.

## Network

The engine runs on your PC at `127.0.0.1`. It connects to Polymarket (`clob.polymarket.com`, `gamma-api.polymarket.com`,
`data-api.polymarket.com`, the order-book WebSocket, and the PolyBolt price stream `ws-live-v2.polymarket.com` for
Chainlink prices, when you have a Chainlink API key), Binance (`api.binance.com`,
`stream.binance.com`) for the desk's own price and price moves, and `axhorizon.se` only when you sign in to an Axhorizon account. The window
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
- `lib/updater.mjs` – update check, download, SHA-256 check and the hand-over to the installer
- `tools/health.mjs` – the read-only model health check (child process, writes `data/health.json`)
- `public/health.js` – the Health page
- `server.mjs` – HTTP API (`/api/models`, `/api/backtest`, `/api/live/*`, `/api/settings`, `/api/account/*`, …) and settlement
- `public/terminal.js` – the pages and their settings; `public/models.js` – Models page and backtests; `public/pages.css` – page layout
- `test/models.test.mjs` – `npm test`

## License

GPL-3.0 – see `LICENSE`. You may use, study, change and share the Desk; versions you distribute must stay
under the same license with their source code.
