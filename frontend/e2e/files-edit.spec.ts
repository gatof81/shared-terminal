import { createHash } from "node:crypto";
import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";

/**
 * Files' editor (#895 R-D fase 1): edit, save, and the `409 stale`
 * conflict, against the mock's PUT /fs/file — with the terminal invariant
 * on the wire: opening the editor, typing in it (keyboard up on a phone)
 * and saving send no resize and open no socket.
 */

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

async function openReadme(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.expectTerminalReady();
	await page.waitForTimeout(300); // let the attach's own fit settle
	await app.switchView("files");
	await page.locator("#files-tree .files-row", { hasText: "README.md" }).click();
	await expect(page.locator("#files-preview .files-preview-name")).toHaveText("README.md");
}

const editor = (page: Page) => page.locator("#files-preview .cm-content");
const meta = (page: Page) => page.locator("#files-preview .files-preview-meta");

test.describe("Files editor", () => {
	test("edits and saves a file; no resize, no new socket", async ({ app, backend, page }) => {
		await openReadme(app, page);
		const sock = backend.terminalSockets[0]!;
		const sockets = backend.terminalSockets.length;
		const frames = sock.sent.length;

		const context = page.locator("#files-context");
		await expect(context).toHaveText("Sesión «my-project» · rama main · /home/developer/workspace");
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await expect(editor(page)).toBeVisible();
		await expect(meta(page)).toHaveText("Editando");
		await expect(context).toHaveText(/^Editando en: Sesión «my-project»/);
		await editor(page).click();
		await page.keyboard.press("ControlOrMeta+End");
		await page.keyboard.type("\nEdited from the e2e.");
		await expect(meta(page)).toHaveText("Sin guardar");
		// The tree's row says it too (hidden behind the editor on a phone).
		await expect(
			page.locator('#files-tree .files-row[data-path="README.md"] .visually-hidden'),
		).toHaveText(", sin guardar");
		await page.keyboard.press("ControlOrMeta+s");
		await expect(meta(page)).toHaveText(/^Guardado /);

		const readme = backend.fs.entries["README.md"] as { content: string };
		expect(readme.content).toBe(
			"# my-project\n\nA sample workspace for the e2e harness.\n\n- [auth](src/auth.ts)\n\nEdited from the e2e.",
		);
		expect(backend.fileWrites).toHaveLength(1);
		expect(backend.fileWrites[0]!.baseHash).toBe(
			sha("# my-project\n\nA sample workspace for the e2e harness.\n\n- [auth](src/auth.ts)\n"),
		);

		await page.waitForTimeout(300);
		expect(backend.terminalSockets.length, "no new terminal socket").toBe(sockets);
		expect(sock.sent.length - frames, "nothing reached the terminal").toBe(0);
	});

	test("a change on disk meanwhile is a conflict: compare, then overwrite", async ({
		app,
		backend,
		page,
	}) => {
		await openReadme(app, page);
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await expect(editor(page)).toBeVisible();
		await editor(page).click();
		await page.keyboard.press("ControlOrMeta+Home");
		await page.keyboard.type("MINE ");
		// An agent rewrites the file while the person edits.
		(backend.fs.entries["README.md"] as { content: string }).content = "# by the agent\n";
		await page.getByRole("button", { name: "Guardar", exact: true }).click();

		const panel = page.locator("#files-preview .files-edit-panel");
		await expect(panel).toHaveAttribute("role", "alert");
		await expect(panel).toContainText("README.md cambió desde que lo abriste");
		expect((backend.fs.entries["README.md"] as { content: string }).content).toBe(
			"# by the agent\n",
		);

		await panel.getByRole("button", { name: "Ver lo que cambió" }).click();
		await expect(page.locator("#files-preview .files-edit-diff-caption")).toHaveText(
			"Disco ↔ Tus cambios",
		);
		await expect(page.locator("#files-preview .cm-deletedChunk")).toContainText("# by the agent");

		await panel.getByRole("button", { name: "Sobrescribir…" }).click();
		const dialog = page.getByRole("alertdialog");
		await expect(dialog).toContainText("Sobrescribir README.md");
		await dialog.getByRole("button", { name: "Sobrescribir" }).click();
		await expect(meta(page)).toHaveText(/^Guardado /);
		expect((backend.fs.entries["README.md"] as { content: string }).content).toMatch(
			/^MINE # my-project/,
		);
		await expect(panel).toBeHidden();
	});

	test("a draft survives leaving the file and comes back as it was", async ({ app, page }) => {
		await openReadme(app, page);
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await editor(page).click();
		await page.keyboard.press("ControlOrMeta+Home");
		await page.keyboard.type("DRAFT ");
		if (app.mobile)
			await page.getByRole("button", { name: "Volver a la lista de archivos" }).click();
		await page.locator("#files-tree .files-row", { hasText: "package.json" }).click();
		await expect(page.locator("#files-preview .files-preview-name")).toHaveText("package.json");
		if (app.mobile)
			await page.getByRole("button", { name: "Volver a la lista de archivos" }).click();
		await expect(page.locator("#files-drafts-btn")).toHaveText("● 1 sin guardar");
		await page.locator("#files-tree .files-row", { hasText: "README.md" }).click();
		await expect(editor(page)).toContainText("DRAFT # my-project");
		await expect(meta(page)).toHaveText("Sin guardar");
	});
});

