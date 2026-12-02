// Pendientes' two tabs (#893 R-A §2): «Requiere tu decisión» (questions,
// interruptions, the tasks waiting for the person's approval) and
// «Actividad» (one row per topic with results not seen yet), both grouped by
// project; a topic's «Marcar como leído» is its read mark, one POST. Since
// R-B the tabs count with /inbox's real totals and the tasks to approve are
// in the header's badge.

import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const PANEL = ".acp-inbox-card";
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
/** Wide, a project opens its most recent topic (and reads it): land on «Optimización de CI», already read. */
const landing = (mobile: boolean) =>
	mobile ? `#/projects/${HZ}` : `#/projects/${HZ}/c/${CONV_IDS.ci}`;

/** A second topic with news: «Mejoras del backend», answered by @dev after «Rediseño». */
function seedNews(backend: MockBackend): void {
	backend.enableConversations();
	backend.addAcpMessage({
		to_id: "dev",
		body: "@dev medí el endpoint de sesiones",
		state: "done",
		result_text: "El endpoint tarda 40 ms en p95.",
		project_id: HZ,
		conversation_id: CONV_IDS.backend,
		finished_at: at(1000),
	});
}

test.describe("Pendientes: two tabs", () => {
	test("what waits first (the tasks to approve too, in the badge); Actividad by project and topic; the tab picked is kept", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		backend.enableTasks();
		await app.login("alice", landing(app.mobile));
		const inbox = page.locator("#inbox-btn");
		// The tasks to approve are in the header's count (R-B), said in words.
		await expect(inbox).toHaveAttribute("aria-label", "Pendientes: 1 tarea por aprobar");
		await expect(inbox.locator(".inbox-count")).toHaveText("1");
		await inbox.click();
		const panel = page.locator(PANEL);
		const decide = panel.getByRole("tab", { name: /^(Requiere tu decisión|Decidir)/ });
		const activity = panel.getByRole("tab", { name: /^Actividad/ });
		await expect(decide).toHaveAttribute("aria-selected", "true");
		await expect(decide).toHaveText(`${app.mobile ? "Decidir" : "Requiere tu decisión"} · 1`);
		await expect(activity).toHaveText("Actividad · 2 temas");
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Educación HZ"]);
		const tasks = panel.locator(".acp-ib-tasks");
		await expect(tasks).toContainText("1 tarea espera tu aprobación");
		await expect(panel.getByRole("tabpanel")).toHaveAttribute(
			"aria-labelledby",
			"acp-inbox-tab-decide",
		);

		// Actividad: one row per topic, the newest first, under its project.
		await activity.click();
		await expect(activity).toHaveAttribute("aria-selected", "true");
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Educación HZ"]);
		const rows = panel.locator(".acp-ib-topicrow");
		await expect(rows.locator(".acp-ib-topictitle")).toHaveText([
			"Mejoras del backend",
			"Rediseño de UI/UX",
		]);
		await expect(rows.first().locator(".acp-ib-topicmeta")).toHaveText(
			/^@dev · 1 resultado · hace \d+ min$/,
		);
		await expect(rows.first().locator(".acp-ib-quote")).toHaveText(
			"«El endpoint tarda 40 ms en p95.»",
		);
		// The arrow keys move between the tabs.
		await activity.focus();
		await page.keyboard.press("ArrowLeft");
		await expect(decide).toBeFocused();
		await expect(decide).toHaveAttribute("aria-selected", "true");
		await page.keyboard.press("ArrowRight");
		await expect(activity).toHaveAttribute("aria-selected", "true");

		// Closed and opened again: the tab picked is kept.
		await app.escape();
		await expect(panel).toBeHidden();
		await inbox.click();
		await expect(activity).toHaveAttribute("aria-selected", "true");
		await expect(rows).toHaveCount(2);

		// «Abrir tablero ›» from the decisions: the project's board.
		await decide.click();
		await tasks.getByRole("button", { name: "Abrir tablero de Educación HZ" }).click();
		await expect(panel).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}/tasks$`));
		expect(app.errors).toEqual([]);
	});

	test("nothing waits: Actividad first", async ({ app, backend, page }) => {
		seedNews(backend);
		await app.login("alice", landing(app.mobile));
		await page.locator("#inbox-btn").click();
		const panel = page.locator(PANEL);
		await expect(panel.getByRole("tab", { name: /^Actividad/ })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(panel.getByRole("tab", { name: /^(Requiere tu decisión|Decidir)/ })).toHaveText(
			app.mobile ? "Decidir" : "Requiere tu decisión",
		);
	});

	test("a topic's «Marcar como leído»: one read mark up to its newest result shown; the row leaves, its title is no longer bold", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		await app.login("alice", landing(app.mobile));
		const conv = page.locator(".rail-body .rail-conv", {
			has: page.locator(".rail-row-title", { hasText: "Rediseño de UI/UX" }),
		});
		await expect(conv).toHaveClass(/\bhas-unread\b/);
		await page.locator("#inbox-btn").click();
		const panel = page.locator(PANEL);
		const row = panel.locator(".acp-ib-topicrow", { hasText: "Rediseño de UI/UX" });
		await row.getByRole("button", { name: "Más acciones de «Rediseño de UI/UX»" }).click();
		const menu = page.locator('[role="menu"].action-menu');
		await expect(menu.getByRole("menuitem")).toHaveText([
			"Marcar como leído",
			"Silenciar tema",
			"Archivar tema…",
		]);
		await menu.getByRole("menuitem", { name: "Marcar como leído" }).click();
		await expect(row).toHaveCount(0);
		await expect(panel.locator(".acp-ib-topicrow")).toHaveCount(1);
		await expect(panel.getByRole("tab", { name: /^Actividad/ })).toHaveText(
			"Actividad · 1 tema",
		);
		expect(backend.readMarks).toEqual({ [CONV_IDS.ui]: [at(900)] });
		await expect(
			page.locator("#toast .toast-item", { hasText: "«Rediseño de UI/UX» marcado como leído" }),
		).toBeVisible();
		await app.escape();
		await expect(conv).not.toHaveClass(/\bhas-unread\b/);
		expect(app.errors).toEqual([]);
	});

	test("the results of an archived project's live topics are not listed (#108, until R-B)", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		// What the kit's acceptance leaves on every deploy: an archived project
		// whose topic is live and has a result nobody saw. /inbox lists it.
		const OLD = "6b1f2c3d-0000-4000-8000-0000000000aa";
		const OLD_CONV = "c0000000-0000-4000-8000-0000000000aa";
		backend.projects.push({
			projectId: OLD,
			ownerUserId: "u-alice",
			name: "Aceptación vieja",
			createdAt: at(-9000),
			archivedAt: at(-100),
		});
		backend.acpConversations.push({
			id: OLD_CONV,
			projectId: OLD,
			title: "Tema de aceptación",
			createdAt: at(-9000),
			archivedAt: null,
			readAt: null,
			recipients: null,
		});
		backend.addAcpMessage({
			to_id: "dev",
			body: "@dev prueba",
			state: "done",
			result_text: "Resultado de aceptación.",
			project_id: OLD,
			conversation_id: OLD_CONV,
			finished_at: at(1100),
		});
		await app.login("alice", landing(app.mobile));
		await page.locator("#inbox-btn").click();
		const panel = page.locator(PANEL);
		const activity = panel.getByRole("tab", { name: /^Actividad/ });
		await expect(activity).toHaveText("Actividad · 2 temas");
		await activity.click();
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Educación HZ"]);
		await expect(panel.locator(".acp-ib-topictitle")).toHaveText([
			"Mejoras del backend",
			"Rediseño de UI/UX",
		]);
		expect(app.errors).toEqual([]);
	});

	test("a page full of an archived project's results: no «Nada nuevo», the note says why a newer one is missing (#108)", async ({
		app,
		backend,
		page,
	}) => {
		// The live results first: enableConversations replaces the topics.
		seedNews(backend);
		const OLD = "6b1f2c3d-0000-4000-8000-0000000000ab";
		const OLD_CONV = "c0000000-0000-4000-8000-0000000000ab";
		backend.projects.push({
			projectId: OLD,
			ownerUserId: "u-alice",
			name: "Aceptación vieja",
			createdAt: at(-9000),
			archivedAt: at(-100),
		});
		backend.acpConversations.push({
			id: OLD_CONV,
			projectId: OLD,
			title: "Tema de aceptación",
			createdAt: at(-9000),
			archivedAt: null,
			readAt: null,
			recipients: null,
		});
		// 200 older than every live result, which fall past /inbox's page.
		for (let i = 0; i < 200; i++)
			backend.addAcpMessage({
				to_id: "dev",
				body: `@dev prueba ${i}`,
				state: "done",
				result_text: `Resultado ${i}.`,
				project_id: OLD,
				conversation_id: OLD_CONV,
				finished_at: at(-8000 + i),
			});
		await app.login("alice", landing(app.mobile));
		await page.locator("#inbox-btn").click();
		const panel = page.locator(PANEL);
		const activity = panel.getByRole("tab", { name: /^Actividad/ });
		await expect(activity).toHaveText("Actividad · 200+");
		await activity.click();
		await expect(panel.locator(".acp-ib-topicrow")).toHaveCount(0);
		await expect(panel.getByText("Nada nuevo")).toHaveCount(0);
		await expect(panel.locator(".acp-inbox-note")).toHaveText(
			"De los 200 resultados sin ver más antiguos, 200 son de proyectos archivados y no se pueden abrir ni marcar como leídos: puede haber resultados más nuevos que no aparecen acá. Buscalos en los temas de cada proyecto.",
		);
		expect(app.errors).toEqual([]);
	});
});
