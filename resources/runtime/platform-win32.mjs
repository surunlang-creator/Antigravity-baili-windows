// Windows 平台适配层：定位已签名的官方 Antigravity.exe、校验本机回环监听者身份。
// 与 macOS 版 platform-darwin.mjs 导出相同接口：inspect / port / listener / verifyHubServer / focusRunning。
import {execFile, spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {existsSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename, dirname, join, resolve} from 'node:path';

const exec = promisify(execFile);
const sysRoot = process.env.SystemRoot || 'C:\\Windows';
const powershell = join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const netstatExe = join(sysRoot, 'System32', 'NETSTAT.EXE');
const whoamiExe = join(sysRoot, 'System32', 'whoami.exe');

const norm = p => resolve(String(p || '')).toLowerCase();

function candidates() {
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
  const list = [];
  const env = process.env.BAILI_ANTIGRAVITY_APP;
  if (env) list.push(/\.exe$/i.test(env) ? env : join(env, 'Antigravity.exe'));
  list.push(join(local, 'Programs', 'antigravity', 'Antigravity.exe'));
  list.push(join(local, 'Programs', 'Antigravity', 'Antigravity.exe'));
  for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    list.push(join(pf, 'Antigravity', 'Antigravity.exe'));
    list.push(join(pf, 'Google', 'Antigravity', 'Antigravity.exe'));
  }
  return [...new Set(list)];
}

async function ps(script, timeout = 20000) {
  const full = '[Console]::OutputEncoding=[Text.Encoding]::UTF8;$ErrorActionPreference="SilentlyContinue";' + script;
  const {stdout} = await exec(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', full],
    {timeout, maxBuffer: 4 * 1024 * 1024, windowsHide: true, encoding: 'utf8'});
  return stdout.trim();
}

let mySidCache = '';
export async function currentUserSid() {
  if (mySidCache) return mySidCache;
  try {
    const {stdout} = await exec(whoamiExe, ['/user', '/fo', 'csv', '/nh'], {windowsHide: true, timeout: 8000});
    const m = stdout.match(/"(S-1-[0-9-]+)"/);
    if (m) mySidCache = m[1];
  } catch {}
  if (!mySidCache) mySidCache = await ps('[Security.Principal.WindowsIdentity]::GetCurrent().User.Value');
  return mySidCache;
}

// pid -> {pid, path, sid, cmd}；进程号在存活期间不变，缓存可避免反复拉起 PowerShell
const procCache = new Map();
async function processInfo(pids) {
  const want = [...new Set(pids.map(Number).filter(n => Number.isInteger(n) && n > 0))];
  const missing = want.filter(p => !procCache.has(p));
  if (missing.length) {
    const filter = missing.map(p => 'ProcessId=' + p).join(' OR ');
    const out = await ps(`@(Get-CimInstance Win32_Process -Filter '${filter}' | ForEach-Object { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwnerSid; [pscustomobject]@{pid=[int]$_.ProcessId; path=[string]$_.ExecutablePath; sid=[string]$o.Sid; cmd=[string]$_.CommandLine} }) | ConvertTo-Json -Compress -Depth 3`).catch(() => '');
    let arr = [];
    try { arr = JSON.parse(out || '[]'); } catch {}
    if (!Array.isArray(arr)) arr = [arr];
    for (const r of arr) if (r && r.pid) procCache.set(Number(r.pid), r);
  }
  return want.map(p => procCache.get(p)).filter(Boolean);
}

async function listeningPids(port) {
  const {stdout} = await exec(netstatExe, ['-ano', '-p', 'TCP'], {windowsHide: true, timeout: 8000, maxBuffer: 8 * 1024 * 1024});
  const pids = new Set();
  for (const line of stdout.split(/\r?\n/)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length < 5 || cols[0] !== 'TCP') continue;
    if (!/LISTEN/i.test(cols[3]) && cols[3] !== '侦听') continue;
    const local = cols[1];
    const p = Number(local.slice(local.lastIndexOf(':') + 1));
    if (p === port) pids.add(Number(cols[4]));
  }
  return [...pids];
}

