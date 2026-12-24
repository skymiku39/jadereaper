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
/** The colour a piece's paper margin is painted in (RIM in shader.wgsl): full red, no blue. */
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

/** How often closed outlines wind round a point: `[winding, crossings]`, for the two fill rules. */
function windings(loops, [x, y]) {
	let wind = 0,
		cross = 0;
	for (const loop of loops)
		for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
			const ay = loop[j][1],
				by = loop[i][1];
			if (ay > y === by > y) continue;
			const ax = loop[j][0];
			if (ax + ((y - ay) / (by - ay)) * (loop[i][0] - ax) <= x) continue;
			cross++;
			wind += by > ay ? 1 : -1;
		}
	return [wind, cross];
}
const inEvenOdd = (loops, p) => windings(loops, p)[1] % 2 === 1;
/** Whether a hole of a region (an outline taken out apart from a disc) leaves a point out. */
const holed = ({ loop, at, r }, p) =>
	windings([loop], p)[0] !== 0 &&
	!(r > 0 && Math.hypot(p[0] - at[0], p[1] - at[1]) < r);
/** Whether a point lies in a bone's region: the same as what `clipTo` leaves. */
const inRegion = (region, p) =>
	(region.all || windings(region.add, p)[0] !== 0) &&
	!region.cut.some((loop) => inEvenOdd([loop], p)) &&
	!(region.hole ?? []).some((h) => holed(h, p));

/** The lines of a part in one boil pose, wobbled: its paper fills, its ink fills, and its strokes with their widths. */
function poseLines(part, pi, pose, fit, boil) {
	const { lineW, amp } = fit;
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
	return {
		paper: part.paper.map((l, i) => line(l, true, 1, i, amp * boil.fill)),
		solid: part.solid.map((l, i) => line(l, true, 2, i, amp * boil.fill)),
		strokes: part.strokes.map((st, i) => ({
			pts: line(st.pts, st.closed, 3, i, amp),
			closed: st.closed,
			width: boil.width
				? lineW *
					Math.max(
						0.1,
						1 +
							boil.width *
								(rng(loop(4, i).seedAt(heldPose(boil, loop(3, i))))() * 2 - 1),
					)
				: lineW,
		})),
	};
}

/** Draw a pose's paper fill. */
function drawPaper(ctx, lines) {
	ctx.beginPath();
	for (const l of lines.paper) curve(ctx, l, true);
	ctx.fillStyle = PAPER;
	ctx.fill("evenodd");
}

/** Draw a pose's ink: its fills, then its strokes. */
function drawInk(ctx, lines) {
	ctx.beginPath();
	for (const l of lines.solid) curve(ctx, l, true);
	ctx.fillStyle = INK;
	ctx.fill("evenodd");
	ctx.strokeStyle = INK;
	ctx.lineCap = ctx.lineJoin = "round";
	for (const st of lines.strokes) {
		ctx.lineWidth = st.width;
		ctx.beginPath();
		curve(ctx, st.pts, st.closed);
		ctx.stroke();
	}
}

/** Draw one pose of a part as one sheet, into a new canvas shaped like its box. */
function bakePose(part, pi, pose, fit, bake, boil, mirror = false) {
	const { world, box, boxW, boxH } = fit;
	const s = world * bake.texels;
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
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
	const lines = poseLines(part, pi, pose, fit, boil);
	drawPaper(ctx, lines);
	drawInk(ctx, lines);
	return canvas;
}

// ---------------------------------------------------------------- the pieces of a jointed rig
//
// A piece's image holds its paper, its ink and its paper margin, the margin in the marker colour RIM. Whose a
// stretch of margin is, the drawing's outline decides, not where the margin's pixels fall: the outline is sorted by
// the regions of the pieces that can have some of it (the rest and those with a tab), and each stretch is stroked
// whole by the piece in front there, however close to the drawing the cut runs outside it.
//
// All the images of a rig lie on one grid of texels (`grid`), so the pieces meet texel on texel. A `box` or a
// `cell` below is `[x0, y0, x1, y1]` in texels of that grid, unless it says otherwise.

/** How far, in texels, a joined piece's paper runs on under the pieces above it. */
const OVERLAP = 2;
/** How finely lines are flattened to sort them by piece, in texels. */
const FLAT_STEP = 3;

