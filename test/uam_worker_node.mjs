// banjo-nx-installer: one uam (wasm/uam.mjs) on a Node worker thread, for test/full_node.mjs (the page's is
// uam_worker.js on a Web Worker).
// ssasr-nx-installer (2026-12-02): { id, pack: { dict, level } } as uam_worker.js takes it (the variants' dictionary).
import { parentPort } from 'node:worker_threads';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadUam } from '../lib/uam.js';
import { zstdPacker } from '../lib/zstd.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const quiet = () => ({ print: () => {}, printErr: () => {} });
const { default: createUamModule } = await import(pathToFileURL(path.join(root, 'wasm', 'uam.mjs')).href);
const uam = await loadUam(createUamModule, quiet());
let packer = null;
parentPort.on('message', async ({ id, stage, text, pack }) => {
  if (pack) {
    try {
      const { default: createZstdModule } = await import(pathToFileURL(path.join(root, 'wasm', 'zstd.mjs')).href);
      packer = zstdPacker(await createZstdModule(quiet()), pack.dict, pack.level);
      parentPort.postMessage({ id, ok: true });
    } catch (e) {
      parentPort.postMessage({ id, error: e.message || String(e) });
    }
    return;
  }
  const r = uam.compile(stage, text);
  if (r.error !== undefined) {
    parentPort.postMessage({ id, error: r.error });
    return;
  }
  let dksh = r.dksh;
  if (packer) {
    const frame = packer.compress(dksh);
    if (frame.length < dksh.length) dksh = frame;
  }
  parentPort.postMessage({ id, dksh }, [dksh.buffer]);
});
parentPort.postMessage({ ready: true });
