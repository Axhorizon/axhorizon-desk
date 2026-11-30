"""Isolated signer process for LIVE trading with the official Polymarket SDK.

* The private key arrives once over stdin and lives in this process's memory. It is
  never logged or echoed back. Only if the user ticks "Remember on this PC" is it
  written to data/live-key.dpapi, encrypted with Windows DPAPI for the current Windows
  user (only that account on this PC can decrypt it); the next start unlocks from there.
* Orders are BUY fill-or-kill with a maximum price and maximum spend: they either
  fill immediately at or below the limit or not at all. Nothing rests on the book.
* The worker never deploys wallets, sets approvals, transfers or redeems funds.
* Chainlink prices come from Polymarket's PolyBolt stream, which needs Polymarket API credentials. They come from a
  separate PRICE-ONLY key: a fresh address made on first use that never holds funds and never trades, kept in
  data/price-key.dpapi (DPAPI). Only its API credentials go to the app, never the trading key's. An optional
  Chainlink API key (Polymarket may start to require it) is kept the same way in data/chainlink-key.dpapi.
"""
from pathlib import Path
import os
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent / '.trading-lib'))
import json, logging, re, time
from decimal import Decimal, ROUND_DOWN
logging.disable(logging.CRITICAL)


class SafeError(Exception):
    """Failed before anything was sent to the exchange."""


class PostError(Exception):
    """Failed while/after sending: the order state is unknown."""


def _clean(msg):
    """Polymarket's text without prices, so an Axhorizon model's limit never shows in the event log."""
    return re.sub(r'\d+\.\d+', '…', str(msg or '')).strip()[:160]


def post_failure(e):
    """What an exception from post_order means. Polymarket answered with a refusal (HTTP 4xx or its rate limit):
    the order was not placed, so nothing was bought – an ordinary miss with Polymarket's reason. Anything else (a
    timeout, a lost connection, a server error) leaves open whether the order filled, so it stays a PostError."""
    kind = type(e).__name__
    names = {c.__name__ for c in type(e).__mro__}
    status = getattr(e, 'status', None)
    if 'RateLimitError' in names:
        return SafeError('Polymarket rate limit – the order was refused, nothing was bought')
    if 'RequestRejectedError' in names and isinstance(status, int) and 400 <= status < 500 and status != 408:
        code = getattr(e, 'code', None)
        return SafeError(f'Polymarket refused the order ({status}{", " + str(code) if code else ""}: {_clean(e)}) - nothing was bought')
    return PostError(f'No response after the order was sent ({kind}) – check on Polymarket')


DATA_DIR = Path(os.environ.get('AXH_HOME') or Path(__file__).resolve().parent) / 'data'
KEY_FILE = DATA_DIR / 'live-key.dpapi'
PRICE_KEY_FILE = DATA_DIR / 'price-key.dpapi'
CHAINLINK_KEY_FILE = DATA_DIR / 'chainlink-key.dpapi'
MIN_TICK = Decimal('0.0001')  # finest tick Polymarket supports (SDK MIN_SUPPORTED_TICK_SIZE)


def cap_market_share_decimals():
    """Polymarket takes a market (FOK) BUY only when the dollars have at most 2 decimals and the shares at most 4.
    The SDK rounds the shares to the market's tick precision, which is 5–6 decimals when the tick is finer than a
    cent (0.001 and finer, common near 0.99), so those orders were refused with "invalid amounts". Market orders
    here round the shares to at most 4 decimals instead. The SDK floors them, so the order's price stays a hair
    above the limit and below the next possible tick – the SDK's own protected-BUY check still applies."""
    try:
        from dataclasses import replace
        import polymarket._internal.actions.orders.market as market
        base = market.resolve_rounding_config
        if getattr(base, 'axh_capped', False):
            return True

        def capped(tick_size):
            c = base(tick_size)
            return replace(c, amount=min(c.amount, 4))
        capped.axh_capped = True
        market.resolve_rounding_config = capped
        return True
    except Exception:
        return False


def trading_approved(state, cfg):
    """True when every approval the Up/Down order flow uses is in place.

    The SDK's is_fully_approved also requires USDC approval for Polymarket's perps deposit
    contract, which buying outcome shares never uses (Polymarket only asks for it when you
    open Perps). That one is ignored; every other missing approval still blocks Live.
    """
    perps = str(getattr(cfg, 'perps_deposit_contract', '') or '').lower()
    erc20 = [a for a in state.missing.erc20 if not (perps and str(a.spender).lower() == perps)]
    return not erc20 and not state.missing.erc1155


