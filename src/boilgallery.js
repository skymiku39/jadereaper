// The line boil gallery (?boil): the traced characters standing calm in the game's own renderer (a scene from
// src/stage.js), next to a close-up of one character's baked poses, with sliders for that character's boil (BOIL in
// src/characters.js, drawn by src/boil.js). Each change re-bakes the characters and sends each part's rate and pose
// count to the core. Tuned values are kept in this browser with the ?debug values (key "boil"), so ?debug plays
// with them; "Copy values" gives the BOIL block for src/characters.js.
import { PART_IDS } from "./data.js";
import {
	BAKE,
	BOIL,
	BOIL_DEFAULT,
	bakeCharacters,
	boilOf,
	tracedCharacters,
} from "./characters.js";
import { sendRigs } from "./rigs.js";
import { createStage, SCENES } from "./stage.js";

/** The sections of the settings, in order, each with a line saying what it is for. */
const GROUPS = [
	[
		"Timing",
		"How often the drawing changes, and how many drawings it cycles through.",
	],
	[
		"Strength",
		"How far the lines move between drawings. Amplitude is in world units, the same on every character.",
	],
	[
		"Line shape",
		"How a line moves: the whole line shifting, or bending along its length in waves.",
	],
	[
		"Between drawings",
		"What ties one drawing to the others. All at 0: each drawing is its own random wobble.",
	],
	[
		"Random poses",
		"The same numbers with another roll of the dice, to pick a set of drawings you like.",
	],
];
/** Slider ranges per number: [min, max, step, section, help]. */
const RANGES = {
	fps: [
		0,
		24,
		1,
		0,
		"Drawings per second (4: the game so far, 12: on twos, 0: never changes)",
	],
	poses: [1, 8, 1, 0, "Drawings in the cycle (1: no boil)"],
	amp: [
		0,
		1.5,
		0.01,
		1,
		"How far a stroke moves between drawings, in world units",
	],
	fill: [
		0,
		2,
		0.05,
		1,
		"How far the paper and ink fills move, as a share of the amplitude",
	],
	width: [
		0,
		0.8,
		0.01,
		1,
		"How much each stroke's width changes between drawings (0: always the same)",
	],
	shift: [
		0,
		3,
		0.05,
		2,
		"How far the whole line moves, as a share of the amplitude",
	],
	wave: [
		0,
		3,
		0.05,
		2,
		"How far the line bends along its length, as a share of the amplitude",
	],
	waveMin: [
		2,
		200,
		1,
		2,
		"Shortest bend, in the drawing's own units: short waves wrinkle the line",
	],
	waveMax: [2, 300, 1, 2, "Longest bend: long waves sway it"],
	flow: [
		0,
		1,
		0.05,
		3,
		"Bends that travel round a loop through the drawings, so each drawing grows out of the last (1: only that)",
	],
	order: [
		0,
		2,
		1,
		3,
		"The order the flow's loop is played in. 0: in order, so the bends visibly travel; 1: shuffled, the same for every line; 2: each line shuffled on its own",
	],
	spin: [
		0,
		3,
		1,
		3,
		"How the flow's bends travel. 0: all once round the loop the same way; 1 to 3: each bend goes round its own number of times, either way",
	],
	keys: [
		0,
		1,
		0.05,
		3,
		"Every drawing an in-between of a few key wobbles each line keeps, mixed in random amounts (1: only that)",
	],
	keyCount: [2, 5, 1, 3, "How many key wobbles each line has"],
	hold: [
		0,
		0.9,
		0.05,
		3,
		"The chance a line keeps its last drawing, as if the animator didn't redraw it",
	],
	variant: [0, 50, 1, 4, "Which set of random drawings (0: the game's so far)"],
};
/** Starting points: each sets the whole boil, from BOIL_DEFAULT plus these numbers. */
const LOOKS = {
	"Game default": {
		tip: "The boil every character had before ?boil",
		numbers: {},
	},
	Calm: {
		tip: "A gentle, slow boil",
		numbers: { amp: 0.14, fps: 3, poses: 4 },
	},
	Nervous: {
		tip: "Fast and small, on twos",
		numbers: { amp: 0.18, fps: 12, poses: 3 },
	},
	Scratchy: {
		tip: "Short wrinkles along the lines",
		numbers: {
			amp: 0.3,
			wave: 1.2,
			shift: 0.3,
			waveMin: 6,
			waveMax: 18,
			fps: 8,
		},
	},
	Drifting: {
		tip: "Whole lines slide, barely bending",
		numbers: { amp: 0.3, shift: 1.6, wave: 0.2, fps: 4 },
	},
	Flowing: {
		tip: "The bends travel round, no jumps",
		numbers: { amp: 0.3, flow: 1, fps: 8, poses: 8 },
	},
	Simmering: {
		tip: "Flowing, but played in a shuffled order so the travel doesn't show",
		numbers: { amp: 0.25, flow: 0.8, order: 2, spin: 2, fps: 8, poses: 8 },
	},
	"In-betweens": {
		tip: "Each drawing a mix of the same three key drawings",
		numbers: { amp: 0.3, keys: 0.85, keyCount: 3, fps: 8, poses: 8 },
	},
	Redrawn: {
		tip: "Only some lines change each drawing, the rest are held",
		numbers: { amp: 0.25, hold: 0.5, fps: 10, poses: 8 },
	},
	Pencil: {
		tip: "The line's weight changes too",
		numbers: { amp: 0.2, width: 0.35, fps: 6, poses: 5 },
	},
	Still: { tip: "No boil at all", numbers: { poses: 1 } },
};
/**
 * Saved sets: a boil for several characters at once, kept from earlier tuning. Each sets every character, from
 * BOIL_DEFAULT plus its numbers here (a character not listed gets BOIL_DEFAULT).
 */
