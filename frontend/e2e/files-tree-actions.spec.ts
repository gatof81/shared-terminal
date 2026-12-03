import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";

/**
 * Files' tree actions (#895 R-D fase 1): new file / folder from «+», a
 * row's ⋯ (rename, delete, copy path), the keyboard (F2, Supr, Shift+F10)
 * and the stopped-session strip — against the mock's fs routes, with the
 * terminal invariant on the wire.
 */

async function openFiles(app: App, page: Page, session = "my-project"): Promise<void> {
	await app.login("alice");
	await app.openSession(session);
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}

const row = (page: Page, path: string) =>
	page.locator(`#files-tree .files-row[data-path="${path}"]`);
const rowMore = (page: Page, path: string) =>
	page.locator(`#files-tree .files-row[data-path="${path}"] + .files-row-more`);
const menuItem = (page: Page, name: string) =>
	page.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: name });

test.describe("Files tree actions", () => {
	test("«+» creates a file that opens in the editor, and a folder", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Nuevo archivo").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Nuevo archivo en la raíz");
		const input = dialog.getByRole("textbox");
		await input.fill("a/b");
		await dialog.getByRole("button", { name: "Crear" }).click();
		await expect(dialog).toContainText("Un nombre, sin /");
		await input.fill("README.md");
		await dialog.getByRole("button", { name: "Crear" }).click();
		await expect(dialog).toContainText("Ya existe README.md en la raíz");
		await input.fill("notes.md");
		await dialog.getByRole("button", { name: "Crear" }).click();
		await expect(dialog).toBeHidden();
		expect(backend.fs.entries["notes.md"]).toEqual({ type: "file", content: "" });
		// A new file opens straight in the editor.
		await expect(page.locator("#files-preview .cm-content")).toBeVisible();
		await expect(page.locator("#files-preview .files-preview-name")).toContainText("notes.md");

		if (app.mobile)
			await page.getByRole("button", { name: "Volver a la lista de archivos" }).click();
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Nueva carpeta").click();
		await page.getByRole("dialog").getByRole("textbox").fill("docs");
		await page.getByRole("dialog").getByRole("button", { name: "Crear" }).click();
		await expect(row(page, "docs")).toHaveAttribute("aria-expanded", "true");
		expect(backend.fs.entries.docs).toEqual({ type: "dir", entries: {} });
	});

	test("rename and delete from a row's ⋯; a folder asks for its name", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		const sock = backend.terminalSockets[0];
		const frames = sock?.sent.length ?? 0;

		await rowMore(page, "src").click();
		await menuItem(page, "Renombrar…").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByRole("textbox")).toHaveValue("src");
		await dialog.getByRole("textbox").fill("lib");
		await dialog.getByRole("button", { name: "Renombrar" }).click();
		await expect(row(page, "lib")).toBeVisible();
		await expect(row(page, "src")).toHaveCount(0);
		expect(Object.keys(backend.fs.entries)).toContain("lib");

		await rowMore(page, "lib").click();
		await menuItem(page, "Eliminar…").click();
		const confirm = page.getByRole("alertdialog");
		await expect(confirm).toContainText("Eliminar lib/");
		const go = confirm.getByRole("button", { name: "Eliminar", exact: true });
		await expect(go).toBeDisabled();
		await confirm.getByRole("textbox").fill("lib");
		await go.click();
		await expect(row(page, "lib")).toHaveCount(0);
		expect(backend.fs.entries.lib).toBeUndefined();
		expect(backend.fileOps.at(-1)?.query).toContain("recursive=true");

		// Nothing of it reached the terminal.
		if (sock) expect(sock.sent.length - frames).toBe(0);
	});

	test("keyboard: F2 renames, Supr deletes, Shift+F10 opens the row's menu", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "a hardware keyboard on the tree");
		await openFiles(app, page);
		await row(page, "package.json").focus();
		await page.keyboard.press("F2");
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Renombrar package.json");
		// The base is selected, not the extension: typing keeps «.json».
		await page.keyboard.type("pkg");
		await expect(dialog.getByRole("textbox")).toHaveValue("pkg.json");
		await page.keyboard.press("Enter");
		await expect(row(page, "pkg.json")).toBeVisible();

		await row(page, "pkg.json").focus();
		await page.keyboard.press("Delete");
		const confirm = page.getByRole("alertdialog");
		await expect(confirm).toContainText("Eliminar pkg.json");
		await confirm.getByRole("button", { name: "Eliminar", exact: true }).click();
		await expect(row(page, "pkg.json")).toHaveCount(0);
		expect(backend.fs.entries["pkg.json"]).toBeUndefined();

		await row(page, "README.md").focus();
		await page.keyboard.press("Shift+F10");
		await expect(menuItem(page, "Copiar ruta en el contenedor")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(row(page, "README.md")).toBeFocused();
	});

	test("a protected path's actions are off, with the reason", async ({ app, page }) => {
		await openFiles(app, page);
		await rowMore(page, ".env").click();
		const rename = menuItem(page, "Renombrar…");
		await expect(rename).toBeDisabled();
		await expect(page.locator('[role="menu"].action-menu')).toContainText(
			"Ruta protegida: no se modifica desde la interfaz",
		);
	});

	test("on a stopped session: the strip, and the action continues once it runs", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page, "docs");
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Nuevo archivo").click();
		const strip = page.locator("#files-strip");
		await expect(strip).toContainText("detenida");
		expect(backend.fileOps).toHaveLength(0);
		await strip.getByRole("button", { name: "Poner en marcha" }).click();
		// Running: the dialog the person asked for opens by itself.
		await expect(page.getByRole("dialog")).toContainText("Nuevo archivo en la raíz");
		await expect(strip).toBeHidden();
	});
});
