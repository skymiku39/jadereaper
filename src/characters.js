// Bake hand-traced characters (assets/characters/<name>.json, exported by the Lightbox) into part images.
//
// assets/characters.json maps a part name from PART_IDS to a part of a character, or to null to hide that
// part. Add "mirror": true to a mapping whose drawing faces left, since the core draws every puppet facing
// right. Each mapped part is drawn with Canvas2D in its character's boil poses (BOIL), each stroke with its own
// seeded wobble per pose, as the Lightbox's boil step shows it. The renderer packs the poses into the atlas and the
// core steps through them at the character's rate.
//
// The drawing is fitted into the box the core draws the part in, keeping its proportions and standing on the
// box's bottom edge, because the shader stretches an image to fill that box. Strokes are drawn BAKE.lineWidth world
// units wide, not at the width traced from the photo, so every character has the same line on screen.

/** Bake settings. The ?debug panel changes them at run time and re-bakes. */
export const BAKE = {
	// Tuned by the maintainer in the ?debug panel.
	lineWidth: 0.8, // every traced stroke, in world units, whatever the drawing's own scale
	texels: 6, // atlas pixels per world unit, so every character is equally sharp
};
import {
	boilSeed,
	curveThrough,
	heldPose,
	jitter,
	LINE_STYLE,
	rng,
} from "./boil.js";
import { RIGS } from "./content.js";
import {
	bonePart,
	boneRegions,
	cutBounds,
	loadRigs,
	orderBones,
	presetOf,
} from "./rigs.js";

/** The line boil a character gets unless BOIL gives it its own numbers. The rest are LINE_STYLE in boil.js. */
export const BOIL_DEFAULT = {
	amp: 0.25, // how far a stroke wobbles between poses, in world units
	fill: 0.6, // how far the paper and ink fills wobble, as a share of amp
	width: 0, // how much each stroke's width changes between poses (0.5: half as wide to half as wide again)
	fps: 4, // poses per second
	poses: 8, // poses per part, 1 (no boil) to 8
	variant: 0, // picks another set of random poses with the same numbers
	...LINE_STYLE,
};
/**
 * Each character's own line boil, by its file name in assets/characters/; only the numbers that differ from
 * BOIL_DEFAULT. Tuned by the maintainer in the boil gallery (?boil), whose "Copy values" gives this block.
 */
export const BOIL = {
	"normal-jipandan": {
		fps: 6,
		shift: 0.7,
		wave: 0.6,
		waveMin: 2,
		waveMax: 300,
		flow: 1,
		order: 2,
	},
	mon1: {
		fps: 6,
		shift: 0.7,
		wave: 0.6,
		waveMin: 2,
		waveMax: 300,
		flow: 1,
		order: 2,
	},
	mon2: {
		fps: 6,
		shift: 0.7,
		wave: 0.6,
		waveMin: 2,
		waveMax: 300,
		flow: 1,
		order: 2,
	},
	mon3: {
		fps: 6,
		shift: 0.7,
		wave: 0.6,
		waveMin: 2,
		waveMax: 300,
		flow: 1,
		order: 2,
	},
};
/** The traced characters and the parts each one draws, from assets/characters.json, for the boil gallery. */
export async function tracedCharacters() {
	const res = await fetch("assets/characters.json", { cache: "no-cache" });
	const manifest = res.ok ? await res.json() : {};
	const out = {};
	for (const [name, ref] of Object.entries(manifest)) {
		if (!ref) continue;
		out[ref.character] ??= [];
		out[ref.character].push(name);
	}
	return out;
}
/** One character's full boil settings. */
export const boilOf = (character, boil = BOIL) => ({
	...BOIL_DEFAULT,
	...boil[character],
});

const INK = "#2b2622";
const PAPER = "#fffdf6";
/** The colour a joined piece's paper margin is painted in (RIM in shader.wgsl): full red, no blue. */
const RIM = "#fffd00";

