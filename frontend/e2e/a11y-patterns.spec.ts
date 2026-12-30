import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS, SESSION_IDS } from "./mockBackend.js";

/**
 * The accessibility contract per pattern (DESIGN.md §11, A11Y-10..14): one
 * representative instance of each pattern, checked for what the contract
 * promises — role and accessible name, the focus on opening and back on
 * closing, Escape, the keys that move, and the ARIA state. The other
 * instances share the component (`dialog.ts`, `actionMenu.ts`, …); a screen
 * that builds its own copy of a pattern is the gap this spec does not see.
 */

const WEB = PROJECT_IDS.web;
const RAIL = `#/projects/${WEB}`;
const topic = (id: string) => `#/projects/${WEB}/c/${id}`;
const TOPIC = "#project-view .ps-topic";

/** «Rediseño de UI/UX»: @dev has a message queued there, so Archivar/Eliminar are off. */
const BUSY = "Rediseño de UI/UX";

/** That topic's ⋯ in the rail: in the sidebar (wide) or the project's screen (phone). */
async function railMenuButton(
	page: Page,
	mobile: boolean,
	login: (h: string) => Promise<void>,
): Promise<Locator> {
	await login(mobile ? RAIL : topic(CONV_IDS.ci));
	const more = page
		.locator(".rail-body .rail-conv", {
			has: page.locator(".rail-row-title", { hasText: BUSY }),
		})
		.locator("..")
		.getByRole("button", { name: `Más acciones de «${BUSY}»` });
	await expect(more).toBeVisible();
	return more;
}

