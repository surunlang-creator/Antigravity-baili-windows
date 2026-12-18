'use strict';
// Antigravity · 白璃流光 —— Windows 外置浮层与完整流光伴侣主进程
// 完整复刻 macOS 版 main.swift 的全部功能与交互，不修改 Antigravity.exe 任何安装文件。
const fs = require('fs');
const path = require('path');
const os = require('os');
const {randomUUID} = require('crypto');
const {spawn} = require('child_process');
const {app, BrowserWindow, Tray, dialog, shell, ipcMain, screen, nativeImage} = require('electron');

const {
  configDir, stateDir, resourcesRoot, iconPath, trayIconPath,
  log, wynneSubtitles, loadConfig, saveConfig, loadPrefs, savePrefs
} = require('./common');
const win32 = require('./win32');
const {DisplayPreferences, LibraryDaemon, nodeEnv, runtimePath} = require('./services');
const {OverlayShow} = require('./overlay');

app.setAppUserModelId('local.surunlang.baili-antigravity-glow');
// 允许透明窗口在所有显卡驱动上合成视频与无闪烁浮层
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const argv = process.argv.slice(1);
const previewOnly = argv.includes('--preview') || argv.includes('--replay');
const loopOnlyPreview = argv.includes('--loop-only');
const refreshCli = argv.includes('--refresh-interface');

const gotLock = (previewOnly || loopOnlyPreview) ? true : app.requestSingleInstanceLock({argv});
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// MARK: - MP4 时长快速解析（无需外部 ffprobe，纯 JS 解析 ISO BMFF mvhd box）
function readMp4DurationSeconds(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const st = fs.fstatSync(fd);
    let pos = 0;
    const hdr = Buffer.alloc(16);
    while (pos + 8 <= st.size) {
      fs.readSync(fd, hdr, 0, Math.min(16, st.size - pos), pos);
      let size = hdr.readUInt32BE(0);
      const type = hdr.toString('ascii', 4, 8);
      let headLen = 8;
      if (size === 1) { size = Number(hdr.readBigUInt64BE(8)); headLen = 16; }
      else if (size === 0) { size = st.size - pos; }
      if (size < headLen) break;
      if (type === 'moov') {
        const moovLen = Math.min(size - headLen, 4 * 1024 * 1024);
        const buf = Buffer.alloc(moovLen);
        fs.readSync(fd, buf, 0, moovLen, pos + headLen);
        let q = 0;
        while (q + 8 <= buf.length) {
          let cSize = buf.readUInt32BE(q);
          const cType = buf.toString('ascii', q + 4, q + 8);
          if (cSize < 8 || q + cSize > buf.length) break;
          if (cType === 'mvhd') {
            const ver = buf.readUInt8(q + 8);
            if (ver === 1 && q + 36 <= buf.length) {
              const scale = buf.readUInt32BE(q + 28);
              const dur = Number(buf.readBigUInt64BE(q + 32));
              if (scale > 0) return dur / scale;
            } else if (ver === 0 && q + 28 <= buf.length) {
              const scale = buf.readUInt32BE(q + 20);
              const dur = buf.readUInt32BE(q + 24);
              if (scale > 0) return dur / scale;
            }
            break;
          }
          q += cSize;
        }
        break;
      }
      pos += size;
    }
  } catch {} finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch {}
  }
  return 16;
}

function durationForIntro(filePath) {
  const t = readMp4DurationSeconds(filePath);
  return Number.isFinite(t) && t > 0 ? Math.max(0.5, t - 0.2) : 16;
}

// MARK: - 官方 Antigravity.exe 路径查找与更新器检测
function findAntigravityExe() {
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const env = process.env.BAILI_ANTIGRAVITY_APP;
  const list = [];
  if (env) list.push(/\.exe$/i.test(env) ? env : path.join(env, 'Antigravity.exe'));
  list.push(path.join(local, 'Programs', 'antigravity', 'Antigravity.exe'));
  list.push(path.join(local, 'Programs', 'Antigravity', 'Antigravity.exe'));
  for (const pf of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
    list.push(path.join(pf, 'Antigravity', 'Antigravity.exe'));
    list.push(path.join(pf, 'Google', 'Antigravity', 'Antigravity.exe'));
  }
  return list.find(p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) || null;
}

function isUpdaterRunning() {
  const procs = win32.listProcesses();
  for (const p of procs) {
    const n = p.name.toLowerCase();
    if (n === 'update.exe' || n.includes('antigravitysetup') || n.includes('antigravityusersetup')) {
      const exe = (win32.processPath(p.pid) || '').toLowerCase();
      if (exe.includes('antigravity')) return true;
    }
  }
  return false;
}

