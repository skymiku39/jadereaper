// Jointed puppets (2D rigs): a traced character cut into paper pieces that are pinned together at joints and moved
// by keyframed clips. The core poses them (core/src/bones.rs); this file holds what the host knows about them.
//
// assets/rigs.json says which rig of content/game.json is jointed: the rig file it uses (assets/rigs/<name>.json),
// the game part its pieces stand in for (the host, which assets/characters.json maps to a traced drawing), and which
// of the file's presets plays. A preset of null leaves that rig as one sheet.
//
// A rig file holds presets for one traced drawing. A preset is a list of bones and a set of clips:
//
//   { "id": "doll", "name": "Paper doll", "about": "...", "fps": 0, "flat": 0,
//     "bones": [ { "id": "body", "parent": null, "pivot": [x, y], "z": 0, "rest": true },
//                { "id": "head", "parent": "body", "pivot": [x, y], "z": 1, "cut": [[[x, y], ...]] } ],
//     "clips": { "idle": { "len": 1.6, "keys": { "head": [ { "t": 0, "rot": -3, "ease": "smooth" }, ... ] } } } }
//
// Everything is in the drawing's own units (its character JSON's `size`), with y down. A bone's `cut` is a list of
// closed outlines round what it carries; the one bone marked `rest` carries whatever no other bone cut out. Where
// cuts overlap, the bone with the higher `z` keeps the ink and the lower one keeps plain paper there, so nothing
// shows a hole when the upper piece moves away. A key turns its bone about its pivot (`rot`, degrees, clockwise),
// shifts it (`x`, `y`) and scales it (`sx`, `sy`), and eases into the next key (`ease`). `fps` above 0 holds each
// pose for that share of a second, like stop motion; `flat` is how much of the rig's old whole-puppet poses stays
// (the tilt, the shift, the waddle; of the squash only what scales both ways alike, since a quad cannot shear);
// `seams` is "cut" (the rest bone and every piece with a `tab` has its own paper margin, the default) or "joined"
// (only the drawing's outline does).
//
// The rest bone's paper is the whole drawing's, so a piece inside the drawing (a face) never shows a hole when it
// moves. A piece that sticks out of the drawing (an ear, a tail) would leave its shape behind instead, so give it a
// `tab`: the rest bone then keeps nothing under that piece's cut but a round tab of that radius at its pivot, which
// covers the joint as the piece turns (`tab: 0` keeps nothing). Under a piece in front of the rest bone the tab is
// plain paper, with a pen line round its edge for when that piece comes off; over a piece behind it (a lower `z`)
// the tab keeps the rest bone's lines too.
//
// Nothing here touches the page, so the tool tests can check the rig files with it.

/** The clips, in the core's order (C_* in core/src/bones.rs). */
export const CLIPS = [
	"idle",
	"walk",
	"windup",
	"strike",
	"recover",
	"hurt",
	"die",
	"roll",
];
/** What each clip is for and how the game times it. */
export const CLIP_ABOUT = {
	idle: "Standing still. Loops, in seconds.",
	walk: "Moving. Loops, in seconds; one loop is two steps.",
	windup:
		"Charging a skill or winding up an attack. Stretched over however long that takes.",
	strike:
		"The moment the attack is out. Stretched over the attack's active window.",
	recover: "After the attack. Stretched over the recovery.",
	hurt: "Played from the moment of a hit, in seconds, then held on its last key until the character moves again.",
	die: "A killed enemy's last second, stretched over it. The paper also spins, as before.",
	roll: "The player's roll, stretched over the part of it that moves.",
};
/** Clips that repeat; the others play once. */
export const LOOPED = ["idle", "walk"];
/** How a key eases into the next one, in the core's order (EASE_* in core/src/bones.rs). */
export const EASES = ["linear", "smooth", "hold", "in", "out", "back"];
/** How a preset's pieces meet: "cut" gives the rest bone and every piece that sticks out (a `tab`) its own paper
 * margin, like pieces pinned together; "joined" keeps the margin to the drawing's own outline, so the drawing
 * bends at the cuts as one sheet. A piece cut from inside the drawing never has a margin of its own. */
export const SEAMS = ["cut", "joined"];
/** Most bones a preset can have (MAX_BONES in core/src/bones.rs; each rig has this many part ids). */
export const MAX_BONES = 8;
/** A key's numbers and what each is when left out. */
export const KEY_REST = { rot: 0, x: 0, y: 0, sx: 1, sy: 1 };

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isPoint = (p) => Array.isArray(p) && p.length === 2 && p.every(isNum);

/** The part name of a rig's bone image (content/game.json has `MAX_BONES` of them per jointed rig). */
export const bonePart = (rig, i) => `${rig}_bone_${i}`;

