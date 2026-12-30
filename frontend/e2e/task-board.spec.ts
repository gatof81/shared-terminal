import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * The task board (4B F1, read-only): the rail's row, the Kanban (wide) and
 * the grouped list (phone), what each card says of declared vs derived
 * state, the live frames, the empty and error states, paging.
 */
const WEB = PROJECT_IDS.web;
const BOARD = `#/projects/${WEB}/tasks`;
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
	test("the rail's strip: the Tablero's pill, into the board and back", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${WEB}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`);
		const row = page.locator(".rail-body .rail-board-row");
		await expect(row).toContainText("Tablero");
		// The project's decisions (I-15): one task to approve and two spent
		// budgets — an amber number, said in words.
		await expect(row.locator(".rail-page-pill")).toHaveText("3");
		await expect(row.locator(".rail-page-pill")).toHaveClass(/psig-waits/);
		await expect(row).toHaveAccessibleName("Tablero 3 te esperan");
		await row.click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
		await expect(page.locator("#ps-board-title")).toHaveText("Tablero");
		await expect(page.locator(".ps-topic-sub", { hasText: "Plataforma web" }).last()).toContainText(
			"2 épicas · 8 abiertas",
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

	test("the Tablero's pill follows a task written, in one read", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${WEB}${app.mobile ? "" : `/c/${CONV_IDS.ci}`}`);
		const pill = page.locator(".rail-board-row .rail-page-pill");
		await expect(pill).toHaveText("3");
		const summaries = () =>
			backend.requests.filter((r) => r.path.startsWith("/acp/tasks/summary")).length;
		const before = summaries();
		backend.updateTask(41, { status: "done", doneAt: at(1700) });
		backend.updateTask(24, { blockedReason: null });
		// Nothing to approve: the two spent budgets stay (open or blocked tasks
		// are not the person's decision).
		await expect(pill).toHaveText("2");
		await expect(page.locator(".rail-board-row")).toHaveAccessibleName("Tablero 2 te esperan");
		expect(summaries() - before).toBe(1);
	});

	test("declared places the card; derived state is its one word", async ({
		app,
		backend,
		page,
	}) => {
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
				/Épicas\s+2/,
				/En progreso\s+3/,
				/En revisión\s+2/,
				/Por hacer\s+3/,
				/Terminado\s+2/,
			]);
			await expect(page.locator(".tb-goal-row").first()).toContainText("1 de 5");
			await expect(page.locator(".tb-goal-row").nth(1)).toContainText("sin presupuesto");
		} else {
			await expect(page.locator(".tb-col-h")).toHaveText([
				/Por hacer\s+3/,
				/En progreso\s+3/,
				/En revisión\s+2/,
				/Terminado\s+2/,
			]);
			const lane = page.getByRole("region", { name: "Épica Login con OAuth" });
			// Its chevron, the epic and its ⋯; under the title, how far (the backend's) and what waits under it.
			await expect(lane.locator(".tb-lane-h")).toHaveText(
				/^▾Login con OAuth #20⋯1 de 5\s*1 te espera$/,
			);
			// Terminado folded to its count; a done card that still says something says it there.
			const done = lane.locator(".tb-done-btn");
			await expect(done).toHaveText(/^1 terminada ›terminada con actividad$/);
			await expect(done).toHaveAccessibleName("Mostrar 1 terminada, terminada con actividad");
			await done.click();
			await expect(
				lane.getByRole("group", { name: "En progreso" }).locator(".tb-card"),
			).toHaveCount(1);
			await expect(
				page.getByRole("region", { name: "Épica Optimización de CI" }).locator(".tb-lane-h"),
			).toContainText("sin presupuesto");
			await expect(page.getByRole("region", { name: "Sin épica" }).locator(".tb-card")).toHaveCount(
				2,
			);
		}
		// One word per card, the first that applies (STA-15); none where the column says it.
		const word = (id: number) => card(page, id).locator(".tb-word");
		await expect(word(21)).toHaveText("trabajando");
		await expect(word(21)).toHaveClass(/tone-busy/);
		await expect(card(page, 21)).toContainText("↑ Alta");
		await expect(word(22)).toHaveText("en cola");
		await expect(word(23)).toHaveText("espera a #21");
		await expect(word(23)).toHaveClass(/tone-off/);
		// Blocked, waiting for something external, and asking: the question leads.
		await expect(word(24)).toHaveText("espera tu respuesta");
		await expect(word(24)).toHaveClass(/tone-warn/);
		await expect(word(25)).toHaveText("terminada con actividad");
		await expect(word(31)).toHaveText("en cola");
		await expect(word(32)).toHaveText("ejecución interrumpida");
		await expect(word(32)).toHaveClass(/tone-err/);
		await expect(word(41)).toHaveText("espera tu aprobación");
		await expect(word(40)).toHaveCount(0);
		await expect(card(page, 40)).toContainText("@arq");
		// A phone's list says where each card is (its parent); a stripe already does.
		await expect(card(page, 24)).toHaveAccessibleName(
			`Tarea #24 Registrar la app en el proveedor, Por hacer, espera tu respuesta, @arq, prioridad alta${app.mobile ? ", dentro de épica Login con OAuth" : ""}`,
		);
		// What left the face is in the detail; a card's only button is its ⋯.
		await expect(card(page, 21)).not.toContainText("oauth-callback");
		await expect(page.locator(".tb-card .btn:not(.tb-kebab), .tb-scroll .tb-cta")).toHaveCount(0);
	});

	test("lanes fold, and Terminado unfolds in its lane; both remembered per project (#237)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "the Kanban's lanes");
		await board(app, backend, page);
		const lane = page.getByRole("region", { name: "Épica Login con OAuth" });
		const chev = lane.getByRole("button", { name: "Contraer Login con OAuth" });
		await expect(chev).toHaveAttribute("aria-expanded", "true");
		const box = (await chev.boundingBox())!;
		expect(box.width).toBeGreaterThanOrEqual(44);
		expect(box.height).toBeGreaterThanOrEqual(44);
		// Terminado: a narrow column with the lane's count; its cards under the columns.
		const done = lane.locator(".tb-done-btn");
		await expect(done).toHaveAttribute("aria-expanded", "false");
		await expect(card(page, 25)).toHaveCount(0);
		await done.click();
		await expect(done).toHaveAttribute("aria-expanded", "true");
		// Under a head of its own; the focus on its first card, and back on the button once hidden.
		const shelf = lane.getByRole("group", { name: "Terminado: Login con OAuth" });
		await expect(shelf.locator(".tb-done-h")).toHaveText("Terminadas · 1Ocultar");
		await expect(shelf.locator(".tb-card[data-task='25'] .tb-open")).toBeFocused();
		await shelf.getByRole("button", { name: "Ocultar las terminadas de Login con OAuth" }).click();
		await expect(shelf).toHaveCount(0);
		await expect(done).toBeFocused();
		await done.press("Enter");
		await expect(lane.locator(".tb-done-open .tb-card[data-task='25']")).toBeVisible();
		// Folded by keyboard: only its head stays, with what it says.
		await chev.focus();
		await page.keyboard.press("Enter");
		const unfold = lane.getByRole("button", { name: "Expandir Login con OAuth" });
		await expect(unfold).toHaveAttribute("aria-expanded", "false");
		await expect(unfold).toBeFocused();
		await expect(lane.locator(".tb-card")).toHaveCount(0);
		await expect(lane.locator(".tb-lane-h")).toContainText("1 te espera");
		// Remembered: after a reload the lane is still folded, and unfolded its Terminado open.
		await page.reload();
		await expect(unfold).toBeVisible();
		await expect(lane.locator(".tb-card")).toHaveCount(0);
		await unfold.click();
		await expect(lane.locator(".tb-done-open .tb-card[data-task='25']")).toBeVisible();
	});

	test("an epic's lane by story: the story a head, its tasks under it; a done story folded (#238)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "the Kanban's lanes");
		backend.enableConversations();
		backend.enableTaskTree();
		backend.addTask({ id: 95, parentId: 20, type: "story", title: "Sesiones", status: "done" });
		backend.addTask({ id: 96, parentId: 95, title: "Cerrar sesión", status: "done" });
		await app.login("alice", BOARD);
		const lane = page.getByRole("region", { name: "Épica Login con OAuth" });
		const story = lane.getByRole("region", { name: "Historia Pantallas de login" });
		// The story is the group's head, not a card; what is directly under the epic goes first.
		await expect(story.locator(".tb-sub-h")).toContainText("Pantallas de login #60");
		await expect(story.locator(".tb-sub-h")).toContainText("@ux");
		await expect(card(page, 60)).toHaveCount(0);
		// A column's count is of its cards: a story in an epic is a head, not counted.
		for (const col of ["Por hacer", "En progreso", "En revisión"]) {
			const n = await page.locator(`.tb-stack[aria-label="${col}"] .tb-card`).count();
			await expect(page.locator(".tb-col-h", { hasText: col }).locator(".tb-n")).toHaveText(
				String(n),
			);
		}
		const first = await lane.locator(".tb-grid").first().boundingBox();
		expect(first!.y).toBeLessThan((await story.boundingBox())!.y);
		await expect(
			lane.locator(".tb-grid").first().locator(".tb-card[data-task='21']"),
		).toBeVisible();
		// Its task without the parent line (the head says it); a task's bug with it.
		await expect(story.locator(".tb-card[data-task='61'] .tb-card-parent")).toHaveCount(0);
		await expect(story.locator(".tb-card[data-task='62'] .tb-card-parent")).toContainText(
			"Pantalla de error",
		);
		// A done story: one line, folded; unfolded on request, and remembered.
		const done = lane.getByRole("region", { name: "Historia Sesiones" });
		const open = done.getByRole("button", { name: "Expandir Sesiones" });
		await expect(open).toHaveAttribute("aria-expanded", "false");
		await expect(done.locator(".tb-grid")).toHaveCount(0);
		await open.click();
		await expect(done.locator(".tb-done-btn")).toHaveText(/^1 terminada ›/);
		// An open story folds the same way.
		await story.getByRole("button", { name: "Contraer Pantallas de login" }).click();
		await expect(story.locator(".tb-card")).toHaveCount(0);
		await page.reload();
		await expect(story.getByRole("button", { name: "Expandir Pantallas de login" })).toBeVisible();
		await expect(done.getByRole("button", { name: "Contraer Sesiones" })).toBeVisible();
	});

	test("the Kanban's cut is in rem: «Grande» keeps it at 1280 px, «Muy grande» on a narrower window gives the grouped list", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "the wide screen's cut");
		await board(app, backend, page);
		await expect(page.locator(".tb-cols")).toBeVisible();
		// Three open columns and a narrow Terminado fit a 1280 px window at «Grande» (#237).
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Grande", exact: true }).click();
		await app.escape();
		await expect(page.locator(".tb-cols")).toBeVisible();
		await page.setViewportSize({ width: 1100, height: 800 });
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Muy grande" }).click();
		await app.escape();
		await expect(page.locator(".tb-cols")).toHaveCount(0);
		await expect(page.locator(".tb-group-h").first()).toBeVisible();
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Normal" }).click();
		await app.escape();
		await expect(page.locator(".tb-cols")).toBeVisible();
	});

	test("«Te esperan»: one row per thing, two shown, «Ver N más»", async ({
		app,
		backend,
		page,
	}) => {
		await board(app, backend, page);
		const strip = page.getByRole("region", { name: "Te esperan" });
		await expect(strip.locator(".psig-pill")).toHaveText("5");
		// On the board an agent is its @name in its colour, without an avatar (owner, #236).
		await expect(page.locator(".tb-who").first()).toBeVisible();
		await expect(page.locator(".tb .acp-avatar")).toHaveCount(0);
		const rows = strip.locator(".tb-wait-row");
		const first = [
			/^Registrar la app en el proveedor #24@arq te hizo una preguntaResponder$/,
			/^Contraste de los chips de estado #41@ux la dejó lista · nadie más la revisaAprobar$/,
			/^Dividir la suite e2e en shards #32la ejecución de @qa se cortóRevisar$/,
		];
		// Two: three took half a phone's screen, a third of a desktop's (#236).
		const shown = 2;
		await expect(rows).toHaveText(first.slice(0, shown));
		const more = strip.locator(".tb-wait-more");
		await expect(more).toHaveText(`Ver ${5 - shown} más`);
		await expect(more).toHaveAttribute("aria-expanded", "false");
		await more.click();
		await expect(rows).toHaveCount(5);
		await expect(rows.nth(3)).toContainText("Optimización de CI #30");
		await expect(rows.nth(3)).toContainText("se gastaron los 150 pedidos de la épica");
		await expect(rows.nth(4)).toContainText("se gastaron los 40 pedidos de la tarea");
		await expect(more).toHaveText("Ver menos");
		await expect(more).toHaveAttribute("aria-expanded", "true");
		await expect(more).toBeFocused();
		await more.click();
		await expect(rows).toHaveCount(shown);
		// The strip goes first, over the columns or the list.
		const top = async (sel: string) => (await page.locator(sel).first().boundingBox())!.y;
		expect(await top(".tb-wait")).toBeLessThan(await top(app.mobile ? ".tb-group-h" : ".tb-cols"));
		// «Ampliar» opens the goal's budget.
		await more.click();
		await rows.nth(3).getByRole("button", { name: "Ampliar «Optimización de CI»" }).click();
		await expect(
			page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" }),
		).toBeVisible();
	});

	test("nothing waits: no strip at all", async ({ app, backend, page }) => {
		await board(app, backend, page, () => {
			const t = (id: number) => backend.acpTasks.find((x) => x.id === id)!;
			t(24).activity = [];
			t(32).activity = [];
			t(41).reviewer = "qa";
			t(30).budget = { used: 1, limit: 150, exhausted: false };
			t(32).taskBudget = { used: 1, limit: 40, exhausted: false };
		});
		await expect(page.locator(".tb-wait")).toHaveCount(0);
		await expect(page.getByText("Te esperan")).toHaveCount(0);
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
						.getByRole("region", { name: "Sin épica" })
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
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
			task_id: 50,
		});
		backend.pushAcp({ type: "message", message: m });
		const word = card(page, 50).locator(".tb-word");
		await expect(word).toHaveText("trabajando");
		await expect(inDoing(50)).toHaveCount(0);
		// It asks: the word says it waits on the person, and «Te esperan» has a row for it.
		const q = { id: 71, agent: "arq", message_id: 950, request: "{}", state: "open" };
		backend.pushAcp({ type: "question", question: { ...q, created_at: at(1510) } });
		await expect(word).toHaveText("espera tu respuesta");
		await expect(page.locator('.tb-wait-row[data-row="wait:question:71"]')).toBeAttached();
		backend.pushAcp({ type: "question", question: { ...q, state: "answered" } });
		backend.updateAcpMessage(950, { state: "done", finished_at: at(1600) });
		await expect(word).toHaveCount(0);
		await expect(page.locator('.tb-wait-row[data-row="wait:question:71"]')).toHaveCount(0);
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

	test("«Te esperan»: «Revisar» opens the interruption's review; «Responder», that question in Pendientes", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.addAcpMessage({
			id: 902,
			to_id: "arq",
			body: "@arq registrá la app",
			state: "running",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			task_id: 24,
		});
		backend.acpQuestions.push({
			id: 70,
			agent: "arq",
			message_id: 902,
			request: JSON.stringify({ message: "¿Qué cuenta uso para el alta?" }),
			state: "open",
			answer: null,
			created_at: at(720),
			answered_at: null,
			delivered_at: null,
			note: null,
		});
		const cut = backend.addAcpMessage({
			id: 904,
			to_id: "dev",
			body: "@dev partí la suite",
			state: "uncertain",
			note: "se reinició el runner de @dev",
			project_id: WEB,
			conversation_id: CONV_IDS.ci,
			task_id: 32,
			finished_at: at(360),
		});
		await app.login("alice", BOARD);
		// The question, the interruption, the task waiting for the person's
		// approval and the two spent budgets (R-B, I-15: in the badge), the
		// same number as «Te esperan»'s.
		await expect(page.locator("#inbox-btn .inbox-count")).toHaveText("5");
		const strip = page.locator(".tb-wait");
		await expect(strip.locator(".tb-wait-head .psig-pill")).toHaveText("5");
		// «Te esperan» folds to two rows: the third is behind «Ver N más».
		await strip.locator(".tb-wait-more").click();
		await strip.getByRole("button", { name: "Revisar «Dividir la suite e2e en shards»" }).click();
		await expect(page.locator(".acp-review-card")).toContainText(cut.body);
		await page.keyboard.press("Escape");
		await strip
			.getByRole("button", { name: "Responder «Registrar la app en el proveedor»" })
			.click();
		await expect(page.locator(".acp-inbox-card")).toBeVisible();
		// That question, open and with the focus — not Pendientes in general.
		const asked = page.locator('.acp-inbox-card [data-question="70"]');
		await expect(asked).not.toHaveClass(/is-folded/);
		await expect(asked).toContainText("¿Qué cuenta uso para el alta?");
		await expect(asked.locator(":focus")).toHaveCount(1);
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
		const box = page.locator(".state-card");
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
		await expect(page.locator(".state-card")).toContainText(
			"Todavía no hay tareas en este proyecto",
		);
		await page.getByRole("button", { name: "Ir a las conversaciones" }).click();
		if (app.mobile) {
			await expect(page.locator(".rail-board-row")).toBeVisible();
			await expect(page.locator(".rail-board-row .rail-page-pill")).toBeHidden();
		} else await expect(page.locator("#ps-topic-title")).toBeVisible();
	});

	test("older done tasks come in pages, and a count says when it is not whole", async ({
		app,
		backend,
		page,
	}) => {
		backend.taskDonePage = 1;
		await board(app, backend, page);
		if (!app.mobile) {
			// A lane counts what is read: «cargada» while older pages are not.
			const lane = page.getByRole("region", { name: "Épica Login con OAuth" });
			await expect(lane.locator(".tb-done-btn")).toHaveText(/^1 terminada cargada ›/);
			await lane.locator(".tb-done-btn").click();
		}
		await expect(card(page, 25)).toBeVisible();
		await expect(card(page, 33)).toHaveCount(0);
		const done = app.mobile
			? page.locator(".tb-group-h", { hasText: "Terminado" })
			: page.locator(".tb-col-h", { hasText: "Terminado" });
		await expect(done).toHaveText(/Terminado\s+1\+/);
		const goal = app.mobile
			? page.locator(".tb-goal-row").first()
			: page.locator(".tb-lane-h").first();
		// The epic's progress is the backend's: every leaf, whatever page it is on.
		await expect(goal).toContainText("1 de 5");
		await page.getByRole("button", { name: "Ver terminadas anteriores" }).click();
		if (!app.mobile) {
			const btn = page.locator(".tb-done-btn[aria-expanded='false']");
			await expect(btn).toHaveText(/^\d+ terminadas? ›/);
			await btn.click();
		}
		await expect(card(page, 33)).toBeVisible();
		await expect(done).toHaveText(/Terminado\s+2$/);
		await expect(goal).toContainText("1 de 5");
		await expect(page.getByRole("button", { name: "Ver terminadas anteriores" })).toHaveCount(0);
	});

	test("an archived project's board does not pretend", async ({ app, backend, page }) => {
		backend.enableTasks();
		await app.login("alice", "#/projects/6b1f2c3d-0000-4000-8000-0000000000ff/tasks");
		await expect(page.locator(".state-card")).toContainText("Proyecto no encontrado");
	});
});
