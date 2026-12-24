// The jointed puppets: the rig files in assets/rigs/ and what src/rigs.js makes of them.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { PART_IDS, RIGS } from "../src/content.js";
import {
	boneRegions,
	bonePart,
	CLIPS,
	EASES,
	LOOPED,
	MAX_BONES,
	orderBones,
	sampleKeys,
	validateRig,
} from "../src/rigs.js";

const read = (path) =>
	JSON.parse(fs.readFileSync(new URL(`../${path}`, import.meta.url), "utf8"));
const manifest = read("assets/rigs.json");
const characters = read("assets/characters.json");
const files = Object.fromEntries(
	fs
		.readdirSync(new URL("../assets/rigs/", import.meta.url))
		.filter((f) => f.endsWith(".json"))
		.map((f) => [f.slice(0, -5), read(`assets/rigs/${f}`)]),
);
const core = fs.readFileSync(
	new URL("../core/src/bones.rs", import.meta.url),
	"utf8",
);
/** A `pub const NAME: type = value;` of core/src/bones.rs. */
const coreConst = (name) =>
	Number(core.match(new RegExp(`pub const ${name}: \\w+ = (\\d+);`))?.[1]);

test("every rig file is well formed", () => {
	assert.ok(Object.keys(files).length > 0);
	for (const [name, file] of Object.entries(files))
		assert.deepEqual(validateRig(file), [], `assets/rigs/${name}.json`);
});

test("every rig file offers at least three presets, each with every clip its character plays", () => {
	for (const [name, file] of Object.entries(files)) {
		assert.ok(file.presets.length >= 3, `${name} has three presets`);
		for (const p of file.presets)
			for (const clip of [
				"idle",
				"walk",
				"windup",
				"strike",
				"recover",
				"hurt",
				"die",
			])
				assert.ok(
					Object.values(p.clips[clip]?.keys ?? {}).some((k) => k.length),
					`${name}, preset ${p.id}: the ${clip} clip has keys`,
				);
	}
	// Only the player rolls.
	for (const p of files[manifest.player.rig].presets)
		assert.ok(p.clips.roll, `the player's preset ${p.id} has a roll`);
});

test("assets/rigs.json names rigs, hosts and presets that exist", () => {
	for (const [rig, m] of Object.entries(manifest)) {
		assert.ok(
			RIGS.some((r) => r.name === rig),
			`${rig} is a rig of content/game.json`,
		);
		const file = files[m.rig];
		assert.ok(file, `${rig}: assets/rigs/${m.rig}.json exists`);
		// The host is a part of that rig, traced from the drawing the rig file cuts up.
		const parts = RIGS.find((r) => r.name === rig).parts.map((p) => p.part);
		assert.ok(parts.includes(m.host), `${rig}: ${m.host} is one of its parts`);
		assert.equal(characters[m.host]?.character, file.character);
		assert.equal(characters[m.host]?.part, file.part);
		assert.ok(
			m.preset === null || file.presets.some((p) => p.id === m.preset),
			`${rig}: preset ${m.preset} is in ${m.rig}.json`,
		);
		// Its pieces have part ids to be drawn with.
		for (let i = 0; i < MAX_BONES; i++)
			assert.ok(bonePart(rig, i) in PART_IDS, `${bonePart(rig, i)} is a part`);
	}
});

test("the clips and eases are numbered as the core numbers them", () => {
	assert.equal(coreConst("MAX_BONES"), MAX_BONES);
	assert.equal(coreConst("N_CLIPS"), CLIPS.length);
	CLIPS.forEach((name, i) => {
		assert.equal(coreConst(`C_${name.toUpperCase()}`), i, name);
	});
	EASES.forEach((name, i) => {
		assert.equal(coreConst(`EASE_${name.toUpperCase()}`), i, name);
	});
	assert.deepEqual(LOOPED, ["idle", "walk"]);
});

test("validateRig says what is wrong", () => {
	const good = () => structuredClone(Object.values(files)[0]);
	const problem = (change) => {
		const file = good();
		change(file.presets[0], file);
		return validateRig(file).join("; ");
	};
	assert.match(
		problem((p) => p.bones.push({ ...p.bones[0] })),
		/duplicate id|only one bone can be the rest/,
	);
	assert.match(
		problem((p) => {
			p.bones.find((b) => !b.rest).parent = "nobody";
		}),
		/no bone "nobody"/,
	);
	assert.match(
		problem((p) => {
			p.clips.idle.keys.nobody = [{ t: 0 }];
		}),
		/keys for a bone "nobody"/,
	);
	assert.match(
		problem((p) => {
			p.clips.dance = { len: 1, keys: {} };
		}),
		/not one of/,
	);
	assert.match(
		problem((p) => {
			p.bones.find((b) => !b.rest).cut = [[[0, 0]]];
		}),
		/cut must be/,
	);
	assert.match(
		problem((p) => {
			p.seams = "glued";
		}),
		/seams must be/,
	);
});