/** A new canvas for a box of the grid, set up to draw in the drawing's units, or in the grid's texels. */
function boxCanvas(grid, [x0, y0, x1, y1], units = true, read = false) {
	const canvas = document.createElement("canvas");
	canvas.width = x1 - x0;
	canvas.height = y1 - y0;
	const ctx = canvas.getContext("2d", { willReadFrequently: read });
	if (units) inUnits(ctx, grid, [x0, y0]);
	else ctx.setTransform(1, 0, 0, 1, -x0, -y0);
	return ctx;
}
/** Set a canvas whose corner lies at a texel of the grid to draw in the drawing's units. */
function inUnits(ctx, { s, mirror, x0, x1, y0 }, [x, y]) {
	const tx = mirror ? x1 * s : -x0 * s;
	ctx.setTransform(mirror ? -s : s, 0, 0, s, tx - x, -y0 * s - y);
}

/** Which texels of a box lie in any of some regions, all or nothing: 1 or 0 for each. */
function regionTexels(grid, box, regions) {
	const ctx = boxCanvas(grid, box, true, true);
	const { x0, y0, w, h } = grid.box;
	for (const region of regions) {
		ctx.save();
		clipTo(ctx, region, grid.box);
		ctx.fillRect(x0 - w, y0 - h, w * 3, h * 3);
		ctx.restore();
	}
	const { data } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
	const out = new Uint8Array(data.length / 4);
	// Just under half, so a texel two pieces share evenly is never left to neither.
	for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] >= 120 ? 1 : 0;
	return out;
}

/** A mask of texels, `W` wide, grown by `by` texels, but only onto those of `onto`. */
function grown(mask, W, onto, by) {
	const near = [];
	for (let dy = -by; dy <= by; dy++)
		for (let dx = -by; dx <= by; dx++)
			if ((dx || dy) && Math.hypot(dx, dy) <= by) near.push([dx, dy]);
	const out = mask.slice();
	const H = mask.length / W;
	for (let y = 0, i = 0; y < H; y++)
		for (let x = 0; x < W; x++, i++) {
			// Only the mask's rim reaches past it.
			if (
				!mask[i] ||
				(mask[i - 1] && mask[i + 1] && mask[i - W] && mask[i + W])
			)
				continue;
			for (const [dx, dy] of near) {
				const u = x + dx,
					v = y + dy;
				if (u >= 0 && u < W && v >= 0 && v < H && onto[v * W + u])
					out[v * W + u] = 1;
			}
		}
	return out;
}

/** A canvas for a box of the grid from one alpha (0 to 255) per texel. */
function texelCanvas(grid, box, alpha) {
	const ctx = boxCanvas(grid, box, false);
	const px = ctx.createImageData(box[2] - box[0], box[3] - box[1]);
	for (let i = 0; i < alpha.length; i++) px.data[i * 4 + 3] = alpha[i];
	ctx.putImageData(px, 0, 0);
	return ctx.canvas;
}

/**
 * The parts of a piece's image that are the same in every boil pose, over `box`:
 * - `paper`, `ink` (joined pieces only): masks of where its paper and its ink show, all or nothing. A soft cut would
 *   leave texels that are part clear, and the atlas is not premultiplied, so the shader could not tell their colour:
 *   a pale line along every cut. The paper runs on a little (OVERLAP) under the pieces above, and the ink a texel,
 *   so no gap shows between two pieces that meet; neither runs over a piece below, whose lines it would cover.
 * - `under`: an alpha of 1 (of 255) on its paper where another piece has the ink, and on the soft edge of that. The
 *   bake takes it off, and the shader leaves paper of alpha 254 out of the piece's shadow, so paper that lies on paper
 *   does not cast it twice.
 * `above` lists the ink regions of the pieces in front of this one.
 */
function pieceMasks(grid, box, region, above, joined) {
	const paper = regionTexels(grid, box, [region.paper]);
	const ink = regionTexels(grid, box, [region.ink]);
	const over = regionTexels(grid, box, above);
	const canvas = (on, alpha) =>
		texelCanvas(
			grid,
			box,
			on.map((v) => v * alpha),
		);
	const W = box[2] - box[0];
	const run = (mask, by) => grown(mask, W, over, by);
	const papers = joined ? run(paper, OVERLAP) : paper;
	const others = ink.map((v, i) => (!v || over[i] ? 1 : 0));
	const under = papers.map((v, i) => v & others[i]);
	return {
		box,
		paper: joined ? canvas(papers, 255) : null,
		ink: joined ? canvas(run(ink, 1), 255) : null,
		under: canvas(grown(under, W, others, 1), 1),
	};
}

