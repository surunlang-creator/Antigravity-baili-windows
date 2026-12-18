'use strict';
// Win32 原生接口（替代 macOS 的 CGWindowList / NSRunningApplication / ps）
// 通过 koffi 直接调用 user32 / kernel32 / dwmapi / ntdll，无需编译原生模块。
const koffi = require('koffi');
const path = require('path');

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');
const dwmapi = koffi.load('dwmapi.dll');
const ntdll = koffi.load('ntdll.dll');

const RECT = koffi.struct('BAILI_RECT', {left: 'int32_t', top: 'int32_t', right: 'int32_t', bottom: 'int32_t'});
const PROCESSENTRY32W = koffi.struct('BAILI_PROCESSENTRY32W', {
  dwSize: 'uint32_t',
  cntUsage: 'uint32_t',
  th32ProcessID: 'uint32_t',
  th32DefaultHeapID: 'uintptr_t',
  th32ModuleID: 'uint32_t',
  cntThreads: 'uint32_t',
  th32ParentProcessID: 'uint32_t',
  pcPriClassBase: 'int32_t',
  dwFlags: 'uint32_t',
  szExeFile: koffi.array('char16_t', 260, 'String')
});

const FindWindowExW = user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, const char16_t *cls, const char16_t *title)');
const GetWindowThreadProcessId = user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32_t *pid)');
const IsWindow = user32.func('int __stdcall IsWindow(intptr_t hwnd)');
const IsWindowVisible = user32.func('int __stdcall IsWindowVisible(intptr_t hwnd)');
const IsIconic = user32.func('int __stdcall IsIconic(intptr_t hwnd)');
const GetWindowRect = user32.func('int __stdcall GetWindowRect(intptr_t hwnd, _Out_ BAILI_RECT *rect)');
const GetWindow = user32.func('intptr_t __stdcall GetWindow(intptr_t hwnd, uint32_t cmd)');
const GetForegroundWindow = user32.func('intptr_t __stdcall GetForegroundWindow()');
const SetForegroundWindow = user32.func('int __stdcall SetForegroundWindow(intptr_t hwnd)');
const ShowWindow = user32.func('int __stdcall ShowWindow(intptr_t hwnd, int cmd)');
const GetClassNameW = user32.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint8_t *buf, int max)');
const SetWindowPos = user32.func('int __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32_t flags)');
const PostMessageW = user32.func('int __stdcall PostMessageW(intptr_t hwnd, uint32_t msg, uintptr_t wp, intptr_t lp)');
const SetWindowLongPtrW = process.arch === 'ia32'
  ? user32.func('intptr_t __stdcall SetWindowLongW(intptr_t hwnd, int index, intptr_t value)')
  : user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)');
const GetWindowLongPtrW = process.arch === 'ia32'
  ? user32.func('intptr_t __stdcall GetWindowLongW(intptr_t hwnd, int index)')
  : user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)');
const DwmGetWindowAttributeRect = dwmapi.func('int32_t __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32_t attr, _Out_ BAILI_RECT *value, uint32_t size)');
const DwmGetWindowAttributeInt = dwmapi.func('DwmGetWindowAttribute', 'int32_t', ['intptr_t', 'uint32_t', koffi.out(koffi.pointer('uint32_t')), 'uint32_t']);

const OpenProcess = kernel32.func('intptr_t __stdcall OpenProcess(uint32_t access, int inherit, uint32_t pid)');
const CloseHandle = kernel32.func('int __stdcall CloseHandle(intptr_t h)');
const QueryFullProcessImageNameW = kernel32.func('int __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, _Out_ uint8_t *buf, _Inout_ uint32_t *size)');
const GetExitCodeProcess = kernel32.func('int __stdcall GetExitCodeProcess(intptr_t h, _Out_ uint32_t *code)');
const CreateToolhelp32Snapshot = kernel32.func('intptr_t __stdcall CreateToolhelp32Snapshot(uint32_t flags, uint32_t pid)');
const Process32FirstW = kernel32.func('int __stdcall Process32FirstW(intptr_t snap, _Inout_ BAILI_PROCESSENTRY32W *entry)');
const Process32NextW = kernel32.func('int __stdcall Process32NextW(intptr_t snap, _Inout_ BAILI_PROCESSENTRY32W *entry)');
const NtQueryInformationProcess = ntdll.func('int32_t __stdcall NtQueryInformationProcess(intptr_t h, int cls, _Out_ uint8_t *buf, uint32_t len, _Out_ uint32_t *ret)');

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TH32CS_SNAPPROCESS = 0x2;
const INVALID_HANDLE = -1;
const GW_OWNER = 4;
const GWLP_HWNDPARENT = -8;
const GWL_EXSTYLE = -20;
const WS_EX_TOOLWINDOW = 0x80;
const WS_EX_NOACTIVATE = 0x08000000;
const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;
const SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10, SWP_SHOWWINDOW = 0x40, SWP_NOOWNERZORDER = 0x200;
const WM_CLOSE = 0x10;
const SW_RESTORE = 9;

