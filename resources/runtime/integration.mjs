import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {mountFilm} from './film.mjs';
import {mountWorkFilms} from './work-films.mjs';
import {buildDshPayload} from './dsh-payload.mjs';

export function installStoragePersistence() {
  if (window.__bailiStorageBridgeInstalled) return window.__bailiHydrateStorage;
  window.__bailiStorageBridgeInstalled = true;
  const PREFIX = 'bailiPersist:';
  const shouldSync = k => typeof k === 'string' && /^(?:baili|dcs|claude)/i.test(k);
  const rawSet = Storage.prototype.setItem;
  const rawRemove = Storage.prototype.removeItem;
  let hydrating = false;

  Storage.prototype.setItem = function (key, value) {
    rawSet.call(this, key, value);
    if (!hydrating && this === window.localStorage && shouldSync(key) && window.nativeStorage?.updateItems) {
      try { void window.nativeStorage.updateItems({ [PREFIX + key]: String(value) }); } catch {}
    }
  };
  Storage.prototype.removeItem = function (key) {
    rawRemove.call(this, key);
    if (!hydrating && this === window.localStorage && shouldSync(key) && window.nativeStorage?.updateItems) {
      try { void window.nativeStorage.updateItems({ [PREFIX + key]: null }); } catch {}
    }
  };

  let hydratedPromise = null;
  window.__bailiHydrateStorage = () => {
    if (hydratedPromise) return hydratedPromise;
    hydratedPromise = (async () => {
      if (!window.nativeStorage?.getItems) return;
      try {
        const all = await window.nativeStorage.getItems();
        if (!all || typeof all !== 'object') return;
        hydrating = true;
        for (const [k, v] of Object.entries(all)) {
          if (k.startsWith(PREFIX) && v !== null && v !== undefined) {
            const plain = k.slice(PREFIX.length);
            try { rawSet.call(window.localStorage, plain, typeof v === 'string' ? v : JSON.stringify(v)); } catch {}
          }
        }
      } catch {} finally {
        hydrating = false;
      }
    })();
    return hydratedPromise;
  };
  return window.__bailiHydrateStorage;
}

