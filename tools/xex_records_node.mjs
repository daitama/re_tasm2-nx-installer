// pgr3-nx-installer (2026-12-03): the shader records of another executable of the disc (Project Gotham Racing 3's
// gw.xex, Geometry Wars: Retro Evolved), for tools/make_release.py --records. The image is decoded as the page decodes
// it (lib/xex.js, wasm/lzx: lib/sources.js's 'xex_image' coding), so each container's 'at' is where the page finds it.
// Only the containers the port's shader dump has are listed (the dump's name: xxh3_64 is not here, so by SHA-256 of the
// dump's files).
//
//   node tools/xex_records_node.mjs <xex file> <its path in the game folder> <port's shader dump> <records.json>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readXexImage } from '../lib/xex.js';
import { lzxStep } from '../lib/sources.js';

const [xexPath, gamePath, dumpDir, outPath] = process.argv.slice(2);
if (!outPath) {
  console.error('usage: node tools/xex_records_node.mjs <xex> <path in the game folder> <shader dump> <records.json>');
  process.exit(2);
}
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const lzx = await (await import(pathToFileURL(path.join(root, 'wasm', 'lzx.mjs')).href)).default({
  print: () => {}, printErr: () => {} });
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const be32 = (d, o) => ((d[o] << 24) | (d[o + 1] << 16) | (d[o + 2] << 8) | d[o + 3]) >>> 0;

const xex = new Uint8Array(fs.readFileSync(xexPath));
const { image } = await readXexImage(xex, lzxStep(lzx));
const dump = new Set(fs.readdirSync(dumpDir).filter((n) => /^(vs|ps)_[0-9a-f]{16}\.bin$/.test(n))
  .map((n) => sha(fs.readFileSync(path.join(dumpDir, n)))));
const containers = [];
for (let off = 0; off < image.length - 12; off += 4) {
  const magic = be32(image, off);
  if (magic !== 0x102a1101 && magic !== 0x102a1100 && magic !== 0x102a0e01 && magic !== 0x102a0e00) continue;
  const header = be32(image, off + 4);
  const ucode = be32(image, off + 8);
  if (header < 12 || header > 1 << 16 || ucode === 0 || ucode > 1 << 20 || ucode % 4) continue;
  if (off + header + ucode > image.length) continue;
  const h = sha(image.subarray(off, off + header + ucode));
  if (dump.has(h)) containers.push({ at: off, length: header + ucode, sha256: h });
}
const records = [{ file: gamePath, offset: 0, stored: xex.length, size: image.length, codec: 'xex_image', containers }];
fs.writeFileSync(outPath, JSON.stringify(records, null, 1));
console.log(`${gamePath}: image ${image.length} bytes, ${containers.length} of the dump's shaders -> ${outPath}`);
