import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * The task board (4B F1, read-only): the rail's row, the Kanban (wide) and
 * the grouped list (phone), what each card says of declared vs derived
 * state, the live frames, the empty and error states, paging.
 */
const HZ = PROJECT_IDS.hz;
const BOARD = `#/projects/${HZ}/tasks`;
const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

const card = (page: Page, id: number) => page.locator(`.tb-card[data-task="${id}"]`);
const reads = (backend: MockBackend) =>
	backend.requests.filter((r) => /^\/acp\/tasks\?/.test(r.path)).length;

async function board(
	app: { login: (u: "alice", h: string) => Promise<void> },
	backend: MockBackend,
	page: Page,
	before?: () => void,
): Promise<void> {
	backend.enableConversations();
	backend.enableTasks();
	before?.();
	await app.login("alice", BOARD);
	await expect(card(page, 21)).toBeVisible();
}

test.describe("task board", () => {
	test("the rail's row: counts, into the board and back", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${HZ}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`);
		const row = page.locator(".rail-body .rail-board-row");
		await expect(row).toContainText("Tablero");
		// What waits for the person's approval, in warn; the counts only without it.
		await expect(row.locator(".rail-row-sub")).toHaveText("1 por aprobar");
		await expect(row.locator(".rail-row-sub")).toHaveClass(/tone-warn/);
		await row.click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
		await expect(page.locator("#ps-board-title")).toHaveText("Tablero");
		await expect(page.locator(".ps-topic-sub", { hasText: "Educación HZ" }).last()).toContainText(
			"2 objetivos · 8 tareas abiertas",
		);
		if (app.mobile) {
			await page.getByRole("link", { name: "Volver al proyecto" }).click();
			await expect(row).toBeVisible();
		} else {
			await expect(row).toHaveAttribute("aria-current", "page");
			await page.goBack();
			await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		}
	});

	test("the rail's counts follow a task written, in one read", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${HZ}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`);
		const sub = page.locator(".rail-board-row .rail-row-sub");
		await expect(sub).toHaveText("1 por aprobar");
		const summaries = () =>
			backend.requests.filter((r) => r.path.startsWith("/acp/tasks/summary")).length;
		const before = summaries();
		backend.updateTask(41, { status: "done", doneAt: at(1700) });
		backend.updateTask(24, { blockedReason: null });
		// Nothing to approve: the counts, muted (a blocked one is not the person's decision).
		await expect(sub).toHaveText("9 abiertas");
		await expect(sub).not.toHaveClass(/tone-warn/);
		expect(summaries() - before).toBe(1);
	});

	test("declared places the card; derived state is lines on it", async ({ app, backend, page }) => {
		await board(app, backend, page, () => {
			backend.acpAgents
				.find((a) => a.name === "dev")!
				.queue!.push({
					id: 903,
					conversationId: CONV_IDS.ci,
					work: null,
					wait: {
						reason: "checkout-busy",
						by: { conversationId: CONV_IDS.backend, work: null },
					},
				});
		});
		if (app.mobile) {
			await expect(page.locator(".tb-group-h")).toHaveText([
				/Objetivos\s+2/,
				/En progreso\s+3/,
				/En revisión\s+2/,
				/Por hacer\s+3/,
				/Terminado\s+2/,
			]);
			await expect(page.locator(".tb-goal-row").first()).toContainText("1/5 terminadas");
			await expect(card(page, 21)).toContainText("◆ Login con OAuth");
			await expect(card(page, 40)).toContainText("Sin objetivo");
		} else {
			await expect(page.locator(".tb-col-h")).toHaveText([
				/Por hacer\s+3/,
				/En progreso\s+3/,
				/En revisión\s+2/,
				/Terminado\s+2/,
			]);
			const lane = page.getByRole("region", { name: "Objetivo Login con OAuth" });
			await expect(lane.locator(".tb-lane-h")).toContainText("1/5 terminadas");
			await expect(lane.locator(".tb-lane-h")).toContainText("31/150 pedidos");
			await expect(
				lane.getByRole("group", { name: "En progreso" }).locator(".tb-card"),
			).toHaveCount(1);
			await expect(
				page.getByRole("region", { name: "Objetivo Optimización de CI" }).locator(".tb-lane-h"),
			).toContainText("Presupuesto agotado 150/150");
			await expect(
				page.getByRole("region", { name: "Tareas sin objetivo" }).locator(".tb-card"),
			).toHaveCount(2);
		}
		await expect(card(page, 21)).toContainText(
			"@dev trabajando en «Mejoras del backend» desde 10:11",
		);
		await expect(card(page, 21)).toContainText("trabajo ⎇ oauth-callback activo");
		await expect(card(page, 21)).toContainText("↑ Alta");
		await expect(card(page, 31)).toContainText(
			"en cola para @dev — ocupado en «Mejoras del backend»",
		);
		await expect(card(page, 23)).toContainText("Depende de #21 (en progreso)");
		await expect(card(page, 24)).toContainText("Bloqueada: Falta el client secret");
		await expect(card(page, 24)).toContainText("Espera algo externo: Alta de la app");
		await expect(card(page, 25)).toContainText("Terminado, pero con trabajo activo");
		await expect(card(page, 32)).toContainText("Presupuesto de la tarea agotado (40/40)");
		await expect(card(page, 41)).toContainText("Espera tu aprobación");
		await expect(card(page, 22)).not.toContainText("Espera tu aprobación");
		// «Responder» and «Revisar» lead elsewhere; the rest is its ⋯, «Aprobar» and «Ampliar».
		await expect(page.locator(".tb-scroll .tb-cta")).toHaveCount(2);
	});

	test("live: frames move the card, add one, and a run never changes its column", async ({
		app,
		backend,
		page,
	}) => {
		await board(app, backend, page);
		const before = reads(backend);
		backend.updateTask(40, { status: "doing" });
		const inDoing = (id: number) =>
			app.mobile
				? page.getByRole("group", { name: "En progreso" }).locator(`.tb-card[data-task="${id}"]`)
				: page
						.getByRole("region", { name: "Tareas sin objetivo" })
						.getByRole("group", { name: "En progreso" })
						.locator(`.tb-card[data-task="${id}"]`);
		await expect(inDoing(40)).toBeVisible();
		backend.addTask({ id: 50, title: "Nota de versión", assignee: "arq" });
		backend.pushTask(50);
		await expect(card(page, 50)).toContainText("Nota de versión");
		// A message in the task starts: the line appears, the column does not change.
		const m = backend.addAcpMessage({
			id: 950,
			to_id: "arq",
			body: "@arq la nota",
			state: "running",
			started_at: at(1500),
			project_id: HZ,
			conversation_id: CONV_IDS.ui,
			task_id: 50,
		});
		backend.pushAcp({ type: "message", message: m });
		await expect(card(page, 50)).toContainText(
			"@arq trabajando en «Rediseño de UI/UX» desde 10:25",
		);
		await expect(inDoing(50)).toHaveCount(0);
		// It asks: the line says it waits on the person, and Responder opens Pendientes.
		const q = { id: 71, agent: "arq", message_id: 950, request: "{}", state: "open" };
		backend.pushAcp({ type: "question", question: { ...q, created_at: at(1510) } });
		await expect(card(page, 50).locator(".tb-act")).toHaveText([/espera tu respuesta/]);
		backend.pushAcp({ type: "question", question: { ...q, state: "answered" } });
		backend.updateAcpMessage(950, { state: "done", finished_at: at(1600) });
		await expect(card(page, 50).locator(".tb-act")).toHaveCount(0);
		// All of it from the frames: not one more read of the board.
		expect(reads(backend)).toBe(before);
	});

	test("a frame leaves the other cards' elements alone", async ({ app, backend, page }) => {
		await board(app, backend, page);
		await card(page, 23).evaluate((e) => ((e as HTMLElement).dataset.kept = "1"));
		backend.updateTask(41, { priority: "high" });
		await expect(card(page, 41)).toContainText("↑ Alta");
		await expect(page.locator('.tb-card[data-kept="1"]')).toHaveCount(1);
	});

	test("«Revisar» opens the interruption's review; «Responder», Pendientes", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		const cut = backend.addAcpMessage({
			id: 904,
			to_id: "dev",
			body: "@dev partí la suite",
			state: "uncertain",
			note: "se reinició el runner de @dev",
			project_id: HZ,
			conversation_id: CONV_IDS.ci,
			task_id: 32,
			finished_at: at(360),
		});
		await app.login("alice", BOARD);
		// The interruption and the task waiting for the person's approval (R-B: in the badge).
		await expect(page.locator("#inbox-btn .inbox-count")).toHaveText("2");
		await card(page, 32)
			.getByRole("button", { name: /^Revisar/ })
			.click();
		await expect(page.locator(".acp-review-card")).toContainText(cut.body);
		await page.keyboard.press("Escape");
		await card(page, 24)
			.getByRole("button", { name: /^Responder/ })
			.click();
		await expect(page.locator(".acp-inbox-card")).toBeVisible();
	});

	test("a reconnect reads the board again; a failed re-read keeps it, paused", async ({
		app,
		backend,
		page,
	}) => {
		await board(app, backend, page);
		const n = reads(backend);
		// Written during the outage: no frame tells it.
		backend.acpTasks.find((t) => t.id === 40)!.title = "README al día";
		let failing = true;
		backend.override = async (_m, path, route) => {
			if (!failing || !/^\/acp\/tasks\?/.test(path)) return false;
			await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
			return true;
		};
		backend.dropAcpSockets();
		const strip = page.locator(".tb-stale");
		await expect(strip).toBeVisible({ timeout: 15_000 });
		await expect(strip).toContainText("No se pudo actualizar. Mostrando lo cargado a las");
		await expect(strip).toContainText("los cambios en vivo están en pausa");
		await expect(card(page, 40)).toContainText("Actualizar el README de despliegue");
		// Paused: a frame does not land on an old board.
		backend.updateTask(41, { priority: "high" });
		await page.waitForTimeout(300);
		await expect(card(page, 41)).not.toContainText("↑ Alta");
		failing = false;
		await strip.getByRole("button", { name: "Reintentar" }).click();
		await expect(strip).toBeHidden();
		await expect(card(page, 40)).toContainText("README al día");
		await expect(card(page, 41)).toContainText("↑ Alta");
		expect(reads(backend)).toBe(n + 2);
	});

	test("the first load fails: says so, and Reintentar", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		let failing = true;
		backend.override = async (_m, path, route) => {
			if (!failing || !/^\/acp\/tasks\?/.test(path)) return false;
			await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
			return true;
		};
		await app.login("alice", BOARD);
		const box = page.locator(".tb-empty");
		await expect(box).toContainText("No se pudo cargar el tablero");
		await expect(box).toContainText("Las conversaciones siguen funcionando");
		failing = false;
		await box.getByRole("button", { name: "Reintentar" }).click();
		await expect(card(page, 21)).toBeVisible();
	});

	test("a project without tasks: who creates them, and the way to the topics", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", BOARD);
		await expect(page.locator(".tb-empty")).toContainText("Todavía no hay tareas en este proyecto");
		await page.getByRole("button", { name: "Ir a las conversaciones" }).click();
		if (app.mobile) {
			await expect(page.locator(".rail-board-row")).toContainText("Sin tareas abiertas");
		} else await expect(page.locator("#ps-topic-title")).toBeVisible();
	});

	test("older done tasks come in pages, and a count says when it is not whole", async ({
		app,
		backend,
		page,
	}) => {
		backend.taskDonePage = 1;
		await board(app, backend, page);
		await expect(card(page, 25)).toBeVisible();
		await expect(card(page, 33)).toHaveCount(0);
		const done = app.mobile
			? page.locator(".tb-group-h", { hasText: "Terminado" })
			: page.locator(".tb-col-h", { hasText: "Terminado" });
		await expect(done).toHaveText(/Terminado\s+1\+/);
		const goal = app.mobile
			? page.locator(".tb-goal-row").first()
			: page.locator(".tb-lane-h").first();
		await expect(goal).toContainText("4 sin terminar");
		await page.getByRole("button", { name: "Ver terminadas anteriores" }).click();
		await expect(card(page, 33)).toBeVisible();
		await expect(done).toHaveText(/Terminado\s+2$/);
		await expect(goal).toContainText("1/5 terminadas");
		await expect(page.getByRole("button", { name: "Ver terminadas anteriores" })).toHaveCount(0);
	});

	test("«Cómo se lee» opens and gives the focus back", async ({ app, backend, page }) => {
		await board(app, backend, page);
		const btn = page.getByRole("button", { name: "Cómo se lee el tablero" });
		await btn.click();
		const dlg = page.getByRole("dialog", { name: "Cómo se lee el tablero" });
		await expect(dlg).toContainText("Nunca mueven la tarea de lugar");
		await dlg.getByRole("button", { name: "Entendido" }).click();
		await expect(dlg).toBeHidden();
		await expect(btn).toBeFocused();
	});

	test("an archived project's board does not pretend", async ({ app, backend, page }) => {
		backend.enableTasks();
		await app.login("alice", "#/projects/6b1f2c3d-0000-4000-8000-0000000000ff/tasks");
		await expect(page.locator(".tb-empty")).toContainText("Proyecto no encontrado");
	});
});
