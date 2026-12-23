import type { Page, Route } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

/**
 * The Manager's create (Etapa 8B, spec-8b §5, ajustes §9.2; plan-pruebas F1)
 * from the ordinary new-session dialog («Crear mi Manager», @designer's
 * design on #1321): its option shows only while `GET /api/acp/manager`
 * answers 404 `no-manager`, sends `profile: "manager"` with model and effort
 * (no project, no config) and lands on `#/manager`.
 */
test.describe("Manager create", () => {
	let posts: Array<Record<string, unknown>> = [];
	/** Agent names a common agent already has: the backend's 409 `agent-name-taken`. */
	let taken: string[] = [];
	test.beforeEach(({ backend }) => {
		posts = [];
		taken = [];
		backend.override = async (method: string, path: string, route: Route) => {
			if (method !== "POST" || path !== "/sessions") return false;
			const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
			posts.push(body);
			if (taken.includes((body.acpAgent as { name?: string }).name ?? "")) {
				await route.fulfill({
					status: 409,
					contentType: "application/json",
					body: '{"error":"agent-name-taken"}',
				});
				return true;
			}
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

	test("F1 · without a Manager: «Crear mi Manager» creates it and opens #/manager", async ({
		app,
		page,
	}) => {
		await app.login("alice");
		await openDialog(page, app);
		await expect(option(page)).toBeVisible();
		await expect(page.locator("#new-session-manager-field")).toContainText("Crear mi Manager");
		await expect(option(page)).toHaveAccessibleDescription(
			"Tu asistente personal: lee los proyectos que le autorices y no escribe en ellos. Hay uno por cuenta.",
		);
		// The first field of the agent's block.
		const agent = page.locator("#new-session-acp-agent");
		expect((await option(page).boundingBox())!.y).toBeLessThan((await agent.boundingBox())!.y);
		await option(page).check();
		// Its name, project and runtime are the backend's; model and effort stay.
		await expect(agent).toBeHidden();
		await expect(page.locator("#new-session-acp-project")).toBeHidden();
		await expect(page.locator("#new-session-acp-runtime")).toBeHidden();
		await expect(page.locator("#new-session-acp-model")).toBeVisible();
		await expect(page.locator("#new-session-acp-effort")).toBeVisible();
		await expect(page.locator(".session-tabs")).toBeHidden();
		await expect(page.locator("#new-session-input")).toHaveValue("Manager");
		await expect(page.locator("#new-session-submit")).toHaveText("Crear sesión");
		await page.selectOption("#new-session-acp-model", "claude-opus-5-5");
		await page.click("#new-session-submit");
		// Wide, its page may open its last conversation once the mock's are read.
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		await expect(page.locator("body")).toHaveClass(/\bmanager-on\b/);
		expect(posts).toHaveLength(1);
		expect(posts[0]).toEqual({
			name: "Manager",
			acpAgent: { name: "manager", profile: "manager", model: "claude-opus-5-5" },
		});
		// Its row is there, and the option is not offered again (from the main
		// level: the phone's Manager page has no sidebar button).
		await page.goto("/");
		await app.openSidebar();
		await expect(page.locator("#session-list a.manager-row")).toBeVisible();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal")).toHaveClass(/open/);
		await expect(agent).toBeVisible();
		await page.waitForTimeout(200);
		await expect(option(page)).toBeHidden();
	});

	test("F1 · created meanwhile elsewhere: «Ya tenés un Manager.» with the way to it", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		await page.selectOption("#new-session-acp-model", "claude-opus-5-5");
		// Another tab created it while the dialog was open.
		backend.enableManager();
		await page.click("#new-session-submit");
		const exists = page.locator("#new-session-manager-exists");
		await expect(exists).toHaveText("Ya tenés un Manager. Abrir ›");
		await expect(option(page)).toBeHidden();
		await expect(page.locator("#new-session-acp-agent")).toBeVisible();
		expect(posts).toHaveLength(1);
		await exists.getByRole("link", { name: "Abrir ›" }).click();
		// Wide, its page opens its last conversation.
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		await expect(page.locator("#new-session-modal")).not.toHaveClass(/open/);
	});

	test("8B.1-a · «Nombre» names it: its profile saves the name and the device's zone", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		const name = page.locator("#new-session-input");
		await expect(page.locator("#new-session-input-label")).toHaveText("Nombre");
		await expect(name).toHaveAccessibleDescription(
			"Cómo se va a llamar. Lo cambiás cuando quieras en Ajustes.",
		);
		await name.fill("Ada");
		await page.click("#new-session-submit");
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		expect(posts[0]).toEqual({
			name: "Ada",
			acpAgent: { name: "manager", profile: "manager", model: "claude-sonnet-5-5" },
		});
		await expect
			.poll(() => backend.managerProfileWrites)
			.toEqual([
				{
					displayName: "Ada",
					timezone: await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone),
				},
			]);
		// Its page says its name, never «Manager».
		await expect(page.locator(".rail-manager-name")).toHaveText("Ada");
		// Unchecked, the field is the session's again.
		await page.goto("/");
		await openDialog(page, app);
		await expect(page.locator("#new-session-input-label")).toHaveText("Nombre de la sesión");
	});

	test("8B.1-a · a name it cannot have is said under the field, one text per case; nothing is sent", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpAgents.push({
			name: "dev",
			sessionId: "5e550000-0000-4000-8000-0000000000d1",
			runtime: "claude-acp-0.108.0",
			model: "claude-sonnet-5-5",
			projectId: null,
			runnerSeenAt: null,
			running: [],
			pending: 0,
			maxConcurrency: 1,
			parallelConversations: false,
			effort: "medium",
		});
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		const name = page.locator("#new-session-input");
		const error = page.locator("#new-session-input-error");
		for (const [value, text] of [
			["Ada@casa", "Sin «@»: se confundiría con una mención."],
			["a".repeat(40), "Hasta 32 caracteres (tiene 40)."],
			["Owner", "Owner lo usa Shared Terminal. Elegí otro nombre."],
			["Dev", "Ya tenés un agente que se llama así (@dev). Elegí otro nombre."],
			["  ", "Escribí un nombre."],
		]) {
			await name.fill(value!);
			await page.click("#new-session-submit");
			await expect(error).toHaveText(text!);
			await expect(name).toHaveAttribute("aria-invalid", "true");
			await expect(name).toBeFocused();
		}
		expect(posts).toHaveLength(0);
	});

	test("8B.1-a · @manager taken by a common agent: no «Nombre interno», the next id is used", async ({
		app,
		page,
	}) => {
		taken = ["manager", "manager-2"];
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		await page.click("#new-session-submit");
		await expect(page).toHaveURL(/#\/manager(\/c\/[^/]+)?$/);
		expect(posts.map((p) => (p.acpAgent as { name: string }).name)).toEqual([
			"manager",
			"manager-2",
			"manager-3",
		]);
	});

	// MOB-4: 44 px for a finger; @designer measured its row at 16–20 px.
	test("MOB-4 · on a phone the option's row is 44 px tall", async ({ app, page }) => {
		test.skip(!app.mobile, "a phone");
		await app.login("alice");
		await openDialog(page, app);
		await expect(option(page)).toBeVisible();
		const row = await page.locator("label.manager-create-check").boundingBox();
		expect(row?.height ?? 0).toBeGreaterThanOrEqual(44);
		// The help line starts where its label's words do.
		const words = await page.locator("label.manager-create-check span").boundingBox();
		const help = await page.locator("#new-session-manager-hint").boundingBox();
		expect(Math.abs((help?.x ?? 0) - (words?.x ?? 99))).toBeLessThan(1.5);
	});

	test("unchecking it gives the ordinary dialog back", async ({ app, page }) => {
		await app.login("alice");
		await openDialog(page, app);
		await option(page).check();
		await option(page).uncheck();
		await expect(page.locator("#new-session-acp-agent")).toBeVisible();
		await expect(page.locator("#new-session-acp-agent")).toHaveValue("");
		await expect(page.locator("#new-session-input")).toHaveValue("");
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