test.describe("Files editor with an agent at work", () => {
	test("the strip says it; saving confirms once per file and run", async ({
		app,
		backend,
		page,
	}) => {
		// @dev runs a message in its principal workspace (the mock's seed).
		backend.enableConversations();
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/tools/dev/~/files/README.md`);
		// In Herramientas its strip is the context line: no second one.
		await expect(page.locator("#files-context")).toBeHidden();
		await expect(page.locator("#files-agent")).toContainText(
			"@dev está trabajando en el workspace principal ahora",
		);
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await editor(page).click();
		await page.keyboard.type("1");
		await page.keyboard.press("ControlOrMeta+s");
		const dialog = page.getByRole("dialog");
		await expect(dialog).toContainText("@dev está trabajando acá");
		// The focus starts on Cancelar: Enter does not save unread.
		await expect(dialog.getByRole("button", { name: "Cancelar" })).toBeFocused();
		await dialog.getByRole("checkbox").check();
		await dialog.getByRole("button", { name: "Guardar igual" }).click();
		await expect(meta(page)).toHaveText(/^Guardado /);
		// Same file, same run: no second question.
		await editor(page).click();
		await page.keyboard.type("2");
		await page.keyboard.press("ControlOrMeta+s");
		await expect(meta(page)).toHaveText(/^Guardado /);
		await expect(dialog).toBeHidden();
		expect(backend.fileWrites).toHaveLength(2);
	});
});

// #387: a 360 px phone at «Grande» / «Muy grande» with a draft (the «● 1»
// chip): the path bar stays one row (↻ goes into ⋯) and «Guardar» stays on
// the name's row, so the file starts two rows under the session's bar.
for (const size of [
	{ id: "large", name: "Grande" },
	{ id: "xlarge", name: "Muy grande" },
])
	test(`360 px at «${size.name}»: the bar one row, «Guardar» by the name (#387)`, async ({
		app,
		page,
	}, info) => {
		test.skip(!app.mobile, "a phone's width");
		await page.setViewportSize({ width: 360, height: 844 });
		await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size.id);
		await openReadme(app, page);
		await page.getByRole("button", { name: "Editar README.md" }).click();
		await editor(page).click();
		await page.keyboard.type("MINE ");
		await expect(meta(page)).toHaveText("Sin guardar");
		const box = async (sel: string) => (await page.locator(sel).boundingBox())!;
		const crumbs = await box("#files-breadcrumbs");
		await expect(page.locator("#files-drafts-btn")).toBeVisible();
		await expect(page.locator("#files-refresh-btn")).toBeHidden();
		for (const id of [
			"#files-drafts-btn",
			"#files-search-btn",
			"#files-new-btn",
			"#files-more-btn",
		])
			expect((await box(id)).y, `${id} on the trail's row`).toBeLessThan(crumbs.y + crumbs.height);
		const save = await box("#files-preview .files-edit-header .btn.primary");
		const name = await box("#files-preview .files-preview-name");
		expect(save.y, "«Guardar» on the name's row").toBeLessThan(name.y + name.height);
		// The name keeps at least its first word (5rem); «Sin guardar» is the dot alone.
		const rem = await page.evaluate(() =>
			Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
		);
		expect(name.width).toBeGreaterThanOrEqual(5 * rem - 1);
		await expect(meta(page)).toBeHidden();
		await expect(page.getByRole("img", { name: "Sin guardar" })).toBeVisible();
		const back = await box("#files-preview .files-edit-header .files-mobile-only");
		expect(back.width).toBeGreaterThanOrEqual(44);
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);
		// Two rows (the path bar and the file's header) between the session's bar and the file.
		const bar = await box("#files-header");
		const head = await box("#files-preview .files-edit-header");
		const code = await box("#files-preview .cm-editor");
		expect(head.height).toBeLessThan(2 * save.height);
		expect(code.y - bar.y).toBeLessThanOrEqual(2 * (save.height + 20));
		await info.attach(`files-360-${size.id}`, {
			body: await page.screenshot(),
			contentType: "image/png",
		});
		// ↻ is in ⋯.
		await page.locator("#files-more-btn").click();
		const item = page.getByRole("menuitem", { name: "Actualizar" });
		await expect(item).toBeVisible();
		await item.click();
		await expect(meta(page)).toHaveText("Sin guardar");
	});
