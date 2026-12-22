import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

/**
 * The Manager's create (Etapa 8B, spec-8b §5, ajustes §9.2; plan-pruebas F1)
 * from the ordinary new-session dialog: its option shows only while
 * `GET /api/acp/manager` answers 404 `no-manager`, sends `profile: "manager"`
 * with model and effort (no project, no config) and lands on `#/manager`.
 */
test.describe("Manager create", () => {
	let posts: Array<Record<string, unknown>> = [];
	test.beforeEach(({ backend }) => {
		posts = [];
		backend.override = async (method: string, path: string, route: Route) => {
			if (method !== "POST" || path !== "/sessions") return false;
			const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
			posts.push(body);
			// The backend's answer: a Manager already there is its session, replayed.
			const replayed = backend.manager;
			if (!replayed) backend.enableManager();
			const s = backend.sessions.find((x) => x.sessionId === MANAGER_IDS.session)!;
			await route.fulfill({
				status: replayed ? 200 : 201,
				contentType: "application/json",
				body: JSON.stringify({
					...backend.serialize(s),
					...(replayed ? { replayed: true } : { bootstrapping: false }),
				}),
			});
			return true;
		};
	});

	async function openDialog(page: Page, app: { openSidebar(): Promise<void> }): Promise<void> {
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal")).toHaveClass(/open/);
	}

	const option = (page: Page) => page.locator("#new-session-manager");

	test("F1 · without a Manager: the option creates it and opens #/manager", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await openDialog(page, app);
		await expect(option(page)).toBeVisible();
		await option(page).check();
		await expect(page.locator("#new-session-modal-title")).toHaveText("Manager nuevo");
		await expect(page.locator("#new-session-submit")).toHaveText("Crear Manager");
		await expect(page.locator("#new-session-acp-agent")).toHaveValue("manager");
		await expect(page.locator("#new-session-input")).toHaveValue("manager");
		// What does not apply to it is gone; model and effort stay.
		await expect(page.locator("#new-session-acp-project")).toBeHidden();
		await expect(page.locator(".session-tabs")).toBeHidden();
		await expect(page.locator("#new-session-tabs-hint")).toBeHidden();
		await expect(page.locator("#save-as-template-btn")).toBeHidden();
		await expect(page.locator("#new-session-acp-model")).toBeVisible();
		await expect(page.locator("#new-session-acp-effort")).toBeVisible();
		await page.selectOption("#new-session-acp-model", "claude-opus-5-5");
		await page.click("#new-session-submit");
		await expect(page).toHaveURL(/#\/manager$/);
		await expect(page.locator("body")).toHaveClass(/\bmanager-on\b/);
		await expect(app.toast("Manager creado")).toBeVisible();
		expect(posts).toHaveLength(1);
		expect(posts[0]).toEqual({
			name: "manager",
			acpAgent: { name: "manager", profile: "manager", model: "claude-opus-5-5" },
		});
		// Now there is one: the option is not offered again (from the main level:
		// the phone's Manager page has no sidebar button).
		await page.goto("/");
		await openDialog(page, app);
		await expect(page.locator("#new-session-acp-agent")).toBeVisible();
		await expect(option(page)).toBeHidden();
	});

	test("F1 · created meanwhile elsewhere: the replay goes to the one there", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		// Another device created it while the dialog was open.
		backend.enableManager();
		await page.click("#new-session-submit");
		await expect(page).toHaveURL(/#\/manager$/);
		await expect(app.toast("Ya tenías un Manager: es este")).toBeVisible();
		expect(posts).toHaveLength(1);
	});

	test("unchecking it gives the ordinary dialog back", async ({ app, page }) => {
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		await option(page).uncheck();
		await expect(page.locator("#new-session-modal-title")).toHaveText("Sesión nueva");
		await expect(page.locator("#new-session-submit")).toHaveText("Crear sesión");
		await expect(page.locator("#new-session-acp-agent")).toHaveValue("");
		await expect(page.locator(".session-tabs")).toBeVisible();
	});

	test("not offered with a Manager, nor by a backend before 8B", async ({ app, backend, page }) => {
		backend.enableManager();
		await app.login("alice");
		await openDialog(page, app);
		await expect(page.locator("#new-session-acp-agent")).toBeVisible();
		await page.waitForTimeout(200);
		await expect(option(page)).toBeHidden();
		await page.keyboard.press("Escape");
		// A backend without the route: its own 404, not `no-manager`.
		backend.manager = false;
		const before = backend.override;
		backend.override = async (method, path, route) => {
			if (method === "GET" && path === "/acp/manager") {
				await route.fulfill({ status: 404, contentType: "text/html", body: "Cannot GET" });
				return true;
			}
			return before ? before(method, path, route) : false;
		};
		await openDialog(page, app);
		await expect(page.locator("#new-session-acp-agent")).toBeVisible();
		await page.waitForTimeout(200);
		await expect(option(page)).toBeHidden();
	});
});
