// Search, saved messages, pinned topics and a link to a message (#147,
// design #141), against the mock's `/acp/search`, `/saved`, `pin` and the
// topic feed's `around` / `after` pages.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const topic = (id: string) => `#/projects/${HZ}/c/${id}`;
const ROOT = "#project-view .ps-topic";
const THREAD = `${ROOT} .acp-chat-thread`;
const dialog = (page: Page) => page.getByRole("dialog", { name: "Buscar" });
const field = (page: Page) => page.getByRole("combobox", { name: "Buscar" });

/** 130 messages in «Mejoras del backend»; every tenth says «shards». Returns their ids. */
function longTopic(backend: MockBackend): number[] {
	const ids: number[] = [];
	for (let i = 1; i <= 130; i++) {
		const m = backend.addAcpMessage({
			to_id: "dev",
			body: i % 10 === 0 ? `nota ${i}: revisá los shards del índice` : `nota ${i}`,
			state: "done",
			result_text: `listo ${i}`,
			project_id: HZ,
			conversation_id: CONV_IDS.backend,
			created_at: new Date(Date.parse("2026-11-01T10:00:00Z") + i * 60_000).toISOString(),
			finished_at: new Date(Date.parse("2026-11-01T10:00:30Z") + i * 60_000).toISOString(),
		});
		ids.push(m.id);
	}
	return ids;
}

