import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * A task's and a goal's detail (4B F2): over the board, its address, the way
 * back, what it says and where it leads, and the topic's chips to it.
 */
const WEB = PROJECT_IDS.web;
const BOARD = `#/projects/${WEB}/tasks`;
const DETAIL = ".tb-detail";
const card = (page: Page, id: number) => page.locator(`.tb-card[data-task="${id}"]`);
const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

async function open(
	app: App,
	backend: MockBackend,
	hash: string,
	before?: () => void,
): Promise<void> {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableTaskDetails();
	before?.();
	await app.login("alice", hash);
}

/** The way out of the detail: ✕ beside the board, ‹ on a phone. */
const closeBtn = (app: App, page: Page) =>
	app.mobile
		? page.locator("#header-project .tb-detail-back")
		: page.getByRole("button", { name: "Cerrar el detalle" });

test.describe("task detail", () => {
	test("from a card and back: the address, the focus, the board's place", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, BOARD);
		await expect(card(page, 41)).toBeAttached();
		await card(page, 41).scrollIntoViewIfNeeded();
		const place = await page.locator(".tb-scroll").evaluate((e) => e.scrollTop);
		await card(page, 41).locator(".tb-open").click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/41$`));
		await expect(page.locator(".tb-detail-title")).toHaveText(
			"#41 Contraste de los chips de estado",
		);
		await expect(page.locator(".tb-detail-title")).toBeFocused();
		if (!app.mobile) await expect(card(page, 41)).toHaveClass(/is-open/);
		await closeBtn(app, page).click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
		await expect(page.locator(DETAIL)).toHaveCount(0);
		await expect(card(page, 41).locator(".tb-open")).toBeFocused();
		expect(await page.locator(".tb-scroll").evaluate((e) => e.scrollTop)).toBe(place);
		// Back / Forward do the same.
		await page.goForward();
		await expect(page.locator(DETAIL)).toBeVisible();
		await page.goBack();
		await expect(page.locator(DETAIL)).toHaveCount(0);
		// Esc closes it (never a dialog's Esc).
		await card(page, 40).locator(".tb-open").click();
		await expect(page.locator(".tb-detail-title")).toContainText("#40");
		await page.locator(".tb-detail-title").press("Escape");
		await expect(page.locator(DETAIL)).toHaveCount(0);
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
	});

	test("a task: declared state, «Ahora», data, links and history", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, `${BOARD}/21`);
		const d = page.locator(DETAIL);
		await expect(d.locator(".tb-detail-state")).toContainText("En progreso");
		await expect(d.locator(".tb-detail-stamp")).toHaveText("declarado por @dev · 10:20");
		const now = d.locator(".tb-sec", { hasText: "Ahora" });
		await expect(now).toContainText("no cambia el estado");
		await expect(now).toContainText("@dev trabajando en «Mejoras del backend» desde 10:11");
		await expect(now).toContainText("trabajo ⎇ oauth-callback activo");
		const fields = d.locator(".tb-fields");
		await expect(fields).toContainText("Responsable");
		await expect(fields).toContainText("@qa");
		await expect(fields).toContainText("Alta");
		await expect(d.locator(".tb-path")).toContainText("Login con OAuth");
		await expect(fields).toContainText("6 de 40 propios");
		await expect(d).toContainText("Intercambio del código");
		// The last 5 of 6, then all.
		const entries = d.locator(".tb-history li");
		await expect(entries).toHaveCount(5);
		await expect(entries.first()).toContainText("@dev desbloqueó la tarea");
		await d.getByRole("button", { name: "Ver todo (6)" }).click();
		await expect(entries).toHaveCount(6);
		await expect(entries.last()).toContainText("@arq creó la tarea y la asignó a @dev");
		// Where its goal was asked: the topic, at the message.
		await d.getByRole("button", { name: /donde se pidió/ }).click();
		await expect(page).toHaveURL(new RegExp(`/c/${CONV_IDS.backend}$`));
		await expect(page.locator("#project-view .acp-post")).toContainText("login con OAuth");
		await page.goBack();
		await expect(d).toBeVisible();
		// Its run, in the topic; its work, in Herramientas.
		await d.getByRole("button", { name: /^Ver en el tema/ }).click();
		await expect(page).toHaveURL(new RegExp(`/c/${CONV_IDS.backend}$`));
		await page.goBack();
		await d
			.getByRole("button", { name: "Abrir el trabajo oauth-callback en Herramientas" })
			.click();
		await expect(page).toHaveURL(/\/tools\/dev\/oauth-callback\/git$/);
		expect(app.errors).toEqual([]);
	});

	test("«Ahora» names a run that outlived a reassignment", async ({ app, backend, page }) => {
		await open(app, backend, `${BOARD}/21`);
		const now = page.locator(DETAIL).locator(".tb-sec", { hasText: "Ahora" });
		await expect(now).toContainText("@dev trabajando");
		await expect(now).not.toContainText("antes de la reasignación");
		backend.updateTask(21, { assignee: "arq" });
		await expect(now).toContainText("@dev sigue con una ejecución de antes de la reasignación");
	});

	test("a goal: its budget and its tasks by state; into one and up again", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, `${BOARD}/30`);
		const d = page.locator(DETAIL);
		await expect(page.locator(".tb-crumb")).toHaveText("Épica");
		await expect(d.locator(".tb-sec", { hasText: "Presupuesto" }).first()).toContainText(
			"Agotado: 150 de 150",
		);
		await expect(d).toContainText("Contiene (3)1 de 3");
		// The open ones; the done one folded until asked for (#1022 §6.4).
		await expect(d.locator(".tb-child .tb-open")).toHaveText([
			"Cache de dependencias en CI",
			"Dividir la suite e2e en shards",
		]);
		await d.getByRole("button", { name: "1 terminada" }).click();
		await expect(d.locator(".tb-child .tb-open")).toHaveText([
			"Cache de dependencias en CI",
			"Dividir la suite e2e en shards",
			"Medir tiempos actuales del pipeline",
		]);
		await expect(d.locator(".tb-history")).toContainText(
			"Presupuesto agotado (150/150): se rechazó un pedido de @dev",
		);
		await d.locator(".tb-child .tb-open").first().click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/31$`));
		await expect(page.locator(".tb-crumb")).toHaveText("Tarea");
		await expect(page.locator(".tb-path")).toContainText("Optimización de CI");
		await d.locator(".tb-path .tb-open").click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/30$`));
	});

	test("contradiction, dependency and a PR link", async ({ app, backend, page }) => {
		await open(app, backend, `${BOARD}/25`, () =>
			backend.acpTasks
				.find((t) => t.id === 23)!
				.links.push(backend.link("pr", "https://github.com/acme/app/pull/812")),
		);
		const d = page.locator(DETAIL);
		await expect(d).toContainText("El estado no se corrige solo");
		await page.goto(`/${BOARD}/23`);
		await expect(d.locator(".tb-detail-flags")).toContainText("Depende de #21 (en progreso)");
		const pr = d.getByRole("link", { name: "PR #812 en GitHub (pestaña nueva)" });
		await expect(pr).toHaveAttribute("href", "https://github.com/acme/app/pull/812");
		await expect(pr).toHaveAttribute("rel", /noopener/);
		await d.locator(".tb-relations .tb-open").click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/21$`));
	});

	test("live: a write by someone else shows, with its history entry", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, `${BOARD}/21`);
		const d = page.locator(DETAIL);
		await expect(d.locator(".tb-history li").first()).toContainText("desbloqueó");
		backend.addTaskEvent(21, "dev", "status", { status: ["doing", "review"] });
		backend.updateTask(21, { status: "review" });
		await expect(d.locator(".tb-decl")).toContainText("En revisión");
		await expect(d.locator(".tb-history li").first()).toContainText("@dev movió a En revisión");
	});

	test("a slow read never brings back an older history", async ({ app, backend, page }) => {
		await open(app, backend, `${BOARD}/21`);
		const first = page.locator(`${DETAIL} .tb-history li`).first();
		await expect(first).toContainText("desbloqueó");
		// What was read before the change, answered after everything else.
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		let reads = 0;
		backend.override = async (method, path, route) => {
			if (method !== "GET" || path !== "/acp/tasks/21" || ++reads > 1) return false;
			const old = JSON.stringify({
				task: backend.acpTasks.find((t) => t.id === 21),
				parent: backend.acpTasks.find((t) => t.id === 20),
				children: [],
				events: backend.taskEvents.get(21),
			});
			await held;
			await route.fulfill({ status: 200, contentType: "application/json", body: old });
			return true;
		};
		backend.updateTask(21, { priority: "low" });
		await expect.poll(() => reads).toBe(1);
		backend.addTaskEvent(21, "dev", "status", { status: ["doing", "review"] });
		backend.updateTask(21, { status: "review" });
		await page.waitForTimeout(800);
		release();
		await expect(first).toContainText("@dev movió a En revisión");
		await page.waitForTimeout(500);
		await expect(first).toContainText("@dev movió a En revisión");
		expect(reads).toBe(2);
	});

	test("a done task no page has read yet; one that does not exist", async ({
		app,
		backend,
		page,
	}) => {
		backend.taskDonePage = 1;
		await open(app, backend, `${BOARD}/33`);
		await expect(page.locator(".tb-detail-title")).toContainText("Medir tiempos actuales");
		await expect(page.locator(".tb-crumb")).toHaveText("Tarea");
		await expect(page.locator(".tb-path")).toContainText("Optimización de CI");
		await page.goto(`/${BOARD}/999`);
		await expect(page.locator(".tb-detail-title")).toHaveText("Esta tarea ya no existe");
		await page.getByRole("button", { name: "Volver al tablero" }).click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
		await expect(card(page, 21)).toBeVisible();
	});

	test("a topic: a message's chip and the goal it originated lead to the board", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const chip = page.locator("#project-view .acp-task-chip");
		await expect(chip).toContainText("#21 Callback OAuth en el backend");
		const pill = page.locator(".ps-goal-pill");
		await expect(pill).toHaveAccessibleName(
			"Épica Login con OAuth, 1/5 terminadas: abrir en el tablero",
		);
		await expect(pill).toContainText("1/5");
		// The whole board is one read, shared: the titles, the pill and the board itself.
		const reads = () => backend.requests.filter((r) => /^\/acp\/tasks\?/.test(r.path)).length;
		expect(reads()).toBe(1);
		backend.updateTask(21, { title: "Callback OAuth (PKCE)" });
		await expect(chip).toContainText("#21 Callback OAuth (PKCE)");
		await chip.click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/21$`));
		await expect(page.locator(".tb-detail-title")).toContainText("Callback OAuth (PKCE)");
		expect(reads()).toBe(1);
		if (app.mobile) {
			await page.getByRole("link", { name: "Volver a la conversación" }).click();
			await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		} else {
			await closeBtn(app, page).click();
			await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
			await page.goBack();
		}
		await page.locator(".ps-goal-pill").click();
		await expect(page).toHaveURL(new RegExp(`${BOARD}/20$`));
	});

	// #329: on a phone the goal's pill is on the header's second line, after the project's
	// name, and the title has the first line's whole width — cut with …, never moving a button.
	for (const [width, size, long] of [
		[390, "large", false],
		[390, "large", true],
		[360, "xlarge", true],
	] as const) {
		test(`a phone at ${width} px with ${size}${long ? ", a 120-character title" : ""}: the topic's header`, async ({
			app,
			backend,
			page,
		}) => {
			test.skip(!app.mobile, "the phone's header");
			await page.setViewportSize({ width, height: 844 });
			await page.addInitScript((v) => localStorage.setItem("st:text-size", v), size);
			const title = long ? `Mejoras del backend ${"y algo más ".repeat(10)}`.slice(0, 120) : "";
			await open(app, backend, `#/projects/${WEB}/c/${CONV_IDS.backend}`, () => {
				if (!long) return;
				const c = backend.acpConversations.find((x) => x.id === CONV_IDS.backend);
				if (c) c.title = title;
			});
			const head = page.locator("#header-project .ps-topic-head");
			const pill = head.locator(".ps-goal-pill");
			await expect(pill).toContainText("1/5");
			const t = head.locator("#ps-topic-title");
			const box = async (l: import("@playwright/test").Locator) => {
				const b = await l.boundingBox();
				if (!b) throw new Error("not laid out");
				return b;
			};
			const [tb, sb, pb, mb, back] = await Promise.all([
				box(t),
				box(head.locator(".ps-topic-sub")),
				box(pill),
				box(head.locator(".pv-menu-btn")),
				box(head.locator(".ps-back")),
			]);
			// The pill: on the second line, right after the project's name.
			expect(pb.y).toBeGreaterThanOrEqual(tb.y + tb.height - 2);
			expect(pb.x).toBeGreaterThanOrEqual(sb.x + sb.width - 1);
			expect(pb.x - (sb.x + sb.width)).toBeLessThanOrEqual(8);
			// The title: from ‹ to ⋯, the line's whole width.
			expect(tb.x).toBeLessThanOrEqual(back.x + back.width + 4);
			expect(mb.x - (tb.x + tb.width)).toBeLessThanOrEqual(4);
			// Every control stays on screen; a long title is cut, not wrapped.
			const vw = page.viewportSize()?.width ?? width;
			for (const sel of ["#inbox-btn", "#search-btn"]) {
				const b = await box(page.locator(sel));
				expect(b.x + b.width).toBeLessThanOrEqual(vw);
			}
			expect(mb.x + mb.width).toBeLessThanOrEqual(vw);
			if (long) {
				await expect(t).toHaveText(title);
				expect(await t.evaluate((e) => e.scrollWidth > e.clientWidth)).toBe(true);
				expect(tb.height).toBeLessThan(40);
			}
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
				),
			).toBeLessThanOrEqual(0);
		});
	}

	test("the board's first read, naming a topic's chips, does not move its reader", async ({
		app,
		backend,
		page,
	}) => {
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		backend.override = async (_m, path) => {
			if (/^\/acp\/tasks\?/.test(path)) await held;
			return false;
		};
		await open(app, backend, `#/projects/${WEB}/c/${CONV_IDS.backend}`, () => {
			// Long titles: on a phone, named chips wrap and their rows grow.
			backend.acpTasks.find((t) => t.id === 22)!.title =
				"Pantalla de login, estados de error, sesión vencida y cuenta sin permiso";
			for (let i = 1; i <= 24; i++)
				backend.addAcpMessage({
					from_id: "arq",
					to_id: "dev",
					body: `consulta ${i}: ¿lo tomás?`,
					state: "done",
					result_text: `respuesta ${i}`,
					project_id: WEB,
					conversation_id: CONV_IDS.backend,
					// Delegations of a message of the person's not loaded: read
					// whole, never in a run between agents (#442).
					depth: 1,
					root_id: 99_999,
					created_at: at(700 + i),
					finished_at: at(700 + i),
					task_id: i % 2 ? 22 : 24,
				});
		});
		const thread = page.locator("#project-view .ps-topic .acp-chat-thread");
		const row = thread.locator(":scope > *", { hasText: "consulta 14:" });
		await expect(row.locator(".acp-task-chip")).toHaveText("#24");
		await row.evaluate((e) => {
			const t = e.parentElement!;
			t.style.scrollBehavior = "auto";
			t.scrollTop += e.getBoundingClientRect().top - t.getBoundingClientRect().top - 20;
		});
		const top = () =>
			row.evaluate((e) =>
				Math.round(e.getBoundingClientRect().top - e.parentElement!.getBoundingClientRect().top),
			);
		await expect.poll(top).toBe(20);
		await page.waitForTimeout(200);
		const before = await thread.evaluate((t) => t.scrollHeight);
		release();
		await expect(row.locator(".acp-task-chip")).toContainText("#24 Registrar la app");
		await expect(page.locator(".ps-goal-pill")).toBeVisible();
		await page.waitForTimeout(300);
		// The case is real where rows above grew; the reader's row stays put.
		if (app.mobile) expect(await thread.evaluate((t) => t.scrollHeight)).toBeGreaterThan(before);
		expect(Math.abs((await top()) - 20)).toBeLessThanOrEqual(1);
	});

	test("a malformed PR address is only named; the detail still shows", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, backend, `${BOARD}/23`, () =>
			backend.acpTasks.find((t) => t.id === 23)!.links.push(backend.link("pr", "https://%")),
		);
		await expect(page.locator(".tb-links")).toContainText("PR");
		await expect(page.locator(".tb-links a[target]")).toHaveCount(0);
		await expect(page.locator(".tb-history li")).toHaveCount(1);
	});

	test("a project with no tasks reads no board in its topics", async ({ app, backend, page }) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ci}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		await page.waitForTimeout(500);
		expect(backend.requests.filter((r) => /^\/acp\/tasks\?/.test(r.path))).toEqual([]);
		await expect(page.locator(".ps-goal-pill")).toBeHidden();
	});

	test("an open question: its words, and «Responder» goes to Pendientes", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpQuestions.push({
			id: 70,
			agent: "arq",
			message_id: 902,
			request: JSON.stringify({ message: "¿Cuenta de la organización o una nueva?" }),
			state: "open",
			answer: null,
			created_at: at(720),
			answered_at: null,
			delivered_at: null,
			note: null,
		});
		await open(app, backend, `${BOARD}/24`);
		const d = page.locator(DETAIL);
		await expect(d).toContainText(
			"@arq espera tu respuesta: «¿Cuenta de la organización o una nueva?»",
		);
		await d.getByRole("button", { name: /^Responder/ }).click();
		await expect(page.locator(".acp-inbox-card")).toBeVisible();
		// That question, open and with the focus — not Pendientes in general.
		const asked = page.locator('.acp-inbox-card [data-question="70"]');
		await expect(asked).not.toHaveClass(/is-folded/);
		await expect(asked).toContainText("¿Cuenta de la organización o una nueva?");
		await expect(asked.locator(":focus")).toHaveCount(1);
		// That Esc is Pendientes': the detail stays.
		await page.keyboard.press("Escape");
		await expect(page.locator(".acp-inbox-card")).toBeHidden();
		await expect(d).toBeVisible();
	});
});