/** A smooth line as points close together: `steps` of them for each of its curves, which `stepsOf` picks. */
function flatten(line, closed, steps) {
	const { start, line: end, segs } = curveThrough(line, closed);
	if (end) return [start, end];
	const out = [start];
	let [ax, ay] = start;
	segs.forEach(([bx, by, cx, cy, dx, dy], k) => {
		for (let j = 1; j <= steps[k]; j++) {
			const t = j / steps[k],
				u = 1 - t;
			const [a, b, c, d] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
			out.push([
				a * ax + b * bx + c * cx + d * dx,
				a * ay + b * by + c * cy + d * dy,
			]);
		}
		[ax, ay] = [dx, dy];
	});
	// A closed line ends where it began.
	if (closed) out.pop();
	return out;
}
const stepsOf = (line, closed, step) => {
	const { start, segs } = curveThrough(line, closed);
	let [ax, ay] = start;
	return segs.map(([, , , , x, y]) => {
		const n = Math.max(1, Math.ceil(Math.hypot(x - ax, y - ay) / step));
		[ax, ay] = [x, y];
		return n;
	});
};

/**
 * How to flatten a part's lines, the same way in every pose, and which points of its ink can reach past its paper
 * (`out`): the margin runs round the ink there, as it runs round everything a one-sheet image shows.
 */
function flatPlan(part, fit, step) {
	// A stray scrap of paper smaller than the pen's mark is left out: a one-sheet image shows next to nothing of it,
	// but a margin all round would make it a dot beside the puppet.
	const size = (l, k) =>
		Math.max(...l.map((p) => p[k])) - Math.min(...l.map((p) => p[k]));
	const paper = part.paper
		.map((l, i) => ({ i, steps: stepsOf(l, true, step) }))
		.filter(
			({ i }) =>
				Math.max(size(part.paper[i], 0), size(part.paper[i], 1)) >
				fit.lineW * 2,
		);
	const loops = paper.map(({ i, steps }) =>
		flatten(part.paper[i], true, steps),
	);
	const near = fit.lineW / 2 + fit.amp * 2 + step / 2;
	const reaches = (p) =>
		loops.some((l) =>
			l.some(
				([x, y]) =>
					Math.abs(x - p[0]) < near && Math.hypot(x - p[0], y - p[1]) < near,
			),
		) || !inEvenOdd(loops, p);
	const plan = (line, closed) => {
		const steps = stepsOf(line, closed, step);
		return { steps, out: flatten(line, closed, steps).map(reaches) };
	};
	return {
		paper,
		solid: part.solid.map((l) => plan(l, true)),
		strokes: part.strokes.map((st) => plan(st.pts, st.closed)),
	};
}

/**
 * The stretches of a flattened line that a piece keeps: `[{ pts, closed, ends }]`, `ends` telling for each end
 * whether it is a cut (true) or an end of the line's own. `keeps(p)` sorts a point; `out`, when given, leaves out
 * points for good. A stretch cut off where `under(p)` holds just past the cut runs on for `more`.
 */
