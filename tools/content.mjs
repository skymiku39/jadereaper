// Content generator: reads content/game.json, the one file that defines the game's parts, events, enemy kinds,
// skills, moves and sounds, checks it, and writes the tables and ids for each side of the game:
//
//   core/src/content.rs   Rust consts and tables for the simulation
//   src/content.js        the same ids and tables for the host and UI
//   src/content.wgsl      part ids and the flat-, tinted- and dyed-part tests, put in front of src/shader.wgsl by the renderer
//
//     node tools/content.mjs           write the three files (./build.sh runs this first)
//     node tools/content.mjs --check   fail if they are out of date with content/game.json
//
// It rejects duplicate names or ids, references to names that are not defined, unknown fields and missing ones.
// It also checks the sound files in assets/sounds/ (decision 0009): every file a sample layer or a voice names is
// there, each is listed in assets/sounds/SOURCES.md as "own" or "CC0", and none is over the size limits. With
// --check, a file that nothing uses is a problem too; otherwise it is a warning, since picking voices leaves some.
// Each table's fields and their types are in TABLES below; add a field there before using it in game.json.

import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = "content/game.json";
const OUT = {
	rust: "core/src/content.rs",
	js: "src/content.js",
	wgsl: "src/content.wgsl",
};
/** Part ids must stay below core's PART_SLOTS. */
const PART_SLOTS = 128;

/** Enum values in game.json, mapped to their Rust names. `weight` is stored as a number. */
const ENUMS = {
	weight: { light: 0, medium: 1, heavy: 2 },
	SkillKind: ["melee", "shot", "nova", "orbit", "leap"],
	AreaKind: ["circle", "arc", "line", "ring"],
	Special: [
		"none",
		"behind",
		"sweep",
		"grab",
		"summon",
		"eat",
		"pools",
		"lances",
		"field",
		"shards",
		"dive",
		"finisher",
	],
	Stance: ["any", "fire", "ice"],
	Effect: [
		"none",
		"recovery",
		"reach",
		"damage",
		"stagger",
		"max_hp",
		"speed",
		"regen",
		"might",
		"armor",
		"roll_dist",
		"trail",
	],
};
/** A card's target: one of these, or the name of a skill. */
const TARGETS = {
	any: "Target::AnySkill",
	character: "Target::Character",
	roll: "Target::Roll",
};

/**
 * Sounds (the "sounds" list) are only read by the host (src/audio.js), so they go to src/content.js alone. Each is
 * named after an event, or one of UI_SOUNDS for the menus, and is a few layers played together: filtered noise
 * (paper and ink), a tone (jade) or a sample (a file in assets/sounds/, from `start` seconds into it, played at
 * `rate`). `gap` is the shortest time between two plays; `pitch`, when given, is a list of frequency multipliers
 * stepped through one per play (the pickup's rising scale), which also multiply a sample's rate.
 */
const UI_SOUNDS = ["ui", "confirm"];
const SOUND_FIELDS = ["name", "gap", "pitch", "layers"];
/** Each layer's fields and the value used when one is left out. */
const LAYER_FIELDS = {
	noise: {
		filter: "bandpass",
		delay: 0,
		attack: 0,
		dur: null,
		f0: null,
		f1: null,
		q: 1,
		gain: null,
	},
	tone: {
		wave: "sine",
		delay: 0,
		attack: 0.008,
		dur: null,
		f0: null,
		f1: null,
		gain: null,
	},
	sample: {
		file: null,
		delay: 0,
		attack: 0,
		dur: null,
		start: 0,
		rate: 1,
		gain: null,
	},
};
const LAYER_CHOICES = {
	filter: ["bandpass", "lowpass", "highpass"],
	wave: ["sine", "triangle", "sawtooth", "square"],
};

/**
 * Voice lines (the "voices" list, decision 0010): named after an event, each speaks with a `chance` on that event,
 * picking one of its `clips` (files in assets/sounds/) at random. One voice speaks at a time: a higher `priority`
 * cuts the playing line off, a lower or equal one stays silent. `cooldown` is the shortest time between two lines
 * of this entry. `delay` is how long after the event the line starts, so it can land after the impact. A skill
 * event can have one entry per `weight` ("slash", "slash medium+", "slash heavy+"): the heaviest one the skill
 * reaches speaks.
 */
const VOICE_FIELDS = {
	name: null,
	chance: null,
	priority: 1,
	gain: 0.8,
	cooldown: 2,
	delay: 0,
	weight: "light",
	clips: null,
};
export const VOICE_CLIPS = { min: 5, max: 10 };
/** Events whose value is the weight of the skill that fired them. */
export const WEIGHTED_EVENTS = ["slash", "shoot", "pulse"];
const WEIGHT_NAMES = Object.keys(ENUMS.weight);

/** A voice's key: its event, plus " medium+" or " heavy+" for a heavier skill's entry. Matches src/voices.js. */
export const voiceKey = (name, weight = 0) =>
	weight ? `${name} ${WEIGHT_NAMES[weight]}+` : name;

