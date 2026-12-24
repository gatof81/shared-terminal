// R-B of Pendientes and topics (#893): the real totals and the cap's note,
// «Marcar como leído» of a project and of everything (one request each),
// silencing a topic (Actividad, the rail's 🔕, the topic's own line), the
// 409 of archiving a topic in use (a dialog with each reason and where to
// act), «Ordenar conversaciones…» (one request per action, what was left
// stays selected with its reason) and the tasks to approve in the badges.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const PANEL = ".acp-inbox-card";
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const landing = (mobile: boolean) =>
	mobile ? `#/projects/${WEB}` : `#/projects/${WEB}/c/${CONV_IDS.ci}`;
const MUTED =
	"Tema silenciado: sus resultados no aparecen en Actividad. Dentro del tema vas a seguir viendo lo nuevo. Las preguntas y las interrupciones se muestran y avisan siempre.";

/** «Mejoras del backend» answered too: two topics with news. */
function seedNews(backend: MockBackend): void {
	backend.enableConversations();
	backend.addAcpMessage({
		to_id: "dev",
		body: "@dev medí el endpoint de sesiones",
		state: "done",
		result_text: "El endpoint tarda 40 ms en p95.",
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		finished_at: at(1000),
	});
}

async function activity(page: Page): Promise<void> {
	await page.locator("#inbox-btn").click();
	await page
		.locator(PANEL)
		.getByRole("tab", { name: /^Actividad/ })
		.click();
}

const toast = (page: Page, text: string) => page.locator("#toast .toast-item", { hasText: text });
const dialog = (page: Page) => page.locator(".dialog-card");

