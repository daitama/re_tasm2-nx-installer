// renut_nx_ultimate_installer: the page. The player chooses their disc image (lib/xiso.js) or the folder the game was
// extracted to, and the DLC packages if the port takes them; worker.js makes the Switch package from them (the shaders,
// the LZ4-packed files: lib/install.js) and sw.js serves it as a download. Everything game-specific comes from
// game.json and release/manifest.json.
// From rr6-nx-installer's and kameo-nx-installer's app.js (bejeweled3-nx-installer's, ChanseyIsTheBest;
// nfsmw-nx-installer's download flow, StevensND; GPL-3.0).
import { listXiso } from './lib/xiso.js';
import { checkGameFiles, describeProblems, optionalPaths } from './lib/game_check.js';
import { checkUpdate, updateFromPackage } from './lib/update.js';
import { lsfgZipPath } from './lib/lsfg_path.js';
import { ZipWriter } from './lib/zip.js';
import { prepareLsfg } from './lib/lsfg.js';  // 2026-12-11 (pgr4-nx hand-off 6): LSFG's shaders
import { makeClock, timeLeft } from './lib/eta.js';
import { readDlc, mergeDlc } from './lib/dlc.js';

const $ = (id) => document.getElementById(id);
const folderInput = $('folder'), isoInput = $('iso'), chosen = $('chosen'), detected = $('detected');
const dlcInput = $('dlc'), dlcFolderInput = $('dlc-folder'), dlcChosen = $('dlc-chosen'), dlcDetected = $('dlc-detected');
const updateInput = $('update'), updateFolderInput = $('update-folder'), updateChosen = $('update-chosen');
const updateDetected = $('update-detected');
const create = $('create'), compileBox = $('compile'), bar = $('bar'), logBox = $('log');
// no-cache (blur-nx-installer, 2026-11-19): the browser asks the server whether its copy is current, so a copy it
// cached (GitHub Pages allows 10 minutes) never meets a newer release
const manifest = fetch('./release/manifest.json', { cache: 'no-cache' }).then((r) => r.json());
const game = fetch('./game.json', { cache: 'no-cache' }).then((r) => r.json());
let entries = null;
let dlc = [];  // lib/dlc.js: [{ id, name, path (under dlc/), size, file, known }]
let dlcBusy = false;  // packages being read (out of a zip)
let update = null;  // blur-nx (2026-11-18): the title update when game.json names one: [{ path (in the update), size, file }]
let busy = false;
// 2026-12-11 (pgr4-nx hand-off 6): LSFG's shader cache, made from the player's Lossless.dll: [{ path, data }] or null;
// lsfgBusy while it is being made
let lsfgFiles = null;
// tasm-nx-installer (2026-12-21): the NRO the player chose (game.json "nro_from_player"), checked against the manifest
let nroFile = null;
let needsNro = false;
// tasm-nx-installer (2026-12-22, the user: the NRO taken from the port's release, no upload by the player): its size when
// the published site has it (game.json "nro_url", put there by .github/workflows/pages.yml), else 0: the player chooses it
let nroOnSite = 0;
// tasm-nx-installer (2026-12-22): game.json "shaders_from_nro": the game (and the DLC) are asked for only when the box
// puts their files in the zip
let needsGame = true;
let lsfgBusy = false;
let downloadFrame = null;

