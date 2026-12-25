// tasm-nx-installer (2026-12-22, the user: "rilis nro dengan shader built in saja"): a zstd decompressor with a
// dictionary (RFC 8878), for the GLSL package the release NRO carries (lib/nro.js): wasm/zstd is the compressor only.
// Plain JavaScript, one frame at a time, its whole content in one buffer; no checksum check (the NRO's SHA-256 is
// checked first, and test/nro_shaders_node.mjs compares every shader with the port's own).
const LL_BASE = [], LL_BITS = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11,
  12, 13, 14, 15, 16];
const ML_BASE = [], ML_BITS = [...new Array(32).fill(0), 1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16];
for (let i = 0, b = 0; i < 36; i++) { if (i === 25) b = 64; LL_BASE.push(b); b += 1 << LL_BITS[i]; }
for (let i = 0, b = 3; i < 53; i++) { if (i === 43) b = 131; ML_BASE.push(b); b += 1 << ML_BITS[i]; }

const high = (x) => 31 - Math.clz32(x);
const fail = (what) => { throw new Error(`zstd: ${what}`); };

// n (at most 25) bits of b at bit `bit` after byte `base`; the bits before the stream's start read as zeros
function bitsAt(b, base, bit, n) {
  if (n === 0) return 0;
  if (bit < 0) return bit + n <= 0 ? 0 : bitsAt(b, base, 0, bit + n) << -bit;
  const i = base + (bit >> 3);
  return ((b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> (bit & 7)) & ((1 << n) - 1);
}

// the bits of a stream read backwards: its last byte's highest set bit ends it
function streamBits(b, start, end) {
  if (end <= start || b[end - 1] === 0) fail('a bit stream without an end');
  return (end - start - 1) * 8 + high(b[end - 1]);
}

function fseTable(norm, log) {
  const size = 1 << log, mask = size - 1, step = (size >> 1) + (size >> 3) + 3;
  const symbol = new Uint8Array(size), bits = new Uint8Array(size), next = new Uint16Array(size), count = new Uint16Array(256);
  let top = size, at = 0;
  norm.forEach((n, s) => { if (n === -1) { symbol[--top] = s; count[s] = 1; } });
  norm.forEach((n, s) => {
    if (n <= 0) return;
    count[s] = n;
    for (let i = 0; i < n; i++) {
      symbol[at] = s;
      do at = (at + step) & mask; while (at >= top);
    }
  });
  if (at !== 0) fail('a table that does not add up');
  for (let i = 0; i < size; i++) {
    const c = count[symbol[i]]++;
    bits[i] = log - high(c);
    next[i] = (c << bits[i]) - size;
  }
  return { log, symbol, bits, next };
}

// a table's description at b[at]: { table, at (after it) }
function readFse(b, at, maxLog) {
  const log = (b[at] & 15) + 5;
  if (log > maxLog) fail('a table too large');
  let bit = 4, left = 1 << log;
  const norm = [];
  while (left > 0 && norm.length < 256) {
    const n = high(left + 1) + 1, low = (1 << (n - 1)) - 1, limit = (1 << n) - 1 - (left + 1);
    let v = bitsAt(b, at, bit, n);
    bit += n;
    if ((v & low) < limit) { bit--; v &= low; } else if (v > low) v -= limit;
    const p = v - 1;
    left -= Math.abs(p);
    norm.push(p);
    if (p === 0) {
      for (;;) {
        const r = bitsAt(b, at, bit, 2);
        bit += 2;
        for (let i = 0; i < r; i++) norm.push(0);
        if (r !== 3) break;
      }
    }
  }
  if (left !== 0) fail('a table that does not add up');
  return { table: fseTable(norm, log), at: at + ((bit + 7) >> 3) };
}

const rleTable = (s) => ({ log: 0, symbol: Uint8Array.of(s), bits: Uint8Array.of(0), next: Uint16Array.of(0) });

// a Huffman tree's description: { table: { log, entry (symbol | bits << 8) }, at }
function readHuffman(b, at) {
  const head = b[at++];
  const w = [];
  if (head >= 128) {
    const n = head - 127;
    for (let i = 0; i < n; i++) w.push(i & 1 ? b[at + (i >> 1)] & 15 : b[at + (i >> 1)] >> 4);
    at += (n + 1) >> 1;
  } else {
    const end = at + head;
    const { table: t, at: start } = readFse(b, at, 6);
    let bit = streamBits(b, start, end);
    const read = (n) => { bit -= n; return bitsAt(b, start, bit, n); };
    let s1 = read(t.log), s2 = read(t.log);
    for (;;) {
      w.push(t.symbol[s1]);
      s1 = t.next[s1] + read(t.bits[s1]);
      if (bit < 0) { w.push(t.symbol[s2]); break; }
      w.push(t.symbol[s2]);
      s2 = t.next[s2] + read(t.bits[s2]);
      if (bit < 0) { w.push(t.symbol[s1]); break; }
      if (w.length > 255) fail('too many Huffman weights');
    }
    at = end;
  }
  let sum = 0;
  for (const x of w) sum += x ? 1 << (x - 1) : 0;
  if (!sum) fail('a Huffman tree without weights');
  const log = high(sum) + 1, rest = (1 << log) - sum;
  if (log > 11 || (rest & (rest - 1))) fail('a Huffman tree that does not add up');
  w.push(high(rest) + 1);
  const entry = new Uint16Array(1 << log);
  let e = 0;
  for (let weight = 1; weight <= log; weight++) {
    for (let s = 0; s < w.length; s++) {
      if (w[s] !== weight) continue;
      entry.fill(s | ((log + 1 - weight) << 8), e, e + (1 << (weight - 1)));
      e += 1 << (weight - 1);
    }
  }
  return { table: { log, entry }, at };
}

function huffmanStream(b, start, end, table, out, from, to) {
  const { log, entry } = table;
  let bit = streamBits(b, start, end);
  while (from < to) {
    const e = entry[bitsAt(b, start, bit - log, log)];
    bit -= e >> 8;
    out[from++] = e;
  }
  if (bit !== 0) fail('a literal stream of the wrong length');
}

const PREDEFINED = {
  ll: fseTable([4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1], 6),
  of: fseTable([1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1], 5),
  ml: fseTable([1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
    1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1], 6),
};

// A dictionary: zstd's own (magic, its tables and offsets, then content) or any bytes (content only).
export function readDictionary(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b.length < 8 || v.getUint32(0, true) !== 0xec30a437) return { content: b, huffman: null, ll: null, of: null, ml: null, reps: [1, 4, 8] };
  const h = readHuffman(b, 8);
  const of = readFse(b, h.at, 8), ml = readFse(b, of.at, 9), ll = readFse(b, ml.at, 9);
  const reps = [0, 4, 8].map((i) => v.getUint32(ll.at + i, true));
  return { content: b.subarray(ll.at + 12), huffman: h.table, ll: ll.table, of: of.table, ml: ml.table, reps };
}

