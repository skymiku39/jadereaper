// WebGPU renderer: one background pass and one instanced draw of paper parts, each a sheet in 3D.
import { t } from "./i18n.js";
import { PART_IDS } from "./data.js";
import { COMIC } from "./content.js";
import { BAKE, BOIL, bakeCharacters } from "./characters.js";

// 18 floats per paper part (Inst in core/src/defs.rs): x, y, half width, half height | rot, part, flash, seed |
// r, g, b, a | turn, lean, lift, bend | depth, reach.
const INSTANCE_BYTES = 72;
// Vertices per instance: the ground shadow, 2 layers of paper edge, then the sheet, each cut into 8 strips of 2
// triangles (STRIPS and EDGE_LAYERS in src/shader.wgsl).
const INSTANCE_VERTS = 192;
const MAX_INSTANCES = 4096; // DEPTH_STEPS in src/shader.wgsl is one more
const WORLD_HEIGHT = 460; // world units across the shorter screen side, before the core's zoom
// The core sends part id + PART_SLOTS * pose (core/src/defs.rs), and the rect table has a row for each.
const PART_SLOTS = 128;
const MAX_POSES = 8;

/** Look settings sent to the shader each frame. The ?debug panel changes them at run time. */
// Tuned by the maintainer in the ?debug panel.
export const LOOK = {
	margin: 2.1, // white cutout margin, world units
	shadowX: 3.5,
	shadowY: 6,
	shadowAlpha: 0.5,
	thickness: 1.5, // paper thickness in world units: the edge that shows when a sheet turns, leans or bends
	depthFade: 0.85, // how far paper shifts towards the depth tone at depthDist away from the camera (0 off)
	depthDist: 0.7, // puppet heights away from the camera, from its ground point, for the full shift
	depthTone: 0.7, // what far paper shifts towards: 0 fades into the ground, 1 sinks into shade
	depthCurve: 1.5, // the ramp's shape: the shift grows as (distance / depthDist) to this power (1 straight)
};

/**
 * Pack the part images into one atlas canvas: optional images listed in assets/parts.json, and the hand-traced
 * characters mapped in assets/characters.json, baked in their characters' boil poses. Returns the rect table: row
 * id + PART_SLOTS * pose holds that pose's image, and a part with one image has it in every pose's row. `boil`
 * lists each traced part's id, poses per second and pose count, for the core (jr_set_part_boil), and `rigs` the
 * jointed rigs the bake cut into pieces (`list`) and the rigs left as one sheet (`clear`), for `sendRigs`.
 * `rigChoice` picks each jointed rig's preset (see `bakeCharacters`).
 */
