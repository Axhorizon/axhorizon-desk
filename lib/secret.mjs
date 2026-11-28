// Small secrets kept on this PC, encrypted with Windows DPAPI for the current Windows user (the same protection as
// the remembered signer key). Uses Windows PowerShell's ProtectedData, so it needs no extra runtime.
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs';

const PS = (script, input) => new Promise((ok, fail) => {
  const p = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 20 },
    (e, out, err) => e ? fail(new Error((err || e.message).trim().slice(0, 200))) : ok(String(out).trim()));
  p.stdin.end(input);
});
const HEAD = "Add-Type -AssemblyName System.Security; $s = [Console]::In.ReadToEnd().Trim(); ";

export async function saveSecret(file, obj) {
  const b64 = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64');
  const enc = await PS(HEAD + "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($s), $null, 'CurrentUser'))", b64);
  writeFileSync(file, enc + '\n');
}

export async function loadSecret(file) {
  if (!existsSync(file)) return null;
  const enc = readFileSync(file, 'utf8').trim();
  const b64 = await PS(HEAD + "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($s), $null, 'CurrentUser'))", enc);
  return JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
}

export function dropSecret(file) { try { if (existsSync(file)) unlinkSync(file); } catch {} }