// The content (size bytes) of the one zstd frame b, made against dictionary (readDictionary's, or null).
export function unzstd(b, size, dictionary = null) {
  const dict = dictionary ? dictionary.content : new Uint8Array(0);
  let huffman = dictionary?.huffman || null, ll = dictionary?.ll || null, of = dictionary?.of || null, ml = dictionary?.ml || null;
  let [r0, r1, r2] = dictionary ? dictionary.reps : [1, 4, 8];
  if (b.length < 6 || b[0] !== 0x28 || b[1] !== 0xb5 || b[2] !== 0x2f || b[3] !== 0xfd) fail('not a frame');
  const d = b[4], single = (d >> 5) & 1;
  let at = 5 + (single ? 0 : 1) + [0, 1, 2, 4][d & 3] + [single, 2, 4, 8][d >> 6];
  const out = new Uint8Array(size);
  let n = 0;
  for (let last = 0; !last;) {
    if (at + 3 > b.length) fail('a frame cut short');
    const head = b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
    at += 3;
    last = head & 1;
    const type = (head >> 1) & 3, length = head >> 3;
    if (type === 1) {
      if (n + length > size) fail('more content than its size');
      out.fill(b[at++], n, n + length);
      n += length;
      continue;
    }
    if (type === 3 || at + length > b.length) fail('a bad block');
    if (type === 0) {
      out.set(b.subarray(at, at + length), n);
      n += length;
      at += length;
      continue;
    }
    const end = at + length;
    // the literals
    const kind = b[at] & 3, format = (b[at] >> 2) & 3;
    let count, literals;
    if (kind < 2) {
      const bytes = format === 1 ? 2 : format === 3 ? 3 : 1;
      count = (b[at] | (bytes > 1 ? b[at + 1] << 8 : 0) | (bytes > 2 ? b[at + 2] << 16 : 0)) >> (bytes === 1 ? 3 : 4);
      at += bytes;
      if (kind === 0) { literals = b.subarray(at, at + count); at += count; }
      else literals = new Uint8Array(count).fill(b[at++]);
    } else {
      const width = [10, 10, 14, 18][format];
      count = bitsAt(b, at, 4, width);
      const packed = bitsAt(b, at, 4 + width, width);
      at += (4 + 2 * width) >> 3;
      const stop = at + packed;
      if (kind === 2) ({ table: huffman, at } = readHuffman(b, at));
      if (!huffman) fail('no Huffman tree');
      literals = new Uint8Array(count);
      if (format === 0) huffmanStream(b, at, stop, huffman, literals, 0, count);
      else {
        const part = (count + 3) >> 2;
        let s = at + 6;
        for (let i = 0; i < 4; i++) {
          const e = i < 3 ? s + (b[at + 2 * i] | (b[at + 2 * i + 1] << 8)) : stop;
          huffmanStream(b, s, e, huffman, literals, part * i, i < 3 ? part * (i + 1) : count);
          s = e;
        }
      }
      at = stop;
    }
    // the sequences
    let sequences = b[at++];
    if (sequences === 255) { sequences = (b[at] | (b[at + 1] << 8)) + 0x7f00; at += 2; }
    else if (sequences >= 128) sequences = ((sequences - 128) << 8) + b[at++];
    let taken = 0;
    if (sequences) {
      const modes = b[at++];
      const table = (mode, before, predefined, maxLog) => {
        if (mode === 0) return predefined;
        if (mode === 1) return rleTable(b[at++]);
        if (mode === 3) return before || fail('no table to repeat');
        const r = readFse(b, at, maxLog);
        at = r.at;
        return r.table;
      };
      ll = table(modes >> 6, ll, PREDEFINED.ll, 9);
      of = table((modes >> 4) & 3, of, PREDEFINED.of, 8);
      ml = table((modes >> 2) & 3, ml, PREDEFINED.ml, 9);
      let bit = streamBits(b, at, end);
      let sl = bitsAt(b, at, bit -= ll.log, ll.log), so = bitsAt(b, at, bit -= of.log, of.log), sm = bitsAt(b, at, bit -= ml.log, ml.log);
      for (let i = 0; i < sequences; i++) {
        const oc = of.symbol[so], lc = ll.symbol[sl], mc = ml.symbol[sm];
        if (oc > 25) fail('an offset too far');
        const ov = (1 << oc) + bitsAt(b, at, bit -= oc, oc);
        const mlen = ML_BASE[mc] + bitsAt(b, at, bit -= ML_BITS[mc], ML_BITS[mc]);
        const llen = LL_BASE[lc] + bitsAt(b, at, bit -= LL_BITS[lc], LL_BITS[lc]);
        if (i + 1 < sequences) {
          sl = ll.next[sl] + bitsAt(b, at, bit -= ll.bits[sl], ll.bits[sl]);
          sm = ml.next[sm] + bitsAt(b, at, bit -= ml.bits[sm], ml.bits[sm]);
          so = of.next[so] + bitsAt(b, at, bit -= of.bits[so], of.bits[so]);
        }
        let offset;
        if (ov > 3) { offset = ov - 3; r2 = r1; r1 = r0; r0 = offset; }
        else {
          const k = ov - 1 + (llen === 0 ? 1 : 0);
          offset = k === 0 ? r0 : k === 1 ? r1 : k === 2 ? r2 : r0 - 1;
          if (k > 1) r2 = r1;
          if (k > 0) { r1 = r0; r0 = offset; }
        }
        if (n + llen + mlen > size || taken + llen > count) fail('more content than its size');
        for (let j = 0; j < llen; j++) out[n++] = literals[taken++];
        let from = n - offset, m = mlen;
        if (offset < 1 || from < -dict.length) fail('an offset before the start');
        for (; from < 0 && m; m--) out[n++] = dict[dict.length + from++];
        for (; m; m--) out[n++] = out[from++];
      }
      if (bit !== 0) fail('a sequence stream of the wrong length');
    }
    const rest = count - taken;
    if (n + rest > size) fail('more content than its size');
    out.set(literals.subarray(taken), n);
    n += rest;
    at = end;
  }
  if (n !== size) fail(`${n} bytes of ${size}`);
  return out;
}