// the texts of game.json (trusted: the port's own file, as the page's HTML is)
game.then((g) => {
  document.title = `${g.package} web installer`;
  for (const el of document.querySelectorAll('[data-game]')) el.textContent = g[el.dataset.game];
  for (const el of document.querySelectorAll('[data-text]')) el.innerHTML = g.texts?.[el.dataset.text] || '';
  if (g.dlc && $('dlc-step')) showDlc();
  if ($('dlc-step')) $('dlc-step').hidden = !g.dlc;  // a port's page may leave the DLC step out (blur-nx-installer)
  $('update-step').hidden = !g.update;
  $('lsfg-step').hidden = !g.lsfg;
  $('nro-step').hidden = !g.nro_from_player || !!g.nro_url;  // 2026-12-11: a port built with LSFG (the base's deko3d builds are)
  for (const el of document.querySelectorAll('[data-update]')) el.textContent = g.update?.[el.dataset.update] || '';
  const gameSteps = () => {
    needsGame = !g.shaders_from_nro || $('game-files').checked;
    // the box itself is in the game's step, so that step stays and only its buttons go
    if (g.shaders_from_nro) $('game-pick').hidden = !needsGame;
    if ($('dlc-step')) $('dlc-step').hidden = !g.dlc || !needsGame;
    for (const el of document.querySelectorAll('[data-with-game]')) el.hidden = !needsGame;
    for (const el of document.querySelectorAll('[data-without-game]')) el.hidden = needsGame;
    numberSteps();
    updateCreate();
  };
  $('game-files').addEventListener('change', gameSteps);
  gameSteps();
  $('compile-row').hidden = !g.shaders || !!g.shaders_from_nro;  // from the NRO, the compile is all this page does
  $('movies-row').hidden = !g.movies;
  $('audio-row').hidden = !g.audio;
  $('reencode-note').hidden = !g.movies && !g.audio;
  if (g.texts?.movies) $('movies-text').innerHTML = g.texts.movies;  // the game's figures, when game.json has them
  if (g.texts?.audio) $('audio-text').innerHTML = g.texts.audio;
  $('game-files-row').hidden = g.game_files !== false;  // tasm-nx-installer: the game's files in the zip, when ticked
  $('leave-out-row').hidden = !g.leave_out;  // ilomilo-nx (2026-11-26): the trial's movie, left out by default
  if (g.leave_out?.text) $('leave-out-text').innerHTML = g.leave_out.text;
  create.textContent = `Create ${g.package}.zip`;
  manifest.then((m) => {
    $('version').textContent = `version ${m.version}`;
    // ssasr-nx-installer (2026-12-02; the user: "installer we will give option for 95% coverage or 99% coverage"): the
    // shader compile's coverage levels (build.coverage, tools/make_release.py --coverage), the first chosen
    const levels = m.builds[0]?.coverage || [];
    $('coverage-row').hidden = !g.shaders || levels.length < 2;
    levels.forEach((c, i) => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'coverage';
      input.value = c.name;
      input.checked = i === 0;
      const text = document.createElement('span');
      text.textContent = `${c.name} %: ${c.total.toLocaleString('en')} variants, about ${formatSize(c.card_bytes)} on ` +
                         `the SD card` + (i === 0 ? ' (recommended)' : '');
      label.append(input, text);
      $('coverage-choices').appendChild(label);
    });
  });
});

// the coverage levels only matter with the compile ticked
compileBox.addEventListener('change', () => {
  for (const r of document.querySelectorAll('input[name="coverage"]')) r.disabled = !compileBox.checked;
});

function log(text, error = false) {
  const line = document.createElement('div');
  line.textContent = text;
  if (error) line.className = 'error';
  logBox.appendChild(line);
  logBox.scrollTop = logBox.scrollHeight;
}

