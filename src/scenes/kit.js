// What the 3D scene views (#71) share: the camera maths, the ground's height, where each room's trees and rocks
// stand, each puppet's motion worked out from the core's animation records, and the frame every view draws
// (ground, ground marks, shadows, props, then the paper parts in the core's order). A view (sceneN.js with
// sceneN.wgsl) supplies its camera, its props' meshes, its shader hooks (see kit.wgsl) and its own posing.
//
// Nothing here changes the simulation: it reads the core's instances, notes and animation records, and draws.

import { ANIM_FLOATS, ANIM_PHASE, STATE } from "../data.js";
import { ROOMS } from "../content.js";
import { ENV_FLOATS, groundGrid, rng } from "./mesh.js";

export const INST_FLOATS = 18;
/** Per instance next to the core's: its note (4 floats) and the view's pose for its puppet (4 floats). */
export const SIDE_FLOATS = 8;
const CORE_NOTE_FLOATS = 4;
const MAX_CORE = 4096;
const MAX_EXTRA = 1024;
const MAX_PARTS = MAX_CORE + MAX_EXTRA;
const SHEET_VERTS = 48;
const DECAL_VERTS = 384; // DECAL_N * DECAL_N * 6 in kit.wgsl
export const MAX_PROPS = 64;
/** Part ids run below this, and the rect table holds this many rows (PART_SLOTS and RECTS in src/shader.wgsl). */
const PART_SLOTS = 128;
const PART_RECTS = PART_SLOTS * 8;
const SCENE_FLOATS = 72 + MAX_PROPS * 4;
const DEPTH_FORMAT = "depth24plus-stencil8";
const SAMPLES = 4;

/** Note kinds (N_* in core/src/defs.rs). */
export const NOTE = { AUTO: 0, PUPPET: 1, LOOSE: 2, PAPER: 3, OVERLAY: 4 };
export { ANIM_PHASE };

// ---------------------------------------------------------------- maths

export const v3 = {
	add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
	sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
	scale: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
	dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
	cross: (a, b) => [
		a[1] * b[2] - a[2] * b[1],
		a[2] * b[0] - a[0] * b[2],
		a[0] * b[1] - a[1] * b[0],
	],
	norm: (a) => {
		const l = Math.hypot(a[0], a[1], a[2]) || 1;
		return [a[0] / l, a[1] / l, a[2] / l];
	},
};

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => {
	const t = clamp((v - a) / (b - a), 0, 1);
	return t * t * (3 - 2 * t);
};
/** Move `v` towards `to` so the gap shrinks by `rate` per second, whatever the frame time. */
export const ease = (v, to, rate, dt) =>
	v + (to - v) * (1 - Math.exp(-rate * dt));

// 4x4 matrices in column order, with WebGPU's 0..1 depth.
function mul(a, b) {
	const o = new Float32Array(16);
	for (let c = 0; c < 4; c++)
		for (let r = 0; r < 4; r++)
			o[c * 4 + r] =
				a[r] * b[c * 4] +
				a[4 + r] * b[c * 4 + 1] +
				a[8 + r] * b[c * 4 + 2] +
				a[12 + r] * b[c * 4 + 3];
	return o;
}

function perspective(fovy, aspect, near, far) {
	const f = 1 / Math.tan(fovy / 2);
	const o = new Float32Array(16);
	o[0] = f / aspect;
	o[5] = f;
	o[10] = far / (near - far);
	o[11] = -1;
	o[14] = (near * far) / (near - far);
	return o;
}

function ortho(hw, hh, near, far) {
	const o = new Float32Array(16);
	o[0] = 1 / hw;
	o[5] = 1 / hh;
	o[10] = 1 / (near - far);
	o[14] = near / (near - far);
	o[15] = 1;
	return o;
}

function lookAt(eye, target, up) {
	const z = v3.norm(v3.sub(eye, target));
	const x = v3.norm(v3.cross(up, z));
	const y = v3.cross(z, x);
	return {
		m: new Float32Array([
			x[0],
			y[0],
			z[0],
			0,
			x[1],
			y[1],
			z[1],
			0,
			x[2],
			y[2],
			z[2],
			0,
			-v3.dot(x, eye),
			-v3.dot(y, eye),
			-v3.dot(z, eye),
			1,
		]),
		x,
		y,
		z,
	};
}

