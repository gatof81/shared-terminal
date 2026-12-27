// The Biblioteca, Adjuntos II (#894, design §2–§5 and QA's list §8): search
// (accents folded), the three filters in the address, the count, «Quitar
// filtros», «Cargar más» with filters, the space meter, the selection with
// a batch's result and «Deshacer», the «Eliminados» tab and «Liberar
// espacio…» with its preview and the count to type.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";
import { expectTarget } from "./px.js";

const WEB = PROJECT_IDS.web;
const LIB = `#/projects/${WEB}/shared`;
const rows = (page: Page) => page.locator(".sl-list .sl-row");
const names = (page: Page) => rows(page).locator(".sl-name");
const MB = 1024 * 1024;

/** A small library: images and a video of @dev in «Mejoras del backend», the person's notes in CI, a zip with no topic. */
function seed(backend: MockBackend): void {
	backend.enableConversations();
	const add = (name: string, mime: string, author: string | null, conversationId: string | null) =>
		backend.addShared({ name, mime, content: Buffer.from(name), author, conversationId });
	add("grabacion-login.webm", "video/webm", "dev", CONV_IDS.backend);
	add("Captura_del_boton.png", "image/png", "dev", CONV_IDS.backend);
	add("notas-login.md", "text/markdown", null, CONV_IDS.ci);
	add("evidencia.zip", "application/zip", "qa", null);
	add("boton-ok.png", "image/png", null, CONV_IDS.ci);
}

async function typeSearch(page: Page, text: string): Promise<void> {
	await page.getByRole("searchbox", { name: "Buscar por nombre" }).fill(text);
}

async function pickFilter(page: Page, app: { mobile: boolean }, label: string, value: string) {
	if (app.mobile) {
		await page.locator(".sl-filters-btn").click();
		await page.getByRole("dialog", { name: "Filtros" }).getByLabel(label).selectOption(value);
		await page.getByRole("button", { name: "Listo" }).click();
	} else await page.locator(".sl-filters").getByLabel(label).selectOption(value);
}

test.describe("the Biblioteca: search and filters", () => {
	test("a search with accents finds the folded names; the count says how many", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await expect(page.locator(".sl-count")).toHaveText("5 archivos");
		await expect(page.locator(".sl-count")).toHaveAttribute("aria-live", "polite");
		await typeSearch(page, "botón");
		await expect(names(page)).toHaveText(["boton-ok.png", "Captura_del_boton.png"]);
		await expect(page.locator(".sl-count")).toHaveText("2 archivos con estos filtros");
		await expect(page).toHaveURL(new RegExp(`${LIB}\\?q=bot%C3%B3n$`));
		// Escape in the field empties it.
		await page.getByRole("searchbox").press("Escape");
		await expect(rows(page)).toHaveCount(5);
		await expect(page).toHaveURL(new RegExp(`${LIB}$`));
		// `/` from the page focuses the search.
		await page.locator("#ps-library-title").focus();
		await page.keyboard.press("/");
		await expect(page.getByRole("searchbox")).toBeFocused();
	});

	test("the three filters combine, live in the address and survive a reload; «Quitar filtros»", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await expect(rows(page)).toHaveCount(5);
		await pickFilter(page, app, "Tipo", "image");
		await pickFilter(page, app, "Autor", "dev");
		await pickFilter(page, app, "Tema", CONV_IDS.backend);
		await expect(names(page)).toHaveText(["Captura_del_boton.png"]);
		await expect(page).toHaveURL(
			new RegExp(`${LIB}\\?type=image&author=dev&topic=${CONV_IDS.backend}$`),
		);
		if (app.mobile) await expect(page.locator(".sl-filters-btn")).toHaveText("Filtros · 3");
		await page.reload();
		await expect(names(page)).toHaveText(["Captura_del_boton.png"]);
		// Nothing matches: the state says so and offers to clear.
		await typeSearch(page, "nada");
		await expect(page.locator(".sl-state")).toContainText(
			"Ningún archivo coincide con estos filtros.",
		);
		await page.locator(".sl-state").getByRole("button", { name: "Quitar filtros" }).click();
		await expect(rows(page)).toHaveCount(5);
		await expect(page.getByRole("searchbox")).toBeFocused();
		await expect(page.locator(".sl-clear")).toBeHidden();
		await typeSearch(page, "zzz");
		await expect(page.locator(".sl-state")).toContainText("Ningún archivo coincide con «zzz».");
	});

	test("«Cargar más» keeps the filters", async ({ app, backend, page }) => {
		backend.enableConversations();
		for (let i = 1; i <= 70; i++)
			backend.addShared({
				name: `nota-${String(i).padStart(3, "0")}.${i % 2 ? "txt" : "png"}`,
				mime: i % 2 ? "text/plain" : "image/png",
				content: Buffer.from(`n${i}`),
				author: "dev",
				conversationId: CONV_IDS.ci,
			});
		await app.login("alice", `${LIB}?type=document`);
		await expect(rows(page)).toHaveCount(35);
		await expect(page.getByRole("button", { name: "Cargar más" })).toBeHidden();
		await pickFilter(page, app, "Tipo", "");
		await expect(rows(page)).toHaveCount(50);
		await typeSearch(page, "nota-0");
		await expect(page.locator(".sl-count")).toHaveText("70 archivos con estos filtros");
		await page.getByRole("button", { name: "Cargar más" }).click();
		await expect(rows(page)).toHaveCount(70);
		expect(backend.libraryReads.at(-1)).toContain("q=nota-0");
		expect(backend.libraryReads.at(-1)).toContain("before=");
	});
});

