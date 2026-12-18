import {createServer} from 'node:http';
import {createReadStream, existsSync, statSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {basename, extname, join, resolve} from 'node:path';
import {customIntroDir, customLoopDir} from './paths.mjs';

const MIME = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4'
};

export function buildResidentUrls(libPort, uiKey, customLoopKey = '', customIntroKey = '') {
  const base = `http://127.0.0.1:${libPort}/${uiKey}`;
  const urls = {
    persistent: true,
    'antigravity-intro': `${base}/builtin/antigravity-intro`,
    'antigravity-loop': `${base}/builtin/antigravity-loop`,
    'baili-startup': `${base}/builtin/baili-startup`,
    'baili-wallpaper': `${base}/builtin/baili-wallpaper`,
    'baili-handoff': `${base}/builtin/baili-handoff`,
    'wynne-intro': `${base}/builtin/wynne-intro`,
    'wynne-loop': `${base}/builtin/wynne-loop`
  };
  if (customLoopKey && customLoopKey === basename(customLoopKey) && !['antigravity', 'baili', 'wynneceles'].includes(customLoopKey)) {
    const candidate = join(customLoopDir, customLoopKey);
    if (existsSync(candidate)) urls['custom-loop'] = `${base}/custom-loop/${encodeURIComponent(customLoopKey)}`;
  }
  if (customIntroKey && customIntroKey === basename(customIntroKey) && !['antigravity', 'baili', 'wynneceles'].includes(customIntroKey)) {
    const candidate = join(customIntroDir, customIntroKey);
    if (existsSync(candidate)) urls['custom-intro'] = `${base}/custom-intro/${encodeURIComponent(customIntroKey)}`;
  }
  return urls;
}

export async function startAssetServer(root, customLoopKey = '', customIntroKey = '') {
  const token = randomBytes(24).toString('hex');
  const map = new Map([
    ['antigravity-intro', resolve(root, '../antigravity/intro.mp4')],
    ['antigravity-loop', resolve(root, '../antigravity/loop.mp4')],
    ['baili-startup', resolve(root, 'startup.mp4')],
    ['baili-wallpaper', resolve(root, 'wallpaper.mp4')],
    ['baili-handoff', resolve(root, 'handoff.mp4')],
    ['wynne-intro', resolve(root, '../wynneceles/intro.mp4')],
    ['wynne-loop', resolve(root, '../wynneceles/loop.mp4')]
  ]);

  if (customLoopKey && customLoopKey === basename(customLoopKey) && !['antigravity', 'baili', 'wynneceles'].includes(customLoopKey)) {
    const candidate = join(customLoopDir, customLoopKey);
    if (existsSync(candidate)) map.set('custom-loop', candidate);
  }
  if (customIntroKey && customIntroKey === basename(customIntroKey) && !['antigravity', 'baili', 'wynneceles'].includes(customIntroKey)) {
    const candidate = join(customIntroDir, customIntroKey);
    if (existsSync(candidate)) map.set('custom-intro', candidate);
  }

  const server = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range');
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405);
      res.end();
      return;
    }
    const parts = (req.url || '').split('?')[0].split('/').filter(Boolean);
    if (parts.length !== 2 || parts[0] !== token || !map.has(parts[1])) {
      res.writeHead(404);
      res.end();
      return;
    }
    const file = map.get(parts[1]);
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end();
      return;
    }
    const stat = statSync(file);
    const total = stat.size;
    const type = MIME[extname(file).toLowerCase()] || 'video/mp4';
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) {
        res.writeHead(416, {'Content-Range': `bytes */${total}`});
        res.end();
        return;
      }
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
      if (start >= total || start > end) {
        res.writeHead(416, {'Content-Range': `bytes */${total}`});
        res.end();
        return;
      }
      res.writeHead(206, {
        'Content-Type': type,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${total}`,
        'Accept-Ranges': 'bytes'
      });
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(file, {start, end}).pipe(res);
      return;
    }
    res.writeHead(200, {
      'Content-Type': type,
      'Content-Length': total,
      'Accept-Ranges': 'bytes'
    });
    if (req.method === 'HEAD') { res.end(); return; }
    createReadStream(file).pipe(res);
  });

  const port = await new Promise((resolvePort, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolvePort(server.address().port));
  });

  const base = `http://127.0.0.1:${port}/${token}`;
  const urls = {};
  for (const key of map.keys()) urls[key] = `${base}/${key}`;

  return {
    port,
    token,
    urls,
    close: () => new Promise(r => server.close(() => r()))
  };
}