test.describe("R-B: Pendientes in batch, silence, archive and «Ordenar conversaciones»", () => {
	test("Actividad: the real total, the cap's note, a project's and everything's «Marcar como leído» in one request", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		backend.inboxPage = 1;
		await app.login("alice", landing(app.mobile));
		await activity(page);
		const panel = page.locator(PANEL);
		// The tab counts the topics listed, «+» for what is past the page; the list says it was cut.
		await expect(panel.getByRole("tab", { name: /^Actividad/ })).toHaveText("Actividad · 1+ temas");
		await expect(panel.locator(".acp-ib-topicrow")).toHaveCount(1);
		await expect(panel.locator(".acp-inbox-note")).toHaveText(
			"Se muestran los temas de los 200 resultados sin ver más antiguos, de 2. Al marcarlos como leídos aparecen los siguientes.",
		);
		// «Marcar todo como leído»: a confirmation in line, then one request.
		await panel.getByRole("button", { name: "Marcar todo como leído" }).click();
		await expect(panel.locator(".acp-ib-readall .acp-ib-batch-text")).toHaveText(
			"Se marcan como leídos el tema con novedades de todos tus proyectos. Las decisiones no cambian.",
		);
		await panel.locator(".acp-ib-readall").getByRole("button", { name: "Cancelar" }).click();
		expect(backend.batchCalls).toEqual([]);
		backend.inboxPage = 200;
		// A project's «Marcar como leído»: that project only.
		await app.escape();
		await activity(page);
		await panel.getByRole("button", { name: "Marcar como leído Plataforma web" }).click();
		await expect(toast(page, "temas marcados como leídos")).toBeVisible();
		expect(backend.batchCalls).toEqual([
			{ path: "/acp/conversations/read", body: { projectId: WEB } },
		]);
		await expect(panel.locator(".acp-inbox-none")).toHaveText("Nada nuevo");
		expect(app.errors).toEqual([]);
	});

	test("«Marcar todo como leído» sends one request with no project; nothing left says so", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		await app.login("alice", landing(app.mobile));
		await activity(page);
		const panel = page.locator(PANEL);
		await panel.getByRole("button", { name: "Marcar todo como leído" }).click();
		const foot = panel.locator(".acp-ib-readall");
		await expect(foot.locator(".acp-ib-batch-text")).toContainText("los 2 temas con novedades");
		await foot.getByRole("button", { name: "Marcar como leído" }).click();
		await expect(toast(page, "temas marcados como leídos")).toBeVisible();
		expect(backend.batchCalls).toEqual([{ path: "/acp/conversations/read", body: {} }]);
		await expect(panel.locator(".acp-inbox-none")).toHaveText("Nada nuevo");
		expect(app.errors).toEqual([]);
	});

	test("silence from Actividad: the toast, the row leaves; 🔕 and bold in the rail; the topic's own line undoes it", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		await app.login("alice", landing(app.mobile));
		await activity(page);
		const panel = page.locator(PANEL);
		const row = panel.locator(".acp-ib-topicrow", { hasText: "Mejoras del backend" });
		await row.getByRole("button", { name: "Más acciones de «Mejoras del backend»" }).click();
		await page.getByRole("menuitem", { name: "Silenciar tema" }).click();
		await expect(toast(page, MUTED)).toBeVisible();
		await expect(row).toHaveCount(0);
		await expect(panel.getByRole("tab", { name: /^Actividad/ })).toHaveText("Actividad · 1 tema");
		await app.escape();
		// The rail: the icon, and still bold — its own news are kept.
		const conv = page.locator(".rail-body .rail-conv", { hasText: "Mejoras del backend" });
		await expect(conv.getByRole("img", { name: "silenciado" })).toBeVisible();
		await expect(conv).toHaveClass(/\bhas-unread\b/);
		// The topic says it under its title, and undoes it there.
		await conv.click();
		const line = page.locator(".ps-topic-muted");
		await expect(line).toBeVisible();
		await expect(line).toContainText("Silenciado · Dejar de silenciar");
		await line.getByRole("button", { name: "Dejar de silenciar" }).click();
		await expect(line).toBeHidden();
		await expect(conv.getByRole("img", { name: "silenciado" })).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("archiving a topic in use: off with its reason when the rail knows; else the 409's dialog, each reason with where to act", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		// @dev runs a message in «Optimización de CI»: the rail knows, so
		// Archivar and Eliminar are off, with the reason in sight (STA-5).
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ci}`);
		await page.locator(".ps-topic-head .pv-menu-btn").click();
		for (const name of [/^Archivar/, /^Eliminar/]) {
			const item = page.getByRole("menuitem", { name });
			await expect(item).toBeDisabled();
			await expect(item).toContainText("Tiene mensajes en cola o en curso.");
		}
		await app.escape();
		// An open task the rail does not read: the server's 409 says it.
		backend.addTask({ id: 77, title: "Cachear la suite", conversationId: CONV_IDS.backend });
		await page.goto(`/#/projects/${WEB}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await page.locator(".ps-topic-head .pv-menu-btn").click();
		await page.getByRole("menuitem", { name: /^Archivar/ }).click();
		await dialog(page).locator(".modal-danger-action").click();
		await expect(dialog(page).locator("h2")).toHaveText("Todavía no se puede archivar");
		await expect(dialog(page).locator(".modal-hint")).toHaveText([
			"«Mejoras del backend» tiene cosas en curso:",
			"Cuando terminen, volvé a intentarlo.",
		]);
		const lines = dialog(page).locator(".dialog-line");
		await expect(lines.locator(".dialog-line-text")).toHaveText(["· tiene una tarea sin terminar"]);
		await expect(lines.locator(".dialog-line-link")).toHaveText(["Ver tarea ›"]);
		await lines.getByRole("button", { name: "Ver tarea ›" }).click();
		await expect(dialog(page)).toHaveCount(0);
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks/77$`));
		expect(backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.archivedAt).toBeNull();
		expect(app.errors).toEqual([]);
	});

	test("«Ordenar conversaciones…»: tabs, one request; what was left stays selected with its reason; delete by typing the count", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", landing(app.mobile));
		await page.getByRole("button", { name: "Más acciones de Conversaciones" }).click();
		await page.getByRole("menuitem", { name: "Ordenar conversaciones…" }).click();
		const box = page.locator(".topic-sort-card");
		await expect(box.getByRole("tab")).toHaveText(["Activas · 3", "Silenciadas", "Archivadas"]);
		const row = (title: string) => box.locator(".topic-sort-row", { hasText: title });
		await expect(row("Optimización de CI")).toContainText("@dev trabajando…");
		await row("Optimización de CI").getByRole("checkbox").check();
		await row("Mejoras del backend").getByRole("checkbox").check();
		await box.getByRole("button", { name: "Archivar 2" }).click();
		const result = box.locator(".topic-sort-result");
		await expect(result.locator(".topic-sort-result-head")).toHaveText(
			"1 archivada. 1 no se tocó:",
		);
		await expect(result.locator(".dialog-line-text")).toHaveText([
			"· Optimización de CI: tiene mensajes en cola o en curso",
		]);
		await expect(result.locator(".dialog-line-link")).toHaveText(["Abrir tema ›"]);
		expect(backend.batchCalls).toEqual([
			{
				path: "/acp/conversations/archive",
				body: { ids: expect.arrayContaining([CONV_IDS.ci, CONV_IDS.backend]) },
			},
		]);
		// Not done: still selected; done: gone from the tab.
		await expect(row("Optimización de CI").getByRole("checkbox")).toBeChecked();
		await expect(row("Mejoras del backend")).toHaveCount(0);
		await expect(box.getByRole("tab", { name: /^Archivadas/ })).toHaveText("Archivadas · 1");

		// Archivadas: «Eliminar definitivamente N…», typing the count.
		await box.getByRole("tab", { name: /^Archivadas/ }).click();
		await row("Mejoras del backend").getByRole("checkbox").check();
		await box.getByRole("button", { name: "Eliminar definitivamente 1…" }).click();
		const confirm = dialog(page).filter({ hasText: "Eliminar 1 tema definitivamente" });
		await confirm.locator(".dialog-require input").fill("1");
		await confirm.locator(".modal-danger-action").click();
		await expect(result.locator(".topic-sort-result-head")).toHaveText("1 eliminada.");
		expect(backend.batchCalls.at(-1)).toEqual({
			path: "/acp/conversations/delete",
			body: { ids: [CONV_IDS.backend] },
		});
		expect(backend.acpConversations.some((c) => c.id === CONV_IDS.backend)).toBe(false);
		expect(app.errors).toEqual([]);
	});

	test("«Ordenar conversaciones…»: «Marcar como leídas» and «Silenciar» are one request each", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		await app.login("alice", `#/projects/${WEB}`);
		await page.getByRole("button", { name: "Más acciones de Conversaciones" }).click();
		await page.getByRole("menuitem", { name: "Ordenar conversaciones…" }).click();
		const box = page.locator(".topic-sort-card");
		// Wide, entering the project opened (and read) a topic: per-topic marks before this.
		const marks = JSON.stringify(backend.readMarks);
		await box.getByText("Seleccionar todas").click();
		await box.getByRole("button", { name: "Marcar como leídas" }).click();
		const head = box.locator(".topic-sort-result-head");
		await expect(head).toHaveText(/^\d+ marcadas? como leídas?\.$/);
		expect(backend.batchCalls).toHaveLength(1);
		expect(backend.batchCalls[0]!.path).toBe("/acp/conversations/read");
		expect((backend.batchCalls[0]!.body.ids as string[]).length).toBe(3);
		expect(JSON.stringify(backend.readMarks), "no per-topic read").toBe(marks);
		await box.getByText("Seleccionar todas").click();
		await box.getByRole("button", { name: "Silenciar" }).click();
		await expect(head).toHaveText("3 silenciadas.");
		expect(backend.batchCalls.at(-1)).toEqual({
			path: "/acp/conversations/mute",
			body: { ids: expect.any(Array), muted: true },
		});
		expect(backend.batchCalls).toHaveLength(2);
		await expect(box.getByRole("tab")).toHaveText(["Activas", "Silenciadas · 3", "Archivadas"]);
		expect(app.errors).toEqual([]);
	});

	test("the tasks to approve and the spent budgets count in the project's pill too", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice");
		await app.openSidebar();
		const row = page.locator(`a.project-row[data-project-id="${WEB}"]`);
		// One task to approve, the epic #30's budget and #32's own (I-15).
		await expect(row.locator(".psig-pill")).toHaveText("3");
		await expect(page.locator("#inbox-btn")).toHaveAttribute(
			"aria-label",
			"Pendientes: 3 decisiones",
		);
	});

	test("200 questions scale (#907 A5): each folded ≤ 96 px, 20 per topic then «Ver N más», < 1500 nodes", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		const long =
			"¿Qué proveedor de autenticación usamos para el login de la app móvil, teniendo en cuenta lo que ya está configurado en el backend y lo que pide el equipo de seguridad?";
		backend.acpQuestions = [];
		for (let n = 0; n < 200; n++) {
			const m = backend.addAcpMessage({
				to_id: n % 2 ? "arq" : "dev",
				body: `@arq pregunta ${n}`,
				project_id: WEB,
				conversation_id: n % 2 ? CONV_IDS.ui : CONV_IDS.backend,
				state: "running",
			});
			backend.acpQuestions.push({
				id: 1000 + n,
				agent: n % 2 ? "arq" : "dev",
				message_id: m.id,
				request: JSON.stringify({
					message: `${n}. ${long}`,
					requestedSchema: {
						type: "object",
						properties: { p: { type: "string", title: "Proveedor", enum: ["GitHub", "Google"] } },
					},
				}),
				state: "open",
				answer: null,
				created_at: at(1300 + n),
				answered_at: null,
				delivered_at: null,
				note: null,
			});
		}
		await app.login("alice", landing(app.mobile));
		await page.locator("#inbox-btn").click();
		const panel = page.locator(PANEL);
		const rows = panel.locator(".acp-ib-item.is-question");
		// Two topics, 20 each, then «Ver 80 más» each.
		await expect(rows).toHaveCount(40);
		await expect(panel.locator(".acp-ib-more-items")).toHaveText(["Ver 80 más", "Ver 80 más"]);
		const tallest = await rows.evaluateAll((els) =>
			Math.max(...els.map((e) => e.getBoundingClientRect().height)),
		);
		expect(tallest, "a folded question").toBeLessThanOrEqual(96);
		const nodes = await panel.evaluate((e) => e.querySelectorAll("*").length);
		console.log(`[A5] ${nodes} nodes, tallest folded question ${tallest} px`);
		expect(nodes, "nodes in Pendientes with 200 questions").toBeLessThan(1500);
		// Opened in place: its form, the focus in it.
		const first = rows.first();
		await first.getByRole("button", { name: /^Responder a @/ }).click();
		await expect(first.getByLabel("GitHub")).toBeFocused();
		// The rest of a topic, in place.
		await panel.locator(".acp-ib-more-items").first().click();
		await expect(rows).toHaveCount(120);
		await expect(panel.locator(".acp-ib-more-items")).toHaveCount(1);
		expect(app.errors).toEqual([]);
	});
});