function stretches(pts, closed, keeps, { out, under, more = 0 } = {}) {
	const n = pts.length;
	const on = pts.map((p, i) => (!out || out[i]) && keeps(p));
	if (closed && on.every(Boolean)) return [{ pts, closed: true, ends: [] }];
	const first = closed ? on.indexOf(false) : 0;
	const at = (i) => (closed ? (((first + i) % n) + n) % n : i);
	const inside = (i) => closed || (i >= 0 && i < n);
	// An end of a stretch, between the kept point `i` and the next one `dir` away, as points going outwards.
	const end = (i, dir) => {
		const j = i + dir;
		if (!inside(j) || (out && !out[at(j)])) return { pts: [], cut: false };
		let a = pts[at(i)],
			b = pts[at(j)];
		for (let k = 0; k < 10; k++) {
			const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
			if (keeps(m)) a = m;
			else b = m;
		}
		const run = [a];
		if (more > 0 && under?.(b)) {
			let left = more,
				from = a;
			for (let k = j; left > 0 && inside(k) && Math.abs(k - j) < n; k += dir) {
				const to = pts[at(k)];
				const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
				const u = d > left ? left / d : 1;
				run.push([
					from[0] + (to[0] - from[0]) * u,
					from[1] + (to[1] - from[1]) * u,
				]);
				left -= d;
				from = to;
			}
		}
		return { pts: run, cut: true };
	};
	const runs = [];
	for (let i = 0; i < n; i++) {
		if (!on[at(i)]) continue;
		const i0 = i;
		while (i + 1 < n && on[at(i + 1)]) i++;
		const a = end(i0, -1),
			b = end(i, 1);
		const mid = [];
		for (let k = i0; k <= i; k++) mid.push(pts[at(k)]);
		runs.push({
			pts: [...a.pts.reverse(), ...mid, ...b.pts],
			closed: false,
			ends: [a.cut, b.cut],
		});
	}
	return runs;
}

/** Stroke stretches of line in the margin's marker colour. An end is square where `square` says so, else round. */
function strokeRim(ctx, runs, width, square) {
	ctx.strokeStyle = ctx.fillStyle = RIM;
	ctx.lineJoin = "round";
	ctx.lineCap = "butt";
	ctx.lineWidth = width;
	ctx.beginPath();
	for (const { pts, closed } of runs) {
		pts.forEach(([x, y], i) => {
			if (i) ctx.lineTo(x, y);
			else ctx.moveTo(x, y);
		});
		if (closed) ctx.closePath();
	}
	ctx.stroke();
	ctx.beginPath();
	for (const { pts, ends } of runs)
		ends.forEach((cut, i) => {
			if (cut && square) return;
			const [x, y] = i ? pts[pts.length - 1] : pts[0];
			ctx.moveTo(x + width / 2, y);
			ctx.arc(x, y, width / 2, 0, Math.PI * 2);
		});
	ctx.fill();
}

/** The edges a cut piece's paper has inside the drawing: its cut, or the rest's cuts and the tabs left in them. */
function cutEdges(region, paper, step) {
	const { add, hole = [] } = region.paper;
	const split = (loop) =>
		loop.flatMap((p, i) => {
			const q = loop[(i + 1) % loop.length];
			const n = Math.max(
				1,
				Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / step),
			);
			return Array.from({ length: n }, (_, k) => [
				p[0] + ((q[0] - p[0]) * k) / n,
				p[1] + ((q[1] - p[1]) * k) / n,
			]);
		});
	const disc = ({ at, r }) => {
		const n = Math.max(12, Math.ceil((Math.PI * 2 * r) / step));
		return Array.from({ length: n }, (_, k) => {
			const a = (Math.PI * 2 * k) / n;
			return [at[0] + Math.cos(a) * r, at[1] + Math.sin(a) * r];
		});
	};
	const edge = (pts, self) =>
		stretches(
			pts,
			true,
			(p) =>
				!hole.some((h) => h !== self && holed(h, p)) && inEvenOdd(paper, p),
		);
	return [
		...add.flatMap((loop) => edge(split(loop))),
		...hole.flatMap((h) => [
			...edge(split(h.loop), h),
			...(h.r > 0 ? edge(disc(h), h) : []),
		]),
	];
}

/**
 * The pen lines round the paper a rest keeps at the pin of a piece in front of it (its tab): `[{ pts, closed,
 * width }]`. The drawing's outline there is that piece's ink, and along the tab's round edge the drawing has no
 * line at all, so the bake draws both on the rest: hidden under the piece as long as it is pinned on, and a whole
 * outline, not a stretch of bare paper, once it has come off (a doll's death).
 */