async function loadPartImages(bake, boilSettings, rigChoice) {
	const rects = new Float32Array(PART_SLOTS * MAX_POSES * 4);
	const setRect = (id, pose, rect) =>
		rects.set(rect, (id + PART_SLOTS * pose) * 4);
	let manifest = {};
	try {
		const res = await fetch("assets/parts.json", { cache: "no-cache" });
		if (res.ok) manifest = await res.json();
	} catch {
		// No manifest: every part is drawn in code.
	}
	const entries = Object.entries(manifest).filter(([name]) => name in PART_IDS);
	const [images, baked] = await Promise.all([
		Promise.all(
			entries.map(async ([name, path]) => {
				try {
					const blob = await (await fetch(`assets/${path}`)).blob();
					return { id: PART_IDS[name], bmp: await createImageBitmap(blob) };
				} catch (err) {
					console.warn(`Could not load part image for "${name}"`, err);
					return null;
				}
			}),
		),
		// The pieces of a jointed rig with joined seams have the paper margin drawn in, so the bake needs its width.
		bakeCharacters(
			PART_IDS,
			{ ...bake, margin: LOOK.margin },
			boilSettings,
			undefined,
			rigChoice,
		),
	]);
	const boil = baked
		.filter((b) => b.poses)
		.map((b) => ({ id: b.id, fps: b.fps, poses: b.poses.length }));
	const rigs = { list: baked.rigs ?? [], clear: baked.clear ?? [] };
	if (!images.some(Boolean) && !baked.length)
		return { rects, canvas: null, boil, rigs };

	// 2048 holds the default bake; sharper or more poses (from the debug panel) need 4096.
	let area = 0;
	for (const { poses } of baked)
		for (const c of poses || []) area += (c.width + 4) * (c.height + 4);
	const SIZE = area > 2048 * 2048 * 0.7 ? 4096 : 2048;
	// When even 4096 is too small (big sizes from the debug panel), draw every baked image smaller so all fit.
	const fit = Math.min(1, Math.sqrt((SIZE * SIZE * 0.7) / (area || 1)));
	const GAP = 4;
	const canvas = document.createElement("canvas");
	canvas.width = canvas.height = SIZE;
	const ctx = canvas.getContext("2d");
	let x = GAP,
		y = GAP,
		rowH = 0;
	/** Place one image; returns its rect, or null when the atlas is full. */
	const place = (bmp, shrink = 1, quiet = false) => {
		// Shrink anything larger than a quarter of the atlas's side.
		const scale = Math.min(shrink, SIZE / 4 / Math.max(bmp.width, bmp.height));
		const w = Math.round(bmp.width * scale),
			h = Math.round(bmp.height * scale);
		if (x + w + GAP > SIZE) {
			x = GAP;
			y += rowH + GAP;
			rowH = 0;
		}
		if (y + h + GAP > SIZE) {
			if (!quiet) console.warn("Part atlas is full, skipping an image");
			return null;
		}
		ctx.drawImage(bmp, x, y, w, h);
		const rect = [x / SIZE, y / SIZE, w / SIZE, h / SIZE];
		x += w + GAP;
		rowH = Math.max(rowH, h);
		return rect;
	};
	// The baked images go in tallest first, which wastes little of each row: a jointed rig's pieces come in every
	// size. If they still do not fit, they are all drawn a little smaller, and again, until they do.
	const tallest = baked
		.flatMap((b) => b.poses ?? [])
		.sort((a, b) => b.height - a.height);
	const where = new Map();
	// `fit` is a cautious guess: the rows usually hold more. With jointed rigs the images are tried at their own
	// size first, since a piece drawn smaller has the hard edges of its cuts and the marks in its alpha (see
	// `drawRim` in src/characters.js) blurred, and light then shows through the seams of its shadow.
	const first = rigs.list.length ? 1 : fit;
	for (let shrink = first; ; shrink = shrink > fit ? fit : shrink * 0.92) {
		ctx.clearRect(0, 0, SIZE, SIZE);
		x = y = GAP;
		rowH = 0;
		for (const img of images) {
			const rect = img && place(img.bmp);
			if (rect) for (let k = 0; k < MAX_POSES; k++) setRect(img.id, k, rect);
		}
		where.clear();
		const quiet = shrink > 0.25;
		if (
			tallest.every((c) => {
				const rect = place(c, shrink, quiet);
				where.set(c, rect);
				return rect || !quiet;
			})
		)
			break;
	}
	// A hidden part points at the atlas's last pixel, which nothing draws on, so it samples as clear.
	const clear = [(SIZE - 1) / SIZE, (SIZE - 1) / SIZE, 0.5 / SIZE, 0.5 / SIZE];
	for (const { id, poses, rimmed } of baked) {
		const placed = poses ? poses.map((c) => where.get(c)) : [clear];
		// Fill every pose row, so a core that has not caught up with a new pose count still finds an image.
		for (let k = 0; k < MAX_POSES; k++) {
			const rect = placed[k % placed.length];
			// A negative height tells the shader the image has its paper margin drawn in (rimmed in shader.wgsl).
			if (rect)
				setRect(id, k, rimmed ? [rect[0], rect[1], rect[2], -rect[3]] : rect);
		}
	}
	return { rects, canvas, boil, rigs };
}