/** Problems with a rig file, as a list of sentences; empty when it is fine. */
export function validateRig(file) {
	const problems = [];
	const bad = (msg) => problems.push(msg);
	if (!file || typeof file !== "object") return ["not an object"];
	if (typeof file.character !== "string")
		bad("`character` must name a file in assets/characters/");
	if (typeof file.part !== "string")
		bad("`part` must name a part of that character");
	if (!Array.isArray(file.presets) || !file.presets.length)
		return [...problems, "`presets` must list at least one preset"];
	const seen = new Set();
	for (const p of file.presets) {
		const at = `preset "${p?.id}"`;
		if (!p || typeof p.id !== "string" || !/^[a-z][a-z0-9-]*$/.test(p.id)) {
			bad(`${at}: needs an id of lower-case letters, digits and dashes`);
			continue;
		}
		if (seen.has(p.id)) bad(`${at}: duplicate id`);
		seen.add(p.id);
		if (typeof p.name !== "string" || !p.name) bad(`${at}: needs a name`);
		if (!isNum(p.fps ?? 0) || (p.fps ?? 0) < 0)
			bad(`${at}: fps must be 0 or more`);
		if (!isNum(p.flat ?? 0) || (p.flat ?? 0) < 0 || (p.flat ?? 0) > 1)
			bad(`${at}: flat must be from 0 to 1`);
		if (!SEAMS.includes(p.seams ?? "cut"))
			bad(`${at}: seams must be one of ${SEAMS.join(", ")}`);
		const bones = Array.isArray(p.bones) ? p.bones : [];
		if (!bones.length || bones.length > MAX_BONES)
			bad(`${at}: needs 1 to ${MAX_BONES} bones`);
		const ids = new Set();
		for (const b of bones) {
			const where = `${at}, bone "${b?.id}"`;
			if (!b || typeof b.id !== "string" || !b.id) {
				bad(`${at}: a bone has no id`);
				continue;
			}
			if (ids.has(b.id)) bad(`${where}: duplicate id`);
			ids.add(b.id);
			if (!isPoint(b.pivot)) bad(`${where}: pivot must be [x, y]`);
			if (!isNum(b.z ?? 0)) bad(`${where}: z must be a number`);
			if (b.tab !== undefined && (!isNum(b.tab) || b.tab < 0 || b.rest))
				bad(`${where}: tab must be 0 or more, and not on the rest bone`);
			if (b.rest) {
				if (b.cut?.length) bad(`${where}: the rest bone has no cut`);
			} else if (
				!Array.isArray(b.cut) ||
				!b.cut.length ||
				!b.cut.every(
					(loop) =>
						Array.isArray(loop) && loop.length >= 3 && loop.every(isPoint),
				)
			)
				bad(`${where}: cut must be a list of outlines of 3 or more [x, y]`);
		}
		if (bones.filter((b) => b?.rest).length > 1)
			bad(`${at}: only one bone can be the rest`);
		for (const b of bones) {
			if (b?.parent == null) continue;
			if (!ids.has(b.parent))
				bad(`${at}, bone "${b.id}": no bone "${b.parent}" to pin it to`);
			// Following the parents must end, not go round.
			let up = b,
				steps = 0;
			while (up?.parent != null && steps++ <= bones.length)
				up = bones.find((o) => o?.id === up.parent);
			if (steps > bones.length)
				bad(`${at}, bone "${b.id}": its parents go round in a circle`);
		}
		for (const [name, clip] of Object.entries(p.clips ?? {})) {
			const where = `${at}, clip "${name}"`;
			if (!CLIPS.includes(name)) {
				bad(`${where}: not one of ${CLIPS.join(", ")}`);
				continue;
			}
			if (!isNum(clip?.len) || clip.len <= 0)
				bad(`${where}: len must be above 0`);
			for (const [bone, keys] of Object.entries(clip?.keys ?? {})) {
				if (!ids.has(bone)) bad(`${where}: keys for a bone "${bone}" it lacks`);
				if (!Array.isArray(keys)) {
					bad(`${where}, bone "${bone}": keys must be a list`);
					continue;
				}
				let last = -Infinity;
				for (const k of keys) {
					if (!isNum(k?.t) || k.t < 0 || k.t > clip.len + 1e-6)
						bad(`${where}, bone "${bone}": a key's t must be from 0 to len`);
					if (k?.t < last)
						bad(`${where}, bone "${bone}": keys must be in time order`);
					last = k?.t;
					for (const f of Object.keys(KEY_REST))
						if (k?.[f] !== undefined && !isNum(k[f]))
							bad(`${where}, bone "${bone}": ${f} must be a number`);
					if (k?.ease !== undefined && !EASES.includes(k.ease))
						bad(
							`${where}, bone "${bone}": ease must be one of ${EASES.join(", ")}`,
						);
					for (const f of Object.keys(k ?? {}))
						if (f !== "t" && f !== "ease" && !(f in KEY_REST))
							bad(`${where}, bone "${bone}": unknown key field "${f}"`);
				}
			}
		}
	}
	return problems;
}