const num = v => typeof v === 'bigint' ? Number(v) : Number(v || 0);

function listProcesses() {
  const snap = num(CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0));
  if (!snap || snap === INVALID_HANDLE) return [];
  const out = [];
  try {
    const entry = {dwSize: koffi.sizeof(PROCESSENTRY32W)};
    if (!Process32FirstW(snap, entry)) return out;
    do {
      out.push({pid: entry.th32ProcessID, ppid: entry.th32ParentProcessID, name: String(entry.szExeFile || '')});
      entry.dwSize = koffi.sizeof(PROCESSENTRY32W);
    } while (Process32NextW(snap, entry));
  } finally { CloseHandle(snap); }
  return out;
}

function withProcess(pid, fn) {
  const h = num(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid));
  if (!h) return null;
  try { return fn(h); } finally { CloseHandle(h); }
}

function processPath(pid) {
  return withProcess(pid, h => {
    const buf = Buffer.alloc(32768 * 2);
    const size = [32768];
    if (!QueryFullProcessImageNameW(h, 0, buf, size)) return null;
    return buf.toString('utf16le', 0, size[0] * 2);
  });
}

// ProcessCommandLineInformation (60)，Windows 8.1+
function processCommandLine(pid) {
  return withProcess(pid, h => {
    let len = 8192;
    for (let i = 0; i < 4; i++) {
      const buf = Buffer.alloc(len);
      const ret = [0];
      const st = NtQueryInformationProcess(h, 60, buf, len, ret);
      if (st === 0) {
        const bytes = buf.readUInt16LE(0);
        const off = process.arch === 'ia32' ? 8 : 16;
        return buf.toString('utf16le', off, off + bytes);
      }
      if (ret[0] > len) len = ret[0] + 64; else len *= 4;
    }
    return null;
  });
}

function isProcessAlive(pid) {
  const r = withProcess(pid, h => { const c = [0]; return GetExitCodeProcess(h, c) ? c[0] === 259 : false; });
  return r === true;
}

function className(hwnd) {
  const buf = Buffer.alloc(512);
  const n = GetClassNameW(hwnd, buf, 256);
  return n > 0 ? buf.toString('utf16le', 0, n * 2) : '';
}

function windowPid(hwnd) {
  const out = [0];
  GetWindowThreadProcessId(hwnd, out);
  return out[0];
}

function isCloaked(hwnd) {
  const v = [0];
  try { return DwmGetWindowAttributeInt(hwnd, DWMWA_CLOAKED, v, 4) === 0 && v[0] !== 0; } catch { return false; }
}

function windowRect(hwnd) {
  const r = {};
  if (DwmGetWindowAttributeRect(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, r, koffi.sizeof(RECT)) === 0 && r.right > r.left) {
    return {x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top};
  }
  const g = {};
  if (!GetWindowRect(hwnd, g)) return null;
  return {x: g.left, y: g.top, width: g.right - g.left, height: g.bottom - g.top};
}

function topLevelWindows() {
  const out = [];
  let h = 0;
  for (let i = 0; i < 20000; i++) {
    h = num(FindWindowExW(0, h, null, null));
    if (!h) break;
    out.push(h);
  }
  return out;
}

