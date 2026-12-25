// tasm-nx-installer (2026-12-22): every shader lib/nro.js reads out of an NRO against the port's own GLSL:
//   node test/nro_shaders_node.mjs <the NRO> <the port's out/deko3d_shaders/glsl_opt>
import fs from 'node:fs';
import path from 'node:path';
import { nroShaders } from '../lib/nro.js';

const [nroPath, folder] = process.argv.slice(2);
const nro = new Uint8Array(fs.readFileSync(nroPath));
const began = performance.now();
const shaders = nroShaders(nro);
const seconds = ((performance.now() - began) / 1000).toFixed(1);
let same = 0, differ = 0, absent = 0, bytes = 0;
// 128 files at a time: one after another they took minutes on a hard disk
const queue = [...shaders];
await Promise.all(Array.from({ length: 128 }, async () => {
  for (let item; (item = queue.pop());) {
    const [name, text] = item;
    bytes += text.length;
    const want = await fs.promises.readFile(path.join(folder, `${name}.glsl`)).catch(() => null);
    if (!want) absent++;
    else if (Buffer.compare(want, Buffer.from(text.buffer, text.byteOffset, text.length)) === 0) same++;
    else differ++;
  }
}));
console.log(`${shaders.size} shaders (${(bytes / 1048576).toFixed(0)} MB) read in ${seconds} s: ${same} the same, ${differ} differ, ${absent} not in the folder`);
process.exit(shaders.size && !differ ? 0 : 1);
