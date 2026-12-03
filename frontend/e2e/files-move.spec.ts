import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";

/**
 * «Mover a…» (#895 R-D fase 2, design §1): the folder picker over the same
 * context, its disabled rows with the reason, the 409 inside the dialog,
 * and an open file that follows its move (replaceState).
 */

async function openFiles(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}

const more = (page: Page, path: string) =>
	page.locator(`#files-tree .files-row[data-path="${path}"] + .files-row-more`);
const menuItem = (page: Page, name: string) =>
	page.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: name });
const pickerRow = (page: Page, path: string) =>
	page.locator(`.files-move-row[data-path="${path}"]`);

test.describe("Files «Mover a…»", () => {
	test("an open file moves into a folder and the address follows it", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await page.locator('#files-tree .files-row[data-path="README.md"]').click();
		await expect(page.locator("#files-preview .files-preview-name")).toHaveText("README.md");
		if (app.mobile)
			await page.getByRole("button", { name: "Volver a la lista de archivos" }).click();
		await more(page, "README.md").click();
		await menuItem(page, "Mover a…").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Mover README.md");
		await expect(dialog).toContainText("en el workspace principal");
		// Where it already is: disabled, with the reason in words.
		await expect(pickerRow(page, "")).toContainText("Ya está acá");
		await expect(dialog.getByRole("button", { name: "Mover aquí" })).toBeDisabled();
		await pickerRow(page, "src").click();
		await expect(dialog).toContainText("Destino: src/");
		await dialog.getByRole("button", { name: "Mover aquí" }).click();
		await expect(dialog).toBeHidden();
		const src = backend.fs.entries.src as { entries: Record<string, unknown> };
		expect(Object.keys(src.entries)).toContain("README.md");
		expect(backend.fs.entries["README.md"]).toBeUndefined();
		await expect(page).toHaveURL(/\/files\/src\/README\.md$/);
		await expect(page.locator("#files-preview .files-preview-name")).toHaveText("README.md");
	});

	test("a folder can't go into itself; an existing name is said inside the dialog", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await more(page, "src").click();
		await menuItem(page, "Mover a…").click();
		await expect(pickerRow(page, "src")).toContainText(
			"No se puede mover una carpeta dentro de sí misma",
		);
		await page.keyboard.press("Escape");

		(backend.fs.entries.src as { entries: Record<string, unknown> }).entries["package.json"] = {
			type: "file",
			content: "{}",
		};
		await more(page, "package.json").click();
		await menuItem(page, "Mover a…").click();
		const dialog = page.getByRole("dialog");
		await pickerRow(page, "src").click();
		await dialog.getByRole("button", { name: "Mover aquí" }).click();
		await expect(dialog).toContainText(
			"Ya existe package.json en src/. Renombralo antes o elegí otra carpeta.",
		);
		await expect(dialog).toBeVisible();
		expect(backend.fs.entries["package.json"]).toBeDefined();
	});

	test("keyboard: arrows move, → opens, Enter chooses (it does not confirm)", async ({
		app,
		page,
	}) => {
		test.skip(app.mobile, "a hardware keyboard");
		await openFiles(app, page);
		await more(page, "package.json").click();
		await menuItem(page, "Mover a…").click();
		await expect(pickerRow(page, "")).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(pickerRow(page, "src")).toBeFocused();
		await page.keyboard.press("Enter");
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Destino: src/");
		await expect(dialog).toBeVisible();
	});
});
