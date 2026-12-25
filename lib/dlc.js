// tasm-nx-installer (2026-12-22): the DLC packages among the files the player chose. A package is an Xbox 360 container
// ("LIVE", "PIRS" or "CON "; lib/stfs.js has the layout), as it is or inside a .zip: the zip's entry is inflated here and
// checked (size, CRC-32), since the port reads packages only, not zips. The header says which game and what content it is.
// readDlc(list, game, onFile): list [{ path, size, file (Blob) }]; game: game.json (title_id, dlc_packs [{ name, size }]).
// Returns { packs: [{ id, name, path, size, file, from, known }], problems: [{ file, why }], ignored }.
import { crc32Update } from './zip.js';

const HEADER = 0x1000;
const CONTENT_DLC = 0x00000002;
const CONTENT_UPDATE = 0x000b0000;

const bytesOf = async (blob, from, to) => new Uint8Array(await blob.slice(from, to).arrayBuffer());
const viewOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const baseName = (path) => path.split(/[\\/]/).pop();

// A package's header, or null when these bytes are not one.
export function packageHeader(h) {
  if (h.length < HEADER) return null;
  const magic = String.fromCharCode(h[0], h[1], h[2], h[3]);
  if (magic !== 'LIVE' && magic !== 'PIRS' && magic !== 'CON ') return null;
  const v = viewOf(h);
  let name = '';
  for (let o = 0x411; o < 0x411 + 128; o += 2) {
    const c = v.getUint16(o);
    if (!c) break;
    name += String.fromCharCode(c);
  }
  return {
    contentType: v.getUint32(0x344), titleId: v.getUint32(0x360), name,
    id: Array.from(h.subarray(0x32c, 0x340), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase(),
  };
}

// The files of a zip: [{ name, method, encrypted, crc, packed, size, at }]. Throws with a reason for the player.
export async function zipEntries(blob) {
  const tailAt = Math.max(0, blob.size - 65557);
  const tail = await bytesOf(blob, tailAt, blob.size);
  const t = viewOf(tail);
  let end = tail.length - 22;
  while (end >= 0 && t.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('the zip is incomplete or damaged: download it again');
  const count = t.getUint16(end + 10, true), size = t.getUint32(end + 12, true), at = t.getUint32(end + 16, true);
  if (count === 0xffff || at === 0xffffffff) throw new Error('this zip is too large to read here: extract it and choose the package inside');
  if (at + size > blob.size) throw new Error('the zip is incomplete or damaged: download it again');
  const dir = await bytesOf(blob, at, at + size);
  const d = viewOf(dir);
  const out = [];
  for (let o = 0, i = 0; i < count; i++) {
    if (o + 46 > dir.length || d.getUint32(o, true) !== 0x02014b50) throw new Error('the zip is damaged: download it again');
    const nameLength = d.getUint16(o + 28, true);
    out.push({
      name: new TextDecoder().decode(dir.subarray(o + 46, o + 46 + nameLength)),
      encrypted: (d.getUint16(o + 8, true) & 1) !== 0, method: d.getUint16(o + 10, true), crc: d.getUint32(o + 16, true),
      packed: d.getUint32(o + 20, true), size: d.getUint32(o + 24, true), at: d.getUint32(o + 42, true),
    });
    o += 46 + nameLength + d.getUint16(o + 30, true) + d.getUint16(o + 32, true);
  }
  return out;
}

async function entryStream(blob, e) {
  const local = await bytesOf(blob, e.at, e.at + 30);
  if (local.length < 30 || viewOf(local).getUint32(0, true) !== 0x04034b50) throw new Error('the zip is damaged: download it again');
  const from = e.at + 30 + viewOf(local).getUint16(26, true) + viewOf(local).getUint16(28, true);
  const stored = blob.slice(from, from + e.packed).stream();
  return e.method === 0 ? stored : stored.pipeThrough(new DecompressionStream('deflate-raw'));
}

async function entryStart(blob, e, length) {
  const reader = (await entryStream(blob, e)).getReader();
  const out = new Uint8Array(length);
  let n = 0;
  while (n < length) {
    const { done, value } = await reader.read();
    if (done) break;
    const part = value.subarray(0, length - n);
    out.set(part, n);
    n += part.length;
  }
  reader.cancel().catch(() => {});
  return out.subarray(0, n);
}

async function entryBlob(blob, e) {
  let crc = 0, size = 0;
  const check = new TransformStream({
    transform(chunk, out) { crc = crc32Update(crc, chunk); size += chunk.length; out.enqueue(chunk); },
  });
  const whole = await new Response((await entryStream(blob, e)).pipeThrough(check)).blob();
  if (size !== e.size || (crc >>> 0) !== e.crc) throw new Error('the zip is damaged: download it again');
  return whole;
}

export async function readDlc(list, game, onFile = () => {}) {
  const titleId = parseInt(game.title_id, 16);
  const packs = [], problems = [];
  let ignored = 0;

  // true: a package, taken or refused with a reason
  const take = async (start, path, size, from, getFile) => {
    const h = packageHeader(start);
    if (!h) return false;
    const refuse = (why) => { problems.push({ file: from, why }); return true; };
    if (h.titleId !== titleId) return refuse(`"${h.name}" is for another game`);
    if (h.contentType === CONTENT_UPDATE) return refuse('this is the title update, not DLC: the port already has it built in');
    if (h.contentType !== CONTENT_DLC) return refuse(`"${h.name}" is not DLC`);
    const known = (game.dlc_packs || []).find((k) => k.name === h.name || h.name.startsWith(`${k.name} (`));
    if (known && known.size && size !== known.size) return refuse(`${h.name} is incomplete or changed (${size} bytes, expected ${known.size})`);
    if (packs.some((p) => p.id === h.id)) return true;  // the same package twice
    packs.push({ id: h.id, name: known ? known.name : h.name, path, size, file: await getFile(), from, known: !!known });
    return true;
  };

  for (const f of list) {
    onFile(baseName(f.path));
    try {
      const start = await bytesOf(f.file, 0, HEADER);
      const magic = Array.from(start.subarray(0, 4), (b) => b.toString(16).padStart(2, '0')).join('');
      if (magic === '504b0304') {
        let found = false, locked = false;
        for (const e of await zipEntries(f.file)) {
          if (e.size < HEADER) continue;
          if (e.encrypted) { locked = true; continue; }
          if (e.method !== 0 && e.method !== 8) {
            // another zip method: only a file named like a package is worth a word
            if (/^[0-9A-F]{40,42}$/i.test(baseName(e.name))) throw new Error('this zip uses a compression the page cannot read: extract it first');
            continue;
          }
          const inside = await entryStart(f.file, e, HEADER);
          if (await take(inside, baseName(e.name), e.size, baseName(f.path), () => entryBlob(f.file, e))) found = true;
        }
        if (!found) problems.push({ file: baseName(f.path), why: locked ? 'the zip has a password: extract it first' : 'no Xbox 360 package in this zip' });
      } else if (magic === '52617221' || magic === '377abcaf') {
        problems.push({ file: baseName(f.path), why: 'extract this archive first: only .zip is read here' });
      } else if (!await take(start, f.path, f.size, baseName(f.path), async () => f.file)) {
        ignored++;
      }
    } catch (error) {
      problems.push({ file: baseName(f.path), why: error instanceof TypeError ? 'the zip is damaged: download it again' : error.message });
    }
  }
  return { packs, problems, ignored };
}

// The packages chosen so far with the new ones added: each once, and no two under one name in dlc/.
export function mergeDlc(have, more) {
  const out = [...have];
  for (const p of more) {
    if (out.some((x) => x.id === p.id)) continue;
    const taken = out.some((x) => x.path.toLowerCase() === p.path.toLowerCase());
    out.push(taken ? { ...p, path: `${p.id}/${baseName(p.path)}` } : p);
  }
  return out;
}