test.describe("global search", () => {
	test("groups in order, the keyboard crosses them, a message opens centred and Back returns", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		const ids = longTopic(backend);
		await app.login("alice", topic(CONV_IDS.ci));
		await expect(page.locator(THREAD)).toContainText("bajalo sin perder cobertura");
		const before = page.url();

		await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).click();
		await expect(dialog(page)).toBeVisible();
		await expect(dialog(page)).toContainText("Busca en los mensajes, temas, tareas y nombres");
		await field(page).fill("shards");
		const groups = dialog(page).getByRole("group");
		await expect(groups).toHaveCount(1);
		await expect(groups.first()).toHaveAttribute("aria-label", "Mensajes");
		await expect(dialog(page).locator(".search-group-count")).toHaveText("13 resultados");
		// Matches in bold, never only a colour.
		await expect(dialog(page).locator(".sr-hit").first()).toHaveText("shards");
		await expect(page.getByRole("status").filter({ hasText: "13 resultados" })).toHaveCount(1);

		// ↓ walks the options; «Ver 8 más» is one of them and loads in place.
		const opts = dialog(page).getByRole("listbox").getByRole("option");
		await expect(opts).toHaveCount(6);
		await field(page).press("End");
		await field(page).press("ArrowDown");
		await field(page).press("ArrowUp");
		await expect(opts.last()).toHaveAttribute("aria-selected", "true");
		await expect(opts.last()).toHaveText("Ver 8 más");
		await field(page).press("Enter");
		await expect(opts).toHaveCount(13);
		await expect(
			dialog(page).getByRole("listbox").getByRole("option", { selected: true }),
		).toContainText("nota 80");

		// The oldest one: far before the topic's newest page.
		await field(page).press("End");
		await expect(
			dialog(page).getByRole("listbox").getByRole("option", { selected: true }),
		).toContainText("nota 10:");
		await field(page).press("Enter");
		await expect(dialog(page)).toBeHidden();
		const tenth = page.locator(`${THREAD} > [data-anchor="post:${ids[9]}"]`);
		await expect(tenth).toBeVisible();
		await expect(tenth).toBeInViewport();
		// The address is the topic's again (a reload does not jump).
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}$`));
		await page.goBack();
		await expect(page).toHaveURL(before);
	});

	test("Escape empties the field, then closes; no results offers the Archive", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		await page.locator("#search-btn").click();
		// The app's field (#4594), at 16 px everywhere: no iOS zoom on focus.
		await expect(field(page)).toHaveClass(/\binput\b/);
		await expect(field(page)).toHaveCSS("font-size", "16px");
		await field(page).fill("despliégue");
		await expect(dialog(page)).toContainText(
			"Nada coincide con «despliégue» en tus proyectos activos.",
		);
		await dialog(page)
			.getByRole("button", { name: "Buscar también en el Archivo y los proyectos archivados" })
			.click();
		await expect(dialog(page).locator(".search-filters input[type=checkbox]")).toBeChecked();
		expect(backend.searchQueries.at(-1)).toContain("archived=1");
		await field(page).press("Escape");
		await expect(field(page)).toHaveValue("");
		await expect(dialog(page)).toBeVisible();
		await field(page).press("Escape");
		await expect(dialog(page)).toBeHidden();
	});

	test("a double click on a result opens it once and selects nothing of the thread", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		longTopic(backend);
		await app.login("alice", topic(CONV_IDS.ci));
		await page.locator("#search-btn").click();
		await field(page).fill("shards");
		const first = dialog(page).getByRole("listbox").getByRole("option").first();
		await expect(first).toBeVisible();
		await first.dblclick();
		await expect(dialog(page)).toBeHidden();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
	});

	test("a phone: the dialog's text links and «Filtros» are 44-px targets (SPC-3)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the touch screen's targets");
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		await page.locator("#search-btn").click();
		const tall = async (name: string | RegExp) => {
			const target = dialog(page).getByRole("button", { name });
			await expect(target).toBeVisible();
			const b = (await target.boundingBox())!;
			expect(b.height, String(name)).toBeGreaterThanOrEqual(44);
			expect(b.width, String(name)).toBeGreaterThanOrEqual(44);
		};
		await tall("Filtros");
		await tall("Guardados ›");
		await dialog(page).getByRole("button", { name: "Guardados ›" }).click();
		await tall("‹ Buscar");
		await dialog(page).getByRole("button", { name: "‹ Buscar" }).click();
		await field(page).fill("despliégue");
		await tall(/^Buscar también en el Archivo/);
	});

	test("an error says so and retries", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.searchFailure = 500;
		await app.login("alice", topic(CONV_IDS.ci));
		await page.locator("#search-btn").click();
		await field(page).fill("revisá");
		await expect(dialog(page)).toContainText("No se pudo buscar.");
		backend.searchFailure = 0;
		await dialog(page).getByRole("button", { name: "Reintentar" }).click();
		await expect(dialog(page).getByRole("group", { name: "Mensajes" })).toBeVisible();
	});

	test("Ctrl+K opens it out of the terminal; in the terminal the shell gets it", async ({
		app,
		page,
	}) => {
		test.skip(app.mobile, "a keyboard shortcut");
		await app.login("alice");
		await app.openSession("my-project");
		await page.locator(".xterm-helper-textarea").first().focus();
		await page.keyboard.press("Control+k");
		await expect(dialog(page)).toBeHidden();
		await page.locator("#search-btn").focus();
		await page.keyboard.press("Control+k");
		await expect(dialog(page)).toBeVisible();
	});
});

test.describe("search in a topic", () => {
	test("walks the matches with Enter and Shift+Enter, reading older pages", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		const ids = longTopic(backend);
		await app.login("alice", topic(CONV_IDS.backend));
		await expect(page.locator(THREAD)).toContainText("nota 130");
		if (app.mobile) {
			await page.getByRole("button", { name: "Acciones de la conversación" }).click();
			await page.getByRole("menuitem", { name: "Buscar en el tema" }).click();
		} else await page.getByRole("button", { name: "Buscar en este tema" }).click();
		const bar = page.getByRole("search");
		await bar.getByRole("searchbox").fill("shards");
		await expect(bar.getByRole("status")).toHaveText("13 de 13");
		const hit = page.locator(`${THREAD} > .is-search-hit`);
		await expect(hit).toContainText("nota 130");
		await bar.getByRole("searchbox").press("Shift+Enter");
		await expect(bar.getByRole("status")).toHaveText("12 de 13");
		await expect(hit).toContainText("nota 120");
		// Enter from the newest wraps to the oldest: a page read around it.
		await bar.getByRole("button", { name: "Siguiente" }).click();
		await bar.getByRole("button", { name: "Siguiente" }).click();
		await expect(bar.getByRole("status")).toHaveText("1 de 13");
		await expect(page.locator(`${THREAD} > [data-anchor="post:${ids[9]}"]`)).toHaveClass(
			/is-search-hit/,
		);
		await expect(page.locator(`${THREAD} .acp-later`)).toBeVisible();
		await bar.getByRole("searchbox").press("Escape");
		await expect(bar).toBeHidden();
	});

	test("no match says so, with the arrows off; the field keeps its room", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		if (app.mobile) {
			await page.getByRole("button", { name: "Acciones de la conversación" }).click();
			await page.getByRole("menuitem", { name: "Buscar en el tema" }).click();
		} else await page.getByRole("button", { name: "Buscar en este tema" }).click();
		const input = page.getByRole("searchbox", { name: "Buscar en este tema" });
		await input.fill("zzz");
		const status = page.getByRole("search").getByRole("status");
		await expect(status).toHaveText("Sin coincidencias en este tema");
		// A phone shows only «Sin coincidencias» (the tail is hidden).
		await expect(status).toHaveJSProperty(
			"innerText",
			app.mobile ? "Sin coincidencias" : "Sin coincidencias en este tema",
		);
		await expect(page.getByRole("button", { name: "Anterior" })).toBeDisabled();
		// #4594: the field never shrinks away (8rem), and is a touch target on a phone.
		const box = await input.boundingBox();
		expect(box?.width).toBeGreaterThanOrEqual(128);
		if (app.mobile) expect(box?.height).toBeGreaterThanOrEqual(44);
	});
});

test.describe("a link to a message", () => {
	test("opens centred on it; one not in the topic says so above the thread", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		const ids = longTopic(backend);
		await app.login("alice", `${topic(CONV_IDS.backend)}/m/${ids[4]}`);
		const row = page.locator(`${THREAD} > [data-anchor="post:${ids[4]}"]`);
		await expect(row).toBeInViewport();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}$`));
		// Reading on past the page around it.
		await page.locator(`${THREAD} .acp-later`).click();
		await expect(page.locator(THREAD)).toContainText("nota 101");

		await page.goto(`/${topic(CONV_IDS.backend)}/m/999999`);
		await expect(page.locator(`${ROOT} .ps-link-note`)).toHaveText(
			/Ese mensaje ya no está en este tema\./,
		);
		await page.locator(`${ROOT} .ps-link-note`).getByRole("button", { name: "Cerrar" }).click();
		await expect(page.locator(`${ROOT} .ps-link-note`)).toBeHidden();
	});

	test("a link left before its topic loaded does not jump on a later plain visit", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}`);
		// The link's page is held until the person has gone elsewhere.
		let release = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		await page.route(/\/conversations\/[^/]+\/feed\?.*around=/, async (route) => {
			await held;
			await route.fallback();
		});
		await page.goto(`/${topic(CONV_IDS.ci)}/m/999999`);
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.ci)}$`));
		await page.goto(`/#/projects/${HZ}`);
		release();
		await page.goto(`/${topic(CONV_IDS.ci)}`);
		await expect(page.locator(THREAD)).toContainText("bajalo sin perder cobertura");
		// Long enough for a stale reveal's frame and its answer.
		await page.waitForTimeout(500);
		await expect(page.locator(`${ROOT} .ps-link-note`)).toBeHidden();
	});

	test("«Copiar enlace» copies the whole address", async ({ app, backend, page, context }) => {
		test.skip(app.mobile, "the clipboard permission is the desktop project's");
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		const first = page.locator(`${THREAD} > .acp-post`).first();
		await first.hover();
		await first.getByRole("button", { name: "Acciones del mensaje" }).click();
		await page.getByRole("menuitem", { name: "Copiar enlace" }).click();
		await expect(page.locator("#toast")).toContainText("Enlace copiado");
		const text = await page.evaluate(() => navigator.clipboard.readText());
		expect(text).toMatch(new RegExp(`/#/projects/${HZ}/c/${CONV_IDS.ci}/m/\\d+$`));
	});
});

