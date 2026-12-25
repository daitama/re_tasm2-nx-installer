// tasm-nx-installer (2026-12-24, the user: "dengan output lsfgnya ada di root folder re_tasm2-nx"): LSFG's files at
// switch/<package>/lsfg/Cache/<Mode>/, which every version of the port reads (after config/lsfg/Cache/Deko3D/, the folder
// shared with other ports, where the template puts them). Only paths the page makes: nothing else goes in.
export function lsfgZipPath(game, path) {
  if (!/^lsfg\/Cache\/(Performance|Quality)\/[^/\\]+$/.test(path || '')) throw new Error(`unexpected LSFG file ${path}`);
  return `switch/${game.package}/${path}`;
}