const SETS = {
	"Flow pass": {
		tip: "The maintainer's first tuning, 2026-12-14: flowing boil for the reaper and the blot",
		boil: {
			"normal-jipandan": {
				fps: 5,
				poses: 4,
				shift: 0.7,
				wave: 0.6,
				waveMin: 2,
				waveMax: 300,
				flow: 1,
			},
			mon1: { amp: 0.3, fps: 8, flow: 1 },
		},
	},
};
const SPEEDS = [1, 0.5, 0.25];
const STEP = 1 / 60;
const INK = "#2b2622";
const FAINT = "#b9ae95";
const GROUND = "#f6f0df";
/** The close-up's ways of showing the drawings. */
const MODES = {
	play: "Play",
	onion: "Onion skin",
	strip: "Every drawing",
};
/** The scenes for this page, first the one shown at the start. */
const BOIL_SCENES = Object.keys(SCENES).filter((n) => n.startsWith("boil_"));
const KEYS = Object.keys(RANGES);
const round = (v) => Math.round(v * 1000) / 1000;

/** The numbers of one character that differ from `base`. */
function changes(numbers, base) {
	return Object.fromEntries(
		Object.entries(numbers).filter(
			([k, v]) => k in BOIL_DEFAULT && v !== base[k],
		),
	);
}

/** BOIL with the characters tuned in ?boil (this browser's ?debug store, key "boil"). */
export function tunedBoil(saved) {
	const out = { ...BOIL };
	for (const [ch, numbers] of Object.entries(saved ?? {}))
		out[ch] = { ...BOIL[ch], ...numbers };
	return out;
}

/** Send what the renderer's last bake made to the core: each traced part's boil rate and pose count, and the
 * jointed rigs it cut into pieces (the two go together, since a rig's pieces are parts that boil). */
export function sendBoil(core, renderer) {
	for (const b of renderer.boil) core.jr_set_part_boil(b.id, b.fps, b.poses);
	sendRigs(core, renderer.rigs.list, renderer.rigs.clear);
}

