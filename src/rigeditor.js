// The rig editor (?rig): cut a traced character into paper pieces, pin them together and key their clips, in the
// browser. On the left of the page the game's own renderer shows the puppet (held in the clip being edited, or
// playing a moment of the real game from src/stage.js); next to it a drawing of the same pieces can be dragged
// to pose them, or to move the cuts and pivots; under both is the clip's timeline. The rig format is described in
// src/rigs.js, and the core poses the pieces (core/src/bones.rs).
//
// Which preset each character plays, and every edit, is kept in this browser with the ?debug values (key "rigs"),
// so ?debug&rig=enable plays with them. "Download" gives the rig file for assets/rigs/, and "Copy rigs.json" the manifest
// with the presets picked here, which is how a choice becomes the game's.
import { BAKE } from "./characters.js";
import { sendBoil, tunedBoil } from "./boilgallery.js";
import { RIGS } from "./content.js";
import { ANIM, ANIM_FLOATS } from "./data.js";
import {
	CLIP_ABOUT,
	CLIPS,
	EASES,
	KEY_REST,
	LOOPED,
	loadRigs,
	MAX_BONES,
	SEAMS,
	sampleKeys,
	sendRigs,
	validateRig,
} from "./rigs.js";
import { createStage, SCENES } from "./stage.js";

const INK = "#2b2622";
const FAINT = "#b9ae95";
const GROUND = "#f6f0df";
const GREEN = "#2f6b5a";
const RED = "#b5402a";
const SPEEDS = [1, 0.5, 0.25];
const TOOLS = {
	turn: [
		"Turn",
		"Drag a piece to turn it about its pivot. Hold Shift to move it instead.",
		"Drag a piece to turn it at the playhead; Shift moves it.",
	],
	move: [
		"Move",
		"Drag a piece to shift it.",
		"Drag a piece to shift it at the playhead.",
	],
	cut: [
		"Cut",
		"Change the pieces: drag a corner of the selected piece's cut or its pivot, click an edge to add a corner, Alt-click a corner to remove it. Draw a cut well outside the drawing's outline, so it takes the paper margin too.",
		"Drag a corner or the pivot; click an edge to add a corner, Alt-click one to remove it.",
	],
};
/** A key's sliders: [min, max, step, label, what it is]. */
const KEY_RANGES = {
	rot: [
		-180,
		180,
		0.5,
		"Turn (deg)",
		"Turn about the pivot, in degrees, clockwise on the drawing as traced",
	],
	x: [-150, 150, 0.5, "Move x", "Shift sideways, in the drawing's units"],
	y: [-150, 150, 0.5, "Move y", "Shift down, in the drawing's units"],
	sx: [0.2, 2, 0.01, "Stretch x", "Stretch sideways (1: as drawn)"],
	sy: [0.2, 2, 0.01, "Stretch y", "Stretch upwards (1: as drawn)"],
};
/** How long the game takes over a clip, shown beside its length. */
const CLIP_TIMING = {
	idle: "Loops in real time, at this length.",
	walk: "Loops in real time, at this length. One loop is two steps.",
	hurt: "Plays in real time from the hit.",
};
const STRETCHED =
	"The game stretches this clip to fit the action, so the length only spaces its keys.";
