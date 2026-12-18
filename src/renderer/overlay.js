'use strict';
(() => {
  const stage = document.getElementById('stage');
  const intro = document.getElementById('intro');
  const loop = document.getElementById('loop');
  const sub = document.getElementById('sub');

  let cfg = null;
  let mode = 'show';       // 'show' | 'replay'
  let withIntro = true;
  let phase = 'init';      // 'intro' | 'revealed' | 'ending' | 'done'
  let inLoopAudio = false;
  let firstFrameReady = false;
  let createdAt = 0;
  let currentSub = -1;
  let rafId = 0;
  let rampTimer = 0;
  let fadeTimeout = 0;

  function setStageAlpha(alpha, durationSec = 0) {
    if (durationSec > 0) {
      stage.style.transition = `opacity ${durationSec}s ease`;
    } else {
      stage.style.transition = 'none';
    }
    stage.style.opacity = String(Math.max(0, Math.min(1, alpha)));
  }

  function updateSubtitleFontSize() {
    if (!cfg) return;
    const w = window.innerWidth || 1280;
    const h = window.innerHeight || 720;
    const ratio = Number(cfg.subtitleWidthRatio) || 0.6;
    const size = Math.max(18, Math.min((w * ratio) / 15.5, h * 0.09));
    sub.style.fontSize = `${size.toFixed(1)}px`;
    sub.style.setProperty('--fs', `${size.toFixed(1)}px`);
  }

  window.addEventListener('resize', updateSubtitleFontSize);

  function updateSubtitle(t) {
    if (!cfg || !cfg.showSubtitles || !Array.isArray(cfg.subtitles) || !cfg.subtitles.length) {
      sub.style.opacity = '0';
      return;
    }
    if (phase !== 'intro' && phase !== 'revealed') {
      sub.style.opacity = '0';
      return;
    }
    const idx = cfg.subtitles.findIndex(s => t >= s.start && t <= s.end);
    if (idx < 0) {
      sub.style.opacity = '0';
      return;
    }
    const item = cfg.subtitles[idx];
    if (idx !== currentSub) {
      currentSub = idx;
      updateSubtitleFontSize();
      sub.textContent = item.text;
    }
    const fade = Math.max(0.05, Number(cfg.subtitleFadeSeconds) || 0.5);
    const a = Math.min(1, (t - item.start) / fade, (item.end - t) / fade);
    sub.style.opacity = String(Math.max(0, a));
  }

  function hideSubtitles() {
    sub.style.transition = 'opacity 0.35s ease';
    sub.style.opacity = '0';
  }

  function beginWallpaper() {
    if (phase === 'ending' || phase === 'done') return;
    if (mode === 'replay') {
      finish(true);
      return;
    }
    if (phase === 'intro') reveal(true);
    if (phase !== 'revealed') return;
    if (inLoopAudio) return;
    inLoopAudio = true;
    try { intro.pause(); } catch {}
    intro.classList.remove('on');
    loop.muted = true;
    loop.volume = 0;
    loop.classList.add('on');
    loop.play().catch(() => {});
  }

  function reveal(quick = false) {
    if (phase !== 'intro') return;
    if (mode === 'replay') {
      finish(true);
      return;
    }
    phase = 'revealed';
    firstFrameReady = true;
    window.bailiOverlay.notifyPhase('revealed');
    if (!cfg.loopBackground) {
      finish(false);
      return;
    }
    setStageAlpha(cfg.residualAlpha, quick ? 0.65 : (Number(cfg.fadeDurationSeconds) || 1.2));
  }

  function rampVolume(target, seconds, cb) {
    if (rampTimer) clearInterval(rampTimer);
    const start = intro.volume;
    const t0 = performance.now();
    const durMs = Math.max(10, seconds * 1000);
    rampTimer = setInterval(() => {
      const k = Math.min(1, (performance.now() - t0) / durMs);
      try { intro.volume = Math.max(0, Math.min(1, start + (target - start) * k)); } catch {}
      if (k >= 1) {
        clearInterval(rampTimer);
        rampTimer = 0;
        if (cb) cb();
      }
    }, 33);
  }

  function finish(fast = false) {
    if (phase === 'ending' || phase === 'done') return;
    phase = 'ending';
    window.bailiOverlay.notifyPhase('ending');
    const d = fast ? 0.35 : 1.0;
    hideSubtitles();
    rampVolume(0, d);
    setStageAlpha(0, d);
    clearTimeout(fadeTimeout);
    fadeTimeout = setTimeout(() => teardown(), d * 1000 + 60);
  }

  function teardown() {
    if (phase === 'done') return;
    phase = 'done';
    cancelAnimationFrame(rafId);
    if (rampTimer) clearInterval(rampTimer);
    clearTimeout(fadeTimeout);
    try { intro.pause(); intro.removeAttribute('src'); intro.load(); } catch {}
    try { loop.pause(); loop.removeAttribute('src'); loop.load(); } catch {}
    window.bailiOverlay.notifyPhase('done');
  }

  function tick() {
    if (phase === 'done') return;
    const now = performance.now();
    if (phase === 'intro') {
      if (!firstFrameReady && (now - createdAt) > (mode === 'replay' ? 5000 : 3200)) {
        window.bailiOverlay.notifyLog('开场首帧超时或解码异常，自动跳过避免遮挡');
        firstFrameReady = true;
        if (mode === 'replay') finish(true);
        else skipIntro();
        return;
      }
      if (firstFrameReady && Number.isFinite(intro.currentTime)) {
        const t = intro.currentTime;
        updateSubtitle(t);
        if (mode !== 'replay') {
          const fadeAt = Math.max(0.5, Number(cfg.fadeStartSeconds) || 12.93);
          if (t >= fadeAt) reveal(false);
        }
      }
    } else if (phase === 'revealed' && !inLoopAudio && Number.isFinite(intro.currentTime)) {
      updateSubtitle(intro.currentTime);
    }
    rafId = requestAnimationFrame(tick);
  }

  function skipIntro() {
    if (phase !== 'intro') return;
    window.bailiOverlay.notifyLog('跳过开屏');
    if (mode === 'replay' || !cfg.loopBackground) {
      finish(true);
      return;
    }
    hideSubtitles();
    beginWallpaper();
  }

  intro.addEventListener('ended', () => {
    if (mode === 'replay') finish(true);
    else beginWallpaper();
  });
  intro.addEventListener('error', () => {
    window.bailiOverlay.notifyLog('开场视频解码异常，切入循环壁纸或结束');
    if (mode === 'replay') finish(true);
    else beginWallpaper();
  });

  function onFirstIntroFrame() {
    if (firstFrameReady || phase !== 'intro') return;
    firstFrameReady = true;
    setStageAlpha(1.0, 0);
    const ms = Math.round(performance.now() - createdAt);
    window.bailiOverlay.notifyLog(`开场动画首帧已出画面（${ms}ms）`);
    window.bailiOverlay.notifyPhase('first-frame', {ms});
  }

  intro.addEventListener('loadeddata', () => {
    if (intro.readyState >= 2 && phase === 'intro') onFirstIntroFrame();
  });
  intro.addEventListener('playing', () => {
    if (typeof intro.requestVideoFrameCallback === 'function') {
      intro.requestVideoFrameCallback(() => onFirstIntroFrame());
    } else {
      onFirstIntroFrame();
    }
  });

  window.bailiOverlay.onInit(payload => {
    cfg = payload.config;
    mode = payload.mode || 'show';
    withIntro = payload.withIntro !== false;
    createdAt = performance.now();
    firstFrameReady = false;
    inLoopAudio = false;
    currentSub = -1;
    sub.style.opacity = '0';
    sub.textContent = '';

    if (payload.loopUrl) loop.src = payload.loopUrl;

    if (withIntro && payload.introUrl) {
      phase = 'intro';
      setStageAlpha(0.01, 0);
      intro.src = payload.introUrl;
      intro.classList.add('on');
      loop.classList.remove('on');
      const vol = Math.max(0, Math.min(1, Number(cfg.introVolume) ?? 1));
      intro.volume = vol;
      intro.muted = vol <= 0;
      intro.play().catch(err => {
        window.bailiOverlay.notifyLog('开场播放失败: ' + err.message);
        if (mode === 'replay') finish(true);
        else beginWallpaper();
      });
    } else {
      phase = 'revealed';
      firstFrameReady = true;
      setStageAlpha(0.01, 0);
      window.bailiOverlay.notifyPhase('revealed');
      beginWallpaper();
      requestAnimationFrame(() => {
        setStageAlpha(cfg.residualAlpha, Number(cfg.fadeDurationSeconds) || 1.2);
      });
    }
    cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(tick);
  });

  window.bailiOverlay.onApplyConfig(next => {
    cfg = next;
    if (phase === 'ending' || phase === 'done') return;
    if (phase === 'revealed') {
      setStageAlpha(cfg.residualAlpha, 0.12);
    }
    if (rampTimer) { clearInterval(rampTimer); rampTimer = 0; }
    const vol = inLoopAudio ? 0 : Math.max(0, Math.min(1, Number(cfg.introVolume) ?? 1));
    intro.volume = vol;
    intro.muted = inLoopAudio || vol <= 0;
  });

  window.bailiOverlay.onFinish(opts => {
    if (opts && opts.skip) skipIntro();
    else finish(!!(opts && opts.fast));
  });
})();
