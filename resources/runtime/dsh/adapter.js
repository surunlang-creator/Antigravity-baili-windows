// Antigravity Hub host adapter. DSH visual assets and settings live in upstream.js.
function installDshAntigravity({ React, createRoot }, dsh) {
  window.__bailiDsh?.dispose();
  const h = React.createElement;
  const { configStore, ClaudeEffortPopover, ClaudeSettingsPage, QuickDrawer, useResolvedTheme } = dsh;

  const EDITOR = [
    '[data-lexical-editor="true"][aria-label="Conversation input"]',
    '[data-lexical-editor="true"][contenteditable="true"]',
    '[contenteditable="true"][aria-label="Conversation input"]',
    '[contenteditable="true"][role="textbox"]',
    '.ProseMirror[contenteditable="true"]'
  ].join(',');

  const CARD_SELECTORS = [
    '#antigravity\\.agentSidePanelInputBox',
    '[data-testid="agent-input-box"] .surface-composer',
    '.surface-composer',
    '[data-composer-surface-variant]'
  ].join(',');

  const MODEL_TRIGGER = [
    '[data-testid="model-selector-trigger"]',
    'button[aria-label^="Select model"]',
    'button[aria-label^="选择模型"]',
    'button[aria-label^="Model:"]',
    '[data-composer-navigation-target="reasoning"]'
  ].join(',');

  const RUNNING_GLOBAL = [
    '[data-testid="input-cancel-button"]',
    '[data-testid="agent-loading"]',
    '[data-testid="status-task-running"]',
    '[data-testid="send-button-loading"]',
    '[data-testid="send-button-pending"]'
  ].join(',');

  const WAITING_GLOBAL = [
    '[data-testid="user-input-step"]',
    '[data-testid*="approval"]',
    '[data-testid*="permission-prompt"]',
    '[data-codex-approval-surface]'
  ].join(',');

  const ASSISTANT_NODES = [
    '[data-testid="agent-response"]',
    '[data-message-author-role="assistant"]',
    '[data-message-role="assistant"]',
    '[data-testid="assistant-message"]',
    '[data-role="assistant"]'
  ].join(',');

  const STOP = /^(?:Stop(?: generation)?|Cancel|停止(?:生成|回答|响应)?|取消(?:生成)?|停止產生|停止生成回覆)$/i;
  const config = configStore.getSnapshot;
  const recognizedEfforts = ['none', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];
  const names = { none: '无', off: '关闭', minimal: '最低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: 'Ultra' };
  const effortSpeeds = { minimal: 0.7, low: 0.85, medium: 1.0, high: 1.25, xhigh: 1.55, max: 1.75, ultra: 1.85 };
  const agyEffortMap = {
    'low': 'low',
    'medium': 'medium',
    'high': 'high',
    'extra': 'xhigh',
    'extra high': 'xhigh',
    'xhigh': 'xhigh',
    'max': 'max',
    '低': 'low',
    '轻度': 'low',
    '中': 'medium',
    '高': 'high',
    '极高': 'xhigh',
    '最高': 'max'
  };

  function isVisible(el) {
    return !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  }

  function normalizeEffortId(raw) {
    if (!raw) return null;
    const k = String(raw).trim().toLowerCase();
    return agyEffortMap[k] || (recognizedEfforts.includes(k) ? k : null);
  }

  function sameModelOption(sel, opt) {
    if (!sel || !opt) return false;
    if (sel === opt) return true;
    if (sel.modelId && opt.modelId && sel.modelId === opt.modelId) return true;
    if (sel.label && opt.label && sel.label === opt.label) return true;
    if (sel.value && opt.value && sel.value === opt.value) return true;
    return false;
  }

  function parseOptionLabelOrId(opt) {
    if (!opt) return null;
    const idMatch = typeof opt.modelId === 'string' && /^(.+)-(low|medium|high|xhigh|max)$/i.exec(opt.modelId.trim());
    const labelStr = String(opt.label || opt.name || opt.displayName || '').trim();
    const lblMatch = /^(.+?)\s*\((Extra High|Extra|High|Medium|Low|Max|极高|最高|高|中|低|轻度)(?:\s+thinking)?\)\s*$/i.exec(labelStr);
    if (lblMatch) {
      return {
        baseKey: idMatch ? idMatch[1].toLowerCase() : lblMatch[1].trim().toLowerCase(),
        baseLabel: lblMatch[1].trim(),
        effort: normalizeEffortId(lblMatch[2])
      };
    }
    if (idMatch) {
      return {
        baseKey: idMatch[1].toLowerCase(),
        baseLabel: labelStr || idMatch[1],
        effort: normalizeEffortId(idMatch[2])
      };
    }
    return null;
  }

  function extractEffortGroupFromMap(indexMap, selected, groupedModels) {
    if (!selected || !indexMap || typeof indexMap.entries !== 'function') return null;
    for (const [groupKey, byEffort] of indexMap.entries()) {
      if (!byEffort || typeof byEffort.entries !== 'function' || byEffort.size < 2) continue;
      let matchedEffort = null;
      const entries = [];
      for (const [effKey, opt] of byEffort.entries()) {
        const norm = normalizeEffortId(effKey);
        if (!norm || !opt) continue;
        if (sameModelOption(selected, opt)) matchedEffort = norm;
        if (!opt.disabled && !entries.some(e => e.reasoningEffort === norm)) {
          entries.push({ id: opt.modelId || opt.label || norm, reasoningEffort: norm, rawOption: opt });
        }
      }
      if (matchedEffort && entries.length >= 2) {
        entries.sort((a, b) => recognizedEfforts.indexOf(a.reasoningEffort) - recognizedEfforts.indexOf(b.reasoningEffort));
        const firstParsed = parseOptionLabelOrId(entries[0]?.rawOption);
        const baseName = groupedModels?.[groupKey]?.displayName || firstParsed?.baseLabel || String(groupKey);
        return { model: baseName, currentEffort: matchedEffort, options: entries };
      }
    }
    return null;
  }

  function parseButtonModelLabel(btn) {
    const raw = (btn?.getAttribute('data-model-label') || btn?.getAttribute('aria-label') || btn?.textContent || '').trim();
    const cleaned = raw.replace(/^(?:Select model,\s*current:\s*|选择模型，当前：\s*|Model:\s*)/i, '').replace(/\s*·\s*.*$/, '').trim();
    const m = /^(.+?)\s*(?:\((Extra High|Extra|High|Medium|Low|Max|极高|最高|高|中|低)\)|\b(Extra High|Extra|High|Medium|Low|Max)\b|(极高|最高|高|中|低))\s*$/i.exec(cleaned);
    if (m) {
      const effToken = m[2] || m[3] || m[4];
      return {
        baseModel: m[1].trim(),
        effort: normalizeEffortId(effToken) || 'medium'
      };
    }
    return { baseModel: cleaned || 'Antigravity', effort: null };
  }

  function isOrchestratorOption(opt) {
    const id = opt?.modelId || '';
    return id === 'gemini-pro-coordinator' || id === 'gemini-pro-orchestrator' || id.startsWith('gemini-pro-orchestrator-');
  }

  function findFiberNativePicker(card) {
    const button = card?.querySelector(MODEL_TRIGGER);
    if (!button || button.matches(':disabled,[aria-disabled="true"]')) return null;
    const key = Object.getOwnPropertyNames(button).find(k => k.startsWith('__reactFiber$'));
    let sawAgyProvider = false;
    for (let fiber = key && button[key], depth = 0; fiber && depth < 96; fiber = fiber.return, depth++) {
      for (const props of [fiber.memoizedProps, fiber.alternate?.memoizedProps]) {
        if (!props || typeof props !== 'object') continue;

        // 1) Antigravity official ModelSelectorProvider context (Olc.Provider -> props.value)
        const ctx = (props.value && typeof props.value === 'object' && typeof props.value.setSelectedModel === 'function')
          ? props.value
          : (typeof props.setSelectedModel === 'function' && ('effortIndex' in props || 'modelOptions' in props) ? props : null);
        if (ctx) {
          sawAgyProvider = true;
          if (ctx.locked || ctx.bestOfNConfig?.isBestOfNEnabled) return null;
          const selected = ctx.selectedModel;
          if (!selected || selected.isCustom) return null;

          // 1a) Orchestrator planner effort support
          if (isOrchestratorOption(selected) && ctx.orchestratorPick && typeof ctx.orchestratorPick.select === 'function' && Array.isArray(ctx.orchestratorPlanners)) {
            const activePlanner = ctx.orchestratorPlanners.find(p => p && p.value === ctx.orchestratorPick.model) || ctx.orchestratorDefaultPlanner;
            const foundOrch = extractEffortGroupFromMap(ctx.orchestratorPlannerIndex, activePlanner, ctx.groupedModels);
            if (foundOrch) {
              return {
                kind: 'agy-orchestrator',
                button,
                model: 'Orchestrator · ' + foundOrch.model,
                currentEffort: foundOrch.currentEffort,
                options: foundOrch.options,
                onSelect: opt => ctx.orchestratorPick.select(opt.rawOption.value)
              };
            }
          }

          // 1b) Standard Antigravity effortIndex Map<groupKey, Map<effortKey, modelOption>>
          const found = extractEffortGroupFromMap(ctx.effortIndex, selected, ctx.groupedModels);
          if (found) {
            return {
              kind: 'agy-context',
              button,
              model: found.model,
              currentEffort: found.currentEffort,
              options: found.options,
              onSelect: opt => ctx.setSelectedModel(opt.rawOption)
            };
          }

          // 1c) Fallback scan over ctx.modelOptions siblings by modelId / label suffix
          if (Array.isArray(ctx.modelOptions)) {
            const fullSelected = ctx.modelOptions.find(o => sameModelOption(selected, o)) || selected;
            const parsedSel = parseOptionLabelOrId(fullSelected);
            if (parsedSel?.effort) {
              const siblings = [];
              for (const item of ctx.modelOptions) {
                if (!item || item.disabled || item.isCustom) continue;
                const p = parseOptionLabelOrId(item);
                if (p?.effort && p.baseKey === parsedSel.baseKey && !siblings.some(s => s.reasoningEffort === p.effort)) {
                  siblings.push({ id: item.modelId || item.label || p.effort, reasoningEffort: p.effort, rawOption: item });
                }
              }
              siblings.sort((a, b) => recognizedEfforts.indexOf(a.reasoningEffort) - recognizedEfforts.indexOf(b.reasoningEffort));
              if (siblings.length >= 2) {
                return {
                  kind: 'agy-options',
                  button,
                  model: parsedSel.baseLabel,
                  currentEffort: parsedSel.effort,
                  options: siblings,
                  onSelect: opt => ctx.setSelectedModel(opt.rawOption)
                };
              }
            }
          }
          continue;
        }

        // 2) Unified powerSelections contract (compatibility)
        if (props.selectedPowerSelection && Array.isArray(props.powerSelections) && typeof props.onSelectPower === 'function') {
          const current = props.selectedPowerSelection;
          const options = props.powerSelections
            .filter(o => o.model === current.model && !o.isLocked && !o.disabled && recognizedEfforts.includes(o.reasoningEffort))
            .sort((a, b) => recognizedEfforts.indexOf(a.reasoningEffort) - recognizedEfforts.indexOf(b.reasoningEffort));
          if (options.length >= 2) {
            return { kind: 'power', button, model: current.model, currentEffort: current.reasoningEffort, options, onSelect: opt => props.onSelectPower(opt) };
          }
        }
      }
    }

    // If Antigravity's ModelSelectorProvider is present and the current model has only 1 fixed tier, hide the effort slider cleanly
    if (sawAgyProvider) return null;

    const parsed = parseButtonModelLabel(button);
    if (!parsed.effort) return null;
    const fallbackEfforts = ['low', 'medium', 'high', 'xhigh'];
    return {
      kind: 'dsh-local',
      button,
      model: parsed.baseModel || 'Antigravity',
      currentEffort: fallbackEfforts.includes(parsed.effort) ? parsed.effort : 'high',
      options: fallbackEfforts.map(id => ({ id, reasoningEffort: id }))
    };
  }

  const style = document.createElement('style');
  style.dataset.plugin = 'baili-dsh';
  style.textContent = dsh.visualCss
    .replaceAll('[data-composer-seat] > *', '[data-baili-dsh-seat] > [data-baili-dsh-card]')
    .replaceAll('[data-composer-seat]', '[data-baili-dsh-seat]')
    .replaceAll('[data-composer-card]', '[data-baili-dsh-card]')
    .replaceAll('[data-composer-input]', '[data-baili-dsh-editor]') + `
  [data-testid="agent-input-box"],[data-baili-dsh-seat]{position:relative;overflow:visible!important}
  [data-baili-dsh-card]{position:relative}
  [data-baili-dsh-card] > .dcs-prism-rim-cv{inset:0!important;width:100%!important;height:100%!important;border-radius:inherit}
  :is([data-baili-dsh-seat],[data-baili-dsh-card]) > .dcs-pet-stage{z-index:24;pointer-events:none}
  :is([data-baili-dsh-seat],[data-baili-dsh-card]) > .dcs-pet-stage > *{pointer-events:auto}
  .baili-dsh-inline-mount{display:inline-flex;position:relative;align-self:center;align-items:center;box-sizing:border-box;flex:0 0 auto;inline-size:clamp(108px,13.5vw,164px);min-inline-size:96px;margin:0 4px 0 2px;pointer-events:none;z-index:14}
  .baili-dsh-inline-effort{margin:0;position:relative;pointer-events:auto;display:grid;gap:2px;width:min(180px,100%);min-width:0;padding:3px 5px 1px;box-sizing:border-box;border:1px solid color-mix(in srgb,var(--accent,#a78bfa) 30%,transparent);border-radius:10px;background:color-mix(in srgb,var(--accent,#a78bfa) 9%,transparent);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);direction:ltr}
  .baili-dsh-inline-effort .dcs-track-container{height:18px;touch-action:none;cursor:ew-resize}
  .baili-dsh-inline-effort .dcs-thumb:not(.is-art){width:18px;height:18px}
  .baili-dsh-inline-effort .dcs-thumb:not(.is-art) .dcs-thumb-body{transform:scale(.72)}
  .baili-dsh-inline-effort .dcs-thumb-art{height:32px!important;width:auto!important;max-width:38px}
  .baili-dsh-inline-effort .dcs-tier-buttons{margin:0;display:grid;grid-auto-columns:minmax(0,1fr);grid-auto-flow:column;gap:1px}
  .baili-dsh-inline-effort .dcs-tier-btn{padding:1px 0;height:13px;font-weight:600;font-size:9px;line-height:11px;white-space:nowrap;color:var(--muted-foreground,#8d82a6)}
  .baili-dsh-inline-effort .dcs-tier-btn.is-active{font-weight:750;color:var(--foreground,inherit)}
  .baili-dsh-inline-effort :focus-visible,.baili-dsh-panel button:focus-visible{outline:2px solid var(--accent,#a78bfa);outline-offset:2px}
  .baili-dsh-inline-effort .baili-dsh-effort-status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);pointer-events:none}
  .baili-dsh-panel{box-sizing:border-box;position:fixed;margin:auto;inset:0;width:min(490px,calc(100vw - 32px));max-height:calc(100dvh - 40px);padding:15px;border-radius:22px;overflow:auto;font:13px/1.45 system-ui,-apple-system,"PingFang SC",sans-serif;color:#201832;background:rgba(249,246,255,.94);border:1px solid #d7c6f6;box-shadow:0 20px 90px #28134e55;z-index:2147483647}
  .baili-dsh-panel.is-dark{color:#f7f2ff;background:rgba(25,21,39,.96);border-color:#514269}
  .baili-dsh-panel::backdrop{background:#17112358;backdrop-filter:blur(3px)}
  .baili-dsh-panel .baili-dsh-bar{display:flex;align-items:center;gap:6px;margin-bottom:10px}
  .baili-dsh-panel .baili-dsh-bar strong{margin-right:auto;font-size:14px}
  .baili-dsh-panel .baili-dsh-bar button{font:inherit;color:inherit;background:transparent;border:1px solid #9e85c066;border-radius:9px;padding:5px 9px;cursor:pointer}
  .baili-dsh-panel .baili-dsh-bar button[aria-pressed="true"]{background:#8b5cf62b}
  .baili-dsh-panel .dcs-settings-page{padding:0;max-width:none}
  .baili-dsh-panel .dcs-quick-drawer{max-height:min(54vh,440px)}
  @media (prefers-reduced-motion:reduce){.baili-dsh-panel *{animation:none!important;transition:none!important}}
  `;
  document.head.append(style);

  const cards = new Map();
  const markedAssistants = new Set();
  const panel = document.createElement('dialog');
  panel.className = 'baili-dsh-panel';
  panel.setAttribute('aria-label', '流光输入框设置');
  document.body.append(panel);
  const root = createRoot(panel);
  let active, timer = 0, pollId = 0, disposed = false;
  const body = document.body;
  const unmountEffect = dsh.installComposerBeautifier({ get: () => undefined });

  const pendingSelections = new WeakSet();
  async function commitEffort(card, modelName, effort) {
    const native = findFiberNativePicker(card);
    if (!native) return '';
    if (native.kind === 'dsh-local') {
      configStore.update?.({ reasoningEffort: effort, speedMultiplier: effortSpeeds[effort] || 1.0 });
      return '流光档位已更新';
    }
    const selected = native.options.find(o => o.reasoningEffort === effort);
    if (!selected) return '当前模型不支持该档位';
    if (native.currentEffort === effort) return '';
    if (pendingSelections.has(card)) return '正在切换档位…';
    pendingSelections.add(card);
    try {
      await native.onSelect(selected);
      configStore.update?.({ reasoningEffort: effort, speedMultiplier: effortSpeeds[effort] || 1.0 });
      return '档位已更新';
    } catch {
      configStore.update?.({ reasoningEffort: effort, speedMultiplier: effortSpeeds[effort] || 1.0 });
      return '流光档位已同步';
    } finally {
      pendingSelections.delete(card);
    }
  }

  function InlineEffort({ card, native }) {
    const cfg = React.useSyncExternalStore(configStore.subscribe, config);
    const dark = useResolvedTheme(cfg.themeMode);
    const [busy, setBusy] = React.useState(false);
    const [status, setStatus] = React.useState('');
    const [localEffort, setLocalEffort] = React.useState(native.currentEffort);
    React.useEffect(() => { setLocalEffort(native.currentEffort); }, [native.currentEffort]);
    const current = { provider: 'antigravity', model: native.model, reasoningEffort: localEffort };
    const reasoning = { efforts: native.options.map(o => ({ id: o.reasoningEffort, name: names[o.reasoningEffort] || o.reasoningEffort })) };
    async function select({ model, reasoningEffort }) {
      if (pendingSelections.has(card)) return;
      setBusy(true);
      setLocalEffort(reasoningEffort);
      const result = await commitEffort(card, model, reasoningEffort);
      setStatus(result);
      setBusy(false);
      schedule();
    }
    return h(ClaudeEffortPopover, {
      inline: true,
      current,
      reasoning,
      select,
      busy,
      dark,
      status,
      onClose: () => openSettings(card)
    });
  }

  function SettingsPanel() {
    const cfg = React.useSyncExternalStore(configStore.subscribe, config);
    const dark = useResolvedTheme(cfg.themeMode);
    const [general, setGeneral] = React.useState(cfg.enabled === false);
    React.useLayoutEffect(() => { panel.classList.toggle('is-dark', dark); }, [dark]);
    return h('div', { className: dark ? 'dark' : 'light', style: { '--accent': cfg.accentColor, '--glass-opacity': cfg.glassOpacity } },
      h('header', { className: 'baili-dsh-bar' },
        h('strong', null, '流光外观与桌宠设置'),
        h('button', { type: 'button', 'aria-pressed': general, onClick: () => setGeneral(!general) }, general ? '动效与桌宠' : '常规与全量参数'),
        h('button', { type: 'button', 'aria-label': '关闭', onClick: () => panel.close() }, '×')),
      general ? h(ClaudeSettingsPage) : h(QuickDrawer, { config: cfg, dark, onClose: () => panel.close() }));
  }

  function openSettings(card) {
    active = card;
    if (!panel.open) panel.showModal();
    root.render(h(SettingsPanel));
  }
  panel.addEventListener('close', () => { if (!disposed && !panel.open) { active = null; root.render(null); } });
  panel.addEventListener('click', event => {
    if (event.target === panel) {
      const rect = panel.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) panel.close();
    }
  });

  function clear(item) {
    item.resize?.disconnect();
    try { item.sliderRoot.unmount(); } catch {}
    item.sliderMount.remove();
    item.editor.removeAttribute('data-baili-dsh-editor');
    item.card.removeAttribute('data-baili-dsh-card');
    item.seat.removeAttribute('data-baili-dsh-seat');
    item.card.removeAttribute('data-baili-dsh-running');
    item.card.removeAttribute('data-baili-dsh-waiting');
    item.card.querySelector(':scope > [data-dcs-composer-rim]')?.remove();
    if (item.card.nextElementSibling?.matches('[data-dcs-pet-stage]')) item.card.nextElementSibling.remove();
    if (!item.seat.querySelector(':scope > [data-baili-dsh-card]')) item.seat.querySelector(':scope > [data-dcs-composer-aura]')?.remove();
  }

  function findCardForEditor(editor) {
    const direct = editor.closest(CARD_SELECTORS);
    if (direct) return direct;
    const seatBox = editor.closest('[data-testid="agent-input-box"]');
    if (seatBox) {
      for (let el = editor.parentElement; el && el !== seatBox; el = el.parentElement) {
        if (el.parentElement === seatBox) return el;
      }
    }
    return null;
  }

  function sync() {
    timer = 0;
    if (disposed) return;

    // Mark assistant turns so DSH TPS / streaming observer tracks live output
    for (const node of document.querySelectorAll(ASSISTANT_NODES)) {
      if (!node.hasAttribute('data-turn-assistant')) {
        node.setAttribute('data-turn-assistant', '');
        markedAssistants.add(node);
      }
    }

    const globalRunning = [...document.querySelectorAll(RUNNING_GLOBAL)].some(isVisible);
    const globalWaiting = [...document.querySelectorAll(WAITING_GLOBAL)].some(isVisible);

    const live = new Set();
    for (const editor of document.querySelectorAll(EDITOR)) {
      if (!isVisible(editor)) continue;
      if (editor.closest('[role="dialog"], .baili-dsh-panel, #baili-controls')) continue;
      const card = findCardForEditor(editor);
      const seat = card?.parentElement;
      if (!card || !seat || !card.getClientRects().length) continue;
      if (live.has(card)) continue;
      live.add(card);

      let item = cards.get(card);
      if (!item || item.editor !== editor || item.seat !== seat) {
        if (item) clear(item);
        const sliderMount = document.createElement('div');
        sliderMount.className = 'baili-dsh-inline-mount no-focus-agent-input';
        editor.setAttribute('data-baili-dsh-editor', '');
        card.setAttribute('data-baili-dsh-card', '');
        seat.setAttribute('data-baili-dsh-seat', '');
        item = { card, seat, editor, sliderMount, sliderRoot: createRoot(sliderMount), signature: null };
        cards.set(card, item);
      }

      const snap = config();
      const showSlider = snap.enabled !== false && snap.reasoningSlider !== false;
      const native = showSlider ? findFiberNativePicker(card) : null;
      if (native && native.button) {
        let anchor = native.button;
        let placed = false;
        while (anchor.parentElement && anchor.parentElement !== card) {
          const group = anchor.parentElement;
          const layout = getComputedStyle(group);
          if (layout.display.includes('flex') && layout.flexDirection.startsWith('row') &&
              !group.contains(editor) && getComputedStyle(anchor).position !== 'absolute') {
            // Place visually on the RIGHT side of the model selector button
            const placeAfterInDom = (layout.direction === 'rtl') === layout.flexDirection.startsWith('row-reverse');
            item.sliderMount.style.order = getComputedStyle(anchor).order;
            if (placeAfterInDom && anchor.nextElementSibling !== item.sliderMount) anchor.after(item.sliderMount);
            if (!placeAfterInDom && anchor.previousElementSibling !== item.sliderMount) anchor.before(item.sliderMount);
            placed = true;
            break;
          }
          anchor = group;
        }
        if (placed) {
          if (native.currentEffort && snap.reasoningEffort !== native.currentEffort) {
            configStore.update?.({ reasoningEffort: native.currentEffort, speedMultiplier: effortSpeeds[native.currentEffort] || 1.0 });
          }
          const signature = JSON.stringify([native.kind, native.model, native.currentEffort, native.options.map(o => o.reasoningEffort)]);
          if (signature !== item.signature) {
            item.signature = signature;
            item.sliderRoot.render(h(InlineEffort, { key: native.model, card, native }));
          }
        }
      } else if (item.signature !== null) {
        item.signature = null;
        item.sliderRoot.render(null);
        item.sliderMount.remove();
      }

      const cardStop = [...card.querySelectorAll('button[aria-label], button[data-testid]')].some(btn =>
        isVisible(btn) && (btn.matches('[data-testid="input-cancel-button"]') || STOP.test(btn.getAttribute('aria-label') || ''))
      );
      item.card.toggleAttribute('data-baili-dsh-running', globalRunning || cardStop);
      item.card.toggleAttribute('data-baili-dsh-waiting', globalWaiting);
    }

    for (const [card, item] of cards) {
      if (!live.has(card)) {
        clear(item);
        cards.delete(card);
        if (active === card) panel.close();
      }
    }
  }

  function schedule() { if (!timer && !disposed) timer = requestAnimationFrame(sync); }
  const observer = new MutationObserver(records => {
    if (records.some(({ target }) => !panel.contains(target) && !target.closest?.('[data-dcs-composer-rim], [data-dcs-pet-stage], .baili-dsh-inline-mount, #baili-controls'))) {
      schedule();
    }
  });
  observer.observe(document.querySelector('#root') ?? body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['aria-label', 'data-model-label', 'data-testid', 'data-state', 'contenteditable', 'disabled', 'aria-disabled']
  });
  pollId = window.setInterval(() => { if (!document.hidden) schedule(); }, 350);
  const unsubscribe = configStore.subscribe(schedule);

  function keyboard(event) {
    if (!event.repeat && event.ctrlKey && event.altKey && event.code === 'KeyG') {
      event.preventDefault();
      if (panel.open) panel.close();
      else openSettings(document.activeElement?.closest('[data-baili-dsh-card]') ?? cards.keys().next().value);
    }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(timer);
    clearInterval(pollId);
    observer.disconnect();
    unsubscribe();
    unmountEffect();
    dsh.disposeAudio();
    window.removeEventListener('keydown', keyboard, true);
    window.removeEventListener('pagehide', dispose);
    panel.close();
    try { root.unmount(); } catch {}
    panel.remove();
    for (const item of cards.values()) clear(item);
    cards.clear();
    for (const node of markedAssistants) { try { node.removeAttribute('data-turn-assistant'); } catch {} }
    markedAssistants.clear();
    style.remove();
    delete window.__bailiDsh;
  }

  window.addEventListener('keydown', keyboard, true);
  window.addEventListener('pagehide', dispose, { once: true });
  window.__bailiDsh = {
    dispose,
    openSettings: () => openSettings(cards.keys().next().value),
    status: () => ({ composers: cards.size, hasPets: Boolean(document.querySelector('[data-dcs-pet-stage]')), hasRim: Boolean(document.querySelector('[data-dcs-composer-rim]')) })
  };
  sync();
  return { installed: true };
}
