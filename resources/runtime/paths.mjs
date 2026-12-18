// 统一的本机数据目录（Windows: %APPDATA%；macOS: ~/Library/Application Support）
import {homedir} from 'node:os';
import {join} from 'node:path';

const isWin = process.platform === 'win32';
const base = isWin
  ? (process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'))
  : join(homedir(), 'Library', 'Application Support');

// 启动器 / 会话 / 授权记录
export const stateDir = join(base, 'Antigravity-Baili-Glow');
// 原生伴侣程序配置、导入素材与素材库
export const appSupportDir = join(base, 'BailiAntigravityGlow');
export const customIntroDir = join(appSupportDir, 'Media', 'intro');
export const customLoopDir = join(appSupportDir, 'Media', 'loop');