function invert(m) {
	const inv = new Float32Array(16);
	inv[0] =
		m[5] * m[10] * m[15] -
		m[5] * m[11] * m[14] -
		m[9] * m[6] * m[15] +
		m[9] * m[7] * m[14] +
		m[13] * m[6] * m[11] -
		m[13] * m[7] * m[10];
	inv[4] =
		-m[4] * m[10] * m[15] +
		m[4] * m[11] * m[14] +
		m[8] * m[6] * m[15] -
		m[8] * m[7] * m[14] -
		m[12] * m[6] * m[11] +
		m[12] * m[7] * m[10];
	inv[8] =
		m[4] * m[9] * m[15] -
		m[4] * m[11] * m[13] -
		m[8] * m[5] * m[15] +
		m[8] * m[7] * m[13] +
		m[12] * m[5] * m[11] -
		m[12] * m[7] * m[9];
	inv[12] =
		-m[4] * m[9] * m[14] +
		m[4] * m[10] * m[13] +
		m[8] * m[5] * m[14] -
		m[8] * m[6] * m[13] -
		m[12] * m[5] * m[10] +
		m[12] * m[6] * m[9];
	inv[1] =
		-m[1] * m[10] * m[15] +
		m[1] * m[11] * m[14] +
		m[9] * m[2] * m[15] -
		m[9] * m[3] * m[14] -
		m[13] * m[2] * m[11] +
		m[13] * m[3] * m[10];
	inv[5] =
		m[0] * m[10] * m[15] -
		m[0] * m[11] * m[14] -
		m[8] * m[2] * m[15] +
		m[8] * m[3] * m[14] +
		m[12] * m[2] * m[11] -
		m[12] * m[3] * m[10];
	inv[9] =
		-m[0] * m[9] * m[15] +
		m[0] * m[11] * m[13] +
		m[8] * m[1] * m[15] -
		m[8] * m[3] * m[13] -
		m[12] * m[1] * m[11] +
		m[12] * m[3] * m[9];
	inv[13] =
		m[0] * m[9] * m[14] -
		m[0] * m[10] * m[13] -
		m[8] * m[1] * m[14] +
		m[8] * m[2] * m[13] +
		m[12] * m[1] * m[10] -
		m[12] * m[2] * m[9];
	inv[2] =
		m[1] * m[6] * m[15] -
		m[1] * m[7] * m[14] -
		m[5] * m[2] * m[15] +
		m[5] * m[3] * m[14] +
		m[13] * m[2] * m[7] -
		m[13] * m[3] * m[6];
	inv[6] =
		-m[0] * m[6] * m[15] +
		m[0] * m[7] * m[14] +
		m[4] * m[2] * m[15] -
		m[4] * m[3] * m[14] -
		m[12] * m[2] * m[7] +
		m[12] * m[3] * m[6];
	inv[10] =
		m[0] * m[5] * m[15] -
		m[0] * m[7] * m[13] -
		m[4] * m[1] * m[15] +
		m[4] * m[3] * m[13] +
		m[12] * m[1] * m[7] -
		m[12] * m[3] * m[5];
	inv[14] =
		-m[0] * m[5] * m[14] +
		m[0] * m[6] * m[13] +
		m[4] * m[1] * m[14] -
		m[4] * m[2] * m[13] -
		m[12] * m[1] * m[6] +
		m[12] * m[2] * m[5];
	inv[3] =
		-m[1] * m[6] * m[11] +
		m[1] * m[7] * m[10] +
		m[5] * m[2] * m[11] -
		m[5] * m[3] * m[10] -
		m[9] * m[2] * m[7] +
		m[9] * m[3] * m[6];
	inv[7] =
		m[0] * m[6] * m[11] -
		m[0] * m[7] * m[10] -
		m[4] * m[2] * m[11] +
		m[4] * m[3] * m[10] +
		m[8] * m[2] * m[7] -
		m[8] * m[3] * m[6];
	inv[11] =
		-m[0] * m[5] * m[11] +
		m[0] * m[7] * m[9] +
		m[4] * m[1] * m[11] -
		m[4] * m[3] * m[9] -
		m[8] * m[1] * m[7] +
		m[8] * m[3] * m[5];
	inv[15] =
		m[0] * m[5] * m[10] -
		m[0] * m[6] * m[9] -
		m[4] * m[1] * m[10] +
		m[4] * m[2] * m[9] +
		m[8] * m[1] * m[6] -
		m[8] * m[2] * m[5];
	const det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12];
	if (!det) return null;
	for (let i = 0; i < 16; i++) inv[i] /= det;
	return inv;
}

const apply = (m, p) => {
	const [x, y, z] = p;
	const w = m[3] * x + m[7] * y + m[11] * z + m[15];
	return [
		(m[0] * x + m[4] * y + m[8] * z + m[12]) / w,
		(m[1] * x + m[5] * y + m[9] * z + m[13]) / w,
		(m[2] * x + m[6] * y + m[10] * z + m[14]) / w,
	];
};

/**
 * A camera looking at `target` (a world point: x, height, ground y) from `dist` away, `pitch` radians above the
 * ground and turned `yaw` about the vertical (0 looks north, as the flat camera does). With `fov` it is a
 * perspective camera; with `ortho`, a parallel one that shows that many world units from top to bottom.
 */
export function makeCamera(
	{ target, yaw = 0, pitch, dist, fov, ortho: oh },
	canvas,
) {
	const aspect = canvas.width / canvas.height;
	const dir = [
		Math.sin(yaw) * Math.cos(pitch),
		Math.sin(pitch),
		Math.cos(yaw) * Math.cos(pitch),
	];
	const eye = v3.add(target, v3.scale(dir, dist));
	const view = lookAt(eye, target, [0, 1, 0]);
	const far = dist + 6000;
	const proj = oh
		? ortho((oh * aspect) / 2, oh / 2, 1, far)
		: perspective(fov, aspect, 20, far);
	const viewProj = mul(proj, view.m);
	return {
		eye,
		target,
		right: view.x,
		up: view.y,
		fwd: v3.scale(view.z, -1),
		parallel: !!oh,
		viewProj,
		inverse: invert(viewProj),
		/** World units per device pixel at the target. */
		px: (oh || 2 * dist * Math.tan(fov / 2)) / canvas.height,
	};
}

