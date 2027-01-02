import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
	CONV_IDS,
	MANAGER_IDS,
	PROJECT_IDS,
	PROJECT_SESSION_IDS,
	SESSION_IDS,
	USERS,
} from "./mockBackend.js";

/**
 * Accessibility sweep (UX audit A1–A4): axe-core over the main views, in
 * every project (both shells, desktop and phone). The bar is "no critical
 * or serious violation" — the WCAG A/AA rules a screen-reader or keyboard
 * user actually trips on. A new violation fails here with its rule and the
 * element, instead of waiting for the next manual audit.
 */

const AXE = readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");

interface Violation {
	id: string;
	impact: string | null;
	nodes: string[];
}

async function violations(page: Page, include?: string[]): Promise<Violation[]> {
	await page.evaluate(AXE);
	return page.evaluate(async (inc) => {
		// biome-ignore lint/suspicious/noExplicitAny: axe is injected as a page global.
		const res = await (window as any).axe.run(inc ? { include: inc.map((x) => [x]) } : document, {
			runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"],
		});
		// biome-ignore lint/suspicious/noExplicitAny: axe's result shape.
		return res.violations.map((v: any) => ({
			id: v.id,
			impact: v.impact,
			// biome-ignore lint/suspicious/noExplicitAny: axe's result shape.
			nodes: v.nodes.map((n: any) => n.target.join(" ")),
		}));
	}, include);
}

async function expectClean(page: Page, view: string, include?: string[]): Promise<void> {
	const bad = (await violations(page, include)).filter(
		(v) => v.impact === "critical" || v.impact === "serious",
	);
	expect(bad, `axe on ${view}`).toEqual([]);
}

