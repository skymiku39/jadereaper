// The sound gallery's scenes: short moments of the game replayed on a loop by the real simulation (core/src/stage.rs),
// so a sound can be judged against what the player sees when it plays. Each scene sets up the player and its
// enemies, then holds the player's buttons at set times; the core does the rest and sends its events as usual.
import { EVENT, KINDS, SKILLS } from "./content.js";
import { BUTTON } from "./data.js";

/** How much of the usual view the scene shows: a close-up, so a hit reads at the size of the box. */
export const SCENE_ZOOM = 0.55;

const kind = (name) => KINDS.findIndex((k) => k.name === name);
const skill = (name) => SKILLS.findIndex((s) => s.name === name);
/** Hold a skill button for a few frames from `at` seconds, aiming `(ax, ay)` from the player. */
const press = (at, buttons, ax = 1, ay = 0) => ({
	from: at,
	to: at + 0.1,
	buttons,
	ax,
	ay,
});
// The rig editor's scenes hit each kind where it stands: a wisp keeps out of the scythe's reach, so it takes a
// talisman from where it would back off to (a clear patch of ground, down and to the right).
const spot = (name) => (name === "wisp" ? [190, 150] : [80, 0]);
const strike = (name) => (name === "wisp" ? BUTTON.SKILL2 : BUTTON.SKILL1);
/** An enemy kind with its article, for the labels. */
const a = (name) => `${name === "elite" ? "an" : "a"} ${name}`;
const A = (name) => a(name).replace(/^a/, "A");
/** Walk the player in direction `(mx, my)` from `from` to `to` seconds. */
const walk = (from, to, mx, my = 0) => ({ from, to, mx, my, buttons: 0 });

/**
 * The scenes, by name. `sounds` are the sounds a scene shows (the gallery picks the first scene that lists the
 * selected sound); `length` is the loop's length in seconds of game time.
 */
export const SCENES = {
	swing: {
		label: "Scythe swing hits a blot",
		sounds: ["slash", "hit"],
		length: 1.5,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("talisman"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 85, 0, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL1, 85, 0)],
	},
	kill: {
		label: "Scythe swing kills a weak blot",
		sounds: ["kill"],
		length: 1.6,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("talisman"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 85, 0, 1, 1);
		},
		input: [press(0.35, BUTTON.SKILL1, 85, 0)],
	},
	talisman: {
		label: "Talisman shot at a blot",
		sounds: ["shoot"],
		length: 1.6,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("talisman"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 220, 0, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL2, 220, 0)],
	},
	pulse: {
		label: "Pulse hits two blots",
		sounds: ["pulse"],
		length: 1.8,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("talisman"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 70, -10, 0, 1);
			core.jr_stage_enemy(kind("blot"), -70, 20, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL3, 1, 0)],
	},
	// Scenes for the comic hit effects in ?fx (#69); they show no sound of their own.
	cleave: {
		label: "Cleave hits a brute (42 damage: paper star)",
		sounds: [],
		length: 1.6,
		setup(core) {
			core.jr_set_loadout(skill("cleave"), skill("lunge"), skill("pulse"));
			core.jr_stage_enemy(kind("brute"), 80, 0, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL1, 80, 0)],
	},
	cleave_kill: {
		label: "Cleave kills a blot (a kill: a bigger paper star)",
		sounds: [],
		length: 1.6,
		setup(core) {
			core.jr_set_loadout(skill("cleave"), skill("lunge"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 80, 0, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL1, 80, 0)],
	},
	lunge_through: {
		label: "Lunge through two blots (18 damage: touch marks)",
		sounds: [],
		length: 1.6,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("lunge"), skill("pulse"));
			core.jr_stage_enemy(kind("blot"), 70, -6, 0, 1);
			core.jr_stage_enemy(kind("blot"), 130, 8, 0, 1);
		},
		input: [press(0.35, BUTTON.SKILL2, 100, 0)],
	},
	// Scenes for the line boil in ?boil: the characters standing calm, so only their idle and the boil move.
	boil_lineup: {
		label: "Every character in a row",
		sounds: [],
		length: 12,
		setup(core) {
			core.jr_stage_enemy(kind("brute"), -150, -30, 0, 1);
			core.jr_stage_enemy(kind("blot"), -80, 30, 0, 1);
			core.jr_stage_enemy(kind("wisp"), 80, 30, 0, 1);
			core.jr_stage_enemy(kind("elite"), 170, -30, 0, 1);
		},
		input: [],
	},
	...Object.fromEntries(
		["blot", "wisp", "brute", "elite"].map((name) => [
			`boil_${name}`,
			{
				label: `The player and ${a(name)}`,
				sounds: [],
				length: 12,
				setup(core) {
					core.jr_stage_enemy(kind(name), 90, 0, 0, 1);
				},
				input: [],
			},
		]),
	),
	// Scenes for the rig editor in ?rig: each character moving, attacking, hit and killed.
	rig_stand: {
		label: "The player alone",
		sounds: [],
		length: 12,
		setup() {},
		input: [],
	},
	rig_moves: {
		label: "The player walks, rolls and swings",
		sounds: [],
		length: 4.4,
		setup(core) {
			core.jr_set_loadout(skill("scythe"), skill("talisman"), skill("pulse"));
		},
		input: [
			walk(0.3, 1.2, 1),
			{ from: 1.3, to: 1.4, mx: 1, my: 0, buttons: BUTTON.ROLL },
			walk(2.1, 3, -1),
			press(3.3, BUTTON.SKILL1, -80, 0),
		],
	},
	...Object.fromEntries(
		["blot", "wisp", "brute", "elite"].flatMap((name) => [
			[
				`rig_${name}_stand`,
				{
					label: `${A(name)} standing`,
					sounds: [],
					length: 12,
					setup(core) {
						// On the player's left, so it faces right: the way the core's puppets are drawn, and so the way
						// the rig editor's drawing shows every one of them. Far enough that the editor's close view
						// shows it alone, on a clear patch of ground.
						core.jr_stage_enemy(kind(name), -260, -14, 0, 1);
						// Even a calm enemy walks up to the player. While cards are offered the game stands still, but
						// the paper stays alive, so it stays where it is.
						core.jr_offer_passive();
					},
					input: [],
				},
			],
			[
				`rig_${name}_attack`,
				{
					label: `${A(name)} goes for the player`,
					sounds: [],
					length: 3.4,
					setup(core) {
						core.jr_stage_enemy(kind(name), 110, 0, 0, 0);
					},
					input: [],
				},
			],
			[
				`rig_${name}_hit`,
				{
					label: `The player hits ${a(name)}`,
					sounds: [],
					length: 1.6,
					setup(core) {
						core.jr_set_loadout(
							skill("scythe"),
							skill("talisman"),
							skill("pulse"),
						);
						core.jr_stage_enemy(kind(name), ...spot(name), 0, 1);
					},
					input: [press(0.35, strike(name), ...spot(name))],
				},
			],
			[
				`rig_${name}_kill`,
				{
					label: `The player kills ${a(name)}`,
					sounds: [],
					length: 2,
					setup(core) {
						core.jr_set_loadout(
							skill("scythe"),
							skill("talisman"),
							skill("pulse"),
						);
						core.jr_stage_enemy(kind(name), ...spot(name), 1, 1);
					},
					input: [press(0.35, strike(name), ...spot(name))],
				},
			],
		]),
	),
	lunge: {
		label: "A blot lunges at the player",
		sounds: ["strike", "hurt"],
		length: 2.6,
		setup(core) {
			core.jr_stage_enemy(kind("blot"), 90, 0, 0, 0);
		},
		input: [],
	},
	poison: {
		label: "The player walks into poison",
		sounds: ["poison"],
		length: 2.2,
		setup(core) {
			for (const dx of [50, 80, 110]) core.jr_stage_puddle(dx, 0);
		},
		input: [walk(0.4, 1.1, 1)],
	},
	death: {
		label: "Poison finishes off the player",
		sounds: ["death"],
		length: 2.6,
		setup(core) {
			core.jr_stage_player_hp(1);
			core.jr_stage_puddle(60, 0);
		},
		input: [walk(0.4, 0.9, 1)],
	},
};