function formatSize(bytes) {
  return bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(2)} GB` : `${(bytes / (1 << 20)).toFixed(0)} MB`;
}

// the steps' numbers, over the ones this game shows
function numberSteps() {
  let n = 0;
  for (const el of document.querySelectorAll('section:not([hidden]) h2 .n')) el.textContent = `${++n}. `;
}

// the player chooses the NRO only when this site cannot give it
function askForNro() {
  nroOnSite = 0;
  $('nro-auto').hidden = true;
  $('nro-step').hidden = false;
  numberSteps();
  updateCreate();
}

// The NRO beside the page, if this site has it (a local copy of the page does not).
game.then(async (g) => {
  if (!g.nro_from_player || !g.nro_url) return;
  try {
    // its small .sha256 file, not the NRO: the site compresses that on its first request, which takes seconds. The size
    // is the manifest's: the compressed file's content-length is a smaller number
    const r = await fetch(`${g.nro_url}.sha256`, { cache: 'no-cache' });
    const build = (await manifest).builds[0];
    if (r.ok && (await r.text()).trim() === build.nro_sha256) nroOnSite = build.nro_size || 1;
  } catch { /* the player chooses it */ }
  if (!nroOnSite) return askForNro();
  $('nro-auto').textContent = `The latest port, ${g.package} v${(await manifest).version}` +
      (nroOnSite > 1 ? ` (${formatSize(nroOnSite)})` : '') + ', is added by itself.';
  $('nro-auto').hidden = false;
  updateCreate();
});

async function fetchNro(g) {
  $('status-stage').textContent = `Getting ${g.nro}...`;
  const response = await fetch(g.nro_url);
  if (!response.ok) throw new Error(`the site answered ${response.status}`);
  const chunks = [];
  let got = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    if (nroOnSite > 1) bar.value = Math.min(1, got / nroOnSite);
    $('status-stage').textContent = `Getting ${g.nro}: ${formatSize(got)}` + (nroOnSite > 1 ? ` of ${formatSize(nroOnSite)}` : '');
  }
  return new File(chunks, g.nro);  // the worker checks its SHA-256 against the manifest
}

async function sha256(blob) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

// tasm-nx-installer (2026-12-21): the port's NRO, from its releases page; the page checks it is the release's
$('nro').addEventListener('change', async () => {
  const file = $('nro').files[0];
  $('nro').value = '';
  if (!file) return;
  nroFile = null;
  updateCreate();
  const box = $('nro-detected');
  $('nro-chosen').textContent = `${file.name} (${(file.size / 1048576).toFixed(1)} MB)`;
  show('busy', 'Checking it...', box);
  const want = (await manifest).builds.map((b) => b.nro_sha256);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
  const got = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  if (!want.includes(got)) {
    show('bad', 'This is not the NRO of this installer\'s release: download the one its releases page has for ' +
         `version ${(await manifest).version}.`, box);
    return;
  }
  nroFile = file;
  show('good', 'The release\'s NRO.', box);
  updateCreate();
});

function show(state, text, box = detected) {
  box.hidden = false;
  box.className = `detected ${state}`;
  box.textContent = text;
}

// tasm-nx-installer (2026-12-21; the user: "tambahkan perkiraan waktu serta progress bar yang detail di web installer"):
// the time it takes, before and while it runs. Measured on a 12-thread desktop PC (worker.js: 8 GLSL threads, 11
// compile threads), Node and Chrome alike: 13,183 shaders' GLSL in about 49 min, their 29,851 variants in about 11 min
// (15 with the cache compressed, 2026-12-22).
const MEASURED = { glslMinutes: 49, glslThreads: 8, uamMinutes: 15, uamThreads: 11 };
const STAGES = { prepare: 'Reading the shaders', glsl: 'Making the shaders',
                 uam: 'Compiling the shader variants for the Switch', zip: 'Writing the zip' };
let pageTitle = document.title;  // taken again at the start (game.json names the page after it loads)
let run = null;  // the running build: { started, lastShown, clock (lib/eta.js) }
let wakeLock = null;

// worker.js's thread counts on this computer
function threadsHere() {
  const cores = Math.max(1, Math.min(16, (navigator.hardwareConcurrency || 4) - 1));
  return { cores, glsl: Math.max(1, Math.min(cores, 8, navigator.deviceMemory || 8)) };
}

function minutesText(m) {
  if (m < 90) return `${Math.round(m)} min`;
  const t = Math.round(m / 10) * 10;  // 1 h 40 min, not 1.7 hours
  return t % 60 ? `${Math.floor(t / 60)} h ${t % 60} min` : `${t / 60} hours`;
}

function duration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  if (h) return `${h} h ${m} min`;
  if (m >= 10) return `${m} min`;
  return m ? `${m} min ${s % 60} s` : `${s} s`;
}

function clock(seconds) {
  const s = Math.floor(seconds), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  const two = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

// the estimate before the player starts: the measured minutes scaled by this computer's threads (its CPU's speed the
// page cannot know: a range, up to twice that)
let glslMade = true;  // false: the shaders come out of the NRO, only the compile is left
function estimateMinutes() {
  const t = threadsHere();
  return (glslMade ? MEASURED.glslMinutes * MEASURED.glslThreads / t.glsl : 0) +
         (compileBox.checked ? MEASURED.uamMinutes * MEASURED.uamThreads / t.cores : 0) + 1;
}

async function showEstimate() {
  const box = $('time-estimate');
  if (!box) return;
  const g = await game;
  if (!g.shaders) { box.hidden = true; return; }
  glslMade = !g.shaders_from_nro;
  const t = threadsHere();
  const m = estimateMinutes();
  box.textContent = `Time: about ${minutesText(m)} to ${minutesText(2 * m)} on this computer (${t.cores + 1} threads), ` +
                    `nearly all of it ${glslMade ? 'making' : 'compiling'} the shaders (measured: ${glslMade ? 58 : MEASURED.uamMinutes} min on ` +
                    'a 12-thread desktop PC). Keep this page ' +
                    'open and the computer plugged in; the page keeps the screen awake while it works.';
}

// the bar, the step it is on with its count, the time gone and the time left (lib/eta.js)
function showProgress(fraction, detail) {
  bar.value = fraction;
  document.title = `${Math.floor(fraction * 100)} % · ${pageTitle}`;
  if (!detail || !run) return;
  const now = performance.now() / 1000;
  const stage = detail.stage;
  const left = timeLeft(run.clock, now, run.started, detail);
  const order = Object.keys(detail.steps || {});
  const index = order.indexOf(stage);
  const f = detail.total ? detail.done / detail.total : 0;
  if (now - run.lastShown < 0.5 && f < 1) return;
  run.lastShown = now;
  let text = index >= 0 ? `Step ${index + 1} of ${order.length}: ${STAGES[stage] || stage}` : `${STAGES[stage] || stage}...`;
  if (detail.total) {
    text += stage === 'zip' ? ` — ${formatSize(detail.done)} of ${formatSize(detail.total)}`
                            : ` — ${detail.done.toLocaleString('en')} of ${detail.total.toLocaleString('en')}`;
    text += ` (${Math.floor(f * 100)} %)`;
  }
  $('status-stage').textContent = text;
  $('status-time').textContent = `Overall ${Math.floor(fraction * 100)} % · elapsed ${clock(now - run.started)} · ` +
    (left === null ? 'working out the time left...' : `about ${duration(left)} left`);
}

async function keepAwake(on) {
  try {
    if (on && !wakeLock && navigator.wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch {}  // refused (a hidden page, a battery saver): the build goes on
}
// a wake lock ends when the page is hidden: taken again when it is shown while the build runs
document.addEventListener('visibilitychange', () => { if (busy && document.visibilityState === 'visible') keepAwake(true); });
compileBox.addEventListener('change', showEstimate);
showEstimate();

let needsUpdate = false;
game.then((g) => { needsUpdate = !!g.update; needsNro = !!g.nro_from_player; updateCreate(); });

function updateCreate() {
  create.disabled = busy || lsfgBusy || (needsGame && dlcBusy) || (needsGame && !entries) || (needsUpdate && !update) || (needsNro && !nroFile && !nroOnSite);
  for (const el of [dlcInput, dlcFolderInput, $('dlc-clear')]) if (el) el.disabled = busy || dlcBusy;
  $('game-files').disabled = busy;  // the last step's text stays the one of the zip being made
  $('create-hint').hidden = busy || !needsGame || !!entries;
}

// list: [{ path (in the game), size, file, offset (in a disc image) }]
async function choose(list, what) {
  entries = null;
  updateCreate();
  const g = await game;
  const total = list.reduce((n, e) => n + e.size, 0);
  chosen.textContent = `${what}: ${list.length} files, ${formatSize(total)}`;
  const xex = list.find((e) => e.path.toLowerCase() === 'default.xex');
  if (!xex) {
    show('bad', 'No default.xex: choose the folder the game disc was extracted to, or the disc image.');
    return;
  }
  show('', 'Checking default.xex...');
  const blob = xex.offset === undefined ? xex.file : xex.file.slice(xex.offset, xex.offset + xex.size);
  const hash = await sha256(blob);
  const build = (await manifest).builds.find((b) => b.xex_sha256 === hash);
  if (!build) {
    show('bad', `This default.xex is not one this release supports. Its SHA-256: ${hash}`);
    return;
  }
  // 2026-11-18: every file of the copy the release was made from (the build's "game_files"), with its size: a copy with
  // default.xex and little else (or a file cut short) is refused here, with what is missing named (lib/game_check.js).
  const problems = describeProblems(checkGameFiles(list, build.game_files, optionalPaths(g)));
  if (problems) {
    show('bad', problems);
    return;
  }
  const missing = (g.needs || []).filter((p) => !list.some((e) => new RegExp(`^(?:${p})$`, 'i').test(e.path)));
  if (missing.length) {
    show('bad', `Files are missing (${missing.map((p) => p.replace(/\\/g, '')).join(', ')}): choose the whole extracted game.`);
    return;
  }
  show('good', `${g.title} (${build.edition}), supported.`);
  entries = list;
  updateCreate();
}

// The DLC: Xbox 360 packages, as they are or in a .zip (lib/dlc.js), copied whole to switch/<package>/dlc/; the game
// installs them. Each choice adds to the ones before it. The list shows every pack the game has, found or not.
async function showDlc(problems = [], ignored = 0) {
  const g = await game;
  const row = (name, pack) => {
    const li = document.createElement('li');
    li.className = pack ? 'found' : '';
    for (const text of [pack ? '\u2713' : '\u2013', name, pack ? formatSize(pack.size) : 'not added']) {
      li.append(Object.assign(document.createElement('span'), { textContent: text }));
    }
    return li;
  };
  const known = g.dlc_packs || [];
  $('dlc-packs').replaceChildren(...known.map((k) => row(k.name, dlc.find((p) => p.known && p.name === k.name))),
                                 ...dlc.filter((p) => !p.known).map((p) => row(p.name, p)));
  const total = dlc.reduce((n, p) => n + p.size, 0);
  dlcChosen.textContent = dlc.length
    ? `${dlc.length} DLC pack${dlc.length === 1 ? '' : 's'} (${formatSize(total)}) will go to switch/${g.package}/dlc/.`
    : 'No DLC chosen.';
  $('dlc-clear').hidden = !dlc.length;
  const lines = problems.map((p) => `${p.file}: ${p.why}.`);
  if (ignored) lines.push(`${ignored} other file${ignored === 1 ? ' is' : 's are'} not an Xbox 360 package or a zip: left out.`);
  dlcDetected.hidden = !lines.length;
  dlcDetected.replaceChildren(...lines.map((text) => Object.assign(document.createElement('div'), { textContent: text })));
}

async function chooseDlc(list) {
  if (!list.length || dlcBusy) return;
  dlcBusy = true;
  updateCreate();
  let result = { packs: [], problems: [], ignored: 0 };
  try {
    result = await readDlc(list, await game, (name) => { dlcChosen.textContent = `Reading ${name}...`; });
    dlc = mergeDlc(dlc, result.packs);
  } finally {
    dlcBusy = false;
    updateCreate();
    await showDlc(result.problems, result.ignored);
  }
}

// blur-nx (2026-11-18): the title update (game.json "update"), as the Xbox 360 package the player has (lib/stfs.js reads
// it here) or the folder it was extracted to; checked against the release's (lib/update.js). Its default.xexp goes to
// game_root/, its other files to update/.
const readerOf = (file) => async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
const readable = (list) => list.map((e) => ({ ...e, read: readerOf(e.file) }));

// The files of a package, as Blobs the worker can take; null when the file is not an Xbox 360 package.
async function packageFiles(file) {
  const pkg = await updateFromPackage(readerOf(file), file.size);
  if (!pkg) return null;
  const out = [];
  for (const f of pkg.files) out.push({ path: f.path, size: f.size, file: new Blob([await f.read(0, f.size)]) });
  return out;
}

async function chooseUpdate(list, what) {
  update = null;
  updateCreate();
  const g = await game;
  const title = g.update?.title || 'the title update';
  const total = list.reduce((n, e) => n + e.size, 0);
  updateChosen.textContent = `${what}: ${list.length} file${list.length === 1 ? '' : 's'}, ${formatSize(total)}`;
  show('', 'Checking the update...', updateDetected);
  let problem = 'This release takes no title update.';
  for (const b of (await manifest).builds.filter((x) => x.update)) {
    problem = await checkUpdate(b, readable(list), title);
    if (!problem) break;
  }
  if (problem) {
    show('bad', problem, updateDetected);
    return;
  }
  show('good', `${title[0].toUpperCase()}${title.slice(1)}, supported: its default.xexp goes to switch/${g.package}/game_root/, ` +
       `its other files to switch/${g.package}/update/.`, updateDetected);
  update = list;
  updateCreate();
}

updateInput.addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  try {
    const files = await packageFiles(file);
    if (!files) {
      updateChosen.textContent = file.name;
      show('bad', `${file.name} is not an Xbox 360 package: choose the update's own file (a LIVE package, named like TU_...).`,
           updateDetected);
      return;
    }
    await chooseUpdate(files, file.name);
  } catch (error) {
    show('bad', `${file.name}: ${error.message}`, updateDetected);
  }
});