function validateVoices(voices, events, problems) {
	if (voices === undefined) return;
	if (!Array.isArray(voices)) {
		problems.push('"voices" should be a list');
		return;
	}
	const allowed = new Set([...events, ...UI_SOUNDS]);
	const seen = new Set();
	for (const [i, v] of voices.entries()) {
		const where = `voices: "${v?.name ?? i}"`;
		if (!allowed.has(v?.name)) {
			problems.push(
				`voices[${i}]: name should be an event or one of ${UI_SOUNDS.join(", ")}, got ${JSON.stringify(v?.name)}`,
			);
			continue;
		}
		const key = voiceKey(v.name, ENUMS.weight[v.weight] ?? 0);
		if (seen.has(key)) problems.push(`voices: duplicate "${key}"`);
		seen.add(key);
		for (const k of Object.keys(v))
			if (!(k in VOICE_FIELDS))
				problems.push(`${where} has unknown field "${k}"`);
		if (!(isNum(v.chance) && v.chance >= 0 && v.chance <= 1))
			problems.push(`${where}: "chance" should be a number from 0 to 1`);
		if (
			v.priority !== undefined &&
			!(Number.isInteger(v.priority) && v.priority >= 1 && v.priority <= 9)
		)
			problems.push(
				`${where}: "priority" should be a whole number from 1 to 9`,
			);
		if (v.gain !== undefined && !(isNum(v.gain) && v.gain >= 0 && v.gain <= 2))
			problems.push(`${where}: "gain" should be a number from 0 to 2`);
		if (v.cooldown !== undefined && !(isNum(v.cooldown) && v.cooldown >= 0))
			problems.push(
				`${where}: "cooldown" should be a number of seconds, 0 or more`,
			);
		if (
			v.delay !== undefined &&
			!(isNum(v.delay) && v.delay >= 0 && v.delay <= 2)
		)
			problems.push(
				`${where}: "delay" should be a number of seconds from 0 to 2`,
			);
		if (v.weight !== undefined) {
			if (!(v.weight in ENUMS.weight))
				problems.push(
					`${where}: "weight" should be one of ${Object.keys(ENUMS.weight).join(", ")}`,
				);
			else if (!WEIGHTED_EVENTS.includes(v.name))
				problems.push(
					`${where}: "weight" only works on ${WEIGHTED_EVENTS.join(", ")}, whose events carry the skill's weight`,
				);
		}
		if (!Array.isArray(v.clips)) {
			problems.push(`${where} needs a "clips" list`);
			continue;
		}
		if (v.clips.length > VOICE_CLIPS.max)
			problems.push(
				`${where} has ${v.clips.length} clips; keep the best ${VOICE_CLIPS.max} at most (decision 0010)`,
			);
		const clipSeen = new Set();
		for (const c of v.clips) {
			if (typeof c !== "string" || !SOUND_FILE.test(c))
				problems.push(
					`${where}: clip ${JSON.stringify(c)} should be a .mp3 name in ${SOUND_DIR}/`,
				);
			else if (clipSeen.has(c))
				problems.push(`${where}: clip "${c}" is listed twice`);
			clipSeen.add(c);
		}
	}
}

/** A voice with every field filled in, and its weight as a number (the value of a skill event). */
function fullVoice(v) {
	const out = { event: v.name };
	for (const [k, fallback] of Object.entries(VOICE_FIELDS))
		if (k !== "name") out[k] = v[k] ?? fallback;
	out.weight = ENUMS.weight[out.weight];
	return out;
}

/** Sound files: where they live, what a name looks like, and the limits from decision 0009. */
export const SOUND_DIR = "assets/sounds";
export const SOUND_FILE = /^[a-z0-9][a-z0-9-]*\.mp3$/;
export const SOUND_LIMITS = { file: 200 * 1024, total: 2 * 1024 * 1024 };
export const SOUND_LICENSES = ["own", "CC0"];

/** A layer with every field filled in; f1 defaults to f0 (no sweep). */
function fullLayer(layer) {
	const out = { kind: layer.kind };
	for (const [k, fallback] of Object.entries(LAYER_FIELDS[layer.kind]))
		out[k] = layer[k] ?? (k === "f1" ? layer.f0 : fallback);
	return out;
}

function validateComic(comic, problems) {
	const n = comic?.numbers;
	if (!n || typeof n !== "object") {
		problems.push('"comic" needs a "numbers" object');
		return;
	}
	for (const k of COMIC_KEYS)
		if (!isNum(n[k])) problems.push(`comic.numbers: "${k}" should be a number`);
	for (const k of Object.keys(n))
		if (!COMIC_KEYS.includes(k))
			problems.push(`comic.numbers has unknown field "${k}"`);
	for (const k of Object.keys(comic))
		if (k !== "numbers") problems.push(`comic has unknown field "${k}"`);
}

