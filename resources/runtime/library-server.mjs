import {createServer} from 'node:http';
import {createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync} from 'node:fs';
import {basename, dirname, extname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {appSupportDir, customIntroDir, customLoopDir} from './paths.mjs';

const token = process.env.BAILI_UI_KEY || '';
if (!token) process.exit(1);

const runtimeRoot = dirname(fileURLToPath(import.meta.url));
const builtinMap = new Map([
  ['antigravity-intro', resolve(runtimeRoot, '../antigravity/intro.mp4')],
  ['antigravity-loop', resolve(runtimeRoot, '../antigravity/loop.mp4')],
  ['baili-startup', resolve(runtimeRoot, 'startup.mp4')],
  ['baili-wallpaper', resolve(runtimeRoot, 'wallpaper.mp4')],
  ['baili-handoff', resolve(runtimeRoot, 'handoff.mp4')],
  ['wynne-intro', resolve(runtimeRoot, '../wynneceles/intro.mp4')],
  ['wynne-loop', resolve(runtimeRoot, '../wynneceles/loop.mp4')]
]);

const MIME = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4'
};

const baseDir = join(appSupportDir, 'MediaLibrary');
const metaDir = join(baseDir, 'meta');
const blobDir = join(baseDir, 'blobs');
mkdirSync(metaDir, {recursive: true});
mkdirSync(blobDir, {recursive: true});

const safeId = raw => {
  const s = decodeURIComponent(raw || '');
  return /^[a-zA-Z0-9._-]+$/.test(s) ? s : '';
};

function streamVideoFile(req, res, file) {
  if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
  const stat = statSync(file);
  const total = stat.size;
  const type = MIME[extname(file).toLowerCase()] || 'video/mp4';
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!m) { res.writeHead(416, {'Content-Range': `bytes */${total}`}); res.end(); return; }
    const start = m[1] ? Number(m[1]) : 0;
    const end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
    if (start >= total || start > end) { res.writeHead(416, {'Content-Range': `bytes */${total}`}); res.end(); return; }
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
}

const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

  const parts = (req.url || '').split('?')[0].split('/').filter(Boolean);
  if (parts[0] !== token) { res.writeHead(403); res.end(); return; }

  const action = parts[1] || '';
  const rawArg = decodeURIComponent(parts[2] || '');
  const id = safeId(parts[2] || '');

  if ((req.method === 'GET' || req.method === 'HEAD') && action === 'builtin' && builtinMap.has(rawArg)) {
    streamVideoFile(req, res, builtinMap.get(rawArg));
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && action === 'custom-loop' && rawArg && rawArg === basename(rawArg)) {
    streamVideoFile(req, res, join(customLoopDir, rawArg));
    return;
  }

  if ((req.method === 'GET' || req.method === 'HEAD') && action === 'custom-intro' && rawArg && rawArg === basename(rawArg)) {
    streamVideoFile(req, res, join(customIntroDir, rawArg));
    return;
  }

  if (req.method === 'GET' && action === 'list') {
    const out = [];
    for (const f of readdirSync(metaDir)) {
      if (!f.endsWith('.json')) continue;
      try { out.push(JSON.parse(readFileSync(join(metaDir, f), 'utf8'))); } catch {}
    }
    res.writeHead(200, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(out));
    return;
  }

  if (req.method === 'GET' && action === 'blob' && id) {
    const file = join(blobDir, id);
    if (!existsSync(file)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, {'Content-Type': 'application/octet-stream'});
    createReadStream(file).pipe(res);
    return;
  }

  if (req.method === 'PUT' && action === 'blob' && id) {
    const file = join(blobDir, id);
    const out = createWriteStream(file);
    req.pipe(out);
    out.on('finish', () => { res.writeHead(200); res.end('ok'); });
    out.on('error', () => { res.writeHead(500); res.end(); });
    return;
  }

  if (req.method === 'PUT' && action === 'meta' && id) {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try {
        const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        writeFileSync(join(metaDir, id + '.json'), JSON.stringify(obj, null, 2));
        res.writeHead(200);
        res.end('ok');
      } catch {
        res.writeHead(400);
        res.end();
      }
    });
    return;
  }

  if (req.method === 'DELETE' && action === 'item' && id) {
    for (const p of [join(metaDir, id + '.json'), join(blobDir, id), join(blobDir, id + '.silent')]) {
      try { if (existsSync(p)) unlinkSync(p); } catch {}
    }
    res.writeHead(200);
    res.end('ok');
    return;
  }

  res.writeHead(404);
  res.end();
});

server.listen(0, '127.0.0.1', () => {
  process.stdout.write(String(server.address().port) + '\n');
});

process.stdin.resume();
process.stdin.on('end', () => process.exit(0));
process.stdin.on('close', () => process.exit(0));