/** A world point as normalised device coordinates (x right, y up, both -1..1 on screen). */
export const toScreen = (cam, p) => apply(cam.viewProj, p);

/** The ground point (at height `h`) under a screen point given in normalised device coordinates. */
export function toGround(cam, nx, ny, h = 0) {
	const a = apply(cam.inverse, [nx, ny, 0]);
	const b = apply(cam.inverse, [nx, ny, 1]);
	const d = v3.sub(b, a);
	if (Math.abs(d[1]) < 1e-6) return null;
	const t = (h - a[1]) / d[1];
	return [a[0] + d[0] * t, a[2] + d[2] * t];
}

/** The ground's height at a ground point. Matches `terrainH` in kit.wgsl. */
export function terrainH(x, y, terrain, arena) {
	const [amp, f, terrace, rimH] = terrain;
	let h =
		amp *
		(Math.sin(x * f + 1.3) * Math.cos(y * f * 1.31 + 0.7) +
			0.5 * Math.sin((x + y) * f * 2.1 + 2.0));
	const out = Math.max(
		Math.max(arena[0] - x, x - arena[2]),
		Math.max(arena[1] - y, (y - arena[3]) * 0.2),
	);
	h +=
		rimH *
		smooth(30, 420, out) *
		(0.75 + 0.25 * Math.sin(x * 0.011 + y * 0.017));
	if (terrace > 0) {
		const q = h / terrace;
		const fl = Math.floor(q);
		h = (fl + smooth(0.42, 0.58, q - fl)) * terrace;
	}
	return h;
}

// ---------------------------------------------------------------- rooms

/** The arena of the room the run is in, or the first room's behind the title screen. */
export function roomArena(state) {
	const room = state[STATE.RUNNING]
		? clamp(state[STATE.ROOM] | 0, 0, ROOMS.length - 1)
		: 0;
	const { w, h } = ROOMS[room];
	return { room, arena: [-w / 2, -h / 2, w / 2, h / 2] };
}

/**
 * Where a room's trees and rocks stand, the same every time. Most stand outside the walls: a thick row behind
 * (north), a few down the sides, and a few on the camera's side that puppets walk behind. A handful stand inside
 * the arena, away from where the player enters. Nothing collides with them: the simulation is unchanged.
 */
export function layoutProps(room, arena) {
	const rand = rng(room * 7919 + 17);
	const [x0, y0, x1, y1] = arena;
	const w = x1 - x0;
	const h = y1 - y0;
	const props = [];
	const add = (kind, x, y, size, inside = false) => {
		if (props.length >= MAX_PROPS) return;
		// Keep trees from standing in each other.
		const near = props.some(
			(p) => Math.hypot(p.x - x, p.y - y) < (p.size + size) * 22,
		);
		if (near) return;
		props.push({ kind, x, y, size, seed: rand(), inside, id: props.length });
	};
	const tree = (x, y, inside) => add("tree", x, y, 0.8 + 0.5 * rand(), inside);
	const rock = (x, y, inside) => add("rock", x, y, 0.6 + 0.8 * rand(), inside);
	// Behind the far wall.
	for (let k = 0; k < 16; k++)
		tree(x0 - 220 + (w + 440) * rand(), y0 - 70 - 330 * rand() * rand());
	// Down the sides.
	for (let k = 0; k < 5; k++) {
		tree(x0 - 70 - 200 * rand(), y0 + h * rand());
		tree(x1 + 70 + 200 * rand(), y0 + h * rand());
	}
	// On the camera's side, clear of the middle where the player enters.
	for (let k = 0; k < 4; k++) {
		const side = k % 2 ? 1 : -1;
		tree(side * w * (0.2 + 0.3 * rand()), y1 + 50 + 60 * rand());
	}
	// Inside, towards the corners and the far half.
	for (let k = 0; k < 4; k++) {
		const side = k % 2 ? 1 : -1;
		tree(
			side * w * (0.22 + 0.2 * rand()),
			y0 + h * (0.12 + 0.5 * rand()),
			true,
		);
	}
	for (let k = 0; k < 7; k++)
		rock(x0 - 160 + (w + 320) * rand(), y0 - 40 - 160 * rand());
	for (let k = 0; k < 4; k++) {
		rock(x0 - 50 - 120 * rand(), y0 + h * rand());
		rock(x1 + 50 + 120 * rand(), y0 + h * rand());
	}
	for (let k = 0; k < 6; k++) {
		const x = x0 + 60 + (w - 120) * rand();
		const y = y0 + 50 + (h - 100) * rand();
		// Not on the spot the player walks in at.
		if (Math.hypot(x, y - (y1 - 90)) > 170) rock(x, y, true);
	}
	return props;
}