function validateSounds(sounds, events, problems) {
	if (sounds === undefined) return;
	if (!Array.isArray(sounds)) {
		problems.push('"sounds" should be a list');
		return;
	}
	const allowed = new Set([...events, ...UI_SOUNDS]);
	const seen = new Set();
	for (const [i, s] of sounds.entries()) {
		const where = `sounds: "${s?.name ?? i}"`;
		if (!allowed.has(s?.name)) {
			problems.push(
				`sounds[${i}]: name should be an event or one of ${UI_SOUNDS.join(", ")}, got ${JSON.stringify(s?.name)}`,
			);
			continue;
		}
		if (seen.has(s.name)) problems.push(`sounds: duplicate name "${s.name}"`);
		seen.add(s.name);
		for (const k of Object.keys(s))
			if (!SOUND_FIELDS.includes(k))
				problems.push(`${where} has unknown field "${k}"`);
		if (s.gap !== undefined && !(isNum(s.gap) && s.gap >= 0))
			problems.push(`${where}: "gap" should be a number of seconds, 0 or more`);
		if (
			s.pitch !== undefined &&
			!(
				Array.isArray(s.pitch) &&
				s.pitch.length > 0 &&
				s.pitch.every((x) => isNum(x) && x > 0)
			)
		)
			problems.push(`${where}: "pitch" should be a list of numbers above 0`);
		if (!Array.isArray(s.layers) || s.layers.length === 0) {
			problems.push(`${where} needs a "layers" list with at least one layer`);
			continue;
		}
		for (const [j, layer] of s.layers.entries()) {
			const at = `${where} layer ${j}`;
			const fields = LAYER_FIELDS[layer?.kind];
			if (!fields) {
				problems.push(`${at}: "kind" should be "noise", "tone" or "sample"`);
				continue;
			}
			for (const k of Object.keys(layer))
				if (k !== "kind" && !(k in fields))
					problems.push(`${at} has unknown field "${k}"`);
			for (const [k, fallback] of Object.entries(fields)) {
				const v = layer[k];
				if (v === undefined) {
					if (fallback === null && k !== "f1")
						problems.push(`${at} is missing "${k}"`);
					continue;
				}
				if (k === "file") {
					if (typeof v !== "string" || !SOUND_FILE.test(v))
						problems.push(
							`${at}: "file" should be a .mp3 name in ${SOUND_DIR}/ (lowercase letters, digits and -), got ${JSON.stringify(v)}`,
						);
				} else if (k in LAYER_CHOICES) {
					if (!LAYER_CHOICES[k].includes(v))
						problems.push(
							`${at}: "${k}" should be one of ${LAYER_CHOICES[k].join(", ")}, got ${JSON.stringify(v)}`,
						);
				} else if (
					!isNum(v) ||
					v < 0 ||
					(v === 0 && ["dur", "f0", "f1", "q", "rate"].includes(k))
				)
					problems.push(
						`${at}: "${k}" should be a number above 0, got ${JSON.stringify(v)}`,
					);
			}
			if (isNum(layer.attack) && isNum(layer.dur) && layer.attack >= layer.dur)
				problems.push(`${at}: "attack" should be shorter than "dur"`);
		}
	}
}

/**
 * The tables in game.json besides parts and events. `fields` maps each field to its type, or to [type, default]
 * for a field that may be left out:
 * f32, u8, bool, str (JavaScript only), f32x2, f32x3, part (a part name), ref:<table> or refs:<table> (names in
 * another table), waves:<table> (a list of lists of names), opt:<table> ("none" or a name in another table; 0 or id + 1 in Rust), enum:<name>, target (a
 * card's target), after (a move's after-effect), pose (a rig pose), rigparts (a rig's parts) and sheet (a rig's 3D pose numbers, `SHEET_KEYS`; left out, all zero).
 */
/**
 * A rig's 3D pose numbers (`SheetPose` in core/src/rigs.rs), in the order the ?debug panel's setter numbers them.
 * Angles are in radians, lifts in world units. A rig without them (the bosses, for now) stays flat.
 */
/**
 * The comic hit effects' numbers (`comic.numbers` in content/game.json), in the order `jr_set_comic` numbers them.
 * Frame counts are 60 Hz simulation steps (`hold` 5 would be film on twos: 2 frames at 24 fps); sizes are world units; colours are 0..1.
 */
export const COMIC_KEYS = [
	"hold",
	"touch_drawings",
	"star_drawings",
	"star_hold",
	"light_stop",
	"heavy_stop",
	"star_stop",
	"kill_stop",
	"heavy_damage",
	"star_damage",
	"kill_size",
	"jitter",
	"shrink",
	"lift",
	"touch_size",
	"ink",
	"touch_paper",
	"touch_r",
	"touch_g",
	"touch_b",
	"touch_count",
	"touch_spread",
	"touch_mark",
	"touch_width",
	"touch_spikes",
	"touch_inner",
	"touch_gap",
	"touch_missing",
	"touch_settle",
	"touch_move",
	"touch_resize",
	"touch_spin",
	"touch_reshape",
	"touch_pop",
	"touch_stagger",
	"star_size",
	"star_spikes",
	"star_settle",
	"star_move",
	"star_resize",
	"star_spin",
	"star_reshape",
	"star_pop",
	"star_r",
	"star_g",
	"star_b",
];

export const SHEET_KEYS = [
	"aim",
	"charge",
	"tremble",
	"strike",
	"sag",
	"sag_bend",
	"pop",
	"grab",
	"shake",
	"roll",
	"bob",
	"sway",
	"flex",
	"walk_curl",
];

