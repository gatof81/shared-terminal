import type { Route } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PROJECT_IDS, SESSION_IDS } from "./mockBackend.js";

/**
 * "+ Sesión nueva con agente" opens the new-session dialog in agent mode
 * (newSession.ts): "Agente nuevo", the agent's name first and required, the
 * session named after it. Both modes check the session name and the agent's
 * name before sending, with the message next to the field. The sidebar's
 * "+ New session" stays the ordinary dialog.
 */
test.describe("new agent form", () => {
	let posts: Array<Record<string, unknown>> = [];
	test.beforeEach(({ backend }) => {
		backend.enableAcp();
		posts = [];
		backend.override = async (method: string, path: string, route: Route) => {
			if (method !== "POST" || path !== "/sessions") return false;
			const body = JSON.parse(route.request().postData() ?? "{}") as Record<string, unknown>;
			posts.push(body);
			// The backend's answer for a name already taken (acp agents are unique per owner).
			if ((body.acpAgent as { name?: string } | undefined)?.name === "arq") {
				await route.fulfill({
					status: 409,
					contentType: "application/json",
					body: '{"error":"agent-name-taken"}',
				});
				return true;
			}
			const sid = `7c1f2c3d-0000-4000-8000-${String(posts.length).padStart(12, "0")}`;
			backend.sessions.push({
				sessionId: sid,
				ownerUserId: "u-alice",
				name: String(body.name),
				status: "running",
				tabs: [],
				createdAt: backend.sessions[0]!.createdAt,
			});
			await route.fulfill({
				status: 201,
				contentType: "application/json",
				body: JSON.stringify({
					...backend.serialize(backend.sessions.at(-1)!),
					bootstrapping: false,
				}),
			});
			return true;
		};
	});

	/** The rail's Equipo "+" (projectRail.ts). */
	const teamAdd = (page: import("@playwright/test").Page) =>
		page.locator(".rail-body").getByRole("button", { name: "Sesión nueva con agente" });

	async function openFromRail(page: import("@playwright/test").Page): Promise<void> {
		await teamAdd(page).click();
		await expect(page.locator("#new-session-modal-title")).toBeVisible();
	}

	test("from the project's rail: one field and one click create the agent in that project", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		await expect(page.locator("#new-session-modal-title")).toHaveText(
			"Agente nuevo en Plataforma web",
		);
		await expect(page.locator("#new-session-submit")).toHaveText("Crear agente");
		const agent = page.locator("#new-session-acp-agent");
		await expect(agent).toBeFocused();
		await expect(agent).toHaveAttribute("required", "");
		// The agent's field comes first.
		const agentY = (await agent.boundingBox())!.y;
		expect(agentY).toBeLessThan((await page.locator("#new-session-input").boundingBox())!.y);
		await expect(page.locator("#new-session-acp-project")).toHaveValue(PROJECT_IDS.web);
		await agent.fill("developer");
		await expect(page.locator("#new-session-input")).toHaveValue("developer");
		await page.click("#new-session-submit");
		await expect.poll(() => posts.length).toBe(1);
		expect(posts[0]).toMatchObject({
			name: "developer",
			acpAgent: { name: "developer", projectId: PROJECT_IDS.web },
		});
		await expect(app.toast("Agente @developer creado")).toBeVisible();
	});

	test("a session name written by hand stops following the agent's", async ({ app, page }) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		const agent = page.locator("#new-session-acp-agent");
		const session = page.locator("#new-session-input");
		await agent.fill("dev");
		await expect(session).toHaveValue("dev");
		await session.fill("mi-sesion");
		await agent.fill("developer");
		await expect(session).toHaveValue("mi-sesion");
	});

	test("an invalid agent name is said next to the field and nothing is sent; an empty one too", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		const agent = page.locator("#new-session-acp-agent");
		await agent.fill("Dev_1");
		await page.click("#new-session-submit");
		const error = page.locator("#new-session-acp-agent-error");
		await expect(error).toHaveText(/Minúsculas, números y guiones/);
		await expect(agent).toHaveAttribute("aria-invalid", "true");
		await expect(agent).toHaveAttribute("aria-describedby", "new-session-acp-agent-error");
		await expect(agent).toBeFocused();
		// Fixing it clears the message.
		await agent.fill("dev-1");
		await expect(error).toHaveText("");
		await expect(agent).not.toHaveAttribute("aria-invalid", "true");
		await agent.fill("");
		await page.locator("#new-session-input").fill("");
		await page.click("#new-session-submit");
		await expect(error).toHaveText("Escribí el nombre del agente.");
		await expect(page.locator("#new-session-input-error")).toHaveText(
			"Escribí un nombre para la sesión.",
		);
		await expect(agent).toBeFocused();
		await page.waitForTimeout(200);
		expect(posts).toEqual([]);
	});

	test("the sidebar's + New session stays the ordinary dialog, also after agent mode", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		await expect(page.locator("#new-session-modal-title")).toHaveText(/Agente nuevo/);
		await page.keyboard.press("Escape");
		await expect(page.locator("#new-session-modal-title")).toBeHidden();
		// The sidebar's tree (a wide project page puts its rail there): a session's.
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal-title")).toHaveText("Sesión nueva");
		await expect(page.locator("#new-session-submit")).toHaveText("Crear sesión");
		const session = page.locator("#new-session-input");
		await expect(session).toBeFocused();
		const agent = page.locator("#new-session-acp-agent");
		await expect(agent).not.toHaveAttribute("required", "");
		await expect(page.locator("label", { has: agent })).toContainText("Agente (opcional)");
		expect((await session.boundingBox())!.y).toBeLessThan((await agent.boundingBox())!.y);
		// Empty name: said next to the field, nothing sent.
		await page.click("#new-session-submit");
		await expect(page.locator("#new-session-input-error")).toHaveText(
			"Escribí un nombre para la sesión.",
		);
		await expect(session).toHaveAttribute("aria-invalid", "true");
		await expect(session).toBeFocused();
		// An optional agent name is still checked when written.
		await session.fill("plain");
		await agent.fill("X");
		await page.click("#new-session-submit");
		await expect(page.locator("#new-session-acp-agent-error")).toHaveText(/Minúsculas/);
		expect(posts).toEqual([]);
		// Without an agent it creates a session, as before.
		await agent.fill("");
		await page.click("#new-session-submit");
		await expect.poll(() => posts.length).toBe(1);
		expect(posts[0]).toEqual({ name: "plain" });
		await expect(app.toast("Sesión «plain» creada")).toBeVisible();
	});

	test("#1494 an agent's session carries no idle TTL: hidden in agent mode, dropped from the POST otherwise", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		await page.click("#session-tab-advanced-tab");
		await expect(page.locator("#resources-cpu-cores")).toBeVisible();
		await expect(page.locator("#resources-idle-amount")).toBeHidden();
		await page.keyboard.press("Escape");
		await expect(page.locator("#new-session-modal-title")).toBeHidden();
		// The ordinary dialog (also what a template opens) shows it; with an agent it is not sent.
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		await page.click("#new-session-btn");
		await page.locator("#new-session-input").fill("plain");
		await page.locator("#new-session-acp-agent").fill("idler");
		await page.click("#session-tab-advanced-tab");
		await page.locator("#resources-cpu-cores").fill("2");
		await page.locator("#resources-idle-amount").fill("30");
		await page.click("#new-session-submit");
		await expect.poll(() => posts.length).toBe(1);
		expect(posts[0]).toMatchObject({
			acpAgent: { name: "idler" },
			config: { cpuLimit: 2_000_000_000 },
		});
		expect(posts[0]!.config).not.toHaveProperty("idleTtlSeconds");
		await expect(app.toast("Agente @idler creado")).toBeVisible();
	});

	test("a name already taken is said next to the field; what was written stays", async ({
		app,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await openFromRail(page);
		// Agent mode in Spanish: the session's label and the progress toast.
		await expect(page.locator("#new-session-input-label")).toHaveText("Nombre de la sesión");
		const agent = page.locator("#new-session-acp-agent");
		await agent.fill("arq");
		await page.click("#new-session-submit");
		await expect(app.toast("Creando agente…")).toBeVisible();
		await expect(page.locator("#new-session-acp-agent-error")).toHaveText(
			"Ya hay un agente @arq; elegí otro nombre.",
		);
		await expect(agent).toHaveAttribute("aria-invalid", "true");
		await expect(agent).toBeFocused();
		await expect(agent).toHaveValue("arq");
		await expect(page.locator("#new-session-input")).toHaveValue("arq");
		await expect(app.toast("agent-name-taken")).toHaveCount(0);
		await expect(page.locator("#new-session-submit")).toBeEnabled();
	});

	test("closing gives the focus back to the rail's + that opened it", async ({ app, page }) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		const group = teamAdd(page);
		for (const close of ["Escape", "cancel", "x"] as const) {
			await openFromRail(page);
			if (close === "Escape") await page.keyboard.press("Escape");
			else if (close === "cancel")
				await page
					.locator("#new-session-modal button[data-close-modal]", { hasText: "Cancelar" })
					.click();
			else await page.locator("#new-session-modal .modal-close").click();
			await expect(page.locator("#new-session-modal-title")).toBeHidden();
			await expect(group, `after ${close}`).toBeFocused();
		}
		// The sidebar's dialog is the ordinary one again.
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-input-label")).toHaveText("Nombre de la sesión");
	});
});