function tabLines(sheet, plan, region, step) {
	const holes = region.paper.hole ?? [];
	const runs = [];
	for (const h of holes) {
		if (!h.front || !(h.r > 0)) continue;
		// Under this piece's cut, and not where another piece's cut leaves the rest no paper.
		const under = (p) =>
			windings([h.loop], p)[0] !== 0 &&
			!holes.some((o) => o !== h && holed(o, p));
		const near = (p) => Math.hypot(p[0] - h.at[0], p[1] - h.at[1]) < h.r;
		sheet.lines.strokes.forEach((st, i) => {
			const how = plan.strokes[i];
			if (!how.out.includes(true)) return;
			const pts = flatten(st.pts, st.closed, how.steps);
			for (const run of stretches(pts, st.closed, (p) => under(p) && near(p), {
				out: how.out,
			}))
				runs.push({ ...run, width: st.width });
		});
		const n = Math.max(12, Math.ceil((Math.PI * 2 * h.r) / step));
		const round = Array.from({ length: n }, (_, k) => {
			const a = (Math.PI * 2 * k) / n;
			return [h.at[0] + Math.cos(a) * h.r, h.at[1] + Math.sin(a) * h.r];
		});
		for (const run of stretches(
			round,
			true,
			(p) => under(p) && inEvenOdd(sheet.flat, p),
		))
			runs.push({ ...run, width: sheet.lineW });
	}
	return runs;
}

/** Draw a piece's paper margin, `rim` wide in the drawing's units, all of it: what the drawing covers comes after. */
function drawRim(ctx, sheet, plan, piece, rim, s) {
	const { region, joined, outer } = piece;
	const { lines } = sheet;
	const paper = sheet.flat;
	// The piece keeps the outline of its own paper where no piece in front of it has it. One cut from inside the
	// drawing never does: this piece's paper lies whole behind that one.
	const kept = (p) =>
		inRegion(region.paper, p) && !outer.some((r) => inRegion(r, p));
	// A joined piece's margin has square ends that meet its neighbour's, and runs on under a piece above.
	const joint = {
		under: (p) => outer.some((r) => inRegion(r, p)),
		more: joined ? sheet.lineW / 2 + OVERLAP / s : 0,
	};
	// The margin goes with the paper: where a piece has paper under a piece in front (the disc at a pin), it has the
	// outline's margin there too, hidden at rest and left whole, with no nick, when the piece in front turns away.
	const papers = (p) => inRegion(region.paper, p);
	const flat = (l, closed, how) => flatten(l, closed, how.steps);
	strokeRim(
		ctx,
		[
			...paper.flatMap((l) => stretches(l, true, papers, joint)),
			...lines.solid.flatMap((l, i) =>
				stretches(flat(l, true, plan.solid[i]), true, kept, {
					...joint,
					out: plan.solid[i].out,
				}),
			),
			...(joined ? [] : cutEdges(region, paper, 8 / s)),
		],
		rim * 2,
		joined,
	);
	lines.strokes.forEach((st, i) => {
		const how = plan.strokes[i];
		if (!how.out.includes(true)) return;
		const pts = flat(st.pts, st.closed, how);
		const runs = stretches(pts, st.closed, kept, { ...joint, out: how.out });
		if (runs.length) strokeRim(ctx, runs, st.width + rim * 2, true);
	});
}

/**
 * The whole drawing in one pose, once for all the pieces: its wobbled lines, its outline as points, and its paper,
 * its ink and both together as images over the whole grid.
 */
function bakeSheet(part, pi, pose, fit, boil, grid, plan) {
	const lines = poseLines(part, pi, pose, fit, boil);
	lines.paper = plan.paper.map(({ i }) => lines.paper[i]);
	const whole = [0, 0, grid.w, grid.h];
	const [paper, ink, both] = [0, 1, 2].map(() => boxCanvas(grid, whole));
	drawPaper(paper, lines);
	drawInk(ink, lines);
	both.setTransform(1, 0, 0, 1, 0, 0);
	both.drawImage(paper.canvas, 0, 0);
	both.drawImage(ink.canvas, 0, 0);
	return {
		lines,
		lineW: fit.lineW,
		flat: lines.paper.map((l, i) => flatten(l, true, plan.paper[i].steps)),
		paper: paper.canvas,
		ink: ink.canvas,
		both: both.canvas,
	};
}

