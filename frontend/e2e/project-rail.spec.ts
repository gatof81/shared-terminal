// The project's rail and its topics (3B F1): the rail as a project's entry
// (the sidebar on a wide screen, the project's screen on a phone), topics
// created / renamed / archived, a topic's own thread (isolated from the
// others, posting with its conversationId), the divider and the pill, the
// reader's place kept across visits, the read mark of what was seen, and
// the phone's stack project → topic under Back.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";
import { expectMinPx, SUBPIXEL } from "./px.js";

const WEB = PROJECT_IDS.web;
const RAIL = `#/projects/${WEB}`;
const topic = (id: string) => `#/projects/${WEB}/c/${id}`;
const THREAD = "#project-view .ps-topic .acp-chat-thread";
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

/** The rail's body: in the sidebar (wide) or the project's screen (phone). */
const rail = (page: Page) => page.locator(".rail-body");
const convRow = (page: Page, title: string) =>
	rail(page).locator(".rail-conv", { has: page.locator(".rail-row-title", { hasText: title }) });

/** `n` answered requests to @arq in «Rediseño de UI/UX», all after its read mark. */
function longUnread(backend: MockBackend, n: number): void {
	for (let i = 0; i < n; i++)
		backend.addAcpMessage({
			to_id: "arq",
			body: `@arq punto ${i}: revisá esta parte del prototipo.\n\nCon detalle, línea por línea.`,
			state: "done",
			result_text: `Revisado el punto ${i}.\n\nTodo bien salvo un detalle de espaciado en el borde.`,
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
			created_at: at(610 + i),
			finished_at: at(1000 + i * 10),
		});
}

async function scrollThread(page: Page, top: number): Promise<void> {
	await page.locator(THREAD).evaluate((t, y) => {
		t.scrollTop = y;
		t.dispatchEvent(new Event("scroll"));
	}, top);
}

