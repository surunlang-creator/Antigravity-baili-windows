import {spawn} from 'node:child_process';
import {dirname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {mkdir, writeFile, unlink} from 'node:fs/promises';
import {createInterface} from 'node:readline/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {buildPayload} from './integration.mjs';
import {mainTarget, socketUrl, attach} from './cdp.mjs';
import {hasConsent, remember, forget} from './consent.mjs';
import {startAssetServer, buildResidentUrls} from './asset-server.mjs';

import {stateDir} from './paths.mjs';
import * as win from './platform-win32.mjs';

const root = dirname(fileURLToPath(import.meta.url));

async function platform(action, extra = []) {
  if (action === 'Inspect') return JSON.stringify(await win.inspect());
  if (action === 'Port') return String(await win.port());
  if (action === 'Listener') return JSON.stringify(await win.listener(Number(extra[extra.indexOf('-Port') + 1]), extra[extra.indexOf('-Executable') + 1]));
  throw new Error('Unknown platform action ' + action);
}

async function inspect() {
  return JSON.parse(await platform('Inspect'));
}

async function selectVerifiedMainTargets(targets, debugPort, bundle) {
  const prelim = targets.filter(t => mainTarget(t, debugPort));
  const verified = [];
  for (const t of prelim) {
    try {
      const u = new URL(t.url);
      const pagePort = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
      if (await win.verifyHubServer(pagePort, bundle)) verified.push(t);
    } catch {}
  }
  return verified;
}

async function main() {
  if (!process.argv.includes('--probe')) await mkdir(stateDir, {recursive: true, mode: 0o700});
  if (process.argv.includes('--forget-risk')) {
    await forget(stateDir);
    console.log('Remembered authorization removed. This does NOT close an already running debug port.');
    return;
  }
  const app = await inspect();
  if (process.argv.includes('--probe')) {
    const {userSid, ...publicInfo} = app;
    console.log(JSON.stringify(publicInfo, null, 2));
    return;
  }
  if (process.argv.includes('--remember-risk')) {
    if (!process.argv.includes('--accept-local-debug-risk')) throw new Error('Remembering requires explicit --accept-local-debug-risk');
    await remember(root, app, stateDir);
    console.log('Authorization remembered for this Windows account, signed Antigravity version and exact launcher code. No application launched and no port opened.');
    return;
  }
  const remembered = await hasConsent(root, app, stateDir);
  if (process.argv.includes('--check-consent')) {
    console.log(JSON.stringify({remembered, version: app.version, launchPerformed: false}));
    process.exitCode = remembered ? 0 : 2;
    return;
  }
  if (app.running.length) {
    await win.focusRunning(app);
    console.log('Antigravity is already running; brought the official app to the foreground. To restart with full glow mode, fully quit Antigravity first.');
    return;
  }
  if (!remembered && !process.argv.includes('--accept-local-debug-risk')) {
    if (process.argv.includes('--desktop')) {
      const e = new Error('First authorization required');
      e.exitCode = 2;
      throw e;
    }
    if (!process.argv.includes('--interactive')) {
      throw new Error('Launching requires --accept-local-debug-risk because the authenticated application keeps a local debugger port open until fully exited.');
    }
    console.log('RISK: This non-official appearance launcher opens a local debugger in the authenticated Antigravity app. Other programs on this computer may connect until the app fully exits. Restoring appearance alone DOES NOT close this port. No installed files will be changed.');
    const prompt = createInterface({input: process.stdin, output: process.stdout});
    let consent;
    try { consent = await prompt.question('Type YES to accept AND REMEMBER for this account/app version (anything else cancels): '); }
    finally { prompt.close(); }
    if (consent !== 'YES') {
      console.log('Cancelled. Nothing was started.');
      return;
    }
    await remember(root, app, stateDir);
  }

  const libPort = Number(process.env.BAILI_LIB_PORT) || 0;
  const uiKey = process.env.BAILI_UI_KEY || '';
  const preset = process.env.BAILI_NATIVE_PRESET || '';
  const introPreset = process.env.BAILI_INTRO_PRESET || '';
  const assetSrv = (libPort > 0 && uiKey) ? null : await startAssetServer(root, preset, introPreset);
  const assetUrls = assetSrv ? assetSrv.urls : buildResidentUrls(libPort, uiKey, preset, introPreset);

  try {
    const source = await buildPayload(root, assetUrls);
    const port = Number(await platform('Port'));
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port');
    console.log('Starting signed official Antigravity ' + app.version + '. No installed files will be changed.');
    // 必须去掉 ELECTRON_RUN_AS_NODE 等变量，否则官方 Antigravity.exe 会被当作 Node 运行
    const child = spawn(app.exe, ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${port}`], {detached: true, stdio: 'ignore', env: win.cleanChildEnv(), cwd: app.bundle, windowsHide: false});
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();

    let reason = 'Waiting for verified app listener', client;
    const until = Date.now() + 60000;
    while (Date.now() < until) {
      try {
        const identity = JSON.parse(await platform('Listener', ['-Port', String(port), '-Executable', app.exe]));
        if (identity.verified !== true) throw new Error('Listener identity not verified');
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, {signal: AbortSignal.timeout(1800), redirect: 'error'});
        if (!response.ok) throw new Error('Debugger target list unavailable');
        const targets = await response.json();
        if (!Array.isArray(targets)) throw new Error('Unexpected target list');
        const candidates = await selectVerifiedMainTargets(targets, port, app.bundle);
        if (candidates.length !== 1) throw new Error('Waiting for unique official Antigravity Hub main window');
        const target = candidates[0];
        client = await attach(socketUrl(target.webSocketDebuggerUrl, port));
        const host = await client.call('Runtime.evaluate', {
          expression: `(() => {
            const r = document.getElementById('root');
            return {
              visible: !document.hidden,
              loaded: document.readyState === 'complete',
              content: !!r?.childElementCount,
              isHub: Boolean(window.nativeStorage || document.querySelector('[data-testid="sidebar-toggle"], [data-testid="agent-input-box"], [data-testid="conversation-view"], [data-testid="coordinator-welcome"]')),
              width: innerWidth,
              height: innerHeight
            };
          })()`,
          returnByValue: true
        });
        const h = host.result?.value;
        if (!h?.visible || !h.loaded || !h.content || !h.isHub || h.width <= 0 || h.height <= 0) {
          throw new Error('Waiting for visible official Antigravity Hub UI');
        }
        const answer = await client.call('Runtime.evaluate', {expression: source, awaitPromise: true, returnByValue: true}, 25000);
        if (answer.exceptionDetails || answer.result?.value?.installed !== true) {
          throw new Error('The main window did not accept the temporary visual layer');
        }
        if (answer.result.value.glow?.installed !== true) {
          console.warn('Input glow did not start:', answer.result.value.glow?.reason);
        }
        for (let i = 0; i < 200; i++) {
          const r = await client.call('Runtime.evaluate', {expression: 'window.__bailiCodexSkin?.status()', returnByValue: true});
          const st = r.result?.value;
          if (st?.assetsHydrated && (st?.presented || st?.phase === 'playing' || (st?.nativeBackground && st.rendererReady && answer.result.value.glow?.installed))) {
            await writeFile(join(stateDir, 'session.json'), JSON.stringify({port, exe: app.exe, bundle: app.bundle, targetId: target.id, version: app.version, startedAt: new Date().toISOString()}, null, 2));
            if (st.rendererReady && /^[0-9A-F-]{36}$/i.test(process.env.BAILI_HANDOFF_ID || '')) {
              await writeFile(join(stateDir, 'presented-run.txt'), process.env.BAILI_HANDOFF_ID, {mode: 0o600});
            }
            console.log('Antigravity skin ready. Ctrl+Alt+B opens settings. Ctrl+Alt+G opens input effects.');
            client.close();
            return;
          }
          if (!st) {
            const dsh = await client.call('Runtime.evaluate', {expression: 'Boolean(window.__bailiDsh)', returnByValue: true});
            if (dsh.result?.value === true) {
              await writeFile(join(stateDir, 'session.json'), JSON.stringify({port, exe: app.exe, bundle: app.bundle, targetId: target.id, version: app.version}));
              client.close();
              return;
            }
            throw new Error('Visual layer was removed after an initialization failure');
          }
          await delay(80);
        }
        throw new Error('Artwork initialization timeout');
      } catch (error) {
        reason = error.message;
        client?.close();
        client = null;
      }
      await delay(400);
    }
    throw new Error('Integration not confirmed: ' + reason);
  } finally {
    await assetSrv?.close();
  }
}

export async function restore() {
  const {readFile} = await import('node:fs/promises');
  const session = JSON.parse(await readFile(join(stateDir, 'session.json'), 'utf8'));
  const app = await inspect();
  if (String(app.exe).toLowerCase() !== String(session.exe).toLowerCase()) {
    throw new Error('Application changed; close and relaunch from the original icon instead');
  }
  if (!Number.isInteger(session.port) || session.port < 1024 || session.port > 65535) {
    throw new Error('Invalid saved port');
  }
  const identity = JSON.parse(await platform('Listener', ['-Port', String(session.port), '-Executable', app.exe]));
  if (identity.verified !== true) throw new Error('Refusing unverified restore connection');
  const response = await fetch(`http://127.0.0.1:${session.port}/json/list`, {redirect: 'error', signal: AbortSignal.timeout(1800)});
  const targets = await response.json();
  const verified = await selectVerifiedMainTargets(targets, session.port, app.bundle);
  const target = verified.find(x => x.id === session.targetId) || verified[0];
  if (!target) throw new Error('The original main window no longer exists; close and relaunch normally');
  const client = await attach(socketUrl(target.webSocketDebuggerUrl, session.port));
  try {
    const result = await client.call('Runtime.evaluate', {
      expression: 'window.__bailiDsh?.dispose(); window.__bailiCodexSkin?.dispose(); true',
      returnByValue: true
    });
    if (result.exceptionDetails) throw new Error('Restore script failed');
  } finally {
    client.close();
  }
  await unlink(join(stateDir, 'session.json')).catch(() => {});
  console.log('Appearance restored. The debug port is STILL OPEN. Fully exit Antigravity and use the original icon to close it.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--restore')) {
    restore().catch(e => { console.error(e.message); process.exitCode = 1; });
  } else {
    main().catch(e => { console.error(e.message); process.exitCode = e.exitCode || 1; });
  }
}