test.describe("the Biblioteca: the space meter", () => {
	for (const [used, cls, text] of [
		[1024, "", "Usa 1 GB de 2 GB"],
		[1884, "is-warn", "Usa 1,8 GB de 2 GB · queda poco espacio: eliminá archivos que ya no uses."],
		[
			2048,
			"is-full",
			"Sin espacio (usa 2 GB de 2 GB): los adjuntos nuevos no se suben. Eliminá archivos que ya no uses.",
		],
	] as const)
		test(`at ${Math.round((used / 2048) * 100)} %: «${text.slice(0, 24)}…»`, async ({
			app,
			backend,
			page,
		}) => {
			seed(backend);
			backend.librarySpace = { quotaBytes: 2048 * MB, usedBytes: used * MB };
			await app.login("alice", LIB);
			const meter = page.getByRole("meter", { name: "Espacio usado" });
			await expect(meter).toHaveAttribute("aria-valuetext", text);
			await expect(page.locator(".sh-meter-text")).toHaveText(text);
			if (cls) await expect(page.locator(".sh-meter")).toHaveClass(new RegExp(cls));
		});

	test("deleted files are said apart; a failed read draws no meter", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.sharedFiles[0]!.deleted = true;
		backend.sharedFiles[0]!.size = 180 * MB;
		backend.librarySpace = { quotaBytes: 2048 * MB, usedBytes: 1229 * MB };
		await app.login("alice", LIB);
		await expect(page.locator(".sh-meter-text")).toHaveText(
			"Usa 1,2 GB de 2 GB · además, 180 MB en eliminados",
		);
		backend.libraryFailure = 500;
		await page.reload();
		await expect(page.locator(".sl-state")).toContainText("No se pudo cargar la biblioteca.");
		await expect(page.getByRole("meter")).toHaveCount(0);
	});
});