/** Width and height, in world units, of the box the core draws each part in at size 1 (core/src/game.rs and defs.rs). */
const BOX = {
	player_body: [80, 80],
	scythe: [40, 68],
	blot: [48, 48],
	wisp: [50, 42],
	brute: [60, 60],
	elite: [104, 104],
};

/**
 * How big each character is drawn. The ?debug panel changes them; the core scales its boxes by the same amount
 * (jr_set_draw_scale, in SIZE_ORDER), and the bake follows, so the line stays the same width on screen.
 */
// Tuned by the maintainer in the ?debug panel.
export const SIZE = { player: 1.35, blot: 1.85, wisp: 1, brute: 1, elite: 1 };
/** The core's order for jr_set_draw_scale: the player, then the enemy kinds. */
export const SIZE_ORDER = ["player", "blot", "wisp", "brute", "elite"];
/** Which character a part belongs to, for its size. */
const OWNER = {
	player_body: "player",
	player_head: "player",
	scythe: "player",
};

/** How big a part's character is drawn (SIZE). */
const sizeOf = (name) => SIZE[OWNER[name] ?? name] ?? 1;

/** The box a part is baked for, at its character's size. */
function boxOf(name) {
	const [w, h] = BOX[name] ?? [64, 64];
	const s = sizeOf(name);
	return [w * s, h * s];
}

/** Trace a smooth curve through the points onto the canvas path, as the Lightbox draws it. */
function curve(ctx, p, closed) {
	const { start, line, segs } = curveThrough(p, closed);
	ctx.moveTo(...start);
	if (line) {
		ctx.lineTo(...line);
		return;
	}
	for (const sg of segs) ctx.bezierCurveTo(...sg);
	if (closed) ctx.closePath();
}

function bounds(part, margin) {
	let x0 = Infinity,
		y0 = Infinity,
		x1 = -Infinity,
		y1 = -Infinity;
	for (const l of [
		...part.paper,
		...part.solid,
		...part.strokes.map((s) => s.pts),
	]) {
		for (const [x, y] of l) {
			x0 = Math.min(x0, x);
			y0 = Math.min(y0, y);
			x1 = Math.max(x1, x);
			y1 = Math.max(y1, y);
		}
	}
	return [x0 - margin, y0 - margin, x1 + margin, y1 + margin];
}

/**
 * How a part's drawing fits the box the core draws it in: `world` is world units per drawing unit, `lineW` and
 * `amp` the line's width and the boil's reach in drawing units, and `box` the drawing's own bounds (`x0`, `y0`,
 * `w`, `h`) inside the box in drawing units (`bw`, `bh`), where it stands on the bottom edge, centred.
 */
export function fitOf(part, [boxW, boxH], bake, boil) {
	// Fit in two passes: the margin for the line and the boil depends on the scale, which depends on the margin.
	let world = 1,
		lineW = part.width,
		amp = 0.9,
		box;
	for (let k = 0; k < 2; k++) {
		const [x0, y0, x1, y1] = bounds(part, lineW / 2 + amp * 2);
		const w = x1 - x0,
			h = y1 - y0;
		// The box in drawing units: big enough for the drawing, with the drawing on its bottom edge, centred.
		const bw = Math.max(w, (h * boxW) / boxH);
		world = boxW / bw;
		lineW = bake.lineWidth / world;
		amp = boil.amp / world;
		box = { x0, y0, w, h, bw, bh: (bw * boxH) / boxW };
	}
	return { world, lineW, amp, box, boxW, boxH };
}

/** A point of the drawing in world units from the middle of its box, as the core draws it (facing right). */
export const toWorld = (fit, mirror, [x, y]) => {
	const { box, world, boxW, boxH } = fit;
	const wx = (x - box.x0 + (box.bw - box.w) / 2) * world - boxW / 2;
	const wy = (y - box.y0 + box.bh - box.h) * world - boxH / 2;
	return [mirror ? -wx : wx, wy];
};

/** Add a closed outline to the canvas path. */
function outline(ctx, loop) {
	loop.forEach(([x, y], i) => {
		if (i) ctx.lineTo(x, y);
		else ctx.moveTo(x, y);
	});
	ctx.closePath();
}