def _dpapi(data, protect):
    """Windows DPAPI (CurrentUser scope) via crypt32 – no extra packages."""
    import ctypes
    from ctypes import wintypes

    class BLOB(ctypes.Structure):
        _fields_ = [('cbData', wintypes.DWORD), ('pbData', ctypes.POINTER(ctypes.c_char))]
    buf = ctypes.create_string_buffer(data, len(data))
    src, out = BLOB(len(data), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), BLOB()
    fn = ctypes.windll.crypt32.CryptProtectData if protect else ctypes.windll.crypt32.CryptUnprotectData
    ok = fn(ctypes.byref(src), None, None, None, None, 0x1, ctypes.byref(out))  # 0x1 = CRYPTPROTECT_UI_FORBIDDEN
    ctypes.memset(buf, 0, len(data))
    if not ok:
        raise SafeError('Windows could not ' + ('encrypt' if protect else 'decrypt') + ' the remembered key')
    try:
        return ctypes.string_at(out.pbData, out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(out.pbData)


def _existing_wallet_client(key, wallet):
    from polymarket import SecureClient

    class ExistingWalletClient(SecureClient):
        def _ensure_wallet_ready(self):  # never deploy a wallet as a side effect
            return self
    return ExistingWalletClient.create(private_key=key, wallet=wallet)


def address(v):
    if not isinstance(v, str) or not re.fullmatch(r'0x[0-9a-fA-F]{40}', v):
        raise SafeError('Enter the public wallet address from Polymarket (0x…).')
    return v


class Worker:
    def __init__(self):
        from polymarket import PublicClient
        self.public = PublicClient(); self.secure = None; self.wallet = None; self.checks = {}; self.price_creds = None
        self.share_decimals_capped = cap_market_share_decimals()

    def ping(self, a):
        import polymarket
        return {'sdk': getattr(polymarket, '__version__', 'ok'), 'unlocked': self.secure is not None, 'wallet': self.wallet,
                'saved_key': KEY_FILE.exists(), 'chainlink_key': CHAINLINK_KEY_FILE.exists()}

    def connect(self, a):
        w = address(a['wallet'])
        if self.secure and w.lower() != self.wallet.lower():
            raise SafeError('Lock the signer before changing wallet')
        self.wallet = w
        return {'wallet': w, 'unlocked': self.secure is not None}

    def unlock(self, a):
        from polymarket import SecureClient
        from eth_account import Account
        w = address(a['wallet']); key = a.pop('private_key', ''); remember = bool(a.get('remember'))
        try:
            Account.from_key(key)
        except Exception:
            raise SafeError('Invalid private key') from None
        return self._open(w, key, remember)

    def unlock_saved(self, a):
        w = address(a['wallet'])
        if not KEY_FILE.exists():
            raise SafeError('No key is remembered on this PC')
        saved = json.loads(_dpapi(KEY_FILE.read_bytes(), False).decode())
        if saved.get('wallet', '').lower() != w.lower():
            raise SafeError('The remembered key belongs to another wallet')
        key = saved.pop('key'); saved.clear()
        return self._open(w, key, False)

    def forget_key(self, a):
        if KEY_FILE.exists():
            KEY_FILE.unlink()
        return {'saved_key': False}

    def _open(self, w, key, remember):
        try:
            client = _existing_wallet_client(key, w)
        except Exception:
            key = None
            raise SafeError('Could not connect with this key. Make sure the wallet has been set up on Polymarket.') from None
        if str(client.wallet).lower() != w.lower():
            key = None
            client.close(); raise SafeError('The key does not belong to the configured wallet')
        if remember:  # only after the key is proven to belong to this wallet
            KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
            KEY_FILE.write_bytes(_dpapi(json.dumps({'wallet': w, 'key': key}).encode(), True))
        key = None
        if self.secure:
            self.secure.close()
        self.secure = client; self.wallet = w; self.checks = {}
        return {'wallet': w, 'wallet_type': str(client.wallet_type), 'unlocked': True, 'saved_key': KEY_FILE.exists()}

    def price_auth(self, a):
        """Polymarket API credentials of the price-only key (+ the Chainlink API key if one is saved)."""
        if self.price_creds is None or a.get('refresh'):
            from eth_account import Account
            if PRICE_KEY_FILE.exists():
                key = json.loads(_dpapi(PRICE_KEY_FILE.read_bytes(), False).decode())['key']
            else:
                key = Account.create().key.hex()
                PRICE_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
                PRICE_KEY_FILE.write_bytes(_dpapi(json.dumps({'key': key}).encode(), True))
            try:
                client = _existing_wallet_client(key, Account.from_key(key).address)
            except Exception as e:
                raise SafeError(f'Could not get price-stream credentials from Polymarket ({type(e).__name__})') from None
            finally:
                key = None
            try:
                cr = client.credentials
                self.price_creds = {'apiKey': cr.key, 'secret': cr.secret, 'passphrase': cr.passphrase}
            finally:
                client.close()
        out = dict(self.price_creds)
        if CHAINLINK_KEY_FILE.exists():
            try:
                out['chainlink_api_key'] = _dpapi(CHAINLINK_KEY_FILE.read_bytes(), False).decode()
            except Exception:
                pass
        return out

    def set_chainlink_key(self, a):
        k = str(a.get('key') or '').strip()
        if not k:
            if CHAINLINK_KEY_FILE.exists():
                CHAINLINK_KEY_FILE.unlink()
            return {'chainlink_key': False}
        if not re.fullmatch(r'[!-~]{1,512}', k):
            raise SafeError('That does not look like a Chainlink API key (no spaces, at most 512 characters)')
        CHAINLINK_KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        CHAINLINK_KEY_FILE.write_bytes(_dpapi(k.encode(), True))
        return {'chainlink_key': True}

    def lock(self, a):
        if self.secure:
            self.secure.close()
        self.secure = None; self.checks = {}
        return {'unlocked': False}

    def account_checks(self, force=False):
        c = self.checks
        if not force and c and time.time() - c['at'] < 600:
            return c
        import httpx
        geo = httpx.get('https://polymarket.com/api/geoblock', timeout=10).json()
        c = {'at': time.time(), 'geoblocked': geo.get('blocked') is not False,
             'close_only': bool(self.secure.get_closed_only_mode()),
             'approved': trading_approved(self.secure.get_trading_approvals_state(), self.secure._ctx.environment_config)}
        self.checks = c
        return c

    def snapshot(self, a):
        if not self.wallet:
            raise SafeError('No wallet configured')
        r = {'wallet': self.wallet, 'at': time.time(), 'unlocked': self.secure is not None, 'cash': None,
             'position_value': None, 'realized_pnl': None, 'unrealized_pnl': None, 'positions': [], 'errors': [], 'checks': None}
        if self.secure:
            try:
                r['cash'] = self.secure.get_balance_allowance(asset_type='COLLATERAL').balance / 1_000_000
            except Exception:
                r['errors'].append('Cash balance unavailable')
            try:
                r['checks'] = {k: v for k, v in self.account_checks().items() if k != 'at'}
            except Exception:
                r['errors'].append('Account checks unavailable')
        try:
            r['position_value'] = float(self.public.get_portfolio_value(user=self.wallet).value)
        except Exception:
            r['errors'].append('Position value unavailable')
        try:
            s = self.public.get_user_stats(user=self.wallet)
            if s and s.all_time_pnl:
                r['realized_pnl'] = float(s.all_time_pnl.realized_pnl)
                u = s.all_time_pnl.unrealized_pnl
                r['unrealized_pnl'] = float(u) if u is not None else None
        except Exception:
            r['errors'].append('P&L unavailable')
        try:
            for st in ('OPEN', 'REDEEMABLE'):
                for p in self.public.list_positions(user=self.wallet, status=st, page_size=50).first_page().items:
                    r['positions'].append({'market': p.title or p.slug, 'outcome': p.outcome, 'shares': float(p.current_size),
                                           'value': float(p.current_value), 'pnl': float(p.total_pnl), 'status': str(p.status)})
        except Exception:
            r['errors'].append('Position list incomplete')
        return r

    def buy(self, a):
        """FOK BUY. a: token, limit, stake, rate, min_size, deadline (epoch)."""
        if not self.secure:
            raise SafeError('Signer is locked')
        c = self.account_checks()
        if c['geoblocked']:
            raise SafeError('Polymarket does not allow trading from this location')
        if c['close_only']:
            raise SafeError('Account is in close-only mode')
        if not c['approved']:
            raise SafeError('Trading approvals missing – complete them on Polymarket')
        # The limit rounded to 4 decimals: a float like 0.9400000000000001 is off Polymarket's price grid.
        stake = Decimal(str(a['stake'])); limit = Decimal(str(round(float(a['limit']), 4))); rate = Decimal(str(a['rate']))
        if not (0 < stake <= 1000 and 0 < limit < 1 and 0 <= rate <= Decimal('0.2')):
            raise SafeError('Invalid order')
        cash = Decimal(self.secure.get_balance_allowance(asset_type='COLLATERAL').balance) / 1_000_000
        if cash < stake:
            raise SafeError(f'Insufficient account cash (${cash:.2f})')
        # Notional so that price + taker fee stays inside the stake, with 1 % margin.
        amount = (stake / (1 + rate * (1 - limit)) * Decimal('0.99')).quantize(Decimal('.01'), rounding=ROUND_DOWN)
        try:
            signed = self.secure.create_market_order(asset_id=str(a['token']), side='BUY', amount=str(amount),
                                                     max_spend=str(stake), max_price=str(limit), order_type='FOK')
        except Exception as e:
            # The SDK checks the order book before signing: these are refusals, nothing has been sent.
            kind = type(e).__name__
            if kind == 'InsufficientLiquidityError':
                raise SafeError('Not enough offered at or below the limit right now - nothing was sent') from None
            if kind == 'UserInputError':
                raise SafeError('Order refused before sending (amount or price outside the market rules) - nothing was sent') from None
            raise
        gross = Decimal(signed.maker_amount) / 1_000_000; shares = Decimal(signed.taker_amount) / 1_000_000
        if signed.order_type != 'FOK' or signed.side != 'BUY' or str(signed.token_id) != str(a['token']):
            raise SafeError('Signed order differs from the requested order')
        # The SDK floors the share count, so the price encoded in a signed BUY sits a hair above
        # max_price (e.g. 0.680006 for 0.68) but always below max_price + the finest tick (0.0001);
        # fills happen at the resting ask, never above max_price. Allow exactly that rounding.
        if not (0 < gross <= stake and shares > 0 and gross / shares < limit + MIN_TICK):
            raise SafeError('Signed order exceeds the limits')
        # Polymarket's rule for market BUYs: dollars at most 2 decimals, shares at most 4 (amounts are in millionths).
        if int(signed.maker_amount) % 10_000 or int(signed.taker_amount) % 100:
            raise SafeError("Order amounts outside Polymarket's rules for market orders - nothing was sent")
        if shares < Decimal(str(a['min_size'])):
            raise SafeError('Order is below the market minimum size')
        if time.time() >= float(a['deadline']):
            raise SafeError('Signal went stale – not sending')
        self.posting = True
        try:
            res = self.secure.post_order(signed)
        except Exception as e:
            raise post_failure(e) from None
        if not res.ok:
            return {'accepted': False, 'code': str(res.code)}
        return {'accepted': True, 'order_id': str(res.order_id), 'status': str(res.status),
                'gross': float(res.making_amount), 'shares': float(res.taking_amount), 'trade_ids': list(res.trade_ids)}

    def reconcile(self, a):
        if not self.secure:
            raise SafeError('Unlock to reconcile orders')
        o = self.secure.get_order(order_id=a['order_id'])
        return {'order_id': str(o.id), 'status': str(o.status), 'size_matched': float(o.size_matched)}

    def close(self):
        if self.secure:
            self.secure.close()
        self.public.close()


COMMANDS = ('ping', 'connect', 'unlock', 'unlock_saved', 'forget_key', 'lock', 'snapshot', 'buy', 'reconcile', 'price_auth', 'set_chainlink_key')


def main():
    w = Worker()
    print(json.dumps({'id': 0, 'ok': True, 'result': {'ready': True}}), flush=True)
    try:
        for line in sys.stdin:
            req = {}
            try:
                w.posting = False
                req = json.loads(line); cmd = req['cmd']
                if cmd not in COMMANDS:
                    raise SafeError('Unknown command')
                out = {'id': req['id'], 'ok': True, 'result': getattr(w, cmd)(req.get('args', {}))}
            except SafeError as e:
                out = {'id': req.get('id'), 'ok': False, 'stage': 'pre', 'error': str(e)}
            except PostError as e:
                out = {'id': req.get('id'), 'ok': False, 'stage': 'post', 'error': str(e)}
            except Exception as e:
                stage = 'post' if getattr(w, 'posting', False) else 'pre'
                kind = type(e).__name__
                out = {'id': req.get('id'), 'ok': False, 'stage': stage,
                       'error': f'Request failed before anything was sent ({kind}). Check the connection, account and key.' if stage == 'pre'
                                else f'Request failed ({kind}). Check the connection, account and key.'}
            finally:
                req.clear(); line = None
            print(json.dumps(out, allow_nan=False), flush=True)
    finally:
        w.close()


if __name__ == '__main__':
    try:
        main()
    except Exception:
        print(json.dumps({'id': 0, 'ok': False, 'error': 'SDK missing – run INSTALL-LIVE-SDK.bat'}), flush=True)
