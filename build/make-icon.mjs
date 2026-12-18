// 从原版 macOS antigravity.icns 无损提取多尺寸 PNG，生成 Windows 应用图标 icon.ico 与托盘图标 tray.png
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = dirname(fileURLToPath(import.meta.url));
const icns = readFileSync(join(dir, 'antigravity.icns'));
if (icns.toString('ascii', 0, 4) !== 'icns') throw new Error('Invalid icns file');

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const pngBySize = new Map();

let off = 8;
while (off + 8 <= icns.length) {
  const len = icns.readUInt32BE(off + 4);
  if (len < 8 || off + len > icns.length) break;
  const data = icns.subarray(off + 8, off + len);
  if (data.length > 24 && data.subarray(0, 8).equals(PNG_MAGIC)) {
    const w = data.readUInt32BE(16);
    const h = data.readUInt32BE(20);
    if (w === h && !pngBySize.has(w)) pngBySize.set(w, Buffer.from(data));
  }
  off += len;
}

const wantedSizes = [256, 128, 64, 32].filter(s => pngBySize.has(s));
if (!wantedSizes.includes(256)) throw new Error('Missing 256x256 PNG in icns');

// 构建标准多分辨率 .ICO（PNG 压缩帧，Vista+ / Win10 / Win11 原生支持）
const count = wantedSizes.length;
const header = Buffer.alloc(6 + count * 16);
header.writeUInt16LE(0, 0);     // Reserved
header.writeUInt16LE(1, 2);     // Type = 1 (ICO)
header.writeUInt16LE(count, 4); // Image count

let dataOffset = header.length;
const chunks = [header];
wantedSizes.forEach((size, idx) => {
  const png = pngBySize.get(size);
  const entry = 6 + idx * 16;
  header.writeUInt8(size >= 256 ? 0 : size, entry + 0); // Width (0 means 256)
  header.writeUInt8(size >= 256 ? 0 : size, entry + 1); // Height
  header.writeUInt8(0, entry + 2);                      // Palette
  header.writeUInt8(0, entry + 3);                      // Reserved
  header.writeUInt16LE(1, entry + 4);                   // Color planes
  header.writeUInt16LE(32, entry + 6);                  // Bits per pixel
  header.writeUInt32LE(png.length, entry + 8);          // Data size
  header.writeUInt32LE(dataOffset, entry + 12);         // Data offset
  dataOffset += png.length;
  chunks.push(png);
});

writeFileSync(join(dir, 'icon.ico'), Buffer.concat(chunks));
// 托盘图标使用 64x64（高 DPI 清晰缩放）
const trayPng = pngBySize.get(64) || pngBySize.get(32) || pngBySize.get(128);
writeFileSync(join(dir, 'tray.png'), trayPng);
writeFileSync(join(dir, 'icon.png'), pngBySize.get(512) || pngBySize.get(256));
console.log('Generated icon.ico sizes:', wantedSizes.join(', '), 'and tray.png');