const TABLES = {
	rigs: {
		rust: "Rig",
		prefix: "RG_",
		id: "usize",
		fields: {
			parts: "rigparts",
			windup: "pose",
			attack: "pose",
			hurt: "pose",
			roll: "pose",
			sheet: ["sheet", null],
		},
	},
	kinds: {
		rust: "Kind",
		prefix: "K_",
		id: "u8",
		fields: {
			rig: "ref:rigs",
			hp: "f32",
			speed: "f32",
			r: "f32",
			rate: "f32",
			tilt: "f32",
			poise: "f32",
			boss: "bool",
			moves: "refs:moves",
		},
	},
	skills: {
		rust: "SkillDef",
		prefix: "SK_",
		id: "usize",
		fields: {
			glyph: "str",
			weight: "enum:weight",
			kind: "enum:SkillKind",
			startup: "f32",
			active: "f32",
			recovery: "f32",
			cancel: "f32",
			damage: "f32",
			stagger: "f32",
			knockback: "f32",
			area: "enum:AreaKind",
			reach: "f32",
			width: "f32",
			hyper: "bool",
			dash: "f32",
			combo: "u8",
			walk: "f32",
			lasts: "f32",
		},
	},
	elements: {
		rust: "Element",
		prefix: "E_",
		id: "u8",
		fields: { glyph: "str", color: "f32x3" },
	},
	cards: {
		rust: "Card",
		prefix: "C_",
		id: "usize",
		fields: {
			glyph: "str",
			target: "target",
			element: "opt:elements",
			effect: "enum:Effect",
			amount: "f32",
			passive: "bool",
		},
	},
	rooms: {
		rust: "Room",
		prefix: "R_",
		id: "usize",
		fields: { w: "f32", h: "f32", boss: "opt:kinds", waves: "waves:kinds" },
	},
	moves: {
		rust: "Move",
		prefix: "M_",
		id: "usize",
		fields: {
			windup: "f32",
			active: "f32",
			recover: "f32",
			area: "enum:AreaKind",
			reach: "f32",
			width: "f32",
			damage: "f32",
			dash: "f32",
			after: "after",
			range: "f32x2",
			chain: "u8",
			// Boss moves only.
			weight: ["f32", 1],
			cooldown: ["f32", 0],
			phases: ["phases", [1, 2]],
			big: ["bool", false],
			special: ["enum:Special", "none"],
			knockdown: ["bool", false],
			stance: ["enum:Stance", "any"],
		},
	},
};

const upper = (name) => name.toUpperCase();
const pascal = (name) =>
	name.replace(/(^|_)(\w)/g, (_, __, c) => c.toUpperCase());
const f32 = (x) => (Number.isInteger(x) ? `${x}.0` : String(x));
const isNum = (x) => typeof x === "number" && Number.isFinite(x);
const NAME = /^[a-z][a-z0-9_]*$/;