test.describe("saved messages", () => {
	test("save from the ⋯, the mark, the lists; one deleted since says so", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		const first = page.locator(`${THREAD} > .acp-post`).first();
		await first.hover();
		await first.getByRole("button", { name: "Acciones del mensaje" }).click();
		await page.getByRole("menuitem", { name: "Guardar" }).click();
		await expect(first.getByRole("img", { name: "Guardado" })).toBeVisible();
		expect(backend.savedMessages.size).toBe(1);

		// A message saved and then deleted for good.
		backend.savedMessages.set(987654, "2026-11-01T00:00:00Z");

		// The project's page, from the rail.
		if (app.mobile) await page.goto(`/#/projects/${HZ}/saved`);
		else await page.locator(".rail-body").getByRole("link", { name: "Guardados" }).click();
		const list = page.locator(".saved-page");
		await expect(list.locator(".saved-row")).toHaveCount(2);
		await expect(list).toContainText("Este mensaje ya no existe");
		await expect(list).toContainText("«Optimización de CI»");
		await list
			.locator(".saved-row.is-gone")
			.getByRole("button", { name: "Quitar de guardados" })
			.click();
		await expect(list.locator(".saved-row")).toHaveCount(1);
		await list.locator(".saved-open").click();
		await expect(page.locator(THREAD)).toContainText("bajalo sin perder cobertura");

		// Unsave from the ⋯: the mark goes with the answer.
		const again = page.locator(`${THREAD} > .acp-post`).first();
		await again.hover();
		await again.getByRole("button", { name: "Acciones del mensaje" }).click();
		await page.getByRole("menuitem", { name: "Quitar de guardados" }).click();
		await expect(again.getByRole("img", { name: "Guardado" })).toBeHidden();
		expect(backend.savedMessages.size).toBe(0);

		// Saved in another tab: only the live frame says so, and the mark follows it.
		const id = Number((await again.getAttribute("data-anchor"))?.replace("post:", ""));
		backend.pushAcp({ type: "saved", messageId: id, saved: true });
		await expect(again.getByRole("img", { name: "Guardado" })).toBeVisible();
	});

	test("the search's empty state leads to them", async ({ app, backend, page }) => {
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		await page.locator("#search-btn").click();
		await dialog(page).getByRole("button", { name: "Guardados ›" }).click();
		await expect(dialog(page)).toContainText(
			"Todavía no guardaste mensajes. Usá «Guardar» en el menú ⋯ de un mensaje.",
		);
	});
});

