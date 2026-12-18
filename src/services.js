'use strict';
// 本机回环同步通道（对应 main.swift DisplayPreferences）与流式素材库服务（LibraryDaemon）
const {randomUUID} = require('crypto');
const {spawn} = require('child_process');
const path = require('path');
const {WebSocketServer} = require('ws');
const {log, resourcesRoot} = require('./common');

class DisplayPreferences {
  constructor() {
    this.token = randomUUID().toUpperCase();
    this.clients = new Set();
    this.alpha = 0.25;
    this.introVolume = 1.0;
    this.preset = 'antigravity';
    this.introPreset = 'antigravity';
    this.customIntroUrl = '';
    this.revision = 0;
    this.libraryRequest = '';
    this.glowRequest = '';
    this.replayRequest = '';
    this.onAllClientsDisconnected = null;
    this.onReplayRequested = null;
    this.port = null;
  }

  start() {
    return new Promise(resolve => {
      const wss = new WebSocketServer({host: '127.0.0.1', port: 0, maxPayload: 512, perMessageDeflate: false});
      this.wss = wss;
      wss.on('listening', () => { this.port = wss.address().port; log('同步通道已就绪 port=' + this.port); resolve(this.port); });
      wss.on('error', e => { log('同步通道失败：' + e.message); resolve(null); });
      wss.on('connection', ws => {
        let authed = false;
        const kill = setTimeout(() => { if (!authed) ws.terminate(); }, 3000);
        ws.on('message', (data, isBinary) => {
          const text = isBinary ? '' : String(data).trim();
          if (!authed) {
            if (text !== this.token) { ws.terminate(); return; }
            authed = true; clearTimeout(kill);
            this.clients.add(ws);
            this.send(ws);
            return;
          }
          if (text === 'replay') this.onReplayRequested?.();
        });
        const drop = () => {
          clearTimeout(kill);
          const had = this.clients.delete(ws);
          if (had && this.clients.size === 0) this.onAllClientsDisconnected?.();
        };
        ws.on('close', drop);
        ws.on('error', drop);
      });
    });
  }

  send(ws) {
    try {
      ws.send(JSON.stringify({
        alpha: this.alpha,
        introVolume: this.introVolume,
        preset: this.preset,
        introPreset: this.introPreset,
        customIntroUrl: this.customIntroUrl,
        revision: this.revision,
        libraryRequest: this.libraryRequest,
        glowRequest: this.glowRequest,
        replayRequest: this.replayRequest
      }));
    } catch { try { ws.terminate(); } catch {} }
  }

  publish() { for (const c of this.clients) this.send(c); }
  get hasConnectedClient() { return this.clients.size > 0; }
  stop() { try { this.wss?.close(); } catch {} }
}

// 以 Electron 自带的 Node 运行 runtime 脚本，无需另装 Node.js
function nodeEnv(extra = {}) {
  return {...process.env, ELECTRON_RUN_AS_NODE: '1', ...extra};
}
function runtimePath(name) { return path.join(resourcesRoot(), 'runtime', name); }

class LibraryDaemon {
  constructor() { this.port = 0; this.waiters = []; this.proc = null; }

  start(token) {
    const script = runtimePath('library-server.mjs');
    const p = spawn(process.execPath, [script], {
      env: nodeEnv({BAILI_UI_KEY: token}),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });
    this.proc = p;
    let buf = '';
    p.stdout.on('data', d => {
      if (this.port) return;
      buf += String(d);
      const line = buf.split(/\r?\n/)[0];
      const n = Number(line);
      if (buf.includes('\n') && Number.isInteger(n) && n > 0) {
        this.port = n;
        log('素材库与内置视频流回环服务已就绪 port=' + n);
        const pending = this.waiters; this.waiters = [];
        pending.forEach(f => f());
      }
    });
    p.stderr.on('data', d => log('[library] ' + String(d).trim()));
    p.on('error', e => log('启动素材库服务失败：' + e.message));
    p.on('exit', code => { log('素材库服务退出 code=' + code); this.port = 0; this.proc = null; });
  }

  whenReady(block, timeout = 1200) {
    if (this.port > 0) { block(); return; }
    let fired = false;
    const fire = () => { if (!fired) { fired = true; block(); } };
    this.waiters.push(fire);
    setTimeout(fire, timeout);
  }

  stop() {
    try { this.proc?.stdin.end(); } catch {}
    try { this.proc?.kill(); } catch {}
    this.proc = null;
  }
}

module.exports = {DisplayPreferences, LibraryDaemon, nodeEnv, runtimePath};