/** How far above a puppet's feet the game view looks, in world units. */
const LOOK_UP = 28;
/** How long a message stays in the bar, in milliseconds. */
const NOTE_MS = 8000;
const clone = (v) => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const round = (v, step = 0.1) => Math.round(v / step) * step;
const tidyNumber = (v) => Math.round(v * 1000) / 1000;
const esc = (s) =>
	String(s ?? "").replace(
		/[&<>"]/g,
		(c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
	);

/**
 * Which preset each jointed rig plays with what ?rig saved in this browser (`saved`: the ?debug store's "rigs"),
 * as `bakeCharacters` takes it: by rig name, an edited preset, another preset's id, or null for one sheet. Rigs
 * that play what assets/rigs.json says are left out.
 */
export async function tunedRigs(saved) {
	const out = {};
	if (!saved) return out;
	const { manifest } = await loadRigs();
	for (const [rig, m] of Object.entries(manifest)) {
		const pick = saved.pick && rig in saved.pick ? saved.pick[rig] : m.preset;
		const edited = (saved.presets?.[m.rig] ?? []).find((p) => p.id === pick);
		if (edited) out[rig] = edited;
		else if (pick !== m.preset) out[rig] = pick;
	}
	return out;
}

/** Set up the page. `game` gives the core, the canvas and the renderer. Returns the frame tick. */
export async function addRigEditor(store, game) {
	const { core, canvas, renderer } = game;
	const { manifest, files } = await loadRigs();
	const rigNames = Object.keys(manifest).filter(
		(n) => files[manifest[n].rig] && RIGS.some((r) => r.name === n),
	);
	const rigId = (name) => RIGS.find((r) => r.name === name).id;
	const saved = store.load().rigs ?? {};
	/** Each rig file's presets as edited here: the file's, then this browser's changes and additions. */
	const work = {};
	for (const [f, file] of Object.entries(files)) {
		work[f] = clone(file.presets);
		for (const p of saved.presets?.[f] ?? []) {
			const i = work[f].findIndex((q) => q.id === p.id);
			if (i >= 0) work[f][i] = clone(p);
			else work[f].push(clone(p));
		}
	}
	const fileOf = (rig) => manifest[rig].rig;
	/** The preset id each rig plays, or null for one sheet. */
	const pick = {};
	for (const r of rigNames) {
		const want =
			saved.pick && r in saved.pick ? saved.pick[r] : manifest[r].preset;
		pick[r] =
			want === null || work[fileOf(r)].some((p) => p.id === want)
				? want
				: manifest[r].preset;
	}
	const view = {
		rig: rigNames[0],
		bone: null,
		clip: "idle",
		t: 0,
		playing: true,
		speed: 1,
		tool: "turn",
		// "hold": the puppet held in the clip; otherwise a scene of src/stage.js.
		show: "hold",
		zoom: 0.4,
		explode: 0,
		note: "",
		// The rarely used settings: closed until asked for. The Cut tool opens the piece's.
		openPreset: false,
		openCut: false,
		// The drawing's view: pixels per world unit, and the world point at its middle. Null: fit the puppet.
		cam: null,
	};
	const stage = createStage(core, () => {});
	const presetOf = (rig) =>
		work[fileOf(rig)].find((p) => p.id === pick[rig]) ?? null;
	const preset = () => presetOf(view.rig);
	const inFile = (p) =>
		files[fileOf(view.rig)].presets.find((q) => q.id === p.id) ?? null;
	const bone = () => preset()?.bones.find((b) => b.id === view.bone) ?? null;
	const clip = () => preset()?.clips?.[view.clip] ?? null;
	const clipLen = () => clip()?.len ?? 1;
	const looped = () => LOOPED.includes(view.clip);

	function save() {
		const all = store.load();
		const presets = {};
		for (const f of Object.keys(work)) {
			const edited = work[f].filter(
				(p) =>
					!same(
						p,
						files[f].presets.find((q) => q.id === p.id),
					),
			);
			if (edited.length) presets[f] = edited;
		}
		const picks = Object.fromEntries(
			rigNames
				.filter((r) => pick[r] !== manifest[r].preset)
				.map((r) => [r, pick[r]]),
		);
		if (Object.keys(presets).length || Object.keys(picks).length)
			all.rigs = { pick: picks, presets };
		else delete all.rigs;
		store.save(all);
	}

	/** What the last bake made of the rig on show (its bones laid out, their images), or null for one sheet. */
	let baked = null;
	let baking = false,
		again = false;
	async function rebake() {
		if (baking) {
			again = true;
			return;
		}
		baking = true;
		do {
			again = false;
			await renderer.rebake(
				{ ...BAKE },
				tunedBoil(store.load().boil),
				Object.fromEntries(rigNames.map((r) => [r, presetOf(r)])),
			);
			sendBoil(core, renderer);
			baked = renderer.rigs.list.find((r) => r.name === view.rig) ?? null;
		} while (again);
		baking = false;
	}
	/** After a change to keys or timing: the pieces are the same, so only the core needs to hear. */
	function keysChanged() {
		stale = true;
		save();
		sendRigs(core, renderer.rigs.list);
	}
	/** After a change to the pieces themselves (cuts, pivots, order, seams): bake them again. */
	function shapeChanged() {
		save();
		rebake();
	}

	// Undo: the rig file's presets and the pick, as they were before each change.
	const undone = [];
	function snap() {
		undone.push({
			rig: view.rig,
			presets: JSON.stringify(work[fileOf(view.rig)]),
			pick: pick[view.rig],
		});
		if (undone.length > 100) undone.shift();
		stale = true;
	}
	function undo() {
		const u = undone.pop();
		if (!u) return say("Nothing to undo.");
		work[fileOf(u.rig)] = JSON.parse(u.presets);
		pick[u.rig] = u.pick;
		if (u.rig !== view.rig) showRig(u.rig);
		shapeChanged();
		buildAll();
	}
	let noteTimer = 0;
	const say = (msg) => {
		view.note = msg;
		clearTimeout(noteTimer);
		noteTimer = setTimeout(() => {
			view.note = "";
		}, NOTE_MS);
	};
	/** Where the game's view looks while a scene plays, and the scene's time it was last set at. */
	let eye = null,
		eyeAt = 0;
	/** Who the scene's other character is, while it stands too far from the edited one to be in the view with it. */
	let unseen = "";
	/** Show the puppet held in the clip ("hold") or a scene of src/stage.js. */
	function setShow(show) {
		view.show = show;
		view.note = "";
		eye = null;
		unseen = "";
		stage.set(show === "hold" ? holdScene() : show);
	}
	/** Edit another character. */
	function showRig(rig) {
		for (const r of rigNames) {
			core.jr_rig_preview(rigId(r), -1, 0);
			core.jr_rig_still(rigId(r), 0);
		}
		view.rig = rig;
		view.bone = null;
		view.cam = null;
		setShow("hold");
	}
	function setPlaying(on) {
		if (view.playing === on) return;
		view.playing = on;
		buildBar();
	}
	function setTool(tool) {
		view.tool = tool;
		view.openCut = tool === "cut";
		buildTools();
		buildSide();
	}

	const style = document.createElement("style");
	style.textContent = `.screen, #hud { display: none !important; }
	#numbers { z-index: 60; }
	#game { right: auto !important; bottom: auto !important; z-index: 55; border-radius: 4px; }
	#rg { position: fixed; inset: 12px; z-index: 50; display: grid; grid-template-columns: minmax(22em, 25em) 1fr; gap: 10px;
	  font: 12px system-ui, sans-serif; color: ${INK}; }
	#rg .rg-card { background: #fffdf6ee; border: 1px solid ${FAINT}; border-radius: 6px; padding: 6px 10px; }
	#rg button { all: unset; cursor: pointer; padding: 1px 7px; border: 1px solid ${FAINT}; border-radius: 4px; background: #fffdf6; }
	#rg button::before, #rg button::after { content: none; }
	#rg button:focus-visible { outline: 2px solid ${GREEN}; }
	#rg button.on { background: ${GREEN}; color: #fffdf6; border-color: ${GREEN}; }
	#rg button:disabled { opacity: 0.45; cursor: default; }
	#rg .rg-buttons { display: flex; flex-wrap: wrap; gap: 4px; margin-bottom: 4px; align-items: center; }
	#rg input[type=text], #rg input[type=number], #rg select { font: inherit; color: inherit; background: #fffdf6; border: 1px solid ${FAINT};
	  border-radius: 4px; padding: 0 4px; min-width: 0; box-sizing: border-box; }
	#rg input[type=number] { width: 5em; }
	#rg input[type=range], #rg input[type=checkbox] { accent-color: ${GREEN}; margin: 0; }
	#rg input[type=checkbox] { vertical-align: middle; }
	#rgBar label, #rgTools label, #rgTime label { display: inline-flex; align-items: center; gap: 4px; }
	#rgSide { overflow: auto; display: flex; flex-direction: column; gap: 8px; }
	/* A shade at the edge the column goes on beyond: the first two layers scroll with it and cover the shade at its ends. */
	#rg #rgSide { background: linear-gradient(#fffdf6 50%, #fffdf600) top / 100% 28px no-repeat local,
	  linear-gradient(#fffdf600, #fffdf6 50%) bottom / 100% 28px no-repeat local,
	  linear-gradient(#2b262233, #2b262200) top / 100% 12px no-repeat scroll,
	  linear-gradient(#2b262200, #2b262233) bottom / 100% 12px no-repeat scroll, #fffdf6; }
	#rgSide section { border-top: 1px solid ${FAINT}; padding-top: 4px; }
	#rgSide section:first-child { border-top: none; }
	#rgSide h3 { font: 600 13px system-ui, sans-serif; margin: 4px 0 3px; color: ${GREEN}; }
	#rgSide .about { margin: 0 0 4px; color: #7a6f5c; }
	#rgSide details { margin: 2px 0 4px; }
	#rgSide summary { cursor: pointer; color: ${GREEN}; width: fit-content; }
	#rgSide summary:focus-visible { outline: 2px solid ${GREEN}; border-radius: 2px; }
	#rgSide details[open] { border-left: 2px solid ${FAINT}; padding-left: 8px; }
	#rgSide details[open] summary { margin-bottom: 4px; }
	#rgSide .row { display: grid; grid-template-columns: 6.5em minmax(4em, 1fr) 5em; gap: 6px; align-items: center; margin-bottom: 2px; }
	#rgSide .row.wide { grid-template-columns: 6.5em 1fr; }
	#rgSide .row input[type=range] { width: 100%; min-width: 0; margin: 0; }
	#rgSide .row input[type=text], #rgSide .row select { width: 100%; }
	#rgSide .tuned::after { content: " •"; color: ${RED}; }
	#rgSide button.on.tuned::after { color: #fffdf6; }
	#rgMain { display: grid; grid-template-rows: auto 1fr auto; gap: 8px; min-width: 0; min-height: 0; }
	#rgViews { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; min-height: 0; }
	#rgBar { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
	#rgBar input[type=range] { width: 6em; }
	#rgScene { min-height: 200px; }
	#rgDraw { display: flex; flex-direction: column; gap: 4px; min-height: 200px; }
	#rgCanvas { flex: 1; min-height: 0; width: 100%; border-radius: 4px; touch-action: none; cursor: crosshair; }
	#rgNote { color: #7a6f5c; font-variant-numeric: tabular-nums; }
	#rgTime { max-height: 36vh; display: flex; flex-direction: column; }
	#rgTime .rg-buttons { margin: 0 0 3px; }
	#rgTime .about { margin: 0; color: #7a6f5c; }
	#rgTools .about { color: #7a6f5c; margin-left: 4px; }
	#rgTime .gap { flex: 1; }
	#rgTrackBox { overflow: auto; min-height: 0; padding-right: 8px; }
	#rgTracks { position: relative; }
	#rgTracks .track { display: grid; grid-template-columns: 7em 1fr; gap: 12px; align-items: center; height: 20px; }
	#rgTracks .track > button { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 0 5px; }
	#rgTracks .lane { position: relative; height: 14px; background: #efe7d2; border-radius: 3px; cursor: pointer; }
	#rgTracks .ruler .lane { background: none; border-bottom: 1px solid ${FAINT}; border-radius: 0; }
	#rgTracks .tick { position: absolute; top: 0; bottom: 0; border-left: 1px solid ${FAINT}; padding-left: 2px; font-size: 11px; line-height: 14px; color: #7a6f5c; pointer-events: none; }
	#rgTracks .tick.end { right: 0; border-left: none; border-right: 1px solid ${FAINT}; padding: 0 2px 0 0; }
	#rgTracks .key { position: absolute; top: 2px; width: 10px; height: 10px; margin-left: -5px; background: ${INK}; transform: rotate(45deg) scale(0.8);
	  cursor: ew-resize; border-radius: 1px; }
	#rgTracks .key.on { background: ${RED}; }
	#rgHead { position: absolute; top: 4px; bottom: 0; width: 0; border-left: 2px solid ${RED}; pointer-events: none; }
	@media (max-width: 900px) { #rgViews { grid-template-columns: 1fr; grid-template-rows: 1fr 1fr; } }
	@media (max-width: 720px) { #rg { grid-template-columns: 1fr; grid-template-rows: 60vh auto; overflow: auto; } }`;
	document.head.append(style);
	const root = document.createElement("div");
	root.id = "rg";
	root.innerHTML = `<div class="rg-card" id="rgSide" aria-label="Rig settings"></div>
	<div id="rgMain">
	  <div class="rg-card"><div id="rgBar"></div><div id="rgNote"></div></div>
	  <div id="rgViews">
	    <div class="rg-card" id="rgScene" aria-label="The puppet in the game's renderer"></div>
	    <div class="rg-card" id="rgDraw"><div id="rgTools" class="rg-buttons"></div>
	      <canvas id="rgCanvas" tabindex="0" aria-label="The puppet's pieces, to pose and cut"></canvas></div>
	  </div>
	  <div class="rg-card" id="rgTime" aria-label="Timeline"></div>
	</div>`;
	document.body.append(root);
	const side = root.querySelector("#rgSide");
	const bar = root.querySelector("#rgBar");
	const note = root.querySelector("#rgNote");
	const sceneBox = root.querySelector("#rgScene");
	const tools = root.querySelector("#rgTools");
	const draw = root.querySelector("#rgCanvas");
	const time = root.querySelector("#rgTime");

	// ------------------------------------------------------------------ keys

	const ensureClip = () => {
		const p = preset();
		p.clips ??= {};
		p.clips[view.clip] ??= { len: looped() ? 1 : 0.4, keys: {} };
		p.clips[view.clip].keys ??= {};
		return p.clips[view.clip];
	};
	const keysOf = (id) => clip()?.keys?.[id] ?? [];
	const keyAt = (id, t = view.t) =>
		keysOf(id).find((k) => Math.abs(k.t - t) < 2e-3) ?? null;
	/** A key without the numbers that are at rest, so the file stays short. */
	function tidy(k) {
		for (const f of Object.keys(KEY_REST)) {
			if (k[f] === undefined) continue;
			k[f] = tidyNumber(k[f]);
			if (k[f] === KEY_REST[f]) delete k[f];
		}
		k.t = tidyNumber(k.t);
		return k;
	}
	/** The selected bone's key at the playhead, made from the pose it has there if it has none. */
	function ensureKey(id = view.bone) {
		const c = ensureClip();
		c.keys[id] ??= [];
		const list = c.keys[id];
		let k = keyAt(id);
		if (k) return k;
		const t = Math.min(c.len, Math.max(0, tidyNumber(view.t)));
		const before = [...list].reverse().find((o) => o.t <= t);
		k = {
			t,
			...sampleKeys(list, t, c.len, looped()),
			ease: before?.ease ?? list[0]?.ease ?? "smooth",
		};
		list.push(tidy(k));
		list.sort((a, b) => a.t - b.t);
		buildTimeline();
		return k;
	}
	/** The pose a bone has at the playhead, as a key's numbers. */
	const poseOf = (id) => sampleKeys(keysOf(id), view.t, clipLen(), looped());

	// ------------------------------------------------------------------ the side panel

	const rowNumber = (id, label, value, title, attrs = "", after = "") =>
		`<div class="row wide" title="${esc(title)}"><label for="${id}">${label}</label><span><input id="${id}" type="number" value="${value}" ${attrs}> ${after}</span></div>`;

	function buildSide() {
		const p = preset();
		const list = work[fileOf(view.rig)];
		const b = bone();
		const edited = (q) => !same(q, inFile(q));
		side.innerHTML = `<section><h3>Character</h3>
		<div class="rg-buttons">${rigNames
			.map(
				(r) =>
					`<button type="button" data-rig="${r}" class="${r === view.rig ? "on" : ""}" title="${esc(`${r}: assets/rigs/${fileOf(r)}.json`)}">${r}</button>`,
			)
			.join("")}</div></section>
		<section><h3>Preset</h3>
		<p class="about">Pick the one this character plays. A dot marks one with changes not yet in assets/rigs/${fileOf(view.rig)}.json.</p>
		<div class="rg-buttons">${list
			.map(
				(q) =>
					`<button type="button" data-preset="${esc(q.id)}" class="${q.id === pick[view.rig] ? "on" : ""} ${edited(q) ? "tuned" : ""}" title="${esc(q.about ?? "")}">${esc(q.name)}</button>`,
			)
			.join("")}
		<button type="button" data-preset="" class="${p ? "" : "on"}" title="No rig: the character as one sheet of paper, as before">One sheet</button></div>
		${
			p
				? `<p class="about">${esc(p.about ?? "")}</p>
		<details data-open="openPreset" ${view.openPreset ? "open" : ""}><summary>Preset settings</summary>
		<div class="row wide"><label for="rgName">Name</label><input id="rgName" type="text" value="${esc(p.name)}"></div>
		<div class="row wide" title="What this preset is like, for whoever picks one"><label for="rgAbout">About</label><input id="rgAbout" type="text" value="${esc(p.about ?? "")}"></div>
		<div class="row wide" title="How the pieces meet. cut: the rest and every piece that sticks out has its own paper margin, like pieces pinned together. joined: only the drawing's outline has it, so the drawing bends at the cuts as one sheet."><label for="rgSeams">Seams</label>
		  <select id="rgSeams">${SEAMS.map((s) => `<option ${s === (p.seams ?? "cut") ? "selected" : ""}>${s}</option>`).join("")}</select></div>
		${rowNumber("rgFps", "Poses a second", p.fps ?? 0, "Above 0 the puppet holds each pose, like stop motion (8 to 12 reads as hand-made). 0 moves smoothly.", 'min="0" max="60" step="1"', "0 = smooth")}
		<p class="about">Above 0, idle, walk and hurt hold each pose in real time. The clips the game stretches (wind-up, strike, recover, die, roll) show as many held poses as their real time allows and end on the clip's last pose: a 0.18 s strike at 8 a second shows only that one.</p>
		${rowNumber("rgFlat", "Whole-sheet motion (0–1)", p.flat ?? 0, "How much of the game's own whole-puppet motion stays under the clips: the tilt, the shift, the waddle (0 to 1). Squash is left to the clips.", 'min="0" max="1" step="0.05"', "0 = clips only")}
		<div class="rg-buttons">
		  <button type="button" id="rgDup" title="A copy of this preset to change freely">Duplicate</button>
		  ${inFile(p) ? `<button type="button" id="rgRevert" ${edited(p) ? "" : "disabled"} title="Back to what the rig file has">Reset preset</button>` : `<button type="button" id="rgDrop" title="Remove this added preset">Delete preset</button>`}
		</div></details>`
				: `<p class="about">One sheet: no pieces, the poses the game had before rigs.</p>`
		}</section>
		${
			p
				? `<section><h3>Pieces</h3>
		<p class="about">Each piece is cut out of the drawing and pinned to its parent at its pivot. Click one here or in the drawing. Up to ${MAX_BONES}.</p>
		<div class="rg-buttons">${p.bones
			.map(
				(o) =>
					`<button type="button" data-bone="${esc(o.id)}" class="${o.id === view.bone ? "on" : ""}" title="${o.rest ? "The rest: everything no other piece cut out" : `Pinned to ${o.parent ?? "nothing"}`}">${esc(o.id)}</button>`,
			)
			.join("")}
		  <button type="button" id="rgAddBone" ${p.bones.length >= MAX_BONES ? "disabled" : ""} title="A new piece: a square cut to drag into shape with the Cut tool">+ Add</button></div>
		${
			b
				? `<details data-open="openCut" ${view.openCut ? "open" : ""}><summary>Settings of ${esc(b.id)}: pinned to, layer, pivot</summary>
		<div class="row wide"><label for="rgBoneId">Name</label><input id="rgBoneId" type="text" value="${esc(b.id)}"></div>
		<div class="row wide" title="The piece it is pinned to and moves with"><label for="rgParent">Pinned to</label>
		  <select id="rgParent"><option value="">nothing</option>${p.bones
				.filter((o) => o.id !== b.id)
				.map(
					(o) =>
						`<option ${o.id === b.parent ? "selected" : ""}>${esc(o.id)}</option>`,
				)
				.join("")}</select></div>
		${rowNumber("rgZ", "Layer", b.z ?? 0, "Where it lies in the stack: higher is in front. Where two cuts overlap, the piece in front keeps the lines.", 'step="1"')}
		<div class="row wide" title="The point it turns about, in the drawing's units. Drag it with the Cut tool."><label>Pivot</label><span>
		  <input id="rgPivotX" type="number" step="1" value="${b.pivot[0]}"> <input id="rgPivotY" type="number" step="1" value="${b.pivot[1]}"></span></div>
		${
			b.rest
				? `<p class="about">This is the rest: it carries everything no other piece cut out, and its paper runs under them all.</p>`
				: `<div class="row wide" title="For a piece that sticks out of the drawing (an ear, a tail): nothing of the sheet stays under it but a round tab of this radius at its pivot. Without it the rest keeps the piece's shape as plain paper, which suits a piece inside the drawing (a face)."><label for="rgTabOn">Sticks out</label><span>
		  <input id="rgTabOn" type="checkbox" ${b.tab !== undefined ? "checked" : ""}> tab <input id="rgTab" type="number" min="0" step="1" value="${b.tab ?? 20}" ${b.tab !== undefined ? "" : "disabled"}></span></div>`
		}
		<div class="rg-buttons">
		  ${b.rest ? "" : `<button type="button" id="rgRest" title="Make this piece the rest instead: it loses its cut">Make it the rest</button>`}
		  <button type="button" id="rgDelBone" ${p.bones.length > 1 ? "" : "disabled"} title="Remove this piece; what it carried goes back to the rest">Delete piece</button></div></details>`
				: `<p class="about">No piece selected.</p>`
		}</section>
		<section id="rgKeyBox"></section>`
				: ""
		}
		<section><h3>Keep</h3>
		<p class="about">Changes stay in this browser and play in <span style="white-space:nowrap">?debug&amp;rig=enable</span>. To make them the game's, put the files in the repository.</p>
		<div class="rg-buttons">
		  <button type="button" id="rgDownload" title="Save assets/rigs/${fileOf(view.rig)}.json with every preset as edited here">Download ${fileOf(view.rig)}.json</button>
		  <button type="button" id="rgCopy" title="Copy the same file's text">Copy it</button>
		  <button type="button" id="rgCopyPick" title="Copy assets/rigs.json with the preset picked here for each character">Copy rigs.json</button>
		  <button type="button" id="rgResetAll" title="Forget every change and pick made here">Reset all</button>
		  <button type="button" id="rgGame" title="Play the game with these rigs">Play with these</button>
		</div></section>`;

		for (const el of side.querySelectorAll("details"))
			el.querySelector("summary").onclick = () => {
				view[el.dataset.open] = !el.open;
			};
		for (const el of side.querySelectorAll("[data-rig]"))
			el.onclick = () => {
				showRig(el.dataset.rig);
				rebake();
				buildAll();
			};
		for (const el of side.querySelectorAll("[data-preset]"))
			el.onclick = () => {
				snap();
				pick[view.rig] = el.dataset.preset || null;
				view.bone = null;
				shapeChanged();
				buildAll();
			};
		for (const el of side.querySelectorAll("[data-bone]"))
			el.onclick = () => {
				view.bone = el.dataset.bone;
				buildSide();
				buildTimeline();
			};
		const on = (sel, event, fn) => {
			const el = side.querySelector(sel);
			if (el) el[event] = (e) => fn(el, e);
		};
		on("#rgName", "onchange", (el) => {
			snap();
			p.name = el.value || p.id;
			save();
			buildSide();
		});
		on("#rgAbout", "onchange", (el) => {
			snap();
			p.about = el.value;
			save();
			buildSide();
		});
		on("#rgSeams", "onchange", (el) => {
			snap();
			p.seams = el.value;
			shapeChanged();
		});
		on("#rgFps", "onchange", (el) => {
			snap();
			p.fps = Math.max(0, +el.value || 0);
			keysChanged();
			buildTimeline();
		});
		on("#rgFlat", "onchange", (el) => {
			snap();
			p.flat = Math.min(1, Math.max(0, +el.value || 0));
			keysChanged();
		});
		on("#rgDup", "onclick", () => {
			snap();
			const copy = clone(p);
			let n = 2;
			while (list.some((q) => q.id === `${p.id}-${n}`)) n++;
			copy.id = `${p.id}-${n}`;
			copy.name = `${p.name} ${n}`;
			list.push(copy);
			pick[view.rig] = copy.id;
			shapeChanged();
			buildAll();
		});
		on("#rgRevert", "onclick", () => {
			snap();
			list[list.indexOf(p)] = clone(inFile(p));
			shapeChanged();
			buildAll();
		});
		on("#rgDrop", "onclick", () => {
			snap();
			list.splice(list.indexOf(p), 1);
			pick[view.rig] = manifest[view.rig].preset;
			shapeChanged();
			buildAll();
		});
		on("#rgAddBone", "onclick", () => {
			snap();
			let n = p.bones.length + 1;
			while (p.bones.some((o) => o.id === `piece${n}`)) n++;
			// A square in the middle of what the rig shows, to drag into shape.
			const [cx, cy] = baked ? toDrawing([0, 0]) : [100, 100];
			const r = baked ? 12 / baked.scale : 40;
			p.bones.push({
				id: `piece${n}`,
				parent: p.bones.find((o) => o.rest)?.id ?? p.bones[0]?.id ?? null,
				pivot: [Math.round(cx), Math.round(cy + r)],
				z: Math.max(0, ...p.bones.map((o) => o.z ?? 0)) + 1,
				cut: [
					[
						[cx - r, cy - r],
						[cx + r, cy - r],
						[cx + r, cy + r],
						[cx - r, cy + r],
					].map((q) => q.map(Math.round)),
				],
			});
			view.bone = `piece${n}`;
			view.tool = "cut";
			view.openCut = true;
			shapeChanged();
			buildAll();
		});
		on("#rgBoneId", "onchange", (el) => {
			const id = el.value.trim();
			if (!id || p.bones.some((o) => o.id === id)) return buildSide();
			snap();
			for (const o of p.bones) if (o.parent === b.id) o.parent = id;
			for (const c of Object.values(p.clips ?? {}))
				if (c.keys?.[b.id]) {
					c.keys[id] = c.keys[b.id];
					delete c.keys[b.id];
				}
			b.id = view.bone = id;
			shapeChanged();
			buildAll();
		});
		on("#rgParent", "onchange", (el) => {
			// A piece cannot be pinned to one that is pinned to it.
			let up = p.bones.find((o) => o.id === el.value);
			while (up && up.id !== b.id) up = p.bones.find((o) => o.id === up.parent);
			if (up) {
				say(
					"That piece is pinned to this one, so this one cannot be pinned to it.",
				);
				return buildSide();
			}
			snap();
			b.parent = el.value || null;
			shapeChanged();
			buildSide();
		});
		on("#rgZ", "onchange", (el) => {
			snap();
			b.z = +el.value || 0;
			shapeChanged();
		});
		const pivot = () => {
			snap();
			b.pivot = [
				+side.querySelector("#rgPivotX").value || 0,
				+side.querySelector("#rgPivotY").value || 0,
			];
			shapeChanged();
		};
		on("#rgPivotX", "onchange", pivot);
		on("#rgPivotY", "onchange", pivot);
		on("#rgTabOn", "onchange", (el) => {
			snap();
			if (el.checked) b.tab = +side.querySelector("#rgTab").value || 0;
			else delete b.tab;
			shapeChanged();
			buildSide();
		});
		on("#rgTab", "onchange", (el) => {
			snap();
			b.tab = Math.max(0, +el.value || 0);
			shapeChanged();
		});
		on("#rgRest", "onclick", () => {
			snap();
			for (const o of p.bones)
				if (o.rest) {
					// The old rest needs a cut of its own: start it from this piece's.
					delete o.rest;
					o.cut = clone(b.cut);
				}
			b.rest = true;
			delete b.cut;
			delete b.tab;
			shapeChanged();
			buildAll();
		});
		on("#rgDelBone", "onclick", () => {
			snap();
			for (const o of p.bones)
				if (o.parent === b.id) o.parent = b.parent ?? null;
			for (const c of Object.values(p.clips ?? {})) delete c.keys?.[b.id];
			p.bones.splice(p.bones.indexOf(b), 1);
			view.bone = null;
			shapeChanged();
			buildAll();
		});
		on("#rgDownload", "onclick", download);
		on("#rgCopy", "onclick", () =>
			copyText(
				fileText(),
				`Copied: save it as assets/rigs/${fileOf(view.rig)}.json.`,
			),
		);
		on("#rgCopyPick", "onclick", () =>
			copyText(
				`${JSON.stringify(
					Object.fromEntries(
						Object.entries(manifest).map(([r, m]) => [
							r,
							{ ...m, preset: r in pick ? pick[r] : m.preset },
						]),
					),
					null,
					"\t",
				)}\n`,
				"Copied: save it as assets/rigs.json. A preset added here must be in its rig file too.",
			),
		);
		on("#rgResetAll", "onclick", () => {
			snap();
			for (const f of Object.keys(work)) work[f] = clone(files[f].presets);
			for (const r of rigNames) pick[r] = manifest[r].preset;
			view.bone = null;
			shapeChanged();
			buildAll();
		});
		on("#rgGame", "onclick", () => {
			location.search = "?debug&rig=enable";
		});
		buildKey();
	}

	/** The selected piece's pose at the playhead: its numbers and the ease to its next key. `refresh` fills it in. */
	function buildKey() {
		const box = side.querySelector("#rgKeyBox");
		stale = true;
		if (!box) return;
		const b = bone();
		if (!b) {
			box.innerHTML = `<h3>Pose</h3><p class="about">Select a piece to pose it.</p>`;
			return;
		}
		box.innerHTML = `<h3>Pose of ${esc(b.id)}</h3>
		<p class="about" id="rgKeyState"></p>
		${Object.entries(KEY_RANGES)
			.map(
				([f, [min, max, step, label, help]]) =>
					`<div class="row" title="${esc(help)}"><label for="rgKey_${f}">${label}</label>
			<input id="rgKey_${f}" data-key="${f}" type="range" min="${min}" max="${max}" step="${step}">
			<input data-key-number="${f}" type="number" step="${step}" aria-label="${label}"></div>`,
			)
			.join("")}
		<p class="about">Move: drawing units. Stretch: 1 is as drawn.</p>
		<div class="row wide" title="How this key's pose becomes the next key's. hold: it stays until the next key. back: it overshoots the next key and settles."><label for="rgEase">Ease</label>
		  <select id="rgEase">${EASES.map((e) => `<option>${e}</option>`).join("")}</select></div>
		<div class="rg-buttons">
		  <button type="button" id="rgKeyRest" title="Put this piece back as drawn, at this time">At rest</button>
		  <button type="button" id="rgPoseCopy" title="Remember every piece's pose at this time">Copy pose</button>
		  <button type="button" id="rgPosePaste" ${copied ? "" : "disabled"} title="Key every piece here with the remembered pose">Paste pose</button>
		</div>`;
		const setField = (f, v) => {
			setPlaying(false);
			if (!gesture) snap();
			gesture = true;
			const key = ensureKey();
			key[f] = v;
			tidy(key);
			keysChanged();
		};
		// Taking hold of a control stops the clip, so the change lands on the time it was made at.
		for (const el of box.querySelectorAll("[data-key]")) {
			el.onpointerdown = () => setPlaying(false);
			el.oninput = () => setField(el.dataset.key, +el.value);
			el.onchange = () => {
				gesture = false;
			};
		}
		for (const el of box.querySelectorAll("[data-key-number]")) {
			el.oninput = () => {
				setPlaying(false);
				typing = el;
			};
			el.onblur = () => {
				typing = null;
				stale = true;
			};
			el.onchange = () => {
				typing = null;
				gesture = false;
				setField(el.dataset.keyNumber, +el.value || 0);
				gesture = false;
			};
		}
		const ease = box.querySelector("#rgEase");
		ease.onpointerdown = () => setPlaying(false);
		ease.onchange = () => {
			const k = keyAt(b.id);
			if (!k) return;
			snap();
			k.ease = ease.value;
			keysChanged();
		};
		box.querySelector("#rgKeyRest").onclick = () => {
			setPlaying(false);
			snap();
			const key = ensureKey();
			for (const f of Object.keys(KEY_REST)) delete key[f];
			keysChanged();
		};
		box.querySelector("#rgPoseCopy").onclick = () => {
			copied = Object.fromEntries(
				preset().bones.map((o) => [o.id, poseOf(o.id)]),
			);
			say(
				"Pose remembered: move the playhead (or pick another clip) and paste it.",
			);
			buildKey();
		};
		box.querySelector("#rgPosePaste").onclick = () => {
			setPlaying(false);
			snap();
			for (const o of preset().bones) {
				if (!copied[o.id]) continue;
				Object.assign(ensureKey(o.id), copied[o.id]);
				tidy(keyAt(o.id));
			}
			keysChanged();
			buildTimeline();
		};
		refresh();
	}
	/** Something `refresh` shows may have changed, other than the playhead. */
	let stale = true;
	/** The playhead `refresh` last showed. */
	let shownT = -1;
	/** The number field being typed in, which must keep what was typed. */
	let typing = null;
	/**
	 * Bring what depends on the playhead up to date, in place: the pose's numbers, whether it is on a key, the key
	 * buttons and the highlighted key. It runs every frame, so it does nothing while nothing changed, and leaves
	 * every element standing, since one may be held by the pointer.
	 */
	function refresh() {
		if (!stale && view.t === shownT) return;
		stale = false;
		shownT = view.t;
		const b = bone();
		const k = b ? keyAt(b.id) : null;
		for (const dot of time.querySelectorAll("[data-key-of]")) {
			const at = keysOf(dot.dataset.keyOf)[+dot.dataset.i];
			dot.classList.toggle("on", !!k && at === k);
		}
		const enable = (id, on) => {
			const el = root.querySelector(id);
			if (el && el.disabled === on) el.disabled = !on;
		};
		enable("#rgUndo", undone.length > 0);
		enable("#rgKeyAdd", !!b && !k);
		enable("#rgKeyDel", !!k);
		enable("#rgEase", !!k);
		const state = side.querySelector("#rgKeyState");
		if (!b || !state) return;
		const text = k
			? "On a key."
			: "Between keys: a change adds a key here. The ease shown is the key before's, and is set on a key.";
		if (state.textContent !== text) state.textContent = text;
		const ease = side.querySelector("#rgEase");
		// Between keys the piece is on its way from the key before, round from the last one in a loop.
		const list = keysOf(b.id);
		const from =
			k ??
			[...list].reverse().find((o) => o.t <= view.t) ??
			(looped() ? list[list.length - 1] : list[0]);
		const kind = from?.ease ?? "linear";
		if (ease.value !== kind) ease.value = kind;
		// On a key, its own numbers: the playhead can be a hair beside it.
		const pose = k ? { ...KEY_REST, ...k } : poseOf(b.id);
		for (const f of Object.keys(KEY_RANGES)) {
			const v = String(tidyNumber(pose[f]));
			for (const el of side.querySelectorAll(
				`[data-key="${f}"], [data-key-number="${f}"]`,
			))
				if (el !== typing && el.value !== v) el.value = v;
		}
	}
	/** A pose remembered by "Copy pose": each bone's numbers by id. */
	let copied = null;
	/** A slider is being dragged: its moves are one change to undo. */
	let gesture = false;

	function deleteKey() {
		const b = bone();
		const k = b && keyAt(b.id);
		if (!k) return;
		snap();
		const list = clip().keys[b.id];
		list.splice(list.indexOf(k), 1);
		if (!list.length) delete clip().keys[b.id];
		keysChanged();
		buildTimeline();
	}
	function addKey() {
		if (!bone()) return;
		snap();
		ensureKey();
		keysChanged();
	}
	function stepKey(dir) {
		const ids = view.bone
			? [view.bone]
			: (preset()?.bones.map((o) => o.id) ?? []);
		const times = ids
			.flatMap((id) => keysOf(id).map((k) => k.t))
			.filter((t) => (dir < 0 ? t < view.t - 2e-3 : t > view.t + 2e-3));
		if (!times.length) return;
		view.t = dir < 0 ? Math.max(...times) : Math.min(...times);
		setPlaying(false);
	}

	const fileText = () =>
		`${JSON.stringify({ ...files[fileOf(view.rig)], presets: work[fileOf(view.rig)] }, null, "\t")}\n`;
	function copyText(text, done) {
		(navigator.clipboard?.writeText(text) ?? Promise.reject())
			.then(() => say(done))
			.catch(() => {
				console.log(text);
				say(
					"The browser refused the clipboard, so the text is in the console instead.",
				);
			});
	}
	function download() {
		const problems = validateRig({
			...files[fileOf(view.rig)],
			presets: work[fileOf(view.rig)],
		});
		if (problems.length) return say(`Not saved: ${problems[0]}`);
		const a = document.createElement("a");
		a.href = URL.createObjectURL(
			new Blob([fileText()], { type: "application/json" }),
		);
		a.download = `${fileOf(view.rig)}.json`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(a.href), 1000);
		say(`Saved ${a.download}: put it in assets/rigs/.`);
	}

	// ------------------------------------------------------------------ the bar

	const holdScene = () =>
		view.rig === "player" ? "rig_stand" : `rig_${view.rig}_stand`;
	const scenes = () =>
		view.rig === "player"
			? ["rig_moves", "lunge"]
			: ["attack", "hit", "kill"].map((s) => `rig_${view.rig}_${s}`);

	/** What the Play button was built for: a script can change `view.playing` by itself. */
	let builtPlaying = null;
	function buildBar() {
		builtPlaying = view.playing;
		bar.innerHTML = `<b>Game view</b>
		<select id="rgShow" title="What the game's renderer shows: the puppet held in the clip being edited, or a moment of the real game">
		  <option value="hold" ${view.show === "hold" ? "selected" : ""}>Held in the clip</option>
		  ${scenes()
				.map(
					(n) =>
						`<option value="${n}" ${n === view.show ? "selected" : ""}>${esc(SCENES[n].label)}</option>`,
				)
				.join("")}</select>
		${view.show === "hold" ? "" : `<button type="button" id="rgBack" title="Hold the puppet in the clip being edited again">Back to the clip</button>`}
		<button type="button" id="rgPlay" title="Play or pause (Space)">${view.playing ? "❚❚ Pause" : "▶ Play"}</button>
		<span>${SPEEDS.map((v) => `<button type="button" data-speed="${v}" class="${v === view.speed ? "on" : ""}" title="Run at ${v * 100}% speed">${v === 1 ? "1×" : v === 0.5 ? "½×" : "¼×"}</button>`).join(" ")}</span>
		<label title="How much of the usual view the game's renderer shows">Zoom <input id="rgZoom" type="range" min="0.2" max="1.2" step="0.02" value="${view.zoom}"></label>`;
		bar.querySelector("#rgShow").onchange = (e) => {
			setShow(e.target.value);
			// A scene chosen while the clip is paused should run, not stand on its first frame.
			if (view.show !== "hold") view.playing = true;
			buildBar();
		};
		const back = bar.querySelector("#rgBack");
		if (back)
			back.onclick = () => {
				setShow("hold");
				buildBar();
				bar.querySelector("#rgShow").focus();
			};
		bar.querySelector("#rgPlay").onclick = () => setPlaying(!view.playing);
		for (const b of bar.querySelectorAll("[data-speed]"))
			b.onclick = () => {
				view.speed = +b.dataset.speed;
				buildBar();
			};
		bar.querySelector("#rgZoom").oninput = (e) => {
			view.zoom = +e.target.value;
		};
	}

	function buildTools() {
		tools.innerHTML = `<b>Pieces</b>${Object.entries(TOOLS)
			.map(
				([k, [name, tip]]) =>
					`<button type="button" data-tool="${k}" class="${k === view.tool ? "on" : ""}" title="${esc(tip)}">${name}</button>`,
			)
			.join("")}
		<label title="Pull the pieces apart, to see what each one carries">Apart <input id="rgExplode" type="range" min="0" max="1" step="0.05" value="${view.explode}" style="width:5em"></label>
		<button type="button" id="rgFit" title="Show the whole puppet (the wheel zooms, the right button drags the view)">Fit</button>
		<span class="about">${esc(TOOLS[view.tool]?.[2] ?? "")}</span>`;
		for (const b of tools.querySelectorAll("[data-tool]"))
			b.onclick = () => setTool(b.dataset.tool);
		tools.querySelector("#rgExplode").oninput = (e) => {
			view.explode = +e.target.value;
		};
		tools.querySelector("#rgFit").onclick = () => {
			view.cam = null;
		};
	}

	// ------------------------------------------------------------------ the timeline

	function buildTimeline() {
		const p = preset();
		stale = true;
		builtClip = view.clip;
		const undoButton = `<button type="button" id="rgUndo" title="Undo the last change (Ctrl+Z)">Undo</button>`;
		if (!p) {
			time.innerHTML = `<div class="rg-buttons"><span class="about">One sheet has no clips. Pick a preset to animate.</span><span class="gap"></span>${undoButton}</div>`;
			time.querySelector("#rgUndo").onclick = undo;
			refresh();
			return;
		}
		const scrolled = time.querySelector("#rgTrackBox")?.scrollTop ?? 0;
		// A button used from the keyboard keeps the focus when its press rebuilds the timeline.
		const focused = time.contains(document.activeElement)
			? document.activeElement.id
			: "";
		const c = clip();
		const len = clipLen();
		const has = (name) =>
			Object.values(p.clips?.[name]?.keys ?? {}).some((k) => k.length);
		const step = len > 2 ? 0.5 : len > 0.8 ? 0.2 : 0.1;
		const ticks = [];
		// A mark too near the end gives way to the end's own, which names the clip's length.
		for (let t = 0; t < len * 0.93; t += step)
			ticks.push(
				`<span class="tick" style="left:${(t / len) * 100}%">${tidyNumber(t)}</span>`,
			);
		ticks.push(`<span class="tick end">${tidyNumber(len)}</span>`);
		const timing =
			CLIP_TIMING[view.clip] ??
			(p.fps > 0
				? `${STRETCHED} It shows as many held poses (${p.fps} a second) as the action's real time allows, ending on the last one.`
				: STRETCHED);
		time.innerHTML = `<div class="rg-buttons"><b>Clip</b>${CLIPS.map(
			(name) =>
				`<button type="button" data-clip="${name}" class="${name === view.clip ? "on" : ""}" title="${esc(CLIP_ABOUT[name])}${has(name) ? "" : " (No keys yet: the pieces stay as drawn.)"}" style="${has(name) ? "" : "opacity:0.6"}">${name}</button>`,
		).join("")}
		<span class="gap"></span>
		<select id="rgCopyClip" title="Replace this clip with a copy of another"><option value="">Copy from…</option>${CLIPS.filter(
			(n) => n !== view.clip && p.clips?.[n],
		)
			.map((n) => `<option>${n}</option>`)
			.join("")}</select>
		<button type="button" id="rgClearClip" ${c ? "" : "disabled"} title="Remove every key of this clip">Clear clip</button></div>
		<div class="rg-buttons">${undoButton}
		<button type="button" id="rgKeyPrev" title="To the selected piece's key before this time (with no piece selected, any key)">◀ Key</button>
		<button type="button" id="rgKeyAdd" title="Key the selected piece's pose here (K)">+ Key</button>
		<button type="button" id="rgKeyDel" title="Remove the selected piece's key here (Delete)">− Key</button>
		<button type="button" id="rgKeyNext" title="To the selected piece's key after this time (with no piece selected, any key)">Key ▶</button>
		<span id="rgClock" title="Where the playhead is" style="font-variant-numeric:tabular-nums;min-width:5em;margin:0 6px"></span>
		<label title="Changing it keeps every key at the same share of the clip">Length (s) <input id="rgLen" type="number" min="0.05" step="0.05" value="${len}"></label></div>
		<p class="about">${timing}</p>
		<div id="rgTrackBox"><div id="rgTracks"><div class="track ruler"><span></span><div class="lane" data-lane="">${ticks.join("")}</div></div>
		${p.bones
			.map(
				(b) =>
					`<div class="track"><button type="button" data-track="${esc(b.id)}" class="${b.id === view.bone ? "on" : ""}">${esc(b.id)}</button>
			<div class="lane" data-lane="${esc(b.id)}">${keysOf(b.id)
				.map(
					(k, i) =>
						`<span class="key" data-key-of="${esc(b.id)}" data-i="${i}" style="left:${(k.t / len) * 100}%" title="${esc(`${b.id} at ${k.t}s, ease ${k.ease ?? "linear"}: drag to move it in time`)}"></span>`,
				)
				.join("")}</div></div>`,
			)
			.join("")}<div id="rgHead"></div></div></div>`;
		time.querySelector("#rgTrackBox").scrollTop = scrolled;
		if (focused) time.querySelector(`#${focused}`)?.focus();
		time.querySelector("#rgUndo").onclick = undo;
		time.querySelector("#rgKeyAdd").onclick = addKey;
		time.querySelector("#rgKeyDel").onclick = deleteKey;
		time.querySelector("#rgKeyPrev").onclick = () => stepKey(-1);
		time.querySelector("#rgKeyNext").onclick = () => stepKey(1);
		for (const b of time.querySelectorAll("[data-clip]"))
			b.onclick = () => {
				view.clip = b.dataset.clip;
				view.t = 0;
				buildTimeline();
				buildKey();
			};
		time.querySelector("#rgLen").onchange = (e) => {
			const next = Math.max(0.05, +e.target.value || len);
			snap();
			const cl = ensureClip();
			// The keys keep their places in the clip, so the motion is the same, faster or slower.
			for (const list of Object.values(cl.keys))
				for (const k of list) k.t = tidyNumber((k.t / cl.len) * next);
			view.t = (view.t / cl.len) * next;
			cl.len = next;
			keysChanged();
			buildTimeline();
		};
		time.querySelector("#rgCopyClip").onchange = (e) => {
			if (!e.target.value) return;
			snap();
			p.clips[view.clip] = clone(p.clips[e.target.value]);
			keysChanged();
			buildTimeline();
			buildKey();
		};
		time.querySelector("#rgClearClip").onclick = () => {
			snap();
			delete p.clips[view.clip];
			keysChanged();
			buildTimeline();
			buildKey();
		};
		for (const b of time.querySelectorAll("[data-track]"))
			b.onclick = () => {
				view.bone = b.dataset.track;
				buildSide();
				buildTimeline();
			};
		for (const lane of time.querySelectorAll("[data-lane]")) {
			const at = (e) => {
				const r = lane.getBoundingClientRect();
				return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * len;
			};
			lane.onpointerdown = (e) => {
				const dot = e.target.closest("[data-key-of]");
				view.playing = false;
				const id = lane.dataset.lane;
				if (id && id !== view.bone) {
					view.bone = id;
					buildSide();
				}
				lane.setPointerCapture(e.pointerId);
				if (!dot) {
					// Scrub.
					view.t = at(e);
					lane.onpointermove = (m) => {
						view.t = at(m);
					};
					lane.onpointerup = () => {
						lane.onpointermove = lane.onpointerup = null;
						buildBar();
						buildTimeline();
						buildKey();
					};
					return;
				}
				// Drag a key in time, between its neighbours.
				const list = keysOf(id);
				const i = +dot.dataset.i;
				const k = list[i];
				view.t = k.t;
				let moved = false;
				lane.onpointermove = (m) => {
					if (!moved) snap();
					moved = true;
					const lo = i > 0 ? list[i - 1].t + 0.01 : 0;
					const hi = i < list.length - 1 ? list[i + 1].t - 0.01 : len;
					k.t = tidyNumber(Math.min(hi, Math.max(lo, round(at(m), 0.01))));
					view.t = k.t;
					dot.style.left = `${(k.t / len) * 100}%`;
					keysChanged();
				};
				lane.onpointerup = () => {
					lane.onpointermove = lane.onpointerup = null;
					buildBar();
					buildTimeline();
					buildKey();
				};
			};
		}
		refresh();
	}
	/** The clip the timeline was built for: a script can change `view.clip` by itself. */
	let builtClip = null;

	function buildAll() {
		buildSide();
		buildBar();
		buildTools();
		buildTimeline();
	}

	// ------------------------------------------------------------------ the drawing

	/** A point of the drawing (its own units) in the rig's world units from the middle of the host part. */
	const toWorld = ([x, y]) => [
		baked.origin[0] + x * baked.scale * baked.mir,
		baked.origin[1] + y * baked.scale,
	];
	const toDrawing = ([x, y]) => [
		(x - baked.origin[0]) / (baked.scale * baked.mir),
		(y - baked.origin[1]) / baked.scale,
	];
	const ID = [1, 0, 0, 1, 0, 0];
	const apply = (m, [x, y]) => [
		m[0] * x + m[2] * y + m[4],
		m[1] * x + m[3] * y + m[5],
	];
	const unapply = (m, [x, y]) => {
		const det = m[0] * m[3] - m[1] * m[2] || 1;
		const [dx, dy] = [x - m[4], y - m[5]];
		return [(m[3] * dx - m[2] * dy) / det, (m[0] * dy - m[1] * dx) / det];
	};
	/** Each baked bone's map from its rest place to where the clip has it now; at rest while cutting. */
	function posed() {
		if (!baked) return [];
		const n =
			view.tool === "cut"
				? 0
				: core.jr_rig_pose(rigId(view.rig), CLIPS.indexOf(view.clip), view.t);
		const f = new Float32Array(
			core.memory.buffer,
			core.jr_rig_pose_ptr(),
			n * 6,
		);
		return baked.bones.map((b, i) => {
			const m = i < n ? [...f.subarray(i * 6, i * 6 + 6)] : [...ID];
			// Pulled apart: each piece away from the middle of the puppet.
			m[4] += (b.cx - mid[0]) * view.explode * 1.2;
			m[5] += (b.cy - mid[1]) * view.explode * 1.2;
			return m;
		});
	}
	/** The middle of the puppet at rest and its half size, in world units. */
	let mid = [0, 0],
		half = [40, 40];
	function measure() {
		if (!baked?.bones.length) return;
		const x0 = Math.min(...baked.bones.map((b) => b.cx - b.hw));
		const x1 = Math.max(...baked.bones.map((b) => b.cx + b.hw));
		const y0 = Math.min(...baked.bones.map((b) => b.cy - b.hh));
		const y1 = Math.max(...baked.bones.map((b) => b.cy + b.hh));
		mid = [(x0 + x1) / 2, (y0 + y1) / 2];
		half = [(x1 - x0) / 2, (y1 - y0) / 2];
	}
	const dpr = () => devicePixelRatio || 1;
	/** How far from the puppet's middle the pieces and their cuts reach once they are pulled apart, in world units. */
	function reach() {
		const out = [...half];
		if (!baked || !(view.explode > 0)) return out;
		for (const b of baked.bones) {
			const pull = [b.cx - mid[0], b.cy - mid[1]].map(
				(v) => v * view.explode * 1.2,
			);
			const pts = [
				[b.cx - b.hw, b.cy - b.hh],
				[b.cx + b.hw, b.cy + b.hh],
				...(boneOf(b.id)?.cut ?? []).flat().map(toWorld),
			];
			for (const p of pts)
				for (const k of [0, 1])
					out[k] = Math.max(out[k], Math.abs(p[k] + pull[k] - mid[k]));
		}
		return out;
	}
	/** The view: world to canvas pixels. */
	function camera() {
		const [w, h] = [draw.width, draw.height];
		// The whole puppet with room round it, and every piece and cut in view when they are pulled apart.
		const [rx, ry] = reach();
		const edge = 20 * dpr();
		const cam = view.cam ?? {
			s: Math.min(
				w / (half[0] * 3.2),
				h / (half[1] * 2.8),
				Math.max(1, w / 2 - edge) / rx,
				Math.max(1, h / 2 - edge) / ry,
			),
			x: mid[0],
			y: mid[1],
		};
		return {
			...cam,
			to: ([x, y]) => [
				(x - cam.x) * cam.s + w / 2,
				(y - cam.y) * cam.s + h / 2,
			],
			from: ([x, y]) => [
				(x - w / 2) / cam.s + cam.x,
				(y - h / 2) / cam.s + cam.y,
			],
		};
	}
	const boneOf = (id) => preset()?.bones.find((b) => b.id === id);
	const inside = (loop, [x, y]) => {
		let hit = false;
		for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
			const [xi, yi] = loop[i],
				[xj, yj] = loop[j];
			if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi)
				hit = !hit;
		}
		return hit;
	};
	/** The baked bone under a canvas point: the front-most cut that holds it, or else the rest. */
	function boneAt(pt, poses) {
		const world = camera().from(pt);
		const order = baked.bones
			.map((_, i) => i)
			.sort((a, b) => baked.bones[b].order - baked.bones[a].order);
		let rest = null;
		for (const i of order) {
			const b = boneOf(baked.bones[i].id);
			if (!b) continue;
			const p = toDrawing(unapply(poses[i], world));
			if (b.rest) {
				const [x0, y0, x1, y1] = baked.bones[i].cell;
				if (p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1) rest = b.id;
			} else if ((b.cut ?? []).some((loop) => inside(loop, p))) return b.id;
		}
		return rest;
	}

	function drawPieces() {
		const w = Math.round(draw.clientWidth * dpr());
		const h = Math.round(draw.clientHeight * dpr());
		if (!w || !h) return;
		if (draw.width !== w || draw.height !== h) {
			draw.width = w;
			draw.height = h;
		}
		const ctx = draw.getContext("2d");
		ctx.setTransform(1, 0, 0, 1, 0, 0);
		ctx.fillStyle = GROUND;
		ctx.fillRect(0, 0, w, h);
		const p = preset();
		// A bake of another rig or preset is on its way out.
		if (baked && (baked.name !== view.rig || baked.preset !== p)) baked = null;
		if (!p || !baked) {
			ctx.fillStyle = "#7a6f5c";
			ctx.font = `${13 * dpr()}px system-ui, sans-serif`;
			ctx.textAlign = "center";
			ctx.fillText(
				p ? "Cutting the pieces…" : "One sheet: nothing to pose.",
				w / 2,
				h / 2,
			);
			return;
		}
		measure();
		const cam = camera();
		const poses = posed();
		const order = baked.bones
			.map((_, i) => i)
			.sort((a, b) => baked.bones[a].order - baked.bones[b].order);
		ctx.imageSmoothingQuality = "high";
		// The pieces as the game places them: turned and scaled about their middles (it drops a shear too).
		for (const i of order) {
			const b = baked.bones[i],
				m = poses[i];
			const [x, y] = cam.to(apply(m, [b.cx, b.cy]));
			ctx.save();
			ctx.translate(x, y);
			ctx.rotate(Math.atan2(m[1], m[0]));
			ctx.scale(Math.hypot(m[0], m[1]) * cam.s, Math.hypot(m[2], m[3]) * cam.s);
			ctx.drawImage(b.image, -b.hw, -b.hh, b.hw * 2, b.hh * 2);
			ctx.restore();
		}
		// Over them: the cuts, the pivots and what each is pinned to.
		const place = (i, q) => cam.to(apply(poses[i], toWorld(q)));
		const index = Object.fromEntries(baked.bones.map((b, i) => [b.id, i]));
		ctx.lineWidth = dpr();
		for (const b of p.bones) {
			const i = index[b.id];
			if (i === undefined) continue;
			const sel = b.id === view.bone;
			if (view.tool === "cut" || sel)
				for (const loop of b.cut ?? []) {
					ctx.beginPath();
					loop.forEach((q, k) => {
						const [x, y] = place(i, q);
						if (k) ctx.lineTo(x, y);
						else ctx.moveTo(x, y);
					});
					ctx.closePath();
					ctx.setLineDash(sel ? [] : [4 * dpr(), 4 * dpr()]);
					ctx.strokeStyle = sel ? RED : "#7a6f5c";
					ctx.lineWidth = (sel ? 1.5 : 1) * dpr();
					ctx.stroke();
					if (sel && view.tool === "cut") {
						ctx.fillStyle = "#fffdf6";
						for (const q of loop) {
							const [x, y] = place(i, q);
							ctx.fillRect(
								x - 3.5 * dpr(),
								y - 3.5 * dpr(),
								7 * dpr(),
								7 * dpr(),
							);
							ctx.strokeRect(
								x - 3.5 * dpr(),
								y - 3.5 * dpr(),
								7 * dpr(),
								7 * dpr(),
							);
						}
					}
				}
			ctx.setLineDash([]);
			const [px, py] = place(i, b.pivot);
			const parent = index[b.parent];
			if (parent !== undefined) {
				const [qx, qy] = place(parent, boneOf(b.parent).pivot);
				ctx.beginPath();
				ctx.moveTo(px, py);
				ctx.lineTo(qx, qy);
				ctx.strokeStyle = "#2f6b5a88";
				ctx.lineWidth = 2 * dpr();
				ctx.stroke();
			}
			if (sel && view.tool === "cut" && b.tab !== undefined) {
				ctx.beginPath();
				ctx.arc(px, py, b.tab * baked.scale * cam.s, 0, Math.PI * 2);
				ctx.setLineDash([3 * dpr(), 3 * dpr()]);
				ctx.strokeStyle = GREEN;
				ctx.lineWidth = dpr();
				ctx.stroke();
				ctx.setLineDash([]);
			}
			ctx.beginPath();
			ctx.arc(px, py, (sel ? 5 : 3.5) * dpr(), 0, Math.PI * 2);
			ctx.fillStyle = sel ? RED : GREEN;
			ctx.fill();
			ctx.strokeStyle = "#fffdf6";
			ctx.lineWidth = 1.5 * dpr();
			ctx.stroke();
		}
	}

	// Dragging in the drawing.
	const point = (e) => {
		const r = draw.getBoundingClientRect();
		return [(e.clientX - r.left) * dpr(), (e.clientY - r.top) * dpr()];
	};
	const near = (a, b, px) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= px * dpr();
	draw.oncontextmenu = (e) => e.preventDefault();
	draw.onwheel = (e) => {
		e.preventDefault();
		const cam = camera();
		const at = cam.from(point(e));
		const s = cam.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15);
		// Keep the point under the pointer where it is.
		view.cam = {
			s,
			x: at[0] - ((at[0] - cam.x) * cam.s) / s,
			y: at[1] - ((at[1] - cam.y) * cam.s) / s,
		};
	};
	draw.onpointerdown = (e) => {
		if (!baked || !preset()) return;
		draw.focus();
		draw.setPointerCapture(e.pointerId);
		const start = point(e);
		const cam = camera();
		const finish = (after) => {
			draw.onpointerup = draw.onpointercancel = () => {
				draw.onpointermove = draw.onpointerup = draw.onpointercancel = null;
				after?.();
			};
		};
		if (e.button !== 0) {
			// Drag the view.
			draw.onpointermove = (m) => {
				const now = point(m);
				view.cam = {
					s: cam.s,
					x: cam.x - (now[0] - start[0]) / cam.s,
					y: cam.y - (now[1] - start[1]) / cam.s,
				};
			};
			return finish();
		}
		const poses = posed();
		const index = Object.fromEntries(baked.bones.map((b, i) => [b.id, i]));
		const place = (i, q) => cam.to(apply(poses[i], toWorld(q)));
		const back = (i, pt) => toDrawing(unapply(poses[i], cam.from(pt)));
		const select = () => {
			const id = boneAt(start, poses);
			if (id && id !== view.bone) {
				view.bone = id;
				buildSide();
				buildTimeline();
			}
			return id;
		};
		if (view.tool === "cut") {
			const b = bone();
			const i = b ? index[b.id] : undefined;
			let moved = false;
			const begin = () => {
				if (!moved) snap();
				moved = true;
			};
			const done = () => {
				if (moved) shapeChanged();
				buildSide();
			};
			if (b && i !== undefined) {
				// A corner of its cut.
				for (const loop of b.cut ?? []) {
					const k = loop.findIndex((q) => near(place(i, q), start, 7));
					if (k < 0) continue;
					if (e.altKey) {
						if (loop.length <= 3) return say("A cut needs three corners.");
						snap();
						loop.splice(k, 1);
						return shapeChanged();
					}
					draw.onpointermove = (m) => {
						begin();
						loop[k] = back(i, point(m)).map((v) => round(v, 0.5));
					};
					return finish(done);
				}
				// Its pivot.
				if (near(place(i, b.pivot), start, 8)) {
					draw.onpointermove = (m) => {
						begin();
						b.pivot = back(i, point(m)).map((v) => round(v, 0.5));
					};
					return finish(done);
				}
				// An edge of its cut: a new corner there.
				for (const loop of b.cut ?? [])
					for (let k = 0; k < loop.length; k++) {
						const a = place(i, loop[k]),
							c = place(i, loop[(k + 1) % loop.length]);
						const len2 = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 || 1;
						const u =
							((start[0] - a[0]) * (c[0] - a[0]) +
								(start[1] - a[1]) * (c[1] - a[1])) /
							len2;
						if (u <= 0 || u >= 1) continue;
						const on = [a[0] + (c[0] - a[0]) * u, a[1] + (c[1] - a[1]) * u];
						if (!near(on, start, 5)) continue;
						snap();
						moved = true;
						loop.splice(
							k + 1,
							0,
							back(i, start).map((v) => round(v, 0.5)),
						);
						draw.onpointermove = (m) => {
							loop[k + 1] = back(i, point(m)).map((v) => round(v, 0.5));
						};
						return finish(done);
					}
			}
			select();
			return finish();
		}
		// Turn or move the piece under the pointer.
		const id = select() ?? view.bone;
		const b = boneOf(id);
		const i = b ? index[b.id] : undefined;
		if (!b || i === undefined) return finish();
		view.playing = false;
		const moving = view.tool === "move" || e.shiftKey;
		const pivot = place(i, b.pivot);
		const from = poseOf(b.id);
		// A shift is in the parent's frame, so a drag has to be turned back by the parent's pose.
		const pm = index[b.parent] !== undefined ? poses[index[b.parent]] : ID;
		const angle = (pt) => Math.atan2(pt[1] - pivot[1], pt[0] - pivot[0]);
		let key = null;
		draw.onpointermove = (m) => {
			const now = point(m);
			if (!key) {
				if (near(now, start, 2)) return;
				snap();
				key = ensureKey(b.id);
			}
			if (moving) {
				const d = unapply(
					[pm[0], pm[1], pm[2], pm[3], 0, 0],
					[(now[0] - start[0]) / cam.s, (now[1] - start[1]) / cam.s],
				);
				key.x = round(from.x + d[0] / (baked.scale * baked.mir), 0.5);
				key.y = round(from.y + d[1] / baked.scale, 0.5);
			} else {
				let turn = ((angle(now) - angle(start)) * 180) / Math.PI;
				turn = ((((turn + 180) % 360) + 360) % 360) - 180;
				key.rot = round(from.rot + turn * baked.mir, 0.5);
			}
			tidy(key);
			keysChanged();
		};
		finish(() => {
			buildBar();
			buildKey();
			buildTimeline();
		});
	};

	root.addEventListener("keydown", (e) => {
		e.stopPropagation();
		const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName);
		if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
			e.preventDefault();
			return undo();
		}
		if (typing && e.target.type !== "range") return;
		if (e.key === " ") {
			e.preventDefault();
			setPlaying(!view.playing);
		} else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
			if (typing) return;
			e.preventDefault();
			const step = preset()?.fps > 0 ? 1 / preset().fps : 1 / 30;
			view.playing = false;
			view.t = Math.min(
				clipLen(),
				Math.max(0, view.t + (e.key === "ArrowLeft" ? -step : step)),
			);
			buildBar();
			buildTimeline();
			buildKey();
		} else if (e.key.toLowerCase() === "k" && bone()) {
			addKey();
		} else if (e.key === "Delete") deleteKey();
	});

	function placeCanvas() {
		const r = sceneBox.getBoundingClientRect();
		const c = canvas.style;
		c.left = `${r.left}px`;
		c.top = `${r.top}px`;
		c.width = `${r.width}px`;
		c.height = `${r.height}px`;
	}

	buildAll();
	await rebake();

	let started = false;
	/** The game's characters, as [is it an enemy, x, y]. */
	function characters() {
		const n = core.jr_anim_count();
		const a = new Float32Array(
			core.memory.buffer,
			core.jr_anims_ptr(),
			n * ANIM_FLOATS,
		);
		return Array.from({ length: n }, (_, i) => [
			a[i * ANIM_FLOATS + ANIM.WHO] !== 0,
			a[i * ANIM_FLOATS + ANIM.X],
			a[i * ANIM_FLOATS + ANIM.Y],
		]);
	}
	/** Follow the character being edited through a scene, leaning towards the other one as far as it stays in view. */
	function follow(dt, shown) {
		const enemy = view.rig !== "player";
		const all = characters();
		const me = all.find((c) => c[0] === enemy);
		const jumped = stage.time < eyeAt || stage.time > eyeAt + 0.25;
		eyeAt = stage.time;
		// Killed: stay on its remains.
		if (!me) return;
		const other = all.find((c) => c[0] !== enemy) ?? me;
		const margin = view.rig === "elite" ? 95 : 60;
		// The view leans towards the other one by at most half its size less the margin, so further apart than this
		// it is out of the picture (a wisp keeps its distance).
		unseen =
			Math.abs(other[1] - me[1]) > shown.w - margin ||
			Math.abs(other[2] - me[2]) > shown.h - margin
				? enemy
					? "the player"
					: "the enemy"
				: "";
		const lean = (d, size) => {
			const most = Math.max(0, size / 2 - margin);
			return Math.min(most, Math.max(-most, d / 2));
		};
		const at = [
			me[1] + lean(other[1] - me[1], shown.w),
			me[2] - LOOK_UP + lean(other[2] - me[2], shown.h),
		];
		const k = !eye || jumped ? 1 : 1 - Math.exp(-6 * dt);
		eye = eye ? eye.map((v, i) => v + (at[i] - v) * k) : at;
	}
	/** Every frame, with the time since the last and the size of the game's view in world units. */
	const tick = (dt, shown) => {
		// The title screen resets the core after this page is set up, so the scene starts on the first frame.
		if (!started) {
			started = true;
			stage.set(holdScene());
		}
		placeCanvas();
		const len = clipLen();
		const step = view.playing ? dt * view.speed : 0;
		if (view.playing) {
			view.t += step;
			if (view.t >= len) view.t = len > 0 ? view.t % len : 0;
		}
		const p = preset();
		// The view looks at the puppet, not at the player the core's own camera follows, so have the core draw well
		// beyond its own view.
		core.jr_set_view(4000, 4000);
		if (view.show === "hold") {
			// The scene only keeps the line boil and the paper alive; the puppet is held in the clip, and stands
			// still under it (no walk sway or hover), so the clip is all that shapes what is on the screen.
			const held = CLIPS.indexOf(view.clip);
			core.jr_rig_preview(rigId(view.rig), p ? held : -1, view.t);
			core.jr_rig_still(rigId(view.rig), held < 0 ? 0 : 1);
			stage.step(step);
		} else {
			core.jr_rig_preview(rigId(view.rig), -1, 0);
			core.jr_rig_still(rigId(view.rig), 0);
			stage.step(step);
			follow(dt, shown);
		}
		if (view.clip !== builtClip) buildTimeline();
		if (view.playing !== builtPlaying) buildBar();
		refresh();
		drawPieces();
		const head = time.querySelector("#rgHead");
		if (head) {
			const lane = time.querySelector("[data-lane]");
			const tracks = time.querySelector("#rgTracks");
			if (lane && tracks) {
				const a = lane.getBoundingClientRect(),
					b = tracks.getBoundingClientRect();
				head.style.left = `${a.left - b.left + (Math.min(view.t, len) / (len || 1)) * a.width}px`;
			}
		}
		const clock = time.querySelector("#rgClock");
		if (clock) clock.textContent = `At ${view.t.toFixed(2)} s`;
		note.textContent =
			view.note ||
			(view.show !== "hold"
				? `${view.playing ? "Playing" : "Paused in"} a game scene on its own time, ${Math.min(stage.time, stage.length).toFixed(2)} of ${stage.length.toFixed(2)} s.${p ? ` The timeline below still edits the ${view.clip} clip.` : ""}${unseen ? ` Zoom out to see ${unseen}.` : ""}`
				: "") ||
			(p
				? `${view.rig} plays "${p.name}": ${p.bones.length} pieces, seams ${p.seams ?? "cut"}${p.fps > 0 ? `, ${p.fps} poses a second` : ""}.`
				: `${view.rig} is one sheet of paper.`);
		return true;
	};
	tick.zoom = () => view.zoom;
	/** Where the game's view looks, in world units: at the puppet being edited (the player, or the one enemy of the
	 * scene). Null when there is none to look at. */
	tick.look = () => {
		if (view.show !== "hold") return eye;
		const me = characters().find((c) => c[0] === (view.rig !== "player"));
		return me ? [me[1], me[2] - LOOK_UP] : null;
	};
	// For scripted checks and screenshots (window.jadereaper.rig): the page's state, its scene, and whether a bake
	// is still running. Set `view.playing` false and `view.clip`, `view.t` to hold a pose, or step `stage` by hand.
	tick.view = view;
	tick.stage = stage;
	tick.busy = () => baking;
	return tick;
}