updateFolderInput.addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  const top = files[0].webkitRelativePath.split('/')[0];
  try {
    // an extracted update: its files from the folder that holds default.xexp (the chosen one or one inside it)
    const xexp = files.find((f) => /(^|\/)default\.xexp$/i.test(f.webkitRelativePath));
    if (xexp) {
      const base = xexp.webkitRelativePath.slice(0, -'default.xexp'.length);
      const inside = files.filter((f) => f.webkitRelativePath.startsWith(base));
      await chooseUpdate(inside.map((file) => ({ path: file.webkitRelativePath.slice(base.length), size: file.size, file })), top);
      return;
    }
    // a folder with the package in it (as the console keeps it): the first package of the folder that is the update
    for (const f of files.filter((x) => x.size >= 0x1000).slice(0, 64)) {
      const inside = await packageFiles(f);
      if (inside && inside.some((x) => x.path.toLowerCase() === 'default.xexp')) {
        await chooseUpdate(inside, `${top}: ${f.name}`);
        return;
      }
    }
    updateChosen.textContent = `${top}: ${files.length} files`;
    show('bad', 'No default.xexp and no update package in this folder.', updateDetected);
  } catch (error) {
    show('bad', `${top}: ${error.message}`, updateDetected);
  }
});

$('dlc-clear')?.addEventListener('click', () => { dlc = []; showDlc(); });

