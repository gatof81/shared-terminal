import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS } from "./mockBackend.js";

/**
 * Message templates (#938 §3): `/` at the start of a line and the 44-px
 * «Insertar plantilla» button in a topic's composer, «Guardar este borrador
 * como plantilla…», and «Plantillas › Mensaje» (list, editor, duplicate,
 * delete).
 */

const TOPIC = `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`;
const P = "#project-view .ps-topic";

test.describe("message templates", () => {
	test.beforeEach(({ backend }) => {
		backend.enableAcp();
		backend.enableConversations();
		backend.seedMessageTemplates();
	});

	async function openTopic(page: Page, app: { login: (u: "alice", h: string) => Promise<void> }) {
		await app.login("alice", TOPIC);
		const input = page.locator(`${P} .acp-chat-input`);
		await expect(input).toBeEnabled();
		return { input, list: page.locator(`${P} .acp-slash-menu`) };
	}

	const selection = (page: Page) =>
		page.evaluate(() => {
			const i = document.querySelector<HTMLTextAreaElement>(
				"#project-view .ps-topic .acp-chat-input",
			)!;
			return i.value.slice(i.selectionStart, i.selectionEnd);
		});

	test("/ at the start of a line: the topic's project first, then the most used; Enter inserts and selects ‹…›", async ({
		app,
		page,
		backend,
	}) => {
		const { input, list } = await openTopic(page, app);
		await input.click();
		await input.pressSequentially("/");
		await expect(list).toBeVisible();
		await expect(list.locator("[role=option] .acp-mention-name")).toHaveText([
			"Plan de release",
			"Revisión de PR",
			"Resumen del día",
		]);
		// The button menu's groups and headings: this project's, then the rest.
		await expect(list.getByRole("group")).toHaveCount(2);
		await expect(
			list.getByRole("group", { name: "Plataforma web" }).getByRole("option"),
		).toHaveCount(1);
		await expect(
			list.getByRole("group", { name: "Todos los proyectos" }).getByRole("option"),
		).toHaveCount(2);
		await expect(list.locator(".acp-slash-head")).toHaveText([
			"Plataforma web",
			"Todos los proyectos",
		]);
		// A11Y-13: a textbox that offers a list, the active option named.
		await expect(input).toHaveAttribute("aria-autocomplete", "list");
		await expect(input).toHaveAttribute("aria-controls", (await list.getAttribute("id"))!);
		await input.pressSequentially("revi");
		await expect(list.locator("[role=option]")).toHaveCount(1);
		await expect(
			page.locator(`${P} [role=status]`, { hasText: "1 plantilla coincide" }),
		).toBeAttached();
		await input.press("Enter");
		await expect(list).toBeHidden();
		await expect(input).toHaveValue("Revisá el PR ‹número› y decime qué hay que cambiar.");
		expect(await selection(page)).toBe("‹número›");
		await expect(input).not.toHaveAttribute("aria-activedescendant");
		await expect.poll(() => backend.templateUses).toEqual([2]);
		// Typed over, then a second line.
		await input.pressSequentially("42");
		await expect(input).toHaveValue("Revisá el PR 42 y decime qué hay que cambiar.");
		await input.press("Shift+Enter");
		await input.pressSequentially("/res");
		await expect(list.locator("[role=option]")).toHaveText([/Resumen del día/]);
	});

	test("/ in the middle of a sentence opens nothing; Escape leaves /rev as text", async ({
		app,
		page,
	}) => {
		const { input, list } = await openTopic(page, app);
		await input.click();
		await input.pressSequentially("y/o algo /rev");
		await expect(list).toBeHidden();
		await input.fill("");
		await input.pressSequentially("/rev");
		await expect(list).toBeVisible();
		await input.press("Escape");
		await expect(list).toBeHidden();
		await expect(input).toHaveValue("/rev");
		// Still text while it stays: typing on does not reopen it.
		await input.pressSequentially("is");
		await expect(list).toBeHidden();
		await expect(input).toHaveValue("/revis");
		// Escape stayed in the field: the topic is still open.
		await expect(page).toHaveURL(new RegExp(CONV_IDS.backend));
	});

	test("the button: 44 px, the menu inserts at the caret; a draft is saved as a template", async ({
		app,
		page,
		backend,
	}) => {
		const { input } = await openTopic(page, app);
		const btn = page.locator(`${P} .acp-tpl-btn`);
		await expect(btn).toHaveAccessibleName("Insertar plantilla");
		const box = (await btn.boundingBox())!;
		expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
		expect(Math.round(box.height)).toBeGreaterThanOrEqual(42);
		await input.fill("Hola. ");
		await btn.click();
		const menu = page.locator('[role="menu"].action-menu');
		if (!app.mobile) {
			// Aligned to the button's left edge, it grows from its top left corner (not a row's ⋯ right).
			await expect(menu).toHaveClass(/action-menu-start/);
			const origin = await menu.evaluate((e) =>
				getComputedStyle(e).transformOrigin.split(" ").map(Number.parseFloat),
			);
			expect(origin).toEqual([0, 0]);
		}
		await expect(menu.locator("[role=menuitem]")).toHaveText([
			/Plan de release/,
			/Revisión de PR/,
			/Resumen del día/,
			/Guardar este borrador como plantilla/,
			/Administrar plantillas/,
		]);
		await menu.getByRole("menuitem", { name: /Resumen del día/ }).click();
		await expect(input).toHaveValue("Hola. Contame qué hiciste hoy y qué te falta.");
		await expect(input).toBeFocused();

		await btn.click();
		await menu.getByRole("menuitem", { name: /Guardar este borrador/ }).click();
		const editor = page.locator(".mt-editor .modal-card");
		await expect(editor).toBeVisible();
		await expect(editor.locator("textarea")).toHaveValue(
			"Hola. Contame qué hiciste hoy y qué te falta.",
		);
		// The topic's project is the default scope.
		await expect(editor.locator("select")).toHaveValue(PROJECT_IDS.web);
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor.getByText("Escribí un nombre.")).toBeVisible();
		await editor.getByLabel("Nombre").fill("Plan de release");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor.getByText("Ya hay una plantilla con ese nombre.")).toBeVisible();
		await editor.getByLabel("Nombre").fill("Saludo");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await expect(app.toast("Plantilla «Saludo» guardada")).toBeVisible();
		expect(backend.messageTemplates.find((t) => t.name === "Saludo")?.projectId).toBe(
			PROJECT_IDS.web,
		);
		// The draft is untouched.
		await expect(input).toHaveValue("Hola. Contame qué hiciste hoy y qué te falta.");
	});

	test("Plantillas › Mensaje: tabs, edit, duplicate, delete", async ({ app, page, backend }) => {
		await app.login("alice");
		await app.appMenu("templates");
		const modal = page.locator("#templates-modal");
		await expect(modal).toHaveClass(/open/);
		const tabs = modal.getByRole("tab");
		await expect(tabs).toHaveText(["Sesión", "Mensaje"]);
		await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
		await tabs.first().focus();
		await page.keyboard.press("ArrowRight");
		await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
		await expect(tabs.nth(1)).toBeFocused();
		const panel = modal.locator("#tpl-panel-message");
		await expect(panel).toBeVisible();
		const rows = panel.locator(".mt-row");
		await expect(rows.locator(".mt-name")).toHaveText([
			"Resumen del día",
			"Revisión de PR",
			"Plan de release",
		]);
		await expect(rows.nth(2).locator(".mt-scope")).toHaveText("Plataforma web");
		await expect(rows.first().locator(".mt-scope")).toHaveText("Todos los proyectos");

		// Edit.
		await rows.nth(1).locator(".mt-open").click();
		const editor = page.locator(".mt-editor .modal-card");
		await editor.getByLabel("Nombre").fill("Revisión de un PR");
		// ‹ › without a keyboard that has them: the button writes a field, selected.
		const body = editor.getByLabel("Texto");
		await body.fill("Hola ");
		await editor.getByRole("button", { name: "Insertar campo ‹…›" }).click();
		await expect(body).toHaveValue("Hola ‹campo›");
		await expect(body).toBeFocused();
		await page.keyboard.type("nombre");
		await expect(body).toHaveValue("Hola ‹nombre›");
		// At the maximum it says so instead of passing it (setRangeText ignores maxLength).
		const full = "x".repeat(Number(await body.getAttribute("maxlength")));
		await body.fill(full);
		await editor.getByRole("button", { name: "Insertar campo ‹…›" }).click();
		await expect(body).toHaveValue(full);
		await expect(editor).toContainText("No entra el campo");
		await body.fill("Revisá el PR ‹número› y decime qué hay que cambiar.");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor).toBeHidden();
		await expect(rows.locator(".mt-name")).toContainText(["Revisión de un PR"]);

		// Duplicate.
		await rows.first().locator(".mt-menu").click();
		await page.getByRole("menuitem", { name: "Duplicar" }).click();
		await expect(rows.locator(".mt-name")).toContainText(["Resumen del día (copia)"]);
		await expect(panel.getByRole("status")).toHaveText("Copia creada: Resumen del día (copia)");
		await expect(
			panel.locator(".mt-row", { hasText: "(copia)" }).locator(".mt-open"),
		).toBeFocused();

		// Delete.
		await panel.locator(".mt-row", { hasText: "(copia)" }).locator(".mt-menu").click();
		await page.getByRole("menuitem", { name: "Eliminar…" }).click();
		await page.getByRole("button", { name: "Eliminar", exact: true }).click();
		await expect(rows).toHaveCount(3);
		expect(backend.messageTemplates.map((t) => t.name)).not.toContain("Resumen del día (copia)");
	});

	test("the list's keys: ↑↓ keep the focus in the field, Tab inserts, Ctrl+Z undoes it", async ({
		app,
		page,
	}) => {
		const { input, list } = await openTopic(page, app);
		await input.click();
		await input.pressSequentially("/");
		const opts = list.locator("[role=option]");
		await expect(opts.first()).toHaveAttribute("aria-selected", "true");
		await input.press("ArrowDown");
		await expect(opts.nth(1)).toHaveAttribute("aria-selected", "true");
		await expect(input).toHaveAttribute(
			"aria-activedescendant",
			(await opts.nth(1).getAttribute("id"))!,
		);
		await input.press("ArrowUp");
		await input.press("ArrowUp");
		await expect(opts.nth(2)).toHaveAttribute("aria-selected", "true");
		await expect(input).toBeFocused();
		await input.press("Tab");
		await expect(input).toHaveValue("Contame qué hiciste hoy y qué te falta.");
		await expect(input).toBeFocused();
		await input.press("ControlOrMeta+z");
		await expect(input).toHaveValue("/");
	});

	test("editing a template deleted elsewhere: it says so and the row leaves the list", async ({
		app,
		page,
		backend,
	}) => {
		await app.login("alice");
		await app.appMenu("templates");
		await page.locator("#tpl-tab-message").click();
		const rows = page.locator("#tpl-panel-message .mt-row");
		await expect(rows).toHaveCount(3);
		await rows.first().locator(".mt-open").click();
		const editor = page.locator(".mt-editor .modal-card");
		await editor.getByLabel("Nombre").fill("Otro nombre");
		backend.messageTemplates = backend.messageTemplates.filter((t) => t.name !== "Resumen del día");
		await editor.getByRole("button", { name: "Guardar" }).click();
		await expect(editor.getByText("La plantilla ya no existe.")).toBeVisible();
		await expect(editor.getByRole("button", { name: "Guardar" })).toBeHidden();
		await expect(rows).toHaveCount(2);
	});

	test("empty: the page says how to create one", async ({ app, page, backend }) => {
		backend.messageTemplates = [];
		await app.login("alice");
		await app.appMenu("templates");
		await page.locator("#tpl-tab-message").click();
		await expect(page.locator("#tpl-panel-message")).toContainText(
			"Todavía no hay plantillas de mensaje.",
		);
		await expect(
			page.locator("#tpl-panel-message").getByRole("button", { name: "Nueva plantilla" }),
		).toBeVisible();
	});
});