test.describe("accessibility — axe on the main views", () => {
	test("the Manager's T: the turn's activity open, a project open, and «Decisión tuya» (8C.1)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager();
		backend.enableJoint({ awaiting: true });
		const draft = backend.enableDraftOn();
		await app.login("alice", `#/manager/c/${MANAGER_IDS.encargos}`);
		await page.locator(".mgr-act-row").click();
		await page.locator(".mgr-act-item button.mgr-act-head").first().click();
		await expect(page.locator(`[data-draft="${draft}"] .mgr-decision-box`)).toBeVisible();
		await expectClean(page, "T with its activity", [".ps-topic .acp-chat-thread"]);
	});

	test("session views: Terminal, Files, Git", async ({ app, page }) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await expect(page.locator("#terminal-tabs .tab-chip-btn")).toHaveCount(2);
		await expectClean(page, "terminal");
		for (const view of ["files", "git"]) {
			await page.goto(`/#/sessions/${SESSION_IDS.running}/${view}`);
			await expect(page.locator(`#${view}-view`)).toBeVisible();
			await expectClean(page, view);
		}
	});

	test("Files' editor and its conflict panel (#895)", async ({ app, backend, page }) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.running}/files/README.md`);
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await page.locator("#files-preview .cm-content").click();
		await page.keyboard.type("x");
		await expectClean(page, "files editor");
		(backend.fs.entries["README.md"] as { content: string }).content = "changed\n";
		await page.keyboard.press("ControlOrMeta+s");
		await expect(page.locator("#files-preview .files-edit-panel")).toBeVisible();
		await expectClean(page, "files editor conflict");
	});

	test("Files' «Mover a…» folder picker (#895 fase 2)", async ({ app, page }) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.running}/files`);
		await page.locator('#files-tree .files-row[data-path="README.md"] + .files-row-more').click();
		await page
			.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Mover a…" })
			.click();
		await expect(page.locator('.files-move-row[data-path="src"]')).toBeVisible();
		await expectClean(page, "move picker");
		await page.keyboard.press("Escape");
		// The tree in selection mode: aria-multiselectable, marked rows, the bar.
		await page.getByRole("button", { name: "Más acciones de Files" }).click();
		await page
			.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Seleccionar" })
			.click();
		await page.locator('#files-tree .files-row[data-path="README.md"]').click();
		await expect(page.locator("#files-selbar")).toContainText("1 seleccionado");
		await expectClean(page, "files selection mode");
	});

	test("the project's rail and a topic with news", async ({ app, backend, page }) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await expect(page.locator(".rail-body .rail-agent")).toHaveCount(2);
		await expectClean(page, "project rail");
		// In the same document, as the app navigates: WebKit's page.goto to a
		// URL that only changes the hash reloads the page, and by then the
		// topic the wide rail opened has its one news marked as seen — the
		// divider is (rightly) gone.
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-divider")).toBeVisible();
		await expectClean(page, "topic");
		// The @ list open: the field stays a textbox (no aria-expanded, which
		// axe's aria-allowed-attr refuses on one — A11Y-13, DEC-27).
		const input = page.locator("#project-view .ps-topic .acp-chat-input");
		await input.click();
		await input.pressSequentially("@");
		await expect(page.locator("#project-view .acp-mention-menu")).toBeVisible();
		await expectClean(page, "topic with the @ list open");
	});

	test("a topic with a folded message between agents: its card, verb and references (#418)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			body: "Le pido a @arq que revise el arreglo.\n\nEstá en el PR #1083.\n\nPara @owner: se publica hoy con tu OK.\n\nY en #1155, #1067, #20, #21 y #22.",
			result_text: "Está bien.\n\nNo toca el router.",
			state: "done",
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
		});
		// A first-level delegation: its answer is «para vos» (#418 b).
		const root = backend.addAcpMessage({
			to_id: "arq",
			body: "@arq pedile a @dev que mire los menús",
			result_text: "Hecho.",
			state: "done",
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
		});
		backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			depth: 1,
			root_id: root.id,
			body: "Le pido a @dev que mire los menús.\n\nEl owner lo pidió.",
			result_text: "Lo arreglo hoy.\n\nQueda en un PR.",
			state: "done",
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
		});
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#project-view .acp-for-owner")).toBeVisible();
		await expect(page.locator("#project-view .acp-nested.acp-for-you")).toBeVisible();
		// «Para vos» (#419): accent on the bubble and on the paragraph's accent fill,
		// both under axe's color-contrast below.
		await expect(page.locator("#project-view .acp-result .acp-for-you-tag")).toBeVisible();
		await expect(page.locator("#project-view .acp-for-owner .acp-for-you-tag")).toBeVisible();
		const card = page.locator("#project-view .acp-between").first();
		await expect(card.locator(".acp-refs")).toBeVisible();
		await card.scrollIntoViewIfNeeded();
		// color-contrast included: --c-text-2 over the thread's --c-bg (no fill).
		await expectClean(page, "topic with a folded message between agents", [
			"#project-view .acp-between",
			"#project-view .acp-result .acp-for-you",
		]);
	});

	test("the task board: its list or Kanban, and «Te esperan»", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks`);
		await expect(page.locator(".tb-card")).toHaveCount(app.mobile ? 10 : 8);
		await expect(page.locator(".tb-wait")).toBeVisible();
		await expectClean(page, "task board");
		// The lanes' Terminado unfolded, and a lane folded (#237).
		if (!app.mobile) {
			for (const b of await page.locator(".tb-done-btn").all()) await b.click();
			await expect(page.locator(".tb-card")).toHaveCount(10);
			await page.getByRole("button", { name: "Contraer Login con OAuth" }).click();
			await expectClean(page, "task board, lanes folded and unfolded");
		}
	});

	test("the board's Árbol view, unfolded and searched, with its filters open (#1022)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTaskTree();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks`);
		await expect(page.locator(".tb-card").first()).toBeVisible();
		await page.getByRole("button", { name: "Árbol", exact: true }).click();
		for (const id of [20, 60, 61])
			await page.locator(`.tb-trow[data-task="${id}"] .tb-chev`).click();
		await expect(page.locator('.tb-trow[data-task="62"]')).toBeVisible();
		await expectClean(page, "task tree");
		await page.getByRole("button", { name: "Filtros" }).click();
		await page.getByRole("searchbox", { name: "Buscar por título o #id" }).fill("reintentar");
		await expect(page.locator(".tb-trow mark")).toHaveText("Reintentar");
		await expectClean(page, "task tree searched, filters open");
	});

	test("a task's and a goal's detail, and a topic with its chips", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableTaskDetails();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/21`);
		await expect(page.locator(".tb-history li")).toHaveCount(5);
		await expectClean(page, "task detail");
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${PROJECT_IDS.web}/tasks/30`);
		// Two open; the done one folded (#1022 §6.4).
		await expect(page.locator(".tb-child")).toHaveCount(2);
		await expectClean(page, "goal detail");
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`);
		await expect(page.locator(".acp-task-chip")).toBeVisible();
		await expectClean(page, "topic with a task chip and its goal");
	});

	test("the board's menus and dialogs, and a conflict", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableTaskDetails();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tasks/21`);
		await expect(page.locator(".tb-history li")).toHaveCount(5);
		await page.getByRole("button", { name: "Acciones de la tarea" }).click();
		await expectClean(page, "task menu", [".action-menu"]);
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Reasignar" }).click();
		await expectClean(page, "reassign", [".tb-dialog"]);
		await page.keyboard.press("Escape");
		await page.locator(".tb-fields").getByRole("button", { name: "Ampliar" }).click();
		await page.getByRole("radio", { name: "+20 (+50 %)" }).check();
		await expectClean(page, "budget", [".tb-dialog"]);
		await page.getByRole("radio", { name: "Otro…" }).check();
		await page.getByRole("textbox", { name: "Cuántos pedidos sumar" }).fill("0");
		await expectClean(page, "budget, another number out of range", [".tb-dialog"]);
		await page.keyboard.press("Escape");
		backend.beforeTaskWrite.set(21, () => {
			backend.acpTasks.find((t) => t.id === 21)!.version++;
		});
		await page
			.getByRole("group", { name: "Prioridad" })
			.getByRole("button", { name: "Baja" })
			.click();
		await expect(page.locator(".tb-conflict")).toBeVisible();
		await expectClean(page, "conflict", [".tb-detail"]);
	});

	test("Resumen, with the server's state (admin)", async ({ app, page }) => {
		USERS.alice!.isAdmin = true;
		try {
			await app.login("alice");
			if (app.mobile) await page.locator("#session-list a.overview-row").click();
			await expect(page.locator(".ov-group").first()).toBeVisible();
			await expect(page.locator(".ov-facts")).toBeVisible();
			await expectClean(page, "Resumen");
		} finally {
			USERS.alice!.isAdmin = false;
		}
	});

	test("Métricas, with a model's detail open", async ({ app, page }) => {
		await app.login("alice", "#/metrics?period=7d");
		await page.locator(".mx-models-btn").first().click();
		await expect(page.locator(".mx-models")).toBeVisible();
		await expectClean(page, "Métricas");
	});

	test("sidebar tree and a project page", async ({ app, backend, page }) => {
		backend.enableProjects();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await expect(page.locator(".rail-project-name")).toBeVisible();
		await expectClean(page, "project page");
		// The tree: the sidebar of a session (a wide project page puts its rail there).
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		await expect(app.sessionRow("scratch")).toBeVisible();
		await expect(page.locator("a.project-row[data-project-id]")).toBeVisible();
		await expectClean(page, "sidebar");
	});

	test("the new-agent dialog with its field errors", async ({ app, backend, page }) => {
		backend.enableAcp();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		// The rail's Equipo "+".
		await page
			.locator(".rail-body")
			.getByRole("button", { name: "Sesión nueva con agente" })
			.click();
		await page.fill("#new-session-acp-agent", "Dev_1");
		await page.locator("#new-session-input").fill("");
		await page.click("#new-session-submit");
		await expect(page.locator("#new-session-acp-agent-error")).not.toHaveText("");
		// The dialog only (the page behind has its own sweep).
		await expectClean(page, "new agent dialog", ["#new-session-modal .modal-card"]);
	});

	test("sidebar with agents: free, working, waiting for you, login", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableAcp();
		const set = (name: string, p: Record<string, unknown>) =>
			Object.assign(backend.acpAgents.find((a) => a.name === name)!, p);
		set("arq", { runnerSeenAt: "2026-10-31T10:29:58Z" });
		set("dev", { runnerSeenAt: "2026-10-31T10:29:58Z", running: [12] });
		set("solo", { runnerSeenAt: "2026-10-31T10:29:58Z", waitingInput: true });
		backend.acpAgents.push({
			...backend.acpAgents[0]!,
			name: "dis",
			sessionId: PROJECT_SESSION_IDS.designer,
			authRequired: true,
		});
		await app.login("alice");
		await app.openSidebar();
		await expect(app.sessionRow("scratch").locator(".session-agent-status")).toHaveText(
			"te espera",
		);
		await expectClean(page, "sidebar with agents", ["#session-list"]);
	});
	test("the agent's settings dialog, a refused model flagged", async ({ app, backend, page }) => {
		backend.enableAcp();
		const solo = backend.acpAgents.find((a) => a.name === "solo")!;
		solo.projectId = PROJECT_IDS.web;
		solo.model = "claude-opus-5-5";
		solo.modelApplied = { requested: "claude-opus-5-5", current: null, error: "no disponible" };
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.scratch}`);
		await app.openAgentSettings();
		await expect(page.locator(".acp-settings-dialog .acp-model-select")).toBeVisible();
		await expectClean(page, "agent settings", [".acp-settings-dialog .modal-card"]);
	});
	test("the agent's settings: Instrucciones, Skills and an install's review (#938)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableAcp();
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.architect}`);
		await app.openAgentSettings();
		const card = ".acp-settings-dialog .modal-card";
		await page.getByRole("tab", { name: "Instrucciones" }).click();
		await expect(page.locator(`${card} .markdown h1`)).toBeVisible();
		await expectClean(page, "agent instructions", [card]);
		await page.getByRole("tab", { name: "Skills" }).click();
		await expect(page.locator(`${card} .skill-row`).first()).toBeVisible();
		await expectClean(page, "agent skills", [card]);
		await page.getByRole("button", { name: "Instalar skill…" }).click();
		await page.locator("#skill-repo").fill("https://github.com/acme/skills");
		await page.locator("#skill-commit").fill("c82f95bc0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a");
		await page.locator("#skill-path").fill("skills/story");
		await page.getByRole("button", { name: "Revisar" }).click();
		await expect(page.locator(`${card} .skill-review-title`)).toBeVisible();
		await expectClean(page, "skill review", [card]);
	});

	test("a message that waits: its rows, menu and editing dialog", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.addAcpMessage({
			to_id: "dev",
			body: "cancelado",
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.ui,
			state: "failed",
			cancelled_at: "2026-10-31T10:28:00Z",
		});
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.ui}`);
		const more = page.getByRole("button", { name: "Acciones del mensaje pendiente" });
		await expect(page.locator(".acp-use-text")).toBeVisible();
		await expectClean(page, "topic with a cancelled and a pending message");
		// By keyboard: the ⋯, the menu, the dialog.
		await more.focus();
		await page.keyboard.press("Enter");
		await expectClean(page, "pending message menu", [".action-menu"]);
		await expect(page.getByRole("menuitem", { name: "Editar el mensaje" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByLabel("Texto del mensaje")).toBeFocused();
		await expectClean(page, "editing dialog", [".acp-edit .modal-card"]);
		await page.keyboard.press("Escape");
		await expect(more).toBeFocused();
	});

	test("the Archive's threads, every kind of row, on the whole page (no exclusions)", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableAcp();
		const web = PROJECT_IDS.web;
		// @solo's direct messages are listed in the Archive of the project it is in.
		backend.acpAgents.find((a) => a.name === "solo")!.projectId = web;
		// The previous Project Chat: a post to two agents, a consult and its delivered
		// reply, a reply whose consult is elsewhere, work with activity, a question,
		// a queued message.
		backend.addAcpMessage({
			to_id: "arq",
			body: "@arq @dev ¿cómo encaramos el login?",
			client_id: "p1",
			project_id: web,
			state: "done",
			result_text: "Propongo **OAuth**.",
		});
		backend.addAcpMessage({
			to_id: "dev",
			body: "@arq @dev ¿cómo encaramos el login?",
			client_id: "p1",
			project_id: web,
			state: "done",
			result_text: "Falta el callback.",
		});
		const consult = backend.addAcpMessage({
			from_id: "arq",
			to_id: "dev",
			body: "¿El callback está?",
			project_id: web,
			depth: 1,
			state: "done",
			result_text: "Todavía no.",
		});
		backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			kind: "reply",
			reply_to: consult.id,
			body: "Todavía no.",
			project_id: web,
			depth: 1,
			state: "done",
			result_text: "Anotado.",
		});
		backend.addAcpMessage({
			from_id: "dev",
			to_id: "arq",
			kind: "reply",
			reply_to: 999,
			body: "El refresh sigue rojo.",
			project_id: web,
			depth: 1,
			state: "done",
			result_text: "Lo miro.",
		});
		const running = backend.addAcpMessage({
			to_id: "dev",
			body: "@dev implementá el callback",
			project_id: web,
			state: "running",
		});
		backend.acpActivity = {
			dev: [
				{
					seq: 1,
					at: "2026-10-31T10:29:00Z",
					messageId: running.id,
					kind: "tool",
					toolCallId: "t1",
					title: "Read",
					detail: "auth/session.ts",
					status: "completed",
				},
			],
		};
		const asking = backend.addAcpMessage({
			to_id: "arq",
			body: "@arq elegí el proveedor",
			project_id: web,
			state: "running",
		});
		backend.acpQuestions = [
			{
				id: 1,
				agent: "arq",
				message_id: asking.id,
				request: JSON.stringify({
					message: "¿Qué proveedor?",
					requestedSchema: {
						type: "object",
						properties: { p: { type: "string", title: "Proveedor", enum: ["GitHub", "Google"] } },
						required: ["p"],
					},
				}),
				state: "open",
				answer: null,
				created_at: "2026-10-31T10:29:30Z",
				answered_at: null,
				delivered_at: null,
				note: null,
			},
		];
		backend.addAcpMessage({ to_id: "dev", body: "@dev después los tests", project_id: web });
		// A direct chat: done, uncertain (with its note), failed, queued.
		backend.addAcpMessage({
			to_id: "solo",
			body: "Interrumpido",
			state: "uncertain",
			note: "El runner se reinició.",
		});
		backend.addAcpMessage({
			to_id: "solo",
			body: "Falló",
			state: "failed",
			note: "Error del adaptador.",
		});
		backend.addAcpMessage({ to_id: "solo", body: "En cola" });
		await app.login("alice", `#/projects/${web}/archive/project`);
		await expect(page.locator("#project-view .acp-question-open")).toBeVisible();
		await expectClean(page, "Archive: previous Project Chat");
		await page.goto(`/#/projects/${web}/archive/@solo`);
		await expect(page.locator("#project-view .acp-msg", { hasText: "Interrumpido" })).toBeVisible();
		await expectClean(page, "Archive: an agent's direct messages");
	});
});