export async function inspect() {
  const exe = candidates().find(p => { try { return statSync(p).isFile(); } catch { return false; } });
  if (!exe) throw new Error('Cannot find Antigravity.exe. Set BAILI_ANTIGRAVITY_APP to the install folder or Antigravity.exe path.');
  const lit = exe.replace(/'/g, "''");
  const out = await ps(`$e='${lit}';$v=(Get-Item -LiteralPath $e).VersionInfo;$s=Get-AuthenticodeSignature -LiteralPath $e;` +
    `$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;` +
    `$run=@(Get-CimInstance Win32_Process -Filter "Name='Antigravity.exe'" | Where-Object { $_.ExecutablePath -eq $e -and $_.CommandLine -notmatch '--type=|--import[= ]|--require[= ]' } | ForEach-Object { [int]$_.ProcessId });` +
    `[pscustomobject]@{version=[string]$v.ProductVersion; file=[string]$v.FileVersion; status=[string]$s.Status; subject=[string]$s.SignerCertificate.Subject; thumb=[string]$s.SignerCertificate.Thumbprint; sid=$sid; running=$run} | ConvertTo-Json -Compress`, 60000);
  let info;
  try { info = JSON.parse(out); } catch { throw new Error('Unable to read Antigravity.exe version/signature'); }
  const org = (String(info.subject).match(/O=("?)([^,"]+)\1/) || [])[2] || 'unknown';
  if (info.sid) mySidCache = info.sid;
  return {
    bundle: dirname(exe),
    exe,
    version: String(info.version || info.file || 'unknown').trim(),
    family: 'com.google.antigravity',
    teamId: info.thumb || 'unsigned',
    signature: (info.status || 'Unknown') + ' ' + org,
    userSid: String(info.sid || ''),
    running: (Array.isArray(info.running) ? info.running : [info.running]).filter(Boolean).map(String)
  };
}

export async function port() {
  const s = await import('node:net');
  return await new Promise((res, rej) => {
    const server = s.createServer();
    server.once('error', rej);
    server.listen(0, '127.0.0.1', () => {
      const p = server.address().port;
      server.close(() => res(p));
    });
  });
}

export async function listener(p, expected) {
  const pids = await listeningPids(Number(p)).catch(() => []);
  if (!pids.length) return {verified: false, reason: 'No loopback listener'};
  const sid = await currentUserSid();
  const infos = await processInfo(pids);
  const hit = infos.find(i => i.sid === sid && norm(i.path) === norm(expected));
  if (!hit) return {verified: false, reason: 'Listener is not the expected Antigravity.exe of this account', pids};
  return {verified: true, pid: String(hit.pid), owner: hit.sid, command: hit.path, expected};
}

export async function verifyHubServer(pagePort, bundle) {
  if (!Number.isInteger(pagePort) || pagePort <= 0 || pagePort > 65535) return false;
  const pids = await listeningPids(pagePort).catch(() => []);
  if (!pids.length) return false;
  const sid = await currentUserSid();
  const infos = await processInfo(pids);
  if (infos.length !== pids.length) return false;
  const root = bundle ? norm(bundle) + '\\' : '';
  const agyCli = norm(join(homedir(), '.gemini', 'bin', 'agy.exe'));
  for (const i of infos) {
    if (i.sid !== sid) return false;
    const path = norm(i.path);
    const name = basename(path);
    const trusted = (root && path.startsWith(root)) ||
      /^language_server(_windows_[a-z0-9]+)?\.exe$/.test(name) ||
      path === agyCli;
    if (!trusted) return false;
  }
  return true;
}

// 已在运行时把官方窗口切到前台（Electron 单实例锁会把新参数转交给已运行的实例）
export async function focusRunning(app) {
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(app.exe, [], {detached: true, stdio: 'ignore', env, windowsHide: false});
  child.unref();
}

export function cleanChildEnv() {
  const env = {...process.env};
  for (const k of Object.keys(env)) {
    if (/^(ELECTRON_RUN_AS_NODE|ELECTRON_NO_ATTACH_CONSOLE|ELECTRON_ENABLE_LOGGING|NODE_OPTIONS|BAILI_.*)$/i.test(k)) delete env[k];
  }
  return env;
}

export const exists = existsSync;