test.describe("project rail and topics", () => {
	test.beforeEach(({ backend }) => backend.enableConversations());

	test("‹ in the rail's head: back to the main level; the browser's Back does not loop into the project", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		const main = page.url();
		// Into the project from its row in the sidebar.
		await app.openSidebar();
		await page.locator(`a.project-row[data-project-id="${WEB}"]`).click();
		await expect(rail(page)).toBeVisible();
		const back = page.locator(".rail-head .rail-back");
		await expect(back).toHaveAccessibleName("Volver a proyectos");
		// The foot keeps only «Cuenta» (the account; the project's settings are a page).
		await expect(page.locator(".rail-foot button")).toHaveText(["Cuenta"]);
		if (app.mobile) {
			// The project's screen: ‹ in place of the ☰, and it goes to the home
			// (the main list as the screen, not the drawer); Back returns.
			await expect(page.locator("#sidebar-toggle")).toBeHidden();
			await back.click();
			await expect(page.locator("body")).toHaveClass(/\bhome-on\b/);
			await expect(page.locator("main")).not.toHaveClass(/sidebar-open/);
			await expect(page.locator(`a.project-row[data-project-id="${WEB}"]`)).toBeFocused();
			await page.goBack();
			await expect(back).toBeVisible();
			// In a topic, ‹ is still the way back up to the rail.
			await convRow(page, "Optimización de CI").click();
			await expect(page.locator(".rail-back")).toBeHidden();
			await page.locator(".ps-back").click();
			await expect(back).toBeVisible();
			return;
		}
		// Wide: a topic opened in the project's place; another one chosen.
		await convRow(page, "Rediseño de UI/UX").click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Rediseño de UI/UX");
		await back.click();
		await expect(page.locator("#project-view")).toBeHidden();
		await expect(page).toHaveURL(main);
		await expect(page.locator(`a.project-row[data-project-id="${WEB}"]`)).toBeFocused();
		// Back leaves the main level for what came before it — not the project again.
		await page.goBack();
		await expect(page).not.toHaveURL(/#\/projects\//);
		// Forward walks into the project, and on, as it was.
		await page.goForward();
		await page.goForward();
		await expect(page).toHaveURL(/#\/projects\//);
		await expect(rail(page)).toBeVisible();
		expect(app.errors).toEqual([]);
	});

	test("the rail: topics with their news (bold) and state, the team in words, works, the Archive", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpWorks = [
			{
				id: "ci-cache",
				agent: "dev",
				projectId: WEB,
				conversationId: CONV_IDS.ci,
				branch: "work/ci-cache",
				state: "active",
				createdAt: at(700),
				closedAt: null,
			},
			{
				id: "old-try",
				agent: "arq",
				projectId: WEB,
				conversationId: null,
				branch: "work/old-try",
				state: "closed",
				createdAt: at(100),
				closedAt: at(200),
			},
			{
				id: "gone-try",
				agent: "arq",
				projectId: WEB,
				conversationId: null,
				branch: "work/gone-try",
				state: "cleaned",
				createdAt: at(50),
				closedAt: at(60),
			},
		];
		// Wide, the rail sits beside a topic («Optimización de CI» here, so the
		// unread one stays unread); a phone's project screen is the rail.
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		await expect(rail(page)).toBeVisible();
		await expect(page.locator(".rail-project-name")).toHaveText("Plataforma web");
		// Most recently active first; «Rediseño» has an answer not seen yet.
		await expect(rail(page).locator(".rail-conv .rail-row-title")).toHaveText([
			"Rediseño de UI/UX",
			"Optimización de CI",
			"Mejoras del backend",
		]);
		// News: the title in --c-text and 600 (read: --c-text-2, 400), said in words, never a number.
		const news = convRow(page, "Rediseño de UI/UX");
		await expect(news).toHaveClass(/\bhas-unread\b/);
		await expect(news.locator(".rail-row-title")).toHaveCSS("font-weight", "600");
		await expect(convRow(page, "Mejoras del backend").locator(".rail-row-title")).toHaveCSS(
			"font-weight",
			"400",
		);
		await expect(news).toHaveAccessibleName(/novedades sin ver/);
		await expect(rail(page).locator(".rail-unread")).toHaveCount(0);
		await expect(convRow(page, "Mejoras del backend")).not.toHaveClass(/\bhas-unread\b/);
		await expect(convRow(page, "Optimización de CI")).toContainText("@dev trabajando…");
		// The seven words, never slots.
		const team = rail(page).locator(".rail-agent");
		await expect(team.filter({ hasText: "@arq" })).toContainText("disponible");
		await expect(team.filter({ hasText: "@dev" })).toContainText(
			app.mobile ? "ocupado en «Optimización de CI» · 1 en cola" : "trabajando aquí · 1 en cola",
		);
		// Works, folded by default with its inventory: the active one (with
		// its topic); the closed ones on demand; a cleaned one never.
		const worksToggle = rail(page).getByRole("button", { name: "Desplegar Trabajos, 1 activo" });
		await expect(
			rail(page).locator(".rail-section-sum").filter({ hasText: "1 activo" }),
		).toBeVisible();
		await expect(rail(page).locator(".rail-work")).toBeHidden();
		await worksToggle.click();
		await expect(
			rail(page).getByRole("button", { name: "Plegar Trabajos, 1 activo" }),
		).toHaveAttribute("aria-expanded", "true");
		await expect(rail(page).locator(".rail-work")).toHaveCount(1);
		await expect(rail(page).locator(".rail-work")).toContainText("ci-cache");
		await expect(rail(page).locator(".rail-work")).toContainText(
			"@dev · activo · «Optimización de CI»",
		);
		await rail(page).getByRole("button", { name: "Ver cerrados (1)" }).click();
		await expect(rail(page).locator(".rail-work")).toHaveCount(2);
		await expect(rail(page).locator(".rail-work", { hasText: "gone-try" })).toHaveCount(0);
		await expect(rail(page).locator(".rail-archive-row")).toHaveAttribute(
			"href",
			`#/projects/${WEB}/archive`,
		);
		// Pendientes: wired to the inbox (an interruption to review counts).
		backend.addAcpMessage({
			to_id: "arq",
			body: "@arq migrá la tabla",
			state: "uncertain",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
		});
		backend.pushAcp({ type: "agents" });
		backend.pushAcp({ type: "message", message: backend.acpMessages.at(-1) });
		await expect(page.locator("#inbox-btn")).toHaveAttribute(
			"aria-label",
			"Pendientes: 1 decisión",
		);
		// No attention row in the rail: Pendientes is the header's icon.
		await expect(page.locator(".rail-attention")).toHaveCount(0);
		await expect(team.filter({ hasText: "@arq" })).toContainText("ejecución interrumpida");
		expect(app.errors).toEqual([]);
	});

	test("a topic's row: two lines — its time and who, or its state; a quiet week folds under «Hace más de 7 días»", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpConversations.find((c) => c.id === CONV_IDS.ui)!.recipients = { agents: ["arq"] };
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.recipients = { team: true };
		backend.acpConversations.push({
			id: "c0000000-0000-4000-8000-0000000000c9",
			projectId: WEB,
			title: "Plantillas de mensaje",
			createdAt: "2026-10-20T09:00:00Z",
			archivedAt: null,
			readAt: null,
			recipients: { agents: ["dev", "arq"] },
		});
		// An interruption of @arq to review: Equipo's heading says it when folded.
		backend.addAcpMessage({
			to_id: "arq",
			body: "@arq migrá la tabla",
			state: "uncertain",
			project_id: WEB,
			conversation_id: null,
		});
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		const ui = convRow(page, "Rediseño de UI/UX");
		await expect(ui.locator(".rail-conv-time")).toHaveText(/^\d\d:\d\d$/);
		await expect(ui.locator(".rail-row-sub")).toHaveText("@arq");
		await expect(convRow(page, "Mejoras del backend").locator(".rail-row-sub")).toHaveText(
			"todo el equipo",
		);
		// A state takes the second line, in its tone; the dot says an agent works there.
		const ci = convRow(page, "Optimización de CI");
		await expect(ci.locator(".rail-row-sub")).toHaveText("@dev trabajando…");
		await expect(ci.locator(".rail-row-sub")).toHaveClass(/tone-busy/);
		await expect(ci.locator(".rail-conv-dot")).toHaveClass(/is-busy/);
		await expect(convRow(page, "Mejoras del backend").locator(".rail-conv-dot")).not.toHaveClass(
			/is-busy/,
		);
		// Every row is as tall as the others: two lines, with or without a state.
		const h = async (t: string) => (await convRow(page, t).boundingBox())!.height;
		expect(
			Math.abs((await h("Mejoras del backend")) - (await h("Optimización de CI"))),
		).toBeLessThan(1);
		// Eleven days quiet: folded at the end, on demand.
		const old = convRow(page, "Plantillas de mensaje");
		await expect(old).toHaveCount(0);
		await rail(page).getByRole("button", { name: "Hace más de 7 días (1)" }).click();
		await expect(old.locator(".rail-conv-time")).toHaveText("20 oct");
		await expect(old.locator(".rail-row-sub")).toHaveText("@dev, @arq");
		await expect(rail(page).locator(".rail-conv .rail-row-title").last()).toHaveText(
			"Plantillas de mensaje",
		);
		await rail(page).getByRole("button", { name: "Ocultar los de hace más de 7 días" }).click();
		await expect(old).toHaveCount(0);
		// One left edge for the titles: «Conversaciones» (no chevron) starts where Equipo's chevron does.
		const left = (l: ReturnType<Page["locator"]>) =>
			l.evaluate((e) => e.getBoundingClientRect().left);
		const conv = await left(rail(page).locator(".rail-section-name").first());
		const chevron = await left(rail(page).locator(".rail-section-team .sgroup-toggle path"));
		expect(Math.abs(conv - chevron)).toBeLessThanOrEqual(1);
		// Equipo folds; its heading then says only what waits or failed. Kept on reload.
		await rail(page).getByRole("button", { name: "Plegar Equipo" }).click();
		await expect(rail(page).locator(".rail-team")).toBeHidden();
		const sum = rail(page).locator(".rail-section-team .rail-section-sum");
		await expect(sum).toHaveText("1 interrumpida");
		await expect(sum).toHaveClass(/tone-err/);
		await page.reload();
		await expect(
			rail(page).getByRole("button", { name: "Desplegar Equipo, 1 interrumpida" }),
		).toHaveAttribute("aria-expanded", "false");
		expect(app.errors).toEqual([]);
	});

	test("a live topic's ⋯: its header's actions; «Marcar como leída»; «Eliminar…» archives, then deletes, typing its title", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		const titles = () => page.locator(".action-menu .actions-menu-item-title");
		// «Rediseño»: news, and @dev has a message queued there (in use).
		await convRow(page, "Rediseño de UI/UX")
			.locator("..")
			.getByRole("button", { name: "Más acciones de «Rediseño de UI/UX»" })
			.click();
		await expect(titles()).toHaveText([
			"Marcar como leída",
			"Fijar arriba",
			"Renombrar…",
			"Silenciar",
			"Archivar…",
			"Eliminar…",
		]);
		await expect(page.getByRole("menuitem", { name: /^Eliminar/ })).toBeDisabled();
		await expect(page.getByRole("menuitem", { name: /^Eliminar/ })).toContainText(
			"Tiene mensajes en cola o en curso.",
		);
		await page.getByRole("menuitem", { name: "Marcar como leída" }).click();
		await expect(convRow(page, "Rediseño de UI/UX")).not.toHaveClass(/\bhas-unread\b/);
		expect(backend.batchCalls.filter((c) => c.path === "/acp/conversations/read")).toEqual([
			{ path: "/acp/conversations/read", body: { ids: [CONV_IDS.ui] } },
		]);
		if (!app.mobile) {
			// The header's ⋯ of the topic on screen: the same items after its own.
			await page.locator(".ps-topic-head .pv-menu-btn").click();
			await expect(titles()).toHaveText([
				"Herramientas de @dev",
				"Herramientas de @arq",
				"Fijar arriba",
				"Renombrar…",
				"Silenciar",
				"Archivar…",
				"Eliminar…",
			]);
			await app.escape();
		}
		// «Mejoras del backend» is free: one confirmation, the title typed.
		await convRow(page, "Mejoras del backend")
			.locator("..")
			.getByRole("button", { name: "Más acciones de «Mejoras del backend»" })
			.click();
		await page.getByRole("menuitem", { name: /^Eliminar/ }).click();
		const dlg = page.locator(".dialog-card");
		await expect(dlg.locator("h2")).toHaveText("Eliminar la conversación");
		await expect(dlg).toContainText("Primero se archiva y después se elimina.");
		const confirm = dlg.locator(".modal-danger-action");
		await expect(confirm).toBeDisabled();
		await dlg.locator(".dialog-require input").fill("Mejoras del backend");
		await confirm.click();
		await expect(convRow(page, "Mejoras del backend")).toHaveCount(0);
		await expect(page.locator("#toast")).toContainText("Se eliminó «Mejoras del backend».");
		expect(
			backend.requests
				.filter(
					(r) => r.method !== "GET" && r.path.startsWith(`/acp/conversations/${CONV_IDS.backend}`),
				)
				.map((r) => `${r.method} ${r.path}`),
		).toEqual([
			`POST /acp/conversations/${CONV_IDS.backend}/archive`,
			`DELETE /acp/conversations/${CONV_IDS.backend}`,
		]);
		expect(backend.acpConversations.some((c) => c.id === CONV_IDS.backend)).toBe(false);
		expect(app.errors).toEqual([]);
	});

	test("deleting a live topic is never left half-way unexplained: archiving refused changes nothing; archived but not deleted says where it is", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		const c = backend.acpConversations.find((x) => x.id === CONV_IDS.backend)!;
		const remove = async () => {
			await convRow(page, "Mejoras del backend")
				.locator("..")
				.getByRole("button", { name: "Más acciones de «Mejoras del backend»" })
				.click();
			await page.getByRole("menuitem", { name: /^Eliminar/ }).click();
			await page.locator(".dialog-card .dialog-require input").fill("Mejoras del backend");
			await page.locator(".dialog-card .modal-danger-action").click();
		};
		const dlg = page.locator(".dialog-card");
		// A work the rail does not know of: the archive's 409, nothing changed.
		backend.convInUse = ["work-open"];
		await remove();
		await expect(dlg.locator("h2")).toHaveText("Todavía no se puede eliminar");
		await expect(dlg.locator(".dialog-line-text")).toHaveText(["· tiene un trabajo sin limpiar"]);
		await dlg.getByRole("button", { name: "Entendido" }).click();
		expect(c.archivedAt).toBeNull();
		await expect(convRow(page, "Mejoras del backend")).toHaveCount(1);
		// Archived, then the deletion refused: said, and where it is now.
		backend.convInUse = [];
		await page.route(`**/api/acp/conversations/${CONV_IDS.backend}`, (route) =>
			route.request().method() === "DELETE"
				? route.fulfill({
						status: 409,
						contentType: "application/json",
						body: JSON.stringify({ error: "in-use", reasons: ["task-open"] }),
					})
				: route.fallback(),
		);
		await remove();
		await expect(dlg.locator("h2")).toHaveText("Quedó archivada, no eliminada");
		await expect(dlg.locator(".dialog-line-text")).toHaveText(["· tiene una tarea sin terminar"]);
		await expect(dlg).toContainText("La encontrás en Archivo");
		await dlg.getByRole("button", { name: "Entendido" }).click();
		expect(c.archivedAt).not.toBeNull();
		await expect(convRow(page, "Mejoras del backend")).toHaveCount(0);
		await rail(page)
			.getByRole("button", { name: /^Desplegar Archivo/ })
			.click();
		await rail(page).getByRole("button", { name: "Conversaciones archivadas" }).click();
		await expect(convRow(page, "Mejoras del backend")).toHaveClass(/is-archived/);
		expect(app.errors).toEqual([]);
	});

	test("deleting a live topic: an unanswered deletion is said as unknown, never «quedó archivada»; a 404 is deleted", async ({
		app,
		backend,
		page,
	}) => {
		const FREE = "c0000000-0000-4000-8000-0000000000c8";
		backend.acpConversations.push({
			id: FREE,
			projectId: WEB,
			title: "Pruebas de carga",
			createdAt: at(500),
			archivedAt: null,
			readAt: null,
			recipients: null,
		});
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		const remove = async (title: string) => {
			await convRow(page, title)
				.locator("..")
				.getByRole("button", { name: `Más acciones de «${title}»` })
				.click();
			await page.getByRole("menuitem", { name: /^Eliminar/ }).click();
			await page.locator(".dialog-card .dialog-require input").fill(title);
			await page.locator(".dialog-card .modal-danger-action").click();
		};
		const dlg = page.locator(".dialog-card");
		// The DELETE's answer never arrives: unknown, and the rail re-reads.
		await page.route(`**/api/acp/conversations/${CONV_IDS.backend}`, (route) =>
			route.request().method() === "DELETE" ? route.abort() : route.fallback(),
		);
		await remove("Mejoras del backend");
		await expect(dlg.locator("h2")).toHaveText("No sabemos si se eliminó");
		await expect(dlg).toContainText("la respuesta al borrado no llegó");
		await expect(dlg).toContainText("Revisá Archivo");
		await dlg.getByRole("button", { name: "Entendido" }).click();
		expect(
			backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.archivedAt,
		).not.toBeNull();
		await expect(convRow(page, "Mejoras del backend")).toHaveCount(0);
		// A 404 on the DELETE: it is gone, as asked.
		await page.route(`**/api/acp/conversations/${FREE}`, (route) =>
			route.request().method() === "DELETE"
				? route.fulfill({
						status: 404,
						contentType: "application/json",
						body: JSON.stringify({ error: "conversation-not-found" }),
					})
				: route.fallback(),
		);
		await remove("Pruebas de carga");
		await expect(page.locator("#toast")).toContainText("Se eliminó «Pruebas de carga».");
		await expect(dlg).toHaveCount(0);
		await expect(convRow(page, "Pruebas de carga")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("only cleaned works: the rail draws no «Trabajos»", async ({ app, backend, page }) => {
		backend.enableWorks();
		backend.acpWorks = backend.acpWorks.filter((w) => w.state === "cleaned");
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		await expect(rail(page).locator(".rail-agent").first()).toBeVisible();
		await expect(rail(page).getByRole("heading", { name: "Trabajos" })).toBeHidden();
		await expect(rail(page).locator(".rail-work")).toHaveCount(0);
	});

	test("a slot held by a process: the rail says «ocupado», the queue shown, the whole state on hover", async ({
		app,
		backend,
		page,
	}) => {
		const dev = backend.acpAgents.find((a) => a.name === "dev")!;
		dev.running = [];
		dev.runningIn = [];
		dev.heldBy = [{ conversationId: CONV_IDS.ci, work: null, since: at(1700) }];
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.backend));
		const state = rail(page).locator(".rail-agent", { hasText: "@dev" }).locator(".rail-state");
		await expect(state).toHaveText("ocupado · 1 en cola");
		await expect(state).toHaveAttribute(
			"title",
			"ocupado en «Optimización de CI» · proceso en curso · 1 en cola",
		);
	});

	test("create, rename and archive a topic", async ({ app, backend, page }) => {
		await app.login("alice", RAIL);
		await rail(page).getByRole("button", { name: "Conversación nueva" }).click();
		const field = page.locator(".dialog-card .modal-field input");
		await field.fill("Pruebas de carga");
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(page).toHaveURL(/#\/projects\/[^/]+\/c\/c0000000-/);
		const title = page.locator("#ps-topic-title");
		await expect(title).toHaveText("Pruebas de carga");
		// A new topic starts empty, with nobody chosen.
		await expect(page.locator(THREAD)).toContainText("Sin mensajes en esta conversación");
		const created = backend.acpConversations.at(-1)!;
		expect(created.title).toBe("Pruebas de carga");

		await page.getByRole("button", { name: "Acciones de la conversación" }).click();
		await page.getByRole("menuitem", { name: "Renombrar" }).click();
		await expect(field).toHaveValue("Pruebas de carga");
		await field.fill("Carga y estrés");
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(title).toHaveText("Carga y estrés");
		if (app.mobile) await page.locator(".ps-back").click();
		await expect(convRow(page, "Carga y estrés")).toHaveCount(1);
		if (app.mobile) await convRow(page, "Carga y estrés").click();

		await page.getByRole("button", { name: "Acciones de la conversación" }).click();
		await page.getByRole("menuitem", { name: "Archivar" }).click();
		await page.locator(".dialog-card .modal-danger-action").click();
		// The topic leaves the list (a phone goes back up to the rail; a wide
		// screen opens the project's most recent topic), readable on demand.
		if (app.mobile) await expect(page).toHaveURL(new RegExp(`${RAIL}$`));
		else await expect(page).toHaveURL(new RegExp(`/c/${CONV_IDS.ui}$`));
		await expect(convRow(page, "Carga y estrés")).toHaveCount(0);
		expect(created.archivedAt).not.toBeNull();
		await rail(page)
			.getByRole("button", { name: /^Desplegar Archivo/ })
			.click();
		await rail(page).getByRole("button", { name: "Conversaciones archivadas" }).click();
		await convRow(page, "Carga y estrés").click();
		await expect(page.locator("#project-view .ps-topic")).toContainText(
			"Conversación archivada · solo lectura",
		);
		await expect(page.locator("#project-view .acp-chat-input")).toBeHidden();
		expect(app.errors).toEqual([]);
	});

	test("a topic's thread is its own: what is posted there goes with its conversationId", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", topic(CONV_IDS.ci));
		const thread = page.locator(THREAD);
		await expect(thread).toContainText("el job de e2e tarda 14 minutos");
		await expect(thread).not.toContainText("¿qué falta del prototipo?");
		// Live rows of another topic never show here.
		const other = backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			body: "Consulta en otro tema",
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
		});
		backend.pushAcp({ type: "message", message: other });

		// No invisible routing: without a recipient nothing leaves.
		const input = page.locator("#project-view .acp-chat-input");
		await input.fill("sin destinatario");
		await page.locator("#project-view .acp-chat-send").click();
		await expect(page.locator("#project-view .acp-chat-error")).toHaveText(
			"Elegí a quién con + o @",
		);
		await input.fill("@arq @dev ¿cuánto cuesta el caché?");
		const post = page.waitForRequest(
			(r) => r.url().endsWith("/api/acp/messages") && r.method() === "POST",
		);
		await page.locator("#project-view .acp-chat-send").click();
		const body = (await post).postDataJSON() as Record<string, unknown>;
		expect(body).toMatchObject({
			conversationId: CONV_IDS.ci,
			to: ["arq", "dev"],
			body: "@arq @dev ¿cuánto cuesta el caché?",
		});
		expect(typeof body.clientId).toBe("string");
		await expect(thread.locator(".acp-mine").last()).toContainText("¿cuánto cuesta el caché?");
		await expect(thread).not.toContainText("Consulta en otro tema");
		// …and the other topic has it, not this post.
		if (app.mobile) await page.locator(".ps-back").click();
		await convRow(page, "Rediseño de UI/UX").click();
		await expect(thread).toContainText("Consulta en otro tema");
		await expect(thread).not.toContainText("¿cuánto cuesta el caché?");
		expect(app.errors).toEqual([]);
	});

	test("divider and pill on return: with only messages between agents after the line, «↓ N nuevos» (#442)", async ({
		app,
		backend,
		page,
	}) => {
		for (let i = 0; i < 12; i++) {
			backend.addAcpMessage({
				from_id: "arq",
				to_id: "dev",
				body: `@dev punto ${i}: revisá esta parte del prototipo.\n\nCon detalle, línea por línea.`,
				state: "done",
				result_text: `Revisado el punto ${i}.\n\nTodo bien salvo un detalle de espaciado.`,
				project_id: WEB,
				conversation_id: CONV_IDS.ui,
				created_at: at(1000 + i * 10),
				finished_at: at(1000 + i * 10),
			});
			// Each pair closed by a message of the person's still unanswered:
			// no run of 3 folds them into one row (#442).
			if (i % 2 === 1)
				backend.addAcpMessage({
					to_id: "qa",
					body: `@qa mirá el punto ${i}`,
					state: "pending",
					project_id: WEB,
					conversation_id: CONV_IDS.ui,
					created_at: at(1000 + i * 10),
				});
		}
		// The seed's answer to the person (finished at 900) is already read.
		backend.acpConversations.find((c) => c.id === CONV_IDS.ui)!.readAt = at(950);
		await app.login("alice", topic(CONV_IDS.ui));
		await expect(page.locator(`${THREAD} .acp-divider`)).toBeInViewport();
		// Nothing for the person past the line: the news, as before.
		const pill = page.locator("#project-view .ps-topic .chat-end");
		await expect(pill).toContainText(/^\d+ nuevos?$/);
		await expect(pill).toHaveAttribute("aria-label", /^Ir al final, /);
		expect(app.errors).toEqual([]);
	});

	test("divider and pill on return; the read mark is only what was seen", async ({
		app,
		backend,
		page,
	}) => {
		longUnread(backend, 12);
		await app.login("alice", topic(CONV_IDS.ui));
		const divider = page.locator(`${THREAD} .acp-divider`);
		await expect(divider).toHaveText("Nuevos desde tu última visita");
		await expect(divider).toBeInViewport();
		// What is new below the view: answers to the person, so «↓ N para vos» (#442).
		const pill = page.locator("#project-view .ps-topic .chat-end");
		await expect(pill).toBeVisible();
		await expect(pill).toContainText(/^\d+ para vos$/);
		// Only what reached the screen was marked: not the newest answer.
		const newest = at(1000 + 11 * 10);
		await expect.poll(() => backend.readMarks[CONV_IDS.ui]?.length ?? 0).toBeGreaterThan(0);
		expect(backend.readMarks[CONV_IDS.ui]!.every((m) => m < newest)).toBe(true);
		// Read down to the end: the newest is marked.
		await scrollThread(page, 100_000);
		await expect(pill).toBeHidden();
		await expect.poll(() => backend.readMarks[CONV_IDS.ui]?.at(-1)).toBe(newest);
		// A new message while the reader is further up never moves them.
		await scrollThread(page, 200);
		await page.waitForTimeout(200);
		const top = await page.locator(THREAD).evaluate((t) => t.scrollTop);
		backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			body: "Nueva consulta",
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
			created_at: at(1795),
		});
		backend.pushAcp({ type: "message", message: backend.acpMessages.at(-1) });
		await expect(pill).toHaveText(/^\s*1 nuevo\s*$/);
		expect(await page.locator(THREAD).evaluate((t) => t.scrollTop)).toBe(top);
		expect(app.errors).toEqual([]);
	});

	test("leaving a topic and coming back keeps the reading place", async ({
		app,
		backend,
		page,
	}) => {
		longUnread(backend, 12);
		await app.login("alice", topic(CONV_IDS.ui));
		await expect(page.locator(`${THREAD} .acp-divider`)).toBeVisible();
		await scrollThread(page, 600);
		await page.waitForTimeout(300);
		const place = () =>
			page.locator(THREAD).evaluate((t) => {
				const top = t.getBoundingClientRect().top;
				const row = [...t.querySelectorAll<HTMLElement>(":scope > [data-anchor]")].find(
					(r) => r.getBoundingClientRect().bottom > top,
				)!;
				return {
					anchor: row.dataset.anchor,
					offset: Math.round(row.getBoundingClientRect().top - top),
				};
			});
		const before = await place();
		// Another topic, from the rail (a phone goes up the stack first).
		if (app.mobile) await page.locator(".ps-back").click();
		await convRow(page, "Optimización de CI").click();
		await expect(page.locator(THREAD)).toContainText("el job de e2e tarda");
		if (app.mobile) await page.locator(".ps-back").click();
		await convRow(page, "Rediseño de UI/UX").click();
		await expect(page.locator(THREAD)).toContainText("¿qué falta del prototipo?");
		await expect.poll(place).toEqual(before);
		expect(app.errors).toEqual([]);
	});

	test("wide: entering a project opens its last topic, else the most recent one", async ({
		app,
		page,
	}) => {
		test.skip(app.mobile, "a phone's project screen is the rail");
		await app.login("alice", RAIL);
		// Most recently active, in the project's place (no entry of its own).
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.ui)}$`));
		await convRow(page, "Mejoras del backend").click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await page.goto(`/${RAIL}`);
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}$`));
		expect(app.errors).toEqual([]);
	});

	test("a long topic title is cut in its row and in Equipo; the queue and the rail stay in the screen", async ({
		app,
		backend,
		page,
	}) => {
		const long = "Optimización del pipeline de CI: caché de navegadores y paralelismo de e2e";
		backend.acpConversations.find((c) => c.id === CONV_IDS.ci)!.title = long;
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ui));
		const dev = rail(page).locator(".rail-agent", { hasText: "@dev" }).locator(".rail-state");
		await expect(dev).toContainText("1 en cola");
		const width = page.viewportSize()!.width;
		for (const box of [
			await rail(page).boundingBox(),
			await convRow(page, long).boundingBox(),
			await dev.locator(".rail-state-fixed").last().boundingBox(),
		])
			expect(box!.x + box!.width).toBeLessThanOrEqual(width);
		// Cut by whole glyphs, its «…» fills the box: no gap before «»» («Opti…   »»).
		// The DOM keeps the whole title; the box is narrowed to the prefix CSS draws.
		const cut = dev.locator(".rail-state-topic");
		await expect(cut).toHaveText(long);
		expect(await cut.evaluate((e) => e.style.maxWidth)).toMatch(/px$/);
		await expect(dev).toHaveAttribute("title", `ocupado en «${long}» · 1 en cola`);
		expect(app.errors).toEqual([]);
	});

	test("wide: a project without topics says so, with its one action", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "a phone's project screen is the rail");
		backend.acpConversations = [];
		await app.login("alice", RAIL);
		await expect(page.locator(".ps-home-title")).toHaveText("Sin conversaciones todavía");
		await expect(
			page.locator(".ps-home").getByRole("button", { name: "Conversación nueva" }),
		).toBeVisible();
	});

	test("a project without agents: its first action is «Agregar agente» (Equipo first on a phone)", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpConversations = [];
		for (const a of backend.acpAgents) a.projectId = null;
		await app.login("alice", RAIL);
		await expect(rail(page).locator(".rail-team .rail-agent")).toHaveCount(0);
		if (app.mobile) {
			// The project's screen is the rail: Equipo (with its +) leads it.
			const y = async (title: string) =>
				(await rail(page).locator(".rail-section-head h2", { hasText: title }).boundingBox())!.y;
			await expect(rail(page).locator(".rail-section-team .rail-note")).toHaveText(
				"Sin agentes en este proyecto.",
			);
			expect(await y("Equipo")).toBeLessThan(await y("Conversaciones"));
			await rail(page).getByRole("button", { name: "Sesión nueva con agente" }).click();
		} else {
			await expect(page.locator(".ps-home-title")).toHaveText(
				"Este proyecto todavía no tiene agentes",
			);
			const home = page.locator(".ps-home");
			await expect(home.getByRole("button", { name: "Conversación nueva" })).toBeHidden();
			await home.getByRole("button", { name: "Agregar agente" }).click();
		}
		// The same form as Equipo's +: a new agent in this project.
		await expect(page.locator("#new-session-modal-title")).toHaveText(
			"Agente nuevo en Plataforma web",
		);
		await expect(page.locator("#new-session-acp-project")).toHaveValue(WEB);
		expect(app.errors).toEqual([]);
	});

	test("a project that is not there says so, with no empty rail", async ({ app, page }) => {
		await app.login("alice", "#/projects/6b1f2c3d-0000-4000-8000-000000000999");
		await expect(page.locator(".ps-home-title")).toHaveText("Proyecto no encontrado");
		await expect(page.locator(".rail-body")).toBeHidden();
		await expect(page.getByRole("button", { name: "Conversación nueva" })).toBeHidden();
	});

	test("a topic that is not there says so, off the screen's edge (#1445)", async ({
		app,
		page,
	}) => {
		await app.login("alice", topic("6b1f2c3d-0000-4000-8000-00000000c999"));
		await expect(page.locator("#ps-topic-title")).toHaveText("Conversación no encontrada");
		const note = page.locator(".ps-topic > .pv-status");
		await expect(note).toHaveText("Esta conversación no existe o ya no está en este proyecto.");
		// The phone's .ps-topic has no side padding: the line keeps its own (--s-3).
		const box = await note.boundingBox();
		const width = page.viewportSize()!.width;
		expectMinPx(box?.x, 12, "left inset");
		expectMinPx(width - (box!.x + box!.width), 12, "right inset");
		expect(app.errors).toEqual([]);
	});

	test("phone: Back follows the stack project → topic", async ({ app, page }) => {
		test.skip(!app.mobile, "the stack is the phone's");
		await app.login("alice", RAIL);
		await expect(page.locator(".ps-rail-slot .rail-body")).toBeVisible();
		await expect(page.locator("#header-project .rail-head")).toBeVisible();
		await convRow(page, "Optimización de CI").click();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.ci)}$`));
		await expect(page.locator(".ps-rail-slot .rail-body")).toBeHidden();
		await expect(page.locator("#header-project #ps-topic-title")).toHaveText("Optimización de CI");
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`${RAIL}$`));
		await expect(page.locator(".ps-rail-slot .rail-body")).toBeVisible();
		// ‹ is the same Back: no entry piles up.
		await convRow(page, "Mejoras del backend").click();
		await page.locator(".ps-back").click();
		await expect(page).toHaveURL(new RegExp(`${RAIL}$`));
		await page.goForward();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}$`));
		// Every target of the project's screen is at least 44 px tall.
		await page.goBack();
		const small = await page.locator(".ps-rail-slot a.rail-row, .ps-rail-slot button").evaluateAll(
			(els, min) =>
				els
					.filter((e) => (e as HTMLElement).offsetParent !== null)
					.filter((e) => e.getBoundingClientRect().height < min)
					.map((e) => e.textContent),
			44 - SUBPIXEL,
		);
		expect(small).toEqual([]);
		expect(app.errors).toEqual([]);
	});
});