// ---------------------------------------------------------------- the kit

/**
 * @param base the flat renderer's `scene` (its device, shader text, bind group and globals)
 * @param core the wasm exports
 */
export function createKit(base, core) {
	const { device, canvas, format } = base;

	// The part ids and which of them are flat ink, read from the generated shader text so they cannot go stale.
	const PART = Object.fromEntries(
		[...base.code.matchAll(/const (P_\w+): i32 = (\d+);/g)].map((m) => [
			m[1],
			Number(m[2]),
		]),
	);
	const flatBody = base.code.match(/fn isFlat[^{]*\{([^}]*)\}/)?.[1] ?? "";
	const FLAT = new Uint8Array(PART_SLOTS);
	for (const m of flatBody.matchAll(/P_\w+/g)) FLAT[PART[m[0]]] = 1;

	const sceneData = new Float32Array(SCENE_FLOATS);
	const sceneBuf = device.createBuffer({
		size: sceneData.byteLength,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	const sceneLayout = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
		],
	});
	const sceneGroup = device.createBindGroup({
		layout: sceneLayout,
		entries: [{ binding: 0, resource: { buffer: sceneBuf } }],
	});

	// Paper parts: the sheets in the core's order (plus the view's own), and the ground marks.
	const makeParts = () => ({
		inst: new Float32Array(MAX_PARTS * INST_FLOATS),
		side: new Float32Array(MAX_PARTS * SIDE_FLOATS),
		n: 0,
		instBuf: device.createBuffer({
			size: MAX_PARTS * INST_FLOATS * 4,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		}),
		sideBuf: device.createBuffer({
			size: MAX_PARTS * SIDE_FLOATS * 4,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		}),
	});
	const sheets = makeParts();
	const decals = makeParts();

	const PART_BUFFERS = [
		{
			arrayStride: INST_FLOATS * 4,
			stepMode: "instance",
			attributes: [
				{ shaderLocation: 0, offset: 0, format: "float32x4" },
				{ shaderLocation: 1, offset: 16, format: "float32x4" },
				{ shaderLocation: 2, offset: 32, format: "float32x4" },
				{ shaderLocation: 3, offset: 48, format: "float32x4" },
				{ shaderLocation: 4, offset: 64, format: "float32x2" },
			],
		},
		{
			arrayStride: SIDE_FLOATS * 4,
			stepMode: "instance",
			attributes: [
				{ shaderLocation: 5, offset: 0, format: "float32x4" },
				{ shaderLocation: 6, offset: 16, format: "float32x4" },
			],
		},
	];
	const ENV_BUFFERS = [
		{
			arrayStride: ENV_FLOATS * 4,
			attributes: [
				{ shaderLocation: 0, offset: 0, format: "float32x3" },
				{ shaderLocation: 1, offset: 12, format: "float32x3" },
				{ shaderLocation: 2, offset: 24, format: "float32x3" },
				{ shaderLocation: 3, offset: 36, format: "float32x2" },
				{ shaderLocation: 4, offset: 44, format: "float32x2" },
				{ shaderLocation: 5, offset: 52, format: "float32x3" },
			],
		},
	];
	const BLEND = {
		color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
		alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
	};

	let targets = null;
	/** The multisampled colour and depth textures the views draw into, remade when the canvas changes size. */
	function frameTargets() {
		if (!targets || targets.w !== canvas.width || targets.h !== canvas.height) {
			targets?.color.destroy();
			targets?.depth.destroy();
			const size = [canvas.width, canvas.height];
			const color = device.createTexture({
				size,
				format,
				sampleCount: SAMPLES,
				usage: GPUTextureUsage.RENDER_ATTACHMENT,
			});
			const depth = device.createTexture({
				size,
				format: DEPTH_FORMAT,
				sampleCount: SAMPLES,
				usage: GPUTextureUsage.RENDER_ATTACHMENT,
			});
			targets = {
				w: size[0],
				h: size[1],
				color,
				depth,
				colorView: color.createView(),
				depthView: depth.createView(),
			};
		}
		return targets;
	}

	/** The puppets of the last frame, keyed by who and id, so each keeps its motion between frames. */
	let puppets = new Map();

	/** A fresh puppet record. `my` is the view's own state for it. */
	const newPuppet = (x, y) => ({
		x,
		y,
		vx: 0,
		vy: 0,
		speed: 0,
		dist: 0,
		age: 0,
		phase: -1,
		prev: -1,
		phaseT: 0,
		pose: new Float32Array(4),
		my: {},
	});

	/** Follow each character's animation record: where it is, how fast it moves, and how long in its phase. */
	function track(dt) {
		const n = core.jr_anim_count();
		const a = new Float32Array(
			core.memory.buffer,
			core.jr_anims_ptr(),
			n * ANIM_FLOATS,
		);
		const next = new Map();
		const list = [];
		for (let i = 0; i < n; i++) {
			const o = i * ANIM_FLOATS;
			const key = a[o] * 65536 + a[o + 1];
			const x = a[o + 2];
			const y = a[o + 3];
			const p = puppets.get(key) ?? newPuppet(x, y);
			const dx = x - p.x;
			const dy = y - p.y;
			const jump = Math.hypot(dx, dy) > 220;
			if (dt > 0) {
				const k = 1 - Math.exp(-14 * dt);
				p.vx += ((jump ? 0 : dx / dt) - p.vx) * k;
				p.vy += ((jump ? 0 : dy / dt) - p.vy) * k;
				p.speed = Math.hypot(p.vx, p.vy);
				if (!jump) p.dist += Math.hypot(dx, dy);
				p.age += dt;
				p.phaseT += dt;
			}
			const phase = a[o + 5];
			if (phase !== p.phase) {
				p.prev = p.phase;
				p.phase = phase;
				p.phaseT = 0;
			}
			p.index = i;
			p.who = a[o];
			p.id = a[o + 1];
			p.x = x;
			p.y = y;
			p.face = a[o + 4];
			p.k = a[o + 6];
			p.len = a[o + 7];
			p.dx = a[o + 9];
			p.dy = a[o + 10];
			p.step = a[o + 11];
			p.hitDx = a[o + 12];
			p.hitDy = a[o + 13];
			p.hitDmg = a[o + 14];
			p.hitAge = a[o + 15];
			p.twist = a[o + 16];
			// who is 1 + the enemy kind; the two bosses are the last kinds (content/game.json).
			p.boss = p.who > 4;
			next.set(key, p);
			list.push(p);
		}
		puppets = next;
		return list;
	}

	/**
	 * Load a view: compile its shader after the flat renderer's and kit.wgsl, and make its pipelines.
	 * @param spec the view's description (see scene1.js)
	 */
	async function load(spec) {
		const [kitCode, own] = await Promise.all(
			["kit.wgsl", spec.wgsl].map((f) =>
				fetch(`src/scenes/${f}`, { cache: "no-cache" }).then((r) => {
					if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
					return r.text();
				}),
			),
		);
		const code = `${base.code}\n${kitCode}\n${own}`;
		const module = device.createShaderModule({ code });
		const info = await module.getCompilationInfo();
		const errors = info.messages.filter((m) => m.type === "error");
		if (errors.length) {
			// Line numbers count from the start of the joined text; say which file each falls in.
			const starts = [
				["shader.wgsl", 0],
				["kit.wgsl", base.code.split("\n").length],
				[spec.wgsl, `${base.code}\n${kitCode}`.split("\n").length],
			];
			const where = (line) => {
				const [file, at] = starts.findLast(([, s]) => line > s);
				return `${file}:${line - at}`;
			};
			throw new Error(
				errors
					.map((m) => `${where(m.lineNum)}:${m.linePos} ${m.message}`)
					.join("; "),
			);
		}
		const layout = device.createPipelineLayout({
			bindGroupLayouts: [
				base.bindLayout,
				sceneLayout,
				...(spec.extraLayouts?.(device) ?? []),
			],
		});

		/** One pipeline of this view. `parts` picks the paper parts' buffers, otherwise the meshes'. */
		const pipeline = ({
			vs,
			fs,
			parts = false,
			write = false,
			compare = "less-equal",
			cull = "none",
			blend = false,
			once = false,
			targetsOff = false,
			noColor = false,
			coverage = false,
			depthFormat = DEPTH_FORMAT,
			samples = SAMPLES,
			pipelineLayout = layout,
			bias = 0,
		}) => {
			// `once` lets each pixel be drawn a single time: it passes where the stencil differs from the pass's
			// reference and then writes the reference there, so overlapping shadows do not darken twice.
			const stencil = once
				? { compare: "not-equal", passOp: "replace" }
				: undefined;
			return device.createRenderPipeline({
				layout: pipelineLayout,
				vertex: {
					module,
					entryPoint: vs,
					buffers: parts ? PART_BUFFERS : ENV_BUFFERS,
				},
				// `targetsOff` draws depth only; `noColor` also runs a fragment shader, so it can cut holes.
				fragment: targetsOff
					? undefined
					: {
							module,
							entryPoint: fs,
							targets: noColor
								? []
								: [{ format, blend: blend ? BLEND : undefined }],
						},
				primitive: { topology: "triangle-list", cullMode: cull },
				depthStencil: {
					format: depthFormat,
					depthWriteEnabled: write,
					depthCompare: compare,
					depthBias: bias,
					...(stencil ? { stencilFront: stencil, stencilBack: stencil } : {}),
				},
				// `coverage` turns a pixel's alpha into how many of its samples are covered, so paper that writes depth
				// still has soft edges.
				multisample: { count: samples, alphaToCoverageEnabled: coverage },
			});
		};

		const passes = {
			shadow: true,
			outline: true,
			xray: false,
			propShadow: false,
			...spec.passes,
		};
		const pipes = {
			terrain: pipeline({ vs: "vs_terrain", fs: "fs_terrain", write: true }),
			// Ground marks and shadows lie on the ground and are drawn before the props, so they need no depth test
			// against the ground they follow.
			decal: pipeline({
				vs: "vs_decal",
				fs: spec.decalFs ?? "fs_paper",
				parts: true,
				compare: "always",
				blend: true,
			}),
			shadow: passes.shadow
				? pipeline({
						vs: spec.shadowVs ?? "vs_shadow",
						fs: "fs_paper",
						parts: true,
						compare: "always",
						blend: true,
						once: true,
					})
				: null,
			prop: pipeline({ vs: "vs_prop", fs: "fs_prop", write: true }),
			outline: passes.outline
				? pipeline({
						vs: "vs_outline",
						fs: "fs_outline",
						write: true,
						cull: "front",
					})
				: null,
			// The props' own shadows, drawn after them so the props cover what falls behind them, and once per pixel
			// together with the paper's shadows.
			propShadow: passes.propShadow
				? pipeline({
						vs: "vs_prop_shadow",
						fs: "fs_prop_shadow",
						blend: true,
						once: true,
					})
				: null,
			sheet: pipeline({
				vs: spec.sheetVs ?? "vs_sheet",
				fs: spec.sheetFs ?? "fs_paper",
				parts: true,
				// Paper normally blends over the world in the core's order. A view whose paper is solid (it writes
				// depth, so sheets can pass through each other) uses coverage instead of blending.
				blend: !passes.sheetDepth,
				coverage: !!passes.sheetDepth,
				write: !!passes.sheetDepth,
			}),
			// Puppets hidden behind a prop, drawn again where the depth test fails.
			xray: passes.xray
				? pipeline({
						vs: spec.sheetVs ?? "vs_sheet",
						fs: "fs_xray",
						parts: true,
						blend: true,
						compare: "greater",
						once: true,
					})
				: null,
		};
		const view = {
			spec,
			pipes,
			pipeline,
			layout,
			module,
			room: -1,
			props: [],
			propState: sceneData.subarray(72),
			terrainBuf: null,
			terrainVerts: 0,
			propBuf: null,
			propVerts: 0,
			camera: null,
			time: 0,
		};
		await spec.setup?.(view, kit);
		return view;
	}

	const upload = (old, data) => {
		old?.destroy();
		const buf = device.createBuffer({
			size: Math.max(64, data.byteLength),
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(buf, 0, data);
		return buf;
	};

	/** Build the ground and the props of the room the run is in. */
	function enterRoom(view, room, arena) {
		view.room = room;
		view.arena = arena;
		view.props = layoutProps(room, arena);
		view.propState.fill(0);
		const pad = view.spec.groundPad ?? 1500;
		const ground = groundGrid(
			arena[0] - pad,
			arena[1] - pad,
			arena[2] + pad,
			arena[3] + pad * 0.6,
			view.spec.groundStep ?? 40,
		);
		view.terrainBuf = upload(view.terrainBuf, ground);
		view.terrainVerts = ground.length / ENV_FLOATS;
		const mesh = view.spec.buildProps(view.props, view);
		view.propBuf = upload(view.propBuf, mesh);
		view.propVerts = mesh.length / ENV_FLOATS;
		view.spec.enterRoom?.(view);
	}

	/** Replace the props' mesh, for a view that rebuilds it (a prop that breaks). */
	function setProps(view, mesh) {
		view.propBuf = upload(view.propBuf, mesh);
		view.propVerts = mesh.length / ENV_FLOATS;
	}

	/**
	 * Step a view's own animation: follow the puppets and let the view pose them. Called once per frame with the
	 * frame's time (0 while paused), and by scripted checks that step the core themselves.
	 */
	function advance(view, state, dt) {
		const { room, arena } = roomArena(state);
		if (room !== view.room) enterRoom(view, room, arena);
		view.time += dt;
		view.dt = dt;
		view.state = state;
		view.running = !!state[STATE.RUNNING];
		view.puppets = track(dt);
		view.player = view.puppets[0] ?? null;
		view.extras = [];
		const height = (x, y) => terrainH(x, y, view.spec.terrain, arena);
		view.height = height;
		view.camera = makeCamera(view.spec.camera(view), canvas);
		view.spec.advance?.(view, dt);
	}

	/** Add a piece of paper of the view's own (dust, a shard): `up` above ground point (gx, gy). */
	function addPaper(view, gx, gy, up, o) {
		view.extras.push({ gx, gy, up, ...o });
	}

	const ZERO = new Float32Array(4);

	/** Sort the core's instances into sheets and ground marks, each with its note and its puppet's pose. */
	function gather(view) {
		const count = Math.min(core.jr_instance_count(), MAX_CORE);
		const inst = new Float32Array(
			core.memory.buffer,
			core.jr_instances_ptr(),
			count * INST_FLOATS,
		);
		const notes = new Float32Array(
			core.memory.buffer,
			core.jr_notes_ptr(),
			count * CORE_NOTE_FLOATS,
		);
		const { spec, puppets: list } = view;
		sheets.n = 0;
		decals.n = 0;
		// A puppet's parts come one after another, back to front; count them so a view can space them in depth.
		let run = "";
		let layer = 0;
		for (let i = 0; i < count; i++) {
			const o = i * INST_FLOATS;
			const n = i * CORE_NOTE_FLOATS;
			// A jointed puppet's parts come more than once (core/src/defs.rs): as only their ground shadow (2), its
			// soft edge (5) or what takes its place (9) and, when their seams are joined, as only their paper edge
			// (4) and only their paper (7), all of which a view draws itself; a see-through puppet's pieces also as
			// masks (6); and then as the sheet. Skip all but the sheet, and drop its flag. (It can also carry a rank
			// past the 16 flags.)
			const raw = inst[o + 5];
			const flag = Math.floor(raw / PART_RECTS) % 16;
			if ([2, 4, 5, 6, 7, 9].includes(flag)) continue;
			const part = (raw % PART_SLOTS) | 0;
			const kind = notes[n + 2];
			// Flat ink, and paper lying on its back, lie on the ground; the rest stands on its ground point.
			const lying = kind === NOTE.AUTO && (FLAT[part] || inst[o + 13] > 1);
			if (spec.keep && !spec.keep(part, kind, lying)) continue;
			const to = lying ? decals : sheets;
			const k = to.n++;
			to.inst.set(inst.subarray(o, o + INST_FLOATS), k * INST_FLOATS);
			to.inst[k * INST_FLOATS + 5] = raw % PART_RECTS;
			to.side.set(notes.subarray(n, n + CORE_NOTE_FLOATS), k * SIDE_FLOATS);
			const who = notes[n + 3];
			if (kind === NOTE.PUPPET) {
				const key = `${who}|${notes[n]}|${notes[n + 1]}`;
				layer = key === run ? Math.min(layer + 1, 63) : 0;
				run = key;
				// The note's puppet number carries the part's place in its puppet as a fraction (layer / 64).
				to.side[k * SIDE_FLOATS + 3] = who + layer / 64;
			} else {
				run = "";
			}
			const pose = who > 0 ? (list[who - 1]?.pose ?? ZERO) : ZERO;
			to.side.set(pose, k * SIDE_FLOATS + 4);
		}
		for (const e of view.extras) {
			const to = e.ground ? decals : sheets;
			if (to.n >= MAX_PARTS) break;
			const k = to.n++;
			const c = e.color ?? [1, 1, 1, 1];
			to.inst.set(
				[
					e.gx + (e.ox ?? 0),
					e.gy - e.up,
					e.hw,
					e.hh,
					e.rot ?? 0,
					e.part,
					e.flash ?? 0,
					e.seed ?? 0.5,
					c[0],
					c[1],
					c[2],
					c[3],
					e.turn ?? 0,
					e.lean ?? 0,
					0,
					e.bend ?? 0,
					0,
					0,
				],
				k * INST_FLOATS,
			);
			to.side.set(
				[e.gx, e.ground ? e.gy + e.hh : e.gy, e.kind ?? NOTE.PAPER, 0],
				k * SIDE_FLOATS,
			);
			to.side.set(e.pose ?? ZERO, k * SIDE_FLOATS + 4);
		}
		for (const p of [sheets, decals]) {
			if (!p.n) continue;
			device.queue.writeBuffer(p.instBuf, 0, p.inst, 0, p.n * INST_FLOATS);
			device.queue.writeBuffer(p.sideBuf, 0, p.side, 0, p.n * SIDE_FLOATS);
		}
	}

	/** Write the scene's uniforms (Scene in kit.wgsl). */
	function writeScene(view) {
		const { camera: cam, spec, arena, player } = view;
		const d = sceneData;
		d.set(cam.viewProj, 0);
		d.set(view.lightVp ?? cam.viewProj, 16);
		d.set([...cam.eye, view.time], 32);
		d.set([...cam.right, cam.px], 36);
		d.set([...cam.up, 0], 40);
		d.set([...cam.fwd, cam.parallel ? 1 : 0], 44);
		d.set(view.light ?? spec.light, 48);
		d.set(arena, 52);
		d.set(spec.terrain, 56);
		d.set(
			[
				player?.x ?? 0,
				player?.y ?? 0,
				player ? view.height(player.x, player.y) : 0,
				view.hidden ?? 0,
			],
			60,
		);
		d.set(view.tune ?? [0, 0, 0, 0], 64);
		d.set(view.tune2 ?? [0, 0, 0, 0], 68);
		device.queue.writeBuffer(sceneBuf, 0, d);
	}

	/** Draw one frame of a view. `advance` must have run since the core last built its draw list. */
	function draw(view, state) {
		const { spec, pipes } = view;
		if (!view.camera) return;
		gather(view);
		writeScene(view);
		base.writeGlobals(state[STATE.CAM_X], state[STATE.CAM_Y], view.camera.px);

		const t = frameTargets();
		const encoder = device.createCommandEncoder();
		spec.before?.(view, encoder, kit);
		const [r, g, b] = spec.clear ?? [0.925, 0.885, 0.79];
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: t.colorView,
					resolveTarget: base.ctx.getCurrentTexture().createView(),
					loadOp: "clear",
					storeOp: "discard",
					clearValue: { r, g, b, a: 1 },
				},
			],
			depthStencilAttachment: {
				view: t.depthView,
				depthClearValue: 1,
				depthLoadOp: "clear",
				depthStoreOp: "discard",
				stencilClearValue: 0,
				stencilLoadOp: "clear",
				stencilStoreOp: "discard",
			},
		});
		pass.setBindGroup(0, base.bindGroup);
		pass.setBindGroup(1, sceneGroup);
		spec.bind?.(view, pass);

		pass.setVertexBuffer(0, view.terrainBuf);
		pass.setPipeline(pipes.terrain);
		pass.draw(view.terrainVerts);

		const parts = (p) => {
			pass.setVertexBuffer(0, p.instBuf);
			pass.setVertexBuffer(1, p.sideBuf);
		};
		if (decals.n) {
			parts(decals);
			pass.setPipeline(pipes.decal);
			pass.draw(DECAL_VERTS, decals.n);
		}
		if (pipes.shadow && sheets.n) {
			parts(sheets);
			pass.setStencilReference(1);
			pass.setPipeline(pipes.shadow);
			pass.draw(SHEET_VERTS, sheets.n);
		}
		if (view.propVerts) {
			pass.setVertexBuffer(0, view.propBuf);
			pass.setPipeline(pipes.prop);
			pass.draw(view.propVerts);
			if (pipes.outline) {
				pass.setPipeline(pipes.outline);
				pass.draw(view.propVerts);
			}
			if (pipes.propShadow) {
				pass.setStencilReference(1);
				pass.setPipeline(pipes.propShadow);
				pass.draw(view.propVerts);
			}
		}
		spec.mid?.(view, pass, kit);
		if (sheets.n) {
			parts(sheets);
			pass.setPipeline(pipes.sheet);
			pass.draw(SHEET_VERTS * (spec.edges + 1), sheets.n);
			if (pipes.xray) {
				pass.setStencilReference(2);
				pass.setPipeline(pipes.xray);
				// The last layer of each instance is the sheet itself.
				pass.draw(SHEET_VERTS * (spec.edges + 1), sheets.n);
			}
		}
		pass.end();
		device.queue.submit([encoder.finish()]);
	}

	/** Forget every puppet's motion and a view's room, when switching views. */
	function reset(view) {
		puppets = new Map();
		if (view) view.room = -1;
	}

	/**
	 * How much each prop hides the player from the camera, 0..1: it stands nearer the camera, and its outline
	 * (taken as a column `r` wide and `h` tall) passes over the player's middle on screen.
	 */
	function hiding(view, sizeOf) {
		const { camera: cam, player, props } = view;
		const out = new Float32Array(props.length);
		if (!player || !cam) return out;
		const feet = [player.x, view.height(player.x, player.y), player.y];
		const chest = [feet[0], feet[1] + 40, feet[2]];
		const ps = toScreen(cam, chest);
		const depthOf = (p) => v3.dot(v3.sub(p, cam.eye), cam.fwd);
		// In front means the prop stands nearer the camera than the player's feet. Measuring from the chest
		// would count a prop only once it stood 30 to 60 units nearer, by the camera's pitch.
		const pd = depthOf(feet);
		const aspect = canvas.width / canvas.height;
		for (const prop of props) {
			const { r, h } = sizeOf(prop);
			const base0 = [prop.x, view.height(prop.x, prop.y), prop.y];
			if (depthOf(base0) > pd - 4) continue;
			const a = toScreen(cam, base0);
			const b = toScreen(cam, [base0[0], base0[1] + h, base0[2]]);
			// Distance on screen from the player to the prop's column, in world units at the player.
			const ax = (ps[0] - a[0]) * aspect;
			const ay = ps[1] - a[1];
			const bx = (b[0] - a[0]) * aspect;
			const by = b[1] - a[1];
			const tt = clamp((ax * bx + ay * by) / (bx * bx + by * by || 1), 0, 1);
			const dn = Math.hypot(ax - bx * tt, ay - by * tt);
			const dw = (dn * canvas.height * cam.px) / 2;
			out[prop.id] = 1 - smooth(r * 0.9, r * 1.5 + 20, dw);
		}
		return out;
	}

	/**
	 * How much the player touches each prop, 0..1, by distance on the ground from any side: 1 within `reachOf(prop)`
	 * of its anchor, fading to 0 over the next 10 units.
	 */
	function touching(view, reachOf) {
		const { player, props } = view;
		const out = new Float32Array(props.length);
		if (!player) return out;
		for (const prop of props) {
			const reach = reachOf(prop);
			const d = Math.hypot(prop.x - player.x, prop.y - player.y);
			out[prop.id] = 1 - smooth(reach, reach + 10, d);
		}
		return out;
	}

	const kit = {
		device,
		canvas,
		format,
		base,
		core,
		PART,
		FLAT,
		sceneLayout,
		sceneGroup,
		sheets,
		decals,
		load,
		advance,
		draw,
		reset,
		addPaper,
		setProps,
		hiding,
		touching,
		frameTargets,
		PART_BUFFERS,
		ENV_BUFFERS,
		SHEET_VERTS,
		SAMPLES,
	};
	return kit;
}
