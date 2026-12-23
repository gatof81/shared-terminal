import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";
import { expectMinPx } from "./px.js";

// QA pass of #150 (message templates): what message-templates.spec.ts does not cover.

const topic = (c: string) => `#/projects/${PROJECT_IDS.web}/c/${c}`;
const P = "#project-view .ps-topic";
const INPUT = `${P} .acp-chat-input`;
const MENU = '[role="menu"].action-menu';

async function go(page: Page, c: string) {
	await page.evaluate((h) => {
		location.hash = h;
	}, topic(c));
	await expect(page).toHaveURL(new RegExp(c));
	await expect(page.locator(INPUT)).toBeEnabled();
}

test.describe("qa: message templates", () => {
	test.beforeEach(({ backend }) => {
		backend.enableAcp();
		backend.enableConversations();
		backend.enableWorks();
		backend.seedMessageTemplates();
	});

	test("topic switch with the menu open inserts nothing anywhere", async ({ app, page }) => {
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		await expect(input).toBeEnabled();
		await input.fill("Borrador A");
		await page.locator(`${P} .acp-tpl-btn`).click();
		const menu = page.locator(MENU);
		await expect(menu).toBeVisible();
		await page.evaluate((h) => {
			location.hash = h;
		}, topic(CONV_IDS.ci));
		await expect(page).toHaveURL(new RegExp(CONV_IDS.ci));
		// The menu may stay open over topic B; picking from it must insert nothing.
		if (await menu.isVisible())
			await menu.getByRole("menuitem", { name: /Resumen del día/ }).click();
		await expect(input).toBeEnabled();
		await expect(input).toHaveValue("");
		await go(page, CONV_IDS.backend);
		await expect(input).toHaveValue("Borrador A");
		expect(app.errors).toEqual([]);
	});

	test("first read still in flight: tap, switch topic, the read lands — nothing goes in", async ({
		app,
		page,
	}) => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		await page.route("**/api/acp/message-templates", async (route) => {
			if (route.request().method() === "GET") await gate;
			await route.fallback();
		});
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		await expect(input).toBeEnabled();
		await input.fill("Borrador A");
		await page.locator(`${P} .acp-tpl-btn`).click();
		await go(page, CONV_IDS.ci);
		release();
		const menu = page.locator(MENU);
		await page.waitForTimeout(500);
		if (await menu.isVisible())
			await menu.getByRole("menuitem", { name: /Resumen del día/ }).click();
		await expect(input).toHaveValue("");
		await go(page, CONV_IDS.backend);
		await expect(input).toHaveValue("Borrador A");
	});

	test("the / list closes on a topic switch and does not follow into the next one", async ({
		app,
		page,
	}) => {
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		const list = page.locator(`${P} .acp-slash-menu`);
		await input.click();
		await input.pressSequentially("/re");
		await expect(list).toBeVisible();
		await go(page, CONV_IDS.ci);
		await expect(list).toBeHidden();
		await expect(input).toHaveValue("");
		await expect(input).not.toHaveAttribute("aria-activedescendant");
		await input.click();
		await input.press("Enter");
		await expect(input).toHaveValue("");
		await go(page, CONV_IDS.backend);
		await expect(input).toHaveValue("/re");
	});

	test("drafts stay per topic across button, / and undo", async ({ app, page }) => {
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		const btn = page.locator(`${P} .acp-tpl-btn`);
		await input.fill("A: ");
		await btn.click();
		await page
			.locator(MENU)
			.getByRole("menuitem", { name: /Resumen del día/ })
			.click();
		await expect(input).toHaveValue("A: Contame qué hiciste hoy y qué te falta.");
		await go(page, CONV_IDS.ci);
		await expect(input).toHaveValue("");
		await input.click();
		await input.pressSequentially("/revi");
		await input.press("Enter");
		await expect(input).toHaveValue("Revisá el PR ‹número› y decime qué hay que cambiar.");
		await go(page, CONV_IDS.ui);
		await expect(input).toHaveValue("");
		await go(page, CONV_IDS.backend);
		await expect(input).toHaveValue("A: Contame qué hiciste hoy y qué te falta.");
		await go(page, CONV_IDS.ci);
		await expect(input).toHaveValue("Revisá el PR ‹número› y decime qué hay que cambiar.");
		// Ctrl+Z in topic B never touches topic A's draft.
		await input.click();
		await input.press("ControlOrMeta+z");
		await expect(input).not.toHaveValue("Revisá el PR ‹número› y decime qué hay que cambiar.");
		await go(page, CONV_IDS.backend);
		await expect(input).toHaveValue("A: Contame qué hiciste hoy y qué te falta.");
	});

	test("INV-1: every template surface with an agent's terminal attached sends no frame", async ({
		app,
		page,
		backend,
	}) => {
		await app.login("alice", topic(CONV_IDS.ci));
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		const menu = page.locator(MENU);
		await page.locator('#project-view .acp-agent-id[data-agent="dev"]').first().click();
		await expect(menu).toBeVisible();
		await menu.getByRole("menuitem", { name: /^Terminal de la sesión/ }).click();
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sockets = backend.terminalSockets.length;
		const sock = backend.terminalSockets.find(
			(s) => s.sessionId === PROJECT_SESSION_IDS.developer2 && !s.closed,
		)!;
		const before = sock.sent.length;
		await page.locator(".tools-back").click();
		await expect(page.locator("#ps-topic-title")).toBeVisible();

		const input = page.locator(INPUT);
		const btn = page.locator(`${P} .acp-tpl-btn`);
		// Button menu → insert.
		await input.fill("Hola. ");
		await btn.click();
		await menu.getByRole("menuitem", { name: /Resumen del día/ }).click();
		// `/` list → insert; Escape.
		await input.press("Shift+Enter");
		await input.pressSequentially("/plan");
		await input.press("Enter");
		await input.press("Shift+Enter");
		await input.pressSequentially("/r");
		await input.press("Escape");
		// «Guardar este borrador…» → editor (full screen on a phone) → discard.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		const editor = page.locator(".mt-editor .modal-card");
		await expect(editor).toBeVisible();
		await editor.getByLabel("Nombre").fill("x");
		await app.escape();
		await page.getByRole("button", { name: "Descartar" }).click();
		await expect(editor).toBeHidden();
		// «Administrar plantillas ›» → Plantillas › Mensaje → editor → close both.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Administrar plantillas/ }).click();
		const modal = page.locator("#templates-modal");
		await expect(modal).toHaveClass(/open/);
		await modal.locator("#tpl-panel-message .mt-row .mt-open").first().click();
		await expect(editor).toBeVisible();
		await app.escape();
		await expect(editor).toBeHidden();
		await app.escape();
		await expect(modal).not.toHaveClass(/open/);
		// Back to the terminal.
		await page.goForward();
		await expect(page.locator(".tools-bar")).toBeVisible();
		await page.waitForTimeout(400);
		expect(backend.terminalSockets.length, "no new terminal socket").toBe(sockets);
		expect(sock.closed).toBe(false);
		expect(
			sock.sent.slice(before).map((f) => f.type),
			"no frame of any kind (no resize)",
		).toEqual([]);
		expect(app.errors).toEqual([]);
	});

	test("focus returns to the opener when each dialog closes", async ({ app, page }) => {
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		const btn = page.locator(`${P} .acp-tpl-btn`);
		const menu = page.locator(MENU);
		const editor = page.locator(".mt-editor .modal-card");
		const modal = page.locator("#templates-modal");
		const focusedDesc = () =>
			page.evaluate(() => {
				const a = document.activeElement as HTMLElement | null;
				return a ? `${a.tagName}.${a.className}#${a.id}` : "none";
			});

		// Menu → Escape → the button.
		await btn.click();
		await expect(menu).toBeVisible();
		await app.escape();
		await expect(menu).toBeHidden();
		await expect(btn, await focusedDesc()).toBeFocused();
		// Menu → a template → the field.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Resumen del día/ }).click();
		await expect(input).toBeFocused();
		// Menu → «Guardar este borrador…» → Cancelar → the button.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		await expect(editor).toBeVisible();
		await expect(editor.getByLabel("Nombre")).toBeFocused();
		await editor.getByRole("button", { name: "Cancelar" }).click();
		await expect(editor).toBeHidden();
		await expect(btn, await focusedDesc()).toBeFocused();
		// Editor with a change → Escape → «Seguir editando» → back in the editor; Escape → Descartar → button.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		await editor.getByLabel("Nombre").fill("algo");
		await app.escape();
		await page.getByRole("button", { name: "Seguir editando" }).click();
		await expect(editor).toBeVisible();
		await expect(editor.getByLabel("Nombre"), await focusedDesc()).toBeFocused();
		await app.escape();
		await page.getByRole("button", { name: "Descartar" }).click();
		await expect(editor).toBeHidden();
		await expect(btn, await focusedDesc()).toBeFocused();
		// Saved → button.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		await editor.getByLabel("Nombre").fill("Nueva QA");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await expect(btn, await focusedDesc()).toBeFocused();
		// «Administrar plantillas ›» → Plantillas on «Mensaje» → Escape → the button.
		await btn.click();
		await menu.getByRole("menuitem", { name: /Administrar plantillas/ }).click();
		await expect(modal).toHaveClass(/open/);
		await expect(modal.locator("#tpl-tab-message")).toHaveAttribute("aria-selected", "true");
		const rowOpen = modal.locator("#tpl-panel-message .mt-row .mt-open").first();
		// A row → editor → Escape → the row.
		await rowOpen.click();
		await expect(editor).toBeVisible();
		await app.escape();
		await expect(editor).toBeHidden();
		await expect(rowOpen, await focusedDesc()).toBeFocused();
		// A row saved: the list repaints; where does the focus go?
		await rowOpen.click();
		await editor.getByLabel("Nombre").fill("Renombrada QA");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await expect(
			modal.locator("#tpl-panel-message .mt-row", { hasText: "Renombrada QA" }).locator(":focus"),
			await focusedDesc(),
		).toHaveCount(1);
		// ⋯ → Editar → Escape → ⋯.
		const dots = modal.locator("#tpl-panel-message .mt-row .mt-menu").first();
		await dots.click();
		await menu.getByRole("menuitem", { name: "Editar" }).click();
		await expect(editor).toBeVisible();
		await app.escape();
		await expect(editor).toBeHidden();
		await expect(dots, await focusedDesc()).toBeFocused();
		// ⋯ → Eliminar… → Cancelar → ⋯.
		await dots.click();
		await menu.getByRole("menuitem", { name: "Eliminar…" }).click();
		await page.getByRole("button", { name: "Cancelar", exact: true }).click();
		await expect(dots, await focusedDesc()).toBeFocused();
		// ⋯ → Eliminar… → Eliminar → «Nueva plantilla».
		await dots.click();
		await menu.getByRole("menuitem", { name: "Eliminar…" }).click();
		await page.getByRole("button", { name: "Eliminar", exact: true }).click();
		const nueva = modal.getByRole("button", { name: "Nueva plantilla" });
		await expect(nueva, await focusedDesc()).toBeFocused();
		// «Nueva plantilla» → Cancelar → «Nueva plantilla».
		await nueva.click();
		await expect(editor).toBeVisible();
		await editor.getByRole("button", { name: "Cancelar" }).click();
		await expect(nueva, await focusedDesc()).toBeFocused();
		// Close Plantillas → the composer's button.
		await app.escape();
		await expect(modal).not.toHaveClass(/open/);
		await expect(btn, await focusedDesc()).toBeFocused();
		expect(app.errors).toEqual([]);
	});

	test("phone: action sheet, full-screen Plantillas and editor, 44-px rows", async ({
		app,
		page,
	}) => {
		test.skip(!app.mobile, "phone only");
		await app.login("alice", topic(CONV_IDS.backend));
		const input = page.locator(INPUT);
		await expect(input).toBeEnabled();
		const btn = page.locator(`${P} .acp-tpl-btn`);
		await input.fill("Algo");
		await btn.click();
		const menu = page.locator(MENU);
		await expect(menu).toBeVisible();
		const vp = page.viewportSize()!;
		expect(menu).not.toHaveClass(/action-menu-anchored/);
		for (const it of await menu.getByRole("menuitem").all()) {
			const b = (await it.boundingBox())!;
			expectMinPx(b.height, 44, await it.innerText());
		}
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		const editor = page.locator(".mt-editor .modal-card");
		await expect(editor).toBeVisible();
		const eb = (await editor.boundingBox())!;
		expect(Math.round(eb.width)).toBe(vp.width);
		expect(Math.round(eb.height)).toBeGreaterThanOrEqual(vp.height - 1);
		await editor.getByRole("button", { name: "Cancelar" }).click();
		await btn.click();
		await menu.getByRole("menuitem", { name: /Administrar plantillas/ }).click();
		const card = page.locator("#templates-modal .modal-card");
		await expect(card).toBeVisible();
		const cb = (await card.boundingBox())!;
		expect(Math.round(cb.width)).toBe(vp.width);
		expect(Math.round(cb.height)).toBeGreaterThanOrEqual(vp.height - 1);
		await page.locator("#templates-modal .mt-row .mt-open").first().click();
		await expect(editor).toBeVisible();
		expect(app.errors).toEqual([]);
	});
});

