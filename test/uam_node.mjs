// The page's uam (wasm/uam.mjs) against the PC tool built from the same base tree: every shader must compile to the same
// DKSH bytes (wasm/src/uam/uam_wasm.cpp: "the same source and the same codegen flags as the console's and the PC tool's").
//
//   node test/uam_node.mjs <uam.exe> [--wasm <uam.mjs>] [shader.vert|shader.frag|ps_*.glsl|vs_*.glsl ...]
//
// With no files: built-in shaders, among them the base's port 521 chains (tools/tests/uam_chained_mul_test.py: a multiply
// by a power of two folded into a neighbouring multiply's post-factor, twice), so a wasm/uam built before uam patch 9 shows
// up here as different bytes from a patched PC tool. The PC tool: the base's tools/deko3d_build_tools.sh (its uam steps).
// Exit 0: every shader the same bytes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadUam } from '../lib/uam.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const pcUam = args.shift();
if (!pcUam) {
  console.error('usage: node test/uam_node.mjs <uam.exe> [--wasm <uam.mjs>] [shader.vert|shader.frag ...]');
  process.exit(2);
}
let wasmPath = path.join(root, 'wasm', 'uam.mjs');
const files = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--wasm') wasmPath = path.resolve(args[++i]);
  else files.push(args[i]);
}

const FRAG_HEAD = `#version 460
layout(binding = 0) uniform sampler2D t;
layout(location = 0) in vec2 uv;
layout(location = 1) in float w;
layout(location = 0) out vec4 o;
void main()
{
`;
const BUILT_IN = [
  ['chain.frag', FRAG_HEAD + '    vec4 s = texture(t, uv) * 0.25;\n    vec3 r = s.rgb * w;\n    o = vec4(r, w) * 0.25;\n}\n'],
  ['chain_up.frag', FRAG_HEAD + '    vec4 s = texture(t, uv) * 4.0;\n    vec3 r = s.rgb * w;\n    o = vec4(r * 2.0, 1.0);\n}\n'],
  ['single.frag', FRAG_HEAD + '    vec4 s = texture(t, uv);\n    o = vec4(s.rgb * w * 0.5, w);\n}\n'],
  ['far.frag', FRAG_HEAD + '    vec4 s = texture(t, uv) * 8.0;\n    vec3 r = s.rgb * w;\n    o = vec4(r * 8.0, 0.0);\n}\n'],
  ['plain.vert', `#version 460
layout(location = 0) in vec4 pos;
layout(location = 1) in vec2 uv_in;
layout(location = 0) out vec2 uv;
layout(std140, binding = 0) uniform Block { mat4 mvp; vec4 scale; };
void main()
{
    uv = uv_in * scale.xy;
    gl_Position = mvp * pos;
}
`],
];

const shaders = files.length
  ? files.map((f) => [path.basename(f), fs.readFileSync(f, 'utf8')])
  : BUILT_IN;

const { default: createUamModule } = await import(pathToFileURL(wasmPath).href);
const uam = await loadUam(createUamModule, { print: () => {}, printErr: () => {} });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uam_node_'));
let failures = 0;
try {
  for (const [name, text] of shaders) {
    const frag = name.endsWith('.frag') || name.startsWith('ps_');  // the page's own names: ps_<hash>.glsl, vs_<hash>.glsl
    const src = path.join(tmp, name);
    const out = path.join(tmp, name + '.dksh');
    fs.writeFileSync(src, text);
    let pc;
    try {
      execFileSync(pcUam, ['-s', frag ? 'frag' : 'vert', '-o', out, src], { stdio: 'pipe' });
      pc = fs.readFileSync(out);
    } catch (e) {
      console.log(`FAIL ${name}: the PC uam failed: ${String(e.stderr || e.message).trim().slice(0, 300)}`);
      failures++;
      continue;
    }
    const r = uam.compile(frag ? 4 : 0, text);
    if (r.error !== undefined) {
      console.log(`FAIL ${name}: the wasm uam failed: ${r.error.slice(0, 300)}`);
      failures++;
      continue;
    }
    const same = r.dksh.length === pc.length && Buffer.compare(Buffer.from(r.dksh), pc) === 0;
    let first = -1;
    if (!same)
      for (let i = 0; i < Math.min(r.dksh.length, pc.length); i++)
        if (r.dksh[i] !== pc[i]) { first = i; break; }
    console.log(`${same ? 'ok  ' : 'FAIL'} ${name}: wasm ${r.dksh.length} bytes, PC ${pc.length} bytes` +
                (same ? ', the same' : `, differ${first >= 0 ? ' from byte ' + first : ' in length'}`));
    failures += !same;
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
if (failures) process.exit(1);
console.log(`uam_node: ${shaders.length} shaders, the same bytes from both`);