test.describe("the Biblioteca: selection, Deshacer, Eliminados, Liberar espacio", () => {
	test("a phone: each box is a 44-px target, and a tap beside the box ticks it (SPC-3)", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the touch screen's targets");
		seed(backend);
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		const box = page.getByRole("checkbox", { name: "Seleccionar boton-ok.png" });
		const hit = page.locator(".sl-check-hit", { has: box });
		const b = (await hit.boundingBox())!;
		expectTarget(b, 44);
		// Its corner, off the 22-px box: still the box's tap.
		await hit.click({ position: { x: 3, y: 3 } });
		await expect(box).toBeChecked();
		await expect(page.getByRole("toolbar", { name: "Selección" })).toContainText("1 seleccionado");
	});

	test("5 selected and deleted at once, then «Deshacer» restores them; Escape leaves the selection", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		const bar = page.getByRole("toolbar", { name: "Selección" });
		await expect(bar).toContainText("Ninguno seleccionado");
		await expect(bar.getByRole("button", { name: "Eliminar" })).toBeDisabled();
		await page.getByRole("checkbox", { name: "Seleccionar boton-ok.png" }).click();
		await page
			.getByRole("checkbox", { name: "Seleccionar grabacion-login.webm" })
			.click({ modifiers: ["Shift"] });
		await expect(bar).toContainText("5 seleccionados");
		await bar.getByRole("button", { name: "Eliminar" }).click();
		await expect(page.locator(".sl-state")).toContainText("Todavía no hay archivos.");
		const toast = page.locator(".toast-item", { hasText: "5 archivos eliminados" });
		await expect(toast).toBeVisible();
		// Reachable with the keyboard before it goes: focused, it does not leave.
		await toast.getByRole("button", { name: "Deshacer" }).focus();
		await page.waitForTimeout(8500);
		await expect(toast).toBeVisible();
		await page.keyboard.press("Enter");
		await expect(rows(page)).toHaveCount(5);
		expect(backend.sharedRestores.sort()).toEqual([1, 2, 3, 4, 5]);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		await page.keyboard.press("Escape");
		await expect(bar).toBeHidden();
	});

	test("a partial batch: «Se eliminaron 4 de 5. Este no:» with the reason, the skipped one still marked", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		await page.locator(".sl-list").click({ position: { x: 1, y: 1 } });
		await page.getByRole("checkbox", { name: "Seleccionar boton-ok.png" }).focus();
		await page.keyboard.press(process.platform === "darwin" ? "Meta+A" : "Control+A");
		const bar = page.getByRole("toolbar", { name: "Selección" });
		await expect(bar).toContainText("5 seleccionados (los cargados)");
		// Gone on the server meanwhile.
		backend.sharedFiles = backend.sharedFiles.filter((f) => f.name !== "evidencia.zip");
		await bar.getByRole("button", { name: "Eliminar" }).click();
		const result = page.locator(".sl-result");
		await expect(result).toContainText("Se eliminaron 4 de 5. Este no:");
		await expect(result).toContainText("evidencia.zip — Ya no existe");
		await expect(page.getByRole("checkbox", { name: "Seleccionar evidencia.zip" })).toBeChecked();
	});

	test("«Eliminados»: restore inside the window; an expired row has no «Restaurar»", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const [a, b] = backend.sharedFiles;
		a!.deleted = true;
		a!.deletedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
		b!.deleted = true;
		b!.deletedAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
		await app.login("alice", LIB);
		await page.getByRole("tab", { name: "Eliminados" }).click();
		await expect(page).toHaveURL(new RegExp(`${LIB}/deleted$`));
		await expect(page.locator(".sl-deleted-note")).toContainText(
			"Se pueden restaurar durante 30 días.",
		);
		const fresh = rows(page).filter({ hasText: "grabacion-login.webm" });
		const old = rows(page).filter({ hasText: "Captura_del_boton.png" });
		await expect(old.getByRole("button", { name: /^Restaurar/ })).toHaveCount(0);
		if (!app.mobile) {
			await expect(fresh.locator(".sl-deleted-line")).toContainText(
				"por Vos · se puede restaurar hasta el",
			);
			await expect(old.locator(".sl-deleted-line")).toContainText("venció el");
		}
		await fresh.getByRole("button", { name: "Restaurar grabacion-login.webm" }).click();
		await expect(app.toast("grabacion-login.webm restaurado")).toBeVisible();
		await expect(rows(page)).toHaveCount(1);
		await page.getByRole("tab", { name: "Archivos" }).click();
		await expect(rows(page)).toHaveCount(4);
	});

	test("switching to «Eliminados»: no live file drawn as deleted while it loads, no row reused from that", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await expect(rows(page)).toHaveCount(5);
		// Deleted elsewhere meanwhile: the same id comes back in «Eliminados».
		const f = backend.sharedFiles.find((x) => x.name === "boton-ok.png")!;
		f.deleted = true;
		f.deletedAt = new Date(Date.now() - 86_400_000).toISOString();
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		const deletedPage = (url: URL) =>
			url.pathname.endsWith("/shared") && url.searchParams.get("deleted") === "1";
		await page.route(deletedPage, async (route) => {
			await held;
			await route.fallback();
		});
		await page.getByRole("tab", { name: "Eliminados" }).click();
		// While the page is on its way: no row (the live ones are not this tab's).
		await expect(page.locator(".sl-state")).toHaveText("Cargando…");
		await expect(rows(page)).toHaveCount(0);
		await expect(page.getByRole("button", { name: /^Restaurar/ })).toHaveCount(0);
		release();
		await page.unroute(deletedPage);
		await expect(rows(page)).toHaveCount(1);
		const row = rows(page).filter({ hasText: "boton-ok.png" });
		if (app.mobile)
			await expect(row.locator(".sl-line2")).toHaveText(/^PNG · .+ · hasta el \d+ \S+$/);
		else
			await expect(row.locator(".sl-deleted-line")).toContainText(
				/^Eliminado el \d+ \S+ por Vos · se puede restaurar hasta el \d+ \S+$/,
			);
	});

	test("restoring with no room: the band says what it weighs and what is left", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const f = backend.sharedFiles[0]!;
		f.deleted = true;
		f.deletedAt = new Date(Date.now() - 86_400_000).toISOString();
		f.size = 180 * MB;
		backend.librarySpace = { quotaBytes: 2048 * MB, usedBytes: 2008 * MB };
		await app.login("alice", `${LIB}/deleted`);
		await page.getByRole("button", { name: "Restaurar grabacion-login.webm" }).click();
		await expect(page.locator(".sl-result")).toContainText(
			"No hay espacio para restaurar grabacion-login.webm (pesa 180 MB, quedan 40 MB). Eliminá otro archivo primero.",
		);
		// One file: said at once, and the focus stays on the row that failed.
		await expect(page.locator(".sl-result")).toHaveAttribute("role", "alert");
		await expect(rows(page)).toHaveCount(1);
		await expect(
			page.getByRole("button", { name: "Restaurar grabacion-login.webm" }),
		).toBeFocused();
	});

	test("restoring a batch with room for some: «3 restaurados. 2 no entran:», each with what is left", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const sizes = [500, 10, 600, 20, 30];
		for (const [i, f] of backend.sharedFiles.entries()) {
			f.deleted = true;
			f.deletedAt = new Date(Date.now() - 86_400_000).toISOString();
			f.size = sizes[i]! * MB;
		}
		backend.librarySpace = { quotaBytes: 2048 * MB, usedBytes: 1900 * MB };
		await app.login("alice", `${LIB}/deleted`);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		await page.getByRole("checkbox", { name: "Seleccionar boton-ok.png" }).click();
		await page
			.getByRole("checkbox", { name: "Seleccionar grabacion-login.webm" })
			.click({ modifiers: ["Shift"] });
		const bar = page.getByRole("toolbar", { name: "Selección" });
		await bar.getByRole("button", { name: "Restaurar" }).click();
		const band = page.locator(".sl-result");
		// 148 MB free: 10 + 20 + 30 come back, 88 MB left for the two that do not.
		await expect(band.locator(".sl-result-text")).toHaveText("3 restaurados. 2 no entran:");
		await expect(band).toHaveAttribute("role", "status");
		await expect(band.locator("li")).toHaveText([
			"grabacion-login.webm — No hay espacio para restaurarlo (pesa 500 MB, quedan 88 MB)",
			"notas-login.md — No hay espacio para restaurarlo (pesa 600 MB, quedan 88 MB)",
		]);
		await expect(rows(page)).toHaveCount(2);
	});

	test("«Eliminar definitivamente…» from a row's ⋯: it says it cannot be undone; the toast says what was freed", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		for (const f of backend.sharedFiles) {
			f.deleted = true;
			f.deletedAt = new Date(Date.now() - 86_400_000).toISOString();
			f.size = 3 * MB;
		}
		backend.librarySpace = { quotaBytes: 2048 * MB };
		await app.login("alice", `${LIB}/deleted`);
		await expect(rows(page)).toHaveCount(5);
		const reads = backend.libraryReads.length;
		await page.getByRole("button", { name: "Acciones de evidencia.zip" }).click();
		await page.getByRole("menuitem", { name: "Eliminar definitivamente…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Eliminar definitivamente" });
		await expect(dialog).toContainText(
			"Se borra del disco evidencia.zip (3 MB). No se puede deshacer: solo queda en los backups anteriores.",
		);
		// One file: no count to type, but the focus starts on «Cancelar».
		await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
		await dialog.getByRole("button", { name: "Eliminar definitivamente" }).click();
		await expect(
			app.toast("1 archivo eliminado definitivamente · se liberaron 3 MB"),
		).toBeVisible();
		expect(backend.sharedPurges).toEqual([4]);
		await expect(rows(page)).toHaveCount(4);
		// The meter is the server's again (a content another row names would stay).
		await expect.poll(() => backend.libraryReads.length).toBeGreaterThan(reads);
	});

	test("«Eliminar definitivamente…» on a selection asks for the count; one too recent stays, with when", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		for (const f of backend.sharedFiles) {
			f.deleted = true;
			f.deletedAt = new Date(Date.now() - 86_400_000).toISOString();
			f.size = 2 * MB;
		}
		backend.purgeTooRecent.add(5);
		await app.login("alice", `${LIB}/deleted`);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		await page.getByRole("checkbox", { name: "Seleccionar boton-ok.png" }).click();
		await page.getByRole("checkbox", { name: "Seleccionar evidencia.zip" }).click();
		await page.getByRole("checkbox", { name: "Seleccionar notas-login.md" }).click();
		const bar = page.getByRole("toolbar", { name: "Selección" });
		await bar.getByRole("button", { name: "Eliminar definitivamente…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Eliminar definitivamente" });
		await expect(dialog).toContainText(
			"Se borran del disco 3 archivos eliminados (6 MB). No se puede deshacer: solo quedan en los backups anteriores.",
		);
		const confirm = dialog.getByRole("button", { name: "Eliminar definitivamente" });
		await expect(confirm).toBeDisabled();
		await dialog.getByLabel("Escribí 3 para confirmar").fill("3");
		await confirm.click();
		const band = page.locator(".sl-result");
		await expect(band.locator(".sl-result-text")).toHaveText(
			"Se eliminaron definitivamente 2 de 3. Este no:",
		);
		// The runs' time zone is UTC (playwright.config.ts).
		await expect(band.locator("li")).toHaveText([
			"boton-ok.png — Se subió hace menos de una hora; se puede borrar del disco después de las 15:32",
		]);
		await expect(
			app.toast("2 archivos eliminados definitivamente · se liberaron 4 MB"),
		).toBeVisible();
		await expect(names(page)).toHaveText([
			"boton-ok.png",
			"Captura_del_boton.png",
			"grabacion-login.webm",
		]);
	});

	test("«Liberar espacio…»: nothing to free; then N with the count typed, the toast says what was freed", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", `${LIB}/deleted`);
		await page.getByRole("button", { name: "Liberar espacio…" }).click();
		const nothing = page.getByRole("dialog", { name: "Liberar espacio" });
		await expect(nothing).toContainText("No hay nada para liberar: no hay archivos eliminados.");
		await nothing.getByRole("button", { name: "Cerrar" }).first().click();
		// #169: just deleted — still restorable, so not freed; the dialog says so and until when.
		const recent = backend.sharedFiles[2]!;
		recent.deleted = true;
		recent.deletedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
		// format.ts libraryDate of deletedAt + 30 days, in the runs' time zone (UTC, playwright.config.ts).
		const end = new Date(Date.parse(recent.deletedAt) + 30 * 86_400_000);
		const MONTHS = [
			"ene",
			"feb",
			"mar",
			"abr",
			"may",
			"jun",
			"jul",
			"ago",
			"sep",
			"oct",
			"nov",
			"dic",
		];
		const until = `${end.getUTCDate()} ${MONTHS[end.getUTCMonth()]}`;
		await page.getByRole("button", { name: "Liberar espacio…" }).click();
		await expect(nothing).toContainText(
			`No hay nada para liberar todavía. 1 archivo eliminado todavía se puede restaurar hasta el ${until}; no se libera. «Liberar espacio» borra del disco solo lo eliminado hace más de 30 días.`,
		);
		await nothing.getByRole("button", { name: "Cerrar" }).first().click();
		for (const f of backend.sharedFiles.slice(0, 2)) {
			f.deleted = true;
			f.deletedAt = new Date(Date.now() - 40 * 86_400_000).toISOString();
		}
		await page.getByRole("button", { name: "Liberar espacio…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "Liberar espacio" });
		await expect(dialog).toContainText(
			"Se borran del disco 2 archivos eliminados hace más de 30 días",
		);
		await expect(dialog).toContainText(
			`1 archivo eliminado todavía se puede restaurar hasta el ${until}; no se libera.`,
		);
		const confirm = dialog.getByRole("button", { name: /^Liberar/ });
		await expect(confirm).toBeDisabled();
		await dialog.getByLabel("Escribí 2 para confirmar").fill("2");
		await confirm.click();
		await expect(app.toast(/^Se liberaron .* \(2 archivos\)$/)).toBeVisible();
		expect(backend.collects).toBe(1);
		await expect(rows(page)).toHaveCount(1);
	});

	test("a failed preview offers «Reintentar»", async ({ app, backend, page }) => {
		seed(backend);
		backend.collectFailure = 502;
		await app.login("alice", `${LIB}/deleted`);
		await page.getByRole("button", { name: "Liberar espacio…" }).click();
		const toast = page.locator(".toast-item", {
			hasText: "No se pudo calcular cuánto se puede liberar.",
		});
		await expect(toast).toBeVisible();
		backend.collectFailure = 0;
		await toast.getByRole("button", { name: "Reintentar" }).click();
		await expect(page.getByRole("dialog", { name: "Liberar espacio" })).toBeVisible();
	});

	test("tabs, filters and the selection send nothing to a terminal", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const before = sock.sent.length;
		await page.evaluate((h) => {
			window.location.hash = h;
		}, LIB);
		await expect(rows(page)).toHaveCount(5);
		await typeSearch(page, "login");
		await expect(rows(page)).toHaveCount(2);
		await page.getByRole("tab", { name: "Eliminados" }).click();
		await page.getByRole("tab", { name: "Archivos" }).click();
		await page.getByRole("button", { name: "Seleccionar" }).click();
		await page.keyboard.press("Escape");
		await page.waitForTimeout(400);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - before, "no frame of any kind (no resize)").toBe(0);
	});
});