export function installSkin(win, mount, assets, config, mountVideo, mountWork) {
  if (win.top !== win) return {installed: false, reason: 'not-top-window'};
  if (win.__bailiCodexSkin) return {installed: true, alreadyActive: true};
  const doc = win.document, root = doc.documentElement;
  if (!doc.body || !doc.querySelector('#root')) return {installed: false, reason: 'main-window-not-ready'};

  // Remove any legacy preload remnants
  try { win.__runlangAgy?.dispose?.(); } catch {}
  for (const sel of ['#runlang-agy-effects', '#runlang-agy-effort', '#runlang-agy-wallpaper', '#runlang-agy-controls', '#runlang-agy-skin-frame', 'style[data-plugin^="runlang-agy"]']) {
    doc.querySelectorAll(sel).forEach(n => n.remove());
  }

  const requestedStrength = Number(config.backgroundStrength);
  let scene, wallpaper, wallpaperReady = false, workStarted = false, backgroundPaused = false, disposed = false;
  let phase = 'loading', ready = false, presented = false, assetsHydrated = !!assets.persistent, presentationTimer = 0, failure = '';
  let strength = Math.max(0, Math.min(1, Number.isFinite(requestedStrength) ? requestedStrength : 0.25));
  let skinActive = true, mediaVisualReady = false;
  const hydratedUrls = [];
  const previousFocus = doc.activeElement;

  const frame = doc.createElement('div');
  frame.title = 'Antigravity · 反重力流光壁纸层';
  frame.id = 'baili-skin-frame';
  // Never use opaque black background on frame — keep transparent so native UI never turns black while media loads
  Object.assign(frame.style, {position: 'fixed', inset: '0', width: '100%', height: '100%', border: '0', zIndex: '0', background: 'transparent', pointerEvents: 'none'});

  const style = doc.createElement('style');
  style.id = 'baili-skin-style';
  style.textContent = `
html[data-baili-agy-active] body{background:var(--baili-base,var(--background,#12141c))!important}
html[data-baili-agy-active] #root{position:relative;z-index:1;background:transparent!important;background-color:transparent!important}
html[data-baili-agy-active] :is([data-testid="conversation-view"],[data-testid="coordinator-welcome"],[data-baili-agy-surface]){background-color:transparent!important;background-image:none!important}
html[data-baili-agy-active] [data-baili-dsh-card] .surface-composer-card{background:transparent!important;background-color:transparent!important;box-shadow:none!important;border-color:transparent!important}
html[data-baili-agy-active] #root :is(textarea,[contenteditable="true"]){background:transparent!important}
html[data-baili-agy-active] #root :is(pre,[role="dialog"]:not(.baili-dsh-panel):not(.bui-panel)){background-color:var(--baili-readable,rgba(14,17,26,.86))!important}
#baili-controls{position:fixed;top:46px;right:18px;bottom:auto;z-index:2147483645;display:flex;align-items:center;gap:6px;max-height:90vh;overflow:visible;font:12px -apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","PingFang SC","Microsoft YaHei",sans-serif;color:var(--baili-text,#d0e1ef);user-select:none;-webkit-user-select:none}
#baili-drag-grip{display:inline-flex;align-items:center;justify-content:center;width:20px;height:32px;border-radius:9px;cursor:grab;color:rgba(235,230,255,.85);background:rgba(104,87,223,.32);border:1px solid rgba(191,211,255,.45);font-size:12px;line-height:1;backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px)}
#baili-drag-grip:active{cursor:grabbing}
#baili-controls button{cursor:pointer;font:inherit;border:1px solid var(--baili-border,#516e83);border-radius:6px;background:var(--baili-button,#102233);color:var(--baili-text,#d0e1ef);padding:8px 10px}
#baili-settings{width:280px;padding:14px;margin-bottom:8px;background:var(--baili-panel,#091421);border:1px solid #456077;border-radius:8px;box-shadow:0 8px 30px #0007}
#baili-settings[hidden]{display:none}#baili-settings p{margin:0 0 12px;line-height:1.5;color:var(--baili-muted,var(--baili-text,#95aec0))}
#baili-settings label{display:flex;gap:8px;align-items:center;margin-bottom:12px}#baili-settings input[type=range]{width:140px;accent-color:#9cdaff}
#baili-settings div{display:flex;gap:6px;flex-wrap:wrap}#baili-controls button:focus-visible,#baili-controls input:focus-visible{outline:2px solid #9cdaff;outline-offset:3px}
#baili-media{width:360px;max-height:70vh;overflow:auto;padding:14px;margin-bottom:8px;background:var(--baili-panel,#091421);border:1px solid var(--baili-border,#456077);border-radius:8px;box-shadow:0 8px 30px #0007}
#baili-media[hidden]{display:none}#baili-media h3{margin:0 0 10px;font-size:18px}
#baili-media .media-toolbar{display:flex;gap:6px;margin-bottom:8px}
#baili-media .media-toolbar input{flex:1;min-width:0;background:rgba(4,10,20,.5);border:1px solid var(--baili-border,#456077);color:var(--baili-text,#d0e1ef);padding:7px;border-radius:6px}
#baili-media .music-player{padding:10px 0;border-top:1px solid var(--baili-border,#456077);margin-top:10px}
#baili-media .music-title{font-size:16px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#baili-media .music-subtitle{font-size:11px;opacity:.72;margin-top:3px}
#baili-media .music-controls{display:flex;align-items:center;gap:8px;margin:8px 0}
#baili-media .music-controls button{min-width:34px}
#baili-media .music-controls #baili-music-play{border-radius:50%;width:42px;height:42px;background:#579fc0;color:white}
#baili-media .music-time{display:flex;align-items:center;gap:6px;font-size:11px;opacity:.75}
#baili-media .media-row{display:flex;gap:6px;align-items:center;margin:8px 0}
#baili-media input[type=range]{flex:1}
#baili-music-volume,#baili-bg-volume{appearance:none;height:7px;border-radius:7px;background:linear-gradient(90deg,#9b6cff 0 var(--progress,80%),#263344 var(--progress,80%) 100%);outline:none}
#baili-music-volume::-webkit-slider-thumb,#baili-bg-volume::-webkit-slider-thumb{appearance:none;width:15px;height:15px;border-radius:50%;background:#b58cff;border:2px solid #eee2ff;box-shadow:0 0 8px #9b6cff88}
#baili-music-progress{appearance:none;height:7px;border-radius:7px;background:linear-gradient(90deg,#e35555 0 var(--progress,0%),#263344 var(--progress,0%) 100%);outline:none}
#baili-music-progress::-webkit-slider-thumb{appearance:none;width:15px;height:15px;border-radius:50%;background:#ef6a6a;border:2px solid #ffd0d0;box-shadow:0 0 8px #e3555566}
#baili-media .media-list{display:grid;grid-template-columns:1fr 1fr;gap:6px;max-height:180px;overflow:auto}
#baili-media .media-item{padding:7px;border:1px solid var(--baili-border,#456077);border-radius:6px;cursor:pointer;overflow:hidden}
#baili-media .media-item.active{outline:2px solid #9cdaff}
#baili-media .media-item img{width:100%;height:105px;object-fit:cover;border-radius:5px}
#baili-media .media-video{height:105px;border-radius:5px;background:linear-gradient(135deg,#15263c,#314e6b);display:grid;place-items:center;color:#b7d8ea;font-size:22px}
#baili-media .media-item strong{display:block;margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#baili-media .media-item small{display:block;margin-top:4px}
#baili-media small{opacity:.82;color:var(--baili-muted,var(--baili-text,#b7c8d8))}
`;

  const controls = doc.createElement('div');
  controls.id = 'baili-controls';
  controls.innerHTML = '<section id="baili-settings" hidden aria-label="反重力设置"><p>Antigravity · 反重力流光外观层<br>恢复外观不会关闭本机调试端口；完全退出 Antigravity 后从原图标打开即可关闭。</p><label>背景强度 <input type="range" min="0" max="100" step="1" aria-label="背景强度"><output></output></label><label>壁纸内容 <select aria-label="壁纸内容"><option value="steady">Antigravity 默认 / 动态循环壁纸</option></select></label><label>明暗模式 <select aria-label="明暗模式"><option value="auto">跟随系统 / 宿主</option><option value="dark">暗色</option><option value="light">亮色</option></select></label><label>浏览器透明度 <input type="range" min="10" max="100" step="1" value="85" aria-label="右侧浏览器透明度"><output>85%</output></label><label><input type="checkbox" aria-label="减少动态效果">减少动态效果</label><div><button type="button" data-action="replay">重播开场</button><button type="button" data-action="pause">暂停背景</button><button type="button" data-action="restore">恢复原外观</button><button type="button" data-action="reset-default">恢复反重力默认</button></div></section><section id="baili-media" hidden aria-label="反重力素材库"><h3>素材库</h3><div class="media-toolbar"><input id="baili-media-search" placeholder="搜索素材名称" aria-label="搜索素材名称"><select id="baili-media-sort" aria-label="素材排序"><option value="name">名称</option><option value="recent">最近使用</option><option value="type">类型</option></select></div><div class="media-row"><button type="button" id="baili-bg-add">添加背景</button><button type="button" id="baili-bg-sound" title="背景视频声音">🔇</button><input id="baili-bg-volume" type="range" min="0" max="100" value="50" aria-label="背景视频音量"><span id="baili-bg-volume-label">50%</span><input id="baili-bg-files" type="file" accept="image/*,video/*" multiple hidden></div><div class="media-row"><button type="button" id="baili-music-add">添加音乐</button><input id="baili-music-files" type="file" accept="audio/*" multiple hidden></div><div id="baili-bg-list" class="media-list" aria-label="背景列表"></div><div class="music-player"><div class="music-title" id="baili-music-title">未选择音乐</div><div class="music-subtitle" id="baili-music-subtitle">本地音乐</div><div class="music-time"><span id="baili-music-current">0:00</span><input id="baili-music-progress" type="range" min="0" max="1000" value="0" step="1" aria-label="音乐进度"><span id="baili-music-total">0:00</span></div><div class="music-controls"><button type="button" id="baili-music-prev" title="上一首">⏮</button><button type="button" id="baili-music-play" title="播放">▶</button><button type="button" id="baili-music-next" title="下一首">⏭</button><button type="button" id="baili-music-mode" title="顺序播放">⇆</button><span class="music-volume">🔊 <input id="baili-music-volume" type="range" min="0" max="100" value="80" aria-label="音乐音量"><output id="baili-music-volume-label">80%</output></span></div></div><div id="baili-music-list" class="media-list" aria-label="音乐列表"></div><audio id="baili-audio" preload="metadata"></audio></section><span id="baili-drag-grip" title="按住拖动按钮栏位置 · 双击恢复右上角默认位置" aria-label="拖动控制栏">⋮⋮</span><button type="button" id="baili-toggle" class="baili-pill-btn" aria-expanded="false">反重力设置</button><button type="button" id="baili-media-btn" class="baili-pill-btn" aria-expanded="false">素材库</button><button type="button" id="baili-dsh-btn" class="baili-pill-btn">流光 · 桌宠</button><button type="button" id="baili-skip" class="baili-pill-btn" hidden>跳过动画</button>';

  const panel = controls.querySelector('#baili-settings');
  const dragGrip = controls.querySelector('#baili-drag-grip');
  const toggle = controls.querySelector('#baili-toggle');
  const mediaToggle = controls.querySelector('#baili-media-btn');
  const dshToggle = controls.querySelector('#baili-dsh-btn');
  const skip = controls.querySelector('#baili-skip');
  const appearance = controls.querySelector('select[aria-label="明暗模式"]');
  const browserOpacity = controls.querySelector('input[aria-label="右侧浏览器透明度"]');
  const browserOpacityOutput = browserOpacity.nextElementSibling;
  const appearanceKey = 'baili-agy-appearance-mode-v2';
  appearance.value = win.localStorage.getItem(appearanceKey) || 'auto';

  const mediaPanel = controls.querySelector('#baili-media');
  const bgFiles = controls.querySelector('#baili-bg-files'), musicFiles = controls.querySelector('#baili-music-files');
  const bgList = controls.querySelector('#baili-bg-list'), musicList = controls.querySelector('#baili-music-list');
  const audio = controls.querySelector('#baili-audio'), musicProgress = controls.querySelector('#baili-music-progress');
  const musicCurrent = controls.querySelector('#baili-music-current'), musicTotal = controls.querySelector('#baili-music-total');
  const musicPlay = controls.querySelector('#baili-music-play'), musicPrev = controls.querySelector('#baili-music-prev'), musicNext = controls.querySelector('#baili-music-next'), musicMode = controls.querySelector('#baili-music-mode');
  const musicVolume = controls.querySelector('#baili-music-volume'), musicVolumeLabel = controls.querySelector('#baili-music-volume-label');
  const bgSound = controls.querySelector('#baili-bg-sound'), bgVolume = controls.querySelector('#baili-bg-volume'), bgVolumeLabel = controls.querySelector('#baili-bg-volume-label');
  const mediaSearch = controls.querySelector('#baili-media-search'), mediaSort = controls.querySelector('#baili-media-sort');
  const musicTitle = controls.querySelector('#baili-music-title'), musicSubtitle = controls.querySelector('#baili-music-subtitle');
  const slider = controls.querySelector('input[type=range]'), output = controls.querySelector('output'), reduce = controls.querySelector('input[type=checkbox]');

  // Draggable pill bar positioning (defaults to upper-right top:46px right:18px, away from Send Message button!)
  const posKey = 'baili-controls-pos-v2';
  function positionOpenPanels() {
    const barRect = controls.getBoundingClientRect();
    if (!barRect.width) return;
    const vw = win.innerWidth, vh = win.innerHeight;
    const inUpperHalf = (barRect.top + barRect.bottom) / 2 < vh * 0.55;
    for (const p of [panel, mediaPanel]) {
      const rightOffset = Math.max(12, Math.min(vw - 320, vw - barRect.right));
      p.style.right = rightOffset + 'px';
      p.style.left = 'auto';
      if (inUpperHalf) {
        const topPx = Math.max(48, Math.round(barRect.bottom + 10));
        p.style.top = topPx + 'px';
        p.style.bottom = 'auto';
        p.style.maxHeight = Math.max(240, vh - topPx - 18) + 'px';
      } else {
        const bottomPx = Math.max(18, Math.round(vh - barRect.top + 10));
        p.style.bottom = bottomPx + 'px';
        p.style.top = 'auto';
        p.style.maxHeight = Math.max(240, barRect.top - 28) + 'px';
      }
    }
  }

  function applySavedPillPos() {
    try {
      const saved = JSON.parse(win.localStorage.getItem(posKey) || 'null');
      if (saved && Number.isFinite(saved.top) && Number.isFinite(saved.right)) {
        const clampedTop = Math.max(38, Math.min(win.innerHeight - 50, saved.top));
        const clampedRight = Math.max(10, Math.min(win.innerWidth - 240, saved.right));
        controls.style.top = clampedTop + 'px';
        controls.style.right = clampedRight + 'px';
        controls.style.left = 'auto';
        controls.style.bottom = 'auto';
        return;
      }
    } catch {}
    controls.style.top = '46px';
    controls.style.right = '18px';
    controls.style.left = 'auto';
    controls.style.bottom = 'auto';
  }
  applySavedPillPos();

  dragGrip.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    ev.preventDefault();
    dragGrip.setPointerCapture(ev.pointerId);
    const startX = ev.clientX, startY = ev.clientY;
    const rect = controls.getBoundingClientRect();
    const origTop = rect.top;
    const origRight = win.innerWidth - rect.right;
    const onMove = e => {
      const nextTop = Math.max(36, Math.min(win.innerHeight - 46, Math.round(origTop + (e.clientY - startY))));
      const nextRight = Math.max(8, Math.min(win.innerWidth - Math.max(220, rect.width), Math.round(origRight - (e.clientX - startX))));
      controls.style.top = nextTop + 'px';
      controls.style.right = nextRight + 'px';
      controls.style.left = 'auto';
      controls.style.bottom = 'auto';
      positionOpenPanels();
    };
    const onUp = () => {
      dragGrip.removeEventListener('pointermove', onMove);
      dragGrip.removeEventListener('pointerup', onUp);
      dragGrip.removeEventListener('pointercancel', onUp);
      const r = controls.getBoundingClientRect();
      win.localStorage.setItem(posKey, JSON.stringify({top: Math.round(r.top), right: Math.round(win.innerWidth - r.right)}));
    };
    dragGrip.addEventListener('pointermove', onMove);
    dragGrip.addEventListener('pointerup', onUp);
    dragGrip.addEventListener('pointercancel', onUp);
  });
  dragGrip.addEventListener('dblclick', () => {
    win.localStorage.removeItem(posKey);
    applySavedPillPos();
    positionOpenPanels();
  });
  const onResizePos = () => { applySavedPillPos(); positionOpenPanels(); };
  win.addEventListener('resize', onResizePos, {passive: true});

  dshToggle.onclick = () => {
    panel.hidden = true; mediaPanel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false'); mediaToggle.setAttribute('aria-expanded', 'false');
    win.__bailiDsh?.openSettings?.();
  };

  // Built-in backgrounds: Reference Antigravity default wallpaper FIRST (index 0)
  const bgItems = [
    {id: 'builtin-antigravity', preset: 'antigravity', name: 'Antigravity · 默认背景', kind: 'builtin', url: assets.antigravityLoop, introUrl: assets.antigravityIntro, bytes: 0, builtin: true},
    {id: 'builtin-baili', preset: 'baili', name: '白璃 · 原版背景', kind: 'builtin', url: assets.bailiLoop, introUrl: assets.bailiIntro, bytes: 0, builtin: true},
    {id: 'builtin-wynneceles', preset: 'wynneceles', name: 'wynneceles · 淡紫龙娘', kind: 'builtin', url: assets.wynneLoop, introUrl: assets.wynneIntro, bytes: 0, builtin: true}
  ];
  if (assets.customLoop) {
    bgItems.push({id: 'builtin-custom-' + config.nativePreset, preset: config.nativePreset, name: '托盘视频 · ' + String(config.nativePreset).replace(/^[0-9a-f-]{37}/i, ''), kind: 'builtin', url: assets.customLoop, introUrl: assets.antigravityIntro, bytes: 0, builtin: true});
  }
  const musicItems = [];
  const selectionKey = 'baili-agy-work-background-v1';
  let currentBg = 0, currentMusic = 0;
  const presetMatch = bgItems.findIndex(x => x.preset === config.nativePreset);
  if (presetMatch >= 0) currentBg = presetMatch;
  let wantedBg = win.localStorage.getItem(selectionKey);
  if ((!config.nativePreset || config.nativePreset === 'antigravity') && wantedBg) {
    const known = bgItems.findIndex(x => x.id === wantedBg);
    if (known >= 0) currentBg = known;
  }

  function selectBackground(i) {
    if (!bgItems[i]) return;
    wantedBg = bgItems[i].id;
    win.localStorage.setItem(selectionKey, wantedBg);
    if (!skinActive) setSkinActive(true);
    return useBg(i);
  }

  const idbStore = (() => {
    let p;
    const open = () => p || (p = new Promise((res, rej) => {
      const r = win.indexedDB?.open('baili-media-library', 1);
      if (!r) { rej(new Error('IndexedDB unavailable')); return; }
      r.onupgradeneeded = () => { r.result.createObjectStore('media', {keyPath: 'id'}); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    return {
      async put(v) {
        const db = await open();
        return new Promise((res, rej) => {
          const t = db.transaction('media', 'readwrite');
          t.objectStore('media').put(v);
          t.oncomplete = res; t.onerror = () => rej(t.error);
        });
      },
      async remove(id) {
        const db = await open();
        return new Promise((res, rej) => {
          const t = db.transaction('media', 'readwrite');
          t.objectStore('media').delete(id);
          t.oncomplete = res; t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
        });
      },
      async all() {
        const db = await open();
        return new Promise((res, rej) => {
          const t = db.transaction('media');
          const q = t.objectStore('media').getAll();
          q.onsuccess = () => res(q.result || []); q.onerror = () => rej(q.error);
        });
      }
    };
  })();

  const mediaDB = {
    baseUrl() {
      return (config.libPort && config.uiKey) ? `http://127.0.0.1:${config.libPort}/${config.uiKey}` : '';
    },
    async put(v) {
      const base = this.baseUrl();
      if (base && v.blob) {
        try {
          const meta = {id: v.id, name: v.name, bytes: v.bytes, type: v.type, kind: v.kind, thumb: v.thumb || '', usedAt: v.usedAt || Date.now()};
          const r1 = await win.fetch(`${base}/blob/${encodeURIComponent(v.id)}`, {method: 'PUT', headers: {'Content-Type': v.type || 'application/octet-stream'}, body: v.blob});
          if (r1.ok) {
            if (v.silentBlob) {
              await win.fetch(`${base}/blob/${encodeURIComponent(v.id + '.silent')}`, {method: 'PUT', headers: {'Content-Type': 'video/mp4'}, body: v.silentBlob});
              meta.hasSilent = true;
            }
            const r2 = await win.fetch(`${base}/meta/${encodeURIComponent(v.id)}`, {method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(meta)});
            if (r2.ok) return;
          }
        } catch {}
      }
      return idbStore.put(v);
    },
    async remove(id) {
      const base = this.baseUrl();
      if (base) {
        try { await win.fetch(`${base}/item/${encodeURIComponent(id)}`, {method: 'DELETE'}); } catch {}
      }
      try { await idbStore.remove(id); } catch {}
    },
    async all() {
      const out = new Map();
      const base = this.baseUrl();
      if (base) {
        try {
          const r = await win.fetch(`${base}/list`);
          if (r.ok) {
            const list = await r.json();
            for (const m of list) {
              const bRes = await win.fetch(`${base}/blob/${encodeURIComponent(m.id)}`);
              if (!bRes.ok) continue;
              const blob = await bRes.blob();
              let silentBlob = null;
              if (m.hasSilent) {
                const sRes = await win.fetch(`${base}/blob/${encodeURIComponent(m.id + '.silent')}`);
                if (sRes.ok) silentBlob = await sRes.blob();
              }
              out.set(m.id, {...m, blob, silentBlob});
            }
          }
        } catch {}
      }
      try {
        for (const rec of await idbStore.all()) {
          if (!out.has(rec.id)) out.set(rec.id, rec);
        }
      } catch {}
      return [...out.values()];
    }
  };

  const customBg = doc.createElement('video');
  customBg.muted = true; customBg.defaultMuted = true; customBg.setAttribute('muted', '');
  customBg.crossOrigin = 'anonymous';
  customBg.volume = 0.5; customBg.loop = true; customBg.playsInline = true;
  customBg.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;z-index:3;display:none;background:transparent';
  frame.appendChild(customBg);

  const customImg = doc.createElement('img');
  customImg.crossOrigin = 'anonymous';
  customImg.style.cssText = customBg.style.cssText;
  customImg.style.display = 'none';
  frame.appendChild(customImg);

  customBg.addEventListener('loadeddata', () => {
    if (disposed) return;
    mediaVisualReady = true;
    syncTheme();
  });
  customImg.addEventListener('load', () => {
    if (disposed) return;
    mediaVisualReady = true;
    syncTheme();
  });

  const fmt = t => { if (!Number.isFinite(t)) return '0:00'; return Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0'); };

  async function urlToBlobUrl(srcUrl) {
    if (!srcUrl) return '';
    if (srcUrl.startsWith('blob:')) return srcUrl;
    if (srcUrl.startsWith('data:video/mp4;base64,')) {
      const encoded = srcUrl.slice(srcUrl.indexOf(',') + 1), parts = [];
      for (let offset = 0; offset < encoded.length; offset += 262144) {
        parts.push(Uint8Array.from(win.atob(encoded.slice(offset, offset + 262144)), c => c.charCodeAt(0)));
      }
      const u = win.URL.createObjectURL(new win.Blob(parts, {type: 'video/mp4'}));
      hydratedUrls.push(u);
      return u;
    }
    const resp = await win.fetch(srcUrl);
    if (!resp.ok) throw new Error('Asset HTTP ' + resp.status);
    const blob = await resp.blob();
    const u = win.URL.createObjectURL(blob);
    hydratedUrls.push(u);
    return u;
  }

  async function hydrateActiveIfNeeded() {
    try {
      // When served by resident LibraryDaemon (assets.persistent === true), stream via HTTP 206 Range directly — 0 MB RAM download!
      if (assets.persistent) {
        for (const item of bgItems.filter(x => x.builtin)) {
          item.silentUrl = item.url;
        }
        assetsHydrated = true;
        if (phase === 'background' && !disposed) await useBg(currentBg);
      } else {
        // Standalone CLI fallback: only hydrate the single active background video so startup stays < 100ms
        const activeItem = bgItems[currentBg] || bgItems[0];
        if (activeItem?.builtin && activeItem.url && !activeItem.silentUrl) {
          activeItem.silentUrl = await urlToBlobUrl(activeItem.url);
          activeItem.url = activeItem.silentUrl;
        }
        assetsHydrated = true;
        if (phase === 'background' && !disposed) await useBg(currentBg);
      }
    } finally {
      assetsHydrated = true;
      for (const item of bgItems.filter(x => x.builtin && !x.thumb)) {
        void makeThumb(item).then(() => { if (!disposed) renderMedia(); }).catch(() => {});
      }
    }
  }

  async function makeThumb(x) {
    if (x.kind === 'image') { x.thumb = x.url; return x; }
    if (x.thumb) return x;
    const src = x.silentUrl || x.url;
    if (!src) return x;
    try {
      const v = doc.createElement('video');
      v.crossOrigin = 'anonymous';
      v.muted = true; v.defaultMuted = true; v.src = src; v.preload = 'metadata';
      await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = rej; setTimeout(rej, 4000); });
      v.currentTime = Math.min(0.4, (v.duration || 1) * 0.25);
      await new Promise(res => { v.onseeked = res; setTimeout(res, 350); });
      const canvas = doc.createElement('canvas');
      canvas.width = 480; canvas.height = 270;
      canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
      x.thumb = canvas.toDataURL('image/jpeg', 0.78);
      v.removeAttribute('src'); v.load();
      return x;
    } catch { return x; }
  }

  const safeName = n => String(n).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[c]);

  function sortedFiltered(items) {
    const q = (mediaSearch?.value || '').toLowerCase();
    const mode = mediaSort?.value || 'name';
    const arr = items.map((x, i) => ({x, i})).filter(y => y.x.name.toLowerCase().includes(q));
    if (mode === 'recent') arr.sort((a, b) => (b.x.usedAt || 0) - (a.x.usedAt || 0));
    else if (mode === 'type') arr.sort((a, b) => String(a.x.kind).localeCompare(String(b.x.kind)));
    return arr;
  }

  function renderMedia() {
    const bs = sortedFiltered(bgItems);
    const ms = sortedFiltered(musicItems);
    bgList.innerHTML = bs.map(({x, i}) => `<div class="media-item ${i === currentBg ? 'active' : ''}" data-bg="${i}">${x.thumb ? `<img src="${x.thumb}">` : '<div class="media-video">视频</div>'}<strong>${safeName(x.name)}</strong><small>${x.kind === 'image' ? '图片' : (x.builtin ? '内置视频' : '视频')}${x.bytes ? ' · ' + Math.ceil(x.bytes / 1024) + 'KB' : ''}</small></div>`).join('');
    musicList.innerHTML = ms.map(({x, i}) => `<div class="media-item ${i === currentMusic ? 'active' : ''}" data-music="${i}"><strong>${safeName(x.name)}</strong><small>音乐${x.bytes ? ' · ' + Math.ceil(x.bytes / 1024) + 'KB' : ''}</small></div>`).join('');
  }

  let backgroundRequest = 0;
  async function silentVideo(original) {
    const bytes = new Uint8Array(await original.arrayBuffer()), dv = new DataView(bytes.buffer);
    const type = p => String.fromCharCode(...bytes.subarray(p + 4, p + 8));
    function boxes(start, end) {
      const out = [];
      for (let p = start; p < end;) {
        if (p + 8 > end) throw Error('视频容器不完整');
        let n = dv.getUint32(p), h = 8;
        if (n === 1) { if (p + 16 > end) throw Error('视频容器不完整'); n = Number(dv.getBigUint64(p + 8)); h = 16; }
        if (n === 0) n = end - p;
        if (n < h || p + n > end) throw Error('不支持的视频容器');
        out.push({p, end: p + n, h, t: type(p)});
        p += n;
      }
      return out;
    }
    const top = boxes(0, bytes.length), moov = top.find(b => b.t === 'moov');
    if (!moov) throw Error('无音轨背景目前支持 MP4/MOV，请先转换此视频格式');
    const tracks = boxes(moov.p + moov.h, moov.end).filter(b => b.t === 'trak');
    let video = false;
    const free = b => bytes.set([102, 114, 101, 101], b.p + 4);
    for (const track of tracks) {
      const mdia = boxes(track.p + track.h, track.end).find(b => b.t === 'mdia');
      if (!mdia) throw Error('缺少媒体信息');
      const handler = boxes(mdia.p + mdia.h, mdia.end).find(b => b.t === 'hdlr');
      if (!handler || handler.p + handler.h + 12 > handler.end) throw Error('缺少轨道类型');
      const kind = String.fromCharCode(...bytes.subarray(handler.p + handler.h + 8, handler.p + handler.h + 12));
      if (kind === 'vide') video = true; else free(track);
    }
    if (!video) throw Error('文件没有视频轨道');
    if (top.some(b => b.t === 'moof')) throw Error('分段 MP4 请先转换为普通 MP4 后导入');
    return new win.Blob([bytes], {type: 'video/mp4'});
  }

  async function ensureSilent(x) {
    if (x.builtin) {
      if (!x.silentUrl) x.silentUrl = assets.persistent ? x.url : await urlToBlobUrl(x.url);
      return x.silentUrl;
    }
    if (x.silentUrl) return x.silentUrl;
    if (!x.silentBlob) {
      x.silentBlob = await silentVideo(x.blob || await (await win.fetch(x.url)).blob());
      if (!x.builtin) await mediaDB.put({...x, url: undefined, silentUrl: undefined});
    }
    x.silentUrl = win.URL.createObjectURL(x.silentBlob);
    return x.silentUrl;
  }

  async function useBg(i) {
    if (!bgItems[i]) return;
    const request = ++backgroundRequest;
    currentBg = i;
    const x = bgItems[i];
    x.usedAt = Date.now();
    customBg.pause(); customBg.muted = true;
    bgSound.textContent = '🔇'; bgSound.setAttribute('aria-pressed', 'false');
    customBg.style.display = 'none'; customImg.style.display = 'none';
    renderMedia();
    if (phase !== 'background' || !skinActive) return;
    try {
      const url = x.kind === 'image' ? x.url : await ensureSilent(x);
      if (request !== backgroundRequest || disposed || !url) return;
      frame.style.display = 'block';
      frame.hidden = strength === 0;
      if (x.kind === 'image') {
        customImg.src = url;
        customImg.style.display = 'block';
      } else {
        customBg.src = url;
        customBg.style.display = 'block';
        if (!backgroundPaused && !reduce.checked) await customBg.play();
      }
    } catch (e) {
      bgSound.title = e.message;
      bgSound.textContent = '⚠';
      console.error('[Antigravity Glow] 背景加载失败:', e.message);
    }
  }

  function loadMusic(i, play = true) {
    if (!musicItems[i]) return;
    currentMusic = i;
    musicItems[i].usedAt = Date.now();
    musicTitle.textContent = musicItems[i].name;
    musicSubtitle.textContent = musicItems[i].type || '本地音乐';
    audio.pause();
    musicPlay.textContent = '▶';
    audio.src = musicItems[i].url;
    audio.load();
    renderMedia();
    if (play) {
      void backgroundSound(false);
      customBg.muted = true;
      bgSound.textContent = '🔇';
      audio.play().then(() => { musicPlay.textContent = '❚❚'; }).catch(() => {});
    }
  }

  async function restoreMedia() {
    try {
      const records = await mediaDB.all();
      if (disposed) return;
      for (const x of records) {
        x.url = URL.createObjectURL(x.blob);
        if (x.silentBlob) x.silentUrl = URL.createObjectURL(x.silentBlob);
        (x.kind === 'music' ? musicItems : bgItems).push(x);
      }
      if ((!config.nativePreset || config.nativePreset === 'antigravity') && wantedBg) {
        const i = bgItems.findIndex(x => x.id === wantedBg);
        if (i >= 0 && i !== currentBg) await useBg(i);
      }
      if (musicItems.length) loadMusic(0, false);
      renderMedia();
      for (const x of bgItems.filter(x => !x.builtin && !x.thumb)) {
        if (disposed) return;
        await makeThumb(x);
        renderMedia();
      }
    } catch (e) { console.error('素材库恢复失败', e); }
  }

  bgFiles.onchange = async () => {
    for (const f of bgFiles.files) {
      const x = {id: 'bg-' + Date.now() + '-' + Math.random(), name: f.name, bytes: f.size, type: f.type, kind: f.type.startsWith('image/') ? 'image' : 'video', blob: f, url: URL.createObjectURL(f), usedAt: Date.now()};
      if (x.kind === 'video') {
        try { await ensureSilent(x); } catch (e) { bgSound.title = e.message; bgSound.textContent = '⚠'; continue; }
      }
      await makeThumb(x);
      bgItems.push(x);
      await mediaDB.put({...x, url: undefined, silentUrl: undefined});
    }
    renderMedia();
  };
  mediaSearch.oninput = renderMedia;
  mediaSort.onchange = renderMedia;
  musicFiles.onchange = async () => {
    for (const f of musicFiles.files) {
      const x = {id: 'music-' + Date.now() + '-' + Math.random(), name: f.name, bytes: f.size, type: f.type, kind: 'music', blob: f, url: URL.createObjectURL(f), usedAt: Date.now()};
      musicItems.push(x);
      await mediaDB.put({...x, url: undefined});
    }
    if (musicItems.length === 1) loadMusic(0, false);
    renderMedia();
  };

  controls.querySelector('#baili-bg-add').onclick = () => bgFiles.click();
  bgVolume.oninput = () => {
    customBg.volume = Number(bgVolume.value) / 100;
    bgVolume.style.setProperty('--progress', bgVolume.value + '%');
    bgVolumeLabel.textContent = bgVolume.value + '%';
  };
  bgVolume.oninput();

  async function backgroundSound(on) {
    const x = bgItems[currentBg];
    if (!x || x.kind === 'image' || phase !== 'background') return;
    const request = ++backgroundRequest;
    const at = customBg.currentTime;
    customBg.pause(); customBg.muted = true;
    try {
      const url = on && !x.builtin ? x.url : await ensureSilent(x);
      if (request !== backgroundRequest || disposed) return;
      customBg.src = url;
      customBg.onloadedmetadata = () => {
        if (request === backgroundRequest && Number.isFinite(customBg.duration)) {
          customBg.currentTime = Math.min(at, Math.max(0, customBg.duration - 0.05));
        }
      };
      if (on) { audio.pause(); musicPlay.textContent = '▶'; }
      customBg.muted = !on;
      bgSound.textContent = on ? '🔊' : '🔇';
      bgSound.setAttribute('aria-pressed', String(on));
      await customBg.play();
    } catch (e) { bgSound.title = e.message; }
  }
  bgSound.onclick = () => backgroundSound(customBg.muted);
  controls.querySelector('#baili-music-add').onclick = () => musicFiles.click();
  bgList.onclick = e => { const n = e.target.closest('[data-bg]'); if (n) selectBackground(Number(n.dataset.bg)); };
  musicList.onclick = e => { const n = e.target.closest('[data-music]'); if (n) loadMusic(Number(n.dataset.music), true); };
  mediaToggle.onclick = () => {
    mediaPanel.hidden = !mediaPanel.hidden;
    if (!mediaPanel.hidden) { panel.hidden = true; toggle.setAttribute('aria-expanded', 'false'); positionOpenPanels(); }
    mediaToggle.setAttribute('aria-expanded', String(!mediaPanel.hidden));
  };
  musicPlay.onclick = () => {
    if (!musicItems.length) return;
    if (!audio.src) loadMusic(currentMusic, true);
    else if (audio.paused) {
      void backgroundSound(false);
      customBg.muted = true; bgSound.textContent = '🔇';
      audio.play().catch(() => {});
      musicPlay.textContent = '❚❚';
    } else {
      audio.pause();
      musicPlay.textContent = '▶';
    }
  };
  musicVolume.oninput = () => {
    audio.volume = Number(musicVolume.value) / 100;
    musicVolume.style.setProperty('--progress', musicVolume.value + '%');
    musicVolumeLabel.textContent = musicVolume.value + '%';
  };
  musicVolume.oninput();
  musicPrev.onclick = () => { if (musicItems.length) loadMusic((currentMusic - 1 + musicItems.length) % musicItems.length); };
  musicNext.onclick = () => { if (musicItems.length) loadMusic(musicMode.dataset.mode === 'shuffle' ? Math.floor(Math.random() * musicItems.length) : (currentMusic + 1) % musicItems.length); };
  musicMode.dataset.mode = 'order';
  musicMode.onclick = () => {
    const modes = [['order', '⇆', '顺序播放'], ['loop', '↻', '循环播放'], ['shuffle', '🔀', '随机播放']];
    const i = modes.findIndex(x => x[0] === musicMode.dataset.mode);
    const n = modes[(i + 1) % modes.length];
    musicMode.dataset.mode = n[0]; musicMode.textContent = n[1]; musicMode.title = n[2];
  };
  audio.ontimeupdate = () => {
    musicProgress.value = audio.duration ? String(Math.round(audio.currentTime / audio.duration * 1000)) : '0';
    musicProgress.style.setProperty('--progress', audio.duration ? String(audio.currentTime / audio.duration * 100) + '%' : '0%');
    musicCurrent.textContent = fmt(audio.currentTime);
    musicTotal.textContent = fmt(audio.duration);
  };
  musicProgress.oninput = () => {
    if (audio.duration) {
      audio.currentTime = Number(musicProgress.value) / 1000 * audio.duration;
      musicProgress.style.setProperty('--progress', String(Number(musicProgress.value) / 10) + '%');
    }
  };
  audio.onended = () => {
    if (musicMode.dataset.mode === 'loop') { audio.currentTime = 0; audio.play(); }
    else if (musicItems.length > 1) musicNext.click();
    else musicPlay.textContent = '▶';
  };
  void restoreMedia();

  function isHostDark() {
    if (root.classList.contains('light') || root.getAttribute('data-theme') === 'light' || root.getAttribute('data-mode') === 'light') return false;
    if (root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark' || root.getAttribute('data-mode') === 'dark') return true;
    return win.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  function resolveDarkMode() {
    if (appearance.value === 'dark') return true;
    if (appearance.value === 'light') return false;
    return isHostDark();
  }

  function applyAppearance() {
    const dark = resolveDarkMode();
    controls.style.setProperty('--baili-panel', dark ? 'rgba(7,13,24,.94)' : 'rgba(245,248,252,.94)');
    controls.style.setProperty('--baili-button', dark ? '#102233' : '#eaf1f7');
    controls.style.setProperty('--baili-border', dark ? '#516e83' : '#8aa4b8');
    controls.style.setProperty('--baili-text', dark ? '#d0e1ef' : '#172738');
    controls.style.setProperty('--baili-muted', dark ? '#95aec0' : '#344b60');
    frame.style.filter = dark ? 'brightness(.92) saturate(1.05)' : 'brightness(1.04) saturate(.96)';
  }
  appearance.onchange = () => { win.localStorage.setItem(appearanceKey, appearance.value); applyAppearance(); syncTheme(); };
  applyAppearance();

  function applyBrowserOpacity() {
    const value = Math.max(10, Math.min(100, Number(browserOpacity.value) || 85));
    browserOpacityOutput.textContent = value + '%';
    const ratio = (skinActive && mediaVisualReady) ? String(value / 100) : '1';
    doc.querySelectorAll('webview, iframe[src^="plugin:"]').forEach(view => {
      view.style.opacity = ratio;
      if (skinActive && mediaVisualReady) view.style.backgroundColor = 'transparent';
    });
  }
  browserOpacity.oninput = applyBrowserOpacity;

  slider.value = String(Math.round(strength * 100));
  output.textContent = slider.value + '%';
  reduce.checked = !!config.reduceMotion || win.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const soundLabel = doc.createElement('label'), sound = doc.createElement('input');
  sound.type = 'checkbox'; sound.checked = true; sound.setAttribute('aria-label', '启用启动音乐');
  soundLabel.append(sound, '启用启动音乐（重播生效）');
  panel.insertBefore(soundLabel, panel.querySelector('div'));
  sound.onchange = () => scene?.sound(sound.checked);

  const cycleLabel = controls.querySelector('select').parentElement;
  cycleLabel.textContent = '工作背景：默认 Antigravity 动态壁纸静音无缝循环（可在素材库切换白璃 / 龙娘 / 本地视频图片）';

  const opacityLabel = doc.createElement('label'), opacitySlider = doc.createElement('input'), opacityOutput = doc.createElement('output');
  opacitySlider.type = 'range'; opacitySlider.min = '0'; opacitySlider.max = '100'; opacitySlider.step = '1';
  opacitySlider.setAttribute('aria-label', '菜单透明度');
  opacitySlider.value = win.localStorage.getItem('baili-menu-alpha-v1') || String(Math.round((Number(config.panelOpacity) || 0.24) * 100));
  opacityLabel.append('菜单透明度 ', opacitySlider, opacityOutput);
  panel.insertBefore(opacityLabel, panel.querySelector('div'));

  const panelBorderKey = 'baili-panel-border-alpha-v1', fontColorKey = 'baili-panel-font-color-v1', sidebarAlphaKey = 'baili-sidebar-alpha-v1';
  const panelBgKey = 'baili-panel-background-color-v1', panelBgAlphaKey = 'baili-panel-background-alpha-v1', contentAlphaKey = 'baili-panel-content-alpha-v1';
  const blurKey = 'baili-panel-blur-v1', borderColorKey = 'baili-panel-border-color-v1', accentKey = 'baili-panel-accent-color-v1';
  const glowKey = 'baili-panel-glow-v1', borderWidthKey = 'baili-panel-border-width-v1', fontSizeKey = 'baili-panel-font-size-v1';

  const borderLabel = doc.createElement('label'), borderSlider = doc.createElement('input'), borderOutput = doc.createElement('output');
  borderSlider.type = 'range'; borderSlider.min = '0'; borderSlider.max = '100'; borderSlider.step = '1';
  borderSlider.value = win.localStorage.getItem(panelBorderKey) || '24';
  borderSlider.setAttribute('aria-label', '窗口边框透明度');
  borderLabel.append('窗口边框透明度 ', borderSlider, borderOutput);
  panel.insertBefore(borderLabel, panel.querySelector('div'));

  const fontLabel = doc.createElement('label'), fontColor = doc.createElement('input'), fontReset = doc.createElement('button');
  fontColor.type = 'color'; fontColor.value = win.localStorage.getItem(fontColorKey) || '#f1f2fa';
  fontColor.setAttribute('aria-label', '界面字体颜色');
  fontReset.type = 'button'; fontReset.className = 'bui-color-reset'; fontReset.textContent = '跟随风格';
  fontLabel.append('界面字体颜色 ', fontColor, fontReset);
  panel.insertBefore(fontLabel, panel.querySelector('div'));

  const sidebarLabel = doc.createElement('label'), sidebarSlider = doc.createElement('input'), sidebarOutput = doc.createElement('output');
  sidebarSlider.type = 'range'; sidebarSlider.min = '0'; sidebarSlider.max = '100'; sidebarSlider.step = '1';
  sidebarSlider.value = win.localStorage.getItem(sidebarAlphaKey) || '22';
  sidebarSlider.setAttribute('aria-label', '左侧菜单透明度');
  sidebarLabel.append('左侧菜单透明度 ', sidebarSlider, sidebarOutput);
  panel.insertBefore(sidebarLabel, panel.querySelector('div'));

  const makeRangeSetting = (label, aria, key, min, max, value, suffix = '%') => {
    const row = doc.createElement('label'), input = doc.createElement('input'), out = doc.createElement('output');
    input.type = 'range'; input.min = min; input.max = max; input.step = '1';
    input.value = win.localStorage.getItem(key) || value;
    input.setAttribute('aria-label', aria); out.dataset.suffix = suffix;
    row.append(label + ' ', input, out);
    panel.insertBefore(row, panel.querySelector('div'));
    return [input, out];
  };
  const makeColorSetting = (label, aria, key, value) => {
    const row = doc.createElement('label'), input = doc.createElement('input'), reset = doc.createElement('button');
    input.type = 'color'; input.value = win.localStorage.getItem(key) || value;
    input.setAttribute('aria-label', aria);
    reset.type = 'button'; reset.className = 'bui-color-reset'; reset.textContent = '默认';
    reset.onclick = () => { win.localStorage.removeItem(key); input.value = value; applyInterfacePreferences(); syncTheme(); };
    row.append(label + ' ', input, reset);
    panel.insertBefore(row, panel.querySelector('div'));
    return input;
  };

  const panelBgColor = makeColorSetting('窗口背景颜色', '窗口背景颜色', panelBgKey, '#141722');
  const [panelBgAlpha, panelBgAlphaOutput] = makeRangeSetting('窗口背景透明度', '窗口背景透明度', panelBgAlphaKey, '20', '100', '94');
  const [contentAlpha, contentAlphaOutput] = makeRangeSetting('内容透明度', '内容透明度', contentAlphaKey, '20', '100', '100');
  const [glassBlur, glassBlurOutput] = makeRangeSetting('玻璃模糊', '玻璃模糊', blurKey, '0', '50', '30', 'px');
  const borderColor = makeColorSetting('边框颜色', '边框颜色', borderColorKey, '#dae1ff');
  const accentColor = makeColorSetting('流光颜色', '流光颜色', accentKey, '#b5a7ff');
  const [glowStrength, glowOutput] = makeRangeSetting('流光强度', '流光强度', glowKey, '0', '100', '34');
  const [borderWidth, borderWidthOutput] = makeRangeSetting('边框大小', '边框大小', borderWidthKey, '0', '4', '1', 'px');
  const [fontSize, fontSizeOutput] = makeRangeSetting('文字大小', '文字大小', fontSizeKey, '80', '130', '100', '%');
  const [inputAlpha, inputAlphaOutput] = makeRangeSetting('输入框透明度', '输入框透明度', 'baili-input-alpha-v1', '0', '100', '32');
  const [inputBlur, inputBlurOutput] = makeRangeSetting('输入框玻璃强度', '输入框玻璃强度', 'baili-input-blur-v1', '0', '100', '45', '%');
  const [menuBlur, menuBlurOutput] = makeRangeSetting('左侧菜单玻璃', '左侧菜单玻璃', 'baili-menu-blur-v1', '0', '100', '35', '%');

  const hexRgb = value => { const hex = String(value).replace('#', ''); return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) || 0); };

  function applyInterfacePreferences() {
    const soft = controls.dataset.uiStyle === 'soft', border = Number(borderSlider.value) / 100;
    const custom = win.localStorage.getItem(fontColorKey), font = custom || (soft ? '#342b44' : '#f1f2fa');
    const bg = hexRgb(panelBgColor.value), line = hexRgb(borderColor.value);
    const alpha = Number(panelBgAlpha.value) / 100, content = Number(contentAlpha.value) / 100, glow = Number(glowStrength.value) / 100;
    controls.style.setProperty('--ui-bg', `rgba(${bg.join(',')},${alpha})`);
    controls.style.setProperty('--ui-card', `rgba(255,255,255,${(soft ? 0.85 : 0.055) * content})`);
    controls.style.setProperty('--ui-hover', `rgba(255,255,255,${(soft ? 0.92 : 0.1) * content})`);
    controls.style.setProperty('--ui-header', `rgba(${bg.join(',')},${Math.min(1, alpha + 0.02)})`);
    controls.style.setProperty('--ui-line', `rgba(${line.join(',')},${border})`);
    controls.style.setProperty('--ui-text', font);
    controls.style.setProperty('--ui-accent', accentColor.value);
    controls.style.setProperty('--ui-blur', glassBlur.value + 'px');
    controls.style.setProperty('--ui-glow', String(glow));
    controls.style.setProperty('--ui-border-width', borderWidth.value + 'px');
    controls.style.setProperty('--ui-font-scale', String(Number(fontSize.value) / 100));
    fontColor.value = font;
    const entries = [
      [borderOutput, borderSlider, panelBorderKey, '%'],
      [sidebarOutput, sidebarSlider, sidebarAlphaKey, '%'],
      [panelBgAlphaOutput, panelBgAlpha, panelBgAlphaKey, '%'],
      [contentAlphaOutput, contentAlpha, contentAlphaKey, '%'],
      [glassBlurOutput, glassBlur, blurKey, 'px'],
      [glowOutput, glowStrength, glowKey, '%'],
      [borderWidthOutput, borderWidth, borderWidthKey, 'px'],
      [fontSizeOutput, fontSize, fontSizeKey, '%'],
      [inputAlphaOutput, inputAlpha, 'baili-input-alpha-v1', '%'],
      [inputBlurOutput, inputBlur, 'baili-input-blur-v1', '%'],
      [menuBlurOutput, menuBlur, 'baili-menu-blur-v1', '%']
    ];
    for (const [out, input, key, suffix] of entries) {
      out.textContent = input.value + suffix;
      win.localStorage.setItem(key, input.value);
    }
    for (const [input, key] of [[panelBgColor, panelBgKey], [borderColor, borderColorKey], [accentColor, accentKey]]) {
      win.localStorage.setItem(key, input.value);
    }
  }

  for (const input of [borderSlider, panelBgAlpha, contentAlpha, glassBlur, glowStrength, borderWidth, fontSize, panelBgColor, borderColor, accentColor, inputAlpha, inputBlur, menuBlur]) {
    input.oninput = () => { applyInterfacePreferences(); syncTheme(); };
  }
  sidebarSlider.oninput = () => { applyInterfacePreferences(); syncTheme(); };
  fontColor.oninput = () => { win.localStorage.setItem(fontColorKey, fontColor.value); applyInterfacePreferences(); };
  fontReset.onclick = () => { win.localStorage.removeItem(fontColorKey); applyInterfacePreferences(); };

  const themeStyle = doc.createElement('style');
  themeStyle.id = 'baili-theme-surfaces';
  const markedSurfaces = new Map();
  const markedSidebars = new Set();

  const MAIN_PANE_QUERY = '[data-testid="conversation-view"], [data-testid="coordinator-welcome"], [data-baili-dsh-card], [data-testid="agent-input-box"]';
  const SIDEBAR_SEEDS_QUERY = [
    '[data-testid="conversation-row-sidebar"]',
    '[data-testid="past-conversations"]',
    '[data-testid="project-header"]',
    '[data-testid="history-list"]',
    '[data-testid="tab-file-tree-sidebar"]',
    '[data-testid="conversation-list-sidebar"]'
  ].join(',');

  function findSidebarRoots() {
    const appRoot = doc.getElementById('root');
    if (!appRoot) return [];
    const found = new Set();
    const vw = win.innerWidth || 1200, vh = win.innerHeight || 800;

    // 1) Seed-based climb: highest container inside #root that does NOT contain the main chat pane or top titlebar
    for (const seed of appRoot.querySelectorAll(SIDEBAR_SEEDS_QUERY)) {
      if (!seed.getClientRects().length) continue;
      let candidate = null;
      for (let el = seed; el && el !== appRoot && el !== doc.body; el = el.parentElement) {
        if (el.querySelector(MAIN_PANE_QUERY)) break;
        if (el.matches('[class*="@container/titlebar"]')) break;
        const r = el.getBoundingClientRect();
        if (r.width >= 120 && r.width <= vw * 0.56 && r.height >= vh * 0.35 && r.left <= 32) {
          candidate = el;
        }
      }
      if (candidate) found.add(candidate);
    }

    // 2) Geometric fallback: left-docked <aside> or split-pane column when conversation list is empty
    if (!found.size) {
      for (const el of appRoot.querySelectorAll('aside, nav, [data-panel], [data-sidebar], div')) {
        if (found.size >= 2) break;
        if (!el.getClientRects().length) continue;
        const r = el.getBoundingClientRect();
        if (r.left < -2 || r.left > 16 || r.top > 96) continue;
        if (r.width < 160 || r.width > Math.min(460, vw * 0.48) || r.height < vh * 0.55) continue;
        if (el.querySelector(MAIN_PANE_QUERY)) continue;
        // Prefer outermost left column that doesn't wrap main pane
        let topCol = el;
        for (let p = el.parentElement; p && p !== appRoot; p = p.parentElement) {
          if (p.querySelector(MAIN_PANE_QUERY)) break;
          const pr = p.getBoundingClientRect();
          if (pr.left <= 16 && pr.width <= Math.min(480, vw * 0.5) && pr.height >= vh * 0.55) topCol = p;
        }
        found.add(topCol);
      }
    }

    // Remove any nested duplicates (keep outermost sidebar roots)
    return [...found].filter(el => ![...found].some(other => other !== el && other.contains(el)));
  }

  function markSurfacesAndSidebar() {
    const activeSurfaces = new Set();
    const shouldActivate = skinActive && (mediaVisualReady || strength === 0);
    const sidebars = shouldActivate ? findSidebarRoots() : [];
    const nextSidebars = new Set(sidebars);

    for (const oldSb of markedSidebars) {
      if (!nextSidebars.has(oldSb)) {
        oldSb.removeAttribute('data-baili-agy-sidebar-root');
        markedSidebars.delete(oldSb);
      }
    }
    for (const sb of nextSidebars) {
      if (!markedSidebars.has(sb)) {
        sb.setAttribute('data-baili-agy-sidebar-root', '');
        markedSidebars.add(sb);
      }
    }

    if (shouldActivate) {
      const seeds = [
        ...doc.querySelectorAll('[data-baili-dsh-card], [data-testid="conversation-view"], [data-testid="coordinator-welcome"]'),
        ...sidebars
      ];
      for (const seed of seeds) {
        for (let p = seed.parentElement; p && p !== doc.body; p = p.parentElement) {
          if (nextSidebars.has(p) || [...nextSidebars].some(sb => sb.contains(p))) continue;
          if (p.matches('[role="dialog"], [role="menu"], [role="listbox"], [data-testid="model-selector-panel"], [data-baili-dsh-card]')) continue;
          activeSurfaces.add(p);
          if (!markedSurfaces.has(p)) {
            markedSurfaces.set(p, p.getAttribute('data-baili-agy-surface'));
            p.setAttribute('data-baili-agy-surface', '');
          }
        }
      }
    }

    for (const [node, old] of markedSurfaces) {
      if (activeSurfaces.has(node)) continue;
      if (old === null) node.removeAttribute('data-baili-agy-surface');
      else node.setAttribute('data-baili-agy-surface', old);
      markedSurfaces.delete(node);
    }
  }

  function applyComposerSurface() {
    markSurfacesAndSidebar();
    const shouldActivate = skinActive && (mediaVisualReady || strength === 0);
    const darkTone = resolveDarkMode();
    const tone = darkTone ? '14,17,26' : '255,255,255';
    const alpha = Number(inputAlpha.value) / 100, glass = Number(inputBlur.value) / 100, px = Math.round(glass * 40);
    for (const el of doc.querySelectorAll('[data-baili-dsh-card], #antigravity\\.agentSidePanelInputBox, [data-testid="agent-input-box"] .surface-composer')) {
      if (!shouldActivate) {
        for (const prop of ['background-color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter', 'box-shadow']) el.style.removeProperty(prop);
        continue;
      }
      if (!el.getBoundingClientRect().width) continue;
      el.style.setProperty('background-color', `rgba(${tone},${alpha})`, 'important');
      el.style.setProperty('background-image', glass ? `linear-gradient(135deg,rgba(255,255,255,${(glass * 0.16).toFixed(3)}),rgba(181,167,255,${(glass * 0.08).toFixed(3)}))` : 'none', 'important');
      el.style.setProperty('backdrop-filter', px ? `blur(${px}px) saturate(${(1.05 + glass * 0.35).toFixed(2)})` : 'none', 'important');
      el.style.setProperty('-webkit-backdrop-filter', px ? `blur(${px}px) saturate(${(1.05 + glass * 0.35).toFixed(2)})` : 'none', 'important');
      el.style.setProperty('box-shadow', glass ? `0 0 0 1px rgba(181,167,255,${(glass * 0.2).toFixed(3)}),0 8px ${Math.round(glass * 28)}px rgba(84,65,165,${(glass * 0.32).toFixed(3)})` : 'none', 'important');
    }
  }

  function syncTheme() {
    if (disposed) return;
    const shouldActivate = skinActive && (mediaVisualReady || strength === 0);
    root.toggleAttribute('data-baili-agy-active', shouldActivate);
    const selectedDark = resolveDarkMode();
    const tone = selectedDark ? '14,17,26' : '248,250,253';
    const base = selectedDark ? 'var(--background,#12141c)' : 'var(--background,#f5f7fa)';
    const hoverRow = selectedDark ? 'rgba(255,255,255,.08)' : 'rgba(15,23,42,.06)';
    const activeRow = selectedDark ? 'rgba(181,167,255,.16)' : 'rgba(104,87,223,.12)';
    const alpha = Number(opacitySlider.value) / 100, sidebarA = Number(sidebarSlider.value) / 100;
    const inputA = Number(inputAlpha.value) / 100, sidebarGlass = Number(menuBlur.value) / 100;
    const sidebarPx = Math.round(sidebarGlass * 38);
    opacityOutput.textContent = opacitySlider.value + '%';
    sidebarOutput.textContent = sidebarSlider.value + '%';
    win.localStorage.setItem('baili-menu-alpha-v1', opacitySlider.value);

    const next = shouldActivate ? `
html[data-baili-agy-active]{--baili-base:${base};--baili-shell:rgba(${tone},.16);--baili-panel:rgba(${tone},${Math.max(0.25, alpha)});--baili-sidebar:rgba(${tone},${sidebarA});--baili-input:rgba(${tone},${inputA});--baili-readable:rgba(${tone},.86)}
html[data-baili-agy-active] [data-baili-agy-sidebar-root]{background-color:var(--baili-sidebar)!important;background-image:none!important;backdrop-filter:${sidebarPx ? `blur(${sidebarPx}px) saturate(1.14)` : 'none'}!important;-webkit-backdrop-filter:${sidebarPx ? `blur(${sidebarPx}px) saturate(1.14)` : 'none'}!important;transition:background-color .15s ease}
html[data-baili-agy-active] [data-baili-agy-sidebar-root] :where(div,section,nav,aside,header,footer,ul,li):not([role="menu"]):not([role="listbox"]):not([role="dialog"]):not([data-radix-popper-content-wrapper]){background-color:transparent!important;background-image:none!important}
html[data-baili-agy-active] [data-baili-agy-sidebar-root] :is([data-testid="conversation-row-sidebar"]:hover,button:hover,a:hover){background-color:${hoverRow}!important}
html[data-baili-agy-active] [data-baili-agy-sidebar-root] :is([data-testid="conversation-row-sidebar"][aria-selected="true"],[data-testid="conversation-row-sidebar"][data-active="true"],[data-testid="conversation-row-sidebar"][data-state="active"],[aria-current="page"]){background-color:${activeRow}!important}
html[data-baili-agy-active] :is([role="menu"],[role="listbox"],[data-testid="model-selector-panel"],[data-radix-menu-content],[data-radix-popover-content],[data-radix-popper-content-wrapper]>*){background-color:var(--baili-panel)!important;backdrop-filter:blur(18px) saturate(1.12)!important;-webkit-backdrop-filter:blur(18px) saturate(1.12)!important}
` : '';
    if (themeStyle.textContent !== next) themeStyle.textContent = next;
    applyComposerSurface();
    applyBrowserOpacity();
  }

  function setSkinActive(on) {
    skinActive = !!on;
    if (!skinActive) {
      customBg.pause(); customBg.style.display = 'none'; customImg.style.display = 'none';
      scene?.pause(true); scene?.show(false);
      wallpaper?.pause(true); wallpaper?.show(false);
      frame.style.display = 'none'; frame.hidden = true;
    } else {
      frame.style.display = 'block'; frame.hidden = strength === 0;
      if (phase === 'background') void useBg(currentBg);
    }
    syncTheme();
  }

  controls.querySelector('[data-action=restore]').onclick = () => {
    setSkinActive(false);
    mediaPanel.hidden = true;
  };

  controls.querySelector('[data-action=reset-default]').onclick = () => {
    skinActive = true;
    backgroundPaused = false;
    controls.querySelector('[data-action=pause]').textContent = '暂停背景';
    currentBg = 0;
    wantedBg = bgItems[0].id;
    win.localStorage.setItem(selectionKey, wantedBg);
    appearance.value = 'auto';
    win.localStorage.setItem(appearanceKey, 'auto');
    browserOpacity.value = '85';
    opacitySlider.value = '24';
    sidebarSlider.value = '22';
    inputAlpha.value = '32';
    inputBlur.value = '45';
    menuBlur.value = '35';
    strength = 0.25;
    slider.value = '25';
    output.textContent = '25%';
    applyInterfacePreferences();
    applyAppearance();
    syncTheme();
    setStrength(0.25);
    void useBg(0);
    renderMedia();
  };

  let themeTimer = 0;
  const themeObserver = new win.MutationObserver(() => { win.clearTimeout(themeTimer); themeTimer = win.setTimeout(() => { applyAppearance(); syncTheme(); }, 40); });
  themeObserver.observe(root, {attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-mode']});
  themeObserver.observe(doc.querySelector('#root'), {attributes: true, attributeFilter: ['class', 'style', 'data-theme']});
  const composerObserver = new win.MutationObserver(() => { win.clearTimeout(themeTimer); themeTimer = win.setTimeout(applyComposerSurface, 45); });
  composerObserver.observe(doc.querySelector('#root'), {childList: true, subtree: true});
  opacitySlider.oninput = () => { syncTheme(); };

  function backgroundSync() {
    if (phase !== 'background' || !skinActive) return;
    const hold = backgroundPaused || strength === 0 || reduce.checked;
    if (hold) customBg.pause();
    else if (customBg.style.display === 'block' && customBg.src) customBg.play().catch(() => {});
    if (config.nativeIntro) { scene?.pause(true); scene?.show(false); return; }
    if (wallpaperReady && !workStarted) { wallpaper.start(); workStarted = true; }
    scene?.pause(wallpaperReady || hold);
    wallpaper?.show(wallpaperReady && customBg.style.display === 'none' && customImg.style.display === 'none');
    wallpaper?.pause(hold);
  }

  function setStrength(value) {
    strength = Math.max(0, Math.min(1, Number(value) || 0));
    output.textContent = Math.round(strength * 100) + '%';
    if (phase === 'background' && skinActive) {
      frame.style.opacity = String(strength);
      frame.hidden = strength === 0;
      syncTheme();
      backgroundSync();
    }
  }

  let introFadeTimer = 0, introSubTimer = 0, introSubEl = null;

  function clearIntroTimers() {
    win.clearTimeout(introFadeTimer); introFadeTimer = 0;
    win.clearInterval(introSubTimer); introSubTimer = 0;
    if (introSubEl) { introSubEl.remove(); introSubEl = null; }
  }

  function startIntroTimeline() {
    clearIntroTimers();
    const isWynne = config.introPreset === 'wynneceles' || String(config.introPreset || '').toLowerCase().endsWith('白璃_intro.mov');
    const isAgy = !config.introPreset || config.introPreset === 'antigravity';
    const fadeSec = isWynne ? 11.4 : (isAgy ? 12.93 : 0);
    if (fadeSec > 0) {
      introFadeTimer = win.setTimeout(() => {
        if (!disposed && phase === 'playing') {
          frame.style.transition = 'opacity 1.2s ease';
          frame.style.opacity = String(strength);
          win.setTimeout(() => {
            frame.style.transition = '';
            if (!disposed && phase === 'playing') finish();
          }, 1200);
        }
      }, fadeSec * 1000);
    }
    if (isWynne) {
      const subs = [
        {text: 'Every answer... is already in my hand.', start: 3.2, end: 7.2},
        {text: 'All I lack... is your question.', start: 8.65, end: 11.6}
      ];
      const el = doc.createElement('div');
      Object.assign(el.style, {
        position: 'absolute', left: '50%', bottom: '15%', transform: 'translate(-50%, 50%)',
        maxWidth: 'calc(100% - 40px)', color: '#fff', textAlign: 'center', whiteSpace: 'nowrap',
        opacity: '0', pointerEvents: 'none', zIndex: '2',
        fontFamily: '"Bodoni MT","Bodoni 72",Georgia,"Times New Roman",serif', fontStyle: 'italic',
        textShadow: '0 0 2px rgba(0,0,0,.95), 0 0 4px rgba(0,0,0,.9), 0 0 8px rgba(0,0,0,.75)'
      });
      frame.appendChild(el);
      introSubEl = el;
      introSubTimer = win.setInterval(() => {
        if (disposed || phase !== 'playing') { clearIntroTimers(); return; }
        const t = Number(scene?.status()?.currentTime) || 0;
        const hit = subs.find(s => t >= s.start && t <= s.end);
        if (!hit) { el.style.opacity = '0'; return; }
        const sz = Math.max(18, Math.min((win.innerWidth * 0.6) / 15.5, win.innerHeight * 0.09));
        el.style.fontSize = sz.toFixed(1) + 'px';
        if (el.textContent !== hit.text) el.textContent = hit.text;
        const a = Math.min(1, (t - hit.start) / 0.5, (hit.end - t) / 0.5);
        el.style.opacity = String(Math.max(0, a));
      }, 33);
    }
  }

  function finish() {
    if (disposed) return;
    clearIntroTimers();
    frame.style.transition = '';
    phase = 'background';
    scene?.pause(true); scene?.show(false);
    if (bgItems[currentBg]) void useBg(currentBg);
    frame.style.zIndex = '0';
    frame.style.opacity = String(strength);
    frame.style.pointerEvents = 'none';
    frame.hidden = !skinActive || strength === 0;
    skip.hidden = true;
    syncTheme();
    backgroundSync();
    if (previousFocus?.isConnected) previousFocus.focus({preventScroll: true});
  }

  let prefsSocket, retryPrefs, lastLibraryRequest = '', lastGlowRequest = '', lastReplayRequest = '', lastPresetRevision = -1;

  function resolveIntroSrc() {
    if (assets.customIntro) return assets.customIntro;
    if (config.introPreset === 'baili') return assets.bailiIntro || assets.antigravityIntro;
    if (config.introPreset === 'wynneceles') return assets.wynneIntro || assets.antigravityIntro;
    if (config.introPreset === 'antigravity') return assets.antigravityIntro;
    const activeItem = bgItems[currentBg] || bgItems[0];
    return activeItem?.introUrl || assets.antigravityIntro || assets.bailiIntro;
  }

  function replayInWindow() {
    if (!ready || disposed) return;
    if (!skinActive) setSkinActive(true);
    const introSrc = resolveIntroSrc();
    if (!introSrc) return;
    scene?.dispose();
    scene = mountVideo(win, frame, introSrc, {...config, loop: false}, finish);
    phase = 'playing';
    frame.style.display = 'block';
    customBg.pause(); customBg.style.display = 'none'; customImg.style.display = 'none';
    frame.hidden = false;
    frame.style.zIndex = '2147483640';
    frame.style.opacity = '1';
    frame.style.pointerEvents = 'none';
    skip.hidden = false;
    workStarted = false;
    wallpaper?.show(false);
    scene.ready.then(() => {
      if (disposed || phase !== 'playing') return;
      scene.sound(sound.checked);
      scene.show(true);
      scene.pause(false);
      scene.replay();
      startIntroTimeline();
    }).catch(() => finish());
  }

  function replay() {
    if (!ready || disposed) return;
    if (!config.inAppReplay && prefsSocket && prefsSocket.readyState === win.WebSocket.OPEN) {
      try {
        prefsSocket.send('replay');
        panel.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        return;
      } catch {}
    }
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    replayInWindow();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearIntroTimers();
    phase = 'disposed';
    cleanupDeletion();
    cleanupPanels();
    win.removeEventListener('resize', onResizePos);
    win.clearTimeout(retryPrefs);
    prefsSocket?.close();
    win.clearTimeout(watchdog);
    win.clearTimeout(themeTimer);
    win.clearTimeout(presentationTimer);
    themeObserver.disconnect();
    composerObserver?.disconnect();
    for (const [node, old] of markedSurfaces) {
      if (old === null) node.removeAttribute('data-baili-agy-surface');
      else node.setAttribute('data-baili-agy-surface', old);
    }
    markedSurfaces.clear();
    for (const sb of markedSidebars) sb.removeAttribute('data-baili-agy-sidebar-root');
    markedSidebars.clear();
    root.removeAttribute('data-baili-agy-active');
    doc.querySelectorAll('webview, iframe[src^="plugin:"]').forEach(v => { v.style.opacity = ''; });
    for (const el of doc.querySelectorAll('[data-baili-dsh-card], #antigravity\\.agentSidePanelInputBox, [data-testid="agent-input-box"] .surface-composer')) {
      for (const prop of ['background-color', 'background-image', 'backdrop-filter', '-webkit-backdrop-filter', 'box-shadow']) el.style.removeProperty(prop);
    }
    themeStyle.remove();
    wallpaper?.dispose();
    scene?.dispose();
    customBg.pause(); customBg.removeAttribute('src'); customBg.load();
    audio.pause(); audio.removeAttribute('src'); audio.load();
    for (const u of hydratedUrls) { try { win.URL.revokeObjectURL(u); } catch {} }
    win.removeEventListener('keydown', key, true);
    win.removeEventListener('pagehide', dispose);
    frame.remove();
    controls.remove();
    style.remove();
    delete win.__bailiCodexSkin;
    delete win.__bailiAntigravitySkin;
  }

  function connectPrefs() {
    if (disposed || !config.uiPort || !config.uiKey) return;
    try { prefsSocket = new win.WebSocket('ws://127.0.0.1:' + config.uiPort); } catch { return; }
    prefsSocket.onopen = () => prefsSocket.send(config.uiKey);
    prefsSocket.onmessage = e => {
      try {
        const pref = JSON.parse(e.data);
        if (Number.isFinite(pref.alpha) && pref.alpha >= 0 && pref.alpha <= 1) {
          slider.value = String(Math.round(pref.alpha * 100));
          setStrength(pref.alpha);
        }
        if (typeof pref.preset === 'string' && Number.isFinite(pref.revision) && pref.revision !== lastPresetRevision) {
          const isUpdate = lastPresetRevision >= 0;
          lastPresetRevision = pref.revision;
          if (isUpdate) {
            const idx = bgItems.findIndex(x => x.preset === pref.preset);
            if (idx >= 0 && idx !== currentBg) void selectBackground(idx);
          }
        }
        if (pref.libraryRequest && pref.libraryRequest !== lastLibraryRequest) {
          lastLibraryRequest = pref.libraryRequest;
          panel.hidden = true; toggle.setAttribute('aria-expanded', 'false');
          mediaPanel.hidden = false; mediaToggle.setAttribute('aria-expanded', 'true');
          positionOpenPanels();
          renderMedia();
        }
        if (Number.isFinite(pref.introVolume) && pref.introVolume >= 0 && pref.introVolume <= 1) {
          config.introVolume = pref.introVolume;
          scene?.setVolume?.(pref.introVolume);
        }
        if (typeof pref.introPreset === 'string' && pref.introPreset) {
          config.introPreset = pref.introPreset;
          if (pref.customIntroUrl !== undefined) assets.customIntro = pref.customIntroUrl || '';
        }
        if (pref.replayRequest && pref.replayRequest !== lastReplayRequest) {
          lastReplayRequest = pref.replayRequest;
          replayInWindow();
        }
        if (pref.glowRequest && pref.glowRequest !== lastGlowRequest) {
          lastGlowRequest = pref.glowRequest;
          panel.hidden = true; mediaPanel.hidden = true;
          toggle.setAttribute('aria-expanded', 'false'); mediaToggle.setAttribute('aria-expanded', 'false');
          win.__bailiDsh?.openSettings?.();
        }
      } catch {}
    };
    prefsSocket.onclose = () => { if (!disposed) retryPrefs = win.setTimeout(connectPrefs, 2000); };
  }
  connectPrefs();

  function showPanel() {
    mediaPanel.hidden = true; mediaToggle.setAttribute('aria-expanded', 'false');
    panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) positionOpenPanels();
  }
  function key(e) {
    if (e.ctrlKey && e.altKey && e.code === 'KeyB') { e.preventDefault(); showPanel(); }
    else if (e.key === 'Escape' && phase === 'playing') { e.preventDefault(); scene?.skip(); finish(); }
  }
  toggle.onclick = showPanel;
  skip.onclick = () => { scene?.skip(); finish(); };
  slider.oninput = () => setStrength(Number(slider.value) / 100);
  reduce.onchange = () => { scene?.setReduced(reduce.checked); wallpaper?.setReduced(reduce.checked); backgroundSync(); };
  controls.querySelector('[data-action=replay]').onclick = replay;
  controls.querySelector('[data-action=pause]').onclick = e => {
    backgroundPaused = !backgroundPaused;
    if (phase === 'background') backgroundSync();
    else scene?.pause(backgroundPaused);
    e.target.textContent = backgroundPaused ? '继续背景' : '暂停背景';
  };

  let watchdog = win.setTimeout(() => { if (!presented && !config.nativeIntro) { failure = 'No visible progressing first frame'; finish(); } }, 12000);
  function confirmPresentation() {
    if (disposed) return;
    const s = scene?.status(), r = frame.getBoundingClientRect();
    const bgReady = (customBg.style.display === 'block' && customBg.readyState >= 2) || (customImg.style.display === 'block' && customImg.naturalWidth > 0);
    if (ready && !doc.hidden && r.width > 0 && r.height > 0 && (s?.presented || bgReady)) {
      presented = true;
      mediaVisualReady = true;
      syncTheme();
      win.clearTimeout(watchdog);
      return;
    }
    presentationTimer = win.setTimeout(confirmPresentation, 90);
  }

  function initialize() {
    if (disposed) return;
    try {
      void hydrateActiveIfNeeded();
      if (config.nativeIntro) {
        ready = true;
        win.clearTimeout(watchdog);
        finish();
        confirmPresentation();
        return;
      }
      const introSrc = resolveIntroSrc();
      scene = mountVideo(win, frame, introSrc, {...config, loop: false}, finish);
      scene.ready.then(() => {
        if (disposed) return;
        ready = true;
        if (phase === 'loading') phase = 'playing';
        frame.hidden = false;
        frame.style.display = 'block';
        frame.style.opacity = '1';
        frame.style.zIndex = '2147483640';
        skip.hidden = false;
        scene.sound(sound.checked);
        scene.show(true);
        scene.setReduced(reduce.checked);
        startIntroTimeline();
        confirmPresentation();
        if (reduce.checked) { scene.skip(); finish(); }
      }).catch(() => {
        ready = true;
        finish();
        confirmPresentation();
      });
    } catch {
      dispose();
    }
  }

  const skinApi = {
    dispose,
    replay,
    openSettings: showPanel,
    openMediaLibrary: () => {
      panel.hidden = true; toggle.setAttribute('aria-expanded', 'false');
      mediaPanel.hidden = false; mediaToggle.setAttribute('aria-expanded', 'true');
      positionOpenPanels();
      renderMedia();
    },
    status: () => ({
      ready,
      assetsHydrated,
      mediaVisualReady,
      sidebarRoots: markedSidebars.size,
      nativeBackground: !!config.nativeIntro,
      rendererReady: !!win.__bailiDsh && phase === 'background' && (mediaVisualReady || reduce.checked || strength === 0),
      presented,
      failure,
      visibility: doc.visibilityState,
      phase,
      strength,
      currentPreset: bgItems[currentBg]?.preset || 'custom',
      backgroundPaused,
      scene: scene?.status(),
      wallpaper: wallpaper?.status()
    })
  };
  win.__bailiCodexSkin = skinApi;
  win.__bailiAntigravitySkin = skinApi;

  function upgradePanels() {
    const make = (tag, cls, text) => { const el = doc.createElement(tag); el.className = cls; if (text) el.textContent = text; return el; };
    const uiStyle = make('style', '');
    uiStyle.textContent = `
#baili-controls{overflow:visible;max-height:none;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI","PingFang SC",sans-serif}
#baili-controls{--ui-bg:rgba(20,23,34,.94);--ui-card:rgba(255,255,255,.055);--ui-hover:rgba(255,255,255,.1);--ui-line:rgba(255,255,255,.1);--ui-text:#f1f2fa;--ui-muted:#a3a8bc;--ui-accent:#b5a7ff;--ui-header:rgba(24,27,40,.9)}
#baili-controls[data-ui-style=soft]{--ui-bg:rgba(249,246,253,.96);--ui-card:rgba(255,255,255,.85);--ui-hover:rgba(158,118,191,.1);--ui-line:rgba(90,65,115,.12);--ui-text:#342b44;--ui-muted:#82728e;--ui-accent:#9769b8;--ui-header:rgba(249,246,253,.92)}
#baili-controls .bui-panel{position:fixed;top:88px;right:18px;bottom:auto;width:min(480px,calc(100vw - 32px));max-height:min(760px,calc(100dvh - 106px));padding:0;margin:0;overflow:auto;overscroll-behavior:contain;box-sizing:border-box;border:var(--ui-border-width,1px) solid var(--ui-line);border-radius:20px;background:var(--ui-bg);color:var(--ui-text);box-shadow:0 24px 80px rgba(0,0,0,calc(.12 + var(--ui-glow,.34)*.45)),0 0 calc(34px * var(--ui-glow,.34)) color-mix(in srgb,var(--ui-accent) 55%,transparent),inset 0 1px 0 #ffffff0c;backdrop-filter:blur(var(--ui-blur,30px)) saturate(1.25);scrollbar-width:thin;scrollbar-color:var(--ui-line) transparent;animation:bui-in .18s ease-out}
#baili-controls #baili-media{width:min(640px,calc(100vw - 32px))}
#baili-controls .bui-panel[hidden],#baili-controls [hidden]{display:none!important}
#baili-controls .bui-header{display:flex;align-items:center;justify-content:space-between;position:sticky;top:0;z-index:4;height:56px;padding:0 18px;background:var(--ui-header);backdrop-filter:blur(24px);border-bottom:1px solid var(--ui-line)}
#baili-controls .bui-header h2{font-size:calc(18px * var(--ui-font-scale,1));font-weight:600;margin:0;letter-spacing:.2px}
#baili-controls button{transition:background .16s,transform .16s;border-color:var(--ui-line);color:var(--ui-text);background:var(--ui-card);border-radius:12px;min-height:40px}
#baili-controls button:hover{background:var(--ui-hover)}#baili-controls button:active{transform:scale(.96)}
#baili-controls>.baili-pill-btn{min-height:32px;padding:0 11px;border:1.5px solid rgba(191,211,255,.9);border-radius:10px;background:linear-gradient(135deg,#6857df,#9c62db);color:#fff;font-size:12px;font-weight:700;letter-spacing:.2px;text-shadow:0 1px 2px #302264;box-shadow:0 5px 16px rgba(102,77,222,.38),inset 0 1px 0 rgba(255,255,255,.34)}
#baili-controls>.baili-pill-btn:hover{background:linear-gradient(135deg,#7666ef,#b26ce5);border-color:#fff;box-shadow:0 10px 28px rgba(121,88,235,.55),0 0 0 3px rgba(179,162,255,.18)}
#baili-controls[data-ui-style=soft]>.baili-pill-btn{border-color:#7a489d;background:linear-gradient(135deg,#9a5fb8,#d26da4);color:#fff;text-shadow:0 1px 2px #673766;box-shadow:0 8px 25px rgba(153,82,166,.38),inset 0 1px 0 rgba(255,255,255,.4)}
#baili-controls>.baili-pill-btn[aria-expanded=true]{border-color:#fff;box-shadow:0 0 0 3px rgba(186,170,255,.32),0 10px 30px rgba(102,77,222,.52)}
#baili-controls .bui-close{width:32px;height:32px;min-height:32px;padding:0;border:0;border-radius:50%;font-size:23px;line-height:1;background:var(--ui-hover)}
#baili-controls .bui-content{display:block;padding:18px}
#baili-controls .bui-caption{font-size:12px;letter-spacing:.5px;color:var(--ui-muted);margin:18px 4px 8px;font-weight:500}
#baili-controls .bui-caption:first-child{margin-top:0}
#baili-controls .bui-group{display:block;background:var(--ui-card);border-radius:14px;overflow:hidden;border:var(--ui-border-width,1px) solid var(--ui-line)}
#baili-controls .bui-row{display:flex;align-items:center;gap:12px;min-height:64px;padding:12px;box-sizing:border-box;margin:0;position:relative;flex-wrap:wrap}
#baili-controls .bui-row+.bui-row:before{content:"";position:absolute;top:0;left:50px;right:12px;height:1px;background:var(--ui-line)}
#baili-controls .bui-icon{display:grid;place-items:center;width:30px;height:30px;flex:none;border-radius:9px;background:var(--ui-hover);color:var(--ui-accent);font-size:17px}
#baili-controls .bui-copy{display:block;flex:1;min-width:110px;font-size:calc(14px * var(--ui-font-scale,1));line-height:1.45}
#baili-controls .bui-copy small{display:block;color:var(--ui-muted);font-size:calc(11px * var(--ui-font-scale,1));margin-top:3px}
#baili-controls .bui-row input[type=range]{width:116px;flex:0 1 116px}
#baili-controls output{font-size:11px;white-space:nowrap;color:var(--ui-accent);background:var(--ui-hover);padding:4px 7px;border-radius:8px;min-width:29px;text-align:center}
#baili-controls input[type=range]{appearance:none;height:5px;border:0;border-radius:8px;background:var(--ui-hover);accent-color:var(--ui-accent);min-width:40px}
#baili-controls input[type=range]::-webkit-slider-thumb{appearance:none;width:16px;height:16px;border-radius:50%;background:var(--ui-accent);box-shadow:0 2px 5px #0003}
#baili-controls input[type=checkbox]{appearance:none;position:relative;width:43px;height:26px;border-radius:20px;background:var(--ui-hover);cursor:pointer;transition:.18s;flex:none}
#baili-controls input[type=checkbox]:before{content:"";position:absolute;width:20px;height:20px;left:3px;top:3px;border-radius:50%;background:white;box-shadow:0 1px 4px #0003;transition:.18s}
#baili-controls input[type=checkbox]:checked{background:var(--ui-accent)}#baili-controls input[type=checkbox]:checked:before{transform:translateX(17px)}
#baili-controls input[type=color]{width:38px;height:30px;padding:2px;border:1px solid var(--ui-line);border-radius:9px;background:var(--ui-card);cursor:pointer}#baili-controls input[type=color]::-webkit-color-swatch-wrapper{padding:1px}#baili-controls input[type=color]::-webkit-color-swatch{border:0;border-radius:6px}#baili-controls .bui-color-reset{min-height:32px;padding:5px 9px;font-size:11px}
#baili-controls .bui-segments{display:flex;gap:3px;padding:4px;background:var(--ui-card);border-radius:12px;flex-wrap:wrap}
#baili-controls .bui-segments button{flex:1;border:0;min-height:34px;padding:6px 10px;white-space:nowrap;font-size:12px}
#baili-controls .bui-segments button[aria-pressed=true]{background:var(--ui-accent);color:#fff;box-shadow:0 2px 8px #0002}
#baili-controls .bui-appearance{border:1px solid var(--ui-line);background:color-mix(in srgb,var(--ui-card) 68%,#000 10%);padding:5px}
#baili-controls .bui-appearance button{border:1px solid transparent;color:var(--ui-muted);font-weight:600}
#baili-controls .bui-appearance button[aria-pressed=true]{background:var(--ui-accent);color:#fff;border-color:color-mix(in srgb,var(--ui-accent) 45%,white);box-shadow:0 0 0 2px color-mix(in srgb,var(--ui-accent) 24%,transparent),0 4px 12px #0003}
#baili-controls[data-ui-style=soft] .bui-appearance button:not([aria-pressed=true]){background:#fff;color:#44364f;border-color:#755a842b}
#baili-controls .bui-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:12px}
#baili-controls .bui-note{font-size:11px;line-height:1.6;color:var(--ui-muted);margin:12px 4px}
#baili-controls .media-toolbar{display:flex;gap:8px;margin:14px 0}
#baili-controls .media-toolbar input{background:var(--ui-card);border:1px solid var(--ui-line);border-radius:12px;color:var(--ui-text);padding:10px 12px;min-width:0;flex:1;font:inherit;height:40px;box-sizing:border-box}
#baili-controls select{appearance:none;background:var(--ui-card);color:var(--ui-text);border:1px solid var(--ui-line);padding:8px 12px;border-radius:10px;font:inherit}
#baili-controls #baili-media .media-list{max-height:none;overflow:visible;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin:14px 0}
#baili-controls #baili-media .media-item{position:relative;padding:0;border:var(--ui-border-width,1px) solid var(--ui-line);border-radius:14px;overflow:hidden;background:var(--ui-card);transition:.18s;cursor:pointer;min-width:0;outline:none}
#baili-controls #baili-media .media-item.active{border-color:var(--ui-accent);box-shadow:0 0 0 2px var(--ui-accent)}
#baili-controls #baili-media .media-item.active:after{content:"✓ 使用中";position:absolute;right:6px;top:6px;font-size:10px;padding:4px 6px;border-radius:8px;background:var(--ui-accent);color:white}
#baili-controls #baili-media .media-item img,#baili-controls #baili-media .media-video{width:100%;height:auto;aspect-ratio:16/10;object-fit:cover;border-radius:0;display:block;transition:transform .22s}
#baili-controls #baili-media .media-video{display:grid;place-items:center;background:linear-gradient(135deg,#282638,#514568);font-size:14px}
#baili-controls #baili-media .media-item:hover img{transform:scale(1.04)}
#baili-controls #baili-media .media-item strong{margin:10px 10px 3px;font-size:12px;white-space:normal;overflow-wrap:anywhere;line-height:1.5}
#baili-controls #baili-media .media-item small{margin:0 10px 10px;font-size:10px;color:var(--ui-muted)}
#baili-controls .bui-card-action{margin:0 8px 8px;width:calc(100% - 16px);min-height:32px;font-size:11px;opacity:.7}#baili-controls .media-item:hover .bui-card-action{opacity:1}
#baili-controls #baili-media .music-player{padding:16px;border:1px solid var(--ui-line);border-radius:16px;background:var(--ui-card);margin:16px 0}
#baili-controls #baili-media .music-title{white-space:normal;overflow-wrap:anywhere;color:var(--ui-text)}
#baili-controls #baili-media .music-controls{flex-wrap:wrap;gap:8px}#baili-controls .music-volume{display:flex;align-items:center;gap:7px;flex:1;min-width:160px}
#baili-controls #baili-media .music-controls #baili-music-play{background:var(--ui-accent);color:#fff}
#baili-controls #baili-media .media-row{flex-wrap:wrap;gap:8px;min-height:44px}#baili-controls #baili-media small{color:var(--ui-muted)}
#baili-controls #baili-music-list{grid-template-columns:1fr!important}#baili-controls #baili-music-list .media-item{padding:4px 6px}
#baili-controls .bui-backdrop{position:fixed;inset:0;background:#0505103d;backdrop-filter:blur(3px);z-index:-1}
@keyframes bui-in{from{opacity:0;transform:translateY(-6px) scale(.98)}to{opacity:1;transform:none}}
@media(max-width:520px){#baili-controls .bui-panel{right:16px}#baili-controls #baili-media .media-list{grid-template-columns:repeat(2,minmax(0,1fr))}#baili-controls .bui-row input[type=range]{flex-basis:90px;width:90px}}
@media(prefers-reduced-motion:reduce){#baili-controls *{animation:none!important;transition:none!important}}
`;
    style.append(uiStyle.textContent);
    const backdrop = make('div', 'bui-backdrop'); backdrop.hidden = true; controls.prepend(backdrop);
    function closePanels() {
      panel.hidden = true; mediaPanel.hidden = true;
      toggle.setAttribute('aria-expanded', 'false'); mediaToggle.setAttribute('aria-expanded', 'false');
      backdrop.hidden = true;
    }
    backdrop.onclick = closePanels;
    const bodies = new Map();
    for (const [p, title] of [[panel, '反重力设置'], [mediaPanel, '素材库']]) {
      p.classList.add('bui-panel'); p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', title);
      const body = make('div', 'bui-content'); while (p.firstChild) body.append(p.firstChild);
      const header = make('header', 'bui-header'), h = make('h2', '', title), close = make('button', 'bui-close', '×');
      close.type = 'button'; close.title = '关闭（Esc）'; close.setAttribute('aria-label', '关闭' + title); close.onclick = closePanels;
      header.append(h, close); p.append(header, body); bodies.set(p, body);
    }
    const themes = []; const themeKey = 'baili-panel-style-v1';
    let selectedStyle = win.localStorage.getItem(themeKey) === 'soft' ? 'soft' : 'glass';
    function applyStyle(value) {
      selectedStyle = value; controls.dataset.uiStyle = value; win.localStorage.setItem(themeKey, value);
      for (const b of themes) b.setAttribute('aria-pressed', String(b.dataset.style === value));
      applyInterfacePreferences();
    }
    function themePicker() {
      const bar = make('div', 'bui-segments'); bar.setAttribute('aria-label', '界面风格');
      for (const [id, name] of [['glass', '暗夜玻璃'], ['soft', '暖白雾紫']]) {
        const b = make('button', '', name); b.type = 'button'; b.dataset.style = id; b.onclick = () => applyStyle(id);
        themes.push(b); bar.append(b);
      }
      return bar;
    }
    const body = bodies.get(panel), note = panel.querySelector('p'), actions = panel.querySelector('[data-action=replay]').parentElement;
    const rows = [...body.querySelectorAll(':scope > label')];
    const cycle = rows.find(r => !r.querySelector('input,select')); if (cycle) cycle.className = 'bui-note';
    const group = title => { body.append(make('div', 'bui-caption', title)); const g = make('div', 'bui-group'); body.append(g); return g; };
    body.prepend(themePicker());
    const appearanceGroup = group('外观与壁纸'), generalGroup = group('播放与常规');
    const metadata = {
      '背景强度': ['◐', '背景强度', '调整工作壁纸的可见程度'],
      '右侧浏览器透明度': ['▣', '侧栏面板透明度', '让背景透过右侧内置浏览器与扩展视图'],
      '明暗模式': ['☼', '明暗模式', '默认跟随 Antigravity 宿主明暗主题'],
      '菜单透明度': ['▤', '菜单透明度', '调整模型菜单与弹出菜单的背景透明度'],
      '输入框透明度': ['▱', '输入框透明度', '0% 完全透明，100% 完全不透明'],
      '输入框玻璃强度': ['◇', '输入框玻璃', '0% 关闭玻璃，100% 强磨砂流光玻璃'],
      '左侧菜单玻璃': ['▦', '左侧会话栏玻璃', '控制左侧会话栏磨砂玻璃强度，0% 完全关闭'],
      '窗口背景颜色': ['◉', '窗口背景颜色', '设置控制面板与素材库的背景色'],
      '窗口背景透明度': ['◌', '窗口背景透明度', '调整面板本身透明程度'],
      '内容透明度': ['▧', '内容透明度', '调整分组卡片与控件透明度'],
      '玻璃模糊': ['◇', '玻璃模糊', '控制面板磨砂玻璃强度'],
      '边框颜色': ['□', '边框颜色', '设置窗口、卡片和素材边框'],
      '窗口边框透明度': ['◇', '边框透明度', '调整设置与素材库描边透明度'],
      '边框大小': ['▣', '边框大小', '调整边框粗细'],
      '界面字体颜色': ['A', '界面字体', '自定义两个窗口的文字颜色'],
      '文字大小': ['T', '文字大小', '调整标题和设置文字尺寸'],
      '流光颜色': ['✦', '流光颜色', '设置强调色和窗口外发光颜色'],
      '流光强度': ['✧', '流光强度', '调整窗口外发光强弱'],
      '左侧菜单透明度': ['◫', '左侧会话栏透明度', '0% 完全透出壁纸，100% 不透明底色'],
      '减少动态效果': ['≈', '减少动态效果', '降低持续动画与运动'],
      '启用启动音乐': ['♫', '启动音乐', '重播开场动画时生效']
    };
    for (const row of rows) {
      const input = row.querySelector('input,select'); if (!input) continue;
      const key = input.getAttribute('aria-label'), meta = metadata[key] || ['◉', key, ''];
      const copy = make('span', 'bui-copy', meta[1]); copy.append(make('small', '', meta[2]));
      for (const n of [...row.childNodes]) if (n.nodeType === 3) n.remove();
      row.prepend(make('span', 'bui-icon', meta[0]), copy);
      row.className = 'bui-row';
      (input.type === 'checkbox' ? generalGroup : appearanceGroup).append(row);
    }
    actions.className = 'bui-actions'; body.append(actions);
    if (cycle) body.append(cycle);
    if (note) { note.className = 'bui-note'; body.append(note); }

    const appearanceRow = appearance.parentElement; appearance.hidden = true;
    const segments = make('div', 'bui-segments bui-appearance');
    for (const option of appearance.options) {
      const b = make('button', '', option.textContent); b.type = 'button'; b.dataset.value = option.value;
      b.onclick = () => { appearance.value = option.value; appearance.dispatchEvent(new win.Event('change', {bubbles: true})); };
      segments.append(b);
    }
    appearanceRow.append(segments);
    const syncSegments = () => { for (const b of segments.children) b.setAttribute('aria-pressed', String(b.dataset.value === appearance.value)); };
    appearance.addEventListener('change', syncSegments); syncSegments();

    const mediaBody = bodies.get(mediaPanel); mediaBody.querySelector('h3')?.remove(); mediaBody.prepend(themePicker());
    const tabs = make('div', 'bui-segments'); let category = 'all';
    for (const [value, title] of [['all', '全部'], ['video', '视频'], ['image', '图片'], ['music', '音乐']]) {
      const b = make('button', '', title); b.type = 'button'; b.dataset.category = value;
      b.onclick = () => { category = value; for (const x of tabs.children) x.setAttribute('aria-pressed', String(x === b)); decorateMedia(); };
      b.setAttribute('aria-pressed', String(value === 'all'));
      tabs.append(b);
    }
    mediaBody.insertBefore(tabs, mediaBody.querySelector('.media-toolbar'));
    function decorateMedia() {
      for (const card of bgList.children) {
        const item = bgItems[Number(card.dataset.bg)] || {name: card.querySelector('strong')?.textContent || '素材', kind: card.querySelector('small')?.textContent.startsWith('图片') ? 'image' : 'video'};
        card.hidden = category === 'music' || (category === 'image' && item.kind !== 'image') || (category === 'video' && item.kind === 'image');
        card.tabIndex = 0; card.setAttribute('role', 'button'); card.setAttribute('aria-label', '应用 ' + item.name);
        card.setAttribute('aria-pressed', String(card.classList.contains('active')));
        card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); card.click(); } };
        if (!card.querySelector('.bui-card-action')) { const b = make('button', 'bui-card-action', '应用背景'); b.type = 'button'; card.append(b); }
      }
      musicList.hidden = category !== 'all' && category !== 'music';
    }
    const cardsObserver = new win.MutationObserver(decorateMedia); cardsObserver.observe(bgList, {childList: true}); decorateMedia();
    const visibilityObserver = new win.MutationObserver(() => { backdrop.hidden = panel.hidden && mediaPanel.hidden; syncSegments(); });
    visibilityObserver.observe(panel, {attributes: true, attributeFilter: ['hidden']});
    visibilityObserver.observe(mediaPanel, {attributes: true, attributeFilter: ['hidden']});
    const oldShow = toggle.onclick; toggle.onclick = () => { mediaPanel.hidden = true; mediaToggle.setAttribute('aria-expanded', 'false'); oldShow(); };
    const escape = e => { if (e.key === 'Escape' && (!panel.hidden || !mediaPanel.hidden)) { e.preventDefault(); e.stopImmediatePropagation(); closePanels(); } };
    win.addEventListener('keydown', escape, true);
    applyStyle(selectedStyle);
    return () => { cardsObserver.disconnect(); visibilityObserver.disconnect(); win.removeEventListener('keydown', escape, true); };
  }

  const cleanupPanels = upgradePanels();
  const cleanupDeletion = installDeletion();

  function installDeletion() {
    const css = doc.createElement('style');
    css.textContent = `#baili-controls .baili-context{position:fixed;z-index:8;width:190px;padding:6px;border-radius:13px;border:1px solid var(--ui-line);background:var(--ui-bg);backdrop-filter:blur(24px);box-shadow:0 12px 36px #0005}#baili-controls .baili-context button{width:100%;min-height:42px;text-align:left;border:0;color:#eb687e;background:transparent}#baili-controls .baili-context button:disabled{color:var(--ui-muted);cursor:default}#baili-controls .baili-delete-note{position:fixed;bottom:78px;left:50%;transform:translateX(-50%);z-index:9;background:var(--ui-bg);border:1px solid var(--ui-line);color:var(--ui-text);padding:12px 18px;border-radius:12px;box-shadow:0 8px 30px #0004;max-width:calc(100vw - 60px);line-height:1.5}`;
    style.append(css.textContent);
    let menu, note, noteTimer; const pending = new Set();
    const dismiss = () => { menu?.remove(); menu = null; };
    function notify(message) {
      note?.remove(); win.clearTimeout(noteTimer);
      note = doc.createElement('div'); note.className = 'baili-delete-note'; note.setAttribute('role', 'status');
      note.textContent = message; controls.append(note);
      noteTimer = win.setTimeout(() => { note?.remove(); note = null; }, 4500);
    }
    async function removeItem(kind, id) {
      const items = kind === 'music' ? musicItems : bgItems;
      const item = items.find(x => x.id === id);
      if (!item || item.builtin || pending.has(id)) return;
      pending.add(id);
      try {
        await mediaDB.remove(id); if (disposed) return;
        const index = items.findIndex(x => x.id === id); if (index < 0) return;
        const current = kind === 'music' ? currentMusic : currentBg;
        items.splice(index, 1);
        if (kind === 'music') {
          if (index === current) {
            audio.pause(); audio.removeAttribute('src'); audio.load();
            musicPlay.textContent = '▶'; musicProgress.value = '0'; musicProgress.style.setProperty('--progress', '0%');
            musicCurrent.textContent = '0:00'; musicTotal.textContent = '0:00';
            if (items.length) loadMusic(Math.min(index, items.length - 1), false);
            else { currentMusic = 0; musicTitle.textContent = '未选择音乐'; musicSubtitle.textContent = '本地音乐'; }
          } else if (index < current) currentMusic--;
        } else if (index === current) { await selectBackground(0); } else if (index < current) currentBg--;
        for (const url of [item.url, item.silentUrl]) if (url?.startsWith('blob:')) win.URL.revokeObjectURL(url);
        renderMedia(); notify('已从素材库删除「' + item.name + '」，原始文件保留');
      } catch (error) { notify('删除失败，请重试：' + (error?.message || '存储不可用')); }
      finally { pending.delete(id); }
    }
    function context(event) {
      const card = event.target.closest('[data-bg],[data-music]'); if (!card) return;
      event.preventDefault(); event.stopPropagation(); dismiss();
      const kind = card.hasAttribute('data-music') ? 'music' : 'background';
      const items = kind === 'music' ? musicItems : bgItems;
      const index = Number(kind === 'music' ? card.dataset.music : card.dataset.bg), item = items[index];
      if (!item) return;
      menu = doc.createElement('div'); menu.className = 'baili-context'; menu.setAttribute('role', 'menu');
      const button = doc.createElement('button'); button.type = 'button'; button.setAttribute('role', 'menuitem');
      button.textContent = item.builtin ? '内置素材不可删除' : '删除素材'; button.disabled = !!item.builtin;
      button.onclick = () => { dismiss(); void removeItem(kind, item.id); };
      menu.append(button); controls.append(menu);
      menu.style.left = Math.max(8, Math.min(event.clientX, win.innerWidth - menu.offsetWidth - 8)) + 'px';
      menu.style.top = Math.max(8, Math.min(event.clientY, win.innerHeight - menu.offsetHeight - 8)) + 'px';
      button.focus();
    }
    const outside = e => { if (menu && !menu.contains(e.target)) dismiss(); };
    const escape = e => { if (e.key === 'Escape' && menu) { dismiss(); e.preventDefault(); e.stopImmediatePropagation(); } };
    bgList.addEventListener('contextmenu', context); musicList.addEventListener('contextmenu', context);
    doc.addEventListener('pointerdown', outside, true); doc.addEventListener('scroll', dismiss, true);
    win.addEventListener('keydown', escape, true);
    return () => {
      dismiss(); note?.remove(); win.clearTimeout(noteTimer);
      bgList.removeEventListener('contextmenu', context); musicList.removeEventListener('contextmenu', context);
      doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('scroll', dismiss, true);
      win.removeEventListener('keydown', escape, true);
    };
  }

  doc.head.append(style, themeStyle);
  doc.body.appendChild(controls);
  syncTheme();
  doc.body.appendChild(frame);
  renderMedia();
  initialize();
  win.addEventListener('keydown', key, true);
  win.addEventListener('pagehide', dispose, {once: true});
  return {installed: true};
}

