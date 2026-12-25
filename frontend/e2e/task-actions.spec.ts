import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";
import { expectMinPx } from "./px.js";

/**
 * What the person does on the board (4B F3): every write carries its version,
 * a 409 shows the row as it is and never retries by itself, a budget is
 * raised once per confirmation — and none of them sends a message.
 */
const WEB = PROJECT_IDS.web;
const BOARD = `#/projects/${WEB}/tasks`;
const DETAIL = ".tb-detail";
const card = (page: Page, id: number) => page.locator(`.tb-card[data-task="${id}"]`);
const menu = (page: Page) => page.locator('[role="menu"].action-menu');
/** «Te esperan»'s «Aprobar» of #41, the one task that awaits the person's approval. */
const approve41 = (page: Page) =>
	page
		.locator(".tb-wait")
		.getByRole("button", { name: "Aprobar «Contraste de los chips de estado»" });

async function open(
	app: App,
	backend: MockBackend,
	page: Page,
	hash = BOARD,
	before?: () => void,
): Promise<void> {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableTaskDetails();
	const arq = backend.acpAgents.find((a) => a.name === "arq")!;
	backend.acpAgents.push({ ...arq, name: "qa" });
	before?.();
	await app.login("alice", hash);
	await expect(card(page, 21)).toBeAttached();
}

const sends = (backend: MockBackend) =>
	backend.requests.filter((r) => r.method === "POST" && r.path === "/acp/messages").length;
/** Both shells name a column / a group by its declared status. */
const inColumn = (page: Page, id: number, status: string) =>
	page.getByRole("group", { name: status }).locator(`.tb-card[data-task="${id}"]`);

/** A write of someone else's that lands just before the person's next one. */
function changedElsewhere(backend: MockBackend, id: number, patch: Record<string, unknown>): void {
	backend.beforeTaskWrite.set(id, () => {
		const t = backend.acpTasks.find((x) => x.id === id)!;
		const status = [t.status, patch.status];
		Object.assign(t, patch, { version: t.version + 1 });
		backend.addTaskEvent(id, "qa", "status", { status });
	});
}

