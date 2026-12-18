// Restrict this adapter to the verified loopback listener and the main Antigravity Hub document.
export function mainTarget(target, debugPort = 0) {
  try {
    if (target.type !== 'page') return false;
    const u = new URL(target.url);
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || u.username || u.password) return false;
    if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return false;
    const p = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
    if (!Number.isInteger(p) || p <= 0 || p > 65535 || p === Number(debugPort)) return false;
    if (/^\/(?:capture|splash|wizard|__)/i.test(u.pathname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function socketUrl(url, port) {
  const u = new URL(url);
  if (
    u.protocol !== 'ws:' ||
    u.hostname !== '127.0.0.1' ||
    Number(u.port) !== port ||
    u.username ||
    u.password ||
    !/^\/devtools\/page\/[\w-]+$/.test(u.pathname) ||
    u.search ||
    u.hash
  ) {
    throw new Error('Rejected non-local or unexpected debugger address');
  }
  return u.href;
}

export async function attach(url) {
  const ws = new WebSocket(url), pending = new Map();
  let serial = 0, closed = false;
  function clear(error) {
    closed = true;
    for (const p of pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    pending.clear();
  }
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { ws.close(); reject(new Error('Debugger connection timeout')); }, 5000);
    ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, {once: true});
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('Debugger connection failed')); }, {once: true});
    ws.addEventListener('close', () => { clearTimeout(timer); reject(new Error('Debugger closed before ready')); }, {once: true});
  });
  ws.addEventListener('close', () => clear(new Error('Debugger disconnected')));
  ws.addEventListener('error', () => clear(new Error('Debugger transport error')));
  ws.addEventListener('message', event => {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
  });
  return {
    call(method, params = {}, timeout = 12000) {
      return new Promise((resolve, reject) => {
        if (closed || ws.readyState !== WebSocket.OPEN) return reject(new Error('Debugger is not open'));
        const id = ++serial;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timed out')); }, timeout);
        pending.set(id, {resolve, reject, timer});
        try { ws.send(JSON.stringify({id, method, params})); }
        catch (e) { clearTimeout(timer); pending.delete(id); reject(e); }
      });
    },
    close() {
      clear(new Error('Debugger closed'));
      ws.close();
    }
  };
}
