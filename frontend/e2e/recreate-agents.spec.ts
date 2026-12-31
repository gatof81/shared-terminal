// «Recrear» a project's agents (#1654): the agent's ⋯ in Equipo and «Recrear
// los agentes…» in the project's menu — one confirmation, then a soft delete + start per free
// agent, one at a time; a busy agent is skipped and a failed start is said
// while the chain goes on. Nobody leaves the project.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";

const RAIL = `#/projects/${PROJECT_IDS.web}`;
const rail = (page: Page) => page.locator(".rail-body");
/** «Recrear los agentes…» in the project's menu (its selector). */
async function recreateAllItem(page: Page) {
	await page.locator(".rail-project").click();
	return page.getByRole("menuitem", { name: /^Recrear los agentes…/ });
}
const agentRow = (page: Page, name: string) =>
	rail(page).locator(".rail-agent", { hasText: `@${name}` });

/** The lifecycle calls on the project's sessions, in order. */
function lifecycle(backend: MockBackend): string[] {
	const ids = new Map<string, string>(
		Object.entries(PROJECT_SESSION_IDS).map(([k, v]) => [v, k] as [string, string]),
	);
	return backend.requests.flatMap((r) => {
		const m = /^\/sessions\/([^/]+)(\/start)?$/.exec(r.path);
		const who = m ? ids.get(m[1]!) : undefined;
		if (!m || !who) return [];
		if (r.method === "DELETE") return [`delete ${who}`];
		if (r.method === "POST" && m[2]) return [`start ${who}`];
		return [];
	});
}

function freeAgent(backend: MockBackend, name: string): void {
	const a = backend.acpAgents.find((x) => x.name === name)!;
	a.running = [];
	a.runningIn = [];
	a.queue = [];
	a.pending = 0;
}

test.describe("recreate a project's agents (#1654)", () => {
	test.beforeEach(({ backend }) => backend.enableConversations());

	test("one agent from its ⋯: the confirmation says what is lost and kept; soft delete, then start", async ({
		app,
		backend,
		page,
	}) => {
		freeAgent(backend, "dev");
		await app.login("alice", RAIL);
		await rail(page).getByRole("button", { name: "Más acciones de @dev" }).click();
		await page.getByRole("menuitem", { name: /^Recrear…/ }).click();
		const dialog = page.getByRole("dialog", { name: "Recrear a @dev" });
		await expect(dialog).toContainText("paquetes instalados");
		await expect(dialog).toContainText(
			"Se conserva el workspace, las conversaciones, los MCP y el login.",
		);
		await dialog.getByRole("button", { name: "Recrear" }).click();
		const box = rail(page).locator(".rail-recreate");
		await expect(box.locator(".rail-recreate-title")).toHaveText("1 recreado");
		await expect(box.locator('[data-agent="dev"]')).toHaveText("@dev recreado");
		expect(lifecycle(backend)).toEqual(["delete developer2", "start developer2"]);
		// Still in the project, with its session running again.
		await expect(agentRow(page, "dev")).toBeVisible();
		expect(backend.acpAgents.find((a) => a.name === "dev")!.projectId).toBe(PROJECT_IDS.web);
		expect(backend.session(PROJECT_SESSION_IDS.developer2)!.status).toBe("running");
		await box.getByRole("button", { name: "Ocultar" }).click();
		await expect(box).toBeHidden();
		expect(app.errors).toEqual([]);
	});

	test("a busy agent's «Recrear…» is disabled with its reason", async ({ app, page }) => {
		// @dev has a message in course in the mock.
		await app.login("alice", RAIL);
		await rail(page).getByRole("button", { name: "Más acciones de @dev" }).click();
		const item = page.getByRole("menuitem", { name: /^Recrear…/ });
		await expect(item).toBeDisabled();
		await expect(page.getByRole("menu", { name: "@dev" })).toContainText(
			"No se puede ahora: tiene un mensaje en curso.",
		);
		expect(app.errors).toEqual([]);
	});

	test("«Recrear los agentes…»: one at a time, the busy one skipped, a failed start said and the chain goes on", async ({
		app,
		backend,
		page,
	}) => {
		const arq = backend.acpAgents.find((a) => a.name === "arq")!;
		backend.acpAgents.push({ ...arq, name: "qa", sessionId: PROJECT_SESSION_IDS.designer });
		backend.startRefusals.set(PROJECT_SESSION_IDS.architect, {
			status: 500,
			body: { error: "docker said no" },
		});
		await app.login("alice", RAIL);
		// Nothing fixed under the team: only the menu offers it.
		await expect(rail(page).locator(".rail-recreate")).toBeHidden();
		await (await recreateAllItem(page)).click();
		const dialog = page.getByRole("dialog", { name: "Recrear 2 agentes" });
		await expect(dialog).toContainText("Se recrean de a uno, en este orden: @arq, @qa.");
		await expect(dialog).toContainText("Se saltean: @dev (tiene un mensaje en curso).");
		await dialog.getByRole("button", { name: "Recrear 2 agentes" }).click();

		const box = rail(page).locator(".rail-recreate");
		await expect(box.locator(".rail-recreate-title")).toHaveText(
			"1 recreado · 1 falló · 1 salteado",
		);
		await expect(box.locator('[data-agent="arq"]')).toHaveAttribute("data-state", "failed");
		// One thing to do, not «volvé a intentar» beside «restaurala».
		await expect(box.locator('[data-agent="arq"]')).toHaveText(
			"@arq No se pudo poner en marcha (error del servidor). Quedó terminada: restaurala desde su Terminal.",
		);
		await expect(box.locator('[data-agent="dev"]')).toHaveText(
			"@dev salteado: tiene un mensaje en curso",
		);
		await expect(box.locator('[data-agent="qa"]')).toHaveText("@qa recreado");
		// One at a time, in order; the busy one never touched.
		expect(lifecycle(backend)).toEqual([
			"delete architect",
			"start architect",
			"delete designer",
			"start designer",
		]);
		// The one that failed reads «sesión terminada» and is still in the team.
		await expect(agentRow(page, "arq").locator(".rail-state")).toHaveText("sesión terminada");
		await expect(rail(page).locator(".rail-agent")).toHaveCount(3);
		expect(app.errors).toEqual([]);
	});

	test("«Recrear los agentes…» is off, with its reason, when no agent is free", async ({
		app,
		backend,
		page,
	}) => {
		// @dev has a message in course in the mock; @arq gets one queued.
		backend.acpAgents.find((a) => a.name === "arq")!.pending = 1;
		await app.login("alice", RAIL);
		const item = await recreateAllItem(page);
		await expect(item).toBeDisabled();
		await expect(page.getByRole("menu", { name: "Cambiar de proyecto" })).toContainText(
			"Ningún agente se puede recrear ahora: @arq tiene mensajes en cola; @dev tiene un mensaje en curso.",
		);
		expect(app.errors).toEqual([]);
	});
});