export async function buildPayload(root, assetUrls = {}) {
  const configText = await readFile(join(root, 'config.json'), 'utf8');
  const config = JSON.parse(configText);
  config.nativeIntro = process.env.BAILI_NATIVE_INTRO === '1';
  config.inAppReplay = process.env.BAILI_INAPP_REPLAY === '1';
  config.uiKey = process.env.BAILI_UI_KEY || config.uiKey;
  config.uiPort = Number(process.env.BAILI_UI_PORT) || config.uiPort || 0;
  config.libPort = Number(process.env.BAILI_LIB_PORT) || config.libPort || 0;
  const a = Number(process.env.BAILI_UI_ALPHA);
  if (Number.isFinite(a)) config.backgroundStrength = Math.max(0, Math.min(1, a));
  const v = Number(process.env.BAILI_INTRO_VOLUME);
  if (Number.isFinite(v)) config.introVolume = Math.max(0, Math.min(1, v));
  config.nativePreset = process.env.BAILI_NATIVE_PRESET || 'antigravity';
  config.introPreset = process.env.BAILI_INTRO_PRESET || 'antigravity';

  const assets = {
    persistent: !!assetUrls.persistent,
    antigravityIntro: assetUrls['antigravity-intro'] || '',
    antigravityLoop: assetUrls['antigravity-loop'] || '',
    bailiIntro: assetUrls['baili-startup'] || '',
    bailiLoop: assetUrls['baili-wallpaper'] || '',
    entry: assetUrls['baili-handoff'] || '',
    wynneIntro: assetUrls['wynne-intro'] || '',
    wynneLoop: assetUrls['wynne-loop'] || '',
    customLoop: assetUrls['custom-loop'] || '',
    customIntro: assetUrls['custom-intro'] || ''
  };

  const dsh = await buildDshPayload(root);
  const storageBoot = `(${installStoragePersistence.toString()})()`;
  const baili = `(${installSkin.toString()})(window,null,${JSON.stringify(assets)},${JSON.stringify(config)},${mountFilm.toString()},${mountWorkFilms.toString()})`;
  return `(async () => { await (${storageBoot})(); const result=${baili}; if(result.installed) result.glow=await ${dsh}; return result; })()`;
}
