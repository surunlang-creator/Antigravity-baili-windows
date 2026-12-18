'use strict';
(() => {
  const $ = id => document.getElementById(id);
  const menuEl = $('menu');
  let st = null;
  let scrubA = false, scrubV = false;

  function notifyHeight() {
    const h = Math.ceil(menuEl.getBoundingClientRect().height);
    window.bailiTray.resize(h);
  }

  function buildSub(role, container, list, selected) {
    container.innerHTML = '';
    for (const item of list) {
      const row = document.createElement('div');
      row.className = 'asset-row';
      const chk = document.createElement('span');
      chk.className = 'chk';
      chk.textContent = item.key === selected ? '✓' : '';
      chk.style.width = '14px';
      chk.style.color = 'var(--accent)';
      chk.style.fontWeight = '700';
      const lbl = document.createElement('span');
      lbl.className = 'lbl';
      lbl.style.flex = '1';
      lbl.style.overflow = 'hidden';
      lbl.style.textOverflow = 'ellipsis';
      lbl.style.whiteSpace = 'nowrap';
      lbl.textContent = item.label;
      row.append(chk, lbl);
      if (!item.builtin) {
        const del = document.createElement('span');
        del.className = 'del';
        del.textContent = '删除';
        del.title = '移到回收站';
        del.addEventListener('click', e => {
          e.stopPropagation();
          window.bailiTray.deleteAsset(role, item.key);
        });
        row.appendChild(del);
        row.addEventListener('contextmenu', e => {
          e.preventDefault();
          window.bailiTray.deleteAsset(role, item.key);
        });
      }
      row.addEventListener('click', () => {
        window.bailiTray.selectPreset(role, item.key);
      });
      container.appendChild(row);
    }
    const add = document.createElement('div');
    add.className = 'asset-row';
    add.style.color = 'var(--accent)';
    add.textContent = role === 'intro' ? '＋ 添加开场视频 (MOV / MP4 / M4V)…' : '＋ 添加本地背景视频…';
    add.addEventListener('click', () => {
      window.bailiTray.closeAndRun(() => window.bailiTray.addAsset(role));
    });
    container.appendChild(add);
  }

  function render(next) {
    if (!next) return;
    st = next;
    const c = st.config;
    $('ck-intro').textContent = c.playIntro ? '✓' : '';
    $('ck-loop').textContent = c.loopBackground ? '✓' : '';
    $('ck-takeover').textContent = c.autoTakeover ? '✓' : '';

    if (!scrubA) {
      const a = Math.round((Number(c.residualAlpha) || 0) * 100);
      $('r-alpha').value = String(a);
      $('v-alpha').textContent = a + '%';
    }
    if (!scrubV) {
      const v = Math.round((Number(c.introVolume) || 0) * 100);
      $('r-vol').value = String(v);
      $('v-vol').textContent = v + '%';
    }

    $('it-stop').classList.toggle('disabled', !st.overlayActive);
    buildSub('intro', $('sub-intro'), st.catalogs.intro, st.selected.intro);
    buildSub('loop', $('sub-loop'), st.catalogs.loop, st.selected.loop);
    requestAnimationFrame(notifyHeight);
  }

  for (const role of ['intro', 'loop']) {
    $('fold-' + role).addEventListener('click', () => {
      const sub = $('sub-' + role);
      const open = sub.classList.toggle('open');
      $('arr-' + role).textContent = open ? '▾' : '▸';
      notifyHeight();
    });
  }

  $('tog-intro').addEventListener('click', () => st && window.bailiTray.updateConfig({playIntro: !st.config.playIntro}));
  $('tog-loop').addEventListener('click', () => st && window.bailiTray.updateConfig({loopBackground: !st.config.loopBackground}));
  $('tog-takeover').addEventListener('click', () => st && window.bailiTray.updateConfig({autoTakeover: !st.config.autoTakeover}));

  $('r-alpha').addEventListener('pointerdown', () => { scrubA = true; });
  $('r-vol').addEventListener('pointerdown', () => { scrubV = true; });
  window.addEventListener('pointerup', () => { scrubA = false; scrubV = false; });

  $('r-alpha').addEventListener('input', e => {
    const v = Number(e.target.value);
    $('v-alpha').textContent = v + '%';
    window.bailiTray.updateConfig({residualAlpha: v / 100});
  });
  $('r-vol').addEventListener('input', e => {
    const v = Number(e.target.value);
    $('v-vol').textContent = v + '%';
    window.bailiTray.updateConfig({introVolume: v / 100});
  });

  document.querySelectorAll('[data-act]').forEach(el => {
    el.addEventListener('click', () => {
      if (el.classList.contains('disabled')) return;
      window.bailiTray.action(el.dataset.act);
    });
  });

  window.addEventListener('keydown', e => {
    if (e.key === 'Escape') window.bailiTray.close();
  });

  window.bailiTray.onState(render);
  window.bailiTray.getState().then(render);
})();
