# Treasure MathStorm! for the web

[**mathstorm.homerow.club**](https://mathstorm.homerow.club/) · [Play online or offline](#play-online-or-offline) · [Build from the CD](#build-from-the-cd) · [How the port works](#how-the-port-works) · [Tests](#tests) · [GitHub Pages](#github-pages)

This is a browser port of The Learning Company's *Treasure MathStorm!* based on the 32-bit Windows game, version 2.03. It uses the game logic, artwork, animations, music, speech, movies and Help content from the supplied CD. The goal is to preserve the original desktop experience before considering new controls or gameplay changes.

Most of the game runs as JavaScript translated from the original x86 machine code. Selected routines have also been decompiled into readable JavaScript. Recovery of the original C++ source is partial. The build targets the Windows executable on this disc. The Macintosh and 16-bit Windows versions are outside its scope.

## Play online or offline

Play at [mathstorm.homerow.club](https://mathstorm.homerow.club/) using a recent desktop browser. The root [`index.html`](index.html) loads the engine, styles and independent game files from `web/`. No ISO, server-side application or dependency installation is required.

The offline preservation snapshot is named `TreasureMathstorm.html` (about 68.2 MiB). It is intended as a standalone asset on [GitHub Releases](https://github.com/Montoya/mathstorm/releases), outside Git source control. When available there, download it and open it directly in a recent desktop browser to play without a server, internet connection or ISO.

1. Click **Play** to enable audio and start the intro. Click during a movie to skip it.
2. At **Sign-In**, enter a name or select an existing player. Click **Start Game**.
3. Use the mouse and keyboard. Follow Chirp's hints or open **Help** for instructions specific to the current activity.
4. You can refresh or close the tab without using **File → Exit**. To resume, select the same player at **Sign-In** and click **Start Game**.

On the web, choose **View → Enter Fullscreen** to fill the screen. Press **Escape** or choose **View → Exit Fullscreen** to return. The command is disabled when the browser does not support fullscreen or blocks it for the page.

The original 640 × 480 picture scales to fit the viewport at 4:3. The menu bar sits above the playfield. The game keeps all 640 × 480 logical coordinates at every scale, so it can use its original hit areas and dragging behavior. Dedicated mobile controls are still open for design.

### Saving and resuming

The port checks for changes every two seconds of active play and saves immediately when the tab becomes hidden or the browser sends `pagehide`. **File → Exit** and **File → Start New Player** (F2) still use the original save routine. If the browser stops abruptly, the last completed save is available.

Each player keeps their progress, inventory, rank, path position and options. The game resumes from its usual checkpoint. For example, leave the Store after buying a pick and you'll resume on the path outside with the pick. Partially entered answers and open dialogs don't carry over.

**Saves stay in your browser.** The website, a development server and a directly opened file can have separate player lists. Some browsers also separate local files by path. If a player disappeared after the rename to `index.html`, open a copy named `Treasure-MathStorm.html` in the original folder using the same browser profile. If browser storage is blocked, progress lasts only for that session. Clearing the site’s data also clears its player list.

## Build from the CD

A full build needs the original `TMSWINCD.ISO` at the repository root. Git ignores disc images, the offline preservation HTML and analysis files under `.work/`. The existing generated web runtime and resource files under `web/game/` are included with the source to permit checkout and deployment without the ISO. The root `index.html` is a small web entry page.

The reference build used macOS, Python 3.10, `bsdtar` from libarchive, Apple LLVM 21 and Node.js 22 with npm. The disassembler must be LLVM's `llvm-objdump` or an LLVM-backed `objdump` with Intel syntax. The scripts use the Python and Node standard libraries. There are no dependency installation steps.

```sh
npm run build
npm test
```

For development, run `npm start` and open [127.0.0.1:8096](http://127.0.0.1:8096/). That server uses [`web/index.html`](web/index.html) and loads individual modules and assets. A checkout with the web resource files is ready to serve. The root HTML differs from the dev entry only by a base URL pointing to `web/`. Keep both entry pages in sync when editing HTML.

| Changed files | Commands to refresh the web build |
| --- | --- |
| Browser code, styles or HTML in `web/` | Refresh the development page and run `npm test` |
| Translator or runtime template | `python3 tools/build.py --translate-only` (requires the previously extracted executable) |
| Disc extraction, resource indexing or Help conversion | `npm run build` |

Run `npm test` after changes. Edit the sources in `web/` and `tools/`. A full build refreshes the generated files in `web/game/`. It leaves the root HTML and offline preservation snapshot untouched.

### Identifying the source

The ISO is a 1998 pressing of the Windows CD. Its `TMS32.EXE` has a December 23, 1996 PE timestamp. The About dialog identifies version 2.03. The translator checks both SHA-256 digests because the virtual addresses, resource tables and hand-written routines depend on this particular build.

| File | Bytes | SHA-256 |
| --- | ---: | --- |
| `TMSWINCD.ISO` | 243,542,016 | `3bb3d877689d71b2041cf873b2a994fd30afedef77e89159e81607a33fee768c` |
| `TMS32.EXE` | 354,304 | `3b0be27deb7a30faf5b3319f83a8a5006351261b65a035850ad9454440845652` |

## How the port works

### 1. Extract the Windows game and recover its data

[`tools/build.py`](tools/build.py) reads the ISO directly with `bsdtar`. It extracts the executable, the contents of `DATA`, the CD launcher artwork and the icon. [`tools/help.py`](tools/help.py) reads `STORM.HLP` separately. The build never launches the Windows installer or runs native Windows code.

The three DAT files are Windows NE resource containers. [`tools/recover.py`](tools/recover.py) reads their resource and name tables, matches the original type tags and IDs, and indexes **3,140 named records**. The game still reads the original archives.

| Archive | Records | Original resource types and counts |
| --- | ---: | --- |
| `TMSANIM.DAT` | 734 | AFRM 203, ASEQ 274, RRGB 79, WAVE 178 |
| `TMSDATA.DAT` | 901 | ASEQ 427, BINA 5, COMB 39, FFNT 1, MSGS 1, RRGB 1, TEXT 427 |
| `TMSSOUND.DAT` | 1,505 | LIPS 643, WAVE 862 |

### 2. Follow the executable and translate its instructions

The build maps the PE32 sections at their original image base of `0x400000`. It reads the entry point, 158 import slots, 33 executable resources and relocation records. `web/game/image.bin` holds the mapped bytes. `web/game/manifest.json` records the entry point, imports, resource addresses and 14 disc data files.

LLVM disassembles the code section. The build follows control flow from the entry point and relocated code pointers, separates jump tables from instructions, and disassembles again at known instruction boundaries where a linear pass crossed a table. This recovered **76,390 reachable instructions in 18,209 basic blocks**.

[`tools/translate.py`](tools/translate.py) emits one JavaScript function per block. [`tools/runtime.js`](tools/runtime.js) supplies the register state, arithmetic flags, stack, little-endian memory access and calls into the browser. Together they generate `web/game/tms.js`. Each block returns the address of the next block. The runtime can pause at a dialog, defer an imported file read while an asset downloads, or wait for another animation frame and resume from that address.

### 3. Decompile selected routines and check them against the translation

The generated code preserves the original memory layout, branches, random number generator and lookup tables. Two modules replace specific blocks with readable JavaScript. Tests run the original translated blocks independently to check the replacements.

- [`web/sprites.js`](web/sprites.js) draws rows of normal and mirrored sprites using transparent skips, repeated colors and literal pixel runs. The translated setup code still handles clipping and bitmap orientation.
- [`web/progression.js`](web/progression.js) reads both original rank-table columns and implements the three descent choices. An empty trip plays `PARANOPZ.SMK`. A trip that crosses from below 450 treasures to at least 450 plays `CLOSING5.SMK`. Other trips with treasure play `PARACHUT.SMK`.

### 4. Connect the game to the browser

| Component | Implementation |
| --- | --- |
| Game loop and input | [`web/main.js`](web/main.js), [`web/game.js`](web/game.js) and [`web/host.js`](web/host.js) supply the clock, memory allocator, Win32 message queue and window callbacks. Pointer coordinates map back through the canvas bounds. Normal play seeds the game's random number generator from the clock. Tests can replay a fixed timeline. |
| Graphics | [`web/display.js`](web/display.js) implements the WinG calls the game uses. It presents 8-bit indexed bitmaps, palette changes and updated 16 × 16 tiles on a canvas. Five cursors come from the executable's masks and hotspots. |
| Audio | [`web/audio.js`](web/audio.js) implements the Miles sample and stream calls using Web Audio. It handles PCM effects, concatenated speech, looping and the original double-buffered music streams. Six standalone WAV files accompany the archives. |
| Movies | [`web/movies.js`](web/movies.js) decodes all five Smacker 2 clips into the game's indexed bitmap. It handles palettes, compressed video blocks, audio tracks, timing and skips. Playback follows the audio clock when available. |
| Menus and dialogs | [`web/menus.js`](web/menus.js) and [`web/dialogs.js`](web/dialogs.js) read the Windows menu, shortcut and dialog resources. The original commands go to the translated window and dialog procedures. The web-only View menu controls browser fullscreen and keeps the original menu positions intact for the game. Only a window blur dismisses the menu on focus loss, so moving from a heading to a command preserves the click. |
| Help | The Help converter reads WinHelp directories, topic records and embedded bitmap illustrations. [`web/help.js`](web/help.js) displays 40 titled topics, 92 illustrations, 84 links and 26 numeric contexts. Windows provided **How to Use Help** separately, so this topic has a short browser-specific guide. |
| Files and saves | [`web/files.js`](web/files.js) gives the game read-only CD files and a writable virtual save file. The original save routines write an 8-byte `TL&C` header and 2,564 bytes per player. Browser storage holds the base64 file under `mathstorm:SAVEGAME.TLC` and settings under `mathstorm:TMSCD.INI`. |

#### Autosave

[`web/checkpoint.js`](web/checkpoint.js) follows the save routine at `0x412320`. During play, the game holds some inventory, position, settings and object data outside its player record. The port copies those live fields into a private record between updates, leaving the running game untouched. It skips sign-in, pending scene changes, unfinished deferred file reads and the descent movie until the game has applied rewards.

The port updates the active player's slot or appends a newly confirmed player. It writes the complete roster to `localStorage` in one operation and skips unchanged records. If another tab has changed the stored file, background autosave leaves that newer file alone. Use one tab at a time because the original game's own save commands can still overwrite a shared file.

### 5. Package the web distribution and optional preservation snapshot

The hosted game keeps JavaScript modules, styles and resource files separate. [`tools/stage-web.sh`](tools/stage-web.sh) slices the existing DAT archives and WAV streams into 1 MiB byte ranges and compresses each independently using gzip. The generated `asset-index.json.gz` describes the original file lengths. Movies remain individual compressed files. [`web/assets.js`](web/assets.js) fetches the requested ranges and decodes them with the browser's DecompressionStream API. Development can still serve raw files directly, with whole-file loading on first access.

[`web/lazy-assets.js`](web/lazy-assets.js) caches the decoded chunks, combines reads across chunk boundaries and deduplicates in-flight requests. The translated file import can return a promise on a cache miss. The runtime retains the import's return address and stack, suspends the game and audio clocks while the request completes, then resumes with the exact bytes the original engine requested. Saves are suppressed until the game reaches another valid checkpoint. Failed speculative requests can be retried when needed. A failed required request shows the reload message and leaves the previous save intact.

The initial data payload before Play is approximately **1.56 MiB compressed**, plus the JavaScript (2.91 MiB before transport compression), small stylesheets, cover and icon. The previous web version fetched approximately 49 MiB of compressed game data before enabling Play. These are staged file sizes, not measured network timings. After Play, the opening movie is prefetched, then the known sign-in resources (approximately 4.0 MiB with optimized music, or 4.52 MiB with the original WAV fallback). The rest of the mountain's resources load only when read, and each ending movie loads only when chosen by the original engine. The browser can cache the chunks individually. The preservation snapshot is unchanged.

#### Optional lossy music for the web edition

The six standalone music streams are 22,050 Hz mono unsigned 8-bit PCM. The supplied WAV files have been converted locally to MP3 at a target average bitrate of 48 kbps using LAME 3.100. [`tools/encode-music.py`](tools/encode-music.py) documents and repeats this optional local conversion using an installed libmp3lame (set `LAME_LIBRARY` if needed). The generated MP3 files and their original WAV metadata in `web/game/music/` are part of the web source. Pages needs no encoder or additional dependency installation.

[`web/music-assets.js`](web/music-assets.js) uses OfflineAudioContext to decode an MP3 at the original sample rate, restores the original WAV header and tail, and converts the decoded samples to the engine's PCM8 format. The LAME gapless tag carries the original frame count. The loader falls back to the original gzip WAV chunks if the browser has no supported decoder or the decoded sample count/rate does not match. The original engine's byte offsets, looping and clock behavior remain intact. Native metadata inspection verified the valid frame counts for all six MP3 files. Browser integration tests simulate the decode API, check both asset selection paths and exercise the original game loop. Real-browser audio comparison has yet to be performed.

The individually compressed original music totals 7.99 MiB, compared with 2.94 MiB for the MP3s, a 63% reduction when the optimized streams are used. Both variants are staged to maintain compatibility, but an ordinary game only downloads the selected variant as it is needed. The packed speech and effects archive and movie audio still use their original formats. The offline preservation file has no lossy changes.

The previous single-file build is retained as the unchanged `TreasureMathstorm.html` preservation snapshot. Git ignores that file. It is not part of the routine web build or Pages deployment. [`tools/offline.py`](tools/offline.py) can optionally create a new standalone snapshot with `npm run offline`, replacing the local file of that name. It combines the JavaScript modules and CSS, inlines the original icon and cover, and embeds gzip-compressed files as base64 data. The standalone page can load with network access disabled.

## Tracing a behavior back to the original game

The full build generates three useful references in `.work/`.

| File | What to look up |
| --- | --- |
| `tms32.asm` | Annotated instructions at original virtual addresses, with descriptive labels and imported calls |
| `references.json` | Direct callers, labels and 215 assertion sites referencing 27 original source filenames |
| `resources.json` | Archive → type tag → resource ID → byte offset and allocated size |

Function names and scene descriptions are inferred from the code and resources. The assertion strings, filenames and line numbers survive in the executable. For example, the call at `0x42e12a` identifies line 282 of `TW.CPP` and checks `Game::pGlobal != NULL`.

| Virtual addresses | Recovered behavior |
| --- | --- |
| `0x441b84`, `0x42dd50`, `0x42dea7`, `0x42e07c` | Runtime entry, WinMain, message pump and idle update |
| `0x42efa3`, `0x42a41d` | Window procedure and Customization dialog procedure |
| `0x41267e`, `0x412d5b`, `0x44eb3c` | Scene switch, dispatch table and current scene number |
| `0x412320`, `0x4123dd` | Assemble and restore the active player record |
| `0x425405`, `0x40898e` | Copy room and Seeker data into the record |
| `0x41337f`, `0x41366f` | Read players and write a player |
| `0x40a7c7`, `0x412bb3` | Rank thresholds and descent choice |
| `0x437d2d`, `0x439098`, `0x4393bd` | Present updated tiles, draw normal sprites and draw mirrored sprites |
| `0x4051dc`, `0x4057f8`, `0x40aa45` | Play a sound resource, stream music and open a movie |

For a concrete example, follow the Help dispatch at `0x42e1f9`. Its original context IDs identify scenes 0 through 4 as the Store, Time Igloo, Gold Room, Crystal Cave and Icy Gate, respectively. The tests read the current scene at `0x44eb3c` to check that the player enters the Store and returns to the path.

## Tests

Run `npm test` to validate the web distribution and game runtime. The tests can run directly from a checkout containing the web resource files, without the ISO. The two offline snapshot tests are opt-in. Run `npm run test:preservation` to compare a local snapshot against the current web assets and exercise its standalone boot before publishing a new preservation release. For a focused check of the hosted page and its separate files, run

```sh
node --test --test-name-pattern 'hosted entry|index.html boots' tests/offline.test.mjs
```

| Test area | Evidence |
| --- | --- |
| Web distribution | The hosted HTML references separate assets. The modular entry starts with both raw development resources and staged gzip resources using simulated browser APIs, accepts keyboard and scaled pointer input, exercises the 18 original menu commands and fullscreen controls, and saves a player on exit. The staging test reconstructs each chunked file exactly and checks that initial Play needs less than 2 MiB of game data and requests no ending movies. Simulated browser events check periodic autosave, tab hiding and page departure. |
| Optimized music | Tests check the original WAV header, sample count, tail and PCM conversion, and fall back to WAV if the browser cannot decode the MP3 at its original length. The simulated browser checks that optimized music avoids downloading the WAV counterpart. |
| Deferred reads | Tests check chunk boundaries, end-of-file handling, deduplication, retries and loading a missing movie. The Store route runs with synchronous and deferred assets and matches the same reference save digest. Each ending loads only its selected movie, then retains the expected rank and progress. |
| Optional preservation snapshot | The standalone file was checked against the original web build. It passed the same boot, input, menu and autosave test with network requests disabled. |
| Gameplay | Timed input replays solve analog and digital clocks in the Time Igloo, earn two hammers, catch an elf, answer an addition question, buy nets and a pick, and verify the rendered inventory. |
| Autosave | After two purchases, the saved file matches a reference from **File → Exit** byte for byte. Reopening without exiting restores the path position, money, nets and pick. Other tests cover multiple players, incomplete sign-in, stale tabs and recovery from a failed storage write. |
| Endings and persistence | Three tests set controlled pre-descent totals after normal sign-in. They play the full no-prize, prize and victory sequences, return to the clubhouse, save, and reopen the player to check totals and rank. The victory test crosses from 449 to 450. |
| Media and graphics | The decoder checks 1,273 frames and the mixed audio from 23 tracks across five movies against independent FFmpeg reference hashes. Other checks cover 862 WAV resources in `TMSSOUND.DAT`, music buffering, cursor masks, palettes, sprite clipping and mirroring. |
| Windows behavior | Tests cover keyboard shortcuts, Help links, dialog confirmation and cancellation, settings, save records, and the focus change that previously closed a menu before its command received a click. |

A separate headless playthrough used regular inputs to climb to the castle and return by the no-prize parachute. The automated ending tests simulate the preceding climb. Full prize and victory climbs, every difficulty level, and side-by-side browser timing and sound comparisons with Windows remain unverified. Browser fonts can also affect the appearance of recreated Windows controls.

## GitHub Pages

The production URL is [https://mathstorm.homerow.club/](https://mathstorm.homerow.club/). The root page declares it as the canonical URL. [`pages.yml`](.github/workflows/pages.yml) runs on pushes to `main`, runs [`tools/stage-web.sh`](tools/stage-web.sh) to check the static entry and required resource files, and stages the root `index.html` plus the JavaScript, CSS and individually gzip-compressed resources under `web/` into the Pages upload. It warns when GitHub reports a different host. The workflow uses the checked-in static files, with no dependency installation or disc extraction. The raw files total about 97 MiB. The staged compressed originals total about 52 MiB, plus about 2.94 MiB of optional music MP3s. The initial browser download is much smaller because resources load on demand.

Both HTML entry pages include Open Graph and X card tags. The Pages build serves the [1200 × 630 preview image](web/treasure-mathstorm.jpg), adapted from the original title screen, as a standalone JPEG so link previews work without running the game.

For web updates, test locally and include the changed static files with the source changes. The ISO, analysis output and `TreasureMathstorm.html` stay out of the Pages upload. The workflow run reports the deployment URL.

To publish the frozen offline snapshot independently of the web code, attach `TreasureMathstorm.html` to a GitHub Release after the source changes are committed and pushed. Its original SHA-256 digest is `7ae926cb6d34ed4b12d3893308b7c2b231efe50422520538a14ed8b1f3f320a9`.

### Custom domain setup

1. In [Settings → Pages](https://github.com/Montoya/mathstorm/settings/pages), select **GitHub Actions** as the publishing source and save `mathstorm.homerow.club` as the custom domain.
2. In the DNS zone for `homerow.club`, point the `mathstorm` CNAME record to `montoya.github.io`. The target is the account hostname without a repository path.
3. Once GitHub has verified DNS and issued the certificate, enable **Enforce HTTPS**. Check the site root in a browser and click **Play**.

GitHub manages the custom domain through repository settings for an Actions deployment. A repository `CNAME` file is ignored in this configuration. See [GitHub's subdomain instructions](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site#configuring-a-subdomain).
