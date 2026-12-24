# Character art pipeline

How a character goes from the artist's paper drawing to the screen. Why it works this way, and the options set aside, are in decision [0003](decisions/0003-character-art-pipeline.md).

## Flow

| Step | Where | When | Output |
| --- | --- | --- | --- |
| 1. Draw | On paper, outside the repository | Once per drawing | A photo or scan (PNG, JPG or WebP) |
| 2. Trace | The Lightbox, `tools/lightbox.html`, by hand | Once per character, again when the art changes | `assets/characters/<name>.json` and `<name>.preset.json`, committed |
| 3. Bake | `src/characters.js` and `src/renderer.js`, at page load | Once per start-up | Atlas texture and rect table: one cell per part per boil pose |
| 4. Simulate | Rust core, `core/` | Every frame | Instance buffer, 18 floats per part, with the pose in the part id, the part's turn, lean, lift and bend in 3D, and its depth in its puppet |
| 5. Draw | WebGPU, `src/shader.wgsl` | Every frame | The frame on screen: one quad per part, plus margin and shadow |

## Tracing in the Lightbox

Run `npm start` and open http://localhost:5173/tools/lightbox.html. Opening the file straight from disk is not supported; decision [0004](decisions/0004-serve-the-lightbox-locally.md) explains why. Open the photo, type the character's name, and work through the steps on the left: crop, paper, ink, paper fill, solid ink, strokes, parts, boil and export. Each step has its own sliders; the ↺ beside a slider you have moved puts it back to its default. The ink, paper fill and solid ink steps have a paint and erase brush for what the automatic part gets wrong (⌘Z and ⌘⇧Z undo and redo). To zoom, pinch, Ctrl/⌘-scroll or turn the mouse wheel over the view, or use the + and − buttons (keys `=`, `-`, and `0` to fit); scroll with two fingers, or hold Space or the middle button and drag, to pan. "Hide panel" (or `\`) hides the left panel to give the view the whole window.

The first six steps clean up and trace the whole character at once. The defaults are tuned on the artist's pencil photos: they favour smooth, confident lines over a faithful copy of every pencil wobble, join line pieces that meet, carry on in the same direction, or overlap where the pencil started a new stroke beside the last one, so one drawn line becomes one stroke, and carry a line that stops just short of another on until it meets it. Smoothing and Simplify are set for a 4 px pencil line and scale with the drawing's own line width, so a drawing with thinner lines keeps its smaller details. Smoothing stops at sharp corners, so a V or the corner of a box stays sharp, and a short rung or strut drawn between two lines (two line widths or longer) is kept. Every traced line and solid ink outline is a cubic bezier curve, fitted to within the Simplify distance of the pencil. On the strokes step, click one to reshape it: drag its anchors and handles (an end anchor snaps onto a nearby line; hold Shift to place it freely), double-click it to add an anchor, or click an anchor to select it and press Delete to remove that anchor. A square anchor is smooth (its handles stay in line), a diamond is a corner (its handles move on their own); double-click an anchor to switch it. With no anchor selected, Delete removes the whole line or shape. A solid ink shape is a closed outline filled with ink. The tool buttons do the same with one click (Add anchor, Remove anchor), and Draw line and Draw solid add new ones: click to place anchors, drag while placing one to bend the curve through it, click the first anchor to close it, and double-click or press Enter to finish. Split cuts a line in two wherever you click it (or opens a closed line there), and Join connects two lines end to end: click near an end of each, or both ends of one line to close it. On any step, tap Tab (or tick Show ink) to switch to the pencil ink, with the traced strokes on top once there are any, and back; hold Tab to look only while it is held. After a split the editor goes back to Edit, so you can pick the next line straight away. Edits sit on top of the trace, so they stay when you change the sliders. The parts step then splits the clean drawing into parts that move on their own. Add a part, then drag a lasso around it; anything outside every lasso belongs to the first part, and a stroke that crosses a lasso is cut there. Where one part covers another, such as an arm over the body, use the fill brush to paint extra paper fill for the part underneath, so no hole shows when the top part moves. Each part has an id, a draw order (where lassos overlap, the higher one wins) and a pivot, set on the last step with "Set pivot" and a click on the view; "Hide cross" hides its red marker while you look at the boil.

When tuning the trace passes in `tools/lightbox.html`, these were tried and removed because they made traces worse on the artist's drawings: removing twin lines, and removing short marks beside a line (both took out lines the artist meant); rerouting a line that meets another at a shallow Y (the two halves swap back and forth between traces); and cutting long tails past a crossing automatically (it cut the sword's cross-guard). Check a change against a hand-tuned preset: with the defaults alone, IMG_1617 traced to 29 strokes against the 33 in the artist's preset, within about 3.5% at 5 px.

