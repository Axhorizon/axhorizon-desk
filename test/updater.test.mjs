// Updater: version order and reading a GitHub release (installer + SHA-256). `npm test`
import { cmpVersion, parseRelease } from '../lib/updater.mjs';
let ok = 0, bad = 0;
const eq = (name, got, want) => { if (JSON.stringify(got) === JSON.stringify(want)) ok++; else { bad++; console.log('FAIL', name, got, '≠', want); } };
eq('newer patch', cmpVersion('1.1.6', '1.1.5'), 1);
eq('same', cmpVersion('v1.1.5', '1.1.5'), 0);
eq('numeric not text', cmpVersion('1.10.0', '1.9.9'), 1);
eq('pre-release older than release', cmpVersion('1.2.0-test.1', '1.2.0'), -1);
eq('pre-release newer than older release', cmpVersion('1.2.0-test.1', '1.1.9'), 1);
eq('pre-release order', cmpVersion('1.2.0-test.2', '1.2.0-test.10'), -1);
const sha = 'a'.repeat(64), asset = { name: 'Axhorizon-Desk-Setup-1.2.0.exe', size: 10, browser_download_url: 'https://x/y.exe' };
eq('digest', parseRelease({ tag_name: 'v1.2.0', body: '', assets: [{ ...asset, digest: 'sha256:' + sha }] }).sha256, sha);
eq('notes line', parseRelease({ tag_name: 'v1.2.0', body: 'SHA-256: `' + sha.toUpperCase() + '`', assets: [asset] }).sha256, sha);
eq('version from file name', parseRelease({ tag_name: 'v1.2.0', body: '', assets: [{ ...asset, digest: 'sha256:' + sha }] }).version, '1.2.0');
eq('no checksum', parseRelease({ tag_name: 'v1.2.0', body: '', assets: [asset] }).sha256, null);
eq('no installer', parseRelease({ tag_name: 'v1.2.0', body: '', assets: [{ name: 'notes.txt' }] }), null);
let threw = false; try { parseRelease({ body: 'SHA-256: `' + 'b'.repeat(64) + '`', assets: [{ ...asset, digest: 'sha256:' + sha }] }); } catch { threw = true; }
eq('two different checksums refused', threw, true);
console.log(`updater: ${ok} passed, ${bad} failed`);
if (bad) process.exit(1);
