import {readFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {buildPayload} from './integration.mjs';
import {mainTarget, socketUrl, attach} from './cdp.mjs';
import {listener, verifyHubServer} from './platform-win32.mjs';
import {stateDir} from './paths.mjs';
import {startAssetServer, buildResidentUrls} from './asset-server.mjs';

let client, assetSrv;
try {
  const root = dirname(fileURLToPath(import.meta.url));
  const session = JSON.parse(await readFile(join(stateDir, 'session.json'), 'utf8'));
  if (!Number.isInteger(session.port) || session.port < 1024 || session.port > 65535) throw Error('Invalid local port');
  if (!(await listener(session.port, session.exe)).verified) throw Error('Unverified local listener');
  const targets = await (await fetch(`http://127.0.0.1:${session.port}/json/list`, {redirect: 'error', signal: AbortSignal.timeout(5000)})).json();
  let target = null;
  for (const cand of targets.filter(t => mainTarget(t, session.port))) {
    const u = new URL(cand.url);
    const p = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    if (await verifyHubServer(p, session.bundle || dirname(session.exe || ''))) {
      target = cand;
      if (cand.id === session.targetId) break;
    }
  }
  if (!target) throw Error('Main window unavailable');
  const libPort = Number(process.env.BAILI_LIB_PORT) || 0;
  const uiKey = process.env.BAILI_UI_KEY || '';
  const preset = process.env.BAILI_NATIVE_PRESET || '';
  const introPreset = process.env.BAILI_INTRO_PRESET || '';
  assetSrv = (libPort > 0 && uiKey) ? null : await startAssetServer(root, preset, introPreset);
  const assetUrls = assetSrv ? assetSrv.urls : buildResidentUrls(libPort, uiKey, preset, introPreset);
  const payload = await buildPayload(root, assetUrls);
  client = await attach(socketUrl(target.webSocketDebuggerUrl, session.port));
  const result = await client.call('Runtime.evaluate', {
    expression: `(() => { window.__bailiDsh?.dispose(); window.__bailiCodexSkin?.dispose(); return ${payload}; })()`,
    awaitPromise: true,
    returnByValue: true
  }, 30000);
  if (result.exceptionDetails || !result.result?.value?.installed) throw Error('Refresh failed');
  for (let i = 0; i < 80; i++) {
    const st = await client.call('Runtime.evaluate', {expression: 'window.__bailiCodexSkin?.status()?.assetsHydrated', returnByValue: true});
    if (st.result?.value === true) break;
    await delay(80);
  }
  console.log('Antigravity media interface refreshed.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  client?.close();
  await assetSrv?.close();
}
