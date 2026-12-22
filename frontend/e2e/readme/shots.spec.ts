import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, test } from "../fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "../mockBackend.js";
import { topicStates } from "../scenes.js";

/**
 * The README's screenshots (docs/images/readme/<name>.png), regenerated with
 * `npm run docs:shots` (playwright.readme.config.ts; not part of CI), then
 * shrunk with `python3 e2e/readme/optimize.py`. Everything on them is the e2e
 * mock backend: one fictitious project («Educación HZ») and the same team of
 * four in every image (@arq, @dev, @qa, @ux — the board assigns work to all
 * of them). Unlike the visual baselines the terminal is not masked: its
 * prompt and output are the mock's.
 */

const OUT = fileURLToPath(new URL("../../../docs/images/readme/", import.meta.url));
const hz = PROJECT_IDS.hz;
const topic = `#/projects/${hz}/c/${CONV_IDS.backend}`;

/** Adds whoever of @qa and @ux the scene has not added yet, both idle. */
function team(backend: MockBackend): void {
	const dev = backend.acpAgents.find((a) => a.name === "dev")!;
	for (const [name, sessionId] of [
		["qa", PROJECT_SESSION_IDS.designer],
		["ux", PROJECT_SESSION_IDS.scratch],
	] as const)
		if (!backend.acpAgents.some((a) => a.name === name))
			backend.acpAgents.push({
				...dev,
				name,
				sessionId,
				projectId: hz,
				running: [],
				pending: 0,
				runningIn: [],
				queue: [],
			});
}

/**
 * The topic of the hero: a post to the whole team, now four, with a row per
 * recipient (working, queued, answered) and a consult between agents; for
 * Pendientes, also @qa's interrupted run and its report.
 */
function heroTopic(backend: MockBackend, interrupted = false): void {
	topicStates(backend, { interrupted });
	team(backend);
	backend.addAcpMessage({
		to_id: "ux",
		body: "Mañana reviso el prototipo con ustedes: anoten acá lo que los bloquea.",
		client_id: "team-post",
		team: 1,
		project_id: hz,
		conversation_id: CONV_IDS.backend,
		state: "done",
		result_text: "Nada me bloquea: los chips de estado ya pasan contraste AA.",
		created_at: new Date(Date.parse("2026-10-31T10:18:20Z")).toISOString(),
		finished_at: new Date(Date.parse("2026-10-31T10:24:00Z")).toISOString(),
	});
}

/**
 * Captures what a person would see: no toast (the GPU-less renderer's notice
 * is about this headless browser, not the app), the terminal's selection hint
 * already dismissed, and xterm's rows in the vendored mono face — the
 * fixtures' catch-all sans rule reaches the rows' unclassed spans.
 */
async function prepare(page: Page): Promise<void> {
	await page.addInitScript(() => {
		localStorage.setItem("shared-terminal:selectionHintDismissed", "1");
		const style = () => {
			const s = document.createElement("style");
			s.textContent = `.xterm, .xterm * { font-family: "E2E Mono" !important; }
#toast { display: none !important; }`;
			document.head.appendChild(s);
		};
		if (document.head) style();
		else document.addEventListener("DOMContentLoaded", style);
	});
}

async function shot(page: Page, name: string): Promise<void> {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.mouse.move(0, 0);
	await page.screenshot({ path: `${OUT}${name}.png`, animations: "disabled", caret: "hide" });
}

test.beforeEach(async ({ page }) => prepare(page));

test.describe("desktop", () => {
	test.skip(({ isMobile }) => isMobile === true, "desktop only");

	test("topic-desktop", async ({ app, backend, page }) => {
		heroTopic(backend);
		backend.enableTasks();
		await app.login("alice", topic);
		await expect(page.locator("#project-view .acp-post .acp-rs")).toHaveCount(4);
		await expect(page.locator("#project-view .acp-late")).toBeVisible();
		await expect(page.locator(".rail-conv[aria-current]")).not.toHaveClass(/\bhas-unread\b/);
		await shot(page, "topic-desktop");
	});

	test("board-desktop", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		team(backend);
		await app.login("alice", `#/projects/${hz}/tasks`);
		await expect(page.locator(".tb-wait-row").first()).toBeVisible();
		await shot(page, "board-desktop");
	});

	test("tools-desktop", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		team(backend);
		await app.login("alice", `#/projects/${hz}/c/${CONV_IDS.ci}/tools/dev/~/terminal`);
		await app.expectTerminalReady();
		const sock = backend.terminalSockets.find((s) => !s.closed)!;
		backend.pushTerminalOutput(
			sock.sessionId,
			[
				"git pull --ff-only",
				"Already up to date.",
				"$ npm run test:e2e -- --project=desktop",
				"",
				"Running 312 tests using 4 workers",
				"\x1b[32m  312 passed\x1b[0m (2.6m)",
				"$ ",
			].join("\r\n"),
		);
		await expect(page.locator("#terminal-container .tab-pane.active")).toContainText("312 passed");
		await shot(page, "tools-desktop");
	});

	test("inbox-desktop", async ({ app, backend, page }) => {
		heroTopic(backend, true);
		backend.enableTasks();
		await app.login("alice", topic);
		await page.locator("#inbox-btn").click();
		await expect(page.locator(".acp-inbox-card .acp-ib-item").first()).toBeVisible();
		await shot(page, "inbox-desktop");
	});

	test("git-desktop", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		team(backend);
		await app.login("alice", `#/projects/${hz}/c/${CONV_IDS.ci}/tools/dev/ci-cache/git`);
		await page.locator("#git-list .git-row", { hasText: "ci.yml" }).click();
		await expect(page.locator("#git-diff")).toContainText("actions/cache@v4");
		await shot(page, "git-desktop");
	});
});

test.describe("mobile", () => {
	test.skip(({ isMobile }) => isMobile !== true, "phone only");

	test("topic-mobile", async ({ app, backend, page }) => {
		heroTopic(backend);
		await app.login("alice", topic);
		await expect(page.locator("#project-view .acp-post .acp-rs")).toHaveCount(4);
		await shot(page, "topic-mobile");
	});

	test("board-mobile", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		team(backend);
		await app.login("alice", `#/projects/${hz}/tasks`);
		await expect(page.locator(".tb-wait-row").first()).toBeVisible();
		await shot(page, "board-mobile");
	});
});
