// tasm-nx-installer (2026-12-21): The Amazing Spider-Man's .pkz packages (the port's tools/pkz_shader_dump.py has the
// format). Each sector of a package is one zlib stream cut off at the sector's end: no final block, no checksum, so
// the browser's DecompressionStream refuses it. This is a small inflate (RFC 1950/1951, written for this page) that
// stops as soon as a sector's decoded size is out. A record (the port's tools/tasm_shader_records.py) is a run of
// consecutive sectors: r.sector_size bytes each, r.sectors their decoded sizes.

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163,
  195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049,
  3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

class Cut extends Error {}

// A canonical Huffman code from its lengths: counts per length and the symbols in code order (as zlib's puff.c).
function huffman(lengths) {
  const count = new Uint16Array(16);
  for (const l of lengths) count[l]++;
  count[0] = 0;
  const offs = new Uint16Array(16);
  for (let l = 1; l < 16; l++) offs[l] = offs[l - 1] + count[l - 1];
  const symbol = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbol[offs[lengths[s]]++] = s;
  return { count, symbol };
}

let FIXED = null;
function fixed() {
  if (!FIXED) {
    const lit = new Uint8Array(288);
    lit.fill(8, 0, 144); lit.fill(9, 144, 256); lit.fill(7, 256, 280); lit.fill(8, 280, 288);
    FIXED = { lit: huffman(lit), dist: huffman(new Uint8Array(30).fill(5)) };
  }
  return FIXED;
}

// Inflates src (a zlib stream, maybe cut short) into exactly `want` bytes.
export function inflateCut(src, want) {
  const out = new Uint8Array(want);
  let o = 0, pos = 2, bitbuf = 0, bitcnt = 0;  // past the zlib header
  if ((src[0] & 0x0f) !== 8 || ((src[0] << 8) | src[1]) % 31) throw new Error('a .pkz sector is not a zlib stream');
  const bits = (n) => {
    while (bitcnt < n) {
      if (pos >= src.length) throw new Cut();
      bitbuf |= src[pos++] << bitcnt;
      bitcnt += 8;
    }
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n;
    bitcnt -= n;
    return v;
  };
  const decode = (h) => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = h.count[len];
      if (code - c < first) return h.symbol[index + (code - first)];
      index += c;
      first = (first + c) << 1;
      code <<= 1;
    }
    throw new Error('a .pkz sector has a bad Huffman code');
  };
  try {
    while (o < want) {
      const last = bits(1);
      const type = bits(2);
      if (type === 0) {
        bitbuf = 0; bitcnt = 0;
        if (pos + 4 > src.length) throw new Cut();
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        const n = Math.min(len, want - o, src.length - pos);
        out.set(src.subarray(pos, pos + n), o);
        o += n; pos += n;
        if (n < len && o < want) throw new Cut();
      } else {
        let lit, dist;
        if (type === 1) ({ lit, dist } = fixed());
        else if (type === 2) {
          const nlen = bits(5) + 257, ndist = bits(5) + 1, ncode = bits(4) + 4;
          const cl = new Uint8Array(19);
          for (let i = 0; i < ncode; i++) cl[CL_ORDER[i]] = bits(3);
          const clh = huffman(cl);
          const lengths = new Uint8Array(nlen + ndist);
          for (let i = 0; i < nlen + ndist;) {
            const sym = decode(clh);
            if (sym < 16) { lengths[i++] = sym; continue; }
            let rep, val = 0;
            if (sym === 16) { if (!i) throw new Error('a .pkz sector repeats no length'); val = lengths[i - 1]; rep = 3 + bits(2); }
            else if (sym === 17) rep = 3 + bits(3);
            else rep = 11 + bits(7);
            if (i + rep > nlen + ndist) throw new Error('a .pkz sector has too many lengths');
            lengths.fill(val, i, i + rep);
            i += rep;
          }
          lit = huffman(lengths.subarray(0, nlen));
          dist = huffman(lengths.subarray(nlen));
        } else throw new Error('a .pkz sector has a bad block type');
        for (;;) {
          const sym = decode(lit);
          if (sym < 256) {
            out[o++] = sym;
            if (o === want) return out;
          } else if (sym === 256) break;
          else {
            const s = sym - 257;
            if (s >= 29) throw new Error('a .pkz sector has a bad length');
            const len = LEN_BASE[s] + bits(LEN_EXTRA[s]);
            const ds = decode(dist);
            if (ds >= 30) throw new Error('a .pkz sector has a bad distance');
            const d = DIST_BASE[ds] + bits(DIST_EXTRA[ds]);
            if (d > o) throw new Error('a .pkz sector reaches before its start');
            const n = Math.min(len, want - o);
            for (let k = 0; k < n; k++, o++) out[o] = out[o - d];
            if (o === want) return out;
          }
        }
      }
      if (last && o < want) throw new Error(`a .pkz sector ends at ${o} of its ${want} bytes`);
    }
  } catch (e) {
    if (e instanceof Cut) throw new Error(`a .pkz sector is cut off at ${o} of its ${want} bytes`);
    throw e;
  }
  return out;
}

// A record's decoded bytes: its sectors inflated and joined.
export function decodePkz(stored, r) {
  const total = r.sectors.reduce((n, s) => n + s, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (let k = 0; k < r.sectors.length; k++) {
    const chunk = stored.subarray(k * r.sector_size, Math.min(stored.length, (k + 1) * r.sector_size));
    out.set(inflateCut(chunk, r.sectors[k]), at);
    at += r.sectors[k];
  }
  return out;
}
