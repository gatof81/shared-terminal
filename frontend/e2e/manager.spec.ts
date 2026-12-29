// The Manager (Etapa 8B, PR 8: task #1086): its row first in the sidebar and
// the phone's list, its conversations beside the thread (wide) or as a
// stack (phone), the composer without «Para:», the provenance of its
// answers and its states — against the mock's Manager (`enableManager()`).
// Case ids: docs/design/etapa-8/plan-pruebas-8b.md (F1, F2, F4, F7–F9, I-xx).

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

const SHOTS = process.env.ACP_SHOTS;
const ROW = "#session-list a.manager-row";
const THREAD = ".ps-topic .acp-thread";

/** The Manager's page on screen, as each layout reaches it. */
async function openManager(page: Page): Promise<void> {
	await page.locator(ROW).click();
	await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
}

/** One of its conversations, from its list. */
async function openConversation(page: Page, title: string): Promise<void> {
	await page.locator(".rail-convs a.rail-conv", { hasText: title }).click();
	await expect(page.locator(".ps-topic-title")).toHaveText(title);
}

test.describe("Manager", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("F1 · I-01 · I-11 · its row comes first; the space and its session are in no list", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		const rows = page.locator("#session-list > a.project-row");
		await expect(rows.first().locator(".project-row-name")).toHaveText("Manager");
		await expect(rows.nth(1)).toHaveText("Resumen");
		// On the phone's home: its word and the time of its last activity — never its last line.
		const sub = page.locator(`${ROW} .manager-row-sub`);
		if (app.mobile) {
			await expect(sub).toHaveText("disponible · 10:21");
			// The line starts where the name does.
			const name = await rows.first().locator(".project-row-name").boundingBox();
			const line = await sub.boundingBox();
			expect(Math.abs((line?.x ?? 0) - (name?.x ?? 99))).toBeLessThan(1);
		} else await expect(sub).toBeHidden();
		// «Cómo prefiero…» has an answer not seen: the bold is its one signal,
		// heavier than «Resumen»'s name (STA-11; the weight, since the e2e
		// fonts draw 600 and 700 with the same face).
		await expect(rows.first()).toHaveClass(/\bpsig-news\b/);
		await expect(rows.first().locator(".project-row-name")).toHaveCSS("font-weight", "700");
		await expect(rows.nth(1).locator(".project-row-name")).toHaveCSS("font-weight", "600");
		// Proyectos lists the projects only: not its space (nor the archived one).
		await expect(page.locator(".sgroup-projects a.project-row")).toHaveText(["Plataforma web"]);
		// Its session is under no section: not Agentes sin proyecto, not Sesiones.
		await expect(
			page.locator(`.session-item[data-session-id="${MANAGER_IDS.session}"]`),
		).toHaveCount(0);
		await expect(page.locator(".sgroup-agents .session-agent-name")).not.toContainText([
			"@manager",
		]);
	});

	test("F1 · without a Manager there is no row, and its address leads home", async ({
		app,
		backend,
		page,
	}) => {
		backend.manager = false;
		backend.acpAgents = backend.acpAgents.filter((a) => a.profile !== "manager");
		await app.login("alice", "#/manager");
		await expect(page).not.toHaveURL(/#\/manager/);
		await app.openSidebar();
		await expect(page.locator(ROW)).toHaveCount(0);
	});

	test("F2 · F8 · F9 · its conversations and a thread with your message and its answer only", async ({
		app,
		page,
	}, info) => {
		await app.login("alice");
		await app.openSidebar();
		await openManager(page);
		const list = page.locator(".rail-convs a.rail-conv .rail-row-title");
		await expect(list).toHaveText(["Cómo prefiero los resúmenes", "Qué cambió en Plataforma web"]);
		// No selector, project pages, Equipo, Trabajos nor Archivo of agents
		// (ux-manager §2): its strip has its own five pages only (8B.1-b §2).
		await expect(page.locator(".rail-project")).toBeHidden();
		await expect(page.locator(".rail-pages a.rail-page:visible")).toHaveText([
			"Perfil",
			"Memoria",
			"Avisos",
			"Acceso",
			"Técnico",
		]);
		await expect(page.locator(".rail-section-team")).toBeHidden();
		await expect(page.locator(".rail-archive-row")).toBeHidden();
		if (app.mobile) {
			// The phone: the list is the screen; nothing opens by itself.
			await expect(page.locator(".rail-foot-new")).toBeVisible();
			await expect(page.locator(".ps-topic")).toBeHidden();
		}
		await openConversation(page, "Qué cambió en Plataforma web");
		await expect(page).toHaveURL(new RegExp(`#/manager/c/${MANAGER_IDS.changes}$`));
		await expect(page.locator(".ps-topic-sub")).toHaveText("Manager · disponible");
		// F8: your message and the answer — no «Para:», no recipients, no tools.
		const thread = page.locator(THREAD);
		await expect(thread.locator(".acp-post .acp-msg-who")).toHaveText("Vos → Manager");
		await expect(thread.locator(".acp-result .acp-agent-id")).toHaveText("MManager");
		// Everything here is for you: no «Para vos» on its answers.
		await expect(thread).not.toContainText("Para vos");
		await expect(page.locator(".acp-to-row")).toBeHidden();
		await expect(page.locator(".acp-pick-btn")).toBeHidden();
		await expect(page.locator(".ps-topic textarea")).toHaveAttribute(
			"placeholder",
			"Escribile a Manager…",
		);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-thread.png` });
	});

	test("#1241 · a conversation's ⋯: no «Silenciar», archiving names «Ver archivadas»", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		await openManager(page);
		const title = "Qué cambió en Plataforma web";
		await page.getByRole("button", { name: `Más acciones de «${title}»` }).click();
		// No Actividad in the Manager, so nothing to silence (ux-manager §11.1).
		await expect(page.locator(".action-menu .actions-menu-item-title")).toContainText([
			"Renombrar…",
			"Archivar…",
			"Eliminar…",
		]);
		await expect(page.getByRole("menuitem", { name: /silenciar/i })).toHaveCount(0);
		const archive = page.getByRole("menuitem", { name: /^Archivar/ });
		await expect(archive).toContainText("su historial sigue legible en «Ver archivadas».");
		await archive.click();
		const dialog = page.getByRole("alertdialog", { name: `Archivar «${title}»` });
		await expect(dialog).toContainText("legible en «Ver archivadas», en la lista de Manager.");
		await expect(dialog).not.toContainText("Archivo,");
		await dialog.getByRole("button", { name: "Cancelar" }).click();
		await expect(dialog).toBeHidden();
	});
});

test.describe("Manager · procedencia", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("F4 · what needs care is marked; the rest unfolds with its sources", async ({
		app,
		page,
	}, info) => {
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		const answer = page.locator(`${THREAD} .acp-result .mgr-answer`);
		await expect(answer).toBeVisible();
		// The marks, in the order of the lines; what was checked, said by you or
		// declared shows none. A [hecho] with no reference reads «sin confirmar».
		await expect(answer.locator(".mgr-mark")).toHaveText([
			"no coincide",
			"dato del 12-12",
			"sin confirmar",
			"inferencia",
			"sin confirmar",
			"opinión",
		]);
		const lines = answer.locator("li.mgr-line");
		await expect(lines).toHaveCount(10);
		// The label is gone from the text: a literal prefix, never shown as typed.
		await expect(answer).not.toContainText("[hecho]");
		await expect(answer).not.toContainText("[declarado");
		await expect(lines.first()).toHaveText(/^Se mergeó el PR #41/);
		// Closed by default: no provenance at the end of the lines.
		await expect(answer.locator(".mgr-prov").first()).toBeHidden();
		const btn = answer.getByRole("button", { name: "Procedencia y fuentes ▾" });
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		await expect(answer.locator(".mgr-prov-count")).toHaveText("4 fuentes");
		if (SHOTS)
			await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-prov-closed.png` });
		await btn.click();
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await expect(lines.nth(2).locator(".mgr-prov")).toHaveText(" — según @arq");
		await expect(lines.first().locator(".mgr-prov")).toHaveText(" — comprobado en el tablero");
		// Its opinion says whose it is; its #43 is no source (8B.1-a, ux-8b1a-detalle §4.2).
		await expect(lines.last().locator(".mgr-prov")).toHaveText(
			" — opinión de Manager, no un dato registrado",
		);
		await expect(answer.locator(".mgr-prov-sources")).toHaveText(
			"Fuentes: PR #41 · #43 · @arq · #45",
		);
		if (SHOTS)
			await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-prov-open.png` });
	});
});

test.describe("Manager · ancho intermedio", () => {
	test("769–1099 px: its list takes the sidebar's place, as a project's rail", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "a wide layout");
		backend.enableManager();
		await page.setViewportSize({ width: 960, height: 800 });
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator("#sidebar #project-rail .rail-convs")).toBeVisible();
		await expect(page.locator("#session-list")).toBeHidden();
		await page.setViewportSize({ width: 1280, height: 800 });
		await expect(page.locator(".ps-rail-slot #project-rail .rail-convs")).toBeVisible();
		await expect(page.locator("#session-list")).toBeVisible();
	});
});

test.describe("Manager · lugares", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("I-15 · the space's project address is the Manager's", async ({ app, page }) => {
		await app.login("alice", `#/projects/${MANAGER_IDS.space}/c/${MANAGER_IDS.prefs}`);
		await expect(page).toHaveURL(new RegExp(`#/manager/c/${MANAGER_IDS.prefs}$`));
		await expect(page.locator(".ps-topic-title")).toHaveText("Cómo prefiero los resúmenes");
	});

	test("I-03 · Resumen has no card for it and does not list it among the loose agents", async ({
		app,
		page,
	}) => {
		await app.login("alice", "#/overview");
		await expect(page.locator(".ov-page")).toBeVisible();
		await expect(page.locator(".ov-group-title")).toHaveText([
			"Plataforma web",
			"Agentes sin proyecto",
		]);
		await expect(page.locator(".ov-page .ov-name")).not.toContainText(["@manager"]);
		await expect(page.locator(".ov-page")).not.toContainText("Espacio personal");
	});

	test("I-05 · I-16 · search: no «Proyecto:» option, its topics named «Manager»", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".ps-topic-title")).toHaveText("Qué cambió en Plataforma web");
		await page.locator("#search-btn").click();
		const dialog = page.getByRole("dialog", { name: "Buscar" });
		// (On a phone it is behind «Filtros»: its value and options say the same.)
		const projectSel = dialog.locator("select.search-project");
		// From its page the filter stays on «Todos»: the space is no option.
		await expect(projectSel).toHaveValue("");
		await expect(projectSel.locator("option")).not.toContainText(["Manager", "Espacio personal"]);
		await dialog.getByRole("combobox", { name: "Buscar" }).fill("prefiero");
		const row = dialog.locator(".search-row.is-topics", { hasText: "Cómo prefiero los resúmenes" });
		await expect(row.locator(".sr-meta")).toContainText("Manager");
		await row.click();
		await expect(page).toHaveURL(new RegExp(`#/manager/c/${MANAGER_IDS.prefs}$`));
	});

	test("F9 · going between conversations keeps each place; on a phone ‹ goes back to the list", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		await openManager(page);
		await openConversation(page, "Cómo prefiero los resúmenes");
		if (app.mobile) {
			await page.locator(".ps-back").click();
			await expect(page).toHaveURL(/#\/manager$/);
			await expect(page.locator(".rail-convs")).toBeVisible();
			// ‹ from the list: the phone's home, its row first.
			await page.locator("#header-project .rail-back").click();
			await expect(page.locator(ROW)).toBeVisible();
			return;
		}
		await openConversation(page, "Qué cambió en Plataforma web");
		await openConversation(page, "Cómo prefiero los resúmenes");
		await page.goBack();
		await expect(page.locator(".ps-topic-title")).toHaveText("Qué cambió en Plataforma web");
		// The Manager's row marks where you are; the sidebar stays beside it.
		await expect(page.locator(ROW)).toHaveAttribute("aria-current", "page");
	});
});

