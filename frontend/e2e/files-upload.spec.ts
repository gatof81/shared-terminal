import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";

/**
 * Uploading into a folder in Files (#895 R-D fase 1), against the mock's
 * `fs/upload` — which, like the backend, refuses a multipart POST without
 * `X-ST-Upload: 1` (the CSRF guard).
 */

async function openFiles(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}

const menuItem = (page: Page, name: string) =>
	page.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: name });

const file = (name: string, text: string) => ({
	name,
	mimeType: "text/plain",
	buffer: Buffer.from(text),
});

test.describe("Files upload", () => {
	test("three files, one already there: keep both; a protected name is refused", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await page.locator('#files-tree .files-row[data-path="src"] + .files-row-more').click();
		const chooser = page.waitForEvent("filechooser");
		await menuItem(page, "Subir archivos aquí…").click();
		await (await chooser).setFiles([
			file("index.ts", "export {};\n"),
			file("notes.md", "# notes\n"),
			file(".env.local", "X=1\n"),
		]);
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("index.ts ya existe en src/");
		await expect(dialog.getByRole("radio", { name: "Reemplazar" })).toBeChecked();
		await dialog.getByRole("radio", { name: /Conservar los dos \(index \(1\)\.ts\)/ }).check();
		await dialog.getByRole("button", { name: "Continuar" }).click();

		const panel = page.locator("#files-uploads");
		await expect(panel).toContainText("2 subidos a src/ · 1 con error");
		await expect(panel).toContainText("protegidos");
		const src = backend.fs.entries.src as { entries: Record<string, unknown> };
		expect(Object.keys(src.entries).sort()).toEqual([
			"auth.ts",
			"index (1).ts",
			"index.ts",
			"notes.md",
		]);
		expect(backend.fsUploads.map((u) => u.path)).toEqual([
			"src/index (1).ts",
			"src/notes.md",
			"src/.env.local",
		]);
		// The tree shows them (the folder was read again).
		if (!app.mobile) {
			await page.locator('#files-tree .files-row[data-path="src"]').click();
			await expect(page.locator('#files-tree .files-row[data-path="src/notes.md"]')).toBeVisible();
		}
	});

	test("leave existing names out", async ({ app, backend, page }) => {
		await openFiles(app, page);
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Subir archivos aquí…").click();
		await (await chooser).setFiles([file("README.md", "x"), file("new.txt", "y")]);
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("radio", { name: "Omitirlos" }).check();
		await dialog.getByRole("button", { name: "Continuar" }).click();
		await expect(page.locator("#files-uploads")).toContainText("1 subido a la raíz");
		expect(backend.fsUploads.map((u) => u.path)).toEqual(["new.txt"]);
	});

	test("Reemplazar: a second upload with the file's hash replaces it", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Subir archivos aquí…").click();
		await (await chooser).setFiles([file("README.md", "nuevo\n"), file("new.txt", "y")]);
		const dialog = page.getByRole("dialog");
		await expect(dialog.getByRole("radio", { name: "Reemplazar" })).toBeChecked();
		await dialog.getByRole("button", { name: "Continuar" }).click();
		await expect(page.locator("#files-uploads")).toContainText("2 subidos a la raíz");
		expect((backend.fs.entries["README.md"] as { content: string }).content).toBe("nuevo\n");
		// README went twice: refused as `exists` with its hash, then with that hash as its base.
		expect(backend.fsUploads.map((u) => u.path)).toEqual(["README.md", "README.md", "new.txt"]);
		expect(Object.keys(backend.uploadBaseHashes[1] ?? {})).toEqual(["README.md"]);
		expect(backend.uploadBaseHashes[2]).toEqual({});
	});

	test("Reemplazar: a file that changed meanwhile is not overwritten", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		backend.changeOnExists = "cambio del agente\n";
		const chooser = page.waitForEvent("filechooser");
		await page.getByRole("button", { name: "Nuevo…" }).click();
		await menuItem(page, "Subir archivos aquí…").click();
		await (await chooser).setFiles([file("README.md", "nuevo\n")]);
		await page.getByRole("dialog").getByRole("button", { name: "Continuar" }).click();
		const panel = page.locator("#files-uploads");
		await expect(panel).toContainText("Cambió mientras subías; volvé a intentar.");
		await expect(panel.getByRole("button", { name: "Reintentar" })).toBeVisible();
		expect((backend.fs.entries["README.md"] as { content: string }).content).toContain(
			"cambio del agente",
		);
	});

	test("files dropped on a folder's row go into that folder", async ({ app, backend, page }) => {
		test.skip(app.mobile, "no drag and drop on a phone: the menu");
		await openFiles(app, page);
		// A synthetic drop of one file on the «src» row.
		await page.evaluate(() => {
			const target = document.querySelector('#files-tree .files-row[data-path="src"]')!;
			const dt = new DataTransfer();
			dt.items.add(new File(["hi"], "dropped.txt", { type: "text/plain" }));
			target.dispatchEvent(new DragEvent("dragover", { bubbles: true, dataTransfer: dt }));
			target.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: dt }));
		});
		await expect(page.locator("#files-uploads")).toContainText("1 subido a src/");
		expect(backend.fsUploads.map((u) => u.path)).toEqual(["src/dropped.txt"]);
	});
});