// MARK: - 主状态与伴侣控制器
class CompanionApp {
  constructor() {
    this.config = loadConfig();
    this.prefs = loadPrefs();
    this.displayPrefs = new DisplayPreferences();
    this.libraryDaemon = new LibraryDaemon();

    this.tray = null;
    this.trayPopup = null;
    this.settingsWin = null;

    this.show = null;
    this.menuReplay = null;
    this.waitingTimer = null;

    this.launchingFull = false;
    this.fullLaunch = false;
    this.relaunchFullOnTerminate = false;
    this.autoTakeoverPendingActivate = false;
    this.autoTakeoverHistory = [];
    this.skipAutoTakeoverUntil = 0;
    this.takeoverWatchdog = null;
    this.pendingFullUntil = 0;
    this.pendingSaveTimer = null;
    this.handoffID = randomUUID();
    this.handoffTimer = null;

    this.knownPids = new Set();
    this.pollTimer = null;

    this.builtinOrder = ['antigravity', 'baili', 'wynneceles'];
    this.names = {
      antigravity: 'Antigravity · 原版（默认）',
      baili: '白璃 · 原版',
      wynneceles: 'wynneceles · 淡紫龙娘'
    };
  }

  folder(role) { return path.join(configDir, 'Media', role); }
  selected(role) { return this.prefs['preset.' + role] || 'antigravity'; }
  setSelected(role, key) {
    this.prefs['preset.' + role] = key;
    savePrefs(this.prefs);
  }

  mediaPath(role) {
    const key = this.selected(role);
    const res = resourcesRoot();
    if (key === 'baili') {
      return path.join(res, 'runtime', role === 'intro' ? 'startup.mp4' : 'wallpaper.mp4');
    }
    if (key === 'wynneceles') {
      return path.join(res, 'wynneceles', role + '.mp4');
    }
    if (key === path.basename(key) && key !== 'antigravity') {
      const candidate = path.join(this.folder(role), key);
      if (fs.existsSync(candidate)) return candidate;
    }
    return path.join(res, 'antigravity', role + '.mp4');
  }

  get introPath() { return this.mediaPath('intro'); }
  get loopPath() { return this.mediaPath('loop'); }

  catalogList(role) {
    let local = [];
    try {
      local = fs.readdirSync(this.folder(role))
        .filter(f => /\.(mp4|mov|m4v)$/i.test(f))
        .sort();
    } catch {}
    const out = [];
    for (const key of [...this.builtinOrder, ...local]) {
      const builtin = !!this.names[key];
      const label = this.names[key] || (key.length > 37 ? key.slice(37) : key);
      out.push({key, label, builtin});
    }
    return out;
  }

  runningAntigravity() {
    return win32.antigravityMainProcesses(findAntigravityExe());
  }

  get targetRunning() { return this.runningAntigravity().length > 0; }

  getAutoStart() {
    try {
      return !!app.getLoginItemSettings({args: ['--resident']}).openAtLogin;
    } catch { return false; }
  }

  setAutoStart(enable) {
    try {
      app.setLoginItemSettings({
        openAtLogin: !!enable,
        path: process.execPath,
        args: app.isPackaged ? ['--resident'] : [path.join(__dirname, '..'), '--resident']
      });
    } catch (e) { log('设置开机自启失败: ' + e.message); }
    this.broadcastState();
  }

  uiState() {
    return {
      config: this.config,
      selected: {intro: this.selected('intro'), loop: this.selected('loop')},
      catalogs: {intro: this.catalogList('intro'), loop: this.catalogList('loop')},
      overlayActive: !!(this.show || this.menuReplay),
      targetRunning: this.targetRunning,
      connected: this.displayPrefs.hasConnectedClient,
      autoStart: this.getAutoStart()
    };
  }

  broadcastState() {
    const st = this.uiState();
    for (const w of [this.settingsWin, this.trayPopup]) {
      if (w && !w.isDestroyed()) {
        try { w.webContents.send('settings:state', st); } catch {}
      }
    }
  }

  customIntroUrlFor(key) {
    if (key && key === path.basename(key) && !this.builtinOrder.includes(key) && this.libraryDaemon.port > 0) {
      return `http://127.0.0.1:${this.libraryDaemon.port}/${this.displayPrefs.token}/custom-intro/${encodeURIComponent(key)}`;
    }
    return '';
  }

  syncDisplayPrefsFields() {
    this.displayPrefs.alpha = this.config.residualAlpha;
    this.displayPrefs.introVolume = this.config.introVolume;
    this.displayPrefs.preset = this.selected('loop');
    const introKey = this.selected('intro');
    this.displayPrefs.introPreset = introKey;
    this.displayPrefs.customIntroUrl = this.customIntroUrlFor(introKey);
  }

  runtimeEnv(playIntroInApp) {
    return {
      BAILI_HANDOFF_ID: this.handoffID,
      BAILI_NATIVE_INTRO: playIntroInApp ? '0' : '1',
      BAILI_INAPP_REPLAY: '1',
      BAILI_NATIVE_PRESET: this.selected('loop'),
      BAILI_INTRO_PRESET: this.selected('intro'),
      BAILI_INTRO_VOLUME: String(this.config.introVolume),
      BAILI_UI_PORT: String(this.displayPrefs.port || ''),
      BAILI_LIB_PORT: String(this.libraryDaemon.port || ''),
      BAILI_UI_KEY: this.displayPrefs.token,
      BAILI_UI_ALPHA: String(this.config.residualAlpha)
    };
  }