/** Clip the canvas to a bone's region (`boneRegions` in rigs.js), in the drawing's units. */
function clipTo(ctx, region, { x0, y0, w, h }) {
	if (!region.all) {
		ctx.beginPath();
		for (const loop of region.add) outline(ctx, loop);
		ctx.clip("nonzero");
	}
	// Each outline taken out on its own, since they may overlap each other.
	for (const loop of region.cut) {
		ctx.beginPath();
		ctx.rect(x0 - w, y0 - h, w * 3, h * 3);
		outline(ctx, loop);
		ctx.clip("evenodd");
	}
	// An outline taken out apart from a disc: everything (clockwise), less the outline (the other way round), plus
	// the disc (clockwise again).
	for (const { loop, at, r } of region.hole ?? []) {
		ctx.beginPath();
		ctx.rect(x0 - w, y0 - h, w * 3, h * 3);
		outline(ctx, [...loop].reverse());
		if (r > 0) {
			ctx.moveTo(at[0] + r, at[1]);
			ctx.arc(at[0], at[1], r, 0, Math.PI * 2);
		}
		ctx.clip("nonzero");
	}
}

/**
 * Draw one pose of a part into a new canvas: shaped like its box, or for a bone's piece (`piece`: its `cell`
 * `[x0, y0, x1, y1]` in the drawing's units and its `region`) just that cell, with only what the bone carries.
 */
