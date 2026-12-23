import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * One meaning of «te esperan» (I-15, ux-e7-especificacion §3.5): the header's
 * badge, Resumen, each project's pill, the rail's Tablero and «Te esperan»
 * say the same number from the same rule. Two projects hold every kind: a
 * question with a task and one without, a task to approve, an interruption
 * with its report finished (to see) and one without (a decision), held
 * results, a spent epic and a task with its own cap spent.
 */
const WEB = PROJECT_IDS.web;
const P2 = "6b1f2c3d-0000-4000-8000-000000000002";
const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

function seed(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableWaits();
	// Held results of the project: only to see.
	backend.enableDeliveries();
	backend.projects.push({
		projectId: P2,
		ownerUserId: "u-alice",
		name: "Segundo",
		createdAt: at(-7000),
	});
	const question = (id: number, messageId: number, text: string) =>
		backend.acpQuestions.push({
			id,
			agent: "arq",
			message_id: messageId,
			request: JSON.stringify({ message: text }),
			state: "open",
			answer: null,
			created_at: at(700),
			answered_at: null,
			delivered_at: null,
			note: null,
		});
	// A question with a task (WEB) and one without (P2).
	backend.addAcpMessage({
		id: 902,
		to_id: "arq",
		body: "@arq registrá la app",
		state: "running",
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		task_id: 24,
	});
	question(70, 902, "¿Qué cuenta uso para el alta?");
	backend.addAcpMessage({
		id: 903,
		to_id: "arq",
		body: "@arq elegí",
		state: "running",
		project_id: P2,
	});
	question(71, 903, "¿Qué proveedor?");
	// An interruption with its report finished (WEB, to see) and one without (P2).
	// 904: the interruption the mock's #32 already names in its activity.
	const cut = backend.addAcpMessage({
		id: 904,
		to_id: "dev",
		body: "@dev partí la suite",
		state: "uncertain",
		project_id: WEB,
		conversation_id: CONV_IDS.ci,
		task_id: 32,
		finished_at: at(360),
	});
	backend.addAcpMessage({
		from_id: "system",
		to_id: "dev",
		body: "Tu ejecución anterior se interrumpió: informá qué quedó hecho.",
		project_id: WEB,
		conversation_id: CONV_IDS.ci,
		recovery_of: cut.id,
		state: "done",
		result_text: "No hice commits.",
		finished_at: at(380),
	});
	backend.addAcpMessage({
		to_id: "arq",
		body: "@arq medí",
		state: "uncertain",
		project_id: P2,
		finished_at: at(400),
	});
}

const pill = (page: Page, pid: string) =>
	page.locator(`a.project-row[data-project-id="${pid}"] .psig-pill`);

test.describe("«te esperan»: one number everywhere (I-15)", () => {
	test("badge = Resumen = the projects' pills; per project, pill = Tablero = «Te esperan»; «Para ver» = Resumen's", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		// The project: the question with a task, the task to approve, the epic's and #32's
		// budgets. P2: its question and its interruption. To see: WEB's three held
		// results and the interruption with its report.
		const want = { [WEB]: 4, [P2]: 2 };
		const total = want[WEB] + want[P2];
		const toSee = 4;
		await app.login("alice", "#/overview");
		const badge = page.locator("#inbox-btn");
		await expect(badge.locator(".inbox-count")).toHaveText(String(total));
		await expect(badge).toHaveAttribute(
			"aria-label",
			`Pendientes: ${total} decisiones y ${toSee} para ver`,
		);
		// Resumen: the decisions, and apart what is only to see.
		await expect(page.locator(".ov-waits-text")).toHaveText(
			`${total} decisiones te esperan en 2 proyectos · ${toSee} para ver`,
		);
		await expect(page.locator(".ov-waits .psig-pill")).toHaveText(String(total));
		// The projects' pills add up to the badge.
		await app.login("alice");
		await app.openSidebar();
		await expect(pill(page, WEB)).toHaveText(String(want[WEB]));
		await expect(pill(page, P2)).toHaveText(String(want[P2]));

		// Per project: the rail's Tablero and «Te esperan» say the pill's number.
		for (const pid of [WEB, P2]) {
			await app.login("alice", `#/projects/${pid}/tasks`);
			const n = String(want[pid]);
			await expect(page.locator(".rail-body .rail-board-row .rail-page-pill")).toHaveText(n);
			await expect(page.locator(".tb-wait-head .psig-pill")).toHaveText(n);
		}
		// P2 has no tasks: both of its decisions are outside the board.
		await expect(page.locator(".tb-wait-out")).toHaveText(
			"2 fuera del tablero · Abrir Pendientes ›",
		);

		// Pendientes: the tab counts the decisions, «Para ver» = Resumen's.
		await badge.click();
		const panel = page.locator(".acp-inbox-card");
		await expect(panel.getByRole("tab", { name: /^(Requiere tu decisión|Decidir)/ })).toHaveText(
			`${app.mobile ? "Decidir" : "Requiere tu decisión"} · ${total}`,
		);
		await expect(panel.getByRole("heading", { name: `Para ver · ${toSee}` })).toBeVisible();
		// What is only to see never says «decisión».
		const see = panel.locator(".acp-ib-item.is-held");
		await expect(see).toHaveCount(3);
		for (const row of await see.all()) await expect(row).not.toContainText(/decisi/);
		expect(app.errors).toEqual([]);
	});
});
