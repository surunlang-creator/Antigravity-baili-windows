'use strict';
// Windows 外置无激活透明浮层控制器（严格对标 macOS main.swift 的 Show 与 IntroReplay）
const path = require('path');
const {pathToFileURL} = require('url');
const {BrowserWindow, ipcMain, screen} = require('electron');
const win32 = require('./win32');
const {log} = require('./common');

const activeShows = new Map(); // webContents.id -> OverlayShow
const skipOwners = new Map();  // skipWin.webContents.id -> OverlayShow

ipcMain.on('overlay:phase', (e, data) => {
  const s = activeShows.get(e.sender.id);
  if (s) s._onPhase(data);
});
ipcMain.on('overlay:log', (_e, msg) => log(msg));
ipcMain.on('overlay:skip-clicked', e => {
  const s = skipOwners.get(e.sender.id);
  if (s) s.skipIntro();
});

function dipRect(phys) {
  return screen.screenToDipRect(null, {
    x: Math.round(phys.x),
    y: Math.round(phys.y),
    width: Math.max(100, Math.round(phys.width)),
    height: Math.max(100, Math.round(phys.height))
  });
}

function skipPhysRect(phys) {
  const disp = screen.getDisplayNearestPoint({x: Math.round(phys.x + phys.width / 2), y: Math.round(phys.y + 40)});
  const s = disp?.scaleFactor || 1;
  const w = Math.round(96 * s);
  const h = Math.round(32 * s);
  return {
    x: Math.round(phys.x + phys.width - w - 18 * s),
    y: Math.round(phys.y + 48 * s),
    width: w,
    height: h
  };
}

class OverlayShow {
  /**
   * @param {object} opts
   * @param {number} opts.pid
   * @param {object} opts.target - {hwnd, rect}
   * @param {object} opts.config
   * @param {boolean} opts.withIntro
   * @param {'show'|'replay'} [opts.mode='show']
   * @param {string} opts.introPath
   * @param {string} opts.loopPath
   * @param {() => void} opts.onDone
   */
  constructor(opts) {
    this.pid = opts.pid;
    this.targetHwnd = opts.target.hwnd;
    this.config = {...opts.config};
    this.withIntro = !!opts.withIntro;
    this.mode = opts.mode || 'show';
    this.introUrl = opts.introPath ? pathToFileURL(opts.introPath).href : '';
    this.loopUrl = opts.loopPath ? pathToFileURL(opts.loopPath).href : '';
    this.onDone = opts.onDone;

    this.phase = this.withIntro ? 'intro' : 'revealed';
    this.closed = false;
    this.lastRect = null;
    this.followTimer = null;

    const r = opts.target.rect;
    const dip = dipRect(r);
    this.overlay = new BrowserWindow({
      x: dip.x,
      y: dip.y,
      width: dip.width,
      height: dip.height,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      show: false,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      skipTaskbar: true,
      hasShadow: false,
      roundedCorners: false,
      webPreferences: {
        preload: path.join(__dirname, 'preload-overlay.js'),
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required'
      }
    });

    // 永远鼠标穿透，绝不拦截或冻结用户对 Antigravity 主窗口的任何操作
    this.overlay.setIgnoreMouseEvents(true);
    this.overlayHwnd = win32.hwndOf(this.overlay);
    win32.addNoActivate(this.overlayHwnd);
    win32.setOwner(this.overlayHwnd, this.targetHwnd);

    this.wcId = this.overlay.webContents.id;
    activeShows.set(this.wcId, this);

    this.skipWin = null;
    this.skipHwnd = 0;
    this.skipWcId = 0;

    if (this.withIntro) {
      const sp = screen.screenToDipRect(null, skipPhysRect(r));
      this.skipWin = new BrowserWindow({
        x: sp.x,
        y: sp.y,
        width: sp.width,
        height: sp.height,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        show: false,
        focusable: false,
        resizable: false,
        movable: false,
        skipTaskbar: true,
        hasShadow: false,
        webPreferences: {
          preload: path.join(__dirname, 'preload-skip.js'),
          contextIsolation: true,
          nodeIntegration: false
        }
      });
      this.skipHwnd = win32.hwndOf(this.skipWin);
      win32.addNoActivate(this.skipHwnd);
      win32.setOwner(this.skipHwnd, this.overlayHwnd);
      this.skipWcId = this.skipWin.webContents.id;
      skipOwners.set(this.skipWcId, this);
      this.skipWin.loadFile(path.join(__dirname, 'renderer', 'skip.html')).catch(() => {});
    }

    this.overlay.webContents.once('did-finish-load', () => {
      if (this.closed) return;
      this.place(opts.target.rect, true);
      this.overlay.webContents.send('overlay:init', {
        config: this.config,
        mode: this.mode,
        withIntro: this.withIntro,
        introUrl: this.introUrl,
        loopUrl: this.loopUrl
      });
    });

    this.overlay.loadFile(path.join(__dirname, 'renderer', 'overlay.html')).catch(err => {
      log('加载浮层页面失败: ' + err.message);
      this.teardown();
    });

    log(this.withIntro
      ? `开始播放${this.mode === 'replay' ? '单次重播' : ''}开屏动画，Antigravity 窗口 hwnd=${this.targetHwnd} (${r.width}x${r.height})`
      : `直接开启循环背景，Antigravity 窗口 hwnd=${this.targetHwnd}`);

    this.followTimer = setInterval(() => this.follow(), 16);
  }