function bakePose(part, pi, pose, fit, bake, boil, mirror = false, piece) {
	const { world, lineW, amp, box, boxW, boxH } = fit;
	const s = world * bake.texels;
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (piece) {
		const [x0, y0, x1, y1] = piece.cell;
		canvas.width = Math.max(1, Math.round((x1 - x0) * s));
		canvas.height = Math.max(1, Math.round((y1 - y0) * s));
		ctx.setTransform(
			mirror ? -s : s,
			0,
			0,
			s,
			mirror ? x1 * s : -x0 * s,
			-y0 * s,
		);
	} else {
		canvas.width = Math.round(boxW * bake.texels);
		canvas.height = Math.round(boxH * bake.texels);
		// Mirrored about the box's middle, where the drawing is centred.
		const tx = ((box.bw - box.w) / 2 - box.x0) * s;
		ctx.setTransform(
			mirror ? -s : s,
			0,
			0,
			s,
			mirror ? canvas.width - tx : tx,
			(box.bh - box.h - box.y0) * s,
		);
	}
	// Variant 0 is the boil the game always had; each other variant shifts every seed to new poses.
	const v = boil.variant * 8;
	const seed = (kind, i) => boilSeed(kind, i, pose + v, pi);
	// What ties the drawings together (see LINE_STYLE): a seed per line shared by every drawing, this drawing's
	// place in the cycle, and the line's own seed in any drawing.
	const loop = (kind, i) => ({
		seed: boilSeed(kind, i, -1 - v, pi),
		pose,
		poses: boil.poses,
		seedAt: (p) => boilSeed(kind, i, p + v, pi),
		orderSeed: boilSeed(0, 0, -1 - v, pi),
	});
	const line = (l, closed, kind, i, a) =>
		jitter(l, closed, seed(kind, i), a, boil, loop(kind, i));

	// A bone's piece: its paper fill reaches under the pieces above it, its ink stops at their cuts. A piece that
	// carries its margin (`rim`) has its paper cut afterwards instead, with a hard edge (see below).
	const hard =
		piece?.rim > 0 &&
		(!piece.region.paper.all ||
			piece.region.paper.cut.length > 0 ||
			(piece.region.paper.hole ?? []).length > 0);
	if (piece) {
		ctx.save();
		if (!hard) clipTo(ctx, piece.region.paper, box);
	}
	const paperPath = () => {
		ctx.beginPath();
		part.paper.forEach((l, i) => {
			curve(ctx, line(l, true, 1, i, amp * boil.fill), true);
		});
	};
	if (piece?.rim > 0) {
		// Joined seams: the paper margin is drawn in here, in a marker colour the shader reads as margin (`rimmed`
		// in shader.wgsl), round the drawing's own outline, and only where the piece keeps its lines: where it
		// reaches in under a piece above, that piece has the outline and its margin. The fill then goes over it.
		ctx.save();
		clipTo(ctx, piece.region.ink, box);
		// After the clip, which makes paths of its own.
		paperPath();
		ctx.strokeStyle = RIM;
		ctx.lineJoin = "round";
		ctx.lineWidth = (piece.rim * 2) / world;
		ctx.stroke();
		ctx.restore();
	}
	paperPath();
	ctx.fillStyle = PAPER;
	ctx.fill("evenodd");
	if (piece) {
		ctx.restore();
		if (hard) {
			// A soft cut would leave texels that are part clear, and the atlas is not premultiplied, so the shader
			// could not tell their colour: a pale line along every cut. So the cut is all or nothing; the pieces
			// lie on each other's paper, so its steps do not show.
			const mask = document.createElement("canvas");
			mask.width = canvas.width;
			mask.height = canvas.height;
			const m = mask.getContext("2d");
			m.setTransform(ctx.getTransform());
			clipTo(m, piece.region.paper, box);
			m.fillRect(box.x0 - box.w, box.y0 - box.h, box.w * 3, box.h * 3);
			const px = m.getImageData(0, 0, mask.width, mask.height);
			for (let i = 3; i < px.data.length; i += 4)
				px.data[i] = px.data[i] >= 128 ? 255 : 0;
			m.putImageData(px, 0, 0);
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.globalCompositeOperation = "destination-in";
			ctx.drawImage(mask, 0, 0);
			ctx.restore();
		}
		clipTo(ctx, piece.region.ink, box);
	}
	ctx.beginPath();
	part.solid.forEach((l, i) => {
		curve(ctx, line(l, true, 2, i, amp * boil.fill), true);
	});
	ctx.fillStyle = INK;
	ctx.fill("evenodd");
	ctx.strokeStyle = INK;
	ctx.lineCap = ctx.lineJoin = "round";
	part.strokes.forEach((st, i) => {
		ctx.lineWidth = boil.width
			? lineW *
				Math.max(
					0.1,
					1 +
						boil.width *
							(rng(loop(4, i).seedAt(heldPose(boil, loop(3, i))))() * 2 - 1),
				)
			: lineW;
		ctx.beginPath();
		curve(ctx, line(st.pts, st.closed, 3, i, amp), st.closed);
		ctx.stroke();
	});
	return canvas;
}

/** The box round what a canvas shows, in its own pixels: `[x0, y0, x1, y1]`, or null when it is empty. */
function inked(canvas) {
	const { width: w, height: h } = canvas;
	const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
	let x0 = w,
		y0 = h,
		x1 = -1,
		y1 = -1;
	for (let y = 0; y < h; y++)
		for (let x = 0; x < w; x++)
			if (data[(y * w + x) * 4 + 3] > 8) {
				if (x < x0) x0 = x;
				if (x > x1) x1 = x;
				if (y < y0) y0 = y;
				if (y > y1) y1 = y;
			}
	return x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1];
}

/**
 * Bake a jointed rig's pieces: each bone's share of the drawing in its own cell, in every boil pose, and the
 * bones laid out for the core. `job` has the rig, its preset, the host part's name, the traced part and its fit.
 */