/** A preset's bones with every parent before its children, each with its place in the stack (`order`, 0 at the
 * back) and its parent's index in the returned list (-1 for none). */
export function orderBones(preset) {
	const bones = preset.bones ?? [];
	const byZ = [...bones.keys()].sort(
		(a, b) => (bones[a].z ?? 0) - (bones[b].z ?? 0) || a - b,
	);
	const out = [];
	const placed = new Map();
	const place = (i, guard = 0) => {
		const b = bones[i];
		if (placed.has(b.id) || guard > bones.length) return;
		const parent = bones.findIndex((o) => o.id === b.parent);
		if (b.parent != null && parent >= 0) place(parent, guard + 1);
		placed.set(b.id, out.length);
		out.push({
			bone: b,
			parent: b.parent != null ? (placed.get(b.parent) ?? -1) : -1,
			order: byZ.indexOf(i),
		});
	};
	bones.forEach((_, i) => {
		place(i);
	});
	return out;
}

/** Twice the signed area of a closed outline: positive when it runs clockwise on screen (y down). */
const area2 = (loop) =>
	loop.reduce((a, [x, y], i) => {
		const [nx, ny] = loop[(i + 1) % loop.length];
		return a + (x * ny - nx * y);
	}, 0);
/** The outline running clockwise, so several of them fill as their union. */
export const clockwise = (loop) =>
	area2(loop) < 0 ? [...loop].reverse() : loop;

/**
 * What each bone of a preset carries, for cutting the drawing: `ink` is where its lines and ink fills show and
 * `paper` where its paper fill shows, each as `{ all, add, cut }`: `all` starts from the whole drawing, `add` is
 * a list of outlines whose union it is otherwise, `cut` lists outlines taken out of it one by one, and `hole`
 * lists outlines taken out apart from a disc (`{ loop, at, r, front }`: a bone's `tab`, and whether that bone lies
 * in front of this one).
 */
export function boneRegions(preset) {
	const bones = preset.bones ?? [];
	const cuts = bones.map((b) => (b.rest ? [] : (b.cut ?? []).map(clockwise)));
	return bones.map((b, i) => {
		if (b.rest) {
			// A bone with a tab: the rest keeps only a disc under (or, for a bone behind it, over) its cut. `front`
			// marks the disc of a bone in front, which hides it until that bone comes off.
			const tabs = (behind) =>
				bones.flatMap((o, j) =>
					!o.rest &&
					o.tab !== undefined &&
					(behind === undefined || (o.z ?? 0) < (b.z ?? 0) === behind)
						? cuts[j].map((loop) => ({
								loop,
								at: o.pivot,
								r: o.tab,
								front: (o.z ?? 0) >= (b.z ?? 0),
							}))
						: [],
				);
			const behind = (o) => o.tab !== undefined && (o.z ?? 0) < (b.z ?? 0);
			return {
				// The rest: every line no other bone took, on paper that runs under all of them.
				ink: {
					all: true,
					add: [],
					cut: bones.flatMap((o, j) => (o.rest || behind(o) ? [] : cuts[j])),
					hole: tabs(true),
				},
				paper: { all: true, add: [], cut: [], hole: tabs() },
			};
		}
		const above = bones.flatMap((o, j) => {
			const higher =
				(o.z ?? 0) > (b.z ?? 0) || ((o.z ?? 0) === (b.z ?? 0) && j > i);
			return j !== i && !o.rest && higher ? cuts[j] : [];
		});
		return {
			ink: { all: false, add: cuts[i], cut: above },
			paper: { all: false, add: cuts[i], cut: [] },
		};
	});
}

/** The box round a bone's cut, `[x0, y0, x1, y1]`, or null for the rest bone. */
export function cutBounds(bone) {
	if (bone.rest || !bone.cut?.length) return null;
	const pts = bone.cut.flat();
	return [
		Math.min(...pts.map((p) => p[0])),
		Math.min(...pts.map((p) => p[1])),
		Math.max(...pts.map((p) => p[0])),
		Math.max(...pts.map((p) => p[1])),
	];
}

