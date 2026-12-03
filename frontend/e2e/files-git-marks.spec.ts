import { expect, test } from "./fixtures.js";

/**
 * Git marks in Files (#895 R-D fase 2, design §3): the root repository's
 * status through Git view's queue, «Ver cambios ›», and a stopped session
 * with no marks, no error and no git request.
 */
test.describe("Files git marks", () => {
	test("letters and folder dots from one status read; «Ver cambios ›» opens Git on the file", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("files");
		const mark = (path: string) =>
			page.locator(`#files-tree .files-row[data-path="${path}"] .files-row-git`);
		await expect(mark("src")).toHaveText("•");
		await expect(page.locator("#files-git-line")).toContainText("Estado de Git de las");
		await expect(mark("README.md")).toHaveText("");
		await page.locator('#files-tree .files-row[data-path="src"]').click();
		await expect(mark("src/auth.ts")).toHaveText("M");
		await expect(page.locator('#files-tree .files-row[data-path="src/auth.ts"]')).toContainText(
			", modificado",
		);
		// Exactly one status read: Files rides Git view's queue, no reads of its own per render.
		const statusReads = backend.requests.filter((r) => r.path.includes("/git/status")).length;
		expect(statusReads).toBe(1);

		await page.locator('#files-tree .files-row[data-path="src/auth.ts"] + .files-row-more').click();
		await page
			.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Ver cambios ›" })
			.click();
		await expect(page.locator("#git-view")).toBeVisible();
		await expect(page).toHaveURL(/\/git\/unstaged:src\/auth\.ts$/);
	});

	test("a stopped session: no marks, the line says why, no git request", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("docs");
		await app.switchView("files");
		await expect(page.locator("#files-tree")).toContainText("README.md");
		await expect(page.locator("#files-git-line")).toHaveText(
			"Sin estado de Git: la sesión está detenida",
		);
		await expect(page.locator('#files-tree .files-row[data-path="src"] .files-row-git')).toHaveText(
			"",
		);
		expect(backend.requests.some((r) => r.path.includes("/git/"))).toBe(false);
	});
});