function bakeBones(out, partIds, job) {
	const { preset, part, pi, fit, mirror, bake, style } = job;
	const { box, world } = fit;
	const s = world * bake.texels;
	// The drawing's bounds, with room for the paper margin when a piece carries it.
	const edge = Math.max(0, bake.margin ?? 0) / world;
	const bounds = (pad) => [
		box.x0 - pad,
		box.y0 - pad,
		box.x0 + box.w + pad,
		box.y0 + box.h + pad,
	];
	const regions = boneRegions(preset);
	// With no rest bone, the piece furthest back is the one every other is joined onto.
	const zs = preset.bones.map((b) => b.z ?? 0);
	const restZ = preset.bones.find((b) => b.rest)?.z ?? Math.min(...zs) + 1e-6;
	// World units at drawn size 1, which is what the core's rigs are in.
	const size = sizeOf(job.host);
	const at = (p) => toWorld(fit, mirror, p).map((v) => v / size);
	const bones = [];
	for (const { bone, parent, order } of orderBones(preset)) {
		const i = bones.length;
		const id = partIds[bonePart(job.rigName, i)];
		if (id === undefined) break;
		// Joined seams: the pieces carry the paper margin themselves (see `bakePose`), round the drawing's own
		// outline only. A piece cut from inside the drawing (not the rest, no tab) is always joined, since a
		// margin of its own would frame it.
		const joined =
			preset.seams === "joined" || (!bone.rest && bone.tab === undefined);
		const rim = joined ? Math.max(0, bake.margin ?? 0) : 0;
		const whole = bounds(joined ? edge : 0);
		const piece = {
			region: regions[preset.bones.indexOf(bone)],
			cell: whole,
			rim,
		};
		// Its cut can be drawn loosely round what it carries, so find what the first pose shows and keep that,
		// with room for the boil to move it.
		const loose = cutBounds(bone);
		if (loose)
			piece.cell = [
				Math.max(whole[0], loose[0]),
				Math.max(whole[1], loose[1]),
				Math.min(whole[2], loose[2]),
				Math.min(whole[3], loose[3]),
			];
		let cell = piece.cell;
		if (cell[2] - cell[0] > 0 && cell[3] - cell[1] > 0) {
			const shown = inked(
				bakePose(part, pi, 0, fit, bake, style, mirror, piece),
			);
			if (shown) {
				const pad = fit.amp * 2 + fit.lineW + 2 / s;
				const [x0, x1] = mirror
					? [cell[2] - shown[2] / s, cell[2] - shown[0] / s]
					: [cell[0] + shown[0] / s, cell[0] + shown[2] / s];
				cell = [
					Math.max(cell[0], x0 - pad),
					Math.max(cell[1], cell[1] + shown[1] / s - pad),
					Math.min(cell[2], x1 + pad),
					Math.min(cell[3], cell[1] + shown[3] / s + pad),
				];
			}
		} else {
			// A cut that misses the drawing: a speck of clear canvas, so the bone still exists.
			cell = [box.x0, box.y0, box.x0 + 1 / s, box.y0 + 1 / s];
		}
		piece.cell = cell;
		const poses = [];
		for (let k = 0; k < style.poses; k++)
			poses.push(bakePose(part, pi, k, fit, bake, style, mirror, piece));
		out.push({
			id,
			name: bonePart(job.rigName, i),
			character: job.character,
			fps: style.fps,
			poses,
			bone: bone.id,
			cell,
			rimmed: joined,
		});
		const [ax, ay] = at([cell[0], cell[1]]);
		const [bx, by] = at([cell[2], cell[3]]);
		const [px, py] = at(bone.pivot);
		bones.push({
			id: bone.id,
			parent,
			part: id,
			cx: (ax + bx) / 2,
			cy: (ay + by) / 2,
			hw: Math.abs(bx - ax) / 2,
			hh: Math.abs(by - ay) / 2,
			px,
			py,
			order,
			// Joined to the pieces under it, a piece shows no paper edge of its own: the rest bone, the pieces
			// behind it and those that stick out of the drawing show the puppet's edge along its outline.
			edge:
				!joined ||
				bone.rest === true ||
				bone.tab !== undefined ||
				(bone.z ?? 0) < restZ,
			cell,
			// The first drawing of its piece without the margin, for the rig editor.
			image: rim
				? bakePose(part, pi, 0, fit, bake, style, mirror, { ...piece, rim: 0 })
				: poses[0],
		});
	}
	out.rigs.push({
		rig: job.rig,
		name: job.rigName,
		file: job.file,
		host: partIds[job.host],
		hostName: job.host,
		character: job.character,
		preset,
		bones,
		// A drawing unit in world units at drawn size 1, and -1 for a drawing that faces left.
		scale: world / size,
		mir: mirror ? -1 : 1,
		// Where the drawing's own origin lies, in those world units from the middle of the host part.
		origin: at([0, 0]),
	});
}