/** `jointed` false bakes every character as one sheet: the jointed rigs are opt-in (`?rig`) for now. */
export async function createRenderer(canvas, { jointed = true } = {}) {
	if (!navigator.gpu) throw new Error(t("error.noWebgpu"));
	const adapter = await navigator.gpu.requestAdapter();
	if (!adapter) throw new Error(t("error.noAdapter"));
	const device = await adapter.requestDevice();
	const ctx = canvas.getContext("webgpu");
	const format = navigator.gpu.getPreferredCanvasFormat();
	ctx.configure({ device, format, alphaMode: "opaque" });

	// src/content.wgsl (generated from content/game.json) holds the part ids the shader uses, so it goes first.
	let [ids, code, parts] = await Promise.all([
		fetch("src/content.wgsl", { cache: "no-cache" }).then((r) => r.text()),
		fetch("src/shader.wgsl", { cache: "no-cache" }).then((r) => r.text()),
		loadPartImages(BAKE, BOIL, jointed ? undefined : false),
	]);
	code = `${ids}\n${code}`;
	const module = device.createShaderModule({ code });
	const info = await module.getCompilationInfo();
	const errors = info.messages.filter((m) => m.type === "error");
	if (errors.length) {
		const detail = errors
			.map((m) => `${m.lineNum}:${m.linePos} ${m.message}`)
			.join("; ");
		throw new Error(t("error.shader", { detail }));
	}

	const globals = new Float32Array(24);
	/** The touch marks' shape (comic.numbers touch_* in content/game.json); ?fx changes it with setTouch. */
	let touch = { ...COMIC.numbers };
	const globalsBuf = device.createBuffer({
		size: globals.byteLength,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	const rectsBuf = device.createBuffer({
		size: parts.rects.byteLength,
		usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
	});
	device.queue.writeBuffer(rectsBuf, 0, parts.rects);
	const instBuf = device.createBuffer({
		size: MAX_INSTANCES * INSTANCE_BYTES,
		usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
	});

	let atlas = null;
	/** Upload the atlas canvas, making a new texture when its size changes. Returns true when it made one. */
	function uploadAtlas(src) {
		const size = src ? [src.width, src.height] : [1, 1];
		const fresh = !atlas || atlas.width !== size[0] || atlas.height !== size[1];
		if (fresh) {
			atlas?.destroy();
			atlas = device.createTexture({
				size,
				format: "rgba8unorm",
				usage:
					GPUTextureUsage.TEXTURE_BINDING |
					GPUTextureUsage.COPY_DST |
					GPUTextureUsage.RENDER_ATTACHMENT,
			});
		}
		if (src)
			device.queue.copyExternalImageToTexture(
				{ source: src },
				{ texture: atlas, premultipliedAlpha: false },
				size,
			);
		return fresh;
	}
	uploadAtlas(parts.canvas);
	const sampler = device.createSampler({
		magFilter: "linear",
		minFilter: "linear",
	});

	const bindLayout = device.createBindGroupLayout({
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				buffer: { type: "uniform" },
			},
			{ binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: {} },
			{ binding: 3, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
		],
	});
	const makeBindGroup = () =>
		device.createBindGroup({
			layout: bindLayout,
			entries: [
				{ binding: 0, resource: { buffer: globalsBuf } },
				{ binding: 1, resource: { buffer: rectsBuf } },
				{ binding: 2, resource: atlas.createView() },
				{ binding: 3, resource: sampler },
			],
		});
	let bindGroup = makeBindGroup();
	const layout = device.createPipelineLayout({
		bindGroupLayouts: [bindLayout],
	});

	// The depth buffer only keeps a jointed puppet's ground shadows from darkening the ground twice where they
	// overlap (DEPTH_STEPS in src/shader.wgsl): every other pixel of every part passes its test.
	const DEPTH_FORMAT = "depth24plus";
	const bgPipeline = device.createRenderPipeline({
		layout,
		vertex: { module, entryPoint: "vs_bg" },
		fragment: { module, entryPoint: "fs_bg", targets: [{ format }] },
		primitive: { topology: "triangle-list" },
		depthStencil: {
			format: DEPTH_FORMAT,
			depthWriteEnabled: false,
			depthCompare: "always",
		},
	});
	const partPipeline = device.createRenderPipeline({
		layout,
		vertex: {
			module,
			entryPoint: "vs",
			buffers: [
				{
					arrayStride: INSTANCE_BYTES,
					stepMode: "instance",
					attributes: [
						{ shaderLocation: 0, offset: 0, format: "float32x4" },
						{ shaderLocation: 1, offset: 16, format: "float32x4" },
						{ shaderLocation: 2, offset: 32, format: "float32x4" },
						{ shaderLocation: 3, offset: 48, format: "float32x4" },
						{ shaderLocation: 4, offset: 64, format: "float32x2" },
					],
				},
			],
		},
		fragment: {
			module,
			entryPoint: "fs",
			targets: [
				{
					format,
					blend: {
						color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha" },
						alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
					},
				},
			],
		},
		primitive: { topology: "triangle-list" },
		depthStencil: {
			format: DEPTH_FORMAT,
			depthWriteEnabled: true,
			depthCompare: "less-equal",
		},
	});
	let depth = null;
	/** The depth buffer, as large as the canvas is now. */
	function depthView() {
		if (
			!depth ||
			depth.width !== canvas.width ||
			depth.height !== canvas.height
		) {
			depth?.destroy();
			depth = device.createTexture({
				size: [canvas.width, canvas.height],
				format: DEPTH_FORMAT,
				usage: GPUTextureUsage.RENDER_ATTACHMENT,
			});
		}
		return depth.createView();
	}

	const view = { w: 1280, h: 720, px: 1 };

	/** Match the canvas to its CSS size. Returns the visible area in world units, widened by the core's zoom. */
	function resize(zoom = 1) {
		const dpr = Math.min(window.devicePixelRatio || 1, 2);
		const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
		const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
		if (canvas.width !== w || canvas.height !== h) {
			canvas.width = w;
			canvas.height = h;
		}
		// Below 1 is a close-up, which only the sound gallery's scene asks for; the core's zoom is 1 or more.
		view.px = (WORLD_HEIGHT * (zoom > 0 ? zoom : 1)) / Math.min(w, h);
		view.w = w * view.px;
		view.h = h * view.px;
		return view;
	}

	/** Write the shader's Globals. `px` is world units per device pixel (the 3D scene views pass their own). */
	function writeGlobals(camX, camY, px = view.px) {
		// The shader's Globals: view, cam, res, shadow offset, px, margin, shadow darkness, thickness, depth fade,
		// distance, tone and curve, then the touch marks' shape.
		globals.set([
			view.w,
			view.h,
			camX,
			camY,
			canvas.width,
			canvas.height,
			LOOK.shadowX,
			LOOK.shadowY,
			px,
			LOOK.margin,
			LOOK.shadowAlpha,
			Math.max(0, LOOK.thickness),
			LOOK.depthFade,
			Math.max(0.05, LOOK.depthDist),
			LOOK.depthTone,
			Math.max(0.05, LOOK.depthCurve),
			touch.touch_width,
			touch.touch_spikes,
			touch.touch_inner,
			touch.touch_gap,
			touch.touch_missing,
			0,
			0,
			0,
		]);
		device.queue.writeBuffer(globalsBuf, 0, globals);
	}

	/**
	 * Draw one frame.
	 * @param {ArrayBuffer} memory wasm linear memory
	 * @param {number} ptr byte offset of the instance array
	 * @param {number} count number of instances
	 */
	function draw(memory, ptr, count, camX, camY) {
		writeGlobals(camX, camY);
		const n = Math.min(count, MAX_INSTANCES);
		if (n > 0)
			device.queue.writeBuffer(instBuf, 0, memory, ptr, n * INSTANCE_BYTES);

		const encoder = device.createCommandEncoder();
		const pass = encoder.beginRenderPass({
			colorAttachments: [
				{
					view: ctx.getCurrentTexture().createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0.92, g: 0.88, b: 0.79, a: 1 },
				},
			],
			depthStencilAttachment: {
				view: depthView(),
				depthClearValue: 1,
				depthLoadOp: "clear",
				depthStoreOp: "discard",
			},
		});
		pass.setBindGroup(0, bindGroup);
		pass.setPipeline(bgPipeline);
		pass.draw(3);
		if (n > 0) {
			pass.setPipeline(partPipeline);
			pass.setVertexBuffer(0, instBuf);
			pass.draw(INSTANCE_VERTS, n);
		}
		pass.end();
		device.queue.submit([encoder.finish()]);
	}

	/** Which preset each jointed rig plays, kept across re-bakes (see `bakeCharacters`). */
	let rigChoice = jointed ? undefined : false;
	/** Re-bake the traced characters with new bake and boil settings (see BAKE and BOIL), for the debug panel and
	 * the galleries. `rigs`, when given, changes which preset each jointed rig plays from then on. */
	async function rebake(bake, boil = BOIL, rigs = rigChoice) {
		rigChoice = rigs;
		const next = await loadPartImages(bake, boil, rigChoice);
		if (uploadAtlas(next.canvas)) bindGroup = makeBindGroup();
		parts = next;
		device.queue.writeBuffer(rectsBuf, 0, parts.rects);
	}

	/** Set the touch marks' shape from comic numbers (any object with the touch_* keys). */
	function setTouch(numbers) {
		touch = { ...COMIC.numbers, ...numbers };
	}

	// What a 3D scene view (src/scenes/, #71) needs to draw the same paper parts with its own pipelines.
	const scene = {
		device,
		ctx,
		format,
		canvas,
		code,
		bindLayout,
		view,
		writeGlobals,
		get bindGroup() {
			return bindGroup;
		},
	};

	return {
		resize,
		draw,
		device,
		rebake,
		setTouch,
		scene,
		/** Each traced part's boil from the last bake: [{id, fps, poses}], to send to the core. */
		get boil() {
			return parts.boil;
		},
		/** The jointed rigs of the last bake: `{ list, clear }`, to send to the core (`sendRigs` in rigs.js). */
		get rigs() {
			return parts.rigs;
		},
	};
}
