// #169: the selection on a phone, by touch — what the owner hit on an iPhone.
// A tap on a row's box marks it (and the box shows it), and the way out of
// the mode is on screen and works, in the Biblioteca and in Files, at 390 and
// 360 px and with «Muy grande». Runs on the `webkit` project too.

import type { Locator, Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const LIB = `#/projects/${PROJECT_IDS.web}/shared`;

function seed(backend: MockBackend): void {
	backend.enableConversations();
	for (let i = 1; i <= 30; i++)
		backend.addShared({
			name: `captura-${String(i).padStart(2, "0")}.png`,
			mime: "image/png",
			content: Buffer.from(`c${i}`),
			author: "dev",
			conversationId: CONV_IDS.backend,
		});
}

/** Wholly inside the viewport and the topmost element at its centre (not covered). */
async function expectReachable(page: Page, target: Locator): Promise<void> {
	await expect(target).toBeVisible();
	const box = await target.boundingBox();
	const vp = page.viewportSize()!;
	expect(box, "laid out").not.toBeNull();
	expect(box!.x).toBeGreaterThanOrEqual(0);
	expect(box!.y).toBeGreaterThanOrEqual(0);
	expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 0.5);
	expect(box!.y + box!.height).toBeLessThanOrEqual(vp.height + 0.5);
	const hit = await target.evaluate((node) => {
		const r = node.getBoundingClientRect();
		const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
		return at !== null && (at === node || node.contains(at));
	});
	expect(hit, "not covered by another element").toBe(true);
}

async function setTextSize(page: Page, big: boolean): Promise<void> {
	if (big) await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
}

const CASES = [
	{ width: 390, big: false },
	{ width: 360, big: false },
	{ width: 390, big: true },
	{ width: 360, big: true },
] as const;

test.describe("the selection by touch", () => {
	test("Biblioteca: a tap on a row's box marks it and shows it checked; a second tap unmarks", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Seleccionar" }).click();
		const bar = page.getByRole("toolbar", { name: "Selección" });
		const box = page.getByRole("checkbox", { name: "Seleccionar captura-30.png" });
		const touch = app.mobile ? (l: Locator) => l.tap() : (l: Locator) => l.click();
		await touch(box);
		await expect(bar).toContainText("1 seleccionado");
		await expect(box).toBeChecked();
		await touch(box);
		await expect(bar).toContainText("Ninguno seleccionado");
		await expect(box).not.toBeChecked();
	});

	for (const { width, big } of CASES) {
		const label = `${width} px${big ? ", «Muy grande»" : ""}`;

		test(`Biblioteca at ${label}: «Cancelar» is on screen and leaves the mode`, async ({
			app,
			backend,
			page,
		}) => {
			test.skip(!app.mobile, "a phone's width");
			await page.setViewportSize({ width, height: 844 });
			await setTextSize(page, big);
			seed(backend);
			await app.login("alice", LIB);
			await page.getByRole("button", { name: "Seleccionar" }).tap();
			const bar = page.getByRole("toolbar", { name: "Selección" });
			await page.getByRole("checkbox", { name: "Seleccionar captura-30.png" }).tap();
			await expect(bar).toContainText("1 seleccionado");
			const cancel = bar.getByRole("button", { name: "Cancelar" });
			await expectReachable(page, cancel);
			await cancel.tap();
			await expect(bar).toBeHidden();
			await expect(page.getByRole("button", { name: "Seleccionar" })).toBeVisible();
		});

		test(`Files at ${label}: the ✕ is on screen and leaves the mode`, async ({ app, page }) => {
			test.skip(!app.mobile, "a phone's width");
			await page.setViewportSize({ width, height: 844 });
			await setTextSize(page, big);
			await openFiles(app, page);
			await page.getByRole("button", { name: "Más acciones de Files" }).tap();
			await page
				.locator('[role="menu"].action-menu [role="menuitem"]', { hasText: "Seleccionar" })
				.tap();
			const bar = page.locator("#files-selbar");
			await page.locator('#files-tree .files-row[data-path="README.md"]').tap();
			await expect(bar).toContainText("1 seleccionado");
			const cancel = bar.getByRole("button", { name: "Cancelar" });
			await expectReachable(page, cancel);
			await cancel.tap();
			await expect(bar).toBeHidden();
		});
	}
});

async function openFiles(app: App, page: Page): Promise<void> {
	await app.login("alice");
	await app.openSession("my-project");
	await app.switchView("files");
	await expect(page.locator("#files-tree")).toContainText("README.md");
}