test.describe("pinned topics", () => {
	test("first in the rail in the order pinned; archiving unpins", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "the rail's ⋯ is the same on a phone; its order is proved here");
		backend.enableConversations();
		await app.login("alice", topic(CONV_IDS.ci));
		const rows = page.locator(".rail-body .rail-conv .rail-row-title");
		const pin = async (title: string) => {
			const li = page.locator(".rail-body li.rail-agent-item", { hasText: title });
			await li.hover();
			await li.getByRole("button", { name: `Más acciones de «${title}»` }).click();
			await page.getByRole("menuitem", { name: "Fijar arriba" }).click();
		};
		await pin("Mejoras del backend");
		await expect(rows.first()).toHaveText("Mejoras del backend");
		await pin("Rediseño de UI/UX");
		await expect(rows.nth(0)).toHaveText("Mejoras del backend");
		await expect(rows.nth(1)).toHaveText("Rediseño de UI/UX");
		await expect(page.locator(".rail-body li.is-after-pinned")).toHaveCount(1);
		await expect(
			page.locator(".rail-body .rail-conv", { hasText: "Mejoras del backend" }),
		).toHaveAccessibleName(/fijado/);
		// Archived: out of the pinned (v40's trigger).
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.archivedAt =
			"2026-11-02T00:00:00Z";
		backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.pinnedAt = null;
		await page.reload();
		await expect(rows.first()).toHaveText("Rediseño de UI/UX");
	});
});
