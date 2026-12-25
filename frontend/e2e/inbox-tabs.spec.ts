// Pendientes' two tabs (#893 R-A §2): «Requiere tu decisión» (questions,
// interruptions, the tasks waiting for the person's approval) and
// «Actividad» (one row per topic with results not seen yet), both grouped by
// project; a topic's «Marcar como leído» is its read mark, one POST. Since
// R-B the tabs count with /inbox's real totals and the tasks to approve are
// in the header's badge.

import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const PANEL = ".acp-inbox-card";
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
/** Wide, a project opens its most recent topic (and reads it): land on «Optimización de CI», already read. */
const landing = (mobile: boolean) =>
	mobile ? `#/projects/${WEB}` : `#/projects/${WEB}/c/${CONV_IDS.ci}`;

/** A second topic with news: «Mejoras del backend», answered by @dev after «Rediseño». */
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
		// The tasks to approve and the spent budgets are decisions (R-B, I-15):
		// one approval, the epic #30's budget and #32's own.
		await expect(inbox).toHaveAttribute("aria-label", "Pendientes: 3 decisiones");
		await expect(inbox.locator(".inbox-count")).toHaveText("3");
		await inbox.click();
		const panel = page.locator(PANEL);
		const decide = panel.getByRole("tab", { name: /^(Requiere tu decisión|Decidir)/ });
		const activity = panel.getByRole("tab", { name: /^Actividad/ });
		await expect(decide).toHaveAttribute("aria-selected", "true");
		await expect(decide).toHaveText(`${app.mobile ? "Decidir" : "Requiere tu decisión"} · 3`);
		await expect(activity).toHaveText("Actividad · 2 temas");
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Plataforma web"]);
		const tasks = panel.locator(".acp-ib-tasks");
		await expect(tasks).toContainText("1 tarea espera tu aprobación");
		// A spent budget: one row per cap, «Ampliar…» and no «Dar por vista».
		const spent = panel.locator(".acp-ib-item.is-budget");
		await expect(spent.locator(".acp-ib-what")).toHaveText([
			"Optimización de CI sin presupuesto: 150 de 150 pedidos.",
			"#32 Dividir la suite e2e en shards usó sus 40 de 40 pedidos.",
		]);
		await expect(spent.first()).toContainText(
			"Los agentes no pueden pedir trabajo ni recibir resultados de CI hasta que amplíes.",
		);
		await expect(spent.first().getByRole("button")).toHaveText(["Ampliar…"]);
		await spent.first().getByRole("button", { name: "Ampliar el presupuesto de #30" }).click();
		const raise = page.getByRole("dialog", {
			name: "Ampliar el presupuesto de «Optimización de CI»",
		});
		await expect(raise).toBeVisible();
		await raise.getByRole("button", { name: "Cancelar" }).click();
		await inbox.click();
		await expect(panel.getByRole("tabpanel")).toHaveAttribute(
			"aria-labelledby",
			"acp-inbox-tab-decide",
		);

		// Actividad: one row per topic, the newest first, under its project.
		await activity.click();
		await expect(activity).toHaveAttribute("aria-selected", "true");
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Plataforma web"]);
		const rows = panel.locator(".acp-ib-topicrow");
		await expect(rows.locator(".acp-ib-topictitle")).toHaveText([
			"Mejoras del backend",
			"Rediseño de UI/UX",
		]);
		await expect(rows.first().locator(".acp-ib-topicmeta")).toHaveText(
			/^@dev · 1 resultado · hace \d+\smin$/,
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
		await tasks.getByRole("button", { name: "Abrir tablero de Plataforma web" }).click();
		await expect(panel).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks$`));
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
		await expect(panel.getByRole("tab", { name: /^Actividad/ })).toHaveText("Actividad · 1 tema");
		expect(backend.readMarks).toEqual({ [CONV_IDS.ui]: [at(900)] });
		await expect(
			page.locator("#toast .toast-item", { hasText: "«Rediseño de UI/UX» marcado como leído" }),
		).toBeVisible();
		await app.escape();
		await expect(conv).not.toHaveClass(/\bhas-unread\b/);
		expect(app.errors).toEqual([]);
	});

	test("an archived project's topics stay out, even one left live: /inbox leaves them out (v36), Pendientes shows what it lists", async ({
		app,
		backend,
		page,
	}) => {
		seedNews(backend);
		// What the kit's acceptance left before v36: an archived project whose
		// topic stayed live, with a result nobody saw. The backend (and the mock)
		// leaves it out of /inbox; the frontend has no filter of its own any more.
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
		await expect(panel.locator(".acp-inbox-proj")).toHaveText(["Plataforma web"]);
		await expect(panel.locator(".acp-ib-topictitle")).toHaveText([
			"Mejoras del backend",
			"Rediseño de UI/UX",
		]);
		expect(app.errors).toEqual([]);
	});
});
