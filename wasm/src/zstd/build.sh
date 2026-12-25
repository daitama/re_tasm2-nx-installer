#!/usr/bin/env bash
# Builds wasm/zstd.mjs + wasm/zstd.wasm: zstd's compressor with a dictionary for lib/package.js (the shaders' GLSL
# package compressed as the NRO reads it from memory; ssasr-nx-installer, 2026-11-28), from:
#   ssasr_zstd.c  this folder: the exports (zs_dict, zs_compress, zs_bound, zs_malloc, zs_free, zs_version)
#   common/, compress/, zstd.h, zstd_errors.h, zdict.h  zstd 1.5.7's lib files (BSD, LICENSE here), unmodified: the
#                 copy in ssasr-nx's app/thirdparty/reblue-XenosRecomp/thirdparty/zstd
#
#   EMSDK  an emsdk folder (used when emcc is not on PATH; default: D:/sonic adventure 2/_tools/emsdk)
#   OUT    output folder (default: the installer's wasm/)
# usage: wasm/src/zstd/build.sh   (Git Bash)
set -eu
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
INSTALLER=$(cd "$HERE/../../.." && pwd)
OUT=${OUT:-$INSTALLER/wasm}

if ! command -v emcc >/dev/null 2>&1; then
  EMSDK=${EMSDK:-"D:/sonic adventure 2/_tools/emsdk"}
  command -v cygpath >/dev/null 2>&1 && EMSDK=$(cygpath -u "$EMSDK")  # Git Bash: PATH entries must be POSIX paths
  [ -f "$EMSDK/.emscripten" ] || { echo "emcc not found and no emsdk at $EMSDK: set EMSDK" >&2; exit 1; }
  export EM_CONFIG="$EMSDK/.emscripten"
  for d in "$EMSDK"/python/*/ "$EMSDK"/node/*/; do PATH="$d:$PATH"; done
  PATH="$EMSDK/upstream/emscripten:$PATH"
  export PATH
fi
grep -q 'ZSTD_VERSION_RELEASE *7' "$HERE/zstd.h" || echo "warning: $HERE is not zstd 1.5.7" >&2
echo "emcc: $(emcc --version | head -1)"

# zstdmt_compress.c is left out (no threads: ZSTD_MULTITHREAD is not defined, and nothing here calls it).
SRC=()
for f in "$HERE"/common/*.c "$HERE"/compress/*.c; do  # an array: the installer's path has spaces
  case "$f" in *zstdmt_compress.c) ;; *) SRC+=("$f") ;; esac
done
emcc -O3 -std=c11 -DZSTD_DISABLE_ASM -DZSTD_NO_INTRINSICS -I"$HERE" -I"$HERE/common" "$HERE/ssasr_zstd.c" "${SRC[@]}" \
  -o "$OUT/zstd.mjs" \
  -sEXPORT_ES6=1 -sMODULARIZE=1 -sEXPORT_NAME=createZstdModule -sENVIRONMENT=web,worker,node \
  -sALLOW_MEMORY_GROWTH=1 -sMAXIMUM_MEMORY=512MB -sFILESYSTEM=0 -sINVOKE_RUN=0 -sEXIT_RUNTIME=0 \
  -sEXPORTED_FUNCTIONS=_zs_dict,_zs_compress,_zs_bound,_zs_malloc,_zs_free,_zs_version \
  -sEXPORTED_RUNTIME_METHODS=HEAPU8
ls -l "$OUT/zstd.mjs" "$OUT/zstd.wasm"