test.describe("a project agent whose session was terminated (#1638)", () => {
	test.beforeEach(({ backend }) => backend.enableConversations());

	test("Equipo says «sesión terminada»; its Terminal offers «Restaurar», with «Mostrar terminadas» off", async ({
		app,
		backend,
		page,
	}) => {
		const dev = backend.acpAgents.find((a) => a.name === "dev")!;
		dev.running = [];
		dev.runningIn = [];
		dev.queue = [];
		backend.session(PROJECT_SESSION_IDS.developer2)!.status = "terminated";
		await app.login("alice", RAIL);
		const row = rail(page).locator(".rail-agent", { hasText: "@dev" });
		await expect(row.locator(".rail-state")).toHaveText("sesión terminada");
		await expect(page.locator("#show-terminated-toggle")).not.toBeChecked();
		await row.click();
		const state = page.locator(".terminal-state-box");
		await expect(state).toContainText("Esta sesión está terminada");
		await state.getByRole("button", { name: "Restaurar" }).click();
		await expect
			.poll(() =>
				backend.requests.some(
					(r) =>
						r.method === "POST" && r.path === `/sessions/${PROJECT_SESSION_IDS.developer2}/start`,
				),
			)
			.toBe(true);
		await expect(state).toHaveCount(0);
		// The tree is as the toggle says: a plain terminated session stays out of it.
		await expect(app.sessionRow("old-poc")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});
});
