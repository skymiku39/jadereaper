// Smoke test: load the game in headless Chromium and fail on any console
// error, page error or failed request.
//
//     npm run smoke
//
// With WebGPU, it picks three skills and a starting passive, and plays a few seconds of a run. This includes the CI
// runner, which has no GPU but gets a software adapter from Chromium. Without
// WebGPU, it checks that the "Cannot start" screen shows the WebGPU reason.
// With WebGPU it then opens the sound gallery (?sounds), adds a voice to a sound, and checks that every button there
// takes clicks at its own place, and loads each 3D scene view (?scene=1 to ?scene=5, #71), draws it behind the title
// screen and in a run, and cycles to the next with V. Then it opens the rig editor (?rig), shows every character in
// each of its presets and makes a key. Then it opens the Lightbox and checks that it loads cleanly.
//
// A lost GPU device fails it too: the game cannot draw again after one, and says nothing on its own.
//
// JR_BROWSER_CHANNEL=chromium runs the full browser in place of the headless shell, for a machine where the shell
// has no WebGPU (Windows).

import { chromium } from "playwright";
import { COUNT as SCENES } from "../src/scenes/index.js";
import { isLocalOnly, missingWasm, serve } from "./serve.mjs";

const PLAY_MS = 3000;
const TIMEOUT_MS = 20000;
// A 3D scene view compiles its shader on the software adapter of a runner with no GPU, which takes about 5 s on a
// fast machine and several times that on a CI runner.
const SCENE_TIMEOUT_MS = 120000;

const missing = missingWasm();
if (missing) {
	console.error(`smoke: ${missing}`);
	process.exit(1);
}

const server = await serve(0);
const url = `http://localhost:${server.address().port}/`;
const channel = process.env.JR_BROWSER_CHANNEL || undefined;
const browser = await chromium.launch({
	// With its default software compositing the headless browser cannot show a WebGPU canvas: presenting a frame
	// drops the GPU device. It needs ANGLE on SwiftShader to composite, and on Linux (CI) also Vulkan on SwiftShader
	// for the canvas's shared images. These work with a GPU or without.
	args: [
		"--enable-unsafe-webgpu",
		"--use-angle=swiftshader",
		"--enable-features=Vulkan",
		"--use-vulkan=swiftshader",
	],
	channel,
});
const problems = [];
let consoleErrors = [];
let outcome;
let inGame = true;