test.describe("accessibility contract per pattern: menu and dialog (A11Y-10, A11Y-11)", () => {
	test.beforeEach(({ backend }) => backend.enableConversations());

	test("action menu: haspopup/expanded, menuitems, ↑↓ Inicio/Fin, a disabled item with its reason, Escape, Enter", async ({
		app,
		page,
	}) => {
		const more = await railMenuButton(page, app.mobile, (h) => app.login("alice", h));
		await expect(more).toHaveAttribute("aria-haspopup", "menu");
		await expect(more).not.toHaveAttribute("aria-expanded", "true");

		await more.focus();
		await page.keyboard.press("Enter");
		const menu = page.getByRole("menu", { name: BUSY });
		await expect(menu).toBeVisible();
		await expect(more).toHaveAttribute("aria-expanded", "true");
		await expect(menu.getByRole("menuitem")).toHaveCount(6);
		const enabled = menu.locator('[role="menuitem"]:not(:disabled)');
		await expect(enabled).toHaveCount(4);

		// The focus starts on the first item; ↓ / ↑ go round the enabled ones.
		await expect(enabled.first()).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(enabled.nth(1)).toBeFocused();
		await page.keyboard.press("ArrowUp");
		await page.keyboard.press("ArrowUp");
		await expect(enabled.last()).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(enabled.first()).toBeFocused();
		await page.keyboard.press("End");
		await expect(enabled.last()).toBeFocused();
		await page.keyboard.press("Home");
		await expect(enabled.first()).toBeFocused();

		// A disabled item stays in the menu and says why, in its name.
		const remove = menu.getByRole("menuitem", { name: /^Eliminar/ });
		await expect(remove).toBeDisabled();
		await expect(remove).toHaveAttribute("aria-disabled", "true");
		await expect(remove).toHaveAccessibleName(/Tiene mensajes en cola o en curso\./);

		// Escape: closed, the focus back on ⋯, collapsed.
		await app.escape();
		await expect(menu).toHaveCount(0);
		await expect(more).toBeFocused();
		await expect(more).toHaveAttribute("aria-expanded", "false");

		// Enter on an item activates it (here: the rename dialog opens).
		await page.keyboard.press("Enter");
		await expect(menu).toBeVisible();
		await page.keyboard.press("ArrowDown");
		await page.keyboard.press("ArrowDown");
		await expect(menu.getByRole("menuitem", { name: "Renombrar…" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.getByRole("dialog", { name: "Renombrar conversación" })).toBeVisible();
		await expect(menu).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("modal dialog: role, aria-modal and name; focus into the field, trapped; the page inert; Escape and the backdrop close it, the focus goes back", async ({
		app,
		page,
	}) => {
		const more = await railMenuButton(page, app.mobile, (h) => app.login("alice", h));
		const open = async () => {
			await more.click();
			await page.getByRole("menuitem", { name: "Renombrar…" }).click();
		};
		await open();
		const dialog = page.getByRole("dialog", { name: "Renombrar conversación" });
		await expect(dialog).toBeVisible();
		await expect(dialog).toHaveAttribute("aria-modal", "true");
		const field = dialog.getByRole("textbox", { name: "Título" });
		await expect(field).toBeFocused();
		await expect(field).toHaveValue(BUSY);
		await expect(page.locator("#app-view")).toHaveAttribute("inert", "");

		// Trapped: Tab and Shift+Tab go round inside the card.
		for (const key of ["Tab", "Tab", "Tab", "Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab"]) {
			await page.keyboard.press(key);
			const inside = await dialog.evaluate((d) => d.contains(document.activeElement));
			expect(inside, `focus left the dialog after ${key}`).toBe(true);
		}

		// Escape closes it (and only it), the focus back on what opened it.
		await app.escape();
		await expect(dialog).toHaveCount(0);
		await expect(page.locator("#app-view")).not.toHaveAttribute("inert", "");
		await expect(more).toBeFocused();
		await expect(page.locator(".rail-body")).toBeVisible();

		// The backdrop: the same.
		await open();
		await expect(dialog).toBeVisible();
		await page.mouse.click(5, 5);
		await expect(dialog).toHaveCount(0);
		await expect(more).toBeFocused();
		expect(app.errors).toEqual([]);
	});
});

test.describe("accessibility contract per pattern: segmented (A11Y-12)", () => {
	test("tabs that change the panel: tablist, aria-selected and aria-controls, one tab stop, ←→ Inicio/Fin", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		// Something in each tab: a task to approve (decide) and a result nobody saw (Actividad).
		backend.enableTasks();
		backend.addAcpMessage({
			to_id: "dev",
			body: "@dev medí el endpoint de sesiones",
			state: "done",
			result_text: "El endpoint tarda 40 ms en p95.",
			project_id: WEB,
			conversation_id: CONV_IDS.backend,
			finished_at: "2026-10-31T10:20:00Z",
		});
		await app.login("alice", app.mobile ? RAIL : topic(CONV_IDS.ci));
		await page.locator("#inbox-btn").click();
		const strip = page.getByRole("tablist", { name: "Pendientes" });
		await expect(strip).toBeVisible();
		const tabs = strip.getByRole("tab");
		await expect(tabs).toHaveCount(2);
		const decide = tabs.nth(0);
		const activity = tabs.nth(1);
		const panel = page.getByRole("tabpanel");
		const panelId = (await panel.getAttribute("id"))!;
		for (const t of [decide, activity]) await expect(t).toHaveAttribute("aria-controls", panelId);

		const expectSelected = async (on: Locator, off: Locator) => {
			await expect(on).toHaveAttribute("aria-selected", "true");
			await expect(off).toHaveAttribute("aria-selected", "false");
			// One tab stop: only the chosen tab is in the Tab order.
			await expect(on).toHaveAttribute("tabindex", "0");
			await expect(off).toHaveAttribute("tabindex", "-1");
			await expect(panel).toHaveAttribute("aria-labelledby", (await on.getAttribute("id"))!);
		};
		await expectSelected(decide, activity);

		await decide.focus();
		await page.keyboard.press("ArrowRight");
		await expect(activity).toBeFocused();
		await expectSelected(activity, decide);
		await page.keyboard.press("ArrowLeft");
		await expect(decide).toBeFocused();
		await expectSelected(decide, activity);
		await page.keyboard.press("End");
		await expect(activity).toBeFocused();
		await expectSelected(activity, decide);
		await page.keyboard.press("Home");
		await expect(decide).toBeFocused();
		await expectSelected(decide, activity);

		// Tab leaves the strip: it does not stop on the other tab.
		await page.keyboard.press("Tab");
		await expect(activity).not.toBeFocused();
		await expect(decide).not.toBeFocused();
		expect(app.errors).toEqual([]);
	});

	test("buttons that change the mode: a named group, aria-pressed follows the choice", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.running}/files/README.md`);
		const group = page.getByRole("group", { name: "Vista del Markdown" });
		await expect(group).toBeVisible();
		const preview = group.getByRole("button", { name: "Vista previa" });
		const source = group.getByRole("button", { name: "Fuente" });
		await expect(preview).toHaveAttribute("aria-pressed", "true");
		await expect(source).toHaveAttribute("aria-pressed", "false");
		await source.focus();
		await page.keyboard.press("Enter");
		await expect(source).toHaveAttribute("aria-pressed", "true");
		await expect(preview).toHaveAttribute("aria-pressed", "false");
		expect(app.errors).toEqual([]);
	});
});

test.describe("accessibility contract per pattern: the composer (A11Y-13, A11Y-14)", () => {
	test.beforeEach(({ backend }) => {
		backend.enableAcp();
		backend.enableConversations();
	});

	const openTopic = async (page: Page, login: (h: string) => Promise<void>) => {
		await login(topic(CONV_IDS.backend));
		const input = page.locator(`${TOPIC} .acp-chat-input`);
		await expect(input).toBeEnabled();
		return input;
	};

	test("suggestions: a multi-line textbox; a listbox of options; ↑↓ move with the focus in the field; Enter and Tab pick; Escape closes only the list", async ({
		app,
		page,
	}) => {
		const input = await openTopic(page, (h) => app.login("alice", h));
		await expect(input).toHaveRole("textbox");
		await expect(input).toHaveJSProperty("tagName", "TEXTAREA");
		await expect(input).toHaveAttribute("aria-autocomplete", "list");
		await expect(input).not.toHaveAttribute("aria-controls", /.*/);

		await input.click();
		await input.pressSequentially("hola @");
		const list = page.locator(TOPIC).getByRole("listbox", { name: "Mencionar" });
		await expect(list).toBeVisible();
		await expect(input).toHaveAttribute("aria-controls", (await list.getAttribute("id"))!);
		await expect(input).not.toHaveAttribute("aria-expanded", /.*/);
		const options = list.getByRole("option");
		await expect(options).toHaveCount(3);
		const selected = list.locator('[role="option"][aria-selected="true"]');
		const activeIs = async (i: number) => {
			await expect(options.nth(i)).toHaveAttribute("aria-selected", "true");
			await expect(selected).toHaveCount(1);
			await expect(input).toHaveAttribute(
				"aria-activedescendant",
				(await options.nth(i).getAttribute("id"))!,
			);
			await expect(input).toBeFocused();
		};
		await activeIs(0);
		await page.keyboard.press("ArrowDown");
		await activeIs(1);
		await page.keyboard.press("ArrowUp");
		await activeIs(0);
		// A hidden status says how many there are.
		await expect(
			page.locator(`${TOPIC} [role="status"]`, { hasText: /^3 opciones\./ }),
		).toHaveCount(1);

		// Escape: only the list; the text and the focus stay, the topic stays.
		await app.escape();
		await expect(list).toBeHidden();
		await expect(input).toBeFocused();
		await expect(input).toHaveValue("hola @");
		await expect(input).not.toHaveAttribute("aria-activedescendant", /.*/);
		await expect(page.locator(TOPIC)).toBeVisible();

		// Enter picks the active option (and sends nothing).
		await input.fill("");
		await input.pressSequentially("hola @ar");
		await expect(list).toBeVisible();
		const pick = (await options.first().getAttribute("data-pick"))!;
		await page.keyboard.press("Enter");
		await expect(list).toBeHidden();
		// Picked: the mention leaves the text for a «Para:» chip.
		await expect(input).toHaveValue("hola ");
		await expect(
			page.locator(`${TOPIC} .acp-chip-name`, { hasText: new RegExp(`^@${pick}$`) }),
		).toHaveCount(1);
		await expect(input).toBeFocused();

		// Tab picks too, and keeps the focus in the field.
		await input.fill("");
		await input.pressSequentially("hola @d");
		await expect(list).toBeVisible();
		// @dev, wherever it is in the list («Todo el equipo» may come first).
		const picks = await options.evaluateAll((os) => os.map((o) => o.getAttribute("data-pick")));
		const pick2 = "dev";
		expect(picks).toContain(pick2);
		for (let i = 0; i < picks.indexOf(pick2); i++) await page.keyboard.press("ArrowDown");
		await page.keyboard.press("Tab");
		await expect(list).toBeHidden();
		// Picked: the mention leaves the text for a «Para:» chip.
		await expect(input).toHaveValue("hola ");
		await expect(
			page.locator(`${TOPIC} .acp-chip-name`, { hasText: new RegExp(`^@${pick2}$`) }),
		).toHaveCount(1);
		await expect(input).toBeFocused();
		expect(app.errors).toEqual([]);
	});

	test("status message: a role=status region already on the page says the send; its text is replaced, not piled up", async ({
		app,
		page,
	}) => {
		const input = await openTopic(page, (h) => app.login("alice", h));
		const composer = page.locator(`${TOPIC} .acp-chat-composer`);
		// Present (and empty) before anything is sent: a region created with its
		// text is not announced by every reader.
		const regions = composer.locator('[role="status"]');
		const before = await regions.count();
		expect(before).toBeGreaterThan(0);
		const said = composer.locator('[role="status"]', { hasText: /^Enviado a / });
		await expect(said).toHaveCount(0);
		await regions.evaluateAll((els) => {
			for (const e of els) e.setAttribute("data-e2e-before", "");
		});

		// The arrow sends on every device (Enter breaks the line on a touch screen).
		const send = page.locator(`${TOPIC} .acp-chat-send`);
		await input.fill("@dev primera");
		await send.click();
		await expect(said).toHaveText("Enviado a @dev");
		await expect(said).toHaveAttribute("data-e2e-before", "");

		await input.fill("@arq segunda");
		await send.click();
		// One sentence for this send, naming @arq (the topic's recipients may
		// join it, in any order).
		await expect(said).toHaveText(/^Enviado a @\w+(, @\w+)*$/);
		await expect(said).toContainText("@arq");
		// The same region, its text replaced: no new region, no second line.
		await expect(said).toHaveCount(1);
		await expect(said).toHaveAttribute("data-e2e-before", "");
		await expect(regions).toHaveCount(before);
		expect(app.errors).toEqual([]);
	});
});

test.describe("accessibility contract per pattern: the state of a view (CMP-7)", () => {
	test("an error: role=status (never alert), a heading that says what failed, one sentence and «Reintentar»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		let failing = true;
		backend.override = async (_m, path, route) => {
			if (!failing || !/^\/acp\/tasks\?/.test(path)) return false;
			await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
			return true;
		};
		await app.login("alice", `#/projects/${WEB}/tasks`);
		// status, not alert: the views rebuild the box on every repaint, and an
		// alert would be read again each time.
		const box = page.getByRole("status").filter({ hasText: "No se pudo cargar el tablero" });
		await expect(box).toHaveClass(/\bstate-card-error\b/);
		await expect(page.locator(".state-card[role=alert]")).toHaveCount(0);
		await expect(box.getByRole("heading", { name: "No se pudo cargar el tablero" })).toBeVisible();
		await expect(box.locator("p")).toContainText("Las conversaciones siguen funcionando");
		const retry = box.getByRole("button", { name: "Reintentar" });
		await retry.focus();
		await expect(retry).toBeFocused();
		failing = false;
		await page.keyboard.press("Enter");
		await expect(page.locator(".state-card-error")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});
});
