'use strict';
// 公共路径、配置与日志（对应 macOS main.swift 的 Config / log）
const fs = require('fs');
const path = require('path');
const os = require('os');
const {app} = require('electron');

const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const configDir = path.join(appData, 'BailiAntigravityGlow');          // 原 ~/Library/Application Support/BailiAntigravityGlow
const stateDir = path.join(appData, 'Antigravity-Baili-Glow');          // 原 ~/Library/Application Support/Antigravity-Baili-Glow
const logDir = path.join(configDir, 'logs');
const logFile = path.join(logDir, 'BailiAntigravityGlow.log');

function resourcesRoot() {
  return app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', 'resources');
}
function iconPath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(__dirname, '..', 'build', 'icon.ico');
}
function trayIconPath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'tray.png') : path.join(__dirname, '..', 'build', 'tray.png');
}

fs.mkdirSync(logDir, {recursive: true});

function pad(n, w = 2) { return String(n).padStart(w, '0'); }
function log(msg) {
  const d = new Date();
  const ts = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
  const line = `${ts} ${msg}\n`;
  try {
    const st = fs.statSync(logFile);
    if (st.size > 4 * 1024 * 1024) fs.renameSync(logFile, logFile + '.old');
  } catch {}
  try { fs.appendFileSync(logFile, line); } catch {}
  if (!app.isPackaged) process.stdout.write(line);
}

// 默认参数与参考程序 AntigravityBootAnimation 1.2.0 严格对齐
const defaultSubtitles = [
  {text: 'Where twin stars align, my blades carve a new horizon.', start: 2.68, end: 6.86},
  {text: 'Ready to rewrite the universe?', start: 8.0, end: 10.2}
];
const wynneSubtitles = [
  {text: 'Every answer... is already in my hand.', start: 3.2, end: 7.2},
  {text: 'All I lack... is your question.', start: 8.65, end: 11.6}
];
const defaults = {
  playIntro: true,
  loopBackground: true,
  autoTakeover: true,
  fadeStartSeconds: 12.93,
  fadeDurationSeconds: 1.2,
  residualAlpha: 0.25,
  introVolume: 1.0,
  showSubtitles: false,
  subtitleFadeSeconds: 0.5,
  subtitleWidthRatio: 0.6,
  subtitles: defaultSubtitles
};

const configFile = path.join(configDir, 'config.json');
const clamp01 = v => Math.max(0, Math.min(1, Number(v)));

function sortKeys(o) {
  return Object.keys(o).sort().reduce((a, k) => { a[k] = o[k]; return a; }, {});
}

function loadConfig() {
  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(configFile, 'utf8')) || {}; } catch {}
  const c = {...defaults};
  for (const k of Object.keys(defaults)) {
    if (raw[k] === undefined || raw[k] === null) continue;
    if (typeof raw[k] !== typeof defaults[k] && !(Array.isArray(defaults[k]) && Array.isArray(raw[k]))) continue;
    c[k] = raw[k];
  }
  if (raw.playIntro === undefined && typeof raw.enabled === 'boolean') c.playIntro = raw.enabled;
  c.residualAlpha = clamp01(c.residualAlpha);
  c.introVolume = clamp01(c.introVolume);
  saveConfig(c);
  return c;
}

function saveConfig(c) {
  try {
    fs.mkdirSync(configDir, {recursive: true});
    const out = {};
    for (const k of Object.keys(defaults)) out[k] = c[k];
    fs.writeFileSync(configFile, JSON.stringify(sortKeys(out), null, 2));
  } catch (e) { log('保存配置失败：' + e.message); }
}

// 原 UserDefaults 中的 preset.intro / preset.loop
const prefsFile = path.join(configDir, 'preferences.json');
function loadPrefs() {
  try { return JSON.parse(fs.readFileSync(prefsFile, 'utf8')) || {}; } catch { return {}; }
}
function savePrefs(p) {
  try { fs.mkdirSync(configDir, {recursive: true}); fs.writeFileSync(prefsFile, JSON.stringify(p, null, 2)); } catch {}
}

module.exports = {
  configDir, stateDir, logDir, logFile, resourcesRoot, iconPath, trayIconPath,
  log, defaults, wynneSubtitles, loadConfig, saveConfig, loadPrefs, savePrefs
};
