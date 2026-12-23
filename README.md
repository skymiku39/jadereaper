# Jade Reaper

A room-based action game running natively in the browser: pick three skills, fight through ink-spirit rooms with a roll and well-timed attacks, collect element cards, and bring down two bosses. [ROADMAP.md](ROADMAP.md) has the plan. The simulation is Rust compiled to WebAssembly, the picture is drawn with WebGPU, and everything on screen is styled as cut paper and ink.

## Play it online

https://pomodorozhong.github.io/jadereaper/ (needs a browser with WebGPU). Every push to `main` republishes it through the `Pages` workflow in `.github/workflows/pages.yml`, which checks the fonts, builds the wasm with `./build.sh` and then deploys `index.html`, `style.css`, `src/`, `wasm/` and `assets/`.

## Run it

The built core is not committed ([0007](docs/decisions/0007-build-the-wasm-in-ci.md)), so build it first. This needs Rust with the wasm target and Node 26:

```bash
rustup target add wasm32-unknown-unknown
```

```bash
./build.sh
```

Then serve the folder with any static file server and open it in a browser with WebGPU (current Chrome, Edge or Safari). WebGPU needs `http://localhost` or `https`, so opening `index.html` from disk will not work. The repository has a small one with no dependencies:

```bash
npm start
```

Then open http://localhost:5173. The same server has the Lightbox, the tool for tracing character art, at http://localhost:5173/tools/lightbox.html (see [docs/character-art-pipeline.md](docs/character-art-pipeline.md)).

Run `./build.sh` again after changing `core/` or `content/game.json`. If the wasm is missing, `npm start` warns and the smoke test stops with a message, but neither notices a stale one. The Lightbox does not need the wasm, so tracing art needs only Node.

To check that the page loads cleanly, run the smoke test. It loads the game in headless Chromium and fails on any console error or failed request; without WebGPU it checks the "Cannot start" screen instead. CI runs it on every pull request.

```bash
npm ci
npx playwright install chromium
npm run smoke
```

## Controls

| Action | Keyboard | Gamepad |
| --- | --- | --- |
| Move | WASD or arrow keys | Left stick or d-pad |
| Aim | Mouse | Right stick |
| Skills | Left button, right button, Q | X, Y, RB |
| Roll | Space | A or B |
| Pause | Esc or P | Start |
| Menu move | Arrow keys or WASD | Stick or d-pad |
| Menu confirm | Enter or Space | A |
| Back | Esc | B |
| Pick a card | 1, 2, 3 | Stick, then A |
| Mute | M | |
| Next 3D scene view (only with `?scene=N` in the address) | V | Select / Back |

With no mouse (before it first moves over the game) and no right stick held, skills aim the way you move, or the way you last moved.

Skills have no cooldowns: each has a startup, an active window and a recovery, and a roll can cut the recovery short after its cancel point. The roll is a short dodge with a moment of invulnerability; mash it to break a grab. Enemies warn every attack with an ink wash on the ground. The game pauses itself when the window loses focus.

## How the paper style works

Characters are puppets made of rigid paper parts, not sprite sheets, placed by rigs in `content/game.json`. The reaper is a robe, a hood and a scythe. A walk cycle is two poses: tilt one way, then tilt the other with a small hop. Each rig also has wind-up, attack, hurt and roll poses. Each part is also a sheet of paper in 3D, and the core poses each puppet from its animation state: it turns to face a skill's direction and leans back as it charges, snaps forward on the strike, sags until the cancel point and pops upright, spins about its vertical axis when hit (a twist that swings back and forth and dies away, or whole turns for a heavy hit, and it cannot move until it settles), spins twice when knocked down, tucks and spins in its own plane in a roll, and turns through edge-on when it turns round. The 3D numbers are each rig's `sheet` in `content/game.json`. This needs one still image per part and no animation frames.

The renderer adds the rest to every part: an ink outline, a white cutout margin, a drop shadow and paper grain. Hand-traced characters get a per-stroke line boil like stop-motion, each character with its own rate, pose count and line shape (`BOIL` in `src/characters.js`, tuned in the boil gallery, `?boil`); see [docs/character-art-pipeline.md](docs/character-art-pipeline.md). Parts are drawn in code as signed distance shapes, and any part can be swapped for your own PNG. See [assets/parts/README.md](assets/parts/README.md).

