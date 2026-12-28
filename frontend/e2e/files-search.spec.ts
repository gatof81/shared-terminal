import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";

/**
 * Files' search by name and folder download (#895 R-D fase 1), against the
 * mock's `fs/search` and `fs/archive`.
 */

async function openFiles(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}

async function search(app: App, page: Page, q: string): Promise<void> {
	if (app.mobile) await page.getByRole("button", { name: "Buscar por nombre" }).click();
	await page.locator("#files-search-input").fill(q);
}

const menuItem = (page: Page, name: string) =>
	page.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: name });

test.describe("Files search and download", () => {
	test("results replace the tree; Escape gives it back; a result opens in the tree", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await search(app, page, "a");
		// One character searches nothing.
		await page.waitForTimeout(400);
		expect(backend.searches).toHaveLength(0);

		await page.locator("#files-search-input").fill("au");
		const results = page.locator("#files-results");
		await expect(results.locator(".files-result")).toHaveCount(1);
		await expect(results.locator(".files-result b")).toHaveText("au");
		await expect(results).toContainText("No busca en rutas protegidas");
		await expect(page.locator("#files-tree")).toBeHidden();

		await page.locator("#files-search-input").press("Escape");
		await expect(page.locator("#files-search-input")).toHaveValue("");
		if (!app.mobile) await expect(page.locator("#files-tree")).toBeVisible();

		await search(app, page, "env");
		// .env is restricted: never a result.
		await expect(results).toContainText("Ningún archivo se llama como «env»");

		await page.locator("#files-search-input").fill("auth");
		await expect(results.locator(".files-result")).toHaveCount(1);
		await page.locator("#files-search-input").press("ArrowDown");
		await expect(results.locator(".files-result").first()).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.locator("#files-preview .files-preview-name")).toHaveText("auth.ts");
		if (app.mobile)
			await page.getByRole("button", { name: "Volver a la lista de archivos" }).click();
		await expect(page.locator('#files-tree .files-row[data-path="src"]')).toHaveAttribute(
			"aria-expanded",
			"true",
		);
	});

	test("a folder's download: the plan first, then the browser downloads it", async ({
		app,
		backend,
		page,
	}) => {
		await openFiles(app, page);
		await page.locator('#files-tree .files-row[data-path="src"] + .files-row-more').click();
		await menuItem(page, "Descargar carpeta").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("Descargar src/");
		await expect(dialog).toContainText("2 archivos");
		await expect(dialog).toContainText("como src.tar.gz");
		// The link the app clicks: recorded, not followed (its tab is the
		// browser's; the archive itself is the backend's tests').
		await page.evaluate(() => {
			const w = window as unknown as { __links: Array<Record<string, string>> };
			w.__links = [];
			HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
				w.__links.push({ href: this.href, target: this.target, rel: this.rel });
			};
		});
		const before = page.url();
		await dialog.getByRole("button", { name: "Descargar" }).click();
		await expect(
			page.locator(".toast-item", { hasText: "Descarga iniciada: src.tar.gz" }),
		).toBeVisible();
		const links = await page.evaluate(
			() => (window as unknown as { __links: Array<Record<string, string>> }).__links,
		);
		// Another tab: an error answer (429, 413, 404…) never replaces the app.
		expect(links).toHaveLength(1);
		expect(links[0]).toMatchObject({ target: "_blank", rel: "noopener" });
		expect(links[0]!.href).toMatch(/\/fs\/archive\?path=src$/);
		expect(page.url()).toBe(before);
		expect(backend.archiveReads).toEqual([{ paths: ["src"], check: true }]);
	});

	test("over the cap: only «Cerrar», nothing downloads", async ({ app, backend, page }) => {
		backend.archiveLimit = 10;
		await openFiles(app, page);
		await page.getByRole("button", { name: "Más acciones de Files" }).click();
		await menuItem(page, "Descargar todo").click();
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("el tope para descargar desde acá");
		// The action «Cerrar», not the header's × (its name is «Cerrar» too).
		await dialog.getByRole("button", { name: "Cerrar" }).last().click();
		expect(backend.archiveReads.every((r) => r.check)).toBe(true);
	});
});
