import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * A goal's Balance (I-16, ux-e7-especificacion §5.1): in «Datos» of the
 * epic's detail, time open, the tokens its adapters reported and its bugs as
 * corrections and findings, with the notes. Text only, never a cost.
 */
const WEB = PROJECT_IDS.web;
const GOAL = `#/projects/${WEB}/tasks/30`;

function seed(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.taskTokens.set(30, { output: 2_800_000, reported: 358, missing: 12, truncated: false });
	// Under #32 (assigned to @qa, reviewed by @dev): its reviewer's bug is a
	// correction, its assignee's (who does not control it) a finding.
	backend.addTask({
		id: 90,
		parentId: 32,
		type: "bug",
		title: "Shards desparejos",
		createdBy: "dev",
	});
	backend.addTask({ id: 91, parentId: 32, type: "bug", title: "Flaky en webkit", createdBy: "qa" });
}

test.describe("a goal's Balance (I-16)", () => {
	test("the three lines and the notes in «Datos»; no cost, no currency", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", GOAL);
		const balance = page.locator(".tb-balance");
		await expect(balance.locator("p")).toHaveText([
			/^Abierta hace \d/,
			"2,8\u00a0M tokens de salida en 358\u00a0mensajes · sin dato en\u00a012",
			"2\u00a0bugs: 1\u00a0corrección · 1\u00a0hallazgo",
		]);
		// The notes: a row of their own, the whole width of «Datos».
		const notes = page.locator(".tb-fields .tb-balance-notes");
		await expect(notes.locator("p")).toHaveText([
			"Corrección: un bug que abrió quien revisaba o coordinaba. No ve los cambios pedidos en GitHub.",
			/^Tokens procesados: lo que informó el adaptador/,
		]);
		const width = async (sel: string) => (await page.locator(sel).boundingBox())?.width ?? 0;
		expect(await width(".tb-fields .tb-balance-notes")).toBeCloseTo(await width(".tb-fields"), -1);
		// Under «Pedidos», in «Datos».
		const fields = page.locator(".tb-fields dt");
		await expect(fields.last()).toHaveText("Balance");
		await expect(page.locator(".tb-fields")).not.toContainText(/gasto|[$€]/i);
		// A task is not a goal: no Balance.
		await app.login("alice", `#/projects/${WEB}/tasks/32`);
		await expect(page.locator(".tb-fields")).toBeVisible();
		await expect(page.locator(".tb-balance")).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("the bugs could not be counted: that line says so, the rest stays", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.treeStatus = 500;
		await app.login("alice", GOAL);
		const balance = page.locator(".tb-balance");
		await expect(balance).toContainText("No se pudieron contar los bugs.");
		await expect(balance).toContainText("2,8\u00a0M tokens de salida en 358\u00a0mensajes");
	});
});
