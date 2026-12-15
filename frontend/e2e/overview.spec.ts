// Resumen (#148, r4-design §2): wide, `#/` with nothing open shows it in the
// empty area; on a phone the home stays the list and «Resumen» is its first
// row, opening `#/overview` (O-1). Four blocks, each with its own states;
// agents, Pendientes and tasks follow `/ws/acp` without re-reading the page.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS, USERS } from "./mockBackend.js";
import { expectTarget } from "./px.js";

const HZ = PROJECT_IDS.hz;
const SHOTS = process.env.ACP_SHOTS;
const PAGE = ".ov-page";

/** Resumen on screen, as each layout reaches it. */
async function openOverview(page: Page, mobile: boolean): Promise<void> {
	if (mobile) {
		await page.locator("#session-list a.overview-row").click();
		await expect(page).toHaveURL(/#\/overview$/);
	}
	await expect(page.locator(PAGE)).toBeVisible();
}

const reads = (backend: MockBackend, path: string) =>
	backend.requests.filter((r) => r.method === "GET" && r.path.startsWith(path)).length;

test.describe("Resumen", () => {
	test.afterEach(() => {
		USERS.alice!.isAdmin = false;
	});

	test("the agents by project, in the fixed words, and where each row leads", async ({
		app,
		backend,
		page,
	}, info) => {
		await app.login("alice");
		const row = page.locator("#session-list a.overview-row");
		await expect(row).toHaveText("Resumen");
		if (app.mobile) {
			// The phone's home is the list, never Resumen by itself.
			await expect(page.locator(PAGE)).toBeHidden();
			await expect(row).not.toHaveAttribute("aria-current", "page");
		} else await expect(row).toHaveAttribute("aria-current", "page");
		await openOverview(page, app.mobile);
		const hz = page.locator(`.ov-group[data-project-id="${HZ}"]`);
		await expect(hz.locator(".ov-group-title")).toHaveText("Educación HZ");
		await expect(hz.locator(".ov-name")).toHaveText(["@arq", "@dev"]);
		await expect(hz.locator(".ov-state").first()).toHaveText("disponible");
		await expect(hz.locator(".ov-slots").first()).toContainText("0 de 1");
		await expect(hz.locator(".ov-group-tasks")).toHaveText("Sin tareas abiertas");
		const loose = page.locator(".ov-group", { hasText: "Agentes sin proyecto" });
		await expect(loose.locator(".ov-name")).toHaveText(["@solo"]);
		// Not an admin: no line and no section about the server (DEC-14).
		await expect(page.locator(".ov-server-line")).toBeHidden();
		await expect(page.locator(".ov-server")).toBeHidden();
		expect(reads(backend, "/admin/stats")).toBe(0);
		// Nothing overflows at this width (RSP-3).
		const overflow = await page.evaluate(() => {
			const p = document.querySelector(".ov-page")!;
			return p.scrollWidth - p.clientWidth;
		});
		expect(overflow).toBeLessThanOrEqual(0);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-overview.png` });
		// A project's agent opens its Terminal in Herramientas, as its Equipo row.
		await hz.locator(".ov-agent", { hasText: "@arq" }).click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}/tools/arq/~/terminal$`));
		// Back returns to Resumen — wide too, where it was `#/`: the entry is
		// Resumen's own once a row inside it was used.
		await page.goBack();
		await expect(page).toHaveURL(/#\/overview$/);
		await expect(page.locator(PAGE)).toBeVisible();
		// «Abrir ›»: the project.
		await hz.locator(".ov-group-open").click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}`));
	});

	test("a phone's ‹ goes back to the list it came from", async ({ app, page }) => {
		test.skip(!app.mobile, "the phone's header");
		await app.login("alice");
		await openOverview(page, true);
		await expect(page.locator("#header-project .ov-phone-head")).toBeVisible();
		await page.locator("#header-project .ps-back").click();
		await expect.poll(() => new URL(page.url()).hash).toBe("");
		await expect(page.locator("#session-list a.overview-row")).toBeVisible();
		await expect(page.locator("#header-project")).toBeHidden();
	});

	test("live: a question and a run change the rows, never the order, with no re-read", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await openOverview(page, app.mobile);
		const hz = page.locator(`.ov-group[data-project-id="${HZ}"]`);
		await expect(hz.locator(".ov-state").first()).toHaveText("disponible");
		await expect(page.locator(".ov-waits")).toHaveText("Nada te espera.");
		const summaries = reads(backend, "/acp/tasks/summary");
		// @dev starts working: its word changes from the frame (and the agents' re-read).
		const m = backend.addAcpMessage({
			to_id: "dev",
			body: "@dev revisá",
			state: "running",
			started_at: new Date().toISOString(),
			project_id: HZ,
		});
		backend.acpAgents.find((a) => a.name === "dev")!.running = [m.id as number];
		backend.pushAcp({ type: "message", message: m });
		await expect(hz.locator(".ov-agent", { hasText: "@dev" }).locator(".ov-slots")).toContainText(
			"1 de 1",
		);
		// @arq asks: «Te espera» and its word follow.
		backend.acpQuestions.push({
			id: 81,
			agent: "arq",
			message_id: m.id,
			request: "{}",
			state: "open",
			created_at: new Date().toISOString(),
		});
		backend.acpAgents.find((a) => a.name === "arq")!.questions = [
			{ id: 81, messageId: m.id as number, conversationId: null },
		];
		backend.pushAcp({ type: "question", question: backend.acpQuestions.at(-1)! });
		await expect(page.locator(".ov-waits")).toContainText("1 decisión te espera");
		await expect(hz.locator(".ov-agent", { hasText: "@arq" }).locator(".ov-state")).toHaveText(
			"espera tu decisión",
		);
		// The groups did not move, and the tasks were not read again.
		await expect(page.locator(".ov-group-title")).toHaveText([
			"Educación HZ",
			"Agentes sin proyecto",
		]);
		expect(reads(backend, "/acp/tasks/summary")).toBe(summaries);
		// «Abrir Pendientes ›» opens the dialog it always opens.
		await page.locator(".ov-waits-open").click();
		await expect(page.locator("#acp-inbox-title")).toBeVisible();
	});

	test("a project's tasks failing leaves the rest of Resumen on screen", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		await page.route(/\/api\/acp\/tasks\/summary/, (route) =>
			route.fulfill({ status: 502, body: "{}" }),
		);
		await app.login("alice");
		await openOverview(page, app.mobile);
		const tasks = page.locator(`.ov-group[data-project-id="${HZ}"] .ov-group-tasks`);
		await expect(tasks).toContainText("Tareas: no se pudieron leer");
		await expect(page.locator(".ov-name").first()).toHaveText("@arq");
		await page.unroute(/\/api\/acp\/tasks\/summary/);
		await tasks.getByRole("button", { name: "Reintentar" }).click();
		await expect(tasks).toHaveText(/^Tareas: \d+ (abiertas?|esperan? tu aprobación)/);
	});

	test("a deploy's claim pause: the head line says until when, in muted, no band (#526 §6.3)", async ({
		app,
		backend,
		page,
	}) => {
		USERS.alice!.isAdmin = true;
		backend.adminClaimPause = {
			since: "2026-12-15T10:12:00.000Z",
			until: "2026-12-15T10:42:00.000Z",
			by: "kit",
		};
		await app.login("alice");
		await openOverview(page, app.mobile);
		await expect(page.locator(".ov-server-line")).toHaveText(
			"Pausa por deploy hasta 10:42: no empieza nada nuevo; lo que corre termina.",
		);
	});

	test("an admin sees the server's line and state, read on entry and with ↻", async ({
		app,
		backend,
		page,
	}, info) => {
		USERS.alice!.isAdmin = true;
		await app.login("alice");
		await openOverview(page, app.mobile);
		// Said once, in the section (Estudio II): the head line only for a failed read.
		await expect(page.locator(".ov-server-line")).toBeHidden();
		const facts = page.locator(".ov-facts");
		await expect(facts.locator("dt")).toContainText(["Servidor", "Sesiones"]);
		await expect(facts).toContainText("responde · en marcha desde el ");
		await expect(facts).toContainText(/\d+ en marcha/);
		await expect(page.locator(".ov-foot")).toContainText(/Leído a las \d\d:\d\d/);
		const n = reads(backend, "/admin/stats");
		await page.locator(".ov-reread").click();
		await expect.poll(() => reads(backend, "/admin/stats")).toBe(n + 1);
		if (SHOTS)
			await page.screenshot({
				path: `${SHOTS}/${info.project.name}-overview-admin.png`,
				fullPage: true,
			});
	});

	test("an admin is warned of a disk short of room, and only then", async ({
		app,
		backend,
		page,
	}, info) => {
		USERS.alice!.isAdmin = true;
		await app.login("alice");
		await openOverview(page, app.mobile);
		const facts = page.locator(".ov-facts");
		await expect(facts).toContainText("responde · en marcha desde el ");
		// 689 GiB free of 919: nothing said.
		await expect(facts.locator("dt", { hasText: "Disco" })).toHaveCount(0);
		backend.adminDisk = { freeBytes: 24 * 1024 ** 3, totalBytes: 919 * 1024 ** 3 };
		await page.locator(".ov-reread").click();
		const warn = facts.locator("dd .tone-warn", { hasText: "Quedan" });
		await expect(warn).toHaveText("Quedan 24\u00a0GiB libres de 919\u00a0GiB.");
		await expect(facts.locator("dt", { hasText: "Disco" })).toBeVisible();
		if (SHOTS)
			await page.screenshot({
				path: `${SHOTS}/${info.project.name}-overview-disk.png`,
				fullPage: true,
			});
		// Unread by the server: nothing said, not a false alarm.
		backend.adminDisk = null;
		await page.locator(".ov-reread").click();
		await expect(facts.locator("dt", { hasText: "Disco" })).toHaveCount(0);
	});

	test("an admin is warned when the sessions use most of the server's memory", async ({
		app,
		backend,
		page,
	}, info) => {
		USERS.alice!.isAdmin = true;
		await app.login("alice");
		await openOverview(page, app.mobile);
		const facts = page.locator(".ov-facts");
		await expect(facts).toContainText("memoria 512\u00a0MiB (límites: 4\u00a0GiB)");
		await expect(facts.locator("dt", { hasText: "Memoria" })).toHaveCount(0);
		// 24 GiB is the line, not past it.
		backend.adminResources = { totalMemBytes: 24 * 1024 ** 3, totalMemLimitBytes: 124 * 1024 ** 3 };
		await page.locator(".ov-reread").click();
		await expect(facts).toContainText("memoria 24\u00a0GiB (límites: 124\u00a0GiB)");
		await expect(facts.locator("dt", { hasText: "Memoria" })).toHaveCount(0);
		// Past it, with one session unread: the partial total is said as it is.
		backend.adminResources = {
			totalMemBytes: 26 * 1024 ** 3,
			totalMemLimitBytes: 124 * 1024 ** 3,
			statsAvailable: 1,
		};
		await page.locator(".ov-reread").click();
		await expect(facts.locator("dd .tone-warn", { hasText: "Las sesiones" })).toHaveText(
			"Las sesiones usan 26\u00a0GiB; el servidor tiene 32\u00a0GiB.",
		);
		await expect(facts).toContainText(/\(de 1 de \d+ sesiones en marcha\)/);
		if (SHOTS)
			await page.screenshot({
				path: `${SHOTS}/${info.project.name}-overview-mem.png`,
				fullPage: true,
			});
	});

	test("over an open session it sends no resize and opens no socket (INV-1)", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sockets = backend.terminalSockets.length;
		const sock = backend.terminalSockets[0]!;
		const frames = sock.sent.length;
		if (app.mobile) await app.openSidebar();
		await page.locator("#session-list a.overview-row").click();
		await expect(page).toHaveURL(/#\/overview$/);
		await expect(page.locator("#overview-view .ov-page")).toBeVisible();
		await page.goBack();
		await expect(page.locator("#overview-view")).toBeHidden();
		await page.waitForTimeout(400);
		expect(backend.terminalSockets.length).toBe(sockets);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - frames, "no frame of any kind").toBe(0);
	});
	test("a project's line keeps «Métricas › Abrir ›»; every row says «a la vez»", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await openOverview(page, app.mobile);
		const g = page.locator(`.ov-group[data-project-id="${HZ}"]`);
		const title = g.locator(".ov-group-title");
		const open = g.locator(".ov-group-open");
		await expect(open).toBeVisible();
		const tb = (await title.boundingBox())!;
		const ob = (await open.boundingBox())!;
		// Same line: their vertical centres within a few px.
		expect(Math.abs(tb.y + tb.height / 2 - (ob.y + ob.height / 2))).toBeLessThan(6);
		if (app.mobile) {
			expectTarget(ob, 44);
		}
		await expect(g.locator(".ov-slots").first()).toContainText(/\d+ de \d+ a la vez/);
		await expect(g.locator(".ov-slots-tail").first()).toBeVisible();
	});
});