test("orderBones puts every parent before its children and stacks by z", () => {
	const preset = {
		bones: [
			{ id: "hand", parent: "arm", z: 3, pivot: [0, 0] },
			{ id: "arm", parent: "body", z: -1, pivot: [0, 0] },
			{ id: "body", parent: null, z: 0, pivot: [0, 0], rest: true },
		],
	};
	const out = orderBones(preset);
	assert.deepEqual(
		out.map((o) => o.bone.id),
		["body", "arm", "hand"],
	);
	assert.deepEqual(
		out.map((o) => o.parent),
		[-1, 0, 1],
	);
	// Back to front: the arm, the body, the hand.
	assert.deepEqual(
		out.map((o) => o.order),
		[1, 0, 2],
	);
});

test("where cuts overlap, the piece in front keeps the lines and the one behind plain paper", () => {
	const square = (x) => [
		[x, 0],
		[x + 10, 0],
		[x + 10, 10],
		[x, 10],
	];
	const [rest, low, high, ear] = boneRegions({
		bones: [
			{ id: "rest", rest: true, z: 0, pivot: [0, 0] },
			{ id: "low", z: 1, pivot: [0, 0], cut: [square(0)] },
			{ id: "high", z: 2, pivot: [0, 0], cut: [square(5)] },
			{ id: "ear", z: -1, pivot: [30, 5], tab: 4, cut: [square(30)] },
		],
	});
	// Each piece's lines stop at the cuts of every piece in front of it; its paper does not.
	assert.equal(low.ink.cut.length, 1);
	assert.equal(low.paper.cut.length, 0);
	assert.equal(high.ink.cut.length, 0);
	assert.equal(ear.ink.cut.length, 2);
	// The rest loses its lines under the pieces in front; its paper stays under them. Of a piece with a tab it
	// keeps only the tab: paper and, since that piece is behind it, lines too.
	assert.equal(rest.ink.cut.length, 2);
	assert.deepEqual(
		rest.ink.hole.map((h) => [h.at, h.r]),
		[[[30, 5], 4]],
	);
	assert.equal(rest.paper.cut.length, 0);
	assert.equal(rest.paper.hole.length, 1);
});

test("the rest knows which of its tabs lie under a piece in front", () => {
	const loop = [
		[0, 0],
		[10, 0],
		[10, 10],
		[0, 10],
	];
	const [rest] = boneRegions({
		bones: [
			{ id: "rest", rest: true, z: 0, pivot: [0, 0] },
			{ id: "ear", z: -1, pivot: [5, 5], tab: 4, cut: [loop] },
			{ id: "horn", z: 1, pivot: [5, 5], tab: 4, cut: [loop] },
		],
	});
	// The bake draws a pen line round a tab that a piece in front hides, for when that piece comes off.
	assert.deepEqual(
		rest.paper.hole.map((h) => h.front),
		[false, true],
	);
	// Only the tab over a piece behind keeps the drawing's own lines.
	assert.deepEqual(
		rest.ink.hole.map((h) => h.front),
		[false],
	);
});

test("sampleKeys in-betweens as the core does", () => {
	const keys = [
		{ t: 0.2, rot: 10, ease: "linear" },
		{ t: 0.6, rot: 30, sx: 2, ease: "hold" },
	];
	// Between two keys, and a number left out is at rest.
	assert.deepEqual(sampleKeys(keys, 0.4, 1, false), {
		rot: 20,
		x: 0,
		y: 0,
		sx: 1.5,
		sy: 1,
	});
	// Played once: the first key before it, the last key after it.
	assert.equal(sampleKeys(keys, 0, 1, false).rot, 10);
	assert.equal(sampleKeys(keys, 0.9, 1, false).rot, 30);
	// Looped: round from the last key to the first, here held on the last.
	assert.equal(sampleKeys(keys, 0.9, 1, true).rot, 30);
	assert.equal(sampleKeys(keys, 0.1, 1, true).rot, 30);
	const smooth = [
		{ t: 0, x: 0, ease: "smooth" },
		{ t: 0.5, x: 10, ease: "smooth" },
	];
	assert.equal(sampleKeys(smooth, 0.25, 1, true).x, 5);
	assert.equal(sampleKeys(smooth, 0.75, 1, true).x, 5);
	assert.deepEqual(sampleKeys([], 0.3, 1, true), {
		rot: 0,
		x: 0,
		y: 0,
		sx: 1,
		sy: 1,
	});
});