// 查找属于指定进程（集合）的 Antigravity 主窗口：可见、无 owner、面积最大
function findMainWindow(pids) {
  const set = new Set([].concat(pids).map(Number));
  let best = null;
  for (const h of topLevelWindows()) {
    if (!IsWindowVisible(h)) continue;
    if (!set.has(windowPid(h))) continue;
    if (num(GetWindow(h, GW_OWNER))) continue;
    const ex = num(GetWindowLongPtrW(h, GWL_EXSTYLE));
    if (ex & WS_EX_TOOLWINDOW) continue;
    const iconic = !!IsIconic(h);
    const r = windowRect(h);
    if (!r) continue;
    if (!iconic && (r.width < 360 || r.height < 240)) continue;
    const area = iconic ? 1 : r.width * r.height;
    if (!best || area > best.area) best = {hwnd: h, rect: r, iconic, cloaked: isCloaked(h), area, pid: windowPid(h)};
  }
  return best;
}

function windowState(hwnd) {
  if (!hwnd || !IsWindow(hwnd)) return null;
  return {
    hwnd,
    visible: !!IsWindowVisible(hwnd),
    iconic: !!IsIconic(hwnd),
    cloaked: isCloaked(hwnd),
    rect: windowRect(hwnd),
    pid: windowPid(hwnd)
  };
}

function hwndOf(browserWindow) {
  const b = browserWindow.getNativeWindowHandle();
  return b.length >= 8 ? Number(b.readBigUInt64LE(0)) : b.readUInt32LE(0);
}

// 让浮层成为 Antigravity 主窗口的「从属窗口」：始终紧贴其上方，随其最小化 / 切换自动隐藏
function setOwner(hwnd, owner) {
  SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner || 0);
}

function placeWindow(hwnd, rect, show = false) {
  let flags = SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
  if (show) flags |= SWP_SHOWWINDOW;
  return !!SetWindowPos(hwnd, 0, Math.round(rect.x), Math.round(rect.y), Math.round(rect.width), Math.round(rect.height), flags);
}

function addNoActivate(hwnd) {
  const ex = num(GetWindowLongPtrW(hwnd, GWL_EXSTYLE));
  SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW);
}

function bringToFront(hwnd) {
  if (!hwnd) return false;
  if (IsIconic(hwnd)) ShowWindow(hwnd, SW_RESTORE);
  return !!SetForegroundWindow(hwnd);
}

function closeWindow(hwnd) { return !!PostMessageW(hwnd, WM_CLOSE, 0, 0); }

// 官方 Antigravity 主进程（Electron 浏览器进程：命令行不含 --type=，且不是以 Node 模式运行的侧车脚本）
function looksLikeNodeMode(cmd) {
  const rest = String(cmd || '').replace(/^\s*("[^"]*"|\S+)/, '');
  if (/(^|\s)(--import[=\s]|--require[=\s]|-r\s|-e\s|--eval[=\s]|--input-type)/.test(rest)) return true;
  const firstArg = (rest.match(/^\s*("[^"]*"|[^\s-]\S*)/) || [])[1] || '';
  return /\.(c|m)?js"?$/i.test(firstArg);
}

function antigravityMainProcesses(expectedExe) {
  const want = expectedExe ? path.resolve(expectedExe).toLowerCase() : null;
  const all = listProcesses();
  const agy = all.filter(p => p.name.toLowerCase() === 'antigravity.exe');
  const agyPids = new Set(agy.map(p => p.pid));
  const parentsOfAgy = new Set(agy.map(p => p.ppid));
  const out = [];
  for (const p of agy) {
    if (agyPids.has(p.ppid)) continue; // 子进程（渲染 / GPU / 工具进程）
    const exe = processPath(p.pid);
    if (!exe) continue;
    if (want && path.resolve(exe).toLowerCase() !== want) continue;
    const cmd = processCommandLine(p.pid) || '';
    if (/\s--type=/.test(cmd) || looksLikeNodeMode(cmd)) continue;
    out.push({pid: p.pid, exe, cmd, gui: parentsOfAgy.has(p.pid)});
  }
  return out;
}

function debugPortOf(cmd) {
  const m = /--remote-debugging-port=(\d+)/.exec(cmd || '');
  const port = m ? Number(m[1]) : 0;
  return port >= 1024 && port <= 65535 ? port : null;
}

module.exports = {
  listProcesses, processPath, processCommandLine, isProcessAlive, className,
  findMainWindow, windowState, hwndOf, setOwner, placeWindow, addNoActivate,
  bringToFront, closeWindow, antigravityMainProcesses, debugPortOf, getForegroundWindow: () => num(GetForegroundWindow())
};