dlcInput?.addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  await chooseDlc(files.map((file) => ({ path: file.name, size: file.size, file })));
});

dlcFolderInput?.addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  // the paths inside the chosen folder (its own name dropped): the game walks into subfolders of dlc/
  await chooseDlc(files.map((file) => ({ path: file.webkitRelativePath.split('/').slice(1).join('/'), size: file.size, file })));
});

folderInput.addEventListener('change', async (event) => {
  const files = [...event.target.files];
  event.target.value = '';
  if (!files.length) return;
  // the paths inside the chosen folder (its own name dropped)
  await choose(files.map((file) => ({ path: file.webkitRelativePath.split('/').slice(1).join('/'), size: file.size, file })),
               files[0].webkitRelativePath.split('/')[0]);
});

isoInput.addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const read = async (offset, length) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  try {
    const files = await listXiso(read, file.size);
    if (!files) {
      entries = null;
      updateCreate();
      show('bad', `${file.name} is not an Xbox 360 disc image.`);
      return;
    }
    await choose(files.map((f) => ({ path: f.path, size: f.size, file, offset: f.offset })), file.name);
  } catch (error) {
    show('bad', error.message);
  }
});

// 2026-12-11 (pgr4-nx hand-off 6; blacklight_reswitch's installer): the player's Lossless.dll, made into LSFG's shader
// cache here (lib/lsfg.js: Performance, then Quality); the cache goes into the zip, the DLL nowhere.
const lsfgState = $('lsfg-state'), lsfgRemove = $('lsfg-remove');
function showLsfg(state, text) {
  lsfgState.className = `${state ? 'detected' : 'chosen'} ${state}`;
  lsfgState.textContent = text;
  lsfgRemove.hidden = $('lsfg-only').hidden = $('lsfg-use').hidden = !lsfgFiles;
}
$('dll').addEventListener('change', async (event) => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file || lsfgBusy) return;
  lsfgFiles = null;
  lsfgBusy = true;
  updateCreate();
  const began = performance.now();
  showLsfg('', 'Making the Performance shaders...');
  try {
    const files = await prepareLsfg(file, (mode) =>
      showLsfg('', `Making the ${mode === 'performance' ? 'Performance' : 'Quality'} shaders...`));
    lsfgFiles = files;
    const bytes = files.reduce((n, f) => n + f.data.length, 0);
    showLsfg('good', `Added: ${files.filter((f) => f.path.endsWith('.dksh')).length} shaders, ${(bytes / 1024).toFixed(0)} KB, made in ` +
             `${Math.round((performance.now() - began) / 1000)} s. They go in the package you create below. If the port is on your ` +
             `SD card already, download only the LSFG files instead.`);
  } catch (error) {
    const known = { notDll: `${file.name} is not a Windows DLL: choose Lossless.dll itself.`,
                    missing: 'The shader maker (wasm/lsfgprep-bundle.js) could not be loaded.' };
    const other = /\(unsupported\)/.test(error.message) &&  // a DLL without the shaders the preparer knows
      `${file.name} has no LSFG shaders this page knows. Choose the Lossless.dll of Lossless Scaling itself, and update the app in Steam if it is old.`;
    showLsfg('bad', known[error.message] || other || `Could not make the shaders from ${file.name}: ${error.message}`);
  } finally {
    lsfgBusy = false;
    updateCreate();
  }
});
// tasm-nx-installer (2026-12-24): LSFG's files alone, for a card that has the port: the same paths as in the package
$('lsfg-only').addEventListener('click', async () => {
  if (!lsfgFiles) return;
  const g = await game, parts = [];
  const zip = new ZipWriter({ write: async (bytes) => { parts.push(bytes.slice()); }, close: async () => {} });
  for (const f of lsfgFiles) await zip.addBytes(lsfgZipPath(g, f.path), f.data);
  await zip.finish();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob(parts, { type: 'application/zip' }));
  link.download = `${g.package}-lsfg.zip`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
});
lsfgRemove.addEventListener('click', () => {
  lsfgFiles = null;
  showLsfg('', 'Not added: the package has no frame generation shaders.');
});

