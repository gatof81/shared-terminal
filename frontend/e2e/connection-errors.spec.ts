// Batch 2 of the UX audit (#121, #907 comment 7354262003, mejoras 3 y 4):
// one «Sin conexión con el servidor» bar over the content after three failed
// reads, gone with the first good one, on every screen and without touching
// the terminal's box; and Git / Files failing with the Board's error state —
// a title, one Spanish sentence, «Reintentar» — never «Request failed».

import type { Route } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const BAR = "#conn-bar";
const SERVER_DOWN = "Sin conexión con el servidor · reintentando…";
const bad = (route: Route) =>
	route.fulfill({ status: 502, contentType: "text/html", body: "<h1>502 Bad Gateway</h1>" });

test.describe("connection and errors (#121)", () => {
	test("the server down: one bar over the content after three reads, on the terminal, a topic and the board; gone with the first good read; no resize", async ({
		app,
		backend,
		page,
	}) => {
		test.setTimeout(120_000);
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const resizes = () => sock.sent.filter((f) => f.type === "resize").length;
		const r0 = resizes();
		const bar = page.locator(BAR);
		await expect(bar).toHaveText("");

		// Everything under /api/ answers 502, and the live socket is refused too.
		backend.override = async (_m, _p, route) => {
			await bad(route);
			return true;
		};
		backend.acpRefuseSockets = true;
		backend.dropAcpSockets();
		const since = Date.now();
		await expect(bar).toHaveText(SERVER_DOWN, { timeout: 25_000 });
		// Three reads of the 5-s poll, not the first failure.
		expect(Date.now() - since).toBeGreaterThanOrEqual(9_000);
		await expect(bar).toHaveAttribute("role", "status");
		// Over the content, under the header, in the content's column.
		const box = (await bar.boundingBox())!;
		const head = (await page.locator("header").first().boundingBox())!;
		expect(box.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
		const area = (await page.locator("#terminal-area").boundingBox())!;
		expect(box.x).toBeGreaterThanOrEqual(area.x - 1);
		expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width + 1);
		// Over it, not in its flow: the terminal kept its box.
		await page.waitForTimeout(400);
		expect(resizes(), "the bar sends no resize").toBe(r0);

		// The topic and the board: the same one bar; the live socket's banner stays quiet.
		for (const at of [`#/projects/${WEB}/c/${CONV_IDS.ui}`, `#/projects/${WEB}/tasks`]) {
			await page.evaluate((h) => {
				location.hash = h;
			}, at);
			await expect(bar).toHaveText(SERVER_DOWN);
			await expect(bar).toBeInViewport();
			await page.waitForTimeout(3_500);
			for (const b of await page.locator(".acp-live-banner").all()) await expect(b).toHaveText("");
		}

		// The first good read takes it away.
		backend.override = null;
		backend.acpRefuseSockets = false;
		await expect(bar).toHaveText("", { timeout: 12_000 });
		expect(resizes(), "no resize as it leaves").toBe(r0);
		expect(app.errors).toEqual([]);
	});

	test("Git and Files failing: the Board's error state, in Spanish, an empty diff pane, no «Request failed»", async ({
		app,
		backend,
		page,
	}) => {
		backend.override = async (method, path, route) => {
			if (method === "GET" && /\/(git\/status|fs\/list)(\?|$)/.test(path)) {
				await bad(route);
				return true;
			}
			return false;
		};
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();

		await app.switchView("git");
		const git = page.locator("#git-list .state-card");
		await expect(git.locator("h3")).toHaveText("No se pudo leer el repositorio");
		await expect(git.locator("p")).toHaveText(
			"El servidor respondió con un error (502). Reintentá en unos segundos.",
		);
		const retry = git.getByRole("button", { name: "Reintentar" });
		await expect(retry).toHaveClass(/\bbtn\b/);
		await expect(page.locator("#git-diff")).toBeEmpty();
		expect(await page.locator("#git-view").innerText()).not.toContain("Request failed");
		// The same look as the Board's empty state.
		expect(await git.evaluate((e) => getComputedStyle(e).textAlign)).toBe("center");

		await app.switchView("files");
		const files = page.locator("#files-tree .state-card");
		await expect(files.locator("h3")).toHaveText("No se pudo cargar el workspace");
		await expect(files.locator("p")).toHaveText(
			"El servidor respondió con un error (502). Reintentá en unos segundos.",
		);
		await expect(files.getByRole("button", { name: "Reintentar" })).toHaveClass(/\bbtn\b/);
		expect(await page.locator("#files-view").innerText()).not.toContain("Request failed");

		// «Reintentar» once it answers: the list.
		backend.override = null;
		await files.getByRole("button", { name: "Reintentar" }).click();
		await expect(page.locator("#files-tree .state-card")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});
});