/** Draw one pose of a bone's piece into a new canvas: `cell`, a box of the grid, with only what the bone carries. */
function bakePiece(grid, sheet, plan, piece, cell, rim) {
	const { region, joined, masks } = piece;
	const mask = (ctx, op, image, [x, y] = [0, 0]) => {
		ctx.globalCompositeOperation = op;
		ctx.drawImage(image, x, y);
		ctx.globalCompositeOperation = "source-over";
	};
	// What the piece has of the drawing: its paper, which reaches under the pieces above it, and its ink, which stops
	// at their cuts.
	const layer = (image, reg, hard) => {
		const ctx = boxCanvas(grid, cell, false);
		if (hard) {
			ctx.drawImage(image, 0, 0);
			mask(ctx, "destination-in", hard, masks.box);
		} else {
			inUnits(ctx, grid, cell);
			clipTo(ctx, reg, grid.box);
			ctx.setTransform(1, 0, 0, 1, -cell[0], -cell[1]);
			ctx.drawImage(image, 0, 0);
		}
		return ctx;
	};
	const own = layer(sheet.paper, region.paper, masks.paper);
	const ink = layer(sheet.ink, region.ink, masks.ink);
	mask(own, "source-over", ink.canvas, cell);
	const out = boxCanvas(grid, cell);
	if (rim > 0) drawRim(out, sheet, plan, piece, rim, grid.s);
	out.setTransform(1, 0, 0, 1, -cell[0], -cell[1]);
	if (rim > 0) {
		// The margin gives way to the drawing: a joined piece's to all of it, since past a cut it is another piece's,
		// and a cut piece's, which lies over its neighbours, to its own share.
		if (joined) mask(out, "destination-out", sheet.both);
		else mask(out, "destination-out", own.canvas, cell);
	}
	// Added, not laid over, so a soft edge between the two stays whole.
	mask(out, "lighter", own.canvas, cell);
	// A cut rest's tabs under the pieces in front of it get their pen line last, over the margin as the drawing's
	// own outline lies over it. Not a joined rest's: its drawing shows through the pieces above.
	const tabs = joined ? [] : tabLines(sheet, plan, region, FLAT_STEP / grid.s);
	if (tabs.length) {
		inUnits(out, grid, cell);
		out.strokeStyle = INK;
		out.lineCap = out.lineJoin = "round";
		for (const { pts, closed, width } of tabs) {
			out.lineWidth = width;
			out.beginPath();
			pts.forEach(([x, y], i) => {
				if (i) out.lineTo(x, y);
				else out.moveTo(x, y);
			});
			if (closed) out.closePath();
			out.stroke();
		}
		out.setTransform(1, 0, 0, 1, -cell[0], -cell[1]);
	}
	mask(out, "destination-out", masks.under, masks.box);
	return out.canvas;
}

/**
 * The box round what a piece shows in one pose, in the drawing's units, or null when it shows nothing: its paper and
 * its lines, with its margin of `rim` round those that have it.
 */
function shownBox(sheet, plan, { region, joined }, rim, step) {
	const box = [Infinity, Infinity, -Infinity, -Infinity];
	const add = ([x, y], pad) => {
		box[0] = Math.min(box[0], x - pad);
		box[1] = Math.min(box[1], y - pad);
		box[2] = Math.max(box[2], x + pad);
		box[3] = Math.max(box[3], y + pad);
	};
	for (const l of sheet.flat)
		for (const p of l) if (inRegion(region.paper, p)) add(p, rim);
	for (const { pts } of cutEdges(region, sheet.flat, step))
		for (const p of pts) add(p, joined ? 0 : rim);
	const ink = (line, closed, { steps, out }, width) => {
		flatten(line, closed, steps).forEach((p, i) => {
			if (inRegion(region.ink, p)) add(p, width / 2 + (out[i] ? rim : 0));
		});
	};
	sheet.lines.solid.forEach((l, i) => {
		ink(l, true, plan.solid[i], 0);
	});
	sheet.lines.strokes.forEach((st, i) => {
		ink(st.pts, st.closed, plan.strokes[i], st.width);
	});
	return box[2] < box[0] ? null : box;
}

/**
 * Bake a jointed rig's pieces: each bone's share of the drawing in its own cell, in every boil pose, and the
 * bones laid out for the core. `job` has the rig, its preset, the host part's name, the traced part and its fit.
 */