/** Check the content. Returns a list of problems, empty when it is fine. */
export function validate(content) {
	const problems = [];
	const names = {};
	const unique = (table, list, key = "name") => {
		const seen = new Set();
		for (const [i, item] of list.entries()) {
			const name = key ? item?.[key] : item;
			if (typeof name !== "string" || !NAME.test(name))
				problems.push(
					`${table}[${i}]: name must be lower_snake_case, got ${JSON.stringify(name)}`,
				);
			else if (seen.has(name))
				problems.push(`${table}: duplicate name "${name}"`);
			seen.add(name);
		}
		names[table] = seen;
	};
	for (const key of ["parts", "events", ...Object.keys(TABLES)]) {
		if (!Array.isArray(content?.[key]))
			problems.push(`missing the "${key}" list`);
	}
	const extra = Object.keys(content ?? {}).filter(
		(k) =>
			![
				"parts",
				"events",
				"comic",
				"sounds",
				"voices",
				...Object.keys(TABLES),
			].includes(k),
	);
	for (const k of extra) problems.push(`unknown top-level list "${k}"`);
	if (problems.length) return problems;

	unique("parts", content.parts);
	const ids = new Set();
	for (const p of content.parts) {
		if (!Number.isInteger(p.id) || p.id < 0 || p.id >= PART_SLOTS)
			problems.push(
				`parts: "${p.name}" needs an id from 0 to ${PART_SLOTS - 1}`,
			);
		else if (ids.has(p.id))
			problems.push(`parts: duplicate id ${p.id} ("${p.name}")`);
		ids.add(p.id);
		for (const k of Object.keys(p))
			if (!["name", "id", "flat", "tinted", "dyed"].includes(k))
				problems.push(`parts: "${p.name}" has unknown field "${k}"`);
	}
	unique("events", content.events, null);
	validateComic(content.comic, problems);
	validateSounds(content.sounds, content.events, problems);
	validateVoices(content.voices, content.events, problems);
	for (const table of Object.keys(TABLES)) unique(table, content[table]);

	for (const [table, def] of Object.entries(TABLES)) {
		for (const item of content[table]) {
			const where = `${table}: "${item.name}"`;
			for (const k of Object.keys(item))
				if (k !== "name" && !(k in def.fields))
					problems.push(`${where} has unknown field "${k}"`);
			for (const [field, spec] of Object.entries(def.fields)) {
				const [type, fallback] = Array.isArray(spec) ? spec : [spec];
				const v = item[field] ?? fallback;
				if (v === undefined) {
					problems.push(`${where} is missing "${field}"`);
					continue;
				}
				const bad = (want) =>
					problems.push(
						`${where}: "${field}" should be ${want}, got ${JSON.stringify(v)}`,
					);
				if (type === "f32") {
					if (!isNum(v)) bad("a number");
				} else if (type === "u8") {
					if (!Number.isInteger(v) || v < 0 || v > 255)
						bad("a whole number from 0 to 255");
				} else if (type === "bool") {
					if (typeof v !== "boolean") bad("true or false");
				} else if (type === "str") {
					if (typeof v !== "string") bad("a string");
				} else if (type === "f32x2" || type === "f32x3") {
					const n = Number(type.slice(4));
					if (!Array.isArray(v) || v.length !== n || !v.every(isNum))
						bad(`${n} numbers`);
				} else if (type === "part") {
					if (!names.parts.has(v))
						problems.push(
							`${where}: "${field}" names part "${v}", which is not defined`,
						);
				} else if (type.startsWith("ref:")) {
					const target = type.slice(4);
					if (!names[target].has(v))
						problems.push(
							`${where}: "${field}" names ${target} "${v}", which is not defined`,
						);
				} else if (type.startsWith("refs:")) {
					const target = type.slice(5);
					if (!Array.isArray(v) || !v.length) bad(`a list of ${target} names`);
					else
						for (const r of v)
							if (!names[target].has(r))
								problems.push(
									`${where}: "${field}" names ${target} "${r}", which is not defined`,
								);
				} else if (type.startsWith("enum:")) {
					const values = ENUMS[type.slice(5)];
					const ok = Array.isArray(values) ? values.includes(v) : v in values;
					if (!ok)
						bad(
							`one of ${(Array.isArray(values) ? values : Object.keys(values)).join(", ")}`,
						);
				} else if (type.startsWith("waves:")) {
					const target = type.slice(6);
					if (
						!Array.isArray(v) ||
						!v.length ||
						!v.every((w) => Array.isArray(w) && w.length)
					)
						bad(`a list of waves, each a list of ${target} names`);
					else
						for (const w of v)
							for (const r of w)
								if (!names[target].has(r))
									problems.push(
										`${where}: "${field}" names ${target} "${r}", which is not defined`,
									);
				} else if (type === "phases") {
					if (
						!Array.isArray(v) ||
						!v.length ||
						!v.every((n) => n === 1 || n === 2)
					)
						bad("a list of boss phases, 1 or 2");
				} else if (type === "pose") {
					const keys = ["dx", "dy", "tilt", "sx", "sy"];
					if (
						!v ||
						typeof v !== "object" ||
						Object.keys(v).length !== keys.length ||
						!keys.every((k) => isNum(v[k]))
					)
						bad(`{ ${keys.join(", ")} } numbers`);
				} else if (type === "sheet") {
					if (
						v !== null &&
						(!v ||
							typeof v !== "object" ||
							Object.keys(v).length !== SHEET_KEYS.length ||
							!SHEET_KEYS.every((k) => isNum(v[k])))
					)
						bad(`{ ${SHEET_KEYS.join(", ")} } numbers`);
				} else if (type === "rigparts") {
					const keys = {
						part: "part",
						x: "num",
						y: "num",
						hw: "num",
						hh: "num",
						rot: "num",
						color: "rgb",
						held: "bool",
					};
					if (!Array.isArray(v) || !v.length) bad("a list of parts");
					else
						for (const [i, rp] of v.entries()) {
							const ok =
								rp &&
								typeof rp === "object" &&
								Object.keys(rp).length === Object.keys(keys).length &&
								Object.entries(keys).every(([k, t]) =>
									t === "num"
										? isNum(rp[k])
										: t === "bool"
											? typeof rp[k] === "boolean"
											: t === "rgb"
												? Array.isArray(rp[k]) &&
													rp[k].length === 3 &&
													rp[k].every(isNum)
												: names.parts.has(rp[k]),
								);
							if (!ok)
								problems.push(
									`${where}: part ${i} needs ${Object.keys(keys).join(", ")}, with a defined part name`,
								);
						}
				} else if (type === "target") {
					if (!(v in TARGETS) && !names.skills.has(v))
						problems.push(
							`${where}: "${field}" should be any, character, roll or a skill name, got ${JSON.stringify(v)}`,
						);
				} else if (type.startsWith("opt:")) {
					const target = type.slice(4);
					if (v !== "none" && !names[target].has(v))
						problems.push(
							`${where}: "${field}" names ${target} "${v}", which is not defined`,
						);
				} else if (type === "after") {
					const ok =
						v === "none" ||
						(v?.shot &&
							isNum(v.shot.speed) &&
							isNum(v.shot.r) &&
							Object.keys(v).length === 1) ||
						(v?.wave &&
							isNum(v.wave.to) &&
							isNum(v.wave.speed) &&
							isNum(v.wave.band) &&
							Object.keys(v).length === 1);
					if (!ok)
						bad(
							'"none", { "shot": { speed, r } } or { "wave": { to, speed, band } }',
						);
				}
			}
		}
	}
	return problems;
}

