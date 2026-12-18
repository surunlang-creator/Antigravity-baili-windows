import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir, writeFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {buildPayload} from './integration.mjs';
import {mainTarget, socketUrl, attach} from './cdp.mjs';
import {hasConsent} from './consent.mjs';
import {startAssetServer, buildResidentUrls} from './asset-server.mjs';
import * as darwin from './platform-win32.mjs';
import {stateDir} from './paths.mjs';

const root = dirname(fileURLToPath(import.meta.url));

async function selectVerifiedMainTargets(targets, debugPort, bundle) {
  const prelim = targets.filter(t => mainTarget(t, debugPort));
  const verified = [];
  for (const t of prelim) {
    try {
      const u = new URL(t.url);
      const pagePort = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
      if (await darwin.verifyHubServer(pagePort, bundle)) verified.push(t);
    } catch {}
  }
  return verified;
}

const portIdx = process.argv.indexOf('--port');
const port = Number((portIdx >= 0 ? process.argv[portIdx + 1] : '') || process.env.BAILI_ATTACH_PORT || 0);
if (!Number.isInteger(port) || port < 1024 || port > 65535) {
  console.error('Invalid attach port');
  process.exit(1);
}

await mkdir(stateDir, {recursive: true, mode: 0o700});
const app = await darwin.inspect();
if (!(await hasConsent(root, app, stateDir))) {
  console.error('First authorization required');
  process.exit(2);
}

const libPort = Number(process.env.BAILI_LIB_PORT) || 0;
const uiKey = process.env.BAILI_UI_KEY || '';
const preset = process.env.BAILI_NATIVE_PRESET || '';
const introPreset = process.env.BAILI_INTRO_PRESET || '';
const assetSrv = (libPort > 0 && uiKey) ? null : await startAssetServer(root, preset, introPreset);
const assetUrls = assetSrv ? assetSrv.urls : buildResidentUrls(libPort, uiKey, preset, introPreset);

let client;
try {
  const source = await buildPayload(root, assetUrls);
  let reason = 'Waiting for verified app listener';
  const until = Date.now() + 60000;
  while (Date.now() < until) {
    try {
      const identity = await darwin.listener(port, app.exe);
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
      const answer = await client.call('Runtime.evaluate', {
        expression: `(() => { window.__bailiDsh?.dispose(); window.__bailiCodexSkin?.dispose(); return ${source}; })()`,
        awaitPromise: true,
        returnByValue: true
      }, 25000);
      if (answer.exceptionDetails || answer.result?.value?.installed !== true) {
        throw new Error('The main window did not accept the temporary visual layer');
      }
      for (let i = 0; i < 200; i++) {
        const r = await client.call('Runtime.evaluate', {expression: 'window.__bailiCodexSkin?.status()', returnByValue: true});
        const st = r.result?.value;
        if (st?.assetsHydrated && (st?.presented || st?.phase === 'playing' || (st?.nativeBackground && st.rendererReady && answer.result.value.glow?.installed))) {
          await writeFile(join(stateDir, 'session.json'), JSON.stringify({port, exe: app.exe, bundle: app.bundle, targetId: target.id, version: app.version, startedAt: new Date().toISOString()}, null, 2));
          if (st.rendererReady && /^[0-9A-F-]{36}$/i.test(process.env.BAILI_HANDOFF_ID || '')) {
            await writeFile(join(stateDir, 'presented-run.txt'), process.env.BAILI_HANDOFF_ID, {mode: 0o600});
          }
          console.log('Attached full glow mode to existing debug port ' + port);
          client.close();
          process.exit(0);
        }
        if (!st) {
          const dsh = await client.call('Runtime.evaluate', {expression: 'Boolean(window.__bailiDsh)', returnByValue: true});
          if (dsh.result?.value === true) {
            await writeFile(join(stateDir, 'session.json'), JSON.stringify({port, exe: app.exe, bundle: app.bundle, targetId: target.id, version: app.version}, null, 2));
            client.close();
            process.exit(0);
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
  throw new Error('Attach integration not confirmed: ' + reason);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  client?.close();
  await assetSrv?.close();
}
