// lib/dlc.js on packages and zips of the player's own (local only): what is found, what is refused and why; the SHA-256 of
// each package taken. Tests only; writes nothing.
//   node test/dlc_node.mjs <file>...
import { openAsBlob, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { readDlc, mergeDlc } from '../lib/dlc.js';

const game = JSON.parse(readFileSync(new URL('../game.json', import.meta.url), 'utf8'));
const list = await Promise.all(process.argv.slice(2).map(async (p) => {
  const file = await openAsBlob(p);
  return { path: basename(p), size: file.size, file };
}));
const { packs, problems, ignored } = await readDlc(list, game);
for (const p of mergeDlc([], packs)) {
  const hash = createHash('sha256').update(new Uint8Array(await p.file.arrayBuffer())).digest('hex');
  console.log(`${p.name}: ${p.path}, ${p.size} bytes, known ${p.known}, from ${p.from}, sha256 ${hash}`);
}
for (const p of problems) console.log(`REFUSED ${p.file}: ${p.why}`);
console.log(`${packs.length} packages, ${problems.length} refused, ${ignored} ignored`);