function rustValue(type, v) {
	if (type === "f32") return f32(v);
	if (type === "u8") return String(v);
	if (type === "bool") return String(v);
	if (type === "f32x2") return `(${v.map(f32).join(", ")})`;
	if (type === "f32x3") return `[${v.map(f32).join(", ")}]`;
	if (type === "part") return `P_${upper(v)}`;
	if (type.startsWith("ref:"))
		return `${TABLES[type.slice(4)].prefix}${upper(v)}`;
	if (type.startsWith("refs:"))
		return `&[${v.map((r) => `${TABLES[type.slice(5)].prefix}${upper(r)}`).join(", ")}]`;
	if (type === "enum:weight") return String(ENUMS.weight[v]);
	if (type.startsWith("enum:")) return `${type.slice(5)}::${pascal(v)}`;
	if (type.startsWith("waves:")) {
		const prefix = TABLES[type.slice(6)].prefix;
		return `&[${v.map((w) => `&[${w.map((r) => `${prefix}${upper(r)}`).join(", ")}]`).join(", ")}]`;
	}
	if (type === "phases")
		return String(v.reduce((m, n) => m | (1 << (n - 1)), 0));
	if (type === "pose")
		return `Pose { dx: ${f32(v.dx)}, dy: ${f32(v.dy)}, tilt: ${f32(v.tilt)}, sx: ${f32(v.sx)}, sy: ${f32(v.sy)} }`;
	if (type === "sheet")
		return `SheetPose { ${SHEET_KEYS.map((k) => `${k}: ${f32(v ? v[k] : 0)}`).join(", ")} }`;
	if (type === "rigparts") {
		return `&[${v.map((p) => `RigPart { part: P_${upper(p.part)}, x: ${f32(p.x)}, y: ${f32(p.y)}, hw: ${f32(p.hw)}, hh: ${f32(p.hh)}, rot: ${f32(p.rot)}, color: [${p.color.map(f32).join(", ")}], held: ${p.held} }`).join(", ")}]`;
	}
	if (type === "target") return TARGETS[v] ?? `Target::Skill(SK_${upper(v)})`;
	if (type.startsWith("opt:"))
		return v === "none"
			? "0"
			: `${TABLES[type.slice(4)].prefix}${upper(v)} + 1`;
	if (type === "after") {
		if (v === "none") return "After::None";
		if (v.shot)
			return `After::Shot { speed: ${f32(v.shot.speed)}, r: ${f32(v.shot.r)} }`;
		return `After::Wave { to: ${f32(v.wave.to)}, speed: ${f32(v.wave.speed)}, band: ${f32(v.wave.band)} }`;
	}
	throw new Error(`no Rust form for ${type}`);
}

const HEADER = (comment) =>
	`${comment} Generated by tools/content.mjs from ${SOURCE}. Do not edit; change ${SOURCE} and run ./build.sh.\n`;