try {
	const page = await browser.newPage();
	await page.addInitScript(() => {
		if (!globalThis.GPUAdapter) return;
		const requestDevice = GPUAdapter.prototype.requestDevice;
		GPUAdapter.prototype.requestDevice = async function (...args) {
			const device = await requestDevice.apply(this, args);
			globalThis.smokeDevice ??= device;
			device.lost.then((info) => {
				if (info.reason !== "destroyed")
					console.error(`GPU device lost: ${info.message}`);
			});
			return device;
		};
	});
	page.on("console", (msg) => {
		if (channel && msg.location().url?.endsWith("/favicon.ico")) return;
		if (msg.type() === "error") consoleErrors.push(msg.text());
	});
	page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
	page.on("requestfailed", (req) =>
		problems.push(`request failed: ${req.url()} (${req.failure()?.errorText})`),
	);
	page.on("response", (res) => {
		// The full browser asks for a favicon on its own; the headless shell does not.
		if (channel && res.url().endsWith("/favicon.ico")) return;
		if (res.status() >= 400)
			problems.push(`HTTP ${res.status()}: ${res.url()}`);
		// These are served locally but not published, so the game would 404 on them on Pages.
		const rel = new URL(res.url()).pathname.slice(1);
		if (inGame && isLocalOnly(rel)) {
			problems.push(`the game loaded a local-only file: ${rel}`);
		}
	});

	await page.goto(url);
	await page
		.locator("#title:not([hidden]), #error:not([hidden])")
		.first()
		.waitFor({ timeout: TIMEOUT_MS });

	if (await page.locator("#error").isVisible()) {
		// The page's own i18n module gives the expected messages in its language.
		const allowed = await page.evaluate(async () => {
			const { t } = await import("./src/i18n.js");
			return [t("error.noWebgpu"), t("error.noAdapter")];
		});
		const shown = (await page.locator("#errorText").textContent()).trim();
		const noWebgpu = allowed.includes(shown);
		if (!noWebgpu)
			problems.push(
				`"Cannot start" screen with an unexpected reason: ${shown}`,
			);
		// main.js logs the reason it shows, so that one console error is expected.
		consoleErrors = consoleErrors.filter((text) => !text.includes(shown));
		outcome = noWebgpu
			? `no WebGPU here; the "Cannot start" screen shows: ${shown}`
			: "the game could not start";
	} else {
		await page.locator('#title [data-action="start"]').click();
		// Pick the first three skills on the skill pick screen, then begin.
		await page
			.locator("#skillpick")
			.waitFor({ state: "visible", timeout: TIMEOUT_MS });
		await page.waitForTimeout(400);
		for (let i = 0; i < 3; i++)
			await page.locator("#skillCards .card").nth(i).click();
		await page.locator("#pickBegin").click();
		await page
			.locator("#hud")
			.waitFor({ state: "visible", timeout: TIMEOUT_MS });
		// Take the first starting passive.
		await page
			.locator("#levelup")
			.waitFor({ state: "visible", timeout: TIMEOUT_MS });
		await page.waitForTimeout(400);
		await page.locator("#cards .card").first().click();
		await page.waitForTimeout(PLAY_MS);
		if (await page.locator("#error").isVisible())
			problems.push('the "Cannot start" screen appeared during the run');
		if (!(await page.locator("#hud").isVisible()))
			problems.push("the HUD disappeared during the run");
		// The animation buffer has the player first, with finite values.
		const anims = await page.evaluate(() => window.jadereaper.anims());
		const player = anims[0];
		if (player?.WHO !== 0 || !Object.values(player).every(Number.isFinite)) {
			problems.push(
				`bad animation state for the player: ${JSON.stringify(player)}`,
			);
		}
		const adapter = await page.evaluate(async () => {
			const a = await navigator.gpu.requestAdapter();
			return a ? `${a.info.vendor} ${a.info.architecture}` : "none";
		});
		// A device whose canvas cannot be shown can stop working without reporting itself lost; ask it for work.
		const gpuError = await page.evaluate(async () => {
			const code =
				"@vertex fn v() -> @builtin(position) vec4f { return vec4f(0); }";
			try {
				await globalThis.smokeDevice
					.createShaderModule({ code })
					.getCompilationInfo();
				return "";
			} catch (err) {
				return err.message;
			}
		});
		if (gpuError)
			problems.push(`the game's GPU device stopped working: ${gpuError}`);
		outcome = `WebGPU available (${adapter}); played ${PLAY_MS / 1000} s of a run`;

		// The sound gallery: a button that another element covers can't be clicked, which once froze the page.
		await page.goto(`${url}?sounds`);
		await page
			.locator('#sndList label[data-name="hurt"]')
			.click({ timeout: TIMEOUT_MS });
		// Start from a voice with no clips, whatever content/game.json ships for hurt: its "Random line" is disabled.
		const existing = page.locator("#vcRemove");
		if (await existing.count()) await existing.click();
		await page.locator("#vcCreate").click();
		await page.locator("#vcSay").waitFor();
		const covered = await page.evaluate(() =>
			[...document.querySelectorAll("#snd button")]
				.filter((b) => {
					const r = b.getBoundingClientRect();
					if (!r.width || r.bottom < 0 || r.top > innerHeight) return false;
					const hit = document.elementFromPoint(
						r.x + r.width / 2,
						r.y + r.height / 2,
					);
					return hit !== b && !b.contains(hit);
				})
				.map((b) => b.id || b.textContent.trim()),
		);
		if (covered.length)
			problems.push(
				`?sounds: buttons covered by something else: ${covered.join(", ")}`,
			);
		else outcome += "; ?sounds buttons take clicks";

		// The 3D scene views: each loads its shader, draws behind the title screen and in a run, and V goes on to
		// the next. A shader that does not compile, or a draw the GPU rejects, is a console error.
		for (let n = 1; n <= SCENES; n++) {
			const before = consoleErrors.length + problems.length;
			await page.goto(`${url}?scene=${n}`);
			await page
				.locator("#title:not([hidden])")
				.waitFor({ timeout: TIMEOUT_MS });
			await page.waitForFunction(
				(want) => window.jadereaper?.scenes?.view?.spec.id === want,
				n,
				{ timeout: SCENE_TIMEOUT_MS },
			);
			await page.locator('#title [data-action="start"]').click();
			await page
				.locator("#skillpick")
				.waitFor({ state: "visible", timeout: TIMEOUT_MS });
			await page.waitForTimeout(400);
			// The skills of the last run are already picked; clicking them again would take them out.
			const begin = page.locator("#pickBegin");
			if ((await begin.getAttribute("aria-disabled")) === "true")
				for (let i = 0; i < 3; i++)
					await page.locator("#skillCards .card").nth(i).click();
			await begin.click();
			await page
				.locator("#levelup")
				.waitFor({ state: "visible", timeout: TIMEOUT_MS });
			await page.waitForTimeout(400);
			await page.locator("#cards .card").first().click();
			await page.waitForTimeout(800);
			const drawn = await page.evaluate(
				() => window.jadereaper.scenes.view?.camera != null,
			);
			if (!drawn) problems.push(`?scene=${n}: the view did not draw`);
			if (n === SCENES) {
				await page.keyboard.press("KeyV");
				await page.waitForFunction(
					() => window.jadereaper.scenes.view?.spec.id === 1,
					null,
					{ timeout: SCENE_TIMEOUT_MS },
				);
			}
			if (consoleErrors.length + problems.length > before)
				problems.push(`?scene=${n} had the problems listed here`);
		}
		outcome += `; ?scene=1 to ${SCENES} load and draw`;
	}

	if (
		!outcome.startsWith("no WebGPU") &&
		outcome !== "the game could not start"
	) {
		// The rig editor: every character's jointed puppet in each of its presets, posed by the core, and a key
		// made with the keyboard.
		const before = consoleErrors.length + problems.length;
		// The jointed rigs are opt-in: the plain game has none, ?rig=enable has them.
		const jointed = async (query) => {
			await page.goto(`${url}${query}`);
			await page.waitForFunction(() => window.jadereaper?.core, null, {
				timeout: TIMEOUT_MS,
			});
			return page.evaluate(() => {
				let n = 0;
				for (let r = 0; r < 8; r++)
					if (window.jadereaper.core.jr_rig_pose(r, 0, 0) > 0) n++;
				return n;
			});
		};
		const plain = await jointed("");
		if (plain) problems.push(`the plain game has ${plain} jointed rigs`);
		const enabled = await jointed("?rig=enable");
		if (enabled < 5)
			problems.push(`?rig=enable: ${enabled} jointed rigs, expected 5`);
		if (await page.locator("#rgCanvas").count())
			problems.push("?rig=enable opened the rig editor");
		await page.goto(`${url}?rig`);
		await page.locator("#rgCanvas").waitFor({ timeout: TIMEOUT_MS });
		const rigs = await page
			.locator("#rgSide [data-rig]")
			.evaluateAll((els) => els.map((el) => el.dataset.rig));
		if (rigs.length < 5)
			problems.push(`?rig: ${rigs.length} characters, expected 5`);
		let presets = 0;
		for (const rig of rigs) {
			await page.locator(`#rgSide [data-rig="${rig}"]`).click();
			const ids = await page
				.locator("#rgSide [data-preset]")
				.evaluateAll((els) => els.map((el) => el.dataset.preset));
			for (const id of ids.filter(Boolean)) {
				await page.locator(`#rgSide [data-preset="${id}"]`).click();
				// The bake is done when the core has the preset's pieces.
				const want = await page.locator("#rgSide [data-bone]").count();
				try {
					await page.waitForFunction(
						([name, n]) =>
							import("./src/content.js").then(
								({ RIGS }) =>
									window.jadereaper.core.jr_rig_pose(
										RIGS.find((r) => r.name === name).id,
										1,
										0.2,
									) === n,
							),
						[rig, want],
						{ timeout: TIMEOUT_MS },
					);
					presets++;
				} catch {
					problems.push(`?rig: ${rig} never got the ${want} pieces of ${id}`);
				}
			}
		}
		await page.locator("#rgTracks [data-track]").first().click();
		await page.locator('#rgTime [data-clip="strike"]').click();
		const keys = () => page.locator("#rgTracks .key").count();
		const had = await keys();
		await page.locator('#rgTracks [data-lane=""]').click();
		await page.locator("#rgCanvas").press("k");
		if ((await keys()) !== had + 1)
			problems.push("?rig: pressing K did not add a key at the playhead");
		await page.locator("#rgCanvas").press("Control+z");
		if ((await keys()) !== had)
			problems.push("?rig: undo did not take the key back");
		await page.locator("#rgResetAll").click();
		if (consoleErrors.length + problems.length > before)
			problems.push("?rig had the problems listed here");
		else
			outcome += `; ?rig=enable turns the jointed rigs on; ?rig bakes and poses ${presets} presets`;
	}

	inGame = false;
	await page.goto(`${url}tools/lightbox.html`);
	await page
		.locator("h1", { hasText: "Lightbox" })
		.waitFor({ timeout: TIMEOUT_MS });
	outcome += "; the Lightbox loads";
} catch (err) {
	problems.push(`smoke test failed: ${err.message}`);
} finally {
	await browser.close();
	server.close();
}

problems.push(...consoleErrors.map((text) => `console error: ${text}`));
if (outcome) console.log(`smoke: ${outcome}`);
if (problems.length) {
	for (const problem of problems) console.error(`  ${problem}`);
	console.error(`smoke: failed with ${problems.length} problem(s)`);
	process.exitCode = 1;
} else {
	console.log("smoke: ok");
}
