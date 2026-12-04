import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";

/**
 * Multiple selection in Files (#895 R-D fase 2, design §2): «Seleccionar»,
 * the bar, a batch's partial result kept in place with the reasons, and
 * what a marked folder already holds not being sent.
 */

async function openFiles(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}

const row = (page: Page, path: string) =>
	page.locator(`#files-tree .files-row[data-path="${path}"]`);
const bar = (page: Page) => page.locator("#files-selbar");

async function startSelecting(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Más acciones de Files" }).click();
	await page
		.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Seleccionar" })
		.click();
	await expect(bar(page)).toContainText("Ninguno seleccionado");
}

test.describe("Files selection", () => {
	test("delete several: a partial result keeps the skipped marked, with the reason", async ({
		app,
		backend,
		page,
	}) => {
		// src holds a .git: its delete is refused whole (contains-protected).
		(backend.fs.entries.src as { entries: Record<string, unknown> }).entries[".git"] = {
			type: "dir",
			entries: {},
		};
		await openFiles(app, page);
		await startSelecting(page);
		await expect(page.locator("#files-tree")).toHaveAttribute("aria-multiselectable", "true");
		await row(page, "package.json").click();
		await row(page, "src").click();
		await expect(bar(page)).toContainText("2 seleccionados");
		// A protected path can't be marked.
		await row(page, ".env").click({ force: true });
		await expect(bar(page)).toContainText("2 seleccionados");

		await bar(page).getByRole("button", { name: "Eliminar…" }).click();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog).toContainText("Eliminar 2 elementos");
		await expect(dialog).toContainText("package.json y src/");
		// A folder in it: the count is typed.
		const go = dialog.getByRole("button", { name: "Eliminar 2" });
		await expect(go).toBeDisabled();
		await dialog.getByRole("textbox").fill("2");
		await go.click();

		const result = page.locator("#files-result");
		await expect(result).toContainText("Se eliminaron 1 de 2. Este no:");
		await expect(result).toContainText("Contiene .git o .st: se borra desde el Terminal");
		expect(backend.fs.entries["package.json"]).toBeUndefined();
		expect(backend.fs.entries.src).toBeDefined();
		// Still selecting, with only the skipped one marked.
		await expect(bar(page)).toContainText("1 seleccionado");
		await expect(row(page, "src")).toHaveAttribute("aria-selected", "true");
		expect(backend.batches).toEqual([{ op: "delete", paths: ["package.json", "src"] }]);
	});

	test("what a marked folder holds is not sent; move several to a folder", async ({
		app,
		backend,
		page,
	}) => {
		(backend.fs.entries as Record<string, unknown>).docs = { type: "dir", entries: {} };
		await openFiles(app, page);
		await row(page, "src").click(); // open it
		await startSelecting(page);
		await row(page, "src").click();
		// Inside a marked folder: marked and off, «Incluido en src/».
		await expect(row(page, "src/auth.ts")).toHaveAttribute("aria-selected", "true");
		await expect(row(page, "src/auth.ts")).toHaveAttribute("title", "Incluido en src/");
		await row(page, "README.md").click();
		await expect(bar(page)).toContainText("2 seleccionados");

		if (app.mobile) {
			// A phone: one row — «Mover a…» is in the bar's ⋯.
			await bar(page).getByRole("button", { name: "Más acciones de la selección" }).click();
			await page.getByRole("menuitem", { name: "Mover a…" }).click();
		} else await bar(page).getByRole("button", { name: "Mover a…" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Mover 2 elementos");
		await page.locator('.files-move-row[data-path="docs"]').click();
		await dialog.getByRole("button", { name: "Mover aquí" }).click();
		await expect(bar(page)).toBeHidden();
		expect(backend.batches).toEqual([{ op: "move", paths: ["README.md", "src"], to: "docs" }]);
		const docs = backend.fs.entries.docs as { entries: Record<string, unknown> };
		expect(Object.keys(docs.entries).sort()).toEqual(["README.md", "src"]);
	});

	test("download a selection: one archive with every path, after its plan", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await startSelecting(page);
		await row(page, "README.md").click();
		await row(page, "package.json").click();
		if (app.mobile) {
			// A phone: one row — «Descargar» is in the bar's ⋯.
			await bar(page).getByRole("button", { name: "Más acciones de la selección" }).click();
			await page.getByRole("menuitem", { name: "Descargar" }).click();
		} else await bar(page).getByRole("button", { name: "Descargar" }).click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Descargar 2 elementos");
		await expect(dialog).toContainText("2 archivos");
		await expect(dialog).toContainText("como workspace-seleccion.tar.gz");
		await dialog.getByRole("button", { name: "Cancelar" }).click();
		expect(backend.archiveReads).toEqual([{ paths: ["README.md", "package.json"], check: true }]);
	});

	test("Ctrl+click enters the mode; Escape leaves it", async ({ app, page }) => {
		test.skip(app.mobile, "modifier keys on a desktop");
		await openFiles(app, page);
		await row(page, "README.md").click({ modifiers: ["ControlOrMeta"] });
		await expect(bar(page)).toContainText("1 seleccionado");
		await row(page, "README.md").focus();
		await page.keyboard.press("Escape");
		await expect(bar(page)).toBeHidden();
	});

	test("a phone: Back leaves the selection mode before it leaves Files", async ({ app, page }) => {
		test.skip(!app.mobile, "the phone's Back");
		await openFiles(app, page);
		const url = page.url();
		await startSelecting(page);
		await row(page, "README.md").click();
		await expect(bar(page)).toContainText("1 seleccionado");
		await page.goBack();
		await expect(bar(page)).toBeHidden();
		expect(page.url()).toBe(url);
		await expect(page.locator("#files-tree")).toBeVisible();
		// «Cancelar» takes the mode's entry with it: one Back is not spent on it.
		await startSelecting(page);
		await bar(page).getByRole("button", { name: "Cancelar" }).click();
		await expect(bar(page)).toBeHidden();
		await expect
			.poll(() => page.evaluate(() => (history.state as { layer?: string })?.layer ?? null))
			.toBeNull();
	});
});
