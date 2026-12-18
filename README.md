# Antigravity · 白璃流光（Windows 外观伴侣）

> 原版 macOS 项目 [surunlang-creator/Antigravity-baili-macos](https://github.com/surunlang-creator/Antigravity-baili-macos) 的 **1:1 完整功能 Windows 移植版**。  
> **绝不修改官方 `Antigravity.exe` 及其安装目录下的任何文件**，完全退出 Antigravity 后一切恢复纯净。

---

## 功能完整复刻清单

1. **无遮挡外置开场动画 & 循环动态壁纸浮层（Win32 DWM 原生窗口跟随）**
   - 首帧解码前透明等待，彻底杜绝黑屏闪烁遮挡；
   - 鼠标事件全程穿透（`WS_EX_NOACTIVATE` + `setIgnoreMouseEvents`），永不冻结对 Antigravity 主窗口的点击与输入；仅右上角胶囊「跳过动画 ›」响应点击；
   - 通过 Win32 从属窗口（Owner Window）与 `DwmGetWindowAttribute` 60fps 紧贴 Antigravity 主窗口移动、缩放、最小化与切换，绝不遮挡其他前台软件；
   - 内置三套完整视频预设：**Antigravity · 原版（默认）**、**白璃 · 原版**、**wynneceles · 淡紫龙娘**（含斜体双语开场字幕时间轴），并支持任意导入本地 `MP4 / MOV / M4V` 开场或循环背景视频及移至回收站。

2. **完整流光模式（本机回环 `127.0.0.1` 调试接口挂载）**
   - **21 项毛玻璃与界面外观控制**（窗口右上角可拖拽「反重力设置」悬浮栏 / 快捷键 `Ctrl+Alt+B`）；
   - **流式素材库与内置音乐播放器**（基于常驻 `LibraryDaemon` HTTP `206 Range` 零内存流式传输视频与音乐）；
   - **输入框莫奈七彩棱镜流光、互动桌宠（白璃等）与推理档位滑条**（快捷键 `Ctrl+Alt+G`）；
   - **原生配置持久化**：自动通过 `window.nativeStorage` 跨会话保存所有自定义外观、音乐列表与桌宠状态。

3. **点原图标启动自动无缝接管 & 已开端口免重启挂载**
   - 系统托盘后台常驻监听：当用户直接点击官方 `Antigravity` 图标启动时，自动平滑接管并以完整流光模式重拉（带 60 秒防循环保护与官方 `Update.exe` 更新避让，也可随时在托盘勾选关闭）；
   - 若检测到运行中的 Antigravity 已开启调试端口，免重启直接挂载完整流光；
   - 外置浮层与窗口内壁纸在渲染就绪后自动完成无缝淡出交接。

4. **Windows 系统托盘菜单 & 独立设置窗口**
   - 右下角托盘弹出现代化浅/深色自适应菜单：实时拖动调节「背景不透明度」与「开屏音量」、一键切换开场/背景预设、播放单次开屏、开关外置壁纸、打开素材库与流光桌宠设置、设置开机自启。

---

## 目录结构

```text
Antigravity-baili-windows/
├── build/
│   ├── antigravity.icns        # 原版高精度图标源
│   ├── make-icon.mjs           # 生成 Windows 多尺寸 icon.ico 与 tray.png
│   ├── icon.ico
│   └── tray.png
├── resources/
│   ├── antigravity/            # Antigravity 原版 intro.mp4 & loop.mp4
│   ├── wynneceles/             # wynneceles 淡紫龙娘 intro.mp4 & loop.mp4
│   └── runtime/                # 完整流光核心运行时与 Windows 平台校验适配层
│       ├── platform-win32.mjs  # Authenticode 签名校验、SID 校验、回环端口进程核验
│       ├── paths.mjs           # Windows %APPDATA% 数据目录映射
│       ├── launcher.mjs        # 完整流光启动器
│       ├── attach-running.mjs  # 运行中进程免重启挂载器
│       ├── refresh-interface.mjs
│       ├── library-server.mjs  # HTTP 206 Range 流式素材库服务
│       ├── asset-server.mjs
│       ├── integration.mjs     # 21 项毛玻璃、素材库、音乐播放器注入层
│       └── dsh/                # 输入框棱镜流光、桌宠与推理滑条
├── src/
│   ├── main.js                 # Electron 常驻托盘主进程、自动接管与生命周期
│   ├── win32.js                # Koffi Win32 API（窗口句柄定位、DWM 边框、Owner 绑定）
│   ├── overlay.js              # 外置透明视频浮层与「跳过动画」子窗口管理
│   ├── services.js             # WebSocket 实时偏好同步通道 & LibraryDaemon 守护
│   ├── common.js               # 配置读写 (%APPDATA%\BailiAntigravityGlow) 与日志
│   └── renderer/               # 浮层播放器、托盘弹出菜单、反重力设置窗口前端
└── package.json
```

---

## 开发运行与打包

### 1. 直接运行

```powershell
npm install
npm start
```

常用命令行参数（与 macOS 版一致）：
- `--resident`：仅静默驻留系统托盘（适合开机自启）
- `--settings`：启动并直接打开「反重力设置」窗口
- `--preview` / `--replay`：在当前运行的 Antigravity 窗口上单次播放开屏动画后退出
- `--loop-only`：在当前运行的 Antigravity 窗口上开启外置循环背景
- `--refresh-interface`：热刷新已挂载窗口内的流光界面

### 2. 打包 Windows 安装包与绿色免安装版

```powershell
npm run icon
npm run dist
```

输出位于 `dist/` 目录：
- `Antigravity-Baili-Glow-1.3.11-win-x64.exe`（NSIS 向导安装包，支持自定义安装路径与桌面/开始菜单快捷方式）
- `Antigravity-Baili-Glow-1.3.11-win-x64.zip`（解压即用绿色便携包）

---

## 数据与日志位置

- 伴侣配置与导入视频：`%APPDATA%\BailiAntigravityGlow\`
- 运行日志：`%APPDATA%\BailiAntigravityGlow\logs\BailiAntigravityGlow.log`
- 本机调试风险授权与会话记录：`%APPDATA%\Antigravity-Baili-Glow\`
- 自定义 Antigravity 路径环境变量（可选）：`BAILI_ANTIGRAVITY_APP=C:\Path\To\Antigravity.exe`

---

## 开源协议

本程序遵循 **GNU General Public License v3.0 (GPL-3.0)** 发布，详见根目录 `COPYING` 及各子目录 `CREDITS.md` / `ASSET-NOTICE.md`。
