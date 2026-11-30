import { expect, test } from "./fixtures.js";

test.describe("auth", () => {
	test("unauthenticated visit shows the login form; a wrong password is explained", async ({
		app,
		page,
	}) => {
		await app.loginViaForm("alice", "nope");
		await expect(page.locator("#auth-error")).toHaveText("Invalid credentials");
		await expect(page.locator("#app-view")).toBeHidden();
	});

	test("login lists the person's sessions; terminated ones only on request", async ({
		app,
		page,
	}) => {
		await app.loginViaForm("alice");
		await expect(page.locator("#app-view")).toBeVisible();
		await app.openSidebar();
		await expect(app.sessionRow("my-project")).toBeVisible();
		await expect(app.sessionRow("docs")).toBeVisible();
		await expect(app.sessionRow("old-poc")).toHaveCount(0);
		await app.showTerminated();
		await expect(app.sessionRow("old-poc")).toBeVisible();
	});

	test("logout returns to the login form; logging back in reloads the list", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.appMenu("logout");
		await expect(page.locator("#auth-view")).toBeVisible();
		await expect(page.locator("#app-view")).toBeHidden();
		expect(backend.current, "the server saw the logout").toBeNull();
		// Nothing of the previous person stays in the DOM behind the login view.
		await expect(page.locator("#session-list .session-item")).toHaveCount(0);
		await expect(page.locator("#terminal-toolbar")).toBeHidden();
		// Logging back in reloads the list from the server.
		await app.loginViaForm("alice");
		await expect(page.locator("#app-view")).toBeVisible();
		await app.openSidebar();
		await expect(app.sessionRow("my-project")).toBeVisible();
	});

	test("an expired cookie (401 on a poll) sends the person back to login with one message", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		backend.current = null; // the server stopped accepting the cookie
		// Both land on the same tick (the next poll's 401); the toast lives 4 s.
		await Promise.all([
			expect(page.locator("#auth-view")).toBeVisible({ timeout: 10_000 }),
			expect(app.toast(/Tu acceso venció/)).toHaveCount(1, { timeout: 10_000 }),
		]);
	});

	test("a 503 on the status shows «no disponible» with a retry, never the login", async ({
		backend,
		page,
	}) => {
		let failing = true;
		backend.override = async (_method, path, route) => {
			if (path !== "/auth/status" || !failing) return false;
			await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
			return true;
		};
		await page.goto("/");
		const retry = page.locator("#auth-retry");
		await expect(page.locator("#auth-unavailable")).toBeVisible();
		await expect(page.locator("#auth-form")).toBeHidden();
		await expect(page.locator("#auth-toggle")).toBeHidden();
		await retry.click();
		await expect(retry).toBeFocused();
		await expect(page.locator("#auth-form")).toBeHidden();
		failing = false;
		await retry.click();
		await expect(page.locator("#auth-form")).toBeVisible();
		await expect(page.locator("#auth-unavailable")).toBeHidden();
	});
});