  updateConfig(patch) {
    Object.assign(this.config, patch);
    this.config.residualAlpha = Math.max(0, Math.min(1, Number(this.config.residualAlpha) || 0));
    this.config.introVolume = Math.max(0, Math.min(1, Number(this.config.introVolume) || 0));

    if (!this.config.loopBackground && this.show && this.show.phase === 'revealed') {
      this.show.finish(true);
    } else {
      this.show?.apply(this.config);
    }

    this.syncDisplayPrefsFields();
    this.displayPrefs.publish();

    clearTimeout(this.pendingSaveTimer);
    this.pendingSaveTimer = setTimeout(() => saveConfig(this.config), 150);
    this.broadcastState();
  }

  selectPreset(role, key) {
    if (!['intro', 'loop'].includes(role)) return;
    this.setSelected(role, key);
    this.syncDisplayPrefsFields();
    if (role === 'loop') {
      this.displayPrefs.revision += 1;
      this.displayPrefs.publish();
      if (!this.displayPrefs.hasConnectedClient && this.show) {
        this.previewLoop();
      }
    } else {
      this.displayPrefs.publish();
    }
    this.broadcastState();
  }

  async addAssetDialog(role) {
    if (!['intro', 'loop'].includes(role)) return;
    const res = await dialog.showOpenDialog(this.settingsWin && !this.settingsWin.isDestroyed() ? this.settingsWin : undefined, {
      title: role === 'intro' ? '选择开场视频' : '选择背景视频',
      properties: ['openFile', 'multiSelections'],
      filters: [{name: '视频文件 (MP4 / MOV / M4V)', extensions: ['mp4', 'mov', 'm4v']}]
    });
    if (res.canceled || !res.filePaths.length) return;
    try {
      const dir = this.folder(role);
      fs.mkdirSync(dir, {recursive: true});
      for (const file of res.filePaths) {
        const key = randomUUID() + '-' + path.basename(file);
        fs.copyFileSync(file, path.join(dir, key));
        this.setSelected(role, key);
        this.syncDisplayPrefsFields();
        if (role === 'loop') {
          this.displayPrefs.revision += 1;
        }
        this.displayPrefs.publish();
      }
    } catch (e) {
      dialog.showErrorBox('导入视频失败', e.message);
    }
    this.broadcastState();
  }

  async deleteImportedAsset(role, key) {
    if (!['intro', 'loop'].includes(role)) return;
    if (key !== path.basename(key) || this.builtinOrder.includes(key) || !/\.(mp4|mov|m4v)$/i.test(key)) {
      dialog.showErrorBox('无法删除', '不能删除内置素材或无效路径');
      return;
    }
    const target = path.join(this.folder(role), key);
    try {
      const st = fs.lstatSync(target);
      if (!st.isFile() || st.isSymbolicLink()) throw new Error('只能删除导入的视频文件');
      await shell.trashItem(target);
      if (this.selected(role) === key) {
        this.setSelected(role, 'antigravity');
        this.syncDisplayPrefsFields();
        if (role === 'loop') {
          this.displayPrefs.revision += 1;
        }
        this.displayPrefs.publish();
      }
      log('已将导入素材移到回收站：' + key);
    } catch (e) {
      dialog.showErrorBox('删除素材失败', e.message);
    }
    this.broadcastState();
  }

  // MARK: - 运行 launcher.mjs / attach-running.mjs / refresh-interface.mjs
  runRuntimeNode(scriptName, args = [], extraEnv = {}) {
    return new Promise(resolve => {
      const child = spawn(process.execPath, [runtimePath(scriptName), ...args], {
        cwd: path.join(resourcesRoot(), 'runtime'),
        env: nodeEnv(extraEnv),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      });
      let out = '', err = '';
      child.stdout.on('data', d => { out += String(d); });
      child.stderr.on('data', d => { err += String(d); });
      child.on('error', e => resolve({code: 1, out, err: e.message}));
      child.on('close', code => resolve({code: code ?? 1, out: out.trim(), err: err.trim()}));
    });
  }

  openOfficial() {
    const procs = this.runningAntigravity();
    if (!procs.length) return;
    const win = win32.findMainWindow(procs.map(p => p.pid));
    if (win) {
      win32.bringToFront(win.hwnd);
      return;
    }
    const exe = procs[0].exe || findAntigravityExe();
    if (exe) {
      const env = {...process.env};
      delete env.ELECTRON_RUN_AS_NODE;
      const c = spawn(exe, [], {detached: true, stdio: 'ignore', env, windowsHide: false});
      c.unref();
    }
  }

  launchPureOfficialFallback() {
    const exe = findAntigravityExe();
    if (!exe) return;
    this.skipAutoTakeoverUntil = Date.now() + 15000;
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    const c = spawn(exe, [], {detached: true, stdio: 'ignore', env, cwd: path.dirname(exe), windowsHide: false});
    c.unref();
  }

  async promptRelaunchInFullMode() {
    const procs = this.runningAntigravity();
    if (!procs.length) {
      await this.openFull();
      return;
    }
    const r = await dialog.showMessageBox({
      type: 'question',
      title: 'Antigravity · 白璃流光',
      message: '当前为原图标启动的纯净模式',
      detail: '从原图标启动且未开启自动接管时不会开启本机接口，因此仅保留外置开场动画与动态壁纸，不加载窗口内的流光输入框、桌宠与反重力设置。\n\n是否现在退出并以「完整流光模式」重新打开？\n（提示：平时直接用「Antigravity · 白璃流光」桌面快捷方式或开启自动接管，即可每次默认带完整流光与桌宠。）',
      buttons: ['以完整流光模式重开', '取消'],
      defaultId: 0,
      cancelId: 1
    });
    if (r.response !== 0) return;
    this.relaunchFullOnTerminate = true;
    this.requestCleanExitForTakeover(procs);
  }

