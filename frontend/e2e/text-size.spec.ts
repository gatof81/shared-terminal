// «Tamaño del texto» (#896): the account menu's first row sets the root
// size (100 / 112.5 / 125 %), kept on the device and applied before the
// first paint. At every size the terminal invariant holds: a view switch
// sends no resize. The size change itself is an explicit action that may
// send ONE (the bars above the terminal are in rem).

import { expect, test } from "./fixtures.js";

const SIZES = [
	{ name: "Grande", px: "18px" },
	{ name: "Muy grande", px: "20px" },
	{ name: "Normal", px: "16px" },
] as const;

const rootPx = (page: import("@playwright/test").Page) =>
	page.evaluate(() => getComputedStyle(document.documentElement).fontSize);

test.describe("Tamaño del texto", () => {
	test("chosen in the account menu, applied live, kept across a reload", async ({ app, page }) => {
		await app.login("alice");
		expect(await rootPx(page)).toBe("16px");
		await app.openUserMenu();
		const group = page.getByRole("group", { name: "Tamaño del texto" });
		await expect(group.getByRole("menuitemradio")).toHaveText(["Normal", "Grande", "Muy grande"]);
		await expect(group.getByRole("menuitemradio", { name: "Normal" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await group.getByRole("menuitemradio", { name: "Muy grande" }).click();
		// Applied at once; the menu stays open to compare.
		expect(await rootPx(page)).toBe("20px");
		await expect(group.getByRole("menuitemradio", { name: "Muy grande" })).toHaveAttribute(
			"aria-checked",
			"true",
		);
		await expect(page.locator('[role="menu"].action-menu')).toBeVisible();
		await app.escape();

		// Before the app's module runs: the same-origin early script.
		await page.reload();
		expect(await rootPx(page)).toBe("20px");
		await expect(page.locator("#app-view")).toBeVisible();
		// Nothing overflows sideways at the largest size.
		expect(
			await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
		).toBe(true);

		await app.openUserMenu();
		await page
			.getByRole("group", { name: "Tamaño del texto" })
			.getByRole("menuitemradio", { name: "Normal" })
			.click();
		expect(await rootPx(page)).toBe("16px");
		expect(await page.evaluate(() => localStorage.getItem("st:text-size"))).toBeNull();
		expect(app.errors).toEqual([]);
	});

	test("at each size: a size change sends at most one resize, a view switch none", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const resizes = () => sock.sent.filter((f) => f.type === "resize").length;

		for (const size of SIZES) {
			const before = resizes();
			await app.openUserMenu();
			await page
				.getByRole("group", { name: "Tamaño del texto" })
				.getByRole("menuitemradio", { name: size.name, exact: true })
				.click();
			await app.escape();
			expect(await rootPx(page)).toBe(size.px);
			await page.waitForTimeout(400);
			expect(resizes() - before, `${size.name}: one resize at most`).toBeLessThanOrEqual(1);

			const r0 = resizes();
			await app.switchView("files");
			await app.switchView("git");
			await app.switchView("terminal");
			await app.switchView("files");
			await app.switchView("terminal");
			await page.waitForTimeout(400);
			expect(resizes() - r0, `${size.name}: no resize from a view switch`).toBe(0);
			expect(backend.terminalSockets.length, "no new socket").toBe(1);
		}
		expect(app.errors).toEqual([]);
	});
});
