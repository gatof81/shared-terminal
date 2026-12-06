import { expect, test } from "./fixtures.js";
import { SESSION_IDS } from "./mockBackend.js";

/**
 * Phone chrome (UX audit 2026-11-13, N3 / M6; #896 H5, H6, H17): the drawer
 * uses the screen it has, a toast covers neither the key bar nor the bar and
 * tabs above the terminal, Pendientes takes the whole screen, and the tab
 * row's controls are finger-sized.
 */
test.describe("phone chrome", () => {
	test.beforeEach(({ app }) => {
		test.skip(!app.mobile, "the narrow-screen layout");
	});

	test("the drawer is as wide as the phone allows, minus a 44-px strip to tap it closed", async ({
		app,
		page,
	}) => {
		// Over a session: with no address the list is the screen, not a drawer.
		await app.login("alice", `#/sessions/${SESSION_IDS.running}`);
		for (const width of [320, 390, 430]) {
			await page.setViewportSize({ width, height: 800 });
			await app.openSidebar();
			const box = (await page.locator("#sidebar").boundingBox())!;
			expect(box.width, `drawer at ${width}px`).toBe(Math.min(380, width - 44));
			// The strip beside it is the backdrop: a tap there closes the drawer.
			await page.mouse.click(width - 20, 400);
			await expect.poll(() => app.sidebarOpen()).toBe(false);
		}
	});

	test("over the terminal a toast sits just above the key bar, clear of the bar and tabs", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		// The harness has no WebGL: opening a terminal raises the renderer notice.
		const toast = page.locator("#toast .toast-item").first();
		await expect(toast).toBeVisible();
		const t = (await toast.boundingBox())!;
		await expect(toast).toHaveText(
			"La terminal se dibuja en modo simple en este dispositivo: funciona igual, algo más lenta.",
		);
		const keys = (await page.locator("#key-bar").boundingBox())!;
		const tabs = (await page.locator("#terminal-tabs").boundingBox())!;
		expect(t.y + t.height).toBeLessThanOrEqual(keys.y);
		expect(keys.y - (t.y + t.height)).toBeLessThan(24);
		expect(t.y).toBeGreaterThan(tabs.y + tabs.height);
		// Inside the screen on both sides.
		const vw = page.viewportSize()!.width;
		expect(t.x).toBeGreaterThanOrEqual(0);
		expect(t.x + t.width).toBeLessThanOrEqual(vw);
	});

	test("Pendientes from the header takes the whole screen", async ({ app, page }) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.running}`);
		await page.locator("#inbox-btn").click();
		const card = page.locator(".acp-inbox-card");
		await expect(card).toBeVisible();
		// Measured once its entrance (motion.css, the sheet's 24 px) is over.
		await card.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished)));
		const box = (await card.boundingBox())!;
		const vp = page.viewportSize()!;
		expect(box.x).toBe(0);
		expect(box.y).toBe(0);
		expect(box.width).toBe(vp.width);
	});

	test("the tab row's controls are at least 40 px and the row keeps its height", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		for (const sel of [
			".tab-close",
			"#tab-add",
			"#terminal-search-btn",
			"#font-size-btn",
			"#actions-btn",
		]) {
			const b = (await page.locator(sel).first().boundingBox())!;
			expect(b.width, `${sel} width`).toBeGreaterThanOrEqual(40);
			expect(b.height, `${sel} height`).toBeGreaterThanOrEqual(40);
		}
		const row = async () => (await page.locator("#terminal-tabs").boundingBox())!.height;
		const h = await row();
		await app.switchView("files");
		await app.switchView("terminal");
		expect(await row()).toBe(h);
	});
});
