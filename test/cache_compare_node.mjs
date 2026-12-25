// tasm-nx-installer (2026-12-22): a DKSH cache this page made against another of the same NRO (a console's, the port's
// own): node test/cache_compare_node.mjs <new deko3d_shaders.bin> <known deko3d_shaders.bin>
// Every variant both have must be the same bytes, unpacked. Both are game data: never commit or share them.
import fs from 'node:fs';
import { readDictionary, unzstd } from '../lib/unzstd.js';

function readAny(path) {
  const b = new Uint8Array(fs.readFileSync(path));
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const version = v.getUint32(4, true);
  let at = 24, dict = null;
  if (version === 2) {
    const n = v.getUint32(24, true);
    dict = readDictionary(b.subarray(28, 28 + n));
    at = 28 + n;
  }
  const map = new Map();
  while (at + 12 <= b.length) {
    const size = v.getUint32(at + 8, true);
    map.set(v.getBigUint64(at, true), b.subarray(at + 12, at + 12 + size));
    at += 12 + size;
  }
  const get = (key) => {
    const r = map.get(key);
    if (!dict || r[0] !== 0x28 || r[1] !== 0xb5 || r[2] !== 0x2f || r[3] !== 0xfd) return r;
    const single = (r[4] >> 5) & 1, kind = r[4] >> 6, o = 5 + (single ? 0 : 1) + [0, 1, 2, 4][r[4] & 3];
    const d = new DataView(r.buffer, r.byteOffset, r.byteLength);
    const size = kind === 0 ? r[o] : kind === 1 ? d.getUint16(o, true) + 256 : d.getUint32(o, true);
    return unzstd(r, size, dict);
  };
  return { map, get };
}
const [a, b] = process.argv.slice(2).map(readAny);
let same = 0, differ = 0, absent = 0;
for (const key of a.map.keys()) {
  if (!b.map.has(key)) { absent++; continue; }
  if (Buffer.compare(Buffer.from(a.get(key)), Buffer.from(b.get(key))) === 0) same++; else differ++;
}
console.log(`${a.map.size} variants against ${b.map.size}: ${same} the same, ${differ} differ, ${absent} not in the second`);
process.exit(differ || !a.map.size ? 1 : 0);