test.describe("qa: focus after a save inside Plantillas", () => {
	test.beforeEach(({ backend }) => {
		backend.enableAcp();
		backend.enableConversations();
		backend.seedMessageTemplates();
	});
	test("new / row / ⋯ Editar: after Guardar the focus is on the saved row, not on ×", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.appMenu("templates");
		await page.locator("#tpl-tab-message").click();
		const modal = page.locator("#templates-modal");
		const editor = page.locator(".mt-editor .modal-card");
		const row = (name: string) => modal.locator(".mt-row", { hasText: name });
		const focusIn = (name: string) => expect(row(name).locator(":focus")).toHaveCount(1);

		await modal.getByRole("button", { name: "Nueva plantilla" }).click();
		await editor.getByLabel("Nombre").fill("Nueva QA");
		await editor.locator("textarea").fill("cuerpo");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await focusIn("Nueva QA");

		await row("Revisión de PR").locator(".mt-open").click();
		await editor.getByLabel("Nombre").fill("Revisión de PR 2");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await focusIn("Revisión de PR 2");

		await row("Plan de release").locator(".mt-menu").click();
		await page
			.locator('[role="menu"].action-menu')
			.getByRole("menuitem", { name: "Editar" })
			.click();
		await editor.getByLabel("Nombre").fill("Plan 2");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await focusIn("Plan 2");
	});
});
