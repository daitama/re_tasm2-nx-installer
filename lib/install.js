// renut_nx_ultimate_installer: the whole package, from the player's game to the zip, for any port of the ultimate base.
// The page's worker (worker.js) and the Node test (test/full_node.mjs) both run this, so what the test checks is what
// the page does. What is the game's own comes from game.json (the port's settings for this page) and the build's entry
// in release/manifest.json (tools/make_release.py):
//   1. the build: default.xex's SHA-256 names it; the NRO and the release files are checked by theirs;
//   2. the shaders (game.json "shaders"): the containers (lib/sources.js), Renut's translator (wasm/renut_hlsl), the
//      GLSL chain on worker threads (lib/chain.js: early alpha, DXC, SPIRV-Cross and the base's own passes in Pyodide)
//      -> deko3d_glsl.bin (version 2, lib/package.js: the GLSL and the shader table, so the NRO carries no game shader);
//      with compile, every variant of release/variants.txt compiled by uam (wasm/uam) -> deko3d_shaders.bin, the
//      console's DKSH cache, and pipeline_list.bin from the release (without the cache the list would make the console
//      compile everything at start);
//   3. the zip: the NRO, the release files, the shader files, the game's files under game_root/ (those game.json "lz4"
//      names packed as NAME.lz4b, LZ4 HC in 256 KB blocks, which the base's SDK reads as NAME: lib/lz4b.js) and the DLC
//      packages under dlc/, streamed to `sink` as it is written (its size is known only at the end);
//   4. (blur-nx, 2026-11-18) the title update, when the build names one (its "update", lib/update.js): its default.xexp
//      to game_root/, its other files to update/;
//   5. (2026-11-23, the user: "re-encoding katamari's audio and video (ZXC compress the video) and L4Z/ZXC compressing
//      the other files") the smaller game files of the base's port 259 (lib/media.js): game.json "movies" as H.265,
//      "audio" as Opus (NAME.xmop), each when the page's option is on and the browser has the encoder; every other file
//      by game.json's lists (lib/lz4b.js codecFor: "asis", "lz4_small", "zxc", "lz4", "min_pack_size").
import { compileVariants, makeGlsl, packageShaders, variantJobs } from './build.js';
import { checkGameFiles, describeProblems, optionalPaths } from './game_check.js';
import { codecFor, pack, SUFFIX } from './lz4b.js';
import { KEPT, mediaSetup, reencodeInto } from './media.js';
import { lsfgZipPath } from './lsfg_path.js';
import { nroShaders } from './nro.js';
import { gameContainers, sha256 } from './sources.js';
import { checkUpdate, updatePlacement } from './update.js';
import { parseVariants } from './variants.js';
import { heldSizeOf, standIn, VfsIndex } from './vfs_index.js';
import { ZipWriter } from './zip.js';
import { DKSH_DICT_SIZE, DKSH_LEVEL, GLSL_DICT_SIZE, dictOf, sampleDict, spread, zstdPacker } from './zstd.js';

// The game.json patterns: case-insensitive regular expressions on a file's path in the game folder.
const patterns = (list) => (list || []).map((p) => new RegExp(`^(?:${p})$`, 'i'));
const matches = (res, path) => res.some((re) => re.test(path));

async function* chunks(file, size = 8 << 20) {
  for (let at = 0; at < file.size; at += size) yield await file.read(at, Math.min(size, file.size - at));
}

// The build of release/manifest.json this default.xex is, or throws. 2026-11-18: also throws when the copy is not
// whole (the build's "game_files", lib/game_check.js), as the page refuses it when it is chosen (app.js); game:
// game.json, for the files that may be absent (without it, only the disc's own extras may).
export async function findBuild(manifest, files, game = {}) {
  const xex = files.find((f) => f.path.toLowerCase() === 'default.xex');
  if (!xex) throw new Error('no default.xex in the folder: choose the folder the game was extracted to, or the disc image');
  const bytes = await xex.read(0, xex.size);
  const hash = await sha256(bytes);
  const build = manifest.builds.find((b) => b.xex_sha256 === hash);
  if (!build) throw new Error(`this default.xex is not one this release supports (SHA-256 ${hash})`);
  const problems = describeProblems(checkGameFiles(files, build.game_files, optionalPaths(game)));
  if (problems) throw new Error(problems);
  return { build, xex: bytes };
}

