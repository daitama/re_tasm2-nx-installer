# re_tasm2-nx-installer

The web installer of **[re_tasm2-nx](https://github.com/daitama/re_tasm2-nx)**, the unofficial Nintendo Switch port of
The Amazing Spider-Man 2 (Xbox 360). It is the recommended way to install the port, though the port also plays without it.
It compiles the port's shaders for the Switch ahead of time, in your browser, so the game stutters much less while it
meets them. Nothing is uploaded, and this site holds no game data.

**Open it here: <https://daitama.github.io/re_tasm2-nx-installer/>**

## For players

You need a Chromium browser (Chrome or Edge) on a PC, with a few GB of free memory. It takes about 15 to 30 minutes on a
fast PC, longer on a slower one; the page shows an estimate. Leave the tab open until the zip is written.

1. Open the page and choose your game: the disc image (`.iso`) or the folder it was extracted to.
   Its files go in the zip, about 7 GB. If they are already on the SD card, untick the box: the page then needs no file.
2. Optional: add the DLC. The page takes Xbox 360 packages (one file each, a long name without an extension) as they are
   or inside a `.zip`, and lists which of the three suit packs it found.
3. Optional: add frame generation (LSFG). Choose the `Lossless.dll` of your own copy of Lossless Scaling (the Windows app
   on Steam): the page makes the shaders from it in about a minute. The DLL is not uploaded and not put in the zip.
   If the port is on your SD card already, **Download only the LSFG files** gives a small zip with just those.
4. Press **Create re_tasm2-nx.zip**. The page adds the latest port by itself.
5. Copy the zip's `switch/` folder to the root of the SD card.

Frame generation starts switched off. In the game, hold A+B+X+Y+L+R for the port's menu and set
**Frame generation (LSFG)** to **30 x2**, then close the menu.

Without the game's files in the zip, copy them (`Default.xex`, `Data/`, `Video/`, `nxeart`) to `switch/re_tasm2-nx/game_root/` and
any DLC packages to `switch/re_tasm2-nx/dlc/`, as they are (out of their zips: the port reads packages only). The zip holds:

| Path on the SD card | What it is |
|---|---|
| `switch/re_tasm2-nx/re_tasm2-nx.nro` | the port |
| `switch/re_tasm2-nx/deko3d_shaders.bin`, `pipeline_list.bin` | the shaders compiled for the Switch's GPU |
| `switch/re_tasm2-nx/cache/vfs_index_game_root.bin` | the index of `game_root/`, so the first start skips the folder scan |
| `switch/re_tasm2-nx/tasm2.toml` | the port's default settings |
| `switch/re_tasm2-nx/lsfg/` | the frame generation shaders, only when you chose a `Lossless.dll` |
| `switch/re_tasm2-nx/game_root/`, `dlc/` | your game's files and DLC packages, unless the box is unticked |

## Where the shaders come from

The release NRO carries the GLSL of all 14,694 shaders (59 of them the suit packs'), compressed against a zstd dictionary. `lib/nro.js` finds that
package in the file and `lib/unzstd.js` unpacks it (`game.json` `"shaders_from_nro"`). They are the texts the console
compiles, so the cache's keys are the console's. The NRO itself is checked against the manifest's SHA-256 first.

Without `"shaders_from_nro"`, the page makes the GLSL from the player's own disc instead (`lib/sources.js`,
`lib/chain.js`), for an NRO without the game's shaders. It takes about 50 minutes more.

## Where the NRO comes from

A web page may not read the files of a GitHub release, so `.github/workflows/pages.yml` publishes the site: it takes the
NRO from the port's release `v<version>` (`release/manifest.json`), checks its SHA-256 and puts it in the published site
as `nro/re_tasm2-nx.nro` (`game.json` `"nro_url"`), never in git. The repository's Settings -> Pages -> Source must be
**GitHub Actions**. After a new release of the port, push the new manifest or run the workflow again. Without a matching
NRO the site works too, and the page asks the player for the file.

## Compressed shader files

`game.json` `"compress_shaders"`: `deko3d_shaders.bin` is made of zstd frames against a dictionary stored in the file,
about a tenth of the size. The page makes the dictionary itself from the shaders it compiles (`lib/zstd.js`,
`sampleDict`): a ready-made one in `release/` would be pieces of the game's shaders, which this site must not hold.

## Making a release

From the port's tree ([re_tasm2-nx](https://github.com/daitama/re_tasm2-nx)), with the game extracted to `../game/disc`:

1. `tools\build_switch_release.bat` (the NRO with the shaders: `app/out/switch-pgo-use/renut.nro`).
2. Here (`names.txt`: the shader variants the consoles' logs name, one to a line; leave the two `--variant-arg` out
   without one):

   ```bash
   py -3.14 tools/make_release.py --port <port> --nro <port>/app/out/switch-pgo-use/renut.nro --game <game> --pipeline-list <a console's pipeline_list.bin> --variant-arg=--named --variant-arg=<names.txt> --file <port>/app/tasm_switch.toml:tasm2.toml --version <version>
   ```

3. Check it: `node test/nro_shaders_node.mjs release/re_tasm2-nx.nro <port>/out/deko3d_shaders/glsl_opt`, then
   `node test/full_node.mjs none out/test.zip` (as a player with only the NRO) and, against a cache the console or the
   port's tools made with the same NRO, `node test/cache_compare_node.mjs <new deko3d_shaders.bin> <known one>` (not one
   made with `UAM_BANJO_FLAGS=1470`, which is Ryujinx's). With the game's files, `node test/full_node.mjs <game> out/test.zip`
   and `python test/check_zip.py out/test.zip <game>`. The zip holds game data: never commit or share it.
4. Commit `release/` (never `release/*.nro`: it goes only to the port's releases page), then
   `python test/check_release.py`.

The template's own guide (codings, options, tests, local server) is [docs/renut_nx_ultimate_installer.md](docs/renut_nx_ultimate_installer.md).

## License

GPL-3.0 (see [LICENSE](LICENSE)). Third-party components are listed in [NOTICES.md](NOTICES.md).
The game's cover image (`icon.png`) belongs to its owners and is not under this license.

The Amazing Spider-Man 2 is a trademark of Marvel and Activision. This is an unofficial fan project, not affiliated with
or endorsed by Activision, Marvel, Beenox, Microsoft or Nintendo.