  requestCleanExitForTakeover(procs) {
    clearTimeout(this.takeoverWatchdog);
    this.takeoverWatchdog = setTimeout(() => {
      if (!this.relaunchFullOnTerminate) return;
      log('自动接管等待原进程退出超时，取消本次重拉');
      this.relaunchFullOnTerminate = false;
      this.autoTakeoverPendingActivate = false;
    }, 8000);

    for (const p of procs) {
      const w = win32.findMainWindow(p.pid);
      if (w) win32.closeWindow(w.hwnd);
      try { process.kill(p.pid, 'SIGTERM'); } catch {}
    }
    setTimeout(() => {
      for (const p of this.runningAntigravity()) {
        const w = win32.findMainWindow(p.pid);
        if (w) win32.closeWindow(w.hwnd);
        try { process.kill(p.pid); } catch {}
      }
    }, 450);
  }

  attachToRunningProcess(port, playIntroNow = false) {
    this.libraryDaemon.whenReady(() => {
      if (!this.displayPrefs.port) return;
      this.handoffID = randomUUID();
      this.syncDisplayPrefsFields();
      this.runRuntimeNode('attach-running.mjs', ['--port', String(port)], {
        ...this.runtimeEnv(playIntroNow),
        BAILI_ATTACH_PORT: String(port)
      }).then(res => {
        if (res.out) log('[attach] ' + res.out);
        if (res.code !== 0 && res.err) log('[attach-err] ' + res.err);
        this.broadcastState();
      });
    });
  }

  refreshInterface() {
    if (!this.targetRunning || !this.displayPrefs.port) return;
    const sessionFile = path.join(stateDir, 'session.json');
    if (!fs.existsSync(sessionFile)) return;
    this.libraryDaemon.whenReady(() => {
      this.syncDisplayPrefsFields();
      this.runRuntimeNode('refresh-interface.mjs', [], this.runtimeEnv(false)).then(res => {
        if (res.out) log('[refresh] ' + res.out);
        if (res.code !== 0 && res.err) log('[refresh-err] ' + res.err);
        this.broadcastState();
      });
    });
  }

