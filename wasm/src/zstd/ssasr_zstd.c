// ssasr-nx-installer (2026-11-28, the user: "make sure the installer gives the shaders compressed to save space ... like
// banjo"): zstd's compressor with a dictionary, for lib/package.js. Each shader's GLSL is compressed against the
// release's dictionary (release/deko3d_glsl.dict) into its own frame, which the NRO unpacks with the same dictionary
// (banjo_renut_deko3d.cpp OpenInstalled: version 2 with a dictionary, held in memory). One dictionary and one context
// at a time; single-threaded. The frames: content size, no checksum, the dictionary's id.
#include <stdlib.h>

#include "zstd.h"

static ZSTD_CCtx *g_cctx;
static ZSTD_CDict *g_cdict;

void *zs_malloc(size_t n) { return malloc(n); }
void zs_free(void *p) { free(p); }
unsigned zs_version(void) { return ZSTD_versionNumber(); }
size_t zs_bound(size_t n) { return ZSTD_compressBound(n); }

// The dictionary and the level the frames are made with; 0, or -1 when zstd refuses them.
int zs_dict(const void *dict, size_t size, int level) {
  if (g_cdict) ZSTD_freeCDict(g_cdict);
  g_cdict = ZSTD_createCDict(dict, size, level);
  if (!g_cctx) g_cctx = ZSTD_createCCtx();
  return g_cdict && g_cctx ? 0 : -1;
}

// One frame of src into dst (capacity cap): its size, or 0 on an error.
size_t zs_compress(void *dst, size_t cap, const void *src, size_t n) {
  if (!g_cdict || !g_cctx) return 0;
  const size_t r = ZSTD_compress_usingCDict(g_cctx, dst, cap, src, n, g_cdict);
  return ZSTD_isError(r) ? 0 : r;
}