/** Generate the three files. Throws when the content has problems. */
export function generate(content) {
	const problems = validate(content);
	if (problems.length)
		throw new Error(`${SOURCE} has problems:\n  ${problems.join("\n  ")}`);

	// Rust.
	const rs = [
		HEADER("//!"),
		"#![allow(clippy::all)]",
		"",
		"use crate::defs::Kind;",
		"use crate::moves::{After, Move, Special, Stance};",
		"use crate::skills::{AreaKind, SkillDef, SkillKind};",
		"use crate::cards::{Card, Effect, Element, Target};",
		"use crate::rooms::Room;",
		"use crate::rigs::{Pose, Rig, RigPart, SheetPose};",
		"",
	];
	rs.push("// Part ids.");
	for (const p of content.parts)
		rs.push(`pub const P_${upper(p.name)}: f32 = ${f32(p.id)};`);
	rs.push(
		`/// Every defined part id.`,
		`pub const PARTS: [f32; ${content.parts.length}] = [${content.parts.map((p) => `P_${upper(p.name)}`).join(", ")}];`,
	);
	rs.push(
		"",
		"/// A rig's 3D pose numbers by name, in the order `jr_set_pose` numbers them.",
		`pub const SHEET_KEYS: [&str; ${SHEET_KEYS.length}] = [${SHEET_KEYS.map((k) => JSON.stringify(k)).join(", ")}];`,
	);
	rs.push(
		"",
		"/// The comic hit effects' numbers (`comic.numbers`), in the order `jr_set_comic` numbers them: see `crate::comic`.",
		"#[derive(Clone, Copy, Debug, PartialEq)]",
		"pub struct ComicTune {",
		...COMIC_KEYS.map((k) => `    pub ${k}: f32,`),
		"}",
		"impl ComicTune {",
		"    pub const DEFAULT: ComicTune = ComicTune {",
		...COMIC_KEYS.map((k) => `        ${k}: ${f32(content.comic.numbers[k])},`),
		"    };",
		`    pub const KEYS: [&'static str; ${COMIC_KEYS.length}] = [${COMIC_KEYS.map((k) => JSON.stringify(k)).join(", ")}];`,
		"    /// A number by its index in `KEYS`, for the ?fx setter.",
		"    pub fn field_mut(&mut self, i: usize) -> Option<&mut f32> {",
		"        Some(match i {",
		...COMIC_KEYS.map((k, i) => `            ${i} => &mut self.${k},`),
		"            _ => return None,",
		"        })",
		"    }",
		"}",
	);
	rs.push("", "// Event types, read by the host for sound and damage numbers.");
	content.events.forEach((e, i) => {
		rs.push(`pub const EV_${upper(e)}: f32 = ${f32(i + 1)};`);
	});
	for (const [table, def] of Object.entries(TABLES)) {
		const list = content[table];
		rs.push("", `// ${table}`);
		list.forEach((item, i) => {
			rs.push(`pub const ${def.prefix}${upper(item.name)}: ${def.id} = ${i};`);
		});
		rs.push(`pub const N_${upper(table)}: usize = ${list.length};`);
		rs.push(`pub const ${upper(table)}: [${def.rust}; ${list.length}] = [`);
		for (const item of list) {
			const fields = Object.entries(def.fields)
				.map(([f, spec]) =>
					Array.isArray(spec)
						? [f, spec[0], item[f] ?? spec[1]]
						: [f, spec, item[f]],
				)
				.filter(([, t]) => t !== "str")
				.map(([f, t, v]) => `${f}: ${rustValue(t, v)}`);
			rs.push(
				`    // ${item.name}`,
				`    ${def.rust} { ${fields.join(", ")} },`,
			);
		}
		rs.push("];");
	}

	// JavaScript.
	const js = [
		HEADER("//"),
		"/** Part names and ids. Names can be given an image in assets/parts.json. */",
	];
	js.push(
		`export const PART_IDS = ${JSON.stringify(Object.fromEntries(content.parts.map((p) => [p.name, p.id])), null, 2)};`,
		"",
	);
	js.push(
		`export const EVENT = ${JSON.stringify(Object.fromEntries(content.events.map((e, i) => [upper(e), i + 1])), null, 2)};`,
	);
	js.push(
		"",
		"/** A rig's 3D pose numbers by name, in the order jr_set_pose numbers them. */",
		`export const SHEET_KEYS = ${JSON.stringify(SHEET_KEYS)};`,
		"",
		"/** The comic hit effects' numbers by name, in the order jr_set_comic numbers them. */",
		`export const COMIC_KEYS = ${JSON.stringify(COMIC_KEYS)};`,
		"/** The comic hit effects' numbers (`numbers`), which the core uses. */",
		`export const COMIC = ${JSON.stringify(content.comic, null, 2)};`,
	);
	for (const table of Object.keys(TABLES)) {
		js.push(
			"",
			`/** ${table}, indexed by id. */`,
			`export const ${upper(table)} = ${JSON.stringify(
				content[table].map((item, id) => ({ id, ...item })),
				null,
				2,
			)};`,
		);
	}

	js.push(
		"",
		"/** Sound recipes by name (an event's name, or ui and confirm), played by src/audio.js. Every layer field is filled in. */",
		`export const SOUNDS = ${JSON.stringify(
			Object.fromEntries(
				(content.sounds ?? []).map((s) => [
					s.name,
					{
						gap: s.gap ?? 0.02,
						...(s.pitch ? { pitch: s.pitch } : {}),
						layers: s.layers.map(fullLayer),
					},
				]),
			),
			null,
			2,
		)};`,
	);

	js.push(
		"",
		'/** Voice lines by key (decision 0010): the event, plus " medium+" or " heavy+" for a heavier skill\'s entry. Played by src/audio.js; `weight` is a number, as skill events send it. */',
		`export const VOICES = ${JSON.stringify(
			Object.fromEntries(
				(content.voices ?? []).map((v) => {
					const full = fullVoice(v);
					return [voiceKey(v.name, full.weight), full];
				}),
			),
			null,
			2,
		)};`,
	);

	// WGSL.
	const wgsl = [HEADER("//"), "// Part ids."];
	for (const p of content.parts)
		wgsl.push(`const P_${upper(p.name)}: i32 = ${p.id};`);
	const flat = content.parts
		.filter((p) => p.flat)
		.map((p) => `part == P_${upper(p.name)}`);
	wgsl.push(
		"",
		"// Parts drawn as flat ink or wash: no outline, margin or shadow.",
		`fn isFlat(part: i32) -> bool {`,
		`  return ${flat.join(" || ") || "false"};`,
		"}",
	);
	const tinted = content.parts
		.filter((p) => p.tinted)
		.map((p) => `part == P_${upper(p.name)}`);
	wgsl.push(
		"",
		"// Parts cut from coloured paper: the margin and back are the part's own colour, not white, and the outline is faint.",
		`fn isTinted(part: i32) -> bool {`,
		`  return ${tinted.join(" || ") || "false"};`,
		"}",
	);
	const dyed = content.parts
		.filter((p) => p.dyed)
		.map((p) => `part == P_${upper(p.name)}`);
	wgsl.push(
		"",
		"// Traced images drawn in the part's colour: the drawing's white takes the colour, its ink and the paper margin stay as they are.",
		`fn isDyed(part: i32) -> bool {`,
		`  return ${dyed.join(" || ") || "false"};`,
		"}",
	);

	return {
		rust: `${rs.join("\n")}\n`,
		js: `${js.join("\n")}\n`,
		wgsl: `${wgsl.join("\n")}\n`,
	};
}

/**
 * The rows of assets/sounds/SOURCES.md's table, by file: `{ license, source }`. Rows are `| file | license | source |`;
 * the header and divider rows are skipped.
 */
