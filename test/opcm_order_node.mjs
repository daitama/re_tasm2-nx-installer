// renut_nx_ultimate_installer (2026-11-26, the user: "harden any of the optimisations/fixes to avoid regressions"):
// lib/opcm.js encodes a 16-bit PCM sound only when its byte order is clear, and keeps it stored as it is otherwise.
// A tone written little-endian and the same tone byte-swapped are both encoded (each the right way round: the encoder
// is handed samples whose steps are small); silence (no order to tell) is kept as it is.
//   node test/opcm_order_node.mjs
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { makeOpcm } = await import(pathToFileURL(path.join(root, 'lib', 'opcm.js')).href);

function wav(samples, bigEndian) {
  const data = new Uint8Array(samples.length * 2);
  const dv = new DataView(data.buffer);
  samples.forEach((s, i) => dv.setInt16(i * 2, s, !bigEndian));
  const out = new Uint8Array(44 + data.length);
  const v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < 4; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, 'RIFF'); v.setUint32(4, 36 + data.length, true); tag(8, 'WAVE');
  tag(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, 'data'); v.setUint32(40, data.length, true);
  out.set(data, 44);
  return out;
}

// A stand-in encoder: enough empty packets to cover the samples, and a record of the largest step it was handed.
let maxStep = 0;
const encode = async (pcm, channels) => {
  for (let i = 1; i < pcm.length; i++) maxStep = Math.max(maxStep, Math.abs(pcm[i] - pcm[i - 1]));
  const frames = Math.ceil(pcm.length / channels / 960) + 2;
  return { packets: Array.from({ length: frames }, () => new Uint8Array([0xF8, 0xFF, 0xFE])), preSkip: 312 };
};

const n = 48000;
const tone = Array.from({ length: n }, (_, i) => Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 48000)));

for (const big of [false, true]) {
  maxStep = 0;
  const r = await makeOpcm(wav(tone, big), 128000, () => {}, encode);
  assert.ok(r.opcm, `the ${big ? 'byte-swapped' : 'little-endian'} tone is encoded`);
  assert.equal(r.streams, 1);
  // pcmOf may hand float samples (-1..1) or int16; either way the steps of a 440 Hz tone at 8000 are small.
  const limit = maxStep <= 2 ? 0.05 : 600;
  assert.ok(maxStep < limit, `read the right way round (largest step ${maxStep})`);
}

const silent = await makeOpcm(wav(new Array(n).fill(0), false), 128000, () => {}, encode);
assert.equal(silent.opcm, null, 'silence: no order to tell, kept as it is');
assert.match(silent.why, /byte order/);
console.log('opcm byte order: OK');