  _onPhase(data) {
    if (this.closed) return;
    if (data.phase === 'first-frame') {
      if (this.skipWin && !this.skipWin.isDestroyed() && this.phase === 'intro') {
        const r = this.lastRect;
        if (r) win32.placeWindow(this.skipHwnd, skipPhysRect(r), true);
      }
    } else if (data.phase === 'revealed') {
      this.phase = 'revealed';
      this._hideSkip();
    } else if (data.phase === 'ending') {
      this.phase = 'ending';
      this._hideSkip();
    } else if (data.phase === 'done') {
      this.teardown();
    }
  }

  _hideSkip() {
    if (this.skipWin && !this.skipWin.isDestroyed()) {
      try { this.skipWin.hide(); } catch {}
    }
  }

  place(r, forceShow = false) {
    if (!r || this.closed) return;
    const same = this.lastRect &&
      this.lastRect.x === r.x && this.lastRect.y === r.y &&
      this.lastRect.width === r.width && this.lastRect.height === r.height;
    if (!same || forceShow) {
      this.lastRect = {...r};
      win32.placeWindow(this.overlayHwnd, r, forceShow);
      if (this.skipWin && !this.skipWin.isDestroyed() && this.phase === 'intro') {
        win32.placeWindow(this.skipHwnd, skipPhysRect(r), false);
      }
    }
  }

  follow() {
    if (this.closed || this.phase === 'done') return;
    let st = win32.windowState(this.targetHwnd);
    if (!st || !st.visible) {
      const next = win32.findMainWindow(this.pid);
      if (next) {
        this.targetHwnd = next.hwnd;
        win32.setOwner(this.overlayHwnd, this.targetHwnd);
        st = win32.windowState(this.targetHwnd);
      }
    }
    if (!st || !st.visible || st.iconic || st.cloaked || !st.rect || st.rect.width < 160 || st.rect.height < 120) {
      if (!this.overlay.isDestroyed() && this.overlay.isVisible()) {
        this._hideSkip();
        this.overlay.hide();
      }
      if (!win32.isProcessAlive(this.pid)) {
        this.teardown();
      }
      return;
    }

    const wasHidden = !this.overlay.isDestroyed() && !this.overlay.isVisible();
    this.place(st.rect, wasHidden);
    if (wasHidden && this.skipWin && !this.skipWin.isDestroyed() && this.phase === 'intro') {
      win32.placeWindow(this.skipHwnd, skipPhysRect(st.rect), true);
    }
  }

  apply(config) {
    this.config = {...config};
    if (this.closed || this.phase === 'ending' || this.phase === 'done') return;
    if (!this.overlay.isDestroyed()) {
      this.overlay.webContents.send('overlay:apply', this.config);
    }
  }

  skipIntro() {
    if (this.closed || this.phase !== 'intro') return;
    this._hideSkip();
    if (!this.overlay.isDestroyed()) {
      this.overlay.webContents.send('overlay:finish', {skip: true});
    }
  }

  finish(fast = false) {
    if (this.closed || this.phase === 'ending' || this.phase === 'done') return;
    this.phase = 'ending';
    this._hideSkip();
    if (!this.overlay.isDestroyed()) {
      this.overlay.webContents.send('overlay:finish', {fast: !!fast});
      setTimeout(() => this.teardown(), (fast ? 350 : 1000) + 250);
    } else {
      this.teardown();
    }
  }

  teardown() {
    if (this.closed) return;
    this.closed = true;
    this.phase = 'done';
    if (this.followTimer) { clearInterval(this.followTimer); this.followTimer = null; }
    activeShows.delete(this.wcId);
    if (this.skipWcId) skipOwners.delete(this.skipWcId);

    if (this.skipWin && !this.skipWin.isDestroyed()) {
      try { win32.setOwner(this.skipHwnd, 0); } catch {}
      try { this.skipWin.destroy(); } catch {}
    }
    this.skipWin = null;

    if (this.overlay && !this.overlay.isDestroyed()) {
      try { win32.setOwner(this.overlayHwnd, 0); } catch {}
      try { this.overlay.destroy(); } catch {}
    }
    this.overlay = null;

    const done = this.onDone;
    this.onDone = null;
    if (done) {
      try { done(); } catch {}
    }
  }
}

module.exports = {OverlayShow};