function bakeBones(out, partIds, job) {
	const { preset, part, pi, fit, mirror, bake, style } = job;
	const { box, world } = fit;
	const s = world * bake.texels;
	const margin = Math.max(0, bake.margin ?? 0) / world;
	// The drawing's bounds with room for the paper margin, in whole texels.
	const grid = { s, mirror, box, x0: box.x0 - margin, y0: box.y0 - margin };
	grid.w = Math.ceil((box.w + margin * 2) * s);
	grid.h = Math.ceil((box.h + margin * 2) * s);
	grid.x1 = grid.x0 + grid.w / s;
	// From a box in the drawing's units to one in the grid's texels, and back.
	const texels = ([x0, y0, x1, y1]) => {
		const [a, b] = mirror
			? [grid.x1 - x1, grid.x1 - x0]
			: [x0 - grid.x0, x1 - grid.x0];
		return [
			Math.max(0, Math.floor(a * s)),
			Math.max(0, Math.floor((y0 - grid.y0) * s)),
			Math.min(grid.w, Math.ceil(b * s)),
			Math.min(grid.h, Math.ceil((y1 - grid.y0) * s)),
		];
	};
	const units = ([x0, y0, x1, y1]) => [
		mirror ? grid.x1 - x1 / s : grid.x0 + x0 / s,
		grid.y0 + y0 / s,
		mirror ? grid.x1 - x0 / s : grid.x0 + x1 / s,
		grid.y0 + y1 / s,
	];
	const plan = flatPlan(part, fit, FLAT_STEP / s);
	const sheets = Array.from({ length: style.poses }, (_, k) =>
		bakeSheet(part, pi, k, fit, style, grid, plan),
	);
	const regions = boneRegions(preset);
	const ordered = orderBones(preset);
	// With no rest bone, the piece furthest back is the one every other is joined onto.
	const zs = preset.bones.map((b) => b.z ?? 0);
	const restZ = preset.bones.find((b) => b.rest)?.z ?? Math.min(...zs) + 1e-6;
	// World units at drawn size 1, which is what the core's rigs are in.
	const size = sizeOf(job.host);
	const at = (p) => toWorld(fit, mirror, p).map((v) => v / size);
	const hasRest = preset.bones.some((b) => b.rest);
	const inner = (b) => hasRest && !b.rest && b.tab === undefined;
	const bones = [];
	for (const { bone, parent, order } of ordered) {
		const i = bones.length;
		const id = partIds[bonePart(job.rigName, i)];
		if (id === undefined) break;
		// Joined seams: the piece has the paper margin round the drawing's own outline only, where a cut piece has it
		// all the way round. A piece cut from inside the drawing (not the rest, no tab) is always joined, and has no
		// margin: the paper behind it keeps the outline's, even where its cut touches the outline.
		const joined =
			preset.seams === "joined" || (!bone.rest && bone.tab === undefined);
		const front = ordered.filter((o) => o.order > order);
		const inks = (list) =>
			list.map((o) => regions[preset.bones.indexOf(o.bone)].ink);
		const piece = {
			region: regions[preset.bones.indexOf(bone)],
			joined,
			// The ink regions of the pieces in front of this one, and of those that can have some of the outline.
			above: inks(front),
			outer: inks(front.filter((o) => !inner(o.bone))),
		};
		const rim = inner(bone) ? 0 : margin;
		// Its cut can be drawn loosely round what it carries, so find what the first pose shows and keep that, with
		// room for the boil. The margin can reach past the cut.
		const seen = shownBox(sheets[0], plan, piece, rim, 8 / s);
		const pad = fit.amp * 2 + fit.lineW * style.width * 0.5 + (OVERLAP + 1) / s;
		const cell = seen
			? texels([seen[0] - pad, seen[1] - pad, seen[2] + pad, seen[3] + pad])
			: // A cut that misses the drawing: a speck of clear canvas, so the bone still exists.
				[0, 0, 1, 1];
		if (seen)
			piece.masks = pieceMasks(grid, cell, piece.region, piece.above, joined);
		const draw = (sheet, rim) =>
			seen
				? bakePiece(grid, sheet, plan, piece, cell, rim)
				: boxCanvas(grid, cell).canvas;
		const area = units(cell);
		out.push({
			id,
			name: bonePart(job.rigName, i),
			character: job.character,
			fps: style.fps,
			poses: sheets.map((sheet) => draw(sheet, rim)),
			bone: bone.id,
			cell: area,
			rimmed: true,
		});
		const [ax, ay] = at([area[0], area[1]]);
		const [bx, by] = at([area[2], area[3]]);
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
			cell: area,
			// The first drawing of its piece without the margin, for the rig editor.
			image: draw(sheets[0], 0),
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
