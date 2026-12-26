import { expect, test } from "./fixtures.js";
import { SESSION_IDS } from "./mockBackend.js";

/**
 * Role-gated UI: what each role sees, and that the client never asks the
 * server about a session it has no business with (the no-existence-leak
 * invariant of the deep-link resolver).
 */
test.describe("permissions", () => {
	test("a plain user sees no admin, invites or groups controls", async ({ app, page }) => {
		await app.login("alice");
		await app.openUserMenu();
		await expect(page.locator('[role="menu"].action-menu [role="menuitem"]')).toHaveText([
			/Plantillas/,
			/Salir/,
			/Salir en todos los dispositivos/,
		]);
		await app.escape();
		await expect(page.locator("#observable-section")).toHaveClass(/hidden/);
	});

	test("«Salir en todos los dispositivos» asks first, then ends the sessions and shows the login", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openUserMenu();
		await page.getByRole("menuitem", { name: /Salir en todos los dispositivos/ }).click();
		const dialog = page.getByRole("alertdialog", { name: "Salir en todos los dispositivos" });
		await expect(dialog).toBeVisible();
		// Cancel first: nothing is sent.
		await dialog.getByRole("button", { name: "Cancelar" }).click();
		await expect(dialog).toBeHidden();
		expect(backend.requests.filter((r) => r.path.endsWith("/auth/logout-all"))).toEqual([]);
		await app.openUserMenu();
		await page.getByRole("menuitem", { name: /Salir en todos los dispositivos/ }).click();
		await dialog.getByRole("button", { name: "Salir en todos" }).click();
		await expect(app.toast("Se cerraron todas las sesiones")).toBeVisible();
		await expect(page.locator("#auth-view")).toBeVisible();
		expect(backend.requests.filter((r) => r.path.endsWith("/auth/logout-all"))).toHaveLength(1);
	});

	test("a deep link to a foreign session is 'not found' and sends no request for it", async ({
		app,
		backend,
	}) => {
		await app.login("alice", `#/sessions/${SESSION_IDS.bob}`);
		await expect(app.toast("No se encontró la sesión")).toBeVisible();
		expect(backend.requests.filter((r) => r.path.includes(SESSION_IDS.bob))).toEqual([]);
	});

	test("an admin sees the dashboard with every user's session", async ({ app, page }) => {
		await app.login("admin");
		await app.appMenu("admin");
		const modal = page.locator("#admin-modal");
		await expect(modal).toHaveClass(/open/);
		const list = modal.locator("#admin-sessions-list");
		await expect(list).toContainText("my-project");
		await expect(list).toContainText("bob-api");
		await expect(list.locator(".admin-session-row", { hasText: "bob-api" })).toContainText("bob");
		await app.escape();
		await expect(modal).not.toHaveClass(/open/);
	});

	test("an admin edits a session's process cap: only that field is sent", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("admin");
		await app.appMenu("admin");
		const row = page.locator("#admin-sessions-list .admin-session-row", { hasText: "bob-api" });
		await expect(row).toContainText("1024 procesos (por defecto)");
		await row.getByRole("button", { name: "Más acciones de bob-api" }).click();
		await page.getByRole("menuitem", { name: "Editar límites" }).click();
		const pids = row.getByLabel("Procesos (PIDs)");
		await expect(pids).toHaveValue("1024");
		const save = row.getByRole("button", { name: "Guardar" });

		await pids.fill("9000");
		await save.click();
		expect(await pids.evaluate((el: HTMLInputElement) => el.validity.rangeOverflow)).toBe(true);
		expect(backend.resourcePatches).toEqual([]);

		await pids.fill("4096");
		await save.click();
		await expect(row).toContainText("4096 procesos");
		await expect(row).not.toContainText("procesos (por defecto)");
		expect(backend.resourcePatches).toEqual([{ pidsLimit: 4096 }]);

		// Saved untouched: closes the form, sends nothing.
		await row.getByRole("button", { name: "Más acciones de bob-api" }).click();
		await page.getByRole("menuitem", { name: "Editar límites" }).click();
		await expect(pids).toHaveValue("4096");
		await save.click();
		await expect(pids).toBeHidden();
		expect(backend.resourcePatches).toHaveLength(1);
	});

	test("a lead sees My groups and the observable member session in the sidebar", async ({
		app,
		page,
	}) => {
		await app.login("lead");
		await app.openUserMenu();
		await expect(page.locator('[role="menu"].action-menu [data-action="my-groups"]')).toBeVisible();
		await app.escape();
		await app.openSidebar();
		const observable = page.locator("#observable-section");
		await expect(observable).not.toHaveClass(/hidden/);
		await expect(observable).toContainText("bob-api");
		await expect(observable).toContainText("solo lectura");
	});

	test("a lead observing a session gets a read-only attach (observe=true, input dropped)", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("lead");
		await app.openSidebar();
		await page.locator("#observable-list .session-item", { hasText: "bob-api" }).click();
		await expect(page.locator("#observe-modal")).toHaveClass(/open/);
		await expect(page.locator("#observe-modal-title")).toContainText("Observando «bob-api»");
		await expect(page.locator("#observe-take-control-btn")).toBeHidden();
		await expect.poll(() => backend.terminalSockets.length).toBe(1);
		expect(backend.terminalSockets[0]!.observe).toBe(true);
		await page.keyboard.type("rm -rf");
		await page.waitForTimeout(200);
		expect(backend.terminalSockets[0]!.sent.filter((f) => f.type === "input")).toEqual([]);
		await app.escape();
		await expect(page.locator("#observe-modal")).not.toHaveClass(/open/);
		await expect.poll(() => backend.terminalSockets[0]!.closed).toBe(true);
	});
});
