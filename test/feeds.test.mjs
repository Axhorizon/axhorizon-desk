// Chainlink price stream (Polymarket PolyBolt): auth, subscription, snapshot + live prices, key and auth errors.
// Uses a fake WebSocket, no network.
import { ChainlinkFeed, BoltSocket, BOLT_URL, ASSETS } from '../lib/feeds.mjs';

let pass = 0, fail = 0;
const ok = (c, what) => { if (c) pass++; else { fail++; console.log('FAIL', what); } };
const tick = () => new Promise(r => setTimeout(r, 0));

class FakeWS {
  static all = [];
  constructor(url) { this.url = url; this.sent = []; FakeWS.all.push(this); setTimeout(() => this.onopen?.(), 0); }
  send(s) { this.sent.push(JSON.parse(s)); }
  close() { this.closedByUs = true; }
  recv(m) { this.onmessage?.({ data: JSON.stringify(m) }); }
}
const creds = { apiKey: 'k-1', secret: 's', passphrase: 'p' };

// ---- auth frame, subscription, prices
{
  const calls = [];
  const feed = new ChainlinkFeed({ getAuth: async r => { calls.push(r); return { ...creds }; }, start: false });
  const s = new BoltSocket(feed, 'A', FakeWS); feed.sockets.push(s);
  await tick(); await tick(); await tick();
  const ws = FakeWS.all.at(-1);
  ok(ws.url === BOLT_URL, 'connects to PolyBolt');
  ok(ws.sent[0]?.op === 'auth' && ws.sent[0].auth.apiKey === 'k-1' && ws.sent[0].auth.secret === 's' && ws.sent[0].auth.passphrase === 'p', 'auth frame carries the API credentials');
  ok(!('chainlink_api_key' in ws.sent[0]), 'no Chainlink key sent when none is saved');
  ws.recv({ op: 'authed', rid: 'a1' });
  const sub = ws.sent[1];
  ok(sub?.op === 'subscribe' && sub.subscriptions.length === ASSETS.length, 'subscribes to every coin after auth');
  ok(sub.subscriptions.every((x, i) => x.channel === 'price.crypto' && x.filter.symbol === ASSETS[i] + 'usd' && x.filter.provider === 'chainlink'), 'symbol btcusd etc. pinned to Chainlink');
  ws.recv({ op: 'subscribed', channel: 'price.crypto', rid: 's1', provider: 'chainlink' });
  ws.recv({ v: 1, channel: 'price.crypto', seq: 1, ts: 1796055573000, snapshot: true, payload: { symbol: 'btcusd', source: 'chainlink', data: [
    { value: 59100, full_accuracy_value: '59100.5', timestamp: 1796055572000 }, { value: 59129.8, full_accuracy_value: '59129.8223983469', timestamp: 1796055573000 }] } });
  ok(feed.series.btc.t.length === 2 && feed.series.btc.last().p === 59129.8223983469 && feed.series.btc.last().t === 1796055573, 'snapshot seeds the last 2 minutes (exact decimal)');
  ok(s.status === 'live', 'live after the first price');
  ws.recv({ v: 1, channel: 'price.crypto', seq: 2, ts: 1796055574000, payload: { symbol: 'ethusd', value: 1640.48, full_accuracy_value: '1640.48518943136', timestamp: 1796055574000, source: 'chainlink' } });
  ok(feed.series.eth.last()?.p === 1640.48518943136 && feed.series.eth.last().t === 1796055574, 'live update pushed');
  ws.recv({ v: 1, channel: 'price.crypto', seq: 3, ts: 1796055575000, payload: { symbol: 'ethusd', value: 1, full_accuracy_value: '1', timestamp: 1796055575000, source: 'pyth' } });
  ok(feed.series.eth.last().t === 1796055574, 'a non-Chainlink price is ignored');
  ws.recv({ v: 1, channel: 'price.crypto', seq: 4, ts: 1, payload: { symbol: 'zecusd', value: 5, full_accuracy_value: '5', timestamp: 1796055575000, source: 'chainlink' } });
  ok(!feed.series.zec, 'unknown coins ignored');
  ok(feed.info().status === 'live' && feed.info().needsKey === false, 'feed info live');
  ok(calls.length === 1 && calls[0] === false, 'credentials asked once, no refresh');

  // ---- Chainlink key required
  const logs = []; feed.on('log', m => logs.push(m));
  ws.recv({ op: 'error', code: 'chainlink_key_required', status: 4010, channel: 'price.crypto', rid: 's1' });
  ok(feed.needsKey && s.status === 'needs-key', 'needs-key state when Polymarket demands a Chainlink key');
  ok(feed.info().needsKey === true, 'info reports needsKey');
  ok(logs.some(m => /Chainlink API key/.test(m) && /app\.chain\.link/.test(m)), 'tells the user where to get the key');
  feed.stop();
}

// ---- refused credentials are fetched anew with refresh
{
  FakeWS.all = [];
  const calls = [];
  const feed = new ChainlinkFeed({ getAuth: async r => { calls.push(r); return { ...creds, chainlink_api_key: 'cl-key' }; }, start: false });
  const s = new BoltSocket(feed, 'A', FakeWS); feed.sockets.push(s);
  await tick(); await tick(); await tick();
  const ws = FakeWS.all.at(-1);
  ok(ws.sent[0]?.chainlink_api_key === 'cl-key', 'saved Chainlink key goes on the first auth frame');
  ws.recv({ op: 'error', code: 'auth_invalid', rid: 'a1' });
  ok(s.status === 'reconnecting' && feed.refresh === true && feed.authP === null, 'auth_invalid drops the credentials');
  await feed.auth();
  ok(calls.length === 2 && calls[1] === true, 'next request asks the signer for fresh credentials');
  feed.stop();
}

// ---- no credentials: quiet retry, one log line
{
  FakeWS.all = [];
  const feed = new ChainlinkFeed({ getAuth: async () => { throw new Error('Signer is not running'); }, start: false });
  const logs = []; feed.on('log', m => logs.push(m));
  const s = new BoltSocket(feed, 'A', FakeWS); feed.sockets.push(s);
  await tick(); await tick();
  ok(FakeWS.all.length === 0, 'no connection without credentials');
  ok(feed.info().authError === 'Signer is not running' && s.status === 'reconnecting', 'auth error shown');
  ok(logs.length === 1 && /could not get the Polymarket API key/.test(logs[0]), 'one log line, not one per retry');
  feed.stop();
}

// ---- server closes
{
  FakeWS.all = [];
  const feed = new ChainlinkFeed({ getAuth: async () => ({ ...creds }), start: false });
  const s = new BoltSocket(feed, 'A', FakeWS); feed.sockets.push(s);
  await tick(); await tick(); await tick();
  FakeWS.all.at(-1).onclose({ code: 4001, reason: '' });
  ok(feed.refresh === true && s.status === 'reconnecting', 'close 4001 = new credentials next time');
  feed.stop();
}

console.log(`feeds: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
process.exit(0);
