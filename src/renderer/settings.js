'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const chkIntro = $('chk-intro');
  const chkLoop = $('chk-loop');
  const chkTakeover = $('chk-takeover');
  const chkAutostart = $('chk-autostart');
  const rngAlpha = $('rng-alpha');
  const valAlpha = $('val-alpha');
  const rngVol = $('rng-vol');
  const valVol = $('val-vol');
  const selIntro = $('sel-intro');
  const selLoop = $('sel-loop');
  const delIntro = $('del-intro');
  const delLoop = $('del-loop');
  const btnStop = $('btn-stop');
  const statusDot = $('status-dot');
  const statusText = $('status-text');

  let scrubbingAlpha = false;
  let scrubbingVol = false;

  function fillSelect(sel, delBtn, list, current) {
    sel.innerHTML = '';
    let currentBuiltin = true;
    for (const item of list) {
      const opt = document.createElement('option');
      opt.value = item.key;
      opt.textContent = item.label;
      if (item.key === current) {
        opt.selected = true;
        currentBuiltin = !!item.builtin;
      }
      sel.appendChild(opt);
    }
    delBtn.hidden = currentBuiltin;
  }

  function render(st) {
    if (!st) return;
    const c = st.config;
    chkIntro.checked = !!c.playIntro;
    chkLoop.checked = !!c.loopBackground;
    chkTakeover.checked = !!c.autoTakeover;
    chkAutostart.checked = !!st.autoStart;

    if (!scrubbingAlpha) {
      const a = Math.round((Number(c.residualAlpha) || 0) * 100);
      rngAlpha.value = String(a);
      valAlpha.textContent = a + '%';
    }
    if (!scrubbingVol) {
      const v = Math.round((Number(c.introVolume) || 0) * 100);
      rngVol.value = String(v);
      valVol.textContent = v + '%';
    }

    fillSelect(selIntro, delIntro, st.catalogs.intro, st.selected.intro);
    fillSelect(selLoop, delLoop, st.catalogs.loop, st.selected.loop);

    btnStop.disabled = !st.overlayActive;

    statusDot.className = 'dot' + (st.connected ? ' on' : (st.targetRunning ? ' pure' : ''));
    if (st.connected) {
      statusText.textContent = 'Antigravity 运行中 · 完整流光与桌宠已连接';
    } else if (st.targetRunning) {
      statusText.textContent = 'Antigravity 运行中 · 纯净 / 外置浮层模式';
    } else {
      statusText.textContent = 'Antigravity 未运行 · 点击下方按钮或原图标即可启动';
    }
  }

  chkIntro.addEventListener('change', () => window.bailiSettings.updateConfig({playIntro: chkIntro.checked}));
  chkLoop.addEventListener('change', () => window.bailiSettings.updateConfig({loopBackground: chkLoop.checked}));
  chkTakeover.addEventListener('change', () => window.bailiSettings.updateConfig({autoTakeover: chkTakeover.checked}));
  chkAutostart.addEventListener('change', () => window.bailiSettings.action(chkAutostart.checked ? 'enable-autostart' : 'disable-autostart'));

  rngAlpha.addEventListener('pointerdown', () => { scrubbingAlpha = true; });
  window.addEventListener('pointerup', () => { scrubbingAlpha = false; scrubbingVol = false; });
  rngAlpha.addEventListener('input', () => {
    const v = Number(rngAlpha.value);
    valAlpha.textContent = v + '%';
    window.bailiSettings.updateConfig({residualAlpha: v / 100});
  });

  rngVol.addEventListener('pointerdown', () => { scrubbingVol = true; });
  rngVol.addEventListener('input', () => {
    const v = Number(rngVol.value);
    valVol.textContent = v + '%';
    window.bailiSettings.updateConfig({introVolume: v / 100});
  });

  selIntro.addEventListener('change', () => window.bailiSettings.selectPreset('intro', selIntro.value));
  selLoop.addEventListener('change', () => window.bailiSettings.selectPreset('loop', selLoop.value));

  $('add-intro').addEventListener('click', () => window.bailiSettings.addAsset('intro'));
  $('add-loop').addEventListener('click', () => window.bailiSettings.addAsset('loop'));
  delIntro.addEventListener('click', () => window.bailiSettings.deleteAsset('intro', selIntro.value));
  delLoop.addEventListener('click', () => window.bailiSettings.deleteAsset('loop', selLoop.value));

  $('btn-full').addEventListener('click', () => window.bailiSettings.action('open-full'));
  $('btn-library').addEventListener('click', () => window.bailiSettings.action('open-library'));
  $('btn-glow').addEventListener('click', () => window.bailiSettings.action('open-glow'));
  $('btn-preview-intro').addEventListener('click', () => window.bailiSettings.action('preview-intro'));
  $('btn-preview-loop').addEventListener('click', () => window.bailiSettings.action('preview-loop'));
  $('btn-refresh').addEventListener('click', () => window.bailiSettings.action('refresh-interface'));
  btnStop.addEventListener('click', () => window.bailiSettings.action('stop-show'));

  window.bailiSettings.onState(render);
  window.bailiSettings.getState().then(render);
})();