/** The scene for a sound, or null when none shows it. */
export function sceneFor(sound) {
	return (
		Object.keys(SCENES).find((n) => SCENES[n].sounds.includes(sound)) ?? null
	);
}

/** Sound names for the core's event ids. */
const EVENT_NAMES = Object.fromEntries(
	Object.entries(EVENT).map(([k, v]) => [v, k.toLowerCase()]),
);

/**
 * Run a scene on the core. Each run starts from the same seed, so it replays the same, unless `seeds` is set:
 * then every restart takes a new one, so random looks (the comic effects' variants and SFX words) differ per loop. `step(dt)` advances it by `dt` seconds of game time, restarting it at the end of its
 * loop, and calls `onEvent(name, x, y, value)` for each event the core sends.
 */
export function createStage(core, onEvent, { seeds = false } = {}) {
	let scene = null;
	let t = 0;
	const SEED = 7;

	function restart() {
		core.jr_stage_begin(seeds ? (Math.random() * 0xffffffff) >>> 0 : SEED);
		scene.setup(core);
		t = 0;
	}

	return {
		/** Show a scene by name, or none with null. */
		set(name) {
			scene = SCENES[name] ?? null;
			if (scene) restart();
		},
		get time() {
			return t;
		},
		get length() {
			return scene?.length ?? 0;
		},
		restart() {
			if (scene) restart();
		},
		step(dt) {
			if (!scene) return;
			if (t >= scene.length) restart();
			const held = scene.input.find((p) => t >= p.from && t < p.to);
			core.jr_input(
				held?.mx ?? 0,
				held?.my ?? 0,
				held?.ax ?? 0,
				held?.ay ?? 0,
				held?.buttons ?? 0,
			);
			core.jr_update(dt);
			t += dt;
			const count = core.jr_event_count();
			if (!count) return;
			const ev = new Float32Array(
				core.memory.buffer,
				core.jr_events_ptr(),
				count * 4,
			);
			for (let i = 0; i < count; i++)
				onEvent(
					EVENT_NAMES[ev[i * 4]],
					ev[i * 4 + 1],
					ev[i * 4 + 2],
					ev[i * 4 + 3],
				);
		},
	};
}