  async spawnFullProcess() {
    this.pendingFullUntil = Date.now() + 35000;
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && this.runningAntigravity().length > 0) {
      await new Promise(r => setTimeout(r, 80));
    }
    this.libraryDaemon.whenReady(() => {
      this.handoffID = randomUUID();
      this.pendingFullUntil = Date.now() + 35000;
      this.launchingFull = false;
      this.config = loadConfig();
      this.syncDisplayPrefsFields();
      this.runRuntimeNode('launcher.mjs', ['--desktop'], this.runtimeEnv(!!this.config.playIntro)).then(res => {
        if (res.out) log('[launcher] ' + res.out);
        if (res.code !== 0) {
          log('[launcher-err] code=' + res.code + ' ' + res.err);
          this.pendingFullUntil = 0;
          this.autoTakeoverPendingActivate = false;
          if (res.err) dialog.showErrorBox('Antigravity · 白璃流光启动提示', res.err);
        }
        this.broadcastState();
      });
    });
  }

  async openFull() {
    if (this.targetRunning) {
      this.openOfficial();
      return;
    }
    if (this.pendingFullUntil > Date.now() || this.launchingFull) return;
    if (!findAntigravityExe()) {
      dialog.showErrorBox('未找到 Antigravity', '未能定位官方 Antigravity.exe。\n请先安装 Antigravity，或设置环境变量 BAILI_ANTIGRAVITY_APP 指向安装目录。');
      return;
    }
    this.launchingFull = true;
    const check = await this.runRuntimeNode('launcher.mjs', ['--check-consent']);
    if (check.code === 0) {
      await this.spawnFullProcess();
      return;
    }
    if (check.code === 2) {
      const r = await dialog.showMessageBox({
        type: 'question',
        title: 'Antigravity · 白璃流光',
        message: '启用完整反重力流光并记住选择？',
        detail: '完整模式使用本机回环调试端口（127.0.0.1）加载反重力设置、素材库、音乐播放器、21 项毛玻璃控制与输入框棱镜桌宠，不修改 Antigravity 的任何安装文件。完全退出 Antigravity 后端口自动关闭。',
        buttons: ['启用', '取消'],
        defaultId: 0,
        cancelId: 1
      });
      if (r.response !== 0) {
        this.launchingFull = false;
        if (this.autoTakeoverPendingActivate) {
          this.autoTakeoverPendingActivate = false;
          this.launchPureOfficialFallback();
        }
        return;
      }
      const rem = await this.runRuntimeNode('launcher.mjs', ['--remember-risk', '--accept-local-debug-risk']);
      if (rem.code === 0) {
        await this.spawnFullProcess();
      } else {
        this.launchingFull = false;
        if (rem.err) dialog.showErrorBox('保存授权失败', rem.err);
      }
      return;
    }
    this.launchingFull = false;
    if (check.err) dialog.showErrorBox('环境校验失败', check.err);
  }

  relaunchOrOpenFullAction(playIntroOnAttach = false) {
    const procs = this.runningAntigravity();
    if (!procs.length) {
      this.openFull();
    } else if (this.displayPrefs.hasConnectedClient) {
      this.openOfficial();
    } else {
      const withPort = procs.map(p => ({p, port: win32.debugPortOf(p.cmd)})).find(x => x.port);
      if (withPort) {
        this.attachToRunningProcess(withPort.port, playIntroOnAttach);
        this.openOfficial();
      } else {
        this.promptRelaunchInFullMode();
      }
    }
  }

  openBackgroundLibrary() {
    if (this.targetRunning && !this.displayPrefs.hasConnectedClient) {
      const withPort = this.runningAntigravity().map(p => win32.debugPortOf(p.cmd)).find(Boolean);
      if (withPort) {
        this.attachToRunningProcess(withPort);
      } else {
        this.promptRelaunchInFullMode();
        return;
      }
    }
    this.displayPrefs.libraryRequest = randomUUID();
    this.displayPrefs.publish();
    if (this.targetRunning) this.openOfficial(); else this.openFull();
  }

  openGlowSettings() {
    if (this.targetRunning && !this.displayPrefs.hasConnectedClient) {
      const withPort = this.runningAntigravity().map(p => win32.debugPortOf(p.cmd)).find(Boolean);
      if (withPort) {
        this.attachToRunningProcess(withPort);
      } else {
        this.promptRelaunchInFullMode();
        return;
      }
    }
    this.displayPrefs.glowRequest = randomUUID();
    this.displayPrefs.publish();
    if (this.targetRunning) this.openOfficial(); else this.openFull();
  }

  refreshInterfaceAction() {
    if (this.targetRunning && !this.displayPrefs.hasConnectedClient) {
      const withPort = this.runningAntigravity().map(p => win32.debugPortOf(p.cmd)).find(Boolean);
      if (withPort) {
        this.attachToRunningProcess(withPort);
        return;
      }
      this.promptRelaunchInFullMode();
      return;
    }
    this.refreshInterface();
  }

  // MARK: - 外置开屏与动态壁纸浮层控制
  buildVisualConfig() {
    const visual = {...this.config};
    const introSel = this.selected('intro');
    if (introSel === 'wynneceles' || introSel.toLowerCase().endsWith('白璃_intro.mov')) {
      visual.showSubtitles = true;
      visual.subtitles = wynneSubtitles;
      visual.fadeStartSeconds = 11.4;
    } else if (introSel === 'antigravity') {
      visual.fadeStartSeconds = this.config.fadeStartSeconds;
    } else {
      visual.showSubtitles = false;
      visual.fadeStartSeconds = durationForIntro(this.introPath);
    }
    if (this.fullLaunch) visual.loopBackground = true;
    return visual;
  }

  startShow(pid, target, withIntro, exitWhenDone) {
    clearInterval(this.handoffTimer);
    const visual = this.buildVisualConfig();
    let s = null;
    s = new OverlayShow({
      pid,
      target,
      config: visual,
      withIntro,
      mode: 'show',
      introPath: this.introPath,
      loopPath: this.loopPath,
      onDone: () => {
        if (this.show === s) this.show = null;
        this.broadcastState();
        if (exitWhenDone) setTimeout(() => app.quit(), 200);
      }
    });
    this.show = s;
    this.broadcastState();

    // 完整模式下：等窗口内部背景层和流光层就绪后自动无缝交接淡出外置浮层
    if (this.fullLaunch && !exitWhenDone) {
      const expected = this.handoffID;
      const marker = path.join(stateDir, 'presented-run.txt');
      this.handoffTimer = setInterval(() => {
        if (this.show !== s || this.handoffID !== expected) {
          clearInterval(this.handoffTimer);
          return;
        }
        let markerMatch = false;
        try { markerMatch = fs.readFileSync(marker, 'utf8').trim() === expected; } catch {}
        const ready = markerMatch || this.displayPrefs.hasConnectedClient;
        if (s.phase === 'revealed' && ready) {
          clearInterval(this.handoffTimer);
          log('Antigravity 背景画面和流光层已就绪，完成无缝交接');
          s.finish(true);
        }
      }, 200);
    }
  }

  startOnCurrentWindow(withIntro, exitWhenDone) {
    if (this.show) return false;
    const procs = this.runningAntigravity();
    if (!procs.length) return false;
    const t = win32.findMainWindow(procs.map(p => p.pid));
    if (!t) return false;
    this.startShow(t.pid, t, withIntro, exitWhenDone);
    return true;
  }

  previewIntro() {
    const procs = this.runningAntigravity();
    if (!procs.length) {
      this.openFull();
      return;
    }
    // 完整流光已连接时：直接在窗口内部全屏重播开场动画（零遮挡、无任何 DPI 错位）
    if (this.displayPrefs.hasConnectedClient) {
      this.syncDisplayPrefsFields();
      this.displayPrefs.replayRequest = randomUUID();
      this.displayPrefs.publish();
      this.openOfficial();
      return;
    }
    const withPort = procs.map(p => win32.debugPortOf(p.cmd)).find(Boolean);
    if (withPort) {
      this.attachToRunningProcess(withPort, true);
      this.openOfficial();
      return;
    }
    const launchReplay = target => {
      win32.bringToFront(target.hwnd);
      this.menuReplay?.teardown();
      const visual = this.buildVisualConfig();
      let rep = null;
      rep = new OverlayShow({
        pid: target.pid,
        target,
        config: visual,
        withIntro: true,
        mode: 'replay',
        introPath: this.introPath,
        loopPath: '',
        onDone: () => {
          if (this.menuReplay === rep) this.menuReplay = null;
          this.broadcastState();
        }
      });
      this.menuReplay = rep;
      this.broadcastState();
    };

    const t = win32.findMainWindow(procs.map(p => p.pid));
    if (t && !t.iconic) {
      launchReplay(t);
    } else {
      this.openOfficial();
      setTimeout(() => {
        const t2 = win32.findMainWindow(procs.map(p => p.pid));
        if (t2) launchReplay(t2);
      }, 450);
    }
  }

  previewLoop() {
    this.show?.teardown();
    this.show = null;
    this.startOnCurrentWindow(false, false);
  }

  stopShow() {
    this.menuReplay?.finish(true);
    this.show?.finish(true);
  }

  // MARK: - 进程监听：对标 macOS NSWorkspace didLaunch / didTerminate
  startProcessMonitor() {
    for (const p of this.runningAntigravity()) this.knownPids.add(p.pid);
    this.pollTimer = setInterval(() => this.pollProcesses(), 350);
  }

  pollProcesses() {
    const current = this.runningAntigravity();
    const curIds = new Set(current.map(p => p.pid));

    for (const p of current) {
      if (!this.knownPids.has(p.pid)) {
        this.knownPids.add(p.pid);
        this.onAntigravityLaunched(p);
      }
    }

    let anyExited = false;
    for (const oldPid of [...this.knownPids]) {
      if (!curIds.has(oldPid)) {
        this.knownPids.delete(oldPid);
        anyExited = true;
      }
    }
    if (anyExited && curIds.size === 0) {
      this.onAntigravityAllTerminated();
    }
  }

  onAntigravityLaunched(proc) {
    const pid = proc.pid;
    let isFull = this.pendingFullUntil > Date.now();
    this.pendingFullUntil = 0;
    this.config = loadConfig();

    if (!isFull) {
      const existingPort = win32.debugPortOf(proc.cmd);
      if (existingPort) {
        log(`检测到 Antigravity pid=${pid} 已带调试端口 port=${existingPort}，免重启直接挂载完整流光`);
        isFull = true;
        this.attachToRunningProcess(existingPort);
      } else if (this.config.autoTakeover && Date.now() >= this.skipAutoTakeoverUntil && !isUpdaterRunning()) {
        const now = Date.now();
        this.autoTakeoverHistory = this.autoTakeoverHistory.filter(t => now - t <= 60000);
        if (this.autoTakeoverHistory.length < 2) {
          this.autoTakeoverHistory.push(now);
          log(`检测到从原图标启动 pid=${pid}（无调试接口），启动自动接管切换至完整流光模式`);
          clearInterval(this.waitingTimer);
          this.show?.teardown();
          this.relaunchFullOnTerminate = true;
          this.autoTakeoverPendingActivate = true;
          this.requestCleanExitForTakeover([proc]);
          return;
        } else {
          log('60 秒内自动接管已触发 2 次，本次降级为外置壁纸模式避免循环重启');
        }
      }
    }

    this.fullLaunch = isFull;
    log(`检测到 Antigravity 启动 pid=${pid}，完整流光=${this.fullLaunch} 开屏=${this.config.playIntro} 循环背景=${this.config.loopBackground} 自动接管=${this.config.autoTakeover}`);
    this.broadcastState();

    // 完整流光模式下，开场动画与动态壁纸均由窗口内部流光引擎直接无缝播放，无需叠加外置浮层
    if (this.fullLaunch) {
      this.show?.teardown();
      if (this.autoTakeoverPendingActivate) {
        const deadline = Date.now() + 20000;
        clearInterval(this.waitingTimer);
        this.waitingTimer = setInterval(() => {
          const t = win32.findMainWindow(pid);
          if (t && !t.iconic) {
            clearInterval(this.waitingTimer);
            this.autoTakeoverPendingActivate = false;
            win32.bringToFront(t.hwnd);
          } else if (Date.now() > deadline || !win32.isProcessAlive(pid)) {
            clearInterval(this.waitingTimer);
            this.autoTakeoverPendingActivate = false;
          }
        }, 80);
      }
      return;
    }

    if (!this.config.playIntro && !this.config.loopBackground) return;
    this.show?.teardown();
    const withIntro = this.config.playIntro;
    const deadline = Date.now() + 35000;
    clearInterval(this.waitingTimer);
    this.waitingTimer = setInterval(() => {
      const t = win32.findMainWindow(pid);
      if (t && !t.iconic) {
        clearInterval(this.waitingTimer);
        if (this.autoTakeoverPendingActivate) {
          this.autoTakeoverPendingActivate = false;
          win32.bringToFront(t.hwnd);
        }
        this.startShow(pid, t, withIntro, false);
      } else if (Date.now() > deadline || !win32.isProcessAlive(pid)) {
        clearInterval(this.waitingTimer);
        log('等不到 Antigravity 主窗口，放弃这次');
      }
    }, 50);
  }

  onAntigravityAllTerminated() {
    const delay = this.relaunchFullOnTerminate ? 150 : 350;
    setTimeout(() => {
      if (this.targetRunning) return;
      clearTimeout(this.takeoverWatchdog);
      this.takeoverWatchdog = null;
      const shouldRelaunch = this.relaunchFullOnTerminate;
      this.relaunchFullOnTerminate = false;
      this.displayPrefs.libraryRequest = '';
      this.displayPrefs.glowRequest = '';
      this.pendingFullUntil = 0;
      clearInterval(this.waitingTimer);
      this.menuReplay?.teardown();
      this.show?.teardown();
      this.broadcastState();
      if (shouldRelaunch) {
        this.openFull();
      }
    }, delay);
  }

  // MARK: - 托盘与设置窗口
  setupTray() {
    let img = nativeImage.createFromPath(trayIconPath());
    if (img.isEmpty()) img = nativeImage.createFromPath(iconPath());
    this.tray = new Tray(img.resize({width: 16, height: 16}));
    this.tray.setToolTip('Antigravity · 白璃流光');

    this.tray.on('click', (_e, bounds) => this.toggleTrayPopup(bounds));
    this.tray.on('right-click', (_e, bounds) => this.toggleTrayPopup(bounds));
    this.tray.on('double-click', () => {
      this.hideTrayPopup();
      this.openSettings();
    });
  }

  ensureTrayPopup() {
    if (this.trayPopup && !this.trayPopup.isDestroyed()) return this.trayPopup;
    this.trayPopup = new BrowserWindow({
      width: 288,
      height: 500,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload-tray.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    this.trayPopup.on('blur', () => this.hideTrayPopup());
    this.trayPopup.loadFile(path.join(__dirname, 'renderer', 'tray-popup.html')).catch(() => {});
    return this.trayPopup;
  }

  toggleTrayPopup(bounds) {
    const pop = this.ensureTrayPopup();
    if (pop.isVisible()) {
      this.hideTrayPopup();
      return;
    }
    this.broadcastState();
    const cursor = (bounds && bounds.x) ? {x: bounds.x, y: bounds.y} : screen.getCursorScreenPoint();
    const disp = screen.getDisplayNearestPoint(cursor);
    const wa = disp.workArea;
    const [w, h] = pop.getSize();
    const x = Math.max(wa.x + 6, Math.min(cursor.x - Math.round(w / 2), wa.x + wa.width - w - 6));
    const y = Math.max(wa.y + 6, Math.min(cursor.y - h - 8, wa.y + wa.height - h - 6));
    pop.setPosition(x, y);
    pop.show();
    pop.focus();
  }

  hideTrayPopup() {
    if (this.trayPopup && !this.trayPopup.isDestroyed() && this.trayPopup.isVisible()) {
      this.trayPopup.hide();
    }
  }

  openSettings() {
    this.config = loadConfig();
    if (!this.settingsWin || this.settingsWin.isDestroyed()) {
      this.settingsWin = new BrowserWindow({
        width: 396,
        height: 610,
        resizable: false,
        minimizable: true,
        maximizable: false,
        title: '反重力设置 · Antigravity 白璃流光',
        icon: iconPath(),
        autoHideMenuBar: true,
        show: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload-settings.js'),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      this.settingsWin.setMenuBarVisibility(false);
      this.settingsWin.once('ready-to-show', () => {
        this.settingsWin.show();
        this.settingsWin.focus();
      });
      this.settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html')).catch(() => {});
    } else {
      this.broadcastState();
      if (this.settingsWin.isMinimized()) this.settingsWin.restore();
      this.settingsWin.show();
      this.settingsWin.focus();
    }
  }

  handleAction(act) {
    switch (act) {
      case 'open-full': this.relaunchOrOpenFullAction(); break;
      case 'open-library': this.openBackgroundLibrary(); break;
      case 'open-glow': this.openGlowSettings(); break;
      case 'refresh-interface': this.refreshInterfaceAction(); break;
      case 'preview-intro': this.previewIntro(); break;
      case 'preview-loop': this.previewLoop(); break;
      case 'stop-show': this.stopShow(); break;
      case 'open-settings': this.openSettings(); break;
      case 'enable-autostart': this.setAutoStart(true); break;
      case 'disable-autostart': this.setAutoStart(false); break;
      case 'quit': this.quit(); break;
    }
  }

  registerIpc() {
    ipcMain.handle('settings:get-state', () => this.uiState());
    ipcMain.on('settings:update', (_e, patch) => this.updateConfig(patch));
    ipcMain.on('settings:select-preset', (_e, {role, key}) => this.selectPreset(role, key));
    ipcMain.on('settings:add-asset', (_e, role) => this.addAssetDialog(role));
    ipcMain.on('settings:delete-asset', (_e, {role, key}) => this.deleteImportedAsset(role, key));
    ipcMain.on('settings:action', (_e, act) => this.handleAction(act));

    ipcMain.on('tray:action', (_e, act) => {
      this.hideTrayPopup();
      this.handleAction(act);
    });
    ipcMain.on('tray:add-asset', (_e, role) => {
      this.hideTrayPopup();
      this.addAssetDialog(role);
    });
    ipcMain.on('tray:close', () => this.hideTrayPopup());
    ipcMain.on('tray:resize', (_e, h) => {
      if (!this.trayPopup || this.trayPopup.isDestroyed()) return;
      const height = Math.max(240, Math.min(680, Math.ceil(Number(h) || 500) + 4));
      const bounds = this.trayPopup.getBounds();
      if (Math.abs(bounds.height - height) < 2) return;
      const disp = screen.getDisplayNearestPoint({x: bounds.x, y: bounds.y});
      const wa = disp.workArea;
      const newY = Math.max(wa.y + 6, Math.min(bounds.y + (bounds.height - height), wa.y + wa.height - height - 6));
      this.trayPopup.setBounds({x: bounds.x, y: newY, width: bounds.width, height});
    });
  }

  async boot() {
    if (previewOnly || loopOnlyPreview) {
      const ok = this.startOnCurrentWindow(!loopOnlyPreview, true);
      if (!ok) {
        log('没找到正在运行的 Antigravity 窗口');
        app.exit(1);
      }
      return;
    }

    fs.mkdirSync(configDir, {recursive: true});
    this.registerIpc();

    this.displayPrefs.alpha = this.config.residualAlpha;
    this.displayPrefs.preset = this.selected('loop');
    this.displayPrefs.onReplayRequested = () => this.previewIntro();
    this.displayPrefs.onAllClientsDisconnected = () => {
      this.broadcastState();
      setTimeout(() => {
        if (this.targetRunning && !this.displayPrefs.hasConnectedClient) {
          this.refreshInterface();
        }
      }, 1400);
    };
    await this.displayPrefs.start();
    this.libraryDaemon.start(this.displayPrefs.token);
    this.libraryDaemon.whenReady(() => {
      this.syncDisplayPrefsFields();
      this.displayPrefs.publish();
    });

    this.setupTray();
    this.ensureTrayPopup();
    this.startProcessMonitor();

    const isResident = argv.includes('--resident');
    const isSettings = argv.includes('--settings');

    if (!isResident && !isSettings) {
      if (this.targetRunning) {
        const procs = this.runningAntigravity();
        const hasPort = procs.some(p => win32.debugPortOf(p.cmd));
        this.relaunchOrOpenFullAction(!!this.config.playIntro);
        if (!hasPort && (this.config.playIntro || this.config.loopBackground) && !this.show && !this.displayPrefs.hasConnectedClient) {
          this.startOnCurrentWindow(!!this.config.playIntro, false);
        }
      } else {
        this.openFull();
      }
    } else if (this.targetRunning && !this.displayPrefs.hasConnectedClient) {
      const withPort = this.runningAntigravity().map(p => win32.debugPortOf(p.cmd)).find(Boolean);
      if (withPort) {
        log(`常驻启动发现运行中的 Antigravity 已开启调试端口 port=${withPort}，自动恢复流光连接`);
        this.attachToRunningProcess(withPort);
      }
    }

    log(`Windows 常驻启动，开屏=${this.config.playIntro} 循环背景=${this.config.loopBackground} 自动接管=${this.config.autoTakeover}`);
    if (isSettings) this.openSettings();
  }

  onSecondInstance(secondArgs) {
    if (secondArgs.includes('--settings')) {
      this.openSettings();
    } else if (secondArgs.includes('--refresh-interface')) {
      this.refreshInterface();
    } else if (secondArgs.includes('--replay') || secondArgs.includes('--preview')) {
      this.previewIntro();
    } else if (secondArgs.includes('--open-glow')) {
      this.openGlowSettings();
    } else if (!secondArgs.includes('--resident')) {
      this.relaunchOrOpenFullAction();
    }
  }

  quit() {
    clearInterval(this.pollTimer);
    clearInterval(this.waitingTimer);
    clearInterval(this.handoffTimer);
    this.menuReplay?.teardown();
    this.show?.teardown();
    this.libraryDaemon.stop();
    this.displayPrefs.stop();
    try { this.tray?.destroy(); } catch {}
    app.exit(0);
  }
}

// 保持后台托盘常驻，关闭设置窗口不退出程序
app.on('window-all-closed', () => {});

const companion = new CompanionApp();

app.on('second-instance', (_event, commandLine) => {
  companion.onSecondInstance(commandLine);
});

app.on('before-quit', () => {
  companion.libraryDaemon.stop();
  companion.displayPrefs.stop();
});

app.whenReady().then(() => {
  if (refreshCli) {
    // 若当前没有常驻实例，直接执行一次界面刷新脚本后退出
    companion.runRuntimeNode('refresh-interface.mjs').finally(() => app.exit(0));
    return;
  }
  companion.boot();
});