// game: game.json; manifest: release/manifest.json; files, dlc, update: [{ path, size, read(offset, length) }];
// fetchRelease(name, sha256) -> bytes (checked); sink: { write(bytes), close() }; compile: make the DKSH cache;
// tools: { translator, lzx, xexp (Emscripten modules; xexp when the build has a title update), cores, glslThreads, startGlsl(n), startUam(n), startPack(n) }, each
// start returning { run, version?, stop() } over n workers (lib/pool.js): glsl run(name, hlsl) -> UTF-8 GLSL,
// uam run(stage, text) -> { dksh } | { error }, pack run(bytes, codec) -> bytes (pack_worker.js: LZ4 or ZXC, lib/lz4b.js);
// for the re-encodes (lib/media.js) loadWmv3(), loadXma() (the WebAssembly modules) and, in the Node tests, encodeOpus.
// options: { movies, audio, leave_out } (the page's ticks; all on by default).
// lsfg (2026-12-11, pgr4-nx hand-off 6): [{ path: 'lsfg/Cache/<Mode>/<name>', data }], LSFG's shader cache made on the
// page from the player's Lossless.dll (lib/lsfg.js), written to the port's own folder (lsfgZipPath); empty: none.
// events: { log(text), progress(fraction, detail), start(estimate of the zip's size) }. Returns what it did.
// tasm-nx-installer (2026-12-21; the user: "perkiraan waktu serta progress bar yang detail"): detail is
// { stage, done, total, steps } (steps: each stage's [from, to] share of the bar, in order), for the page's ETA.
export async function buildPackage({ game, manifest, files, dlc = [], update = [], fetchRelease, tools, sink, compile = true,
                                     options = {}, events, lsfg = [] }) {
  const { log = () => {}, progress = () => {}, start = () => {} } = events || {};
  const began = performance.now();
  const seconds = () => Math.round((performance.now() - began) / 1000);
  const root = `switch/${game.package}`;
  const report = {};
  const running = [];
  const stopAll = () => { for (const r of running.splice(0)) r.stop(); };
  try {
    // tasm-nx-installer (2026-12-22, the user: "rilis nro dengan shader built in saja", its cache by this page): game.json
    // "shaders_from_nro": the release NRO carries every shader's GLSL (lib/nro.js), so none is made from the game (the
    // 49 of the build's 60 minutes) and no deko3d_glsl.bin is written; the game's files are only needed for the zip that
    // holds them, and without them the folder's index is made from the manifest's list of the disc's files.
    const withGame = game.game_files !== false || !!options.game_files;
    const fromNro = !!game.shaders_from_nro;
    const { build, xex } = fromNro && !withGame ? { build: manifest.builds[0] } : await findBuild(manifest, files, game);
    if (fromNro && !withGame) {
      files = Object.entries(build.game_files || {}).map(([path, size]) => ({ path, size }));
    }
    const updateProblem = await checkUpdate(build, update, game.update?.title);
    if (updateProblem) throw new Error(updateProblem);
    const updateFiles = updatePlacement(build, update);
    const shaders = game.shaders && build.shaders;
    if (!shaders) compile = false;
    // tasm-nx-installer (2026-12-21; the user: "NRO + cache, tanpa data game"): game.json "game_files": false leaves the
    // game's files (and the DLC packages) out of the zip unless the page's box asks for them (options.game_files); the
    // player copies them to game_root/ (and dlc/) as they are. The folder's index is still made from their sizes: the
    // console checks it against the card and scans the folder when anything differs.
    // the shares of the bar, by time (tasm-nx-installer 2026-12-21, measured on 13,183 shaders in Node and Chrome: GLSL
    // ~49 min, variants ~11 min, a zip without the game's files under a minute): the page's time left counts on them
    const zipShare = withGame ? 0.1 : 0.02;
    const steps = shaders && fromNro ? (compile ? { uam: [0, 1 - zipShare], zip: [1 - zipShare, 1] } : { zip: [0, 1] })
      : shaders ? (compile ? { glsl: [0, 0.82 * (1 - zipShare)], uam: [0.82 * (1 - zipShare), 1 - zipShare], zip: [1 - zipShare, 1] }
                                     : { glsl: [0, 1 - zipShare], zip: [1 - zipShare, 1] })
      : { zip: [0, 1] };
    const step = (s) => (f, done, total) => progress(steps[s][0] + (steps[s][1] - steps[s][0]) * f,
                                                     { stage: s, done, total, steps });
    progress(0, { stage: 'prepare', steps });

    log('Downloading the program and its files...');
    const nro = await fetchRelease(build.nro, build.nro_sha256);
    const extras = [];
    for (const f of build.files || []) {
      if (f.with_cache && !compile) continue;  // pipeline_list.bin: only with deko3d_shaders.bin (see above)
      extras.push({ ...f, bytes: await fetchRelease(f.source, f.sha256) });
    }
    const made = [];  // [path, bytes] of the shader files
    if (shaders) {
      let list;
      if (fromNro) {
        log('Reading the shaders built into the NRO...');
        list = [...nroShaders(nro)].map(([name, glsl]) => ({ name, glsl }));
        if (build.nro_shaders && list.length !== build.nro_shaders) {
          throw new Error(`the NRO has ${list.length} shaders, not the release's ${build.nro_shaders}`);
        }
        log(`${list.length} shaders read.`);
      } else {
      const shaderCommon = await fetchRelease('shader_common.h', manifest.shader_common_sha256);
      // a port of a title update's code: its shaders in the patched image (lib/xexp.js)
      const xexpFile = updateFiles.find((u) => u.to === 'game_root/default.xexp')?.file;
      const patch = xexpFile ? { xexp: await xexpFile.read(0, xexpFile.size), mod: tools.xexp } : null;
      if (patch && !patch.mod) throw new Error('this release needs wasm/xexp (for the title update patch)');
      const containers = await gameContainers(files, xex, shaders, tools.lzx, log, patch);
      log(`Making the GLSL of ${containers.length} shaders on ${tools.glslThreads} threads...`);
      const glsl = await tools.startGlsl(tools.glslThreads);
      running.push(glsl);
      const errors = [];
      const madeGlsl = await makeGlsl(containers, tools.translator, glsl.run, shaderCommon, log, step('glsl'),
                                      (e) => errors.push(e));
      list = madeGlsl.shaders;
      const { failed } = madeGlsl;
      glsl.stop();
      if (failed) throw new Error(`${failed} shaders could not be made: ${errors.slice(0, 3).join('; ')}`);
      // ssasr-nx-installer (2026-11-28): with the release's dictionary (build.glsl_dict_sha256), each shader compressed
      // against it (lib/zstd.js): about a tenth of the size, and the NRO holds the whole package in memory.
      let packer = null;
      if (build.glsl_dict_sha256) {
        if (!tools.loadZstd) throw new Error('this release needs wasm/zstd (the shaders\' dictionary)');
        packer = zstdPacker(await tools.loadZstd(), await fetchRelease('deko3d_glsl.dict', build.glsl_dict_sha256));
      } else if (game.compress_shaders) {  // tasm-nx-installer (2026-12-22): from the player's own (lib/zstd.js)
        const dict = dictOf(list.map((s) => s.glsl), GLSL_DICT_SIZE);
        if (dict) {
          log('Compressing the shaders...');
          packer = zstdPacker(await tools.loadZstd(), dict);
        }
      }
      const glslPackage = packageShaders(list, packer);
      if (packer) log(`The shaders compressed: ${(glslPackage.length / 1048576).toFixed(0)} MB on the SD card.`);
      made.push(['deko3d_glsl.bin', glslPackage]);
      report.glslSha256 = await sha256(glslPackage);
      }
      report.shaders = list.length;
      report.glsl = list;  // [{ name, glsl (UTF-8), numbers }]: for the tests' comparisons
      if (compile) {
        // every variant the game uses, and the NRO's own shaders' (the ones the game makes at runtime)
        // (a release without a pipeline list has no variants.txt: each shader is compiled as it is)
        const variants = build.variants_sha256
          ? parseVariants(new TextDecoder().decode(await fetchRelease('variants.txt', build.variants_sha256))) : [];
        // ssasr-nx-installer (2026-12-02; the user: "installer we will give option for 95% coverage or 99% coverage"):
        // build.coverage's levels (tools/make_release.py --coverage): variants.txt is the first's, each further level's
        // file only adds to it; options.coverage is the player's choice (the first when none)
        const levels = build.coverage || [];
        const level = Math.max(0, levels.findIndex((c) => c.name === options.coverage));
        for (const c of levels.slice(1, level + 1)) {
          for (const v of parseVariants(new TextDecoder().decode(await fetchRelease(c.file, c.sha256)))) variants.push(v);
        }
        if (levels.length) log(`Shader coverage: ${levels[level].name} % of the game's variants (${levels[level].total} variants).`);
        report.coverage = levels.length ? levels[level].name : null;
        report.coverageLevel = level;
        const glslOf = new Map(list.map((s) => [s.name, s.glsl]));
        if (!fromNro) for (const [stem, text] of nroShaders(nro)) if (!glslOf.has(stem)) glslOf.set(stem, text);
        const { jobs } = variantJobs(variants, glslOf);
        log(`Compiling ${jobs.length} shader variants for the Switch on ${tools.cores} threads...`);
        const uam = await tools.startUam(tools.cores);
        running.push(uam);
        // ssasr-nx-installer (2026-12-02; the user: "Add dictionary-compressed shader caches"): with the release's
        // variants dictionary (build.dksh_dict_sha256), each variant compressed as it is compiled: about a sixth of
        // the SD card's room (the NRO unpacks one when its pipeline is built)
        let dkshDict = null;
        if (build.dksh_dict_sha256) {
          dkshDict = await fetchRelease('deko3d_shaders.dict', build.dksh_dict_sha256);
          await uam.run.setPack(dkshDict, build.dksh_level || 19);
        } else if (game.compress_shaders) {
          // tasm-nx-installer (2026-12-22): a few variants compiled first, evenly spread over all: the dictionary the
          // whole cache is compressed against (lib/zstd.js; those are compiled again in their turn, about 1 % of them)
          const DKSH_MEAN = 8800;  // bytes, this game's
          log('Compiling a sample of the variants, to compress the rest against...');
          const sample = await Promise.all(spread(jobs.length, 1.3 * DKSH_DICT_SIZE / DKSH_MEAN)
            .map((i) => uam.run(jobs[i].stage, jobs[i].text)));
          dkshDict = sampleDict(sample.filter((r) => r.dksh).map((r) => r.dksh), DKSH_DICT_SIZE);
          if (dkshDict) await uam.run.setPack(dkshDict, DKSH_LEVEL);
        }
        const compiled = await compileVariants(jobs, uam.run, tools.cores * 2, step('uam'), dkshDict);
        if (dkshDict) log(`The shader variants compressed: ${(compiled.cache.length / 1048576).toFixed(0)} MB on the SD card.`);
        uam.stop();
        if (compiled.failures.length) {
          throw new Error(`${compiled.failures.length} shader variants did not compile: ${compiled.failures[0].error.slice(0, 200)}`);
        }
        made.push(['deko3d_shaders.bin', compiled.cache]);
        report.variants = jobs.length;
        report.cacheSha256 = await sha256(compiled.cache);
      }
      // (the reference cache of a further coverage level is that level's: build.coverage[i].deko3d_shaders_sha256)
      const referenceCache = report.coverageLevel ? build.coverage[report.coverageLevel].deko3d_shaders_sha256
                                                  : build.deko3d_shaders_sha256;
      const reference = (fromNro || build.deko3d_glsl_sha256 === report.glslSha256) &&
                        (!compile || referenceCache === report.cacheSha256);
      log(`Shaders done in ${seconds()} s: ${report.shaders} shaders` + (compile ? `, ${report.variants} variants` : ', left for the Switch to compile') +
          ((fromNro ? referenceCache : build.deko3d_glsl_sha256) ? (reference ? ', the same as the release\'s reference build' : ' (not the reference build\'s)') : ''));
    }

    // the zip
    // ilomilo-nx (2026-11-26, the user: "give an option to exclude the trial video as it doesn't show up in the full
    // game"): game.json "leave_out" { match, text } adds its pattern to "skip" while the page's box is ticked (the default).
    const leaveOut = !!game.leave_out && options.leave_out !== false;
    const skip = patterns([...(game.skip || []), ...(leaveOut ? [game.leave_out.match] : [])]);
    // ssasr-nx-installer (2026-11-30): a file the title update puts in game_root (its default.xexp) is the update's
    // only; a game folder with a copy of it beside default.xex no longer writes the same name twice into the zip
    const fromUpdate = new Set(updateFiles.filter((u) => u.to.startsWith('game_root/'))
      .map((u) => u.to.slice('game_root/'.length).toLowerCase()));
    const game_ = files.filter((f) => !matches(skip, f.path) && !fromUpdate.has(f.path.replace(/\\/g, '/').toLowerCase()));
    if (leaveOut) {
      const left = files.filter((f) => matches(patterns([game.leave_out.match]), f.path));
      if (left.length) log(`Left out (unused by this port): ${left.map((f) => f.path).join(', ')} ` +
                           `(${(left.reduce((n, f) => n + f.size, 0) / 1048576).toFixed(1)} MB).`);
    }
    const media = await mediaSetup(game, options, tools, log);
    const codecOf = (f) => codecFor(f.path, game, f.size);
    // 2026-11-25 (pacman-nx's finding; the user: "Yes fix"): a file that is already a stand-in (NAME.lz4b, NAME.xmop...:
    // a game folder this page made before, given back as the game's source) is copied as it is. Packed or re-encoded
    // again it would hide NAME behind a second layer (NAME.lz4b.lz4b), and indexed as a plain file the console would
    // find NAME.lz4b, not NAME.
    const already = (f) => standIn(f.path.slice(f.path.lastIndexOf('/') + 1)) !== null;
    const kindOf = (f) => (already(f) ? null : media.kind(f.path) || codecOf(f));
    let packPool = null;
    if (game_.some(kindOf)) {
      packPool = await tools.startPack(tools.cores);
      running.push(packPool);
      const v = (n) => `${Math.floor(n / 10000)}.${Math.floor(n / 100) % 100}.${n % 100}`;
      log(`LZ4 ${v(packPool.version)}` + (packPool.zxcVersion ? ` and ZXC ${v(packPool.zxcVersion)}` : '') +
          ` on ${tools.cores} threads for ${game_.filter(kindOf).length} files.`);
    }
    const compress = packPool ? packPool.run : null;
    const audioFiles = game.audio
      ? game_.map((f) => f.path).filter((p) => new RegExp(`^(?:${game.audio.match})$`, 'i').test(p)).sort() : [];
    const totalIn = nro.length + extras.reduce((n, f) => n + f.bytes.length, 0) + made.reduce((n, [, b]) => n + b.length, 0) +
                    // tasm-nx-installer (2026-12-21): without the game's files (game.json "game_files": false) neither they
                    // nor the DLC are in the zip: the estimate and the zip's progress counted 7.9 GB never written
                    (withGame ? game_.reduce((n, f) => n + f.size, 0) + dlc.reduce((n, f) => n + f.size, 0) : 0) +
                    updateFiles.reduce((n, u) => n + u.file.size, 0);
    let doneIn = 0;
    const zipStep = step('zip');
    const counted = (n) => { doneIn += n; zipStep(doneIn / totalIn, doneIn, totalIn); };
    // a guess at the zip's size (it is known only at the end): each re-encode's or codec's share (lib/media.js KEPT)
    start(totalIn - (withGame ? game_.reduce((n, f) => n + (kindOf(f) ? f.size * (1 - KEPT[kindOf(f)]) : 0), 0) : 0));
    const zip = new ZipWriter(sink);
    await zip.addBytes(`${root}/${game.nro}`, nro); counted(nro.length);
    for (const f of extras) { await zip.addBytes(`${root}/${f.path}`, f.bytes); counted(f.bytes.length); }
    for (const f of lsfg) await zip.addBytes(lsfgZipPath(game, f.path), f.data);
    if (lsfg.length) log(`LSFG: ${lsfg.length} files added in ${root}/lsfg/.`);
    for (const [name, bytes] of made) { await zip.addBytes(`${root}/${name}`, bytes); counted(bytes.length); }
    let packedIn = 0, packedOut = 0;
    const index = new VfsIndex();  // game_root's VFS index (lib/vfs_index.js), as the zip writes it
    // ilomilo-nx-installer: opcm, the PCM bank as Opus (lib/opcm.js)
    const re = { hevc: { in: 0, out: 0, files: 0 }, xmop: { in: 0, out: 0, files: 0, sounds: 0 }, opcm: { in: 0, out: 0, files: 0 } };
    const keptWhy = new Map();
    let asIs = 0;
    const unsized = [];  // stand-ins whose header does not give the size they stand for: no index then
    for (const f of game_) {
      if (!withGame) {
        index.add(f.path, f.size);
        counted(f.size);
        continue;
      }
      if (already(f)) {
        await zip.addFile(`${root}/game_root/${f.path}`, f.size, chunks(f), (c) => counted(c.length));
        const held = await heldSizeOf(f);
        if (held === null) unsized.push(f.path); else index.add(f.path, f.size, held);
        asIs++;
        continue;
      }
      const kind = media.kind(f.path);
      if (kind) {
        const t0 = performance.now();
        const big = f.size > (8 << 20);
        if (big || kind === 'hevc') {
          log(`Re-encoding ${f.path} (${(f.size / 1048576).toFixed(0)} MB) to ${kind === 'hevc' ? 'H.265' : 'Opus'}...`);
        }
        let r;
        try {
          r = await reencodeInto(zip, `${root}/game_root`, f, kind, { game, setup: media, compress, cores: tools.cores,
                                                                       audioFiles, tools });
        } catch (e) {
          r = { why: e.message || String(e) };
        }
        if (r.name) {
          index.add(r.name, r.size, r.held);
          counted(f.size);
          re[kind].in += f.size;
          re[kind].out += r.size;
          re[kind].files++;
          if (kind === 'xmop') re.xmop.sounds += r.made;
          if (big || kind === 'hevc') {
            log(`  ${r.name}: ${(r.size / 1048576).toFixed(1)} MB (${(r.size / f.size * 100).toFixed(1)} %), ` +
                `${((performance.now() - t0) / 1000).toFixed(0)} s`);
          }
          continue;
        }
        const why = `${kind === 'hevc' ? 'movies' : 'sound files'} kept as they are: ${r.why}`;
        keptWhy.set(why, (keptWhy.get(why) || 0) + 1);
        if (kind === 'hevc') log(`  ${f.path} is kept as it is: ${r.why}`);
      }
      const codec = codecOf(f);
      if (codec) {
        const t0 = performance.now();
        const named = f.size > 50 * 1048576;
        if (named) log(`Packing ${f.path} (${(f.size / 1048576).toFixed(0)} MB, ${codec === 'zxc' ? 'ZXC' : 'LZ4'})...`);
        const size = await zip.addStream(`${root}/game_root/${f.path}${SUFFIX}`,
                                         pack(f, compress, { codec, inFlight: tools.cores * 4, onRaw: counted }));
        index.add(`${f.path}${SUFFIX}`, size, f.size);
        packedIn += f.size;
        packedOut += size;
        if (named) {
          const s = (performance.now() - t0) / 1000;
          log(`  ${f.path}${SUFFIX}: ${(size / 1048576).toFixed(0)} MB (${(size / f.size * 100).toFixed(1)} %), ${s.toFixed(0)} s`);
        }
      } else {
        await zip.addFile(`${root}/game_root/${f.path}`, f.size, chunks(f), (c) => counted(c.length));
        index.add(f.path, f.size);
      }
    }
    // 2026-11-24 (the user: "why can't the installer build the folder scan index itself"): game_root's VFS index, so the
    // first start skips the full scan (the console checks it against the card and scans if anything differs). game.json
    // "vfs_index": false leaves it out (a port whose NRO is older than the base's port 264 cannot read it anyway).
    if (asIs) log(`${asIs} files of the game folder were already packed or re-encoded (a folder this page made before): copied as they are.`);
    if (game.vfs_index !== false && unsized.length) {
      log(`The game folder's index is left out: ${unsized.length} already-made file${unsized.length > 1 ? 's' : ''} ` +
          `(${unsized[0]}${unsized.length > 1 ? ', ...' : ''}) do${unsized.length > 1 ? '' : 'es'} not give the size ` +
          'they stand for in their headers, so the first start scans the folder instead.');
    } else if (game.vfs_index !== false) {
      // ssasr-nx-installer (2026-11-30): the title update's files in game_root (its default.xexp) too: written there
      // below, and an index without them differs from the card, so the console scanned at every first start
      for (const u of updateFiles) {
        if (u.to.startsWith('game_root/')) index.add(u.to.slice('game_root/'.length), u.file.size);
      }
      const bytes = index.bytes(`/switch/${game.package}/game_root`);
      await zip.addBytes(`${root}/cache/vfs_index_game_root.bin`, bytes);
      report.vfsIndexBytes = bytes.length;
      log(`The game folder's index: ${(bytes.length / 1024).toFixed(0)} KB (the first start skips the folder scan).`);
    }
    for (const [why, n] of keptWhy) log(`${n} ${why}`);
    for (const u of updateFiles) await zip.addFile(`${root}/${u.to}`, u.file.size, chunks(u.file), (c) => counted(c.length));
    if (updateFiles.length) log(`${game.update?.title || 'The title update'}: ${updateFiles.length} files.`);
    if (!withGame) log(`Your game's ${game_.length} files are not in the zip: copy them to switch/${game.package}/game_root/ as they are.`);
    if (withGame) for (const f of dlc) await zip.addFile(`${root}/dlc/${f.path}`, f.size, chunks(f), (c) => counted(c.length));
    report.size = await zip.finish();
    stopAll();
    if (packedIn) {
      log(`Packed ${(packedIn / 1048576).toFixed(0)} MB to ${(packedOut / 1048576).toFixed(0)} MB: ` +
          `${((packedIn - packedOut) / 1048576).toFixed(0)} MB smaller on the SD card.`);
    }
    if (re.hevc.files) {
      log(`The movies as H.265: ${re.hevc.files} files, ${(re.hevc.in / 1048576).toFixed(0)} MB to ` +
          `${(re.hevc.out / 1048576).toFixed(0)} MB.`);
    }
    if (re.xmop.files) {
      log(`The sounds as Opus: ${re.xmop.files} files (${re.xmop.sounds} sounds), ${(re.xmop.in / 1048576).toFixed(0)} MB to ` +
          `${(re.xmop.out / 1048576).toFixed(0)} MB.`);
    }
    if (re.opcm.files) {
      log(`The PCM sounds as Opus: ${re.opcm.files} files, ${(re.opcm.in / 1048576).toFixed(0)} MB to ` +
          `${(re.opcm.out / 1048576).toFixed(0)} MB.`);
    }
    Object.assign(report, { build: build.edition, packedIn, packedOut, reencoded: re, seconds: seconds() });
    return report;
  } catch (error) {
    stopAll();
    throw error;
  }
}
