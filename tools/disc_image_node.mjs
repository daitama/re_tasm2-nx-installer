// tasm-nx-installer (2026-12-21): the disc default.xex's image as the page decodes it (lib/xex.js), for make_release.py
// --image and the port's tools/tasm_shader_records.py --image. The image is game data: write it under out/ (ignored).
//   node tools/disc_image_node.mjs <game>/Default.xex out/disc_image.bin
import fs from 'node:fs';
import { readXexImage } from '../lib/xex.js';
import { lzxStep } from '../lib/sources.js';
import createLzx from '../wasm/lzx.mjs';
const [xex, out] = process.argv.slice(2);
const lzx = await createLzx({ print: () => {}, printErr: () => {} });
const { image } = await readXexImage(new Uint8Array(fs.readFileSync(xex)), lzxStep(lzx));
fs.writeFileSync(out, image);
console.log(image.length);
