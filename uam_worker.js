// banjo-nx-installer: one uam (wasm/uam.mjs, the console's shader compiler) on a Web Worker; worker.js runs several
// (lib/pool.js). Answers { id, dksh } or { id, error } to { id, stage, text }.
// ssasr-nx-installer (2026-12-02; the user: "Add dictionary-compressed shader caches"): { id, pack: { dict, level } }
// gives it the variants' zstd dictionary (wasm/zstd, lib/zstd.js); from then on each DKSH is answered as one zstd frame
// made against it (raw where the frame would not be smaller): the NRO reads a version 2 cache of them (1.0.2 on).
import createUamModule from './wasm/uam.mjs';
import createZstdModule from './wasm/zstd.mjs';
import { loadUam } from './lib/uam.js';
import { zstdPacker } from './lib/zstd.js';

const quiet = () => ({ print: () => {}, printErr: () => {} });
const uam = await loadUam(createUamModule, quiet());
let packer = null;
self.onmessage = async ({ data: { id, stage, text, pack } }) => {
  if (pack) {
    try {
      packer = zstdPacker(await createZstdModule(quiet()), pack.dict, pack.level);
      postMessage({ id, ok: true });
    } catch (e) {
      postMessage({ id, error: e.message || String(e) });
    }
    return;
  }
  const r = uam.compile(stage, text);
  if (r.error !== undefined) {
    postMessage({ id, error: r.error });
    return;
  }
  let dksh = r.dksh;
  if (packer) {
    const frame = packer.compress(dksh);
    if (frame.length < dksh.length) dksh = frame;
  }
  postMessage({ id, dksh }, [dksh.buffer]);
};
postMessage({ ready: true });