"Save character" keeps the work in this browser. "Download character JSON" and "Download preset" write the two files to commit. To change a character later, open the same photo, then "Open preset" with its `<name>.preset.json`. When the line editor does something unexpected, click "Save debug log" right away: it downloads a report of the recent editor activity, the settings and the edit history, so the problem can be replayed.

## Source of truth

Each character has two committed files in `assets/characters/`:

- **`<name>.json`**, exported by the Lightbox. The game loads only this.
- **`<name>.preset.json`**, the Lightbox settings: crop, rotation, levels, brush edits and line edits for the whole character, and each part's id, draw order, pivot, lassos and fill brush strokes. It does not contain the photo, so keep the photo with the artist's originals.

The Lightbox can also export one part as SVG, but only to preview or share. The game never parses SVG.

## Character JSON

```json
{ "name": "reaper", "size": [509, 717],
  "parts": [ { "id": "body", "pivot": [254, 420], "z": 1,
    "paper": [[[x, y], ...]], "solid": [[[x, y], ...]],
    "strokes": [{ "pts": [[x, y], ...], "closed": false }], "width": 4.0 } ] }
```

- **`size`:** width and height of the character's coordinate space, in pixels of the original photo. Its top-left corner is the top-left corner of the crop. All parts and pivots use this space.
- **`paper`:** the white cutout fill, as closed loops filled with the even-odd rule.
- **`solid`:** filled ink areas, such as shoes and ear insides, also as closed loops.
- **`strokes`:** centerlines. Every stroke in a part has the same `width`.
- **`id`, `pivot`, `z`:** the part's name, the point it turns around, and its draw order (higher is drawn on top).

Anything hidden behind a moving part must still be drawn, or patched with the fill brush. Otherwise a hole shows when the part moves.

## Bake at load time

At start-up, `src/characters.js` draws each part mapped in `assets/characters.json` in its character's boil poses (8 by default, set per character in `BOIL`; decision 0003 first planned 3) with Canvas2D, fitted to the box the core draws the part in (mirrored when its mapping has `"mirror": true`, for a drawing that faces left, since the core draws every puppet facing right), and `src/renderer.js` packs them into the existing part atlas. Strokes are drawn the same width on screen for every character. The jitter lives in `src/boil.js`, which the Lightbox imports too, so its boil preview matches the game: each stroke gets its own seeded wobble per pose, so neighbouring lines never move together. This takes a few milliseconds per character, once, and needs no build step or generated PNGs.

Open the game with `?debug` for a panel of sliders that tune the bake (line width, sharpness), the look (paper margin, shadow), each character's drawn size and each monster's waddle (how far it tilts and how often it steps), while the game runs. "Spin puppets" turns, leans, lifts and bends every puppet, to check how the parts look as sheets in 3D. "Copy values" copies them as JSON, to make tuned values the defaults in `src/characters.js` and `src/renderer.js`.


## Jointed rigs

A character can be cut into pieces that move on their own. `assets/rigs.json` maps a rig of `content/game.json` to a file in `assets/rigs/`, the part its pieces stand in for and the preset in use:

```json
{ "blot": { "rig": "mon1.json", "host": "blot", "preset": "bounce" } }
```

A rig file holds the presets of one character part, in the drawing's own units with y down:

```json
{
  "character": "mon1",
  "part": "body",
  "presets": [
    {
      "id": "doll", "name": "Paper doll", "about": "...",
      "seams": "cut", "fps": 0, "flat": 0,
      "bones": [
        { "id": "body", "parent": null, "pivot": [512, 700], "z": 0, "rest": true },
        { "id": "tail", "parent": "body", "pivot": [300, 640], "z": -1, "tab": 34, "cut": [[[250, 600], [320, 610], [300, 720]]] }
      ],
      "clips": {
        "walk": { "len": 0.5, "keys": { "tail": [{ "t": 0, "rot": -14, "ease": "smooth" }, { "t": 0.25, "rot": 14 }] } }
      }
    }
  ]
}
```

