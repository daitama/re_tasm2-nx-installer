// ssasr-nx-installer (2026-11-28, the user: "make sure the installer gives the shaders compressed to save space ... like
// banjo"): the shaders' GLSL compressed against the release's dictionary (release/deko3d_glsl.dict, the native
// package's, trained on the shaders' GLSL), one zstd frame per shader, with wasm/zstd (wasm/src/zstd). The NRO reads
// such a package whole into memory (banjo_renut_deko3d.cpp OpenInstalled: version 2 with a dictionary), so it never
// reads a shader from the card while the game runs, and the package is about a tenth of the raw one (589 MB of GLSL to
// about 52 MB at level 9). banjo-nx's NRO does the same at its first start (renut-nx 2026-11-01); here the page does it.
export const GLSL_LEVEL = 9;

// tasm-nx-installer (2026-12-22, the user: "Ya, kompres"): the dictionaries made here, from the player's own shaders
// (game.json "compress_shaders"). A trained dictionary in release/ is pieces of the game's shaders, which this site
// must not hold. zstd takes any bytes as a dictionary ("raw content": no magic, id 0), and the NRO's ZSTD_createDDict
// reads it the same way. Measured on this game's 13,183 shaders and 29,851 variants: GLSL 578 -> 48 MB with 1 MB
// (12.0x; a trained 128 KB one 11.5x), DKSH 263 -> 25 MB with 3 MB at level 19 (10.7x; 128 KB: 4.1x). The NRO takes at
// most 4 MB of either.
export const GLSL_DICT_SIZE = 1 << 20;
export const DKSH_DICT_SIZE = 3 << 20;
export const DKSH_LEVEL = 19;

// The indices of `take` of `count` items, evenly spread, in order.
export function spread(count, take) {
  const n = Math.min(count, Math.max(0, Math.ceil(take)));
  return Array.from({ length: n }, (_, i) => Math.floor((i + 0.5) * count / n));
}

// The pieces one after another, cut at `size` bytes; null without any.
export function sampleDict(pieces, size) {
  const out = new Uint8Array(Math.min(size, pieces.reduce((n, p) => n + p.length, 0)));
  let at = 0;
  for (const p of pieces) {
    if (at === out.length) break;
    const part = p.subarray(0, out.length - at);
    out.set(part, at);
    at += part.length;
  }
  return out.length >= 8 ? out : null;
}

// The dictionary of items (Uint8Array each) that are all there already: evenly spread ones, 1.2x what the size needs.
export function dictOf(items, size) {
  const mean = items.reduce((n, x) => n + x.length, 0) / Math.max(1, items.length);
  return sampleDict(spread(items.length, 1.2 * size / Math.max(1, mean)).map((i) => items[i]), size);
}

// mod: wasm/zstd.mjs's module; dict: the dictionary's bytes. Returns { dict, compress(bytes) -> Uint8Array frame }.
export function zstdPacker(mod, dict, level = GLSL_LEVEL) {
  const dp = mod._zs_malloc(dict.length);
  mod.HEAPU8.set(dict, dp);  // the dictionary is copied into zstd's own (ZSTD_createCDict); this copy stays for its life
  if (mod._zs_dict(dp, dict.length, level) !== 0) throw new Error('zstd: the shaders\' dictionary was refused');
  const compress = (bytes) => {
    const src = mod._zs_malloc(bytes.length);
    mod.HEAPU8.set(bytes, src);  // HEAPU8 read after each malloc: memory growth replaces it
    const cap = mod._zs_bound(bytes.length);
    const dst = mod._zs_malloc(cap);
    const n = mod._zs_compress(dst, cap, src, bytes.length);
    const out = n ? mod.HEAPU8.slice(dst, dst + n) : null;
    mod._zs_free(src);
    mod._zs_free(dst);
    if (!out) throw new Error('zstd: a shader could not be compressed');
    return out;
  };
  return { dict, compress };
}