The four hand-traced characters are also jointed: each drawing is cut into a few pieces (a head, ears, a tail, an arm) that turn about pins, with keyframed clips for standing, walking, winding up, striking, recovering, being hit, dying and rolling. Each character has three presets to pick from: "Paper doll" (pieces cut apart with their own paper margin, like a jumping jack), "Bouncy" (one sheet that squashes and stretches, with no visible joints) and "Stop motion" (snappy poses held for an eighth of a second each). The pieces are baked from the same drawing at load time and the clips are played by the core (`core/src/bones.rs`). They are opt-in for now: the game draws each character as one sheet, as before, unless it is opened with `?rig=enable` (which also works with `?debug`, `?gallery` and the other pages). Open the game with `?rig` to compare the presets and edit them.

The UI is HTML and CSS over the canvas: torn-edge paper sheets, tags and cards, a hand-written font and a vermilion seal, using two SVG filters defined in `index.html`.

## Layout

| Path | What it is |
| --- | --- |
| `core/` | Rust simulation. No dependencies, no bindgen. Its modules are described in [docs/architecture.md](docs/architecture.md). |
| `core/src/content.rs` | Generated from `content/game.json`: part ids, events, rigs, enemy kinds, skills, cards, rooms, moves (the sounds go to `src/content.js` only) |
| `core/src/lib.rs` | The `jr_*` functions exported to JavaScript, and tests |
| `core/tests/` | Simulation tests, including whole runs played by the scripted bot in `core/src/bot.rs` |
| `content/game.json` | All game content, in one file |
| `wasm/` | Built core, written by `./build.sh` (not committed) |
| `src/main.js` | Loads the core, frame loop, game modes |
| `src/renderer.js` | WebGPU setup, part image atlas, drawing |
| `src/characters.js` | Bakes the hand-traced characters into part images |
| `src/boil.js` | The line boil shared with the Lightbox |
| `src/shader.wgsl` | Paper shapes, cutout shading, paper background |
| `src/input.js` | Keyboard and gamepad |
| `src/audio.js` | Sound effects, played from the recipes in `content/game.json`: synthesized layers, plus short MP3 samples from `assets/sounds/` |
| `src/sounds.js` | The sound gallery (`?sounds`) for tuning those recipes and uploading samples |
| `src/boilgallery.js` | The line boil gallery (`?boil`) for tuning each traced character's boil, with the characters in the game's renderer and a close-up of their drawings |
| `src/fxgallery.js` | The comic effects gallery (`?fx`) for tuning the hit effects (`core/src/comic.rs`) and hit-stop |
| `src/rigs.js`, `src/rigeditor.js` | The jointed rigs: the rig files' checks and the maths shared with the core, and the rig editor (`?rig`) for cutting a character into pieces and keying its clips |
| `src/voices.js` | The sound gallery's voice-line picker: chance, priority and 5 to 10 clips per event, picked from the clip gallery |
| `src/stage.js` | The sound gallery's scenes, replayed by the core (`core/src/stage.rs`) |
| `src/scenes/` | The 3D scene experiment (#71): five views that put the paper puppets into a 3D world, picked with `?scene=1` to `?scene=5`. See [src/scenes/README.md](src/scenes/README.md) |
| `src/ui.js` | Screens, HUD, menu focus |
| `src/save.js` | Records and settings in localStorage |
| `src/data.js` | State indices and button bits, and the generated tables from `src/content.js` |
| `src/content.js`, `src/content.wgsl` | Generated from `content/game.json` |
| `assets/parts.json` | Optional image overrides for parts |
| `assets/rigs.json`, `assets/rigs/` | The jointed rigs: which preset each character uses, and one file per character with its presets (pieces and keyframed clips) |
| `assets/fonts/` | Bundled UI fonts, cut down to the game's characters, with their licenses |
| `tools/` | The content generator, font subset and check scripts, the local server, the smoke test and the Lightbox |

## Fonts

The Traditional Chinese UI uses bundled fonts: [Bakudai](https://github.com/max32002/bakudaifont) (莫大毛筆) for titles, buttons and brush marks, and [LXGW WenKai TC](https://github.com/lxgw/LxgwWenkaiTC) for body text. [Caveat Brush](https://fonts.google.com/specimen/Caveat+Brush) draws numbers in every language. The English UI still uses system fonts (issue #3). All three fonts are under the SIL Open Font License 1.1; the license texts are in `assets/fonts/`.

The full fonts are 12 to 16 MB each, so `assets/fonts/` holds copies cut down to only the characters the game shows, about 270 KB in total. After changing any Chinese text, rebuild them and commit `assets/fonts/`:

```bash
npm ci
tools/subset-fonts.sh
```

The scripts need Node 26 (see `.node-version`) and the dev dependencies that `npm ci` installs into `node_modules/`; the game itself needs neither. `tools/subset-fonts.sh` collects every Chinese character in `src/*.js` and `index.html`, downloads the pinned source fonts into `.font-cache/`, and writes the woff2 files. `tools/check-fonts.sh` checks the committed fonts against the text without downloading anything, and CI runs it on every pull request.

## How core and host talk

Each frame the host calls `jr_input(mx, my, aim_x, aim_y, buttons)`, then `jr_update(dt)`, and reads three buffers out of wasm memory. The core simulates in fixed 60 Hz steps and keeps the rest of `dt` for the next frame, so a seed and its inputs replay the same run (`jr_state_hash` checks it).

- Instances: 18 floats per paper part (`x, y, half width, half height, rotation, part id, flash, seed, r, g, b, a, turn, lean, lift, bend, depth, reach`). These bytes go to the GPU unchanged. Turn, lean, lift and bend hold the part as a sheet of paper in 3D, from its puppet's pose; all zero is a flat sheet. Depth and reach (the puppet's height) let the shader fade paper that is far from the camera.
- State: 64 floats for the HUD (health, room and wave, offered cards, the boss's health and stance, and so on). Indices are in `src/data.js` under `STATE`, and the layout is documented on `Game::write_state` in `core/src/game.rs`.
- Events: 4 floats each (`type, x, y, value`), used for sound, damage numbers and reaction names.
- Animation state: 16 floats per character, player first (`jr_anims_ptr`, `jr_anim_count`): what its body is doing (startup, active, recovery, roll, hurt and so on), how far through it, the cancel point, the action's direction, and the last hit's direction, damage and age. The layout is documented in `core/src/anim.rs` and mirrored in `src/data.js` under `ANIM`. The core poses the puppets from the same records (`pose` in `core/src/rigs.rs`, [0008](docs/decisions/0008-paper-puppet-art-plan.md)); the host only reads them for scripted checks. `jadereaper.anims()` reads it in the console.

A run starts with `jr_start(seed)`, `jr_set_loadout(a, b, c)` and `jr_offer_passive()`. When the core sets the "choosing" flag the host shows the offered cards and answers with `jr_choose(slot)`.

## Build the core

`./build.sh` (see [Run it](#run-it)) first runs `node tools/content.mjs`, which checks `content/game.json` and writes the generated tables for Rust, JavaScript and WGSL. Commit them with the content change; `node tools/content.mjs --check` (and `npm test`) fails when they are stale.

Run the simulation tests natively:

```bash
cargo test --release --manifest-path core/Cargo.toml
```

The `Checks` workflow in `.github/workflows/checks.yml` runs these on every pull request, with `cargo fmt --check`, `cargo clippy` (warnings fail), a wasm build, Biome (formatting and lint for the JavaScript) and the tool tests. Run the same locally:

```bash
cargo fmt --manifest-path core/Cargo.toml
```

```bash
cargo clippy --release --all-targets --manifest-path core/Cargo.toml -- -D warnings
```

```bash
npm run lint
```

`cargo fmt` and `npm run format` fix the formatting. Both use the tools' default styles ([0007](docs/decisions/0007-build-the-wasm-in-ci.md)).

## Extending

Most content is data in `content/game.json`; run `./build.sh` after changing it.

- New skill: add it to `skills` (timing, damage, stagger, hit area, hyper armor, movement), and its text as `skill.<name>.name` and `.desc` in every language in `src/i18n.js`. A new kind of delivery needs a `SkillKind` in `core/src/skills.rs`.
- New card: add it to `cards` (what it attaches to, an element, an effect), and its text as `card.<name>.name` and `.desc`.
- New enemy: add a rig to `rigs`, its moves to `moves` (wind-up at least 0.4 s), a kind to `kinds`, and put it in a room's waves.
- New boss move: add it to `moves` with its weight, cooldown, phases and special, and list it on the boss's kind. A new special needs code in `core/src/boss.rs` or `core/src/dragon.rs`.
- New room: add it to `rooms`, before the boss rooms.
- New text: add a key to every language in `src/i18n.js`, then use `t(key)` in code or a `data-i18n` attribute in `index.html`. Missing keys fall back to English.
- New language: add its code to `LANGS` and a table to `STRINGS` in `src/i18n.js`, and to start new players in it, set `DEFAULT_LANG`.
- New part shape: add a part to `parts` in `content/game.json` and a `case P_<NAME>` in `shape()` in `src/shader.wgsl`; a part without a case is drawn as an ellipse.
- Comic hit effects (touch marks and their shape, the paper star and hit-stop): tune them in the comic effects gallery (`?fx`), press "Copy values" and paste the `comic` block over the one in `content/game.json`.
- Jointed rigs: open the rig editor (`?rig`), pick a character and a preset, and edit its pieces and clips. Edits are saved in the browser and `?debug&rig=enable` plays the game with them (`?rig=enable` alone plays what is committed). To make them the defaults, press "Download" and put the file over the character's one in `assets/rigs/`, and press "Copy rigs.json" and paste it over `assets/rigs.json` to change which preset each character uses (`"preset": null` turns a character's joints off). The format is described in [docs/character-art-pipeline.md](docs/character-art-pipeline.md); `npm test` checks the files.
- New or changed sound: tune it in the sound gallery (`?sounds`), press "Copy values" and paste the list over `sounds` in `content/game.json`. A new event needs a sound of the same name there; the menus use `ui` and `confirm`.
- Recorded sound: with `npm start` running and ffmpeg installed, drop the file on the sound gallery (or press "+ sample") and pick its license, `own` or `CC0`. The server converts it to mono MP3, saves it into `assets/sounds/` and lists it in `assets/sounds/SOURCES.md`; commit both along with the copied values. Files are limited to 200 KB each and 2 MB in all ([decision 0009](docs/decisions/0009-audio-files-for-sounds.md)).
- Voice lines: in the sound gallery, select an event and press "+ Add voice lines". With `npm start`, ffmpeg and a checkout of `jipandan-clip-gallary` next to this one (or `CLIP_GALLERY` set to it), the card lists that event's clips from the clip gallery by use case: listen, add the best 5 to 10, and set how often the event speaks and its priority. "Copy values" copies the `voices` list with the `sounds` list; commit the new `voice-*.mp3` files and `SOURCES.md` with them, and delete any voice file you removed again ([decision 0010](docs/decisions/0010-voice-lines.md)).

## What is in the game

- Aim with the mouse or the right stick, three skills on three buttons, and a roll, with a 120 ms input buffer
- Eight skills, light to heavy, balanced by timing instead of cooldowns; heavy skills have hyper armor
- Hit areas with shapes, hit-stop, knockback, stagger and damage numbers, and a setting that turns off shake and hit-stop
- Four enemy kinds that wind up behind a ground warning, at most 10 at once
- One card pool: a starting passive, a card after each room, four elements (fire, ice, lightning, celestial) and six reactions between them
- A run of four rooms of waves, then two bosses: the Glutton, which enrages, and the Two-Element Dragon, which changes stance and has an element check
- Puppet rigs posed from data, saves with a version and a migration, Traditional Chinese (the default) and English text

Not included yet: music, meta progression between runs, more characters, touch controls, and a WebGL fallback for browsers without WebGPU. The bosses are flat placeholder shapes until their art is traced.

The ranked plan for what comes next is in [ROADMAP.md](ROADMAP.md).