// The zip is served by sw.js as a normal browser download, streamed while it is being made.
async function downloadHelper() {
  if (!('serviceWorker' in navigator)) throw new Error('this browser cannot stream a download (no service workers)');
  await navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' });
  const registration = await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    const claimed = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    registration.active.postMessage({ type: 'claim' });
    await claimed;
  }
  return navigator.serviceWorker.controller;
}
const helper = downloadHelper();
helper.catch(() => {});

create.addEventListener('click', async () => {
  if ((needsGame && !entries) || busy || (needsUpdate && !update)) return;
  busy = true;  // from the click on: a second one while the helper starts must not start a second run
  updateCreate();
  let controller;
  try {
    controller = await helper;
  } catch (error) {
    log(`Error: ${error.message}`, true);
    busy = false;
    updateCreate();
    return;
  }
  const zipName = `${(await game).package}.zip`;
  bar.hidden = false;
  bar.value = 0;
  logBox.textContent = '';
  pageTitle = document.title;
  $('status').hidden = false;
  if (needsNro && !nroFile) {
    $('status-time').textContent = '';
    try {
      nroFile = await fetchNro(await game);
    } catch (error) {
      log(`Error: could not get the NRO (${error.message}). Try again, or download it from the releases page and choose it in the step above.`, true);
      askForNro();
      $('status-stage').textContent = 'Stopped by an error (see below).';
      busy = false;
      updateCreate();
      return;
    }
    bar.value = 0;
  }
  const prior = (await game).shaders ? estimateMinutes() * 60 : null;
  run = { started: performance.now() / 1000, lastShown: 0, clock: makeClock(prior) };
  $('status-stage').textContent = 'Starting...';
  $('status-time').textContent = '';
  keepAwake(true);
  const channel = new MessageChannel();
  const keepAlive = setInterval(() => controller.postMessage({ type: 'ping' }), 10000);
  const worker = new Worker('./worker.js', { type: 'module' });
  const finish = () => {
    clearInterval(keepAlive);
    worker.terminate();
    keepAwake(false);
    document.title = pageTitle;
    busy = false;
    updateCreate();
  };
  worker.onmessage = async ({ data }) => {
    if (data.type === 'log') {
      log(data.text);
    } else if (data.type === 'progress') {
      showProgress(data.fraction, data.detail);
    } else if (data.type === 'start') {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const ack = new MessageChannel();
      const registered = new Promise((resolve) => (ack.port1.onmessage = resolve));
      controller.postMessage({ type: 'download', id, filename: zipName, size: null }, [channel.port2, ack.port2]);
      await registered;
      // a hidden frame opens the download: its request is a navigation, which always reaches the service worker
      downloadFrame?.remove();
      downloadFrame = document.createElement('iframe');
      downloadFrame.hidden = true;
      downloadFrame.src = `./download/${id}/${zipName}`;
      document.body.appendChild(downloadFrame);
      log(`Download started: ${zipName}, about ${formatSize(data.estimate)}. Keep this page open until it finishes.`);
    } else if (data.type === 'done') {
      bar.value = 1;
      $('status-stage').textContent = `Done: ${zipName}, ${formatSize(data.size)}.`;
      $('status-time').textContent = `Took ${duration(data.seconds)}.`;
      log(`Finished in ${data.seconds} s: ${zipName} is ${formatSize(data.size)}.`);
      finish();
    } else if (data.type === 'error') {
      log(`Error: ${data.message}`, true);
      $('status-stage').textContent = 'Stopped by an error (see below).';
      finish();
    }
  };
  worker.onerror = (event) => {
    // no message: a file of the page's own program did not load (the connection)
    log(`Error: ${event.message || 'part of this page did not load. Check the connection, reload the page and try again.'}`, true);
    $('status-stage').textContent = 'Stopped by an error (see below).';
    finish();
  };
  // 2026-11-23: the re-encodes the page offers (game.json "movies", "audio"; vivapinata-nx-installer's, the user there:
  // "Make sure you give option for user not to rencode as well")
  const options = { movies: !!$('movies')?.checked, audio: !!$('audio')?.checked,
                    leave_out: $('leave-out') ? $('leave-out').checked : true,
                    game_files: !!$('game-files')?.checked,
                    coverage: document.querySelector('input[name="coverage"]:checked')?.value };
  worker.postMessage({ entries: needsGame ? entries : [], dlc: needsGame ? dlc.map(({ path, size, file }) => ({ path, size, file })) : [], update: update || [], compile: compileBox.checked, options, lsfg: lsfgFiles || [],
                       nro: nroFile,
                       port: channel.port1 }, [channel.port1]);
});