const EASE_CURVE = {
	linear: (u) => u,
	smooth: (u) => u * u * (3 - 2 * u),
	hold: () => 0,
	in: (u) => u * u,
	out: (u) => 1 - (1 - u) * (1 - u),
	back: (u) => {
		const c = 1.70158,
			v = u - 1;
		return 1 + (c + 1) * v * v * v + c * v * v;
	},
};

/**
 * A bone's pose at time `t` of a clip, from its keys: `{ rot, x, y, sx, sy }` as a key has them. The same
 * in-betweening as the core's (`Clip::sample` in core/src/bones.rs), for the rig editor to start a new key from.
 */
export function sampleKeys(keys, t, len, looped) {
	const whole = (k) =>
		Object.fromEntries(
			Object.keys(KEY_REST).map((f) => [f, k?.[f] ?? KEY_REST[f]]),
		);
	if (!keys?.length) return whole();
	const mix = (a, b, u) => {
		const k = (EASE_CURVE[a.ease] ?? EASE_CURVE.linear)(
			Math.min(1, Math.max(0, u)),
		);
		const [p, q] = [whole(a), whole(b)];
		for (const f of Object.keys(p)) p[f] += (q[f] - p[f]) * k;
		return p;
	};
	const first = keys[0],
		last = keys[keys.length - 1];
	// A looped clip eases from its last key round to its first.
	const span = len - last.t + first.t;
	const round = looped && keys.length > 1 && span > 0;
	if (t <= first.t)
		return round && first.t > 0
			? mix(last, first, (t + len - last.t) / span)
			: whole(first);
	if (t >= last.t)
		return round ? mix(last, first, (t - last.t) / span) : whole(last);
	const i = keys.findIndex((k) => k.t > t);
	const [a, b] = [keys[i - 1], keys[i]];
	return b.t - a.t <= 0 ? whole(b) : mix(a, b, (t - a.t) / (b.t - a.t));
}

/** A preset of a rig file by id, or its first. */
export const presetOf = (file, id) =>
	file.presets.find((p) => p.id === id) ?? file.presets[0];

let loading = null;
/** assets/rigs.json and the rig files it names: `{ manifest, files }`. Fetched once. */
export function loadRigs() {
	loading ??= (async () => {
		let manifest = {};
		try {
			const res = await fetch("assets/rigs.json", { cache: "no-cache" });
			if (res.ok) manifest = await res.json();
		} catch {
			// No manifest: no rig is jointed.
		}
		const files = {};
		await Promise.all(
			[
				...new Set(
					Object.values(manifest)
						.map((m) => m?.rig)
						.filter(Boolean),
				),
			].map(async (name) => {
				try {
					const file = await (
						await fetch(`assets/rigs/${name}.json`, { cache: "no-cache" })
					).json();
					const problems = validateRig(file);
					if (problems.length) throw new Error(problems.join("; "));
					files[name] = file;
				} catch (err) {
					console.error(`Could not load the rig "${name}"`, err);
				}
			}),
		);
		return { manifest, files };
	})();
	return loading;
}

/**
 * Send baked rigs to the core (`jr_rig_*`). Each is what the bake worked out for one jointed rig: its id, its host
 * part's id, the preset, the bones laid out in world units, and how the drawing's units and facing map to the
 * core's (`scale`, and `mir`: -1 for a drawing that faces left). A rig in `clear` gets its one sheet back.
 */
export function sendRigs(core, rigs, clear = []) {
	if (!core.jr_rig_begin) return;
	for (const id of clear) core.jr_rig_clear(id);
	for (const r of rigs ?? []) {
		core.jr_rig_begin(
			r.rig,
			r.host,
			r.preset.fps ?? 0,
			r.preset.flat ?? 0,
			r.preset.seams === "joined" ? 1 : 0,
		);
		for (const b of r.bones)
			core.jr_rig_bone(
				r.rig,
				b.parent,
				b.part,
				b.cx,
				b.cy,
				b.hw,
				b.hh,
				b.px,
				b.py,
				b.order,
				b.edge ? 1 : 0,
			);
		CLIPS.forEach((name, c) => {
			const clip = r.preset.clips?.[name];
			if (!clip) return;
			core.jr_rig_clip(r.rig, c, clip.len, LOOPED.includes(name) ? 1 : 0);
			r.bones.forEach((b, i) => {
				for (const k of clip.keys?.[b.id] ?? [])
					core.jr_rig_key(
						r.rig,
						c,
						i,
						k.t,
						(((k.rot ?? 0) * Math.PI) / 180) * r.mir,
						(k.x ?? 0) * r.scale * r.mir,
						(k.y ?? 0) * r.scale,
						k.sx ?? 1,
						k.sy ?? 1,
						Math.max(0, EASES.indexOf(k.ease ?? "linear")),
					);
			});
		});
	}
}