/** Set up the page. `game` gives the core, the canvas and the renderer. Returns the frame tick. */
export async function addBoilGallery(store, game) {
	const { core, canvas, renderer } = game;
	const characters = await tracedCharacters();
	const names = Object.keys(characters);
	const saved = store.load().boil ?? {};
	/** Each character's full settings: the committed ones, then this browser's changes. */
	const tuned = Object.fromEntries(
		names.map((c) => [c, { ...boilOf(c), ...(saved[c] ?? {}) }]),
	);
	const view = {
		character: names[0],
		scene: BOIL_SCENES[0],
		speed: 1,
		paused: false,
		zoom: 1.1,
		mode: "play",
		closeZoom: 1,
		// Show the committed BOIL instead of the tuned values, to compare.
		committed: false,
		note: "",
	};
	const stage = createStage(core, () => {});

	function save() {
		const all = store.load();
		all.boil = Object.fromEntries(
			names
				.map((c) => [c, changes(tuned[c], boilOf(c))])
				.filter(([, n]) => Object.keys(n).length),
		);
		store.save(all);
	}
	/** The BOIL to bake with now: the tuned values, or the committed ones while comparing. */
	const current = () =>
		view.committed
			? BOIL
			: Object.fromEntries(
					names.map((c) => [c, changes(tuned[c], BOIL_DEFAULT)]),
				);

	// Re-bakes run one at a time; while one runs, only the latest wanted settings are kept.
	let baking = false,
		again = false;
	/** The close-up's drawings: [{name, poses: canvas[]}] for the selected character. */
	let close = [];
	async function rebake() {
		if (baking) {
			again = true;
			return;
		}
		baking = true;
		do {
			again = false;
			const boil = current();
			await renderer.rebake({ ...BAKE }, boil);
			sendBoil(core, renderer);
			close =
				// The close-up shows each drawing whole, not cut into a jointed rig's pieces.
				(
					await bakeCharacters(PART_IDS, BAKE, boil, view.character, false)
				).filter((b) => b.poses);
		} while (again);
		baking = false;
	}
	const changed = () => {
		save();
		rebake();
		buildPicker();
	};

	const style = document.createElement("style");
	style.textContent = `.screen, #hud { display: none !important; }
	#numbers { z-index: 60; }
	#game { right: auto !important; bottom: auto !important; z-index: 55; border-radius: 4px; }
	#bg { position: fixed; inset: 12px; z-index: 50; display: grid; grid-template-columns: minmax(22em, 26em) 1fr; gap: 10px;
	  font: 12px system-ui, sans-serif; color: ${INK}; }
	#bg .bg-card { background: #fffdf6ee; border: 1px solid ${FAINT}; border-radius: 6px; padding: 6px 10px; }
	#bg button { all: unset; cursor: pointer; padding: 1px 7px; border: 1px solid ${FAINT}; border-radius: 4px; background: #fffdf6; }
	#bg button::before, #bg button::after { content: none; }
	#bg button:focus-visible { outline: 2px solid #2f6b5a; }
	#bg button.on { background: #2f6b5a; color: #fffdf6; border-color: #2f6b5a; }
	#bg .bg-buttons { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; }
	#bgSide { overflow: auto; display: flex; flex-direction: column; gap: 8px; }
	#bgSide section { border-top: 1px solid ${FAINT}; padding-top: 4px; }
	#bgSide section:first-child { border-top: none; }
	#bgSide h3 { font: 600 13px system-ui, sans-serif; margin: 4px 0 0; color: #2f6b5a; }
	#bgSide .about { margin: 0 0 4px; color: #7a6f5c; }
	#bgSide .row { display: grid; grid-template-columns: 6em minmax(5em, 1fr) 3.4em 1.8em; gap: 6px; align-items: center; }
	#bgSide .row input[type=range] { width: 100%; min-width: 0; margin: 0; }
	#bgSide output { font-variant-numeric: tabular-nums; }
	#bgSide .tuned label::after, #bgPicker .tuned::after { content: " •"; color: #b5402a; }
	#bgPicker button.on.tuned::after { color: #fffdf6; }
	#bgMain { display: grid; grid-template-rows: auto 1fr; gap: 8px; min-width: 0; min-height: 0; }
	#bgViews { display: grid; grid-template-columns: 3fr 2fr; gap: 8px; min-height: 0; }
	#bgBar { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
	#bgBar input[type=range] { width: 7em; }
	#bgScene { min-height: 240px; }
	#bgClose { display: flex; flex-direction: column; gap: 4px; min-height: 240px; }
	#bgCloseCanvas { flex: 1; min-height: 0; width: 100%; border-radius: 4px; }
	#bgNote { color: #7a6f5c; }
	@media (max-width: 900px) { #bgViews { grid-template-columns: 1fr; grid-template-rows: 1fr 1fr; } }
	@media (max-width: 720px) { #bg { grid-template-columns: 1fr; grid-template-rows: 70vh auto; overflow: auto; } }`;
	document.head.append(style);
	const root = document.createElement("div");
	root.id = "bg";
	root.innerHTML = `<div class="bg-card" id="bgSide" aria-label="Line boil settings"></div>
	<div id="bgMain">
	  <div class="bg-card"><div id="bgBar"></div><div id="bgNote"></div></div>
	  <div id="bgViews">
	    <div class="bg-card" id="bgScene" aria-label="The characters in the game's renderer"></div>
	    <div class="bg-card" id="bgClose"><div id="bgCloseBar" class="bg-buttons"></div>
	      <canvas id="bgCloseCanvas" aria-label="Close-up of the selected character's drawings"></canvas></div>
	  </div>
	</div>`;
	document.body.append(root);
	root.addEventListener("keydown", (e) => e.stopPropagation());
	const side = root.querySelector("#bgSide");
	const bar = root.querySelector("#bgBar");
	const note = root.querySelector("#bgNote");
	const sceneBox = root.querySelector("#bgScene");
	const closeBar = root.querySelector("#bgCloseBar");
	const closeCanvas = root.querySelector("#bgCloseCanvas");

	const label = (c) => `${c} (${characters[c].join(", ")})`;
	const isTuned = (c) => Object.keys(changes(tuned[c], boilOf(c))).length > 0;

	function row(k) {
		const [min, max, step, , help] = RANGES[k];
		const value = tuned[view.character][k];
		const dflt = boilOf(view.character)[k];
		return `<div class="row ${value !== dflt ? "tuned" : ""}" title="${help}"><label for="bg_${k}">${k}</label>
		<input id="bg_${k}" data-key="${k}" type="range" min="${min}" max="${max}" step="${step}" value="${value}">
		<output>${round(value)}</output><button type="button" data-reset="${k}" title="Reset to ${dflt}">↺</button></div>`;
	}

	function buildPicker() {
		const picker = side.querySelector("#bgPicker");
		if (!picker) return;
		picker.innerHTML = names
			.map(
				(c) =>
					`<button type="button" data-character="${c}" class="${c === view.character ? "on" : ""} ${isTuned(c) ? "tuned" : ""}" title="Tune ${label(c)}">${label(c)}</button>`,
			)
			.join("");
		for (const b of picker.querySelectorAll("[data-character]"))
			b.onclick = () => {
				view.character = b.dataset.character;
				// Show this character in the scene too, when it has a scene of its own.
				const own = characters[view.character]
					.map((p) => `boil_${p}`)
					.find((n) => n in SCENES);
				if (view.scene !== BOIL_SCENES[0] && own) {
					view.scene = own;
					stage.set(own);
					buildBar();
				}
				buildSide();
				rebake();
			};
	}

	function buildSide() {
		const groups = GROUPS.map(() => []);
		for (const k of KEYS) groups[RANGES[k][3]].push(row(k));
		side.innerHTML = `<section><h3>Character</h3>
		<p class="about">Each character boils on its own. A dot marks one with changes not yet in src/characters.js.</p>
		<div class="bg-buttons" id="bgPicker"></div></section>
		<section><h3>Start from</h3><p class="about">Sets every number of this character; then fine-tune.</p>
		<div class="bg-buttons">${Object.entries(LOOKS)
			.map(
				([name, l]) =>
					`<button type="button" data-look="${name}" title="${l.tip}">${name}</button>`,
			)
			.join("")}</div></section>
		<section><h3>Saved sets</h3><p class="about">Sets every character at once.</p>
		<div class="bg-buttons">${Object.entries(SETS)
			.map(
				([name, set]) =>
					`<button type="button" data-set="${name}" title="${set.tip}">${name}</button>`,
			)
			.join("")}</div></section>
		${GROUPS.map(
			([g, about], i) =>
				`<section><h3>${g}</h3><p class="about">${about}</p>${i === 4 ? `<div class="bg-buttons"><button type="button" id="bgReroll" title="Another set of random drawings">🎲 Reroll</button></div>` : ""}${groups[i].join("")}</section>`,
		).join("")}
		<section><h3>Keep</h3>
		<div class="bg-buttons">
		  <button type="button" id="bgCopy" title="Copy the BOIL block for src/characters.js">Copy values</button>
		  <button type="button" id="bgAll" title="Give every character this character's boil">Use for every character</button>
		  <button type="button" id="bgResetOne" title="Forget this character's changes">Reset character</button>
		  <button type="button" id="bgResetAll" title="Forget every value tuned here">Reset all</button>
		  <button type="button" id="bgGame" title="Play the game with the tuned values">Play with these (?debug)</button>
		</div></section>`;
		buildPicker();
		const numbers = tuned[view.character];
		for (const el of side.querySelectorAll("[data-key]")) {
			const k = el.dataset.key;
			el.oninput = () => {
				numbers[k] = +el.value;
				el.nextElementSibling.textContent = round(+el.value);
				el.parentElement.classList.toggle(
					"tuned",
					+el.value !== boilOf(view.character)[k],
				);
				changed();
			};
		}
		for (const el of side.querySelectorAll("[data-reset]"))
			el.onclick = () => {
				const k = el.dataset.reset;
				numbers[k] = boilOf(view.character)[k];
				changed();
				buildSide();
			};
		for (const b of side.querySelectorAll("[data-look]"))
			b.onclick = () => {
				tuned[view.character] = {
					...BOIL_DEFAULT,
					...LOOKS[b.dataset.look].numbers,
				};
				changed();
				buildSide();
			};
		side.querySelector("#bgReroll").onclick = () => {
			numbers.variant = (numbers.variant % RANGES.variant[1]) + 1;
			changed();
			buildSide();
		};
		side.querySelector("#bgCopy").onclick = copy;
		for (const b of side.querySelectorAll("[data-set]"))
			b.onclick = () => {
				const set = SETS[b.dataset.set].boil;
				for (const c of names) tuned[c] = { ...BOIL_DEFAULT, ...set[c] };
				changed();
				buildSide();
			};
		side.querySelector("#bgAll").onclick = () => {
			for (const c of names) tuned[c] = { ...numbers };
			changed();
		};
		side.querySelector("#bgResetOne").onclick = () => {
			tuned[view.character] = boilOf(view.character);
			changed();
			buildSide();
		};
		side.querySelector("#bgResetAll").onclick = () => {
			for (const c of names) tuned[c] = boilOf(c);
			changed();
			buildSide();
		};
		side.querySelector("#bgGame").onclick = () => {
			location.search = "?debug";
		};
	}

	function copy() {
		const block = Object.fromEntries(
			names
				.map((c) => [c, changes(tuned[c], BOIL_DEFAULT)])
				.filter(([, n]) => Object.keys(n).length),
		);
		const text = `export const BOIL = ${JSON.stringify(block, null, "\t")};`;
		const say = (msg) => {
			view.note = msg;
		};
		(navigator.clipboard?.writeText(text) ?? Promise.reject())
			.then(() =>
				say("Copied: paste it over `export const BOIL` in src/characters.js."),
			)
			.catch(() => {
				console.log(text);
				say(
					"The browser refused the clipboard, so the values are in the console instead.",
				);
			});
	}

	function buildBar() {
		bar.innerHTML = `<b>Scene</b>
		<select id="bgScenePick">${BOIL_SCENES.map((n) => `<option value="${n}" ${n === view.scene ? "selected" : ""}>${SCENES[n].label}</option>`).join("")}</select>
		<span>${SPEEDS.map((v) => `<button type="button" data-speed="${v}" class="${v === view.speed ? "on" : ""}" title="Run at ${v * 100}% speed">${v === 1 ? "1×" : v === 0.5 ? "½×" : "¼×"}</button>`).join(" ")}</span>
		<button type="button" id="bgPause">${view.paused ? "▶ Run" : "❚❚ Pause"}</button>
		<button type="button" id="bgStep" title="Step one frame (1/60 s); pauses">+1 frame</button>
		<label title="How much of the usual view the scene shows">Zoom <input id="bgZoom" type="range" min="0.3" max="1.5" step="0.05" value="${view.zoom}"></label>
		<button type="button" id="bgCompare" class="${view.committed ? "on" : ""}" title="Switch between the tuned values and the ones in src/characters.js">${view.committed ? "Showing: src/characters.js" : "Showing: tuned"}</button>`;
		bar.querySelector("#bgScenePick").onchange = (e) => {
			view.scene = e.target.value;
			stage.set(view.scene);
		};
		for (const b of bar.querySelectorAll("[data-speed]"))
			b.onclick = () => {
				view.speed = +b.dataset.speed;
				buildBar();
			};
		bar.querySelector("#bgPause").onclick = () => {
			view.paused = !view.paused;
			buildBar();
		};
		bar.querySelector("#bgStep").onclick = () => {
			view.paused = true;
			advance(STEP);
			buildBar();
		};
		bar.querySelector("#bgZoom").oninput = (e) => {
			view.zoom = +e.target.value;
		};
		bar.querySelector("#bgCompare").onclick = () => {
			view.committed = !view.committed;
			rebake();
			buildBar();
		};
	}

	function buildCloseBar() {
		closeBar.innerHTML = `<b>Close-up</b>${Object.entries(MODES)
			.map(
				([k, name]) =>
					`<button type="button" data-mode="${k}" class="${k === view.mode ? "on" : ""}">${name}</button>`,
			)
			.join("")}
		<label title="Size of the close-up">Size <input id="bgCloseZoom" type="range" min="0.5" max="4" step="0.1" value="${view.closeZoom}"></label>
		<span id="bgPose" style="font-variant-numeric:tabular-nums"></span>`;
		for (const b of closeBar.querySelectorAll("[data-mode]"))
			b.onclick = () => {
				view.mode = b.dataset.mode;
				buildCloseBar();
			};
		closeBar.querySelector("#bgCloseZoom").oninput = (e) => {
			view.closeZoom = +e.target.value;
		};
	}

	// The close-up keeps its own clock, run and paused with the scene's.
	let clock = 0;
	function advance(dt) {
		stage.step(dt);
		clock += dt;
	}

	/** Draw the close-up: each of the character's parts big, side by side, as the atlas holds them. */
	function drawClose() {
		const dpr = devicePixelRatio || 1;
		const w = Math.round(closeCanvas.clientWidth * dpr);
		const h = Math.round(closeCanvas.clientHeight * dpr);
		if (!w || !h) return;
		if (closeCanvas.width !== w || closeCanvas.height !== h) {
			closeCanvas.width = w;
			closeCanvas.height = h;
		}
		const ctx = closeCanvas.getContext("2d");
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = GROUND;
		ctx.fillRect(0, 0, w, h);
		if (!close.length) return;
		const numbers = view.committed
			? boilOf(view.character)
			: tuned[view.character];
		const n = close[0].poses.length;
		const pose = numbers.fps > 0 ? Math.floor(clock * numbers.fps) % n : 0;
		const shown = closeBar.querySelector("#bgPose");
		if (shown)
			shown.textContent =
				view.mode === "play" ? `drawing ${pose + 1} of ${n}` : `${n} drawings`;
		const pad = 8 * dpr;
		const sumW = close.reduce((a, b) => a + b.poses[0].width, 0);
		const maxH = Math.max(...close.map((b) => b.poses[0].height));
		// Every drawing: a grid of n cells, with as many columns as gives the biggest drawings.
		const cells = view.mode === "strip" ? n : 1;
		let cols = 1,
			fit = 0;
		for (let c = 1; c <= cells; c++) {
			const r = Math.ceil(cells / c);
			const f = Math.min(
				(w / c - pad * (close.length + 1)) / sumW,
				(h / r - pad * 2) / maxH,
			);
			if (f > fit) [cols, fit] = [c, f];
		}
		const rows = Math.ceil(cells / cols);
		const s = fit * (view.mode === "strip" ? 1 : view.closeZoom);
		const cw = w / cols,
			ch = h / rows;
		// Every part side by side in a cell, the same scale for all, as the atlas holds them.
		const drawCell = (k, cx, cy, alpha = 1) => {
			let x = cx + (cw - (sumW * s + pad * (close.length - 1))) / 2;
			const y = cy + (ch - maxH * s) / 2;
			ctx.globalAlpha = alpha;
			for (const b of close) {
				const c = b.poses[k % b.poses.length];
				ctx.drawImage(
					c,
					x,
					y + (maxH - c.height) * s,
					c.width * s,
					c.height * s,
				);
				x += c.width * s + pad;
			}
			ctx.globalAlpha = 1;
		};
		ctx.imageSmoothingQuality = "high";
		if (view.mode === "strip")
			for (let k = 0; k < n; k++)
				drawCell(k, (k % cols) * cw, Math.floor(k / cols) * ch);
		else if (view.mode === "onion")
			// Every drawing at once, faint: how far each line travels shows as its spread.
			for (let k = 0; k < n; k++) drawCell(k, 0, 0, Math.max(0.15, 1 / n));
		else drawCell(pose, 0, 0);
	}

	function placeCanvas() {
		const r = sceneBox.getBoundingClientRect();
		const c = canvas.style;
		c.left = `${r.left}px`;
		c.top = `${r.top}px`;
		c.width = `${r.width}px`;
		c.height = `${r.height}px`;
	}

	buildSide();
	buildBar();
	buildCloseBar();
	await rebake();

	let started = false;
	const tick = (dt) => {
		// The title screen resets the core after this page is set up, so the scene starts on the first frame.
		if (!started) {
			started = true;
			stage.set(view.scene);
		}
		placeCanvas();
		if (!view.paused) advance(dt * view.speed);
		drawClose();
		const b = view.committed ? boilOf(view.character) : tuned[view.character];
		note.textContent =
			view.note ||
			`${view.character}: ${b.poses} drawings at ${b.fps} a second, amplitude ${b.amp}. Judge the timing in a normal browser window; the built-in pane is throttled.`;
		return true;
	};
	tick.zoom = () => view.zoom;
	return tick;
}