export function parseSoundSources(text) {
	const rows = new Map();
	for (const line of text.split("\n")) {
		const cells = line
			.trim()
			.replace(/^\||\|$/g, "")
			.split("|")
			.map((c) => c.trim().replace(/^`|`$/g, ""));
		if (cells.length < 3 || !SOUND_FILE.test(cells[0])) continue;
		rows.set(cells[0], { license: cells[1], source: cells.slice(2).join("|") });
	}
	return rows;
}

/**
 * Problems with the sound files: `files` maps each file in assets/sounds/ to its size in bytes, `sources` is
 * SOURCES.md's text (empty when missing).
 */
export function checkSoundFiles(content, files, sources) {
	const problems = [];
	const listed = parseSoundSources(sources);
	for (const v of content.voices ?? [])
		for (const c of Array.isArray(v?.clips) ? v.clips : [])
			if (SOUND_FILE.test(c) && !files.has(c))
				problems.push(`voices: "${v.name}": ${SOUND_DIR}/${c} does not exist`);
	for (const s of content.sounds ?? [])
		for (const [j, l] of (s.layers ?? []).entries())
			if (l?.kind === "sample" && SOUND_FILE.test(l.file) && !files.has(l.file))
				problems.push(
					`sounds: "${s.name}" layer ${j}: ${SOUND_DIR}/${l.file} does not exist`,
				);
	let total = 0;
	for (const [file, size] of files) {
		total += size;
		if (!SOUND_FILE.test(file)) {
			problems.push(
				`${SOUND_DIR}/${file}: only .mp3 files with lowercase names (a-z, 0-9 and -) belong here`,
			);
			continue;
		}
		if (size > SOUND_LIMITS.file)
			problems.push(
				`${SOUND_DIR}/${file} is ${Math.ceil(size / 1024)} KB, over the ${SOUND_LIMITS.file / 1024} KB limit per file`,
			);
		const row = listed.get(file);
		if (!row)
			problems.push(
				`${SOUND_DIR}/${file} is not listed in ${SOUND_DIR}/SOURCES.md`,
			);
		else if (!SOUND_LICENSES.includes(row.license))
			problems.push(
				`${SOUND_DIR}/SOURCES.md: ${file} has license "${row.license}"; only ${SOUND_LICENSES.join(" or ")} is allowed`,
			);
	}
	if (total > SOUND_LIMITS.total)
		problems.push(
			`${SOUND_DIR}/ holds ${(total / 1024 / 1024).toFixed(2)} MB of sound files, over the ${SOUND_LIMITS.total / 1024 / 1024} MB limit`,
		);
	for (const file of listed.keys())
		if (!files.has(file))
			problems.push(
				`${SOUND_DIR}/SOURCES.md lists ${file}, which is not in the folder`,
			);
	return problems;
}

/** The files in `files` that no sample layer or voice names. */
export function unusedSoundFiles(content, files) {
	const used = new Set([
		...(content.sounds ?? []).flatMap((s) =>
			(s.layers ?? []).filter((l) => l?.kind === "sample").map((l) => l.file),
		),
		...(content.voices ?? []).flatMap((v) =>
			Array.isArray(v?.clips) ? v.clips : [],
		),
	]);
	return [...files.keys()].filter((f) => !used.has(f));
}

/** The files in assets/sounds/ besides SOURCES.md, with their sizes, and SOURCES.md's text. */
async function readSoundFiles() {
	const dir = join(ROOT, SOUND_DIR);
	const names = await readdir(dir).catch(() => []);
	const files = new Map();
	for (const name of names) {
		if (name === "SOURCES.md" || name.startsWith(".")) continue;
		files.set(name, (await stat(join(dir, name))).size);
	}
	const sources = await readFile(join(dir, "SOURCES.md"), "utf8").catch(
		() => "",
	);
	return { files, sources };
}

async function main() {
	const check = process.argv.includes("--check");
	const content = JSON.parse(await readFile(join(ROOT, SOURCE), "utf8"));
	let out;
	try {
		out = generate(content);
	} catch (err) {
		console.error(err.message);
		process.exit(1);
	}
	const { files, sources } = await readSoundFiles();
	const soundProblems = checkSoundFiles(content, files, sources);
	const unused = unusedSoundFiles(content, files);
	const unusedNote = `not used by any sound or voice in ${SOURCE}: ${unused.join(", ")}. Delete them (and their rows in ${SOUND_DIR}/SOURCES.md), or paste the copied values from ?sounds.`;
	if (unused.length && check)
		soundProblems.push(`${SOUND_DIR}/ has files ${unusedNote}`);
	else if (unused.length)
		console.warn(`Warning: ${SOUND_DIR}/ has files ${unusedNote}`);
	if (soundProblems.length) {
		console.error(
			`Problems with the sound files:\n  ${soundProblems.join("\n  ")}`,
		);
		process.exit(1);
	}
	const stale = [];
	for (const [key, path] of Object.entries(OUT)) {
		const file = join(ROOT, path);
		const now = await readFile(file, "utf8").catch(() => "");
		if (now === out[key]) continue;
		if (check) stale.push(path);
		else await writeFile(file, out[key]);
	}
	if (stale.length) {
		console.error(
			`Out of date with ${SOURCE}: ${stale.join(", ")}. Run ./build.sh and commit them.`,
		);
		process.exit(1);
	}
	console.log(
		check
			? "content: up to date"
			: `content: wrote ${Object.values(OUT).join(", ")}`,
	);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