test.describe("Manager · estados", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("F7 · without an account: «esperando login», the message waits, writing stays open", async ({
		app,
		backend,
		page,
	}, info) => {
		const m = backend.acpAgents.find((a) => a.profile === "manager")!;
		m.authRequired = true;
		m.loginMethods = [{ id: "claude-login", name: "Claude", description: "Cuenta de Claude" }];
		// A message already waiting: its row says why, in the same word.
		const waiting = backend.addAcpMessage({
			to_id: "manager",
			body: "¿Qué quedó trabado?",
			project_id: MANAGER_IDS.space,
			conversation_id: MANAGER_IDS.prefs,
		});
		backend.queueWait("manager", waiting.id, { reason: "login-needed" });
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(
			page.locator(`${THREAD} .acp-post`, { hasText: "¿Qué quedó trabado?" }).locator(".acp-rs"),
		).toContainText("esperando login");
		await expect(page.locator(".ps-topic-sub")).toHaveText("Manager · esperando login");
		const note = page.locator(".mgr-note-login");
		await expect(note).toContainText(
			"Manager no puede responder hasta que conectes su cuenta. Tu mensaje queda en cola y se responde solo al conectarla.",
		);
		await expect(note.getByRole("button", { name: "Conectar cuenta · Claude" })).toBeVisible();
		const box = page.locator(".ps-topic textarea");
		await expect(box).toBeEnabled();
		await box.fill("¿Cómo va Plataforma web?");
		await page.locator(".ps-topic .acp-chat-send").click();
		await expect
			.poll(() => backend.acpMessages.filter((x) => x.body === "¿Cómo va Plataforma web?").length)
			.toBe(1);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-login.png` });
	});

	test("F7 · stopped: «detenido», and it can be put back in motion from there", async ({
		app,
		backend,
		page,
	}) => {
		backend.session(MANAGER_IDS.session)!.status = "stopped";
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(page.locator(".ps-topic-sub")).toHaveText("Manager · detenido");
		// A message waiting for it says the same, by its name — never «@manager».
		const waiting = backend.addAcpMessage({
			to_id: "manager",
			body: "¿Qué quedó trabado?",
			project_id: MANAGER_IDS.space,
			conversation_id: MANAGER_IDS.prefs,
		});
		backend.queueWait("manager", waiting.id, { reason: "runner-down" });
		backend.pushAcp({ type: "message", message: waiting });
		await expect(
			page.locator(`${THREAD} .acp-post`, { hasText: "¿Qué quedó trabado?" }).locator(".acp-rs"),
		).toContainText("en cola — la sesión de Manager está detenida");
		const note = page.locator(".mgr-note-stopped");
		await expect(note).toContainText(
			"La sesión de Manager está detenida: tu mensaje queda en cola.",
		);
		await expect(page.locator(".ps-topic textarea")).toBeEnabled();
		await note.getByRole("button", { name: "Ponelo en marcha" }).click();
		await expect(note).toBeHidden();
	});

	test("F7 · busy elsewhere: its word in the head; your message waits in line", async ({
		app,
		backend,
		page,
	}) => {
		const m = backend.acpAgents.find((a) => a.profile === "manager")!;
		m.running = [1];
		m.runningIn = [{ id: 1, conversationId: MANAGER_IDS.changes, work: null }];
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(page.locator(".ps-topic-sub")).toHaveText(
			"Manager · ocupado en «Qué cambió en Plataforma web»",
		);
		// Its row in the list says it by its name.
		await expect(
			page.locator(".rail-convs a.rail-conv", { hasText: "Qué cambió" }).locator(".rail-row-sub"),
		).toHaveText("Manager trabajando…");
		await expect(page.locator(".ps-topic textarea")).toBeEnabled();
	});

	test("F7 · a read that fails says so and keeps what you wrote", async ({ app, page }) => {
		await page.route(/\/api\/acp\/conversations\/[^/]+\/feed/, (r) =>
			r.fulfill({ status: 502, body: "{}" }),
		);
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		const note = page.locator(".ps-topic .pv-status");
		await expect(note).toContainText(
			"No se pudo leer la conversación. Lo que escribiste no se perdió.",
		);
		await expect(note.getByRole("button", { name: "Reintentar" })).toBeVisible();
		// One error, not two: nothing red repeats it under the composer.
		await expect(page.locator(".ps-topic .acp-chat-error")).toBeHidden();
	});

	test("F7 · a send that fails keeps the draft: «No se envió a Manager.»", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/manager/c/${MANAGER_IDS.prefs}`);
		await expect(page.locator(".ps-topic-title")).toHaveText("Cómo prefiero los resúmenes");
		await page.route(/\/api\/acp\/messages$/, (r) =>
			r.request().method() === "POST" ? r.fulfill({ status: 500, body: "{}" }) : r.fallback(),
		);
		const box = page.locator(".ps-topic textarea");
		await box.fill("Anotá que los jueves reviso informes");
		await page.locator(".ps-topic .acp-chat-send").click();
		await expect(page.locator(".acp-chat-error")).toContainText("No se envió a Manager.");
		await expect(box).toHaveValue("Anotá que los jueves reviso informes");
	});

	test("F7 · first use: what it does, what it reads, suggestions that fill the field", async ({
		app,
		backend,
		page,
	}, info) => {
		backend.managerProjects = [];
		backend.acpConversations.push({
			id: "c0000000-0000-4000-8000-0000000000a3",
			projectId: MANAGER_IDS.space,
			title: "Primera",
			createdAt: "2026-10-31T10:29:00.000Z",
			archivedAt: null,
			readAt: null,
			recipients: null,
		});
		await app.login("alice", "#/manager/c/c0000000-0000-4000-8000-0000000000a3");
		const first = page.locator(".mgr-first");
		await expect(first.getByRole("heading", { name: "Hablá con Manager" })).toBeVisible();
		await expect(first).toContainText("Todavía no puede leer ningún proyecto.");
		await expect(first.getByRole("link", { name: "Elegí cuáles ›" })).toHaveAttribute(
			"href",
			"#/manager/access",
		);
		const before = backend.acpMessages.length;
		await first.getByRole("button", { name: "Prefiero los resúmenes en listas cortas" }).click();
		await expect(page.locator(".ps-topic textarea")).toHaveValue(
			"Prefiero los resúmenes en listas cortas",
		);
		// It filled the field and sent nothing.
		expect(backend.acpMessages.length).toBe(before);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-first.png` });
	});
});

test.describe("Manager · sin proyectos", () => {
	test("#1329 · new, with no project to read: «Elegí cuáles ›» leads to its Acceso", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableManager({ projects: [] });
		backend.acpConversations = backend.acpConversations.filter(
			(c) => c.projectId !== MANAGER_IDS.space,
		);
		await app.login("alice", "#/manager");
		// The phone: its list is the screen and says it; wide, its empty page.
		const where = app.mobile ? page.locator(".rail-mgr-noprojects") : page.locator(".ps-home");
		const hidden = app.mobile
			? page.locator(".ps-home-noprojects")
			: page.locator(".rail-mgr-noprojects");
		await expect(where).toContainText("Todavía no puede leer ningún proyecto.");
		await expect(hidden).toBeHidden();
		await where.getByRole("link", { name: "Elegí cuáles ›" }).click();
		await expect(page).toHaveURL(/#\/manager\/access$/);
		await expect(page.locator(".mp-page .mp-project").first()).toBeVisible();
	});
});