- **Pieces** (`bones`, up to 8). One piece is the `rest`: everything no other piece cuts out. Every other piece has `cut`, a list of polygons, and turns about its `pivot`. `parent` chains them, and `z` orders them (higher is in front). A preset can also do without a `rest`, when every piece has a `cut`: only what lies inside a cut is drawn then, and the pieces are joined onto the one furthest back.
- **`tab`** is for a piece that sticks out of the rest, like a head: the rest keeps none of the drawing under the cut except a disc of this radius at the pivot, like the tab a paper doll's limb is pinned to, so turning the piece opens no hole. `0` keeps nothing. Without `tab` the piece is cut from inside the drawing (a face, an eye). With `"cut"` seams, the disc under a piece in front of the rest gets a pen line round its edge, which the drawing does not have: the piece hides it while it is pinned on, and when it drops off (a doll's death) the rest is left with a whole outline, not a stretch of bare paper.
- **`seams`**: `"cut"` gives the rest and every piece with a `tab` its own paper margin and shadow edge, like separate cutouts; `"joined"` puts the margin only along the drawing's own outline, so the character reads as one sheet. The game then draws every piece's paper edge under all of the pieces, so none shows along a cut.
- **Margins.** Every piece has its paper margin baked into its image. With `"joined"` seams the margin follows the drawing's own outline only: each stretch belongs whole to the piece that has the outline there, and nothing is drawn along a cut. With `"cut"` seams the rest and every piece with a `tab` have a margin all the way round, cut edges and tab discs included, with round corners. A piece without a `tab` never has a margin; the piece behind it keeps the outline's.
- **The back** (a hit or a death spins the puppet round) shows the pieces in the same order as the front, the rest piece at the bottom, so every piece's lines, a face's too, show through the paper faintly.
- **`fps`** above 0 holds each pose for 1/`fps` of real time, for stop motion. Idle, walk and hurt show the clip at the last tick, so put their keys on multiples of 1/`fps` and make the loops a whole number of ticks long. A stretched clip (below) gets as many poses as its action lasts ticks, at least one, and each shows the clip at the end of its share: at 8 a second a 0.18 s strike shows only the clip's last pose, and a 0.55 s wind-up shows four, at 1/4, 2/4, 3/4 and the end. So a clip's last pose must be the one that has to be seen. **`flat`** is how much of the old whole-puppet poses (the walk tilt, the hurt lean) is kept under the clips, from 0 to 1. Of their squash only what scales both ways alike is kept (the roll's tuck): a quad cannot shear, so a lopsided squash would slide every turned piece along its seams. Squash the pieces in the clips instead.
- **Clips**: `idle`, `walk`, `windup`, `strike`, `recover`, `hurt`, `die` and `roll`, each with a length in seconds and, per piece, keys of `t`, `rot` (degrees), `x`, `y`, `sx`, `sy` and an `ease` to the next key (`linear`, `smooth`, `hold`, `in`, `out`, `back`). Wind-up, strike, recover, die and roll are stretched over the time the game gives the action, hurt plays once from the hit, and idle loops. Walk loops at its own length in real time, one loop for two steps, whatever step rate the character has as one sheet; the whole puppet's bob, sway and tilt keep step with it. A clip a preset leaves out holds the rest pose.

Open the game with `?rig` for the rig editor. It shows the character in the game's renderer beside its drawing, where pieces are turned and moved by dragging (Turn, Move), cut polygons are drawn and reshaped (Cut), and "Apart" spreads the pieces to check the cuts. The timeline below has a lane per piece with its keys. Space plays, the arrow keys step, K adds a key, Delete removes it and Ctrl+Z undoes. Edits stay in the browser until the files from "Download" and "Copy rigs.json" are put into `assets/`; `?debug&rig=enable` plays the game with them. The game only uses the jointed rigs when opened with `?rig=enable`.
Open the game with `?boil` to tune each character's line boil on its own. The characters stand calm in the game's renderer, beside a close-up of the selected character's drawings that can play them, lay every drawing on top of the others (onion skin, which shows how far each line travels), or show them side by side. The sliders set how often the drawing changes and how many drawings it cycles through, how far strokes and fills move, how much a stroke's width changes, how much a line shifts as a whole or bends in waves (and how long those waves are), what ties one drawing to the others ("Between drawings": bends that travel round a loop through the drawings (flow), played in order or shuffled so the travel doesn't show (order), each bend at its own speed and direction (spin), every drawing an in-between of a few key wobbles (keys), or lines kept from the drawing before as if not redrawn (hold); all at 0, each drawing is its own random wobble), and which roll of random drawings to use (variant). "Start from" sets a whole look to fine-tune from, and "Showing: tuned" switches to the committed values to compare. Tuned values are kept in this browser and play in `?debug`; "Copy values" gives the `BOIL` block to paste into `src/characters.js`. The defaults (`BOIL_DEFAULT`, and `LINE_STYLE` in `src/boil.js`) are the boil every character had before; the Lightbox keeps them, and so does any character without its own entry in `BOIL`. Today every traced character has the same entry, tuned by the maintainer: a flowing boil at 6 drawings a second with long, gentle bends, played with each line in its own shuffled order. The "Flow pass" button under "Saved sets" brings back the maintainer's earlier tuning.