/**
 * Load assets/characters.json and bake every mapped part.
 * @param {Record<string, number>} partIds part name to part id
 * @param {typeof BAKE} bake bake settings
 * @param {typeof BOIL} boil each character's line boil, as in BOIL
 * @param {string} [only] bake only this character's parts (the boil gallery's close-up)
 * @param {Record<string, object|string|null>|false} [rigChoice] which preset each jointed rig plays, by rig name:
 *   a preset object (the rig editor's), a preset id, or null for one sheet; a rig left out plays the preset
 *   assets/rigs.json names. `false` bakes every character as one sheet.
 * @returns {Promise<{id: number, name: string, character?: string, fps?: number,
 *   poses: (HTMLCanvasElement|null)[]}[]>} null poses hide the part. The list also has `rigs`, the jointed
 *   rigs it cut into pieces, laid out for `sendRigs` (rigs.js), and `clear`, the ids of rigs left as one sheet.
 */
export async function bakeCharacters(
	partIds,
	bake = BAKE,
	boil = BOIL,
	only,
	rigChoice,
) {
	let manifest = {};
	try {
		const res = await fetch("assets/characters.json", { cache: "no-cache" });
		if (res.ok) manifest = await res.json();
	} catch {
		return [];
	}
	const chars = {};
	const out = [];
	out.rigs = [];
	out.clear = [];
	// The jointed rigs, by the part their pieces stand in for.
	const jointed = {};
	if (rigChoice !== false) {
		const { manifest: rigs, files } = await loadRigs();
		for (const [rigName, m] of Object.entries(rigs)) {
			const rig = RIGS.find((r) => r.name === rigName)?.id;
			const file = files[m?.rig];
			if (rig === undefined || !file || !manifest[m.host]) continue;
			const pick =
				rigChoice && rigName in rigChoice ? rigChoice[rigName] : m.preset;
			const preset =
				pick && typeof pick === "object"
					? pick
					: pick
						? presetOf(file, pick)
						: null;
			if (preset) jointed[m.host] = { rig, rigName, file: m.rig, preset };
			else out.clear.push(rig);
		}
	}
	for (const [name, ref] of Object.entries(manifest)) {
		if (!(name in partIds) || (only && ref?.character !== only)) continue;
		if (!ref) {
			out.push({ id: partIds[name], name, poses: null });
			continue;
		}
		try {
			chars[ref.character] ??= fetch(
				`assets/characters/${ref.character}.json`,
				{ cache: "no-cache" },
			).then((r) => r.json());
			const ch = await chars[ref.character];
			const pi = ch.parts.findIndex((p) => p.id === ref.part);
			if (pi < 0) throw new Error(`no part "${ref.part}"`);
			const style = boilOf(ref.character, boil);
			const fit = fitOf(ch.parts[pi], boxOf(name), bake, style);
			const mirror = ref.mirror === true;
			if (jointed[name]) {
				// A jointed rig: its pieces are baked in place of the one sheet, which is hidden.
				out.push({ id: partIds[name], name, poses: null });
				bakeBones(out, partIds, {
					...jointed[name],
					host: name,
					character: ref.character,
					part: ch.parts[pi],
					pi,
					fit,
					mirror,
					bake,
					style,
				});
				continue;
			}
			const poses = [];
			for (let k = 0; k < style.poses; k++)
				poses.push(bakePose(ch.parts[pi], pi, k, fit, bake, style, mirror));
			out.push({
				id: partIds[name],
				name,
				character: ref.character,
				fps: style.fps,
				poses,
			});
		} catch (err) {
			console.warn(
				`Could not bake "${name}" from character "${ref.character}"`,
				err,
			);
		}
	}
	return out;
}