test.describe("task actions", () => {
	test("move from a card's ⋯: the version goes, the card moves, the focus stays", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page);
		const more = card(page, 40).getByRole("button", { name: /^Acciones de #40/ });
		await more.click();
		const items = menu(page).getByRole("menuitemradio");
		await expect(items).toHaveText([
			/Por hacer/,
			/En progreso/,
			/En revisión/,
			/Terminado/,
			/Alta/,
			/Normal/,
			/Baja/,
		]);
		await menu(page).getByRole("menuitemradio", { name: "En progreso" }).click();
		await expect(inColumn(page, 40, "En progreso")).toBeVisible();
		expect(backend.taskWrites).toEqual([{ id: 40, version: 1, status: "doing" }]);
		await expect(app.toast("#40: moviste a En progreso")).toBeVisible();
		await expect(card(page, 40).getByRole("button", { name: /^Acciones de #40/ })).toBeFocused();
		// The ⋯ did not open the card's detail under it.
		await expect(page.locator(DETAIL)).toHaveCount(0);
		expect(sends(backend)).toBe(0);
	});

	test("«Aprobar» in «Te esperan»: the task moves, its row goes, the focus takes the next", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page);
		// A card has no action on its face: only its ⋯.
		await expect(page.locator(".tb-card .btn:not(.tb-kebab)")).toHaveCount(0);
		const rows = page.locator(".tb-wait-row");
		// Two shown (the third behind «Ver N más»).
		await expect(rows).toHaveCount(2);
		await approve41(page).focus();
		await page.keyboard.press("Enter");
		await expect(inColumn(page, 41, "Terminado")).toBeVisible();
		await expect(app.toast("#41: aprobaste: Terminado")).toBeVisible();
		// Its row went; the one that took its place has the focus.
		await expect(approve41(page)).toHaveCount(0);
		await expect(
			page.getByRole("button", { name: "Revisar «Dividir la suite e2e en shards»" }),
		).toBeFocused();
		expect(backend.taskWrites).toEqual([{ id: 41, version: 1, status: "done" }]);
		expect(sends(backend)).toBe(0);
	});

	test("Terminado over active work asks first, and stops nothing", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/21`);
		const pill = page.getByRole("button", { name: "Estado: En progreso. Mover a…" });
		await pill.click();
		await menu(page).getByRole("menuitemradio", { name: "Terminado" }).click();
		// «Terminado» asks how it closes (§5.4), and says what is in course.
		const ask = page.getByRole("dialog", { name: "Terminar #21" });
		await expect(ask).toContainText("@dev trabajando en «Mejoras del backend»");
		await expect(ask).toContainText("no detiene nada");
		await ask.getByRole("button", { name: "Cancelar" }).click();
		expect(backend.taskWrites).toEqual([]);
		await pill.click();
		await menu(page).getByRole("menuitemradio", { name: "Terminado" }).click();
		await ask.getByRole("button", { name: "Terminar" }).click();
		await expect(page.locator(".tb-decl")).toContainText("Terminado");
		// The contradiction stays in sight; nothing else left the page.
		await expect(page.locator(DETAIL)).toContainText("Terminado, pero con trabajo activo");
		await expect(page.locator(DETAIL)).toContainText("trabajo ⎇ oauth-callback activo");
		expect(backend.taskWrites).toEqual([{ id: 21, version: 1, status: "done" }]);
		expect(sends(backend)).toBe(0);
	});

	test("an epic with open elements under it is not closed: the server says how many", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/20`);
		await page.getByRole("button", { name: "Estado: En progreso. Mover a…" }).click();
		await menu(page).getByRole("menuitemradio", { name: "Terminado" }).click();
		const ask = page.getByRole("dialog", { name: "Terminar #20" });
		await ask.getByRole("button", { name: "Terminar" }).click();
		// The dialog stays, with the list: nothing was closed.
		await expect(ask.locator(".tb-open-children")).toContainText(
			"No se puede terminar: tiene 4 abiertos",
		);
		await expect(ask.locator(".tb-open-children .tb-child")).toHaveCount(4);
		await expect(page.locator(".tb-decl")).toContainText("En progreso");
		expect(backend.taskWrites).toEqual([{ id: 20, version: 1, status: "done" }]);
	});

	test("a task with an open dependency is not done: the dialog offers «Quitar dependencia» (#396)", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/23`);
		await page.getByRole("button", { name: "Estado: Por hacer. Mover a…" }).click();
		await menu(page).getByRole("menuitemradio", { name: "Terminado" }).click();
		const ask = page.getByRole("dialog", { name: "Terminar #23" });
		await ask.getByRole("button", { name: "Terminar" }).click();
		const why = ask.locator(".tb-open-children");
		await expect(why).toContainText("No se puede dar por hecha: depende de 1 abierta");
		await expect(why).toContainText("#21 Callback OAuth en el backend");
		await expect(page.locator(".tb-decl")).toContainText("Por hacer");
		await why.getByRole("button", { name: "Quitar la dependencia de #21" }).click();
		await expect(why).toContainText("Ya no depende de nada abierto");
		// The removal hint goes with the last dependency (#414).
		await expect(ask).not.toContainText("Quitá la dependencia");
		// The focus does not fall to <body> with the removed row: «Terminar» has it.
		await expect(ask.getByRole("button", { name: "Terminar" })).toBeFocused();
		await ask.getByRole("button", { name: "Terminar" }).click();
		await expect(page.locator(".tb-decl")).toContainText("Terminado");
		// Refused, the dependency removed, then done with the version the removal left.
		expect(backend.taskWrites).toEqual([
			{ id: 23, version: 1, status: "done" },
			{ id: 23, op: "links/remove", version: 1, kind: "dep", ref: "21" },
			{ id: 23, version: 2, status: "done" },
		]);
	});

	test("priority, from the detail", async ({ app, backend, page }) => {
		await open(app, backend, page, `${BOARD}/23`);
		const prio = page.getByRole("group", { name: "Prioridad" });
		await expect(prio.getByRole("button", { name: "Normal" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await prio.getByRole("button", { name: "Alta" }).click();
		await expect(prio.getByRole("button", { name: "Alta" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		await expect(prio.getByRole("button", { name: "Alta" })).toBeFocused();
		await expect(page.locator(".tb-history li").first()).toContainText(
			"Vos cambiaste la prioridad a Alta",
		);
		expect(backend.taskWrites).toEqual([{ id: 23, version: 1, priority: "high" }]);
	});

	test("priority by keyboard: one tab stop, the arrows write like the click (CMP-9, #386)", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/23`);
		const prio = page.getByRole("group", { name: "Prioridad" });
		const opt = (name: string) => prio.getByRole("button", { name });
		await expect(opt("Normal")).toHaveAttribute("tabindex", "0");
		await expect(opt("Baja")).toHaveAttribute("tabindex", "-1");
		await expect(opt("Alta")).toHaveAttribute("tabindex", "-1");
		await opt("Normal").focus();
		await page.keyboard.press("ArrowRight");
		await expect(opt("Alta")).toHaveAttribute("aria-pressed", "true");
		await expect(opt("Alta")).toBeFocused();
		await expect(opt("Alta")).toHaveAttribute("tabindex", "0");
		await expect(opt("Normal")).toHaveAttribute("tabindex", "-1");
		await page.keyboard.press("Home");
		await expect(opt("Baja")).toHaveAttribute("aria-pressed", "true");
		await expect(opt("Baja")).toBeFocused();
		// Each one is the click's write, with the version it read.
		expect(backend.taskWrites).toEqual([
			{ id: 23, version: 1, priority: "high" },
			{ id: 23, version: 2, priority: "low" },
		]);
	});

	test("reassign: the team with its states, what goes on, no message", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/21`);
		await page.getByRole("button", { name: "Reasignar" }).click();
		const d = page.getByRole("dialog", { name: "Reasignar #21" });
		const ok = d.getByRole("button", { name: "Reasignar" });
		await expect(ok).toBeDisabled();
		await expect(d.getByRole("radio", { name: /@dev/ })).toBeDisabled();
		await expect(d).toContainText("@dev sigue trabajando en esta tarea");
		await expect(d).toContainText("Reasignar no la detiene");
		await expect(d).toContainText("⎇ oauth-callback queda abierto y sigue siendo de @dev");
		await expect(d).toContainText("Nadie recibe un mensaje");
		await d.getByRole("radio", { name: /@qa/ }).check();
		await ok.click();
		await expect(page.locator(".tb-fields")).toContainText("@qa");
		// The run that was there goes on, with its name.
		await expect(page.locator(DETAIL)).toContainText("@dev trabajando");
		expect(backend.taskWrites).toEqual([{ id: 21, version: 1, assignee: "qa" }]);
		expect(sends(backend)).toBe(0);
	});

	test("change a goal's coordinator", async ({ app, backend, page }) => {
		await open(app, backend, page);
		await page.getByRole("button", { name: "Acciones de #20 Login con OAuth" }).click();
		await menu(page).getByRole("menuitem", { name: "Cambiar coordinador…" }).click();
		const d = page.getByRole("dialog", { name: "Coordinador de #20" });
		await expect(d).toContainText("El anterior deja de poder hacerlo");
		await d.getByRole("radio", { name: /@dev/ }).check();
		await d.getByRole("button", { name: "Cambiar coordinador" }).click();
		await expect(app.toast("#20: cambiaste el coordinador de @arq a @dev")).toBeVisible();
		expect(backend.taskWrites).toEqual([{ id: 20, version: 1, coordinator: "dev" }]);
		expect(sends(backend)).toBe(0);
	});

	test("409: the row as it is, who changed it; «Repetir» only when asked", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page);
		changedElsewhere(backend, 41, { status: "doing" });
		await approve41(page).click();
		const box = page.locator(".tb-conflict");
		await expect(page).toHaveURL(new RegExp(`${BOARD}/41$`));
		await expect(box).toContainText("La tarea cambió antes de guardar tu cambio");
		await expect(box).toContainText("@qa movió a En progreso");
		await expect(box).toContainText("Tu cambio («Aprobar · Terminado») no se aplicó");
		await expect(page.locator(".tb-decl")).toContainText("En progreso");
		// Never by itself.
		await page.waitForTimeout(800);
		expect(backend.taskWrites).toHaveLength(1);
		await expect(page.locator(".tb-history li").first()).toContainText("@qa movió a En progreso");
		await box.getByRole("button", { name: "Repetir: Aprobar · Terminado" }).click();
		await expect(page.locator(".tb-decl")).toContainText("Terminado");
		await expect(box).toHaveCount(0);
		expect(backend.taskWrites.map((w) => w.version)).toEqual([1, 2]);
	});

	test("approving by keyboard leaves the focus in «Te esperan», then the board's title; the detail's title", async ({
		app,
		backend,
		page,
	}) => {
		// Only #41 waits: when its row goes, the focus goes to the board's title, never the page.
		await open(app, backend, page, BOARD, () => {
			const t = (id: number) => backend.acpTasks.find((x) => x.id === id)!;
			t(24).activity = [];
			t(32).activity = [];
			t(30).budget = { used: 1, limit: 150, exhausted: false };
			t(32).taskBudget = { used: 1, limit: 40, exhausted: false };
		});
		await expect(page.locator(".tb-wait-row")).toHaveCount(1);
		await approve41(page).focus();
		await page.keyboard.press("Enter");
		await expect(inColumn(page, 41, "Terminado")).toBeVisible();
		await expect(page.locator(".tb-wait")).toHaveCount(0);
		await expect(page.locator("#ps-board-title")).toBeFocused();
		await card(page, 41).getByRole("link").focus();
		// The detail: saved.
		backend.updateTask(41, { status: "review" });
		await expect(inColumn(page, 41, "En revisión")).toBeVisible();
		await page.keyboard.press("Enter");
		const approve = page.locator(".tb-detail-state .tb-approve");
		await approve.focus();
		await page.keyboard.press("Enter");
		await expect(page.locator(".tb-decl")).toContainText("Terminado");
		await expect(approve).toHaveCount(0);
		await expect(page.locator(".tb-detail-title")).toBeFocused();
		// The detail: lost to another change (409).
		backend.updateTask(41, { status: "review" });
		await approve.focus();
		changedElsewhere(backend, 41, { status: "doing" });
		await page.keyboard.press("Enter");
		await expect(page.locator(".tb-conflict")).toBeInViewport();
		await expect(page.locator(".tb-detail-title")).toBeFocused();
		// The notice in the detail says it: no toast over it.
		await expect(app.toast(/No se aplicó/)).toHaveCount(0);
	});

	test("the focus survives a card rebuilt under the dialog that asks", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page);
		await card(page, 21)
			.getByRole("button", { name: /^Acciones de #21/ })
			.click();
		await menu(page).getByRole("menuitemradio", { name: "Terminado" }).click();
		const ask = page.getByRole("dialog", { name: "Terminar #21" });
		await expect(ask).toBeVisible();
		// Its derived part only: the version stays, the card's elements do not.
		const m = backend.addAcpMessage({
			id: 950,
			to_id: "arq",
			body: "@arq mirá esto",
			state: "uncertain",
			finished_at: new Date().toISOString(),
			project_id: WEB,
			conversation_id: CONV_IDS.ui,
			task_id: 21,
		});
		backend.pushAcp({ type: "message", message: m });
		await expect(card(page, 21)).toContainText("ejecución interrumpida");
		await ask.getByRole("button", { name: "Terminar" }).click();
		await expect(inColumn(page, 21, "Terminado")).toBeVisible();
		await expect(card(page, 21).getByRole("link")).toBeFocused();
	});

	test("a conflict shows at once, wherever the detail was scrolled to", async ({
		app,
		backend,
		page,
	}) => {
		await page.setViewportSize({ width: app.mobile ? 390 : 1280, height: 420 });
		await open(app, backend, page, `${BOARD}/23`);
		changedElsewhere(backend, 23, { status: "doing" });
		const alta = page
			.getByRole("group", { name: "Prioridad" })
			.getByRole("button", { name: "Alta" });
		await page.locator(".tb-detail-body").evaluate((b) => {
			b.scrollTop = 120;
		});
		await alta.evaluate((b) => (b as HTMLButtonElement).click());
		await expect(page.locator(".tb-conflict strong")).toBeInViewport();
	});

	test("a phone: a double tap on ⋯ never chooses from the menu it opens", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the phone's menu");
		test.setTimeout(90_000);
		await open(app, backend, page);
		for (const height of [664, 844]) {
			await page.setViewportSize({ width: 390, height });
			// The middle of the screen and under it: the least room for the menu.
			for (const id of [21, 22, 23, 24, 31, 32, 40, 41])
				for (const off of [0, 120]) {
					const more = card(page, id).getByRole("button", { name: /^Acciones de/ });
					await more.evaluate((e, o) => {
						const s = document.querySelector(".tb-scroll")!;
						s.scrollTop += e.getBoundingClientRect().top - (innerHeight / 2 + o);
					}, off);
					const r = (await more.boundingBox())!;
					const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
					await page.touchscreen.tap(x, y);
					await expect(menu(page)).toBeVisible();
					await page.waitForTimeout(120);
					await page.touchscreen.tap(x, y);
					await page.waitForTimeout(150);
					const at = `#${id} +${off} at ${height}`;
					expect(backend.taskWrites, at).toEqual([]);
					await expect(page.locator('[role="dialog"]:visible'), at).toHaveCount(0);
					await expect(page, at).toHaveURL(new RegExp(`${BOARD}$`));
					if (await menu(page).count()) await page.keyboard.press("Escape");
					await expect(menu(page)).toHaveCount(0);
				}
		}
	});

	test("a phone: 44 px to touch", async ({ app, backend, page }) => {
		test.skip(!app.mobile, "the phone's targets");
		await open(app, backend, page);
		changedElsewhere(backend, 41, { status: "doing" });
		await approve41(page).click();
		for (const b of await page.locator(".tb-conflict-acts .btn").all())
			expectMinPx((await b.boundingBox())?.height, 44);
		for (const b of await page.locator(".tb-fields .tb-open, .tb-fields dd").all())
			expectMinPx((await b.boundingBox())?.height, 44);
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const chip = page.locator("button.acp-task-chip").first();
		await expect(chip).toBeVisible();
		await chip.evaluate((c) => c.scrollIntoView({ block: "center" }));
		// 12 px over and under its text's line is still the chip.
		const hits = await chip.evaluate((c) => {
			const r = c.getBoundingClientRect();
			const x = r.left + r.width / 2;
			return [r.top - 12, r.bottom + 12].map((y) => document.elementFromPoint(x, y) === c);
		});
		expect(hits).toEqual([true, true]);
		expectMinPx(await chip.evaluate((c) => c.getBoundingClientRect().height + 2 * 14), 44);
	});

	test("a double click on «Aprobar» that loses does not repeat itself", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/41`);
		changedElsewhere(backend, 41, { status: "doing" });
		await page.locator(".tb-detail-state .tb-approve").click();
		const box = page.locator(".tb-conflict");
		// At once, as the second click of a double one would land.
		await box
			.getByRole("button", { name: /^Repetir/ })
			.evaluate((b) => (b as HTMLButtonElement).click());
		await page.waitForTimeout(700);
		expect(backend.taskWrites).toHaveLength(1);
		await expect(box).toBeVisible();
	});

	test("409 after leaving the board: the person stays where they went, the choice waits", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/41`);
		changedElsewhere(backend, 41, { status: "doing" });
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		backend.override = async (method) => {
			if (method === "PATCH") await held;
			return false;
		};
		await page.locator(".tb-detail-state .tb-approve").click();
		await page.evaluate((h) => {
			location.hash = h;
		}, `#/projects/${WEB}/c/${CONV_IDS.ci}`);
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		const entries = await page.evaluate(() => history.length);
		release();
		const toast = app.toast("No se aplicó «Aprobar · Terminado»: la tarea #41 cambió antes.");
		await expect(toast).toBeVisible();
		await expect(page).toHaveURL(new RegExp(`/c/${CONV_IDS.ci}$`));
		expect(await page.evaluate(() => history.length)).toBe(entries);
		await toast.getByRole("button", { name: "Ver" }).click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/41$`));
		await expect(page.locator(".tb-conflict")).toContainText("@qa movió a En progreso");
		expect(backend.taskWrites).toHaveLength(1);
	});

	test("«Reasignar» from a menu left open over a change goes with the version it showed", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page);
		await card(page, 40)
			.getByRole("button", { name: /^Acciones de #40/ })
			.click();
		await expect(menu(page)).toBeVisible();
		backend.addTaskEvent(40, "dev", "assigned", { assignee: ["arq", "dev"] });
		backend.updateTask(40, { assignee: "dev" });
		await expect(card(page, 40)).toContainText("@dev");
		await menu(page).getByRole("menuitem", { name: "Reasignar…" }).click();
		const d = page.getByRole("dialog", { name: "Reasignar #40" });
		await d.getByRole("radio", { name: /@qa/ }).check();
		await d.getByRole("button", { name: "Reasignar" }).click();
		await expect(page.locator(".tb-conflict")).toContainText("@dev reasignó de @arq a @dev");
		expect(backend.taskWrites).toEqual([{ id: 40, version: 1, assignee: "qa" }]);
		expect(backend.acpTasks.find((t) => t.id === 40)!.assignee).toBe("dev");
	});

	test("409 again on the repeat; then «Dejarlo así» writes nothing", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/23`);
		changedElsewhere(backend, 23, { status: "doing" });
		const prio = page.getByRole("group", { name: "Prioridad" });
		await prio.getByRole("button", { name: "Alta" }).click();
		const box = page.locator(".tb-conflict");
		await expect(box).toContainText("Tu cambio («Prioridad Alta») no se aplicó");
		await page.waitForTimeout(600);
		changedElsewhere(backend, 23, { status: "review" });
		await box.getByRole("button", { name: "Repetir: Prioridad Alta" }).click();
		await expect(box).toContainText("@qa movió a En revisión");
		await box.getByRole("button", { name: "Dejarlo así" }).click();
		await expect(box).toHaveCount(0);
		await expect(page.locator(".tb-detail-title")).toBeFocused();
		await expect(page.locator(".tb-decl")).toContainText("En revisión");
		await expect(prio.getByRole("button", { name: "Normal" })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		expect(backend.taskWrites.map((w) => w.version)).toEqual([1, 2]);
	});

	test("a lost answer is said, read again and never repeated", async ({ app, backend, page }) => {
		await open(app, backend, page);
		backend.override = async (method, path, route) => {
			if (method !== "PATCH" || path !== "/acp/tasks/40") return false;
			backend.taskWrites.push({ lost: true });
			await route.abort();
			return true;
		};
		await card(page, 40)
			.getByRole("button", { name: /^Acciones de #40/ })
			.click();
		await menu(page).getByRole("menuitemradio", { name: "En progreso" }).click();
		await expect(app.toast(/No se pudo confirmar «Mover a En progreso»/)).toBeVisible();
		await page.waitForTimeout(500);
		expect(backend.taskWrites).toEqual([{ lost: true }]);
		expect(
			backend.requests.filter((r) => r.method === "GET" && r.path === "/acp/tasks/40"),
		).toHaveLength(1);
	});

	test("raise a goal's budget: its spend, ×2 and its spent task in one send (I-14)", async ({
		app,
		backend,
		page,
	}) => {
		backend.taskSpend.set(30, { work: 96, coordination: 18, waits: 35, other: 1 });
		await open(app, backend, page);
		// «Te esperan»: the fourth row, past «Ver N más» (two shown).
		await page.locator(".tb-wait").getByRole("button", { name: "Ver 3 más" }).click();
		await page.getByRole("button", { name: "Ampliar «Optimización de CI»" }).click();
		const d = page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" });
		await expect(d.locator(".tb-budget-sub")).toHaveText("#30 · agotado");
		await expect(d.locator(".tb-budget-used")).toHaveText("Usados 150 de 150 pedidos");
		const spend = d.locator(".tb-spend-list");
		await expect(spend.locator("dt")).toHaveText([
			"Trabajo pedido",
			"Coordinación (avisos)",
			"Esperas y CI",
			"Sin detalle",
		]);
		await expect(spend.locator(".tb-spend-n")).toHaveText(["96", "18", "35", "1"]);
		await expect(d).toContainText("Los reintentos no cuentan.");
		await expect(d.getByRole("radio")).toHaveCount(3);
		for (const name of ["+75 (+50 %)", "+150 (×2)", "Otro…"])
			await expect(d.getByRole("radio", { name })).not.toBeChecked();
		await expect(d.getByRole("radio").first()).toBeFocused();
		await expect(d.getByRole("button", { name: /^Ampliar/ })).toBeDisabled();
		const tick = d.getByRole("checkbox", {
			name: "#32 Dividir la suite e2e en shards: su tope propio también está agotado (40/40) → +40",
		});
		await expect(tick).toBeChecked();
		await d.getByRole("radio", { name: "+150 (×2)" }).check();
		await expect(d.locator(".tb-budget-sum")).toHaveText("El tope pasa de 150 a 300; quedan 150.");
		await d.getByRole("button", { name: "Ampliar +150 y 1 tarea" }).dblclick();
		await expect(d).toHaveCount(0);
		await expect(app.toast("#30: tope 300, quedan 150 pedidos · #32: tope 80")).toBeVisible();
		expect(backend.taskWrites).toEqual([
			{ id: 30, add: 150, scope: "goal", also: [{ id: 32, add: 40, scope: "task" }] },
		]);
		expect(sends(backend)).toBe(0);
		// Both spent rows of «Te esperan» are gone.
		await expect(page.getByRole("button", { name: "Ampliar «Optimización de CI»" })).toHaveCount(0);
		await expect(page.locator(".tb-wait")).not.toContainText("se gastaron");
	});

	test("«Otro…»: out of range keeps the button off; 37 is said", async ({ app, backend, page }) => {
		await open(app, backend, page, `${BOARD}/30`);
		await page.locator(".tb-budget-line").getByRole("button", { name: "Ampliar" }).click();
		const d = page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" });
		await d.getByRole("radio", { name: "Otro…" }).check();
		const field = d.getByRole("textbox", { name: "Cuántos pedidos sumar" });
		await expect(field).toBeFocused();
		await expect(field).toHaveAttribute("inputmode", "numeric");
		const ok = d.getByRole("button", { name: /^Ampliar/ });
		for (const bad of ["0", "10001", "2.5"]) {
			await field.fill(bad);
			await expect(d).toContainText("Entre 1 y 10.000.");
			await expect(ok).toBeDisabled();
		}
		await field.fill("37");
		await expect(d).not.toContainText("Entre 1 y 10.000.");
		await expect(d.locator(".tb-budget-sum")).toHaveText("El tope pasa de 150 a 187; quedan 37.");
		// The spent task unticked: only the root.
		await d.getByRole("checkbox").uncheck();
		await ok.click();
		await expect(d).toHaveCount(0);
		expect(backend.taskWrites).toEqual([{ id: 30, add: 37, scope: "goal" }]);
	});

	test("raise a task's own budget; its goal, spent too, is ticked in the same decision", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/32`);
		await page.locator(".tb-fields").getByRole("button", { name: "Ampliar" }).click();
		const d = page.getByRole("dialog", {
			name: "Ampliar los pedidos de «#32 Dividir la suite e2e en shards»",
		});
		const root = d.getByRole("checkbox", {
			name: "#30 Optimización de CI: su presupuesto también está agotado (150/150) → +150",
		});
		await expect(root).toBeChecked();
		await d.getByRole("radio", { name: "+20 (+50 %)" }).check();
		await expect(d.getByRole("button", { name: "Ampliar +20 y la épica" })).toBeEnabled();
		await root.uncheck();
		await d.getByRole("button", { name: "Ampliar +20" }).click();
		await expect(page.locator(".tb-fields")).toContainText("40 de 60 propios");
		expect(backend.taskWrites).toEqual([{ id: 32, add: 20, scope: "task" }]);
	});

	test("nothing is sent until the limit was read again; a spend that cannot be read hides only itself", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/30`);
		// Two open; the done one folded.
		await expect(page.locator(".tb-child")).toHaveCount(2);
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		backend.spendFails = true;
		backend.override = async (method, path) => {
			if (method === "GET" && path === "/acp/tasks/30") await held;
			return false;
		};
		await page.locator(".tb-budget-line").getByRole("button", { name: "Ampliar" }).click();
		const d = page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" });
		await expect(d).toContainText("Leyendo en qué se gastó…");
		await d.getByRole("radio", { name: "+75 (+50 %)" }).check();
		const ok = d.getByRole("button", { name: "Ampliar +75 y 1 tarea" });
		await expect(ok).toBeDisabled();
		release();
		await expect(ok).toBeEnabled();
		await expect(d).toContainText("No se pudo leer el detalle del gasto.");
		await ok.click();
		await expect(page.locator(".tb-budget-line")).toContainText("150 de 225");
	});

	test("a budget whose answer is lost: every limit read again before another try", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/30`);
		backend.override = async (method, path, route) => {
			if (method !== "POST" || path !== "/acp/tasks/30/budget") return false;
			// Both were added; the answer never arrives.
			const t = (id: number) => backend.acpTasks.find((x) => x.id === id)!;
			t(30).budget!.limit += 75;
			t(32).taskBudget.limit += 40;
			backend.taskWrites.push({ lost: true });
			await route.abort();
			return true;
		};
		await page.locator(".tb-budget-line").getByRole("button", { name: "Ampliar" }).click();
		const d = page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" });
		await d.getByRole("radio", { name: "+75 (+50 %)" }).check();
		await d.getByRole("button", { name: "Ampliar +75 y 1 tarea" }).click();
		await expect(d).toContainText(
			"No sabemos si se amplió (#30: antes era 150, ahora es 225; #32: antes era 40, ahora es 80). Si ya está, cancelá; repetirlo suma otra vez.",
		);
		await expect(d.locator(".tb-budget-used")).toHaveText("Usados 150 de 225 pedidos");
		await expect(d.getByRole("button", { name: /^Ampliar/ })).toBeDisabled();
		for (const r of await d.getByRole("radio").all()) await expect(r).not.toBeChecked();
		await page.waitForTimeout(400);
		expect(backend.taskWrites).toEqual([{ lost: true }]);
		await d.getByRole("button", { name: "Cancelar" }).click();
		await expect(d).toHaveCount(0);
	});

	test("the menus and dialogs send nothing to the terminal nor open a topic's message", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, page, `${BOARD}/21`);
		const frames = backend.terminalSockets.flatMap((s) => s.sent).length;
		await page.getByRole("button", { name: "Acciones de la tarea" }).click();
		await expect(menu(page)).toBeVisible();
		await page.keyboard.press("Escape");
		// That Escape was the menu's: the detail stays.
		await expect(page.locator(DETAIL)).toBeVisible();
		await page.getByRole("button", { name: "Reasignar" }).click();
		await page.keyboard.press("Escape");
		await expect(page.locator(DETAIL)).toBeVisible();
		expect(backend.terminalSockets.flatMap((s) => s.sent).length).toBe(frames);
		expect(backend.taskWrites).toEqual([]);
	});
});

// #325 / #326: a row's ⋯ shows whole when the viewport can hold it (on
// either side of its row or moved to fit), and its labels fit, at the larger
// text sizes too — for every card of the board, wherever it sits.
for (const size of ["large", "xlarge"] as const) {
	test(`the cards' ⋯ at text size ${size}: every item shown whole, no scroll, no label cut`, async ({
		app,
		backend,
		page,
	}) => {
		await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size);
		await open(app, backend, page);
		const cards = page.locator(".tb-card");
		const n = await cards.count();
		expect(n).toBeGreaterThan(5);
		for (let i = 0; i < n; i++) {
			const c = cards.nth(i);
			await c.scrollIntoViewIfNeeded();
			const more = c.getByRole("button", { name: /^Acciones de #/ });
			await more.click();
			const m = menu(page);
			await expect(m).toBeVisible();
			const geo = await m.evaluate((card) => {
				const vh = window.visualViewport?.height ?? window.innerHeight;
				const r = card.getBoundingClientRect();
				const items = [...card.querySelectorAll<HTMLElement>(".actions-menu-item")];
				const lastItem = items[items.length - 1]!.getBoundingClientRect();
				const cut = [...card.querySelectorAll<HTMLElement>(".actions-menu-item-title")]
					.filter((t) => t.scrollWidth > t.clientWidth)
					.map((t) => t.textContent);
				return {
					fitsViewport: r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= window.innerWidth,
					scrolls: card.scrollHeight > card.clientHeight,
					lastInside: lastItem.bottom <= r.bottom,
					cut,
				};
			});
			const task = await c.getAttribute("data-task");
			expect(geo, `#${task}`).toEqual({
				fitsViewport: true,
				scrolls: false,
				lastInside: true,
				cut: [],
			});
			if (!app.mobile) {
				// Never over the ⋯ that opened it.
				const b = (await more.boundingBox())!;
				const r = (await m.boundingBox())!;
				const overlaps =
					b.x < r.x + r.width &&
					r.x < b.x + b.width &&
					b.y < r.y + r.height &&
					r.y < b.y + b.height;
				expect(overlaps, `#${task}`).toBe(false);
			}
			await app.escape();
			await expect(m).toHaveCount(0);
		}
	});
}
