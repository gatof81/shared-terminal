// I-14 (ux-e7-especificacion §4.3): a root at 80 % of its budget — its row in
// Pendientes, a decision everywhere «te esperan» counts, «Está bien así», the
// tone in its detail — and a spent epic with a spent task inside raised in one
// decision from Pendientes: open it, «Ampliar…», ×2, confirm (4 gestures).

import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const PANEL = ".acp-inbox-card";

function seed(backend: MockBackend, warn: boolean): void {
	backend.enableConversations();
	backend.enableTasks();
	// The epic #30 at 80 % (120 of 150) instead of spent; #32's own cap stays spent.
	if (warn)
		backend.acpTasks.find((t) => t.id === 30)!.budget = {
			used: 120,
			limit: 150,
			exhausted: false,
		};
}

test.describe("Budget at 80 % (I-14)", () => {
	test("a root at 80 %: its row and a decision; «Está bien así» takes it away; its tone in the detail", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend, true);
		await app.login("alice", "#/overview");
		// One approval, the epic at 80 % and #32's own spent cap.
		const badge = page.locator("#inbox-btn");
		await expect(badge.locator(".inbox-count")).toHaveText("3");
		await expect(page.locator(".ov-waits-text")).toContainText("3 decisiones te esperan");
		await badge.click();
		const panel = page.locator(PANEL);
		const row = panel.locator(".acp-ib-item.is-budget.is-warn");
		await expect(row.locator(".acp-ib-what")).toHaveText(
			"Optimización de CI usó 120 de 150 pedidos (80 %).",
		);
		await expect(row.locator(".acp-ib-consequence")).toHaveText(
			"Cuando se agote, los agentes no pueden pedir trabajo ni recibir resultados de CI.",
		);
		await expect(row.getByRole("button")).toHaveText(["Ampliar…", "Está bien así"]);
		await row.getByRole("button", { name: /^Está bien así/ }).click();
		await expect(row).toHaveCount(0);
		await expect(badge.locator(".inbox-count")).toHaveText("2");
		expect(backend.taskWrites).toEqual([{ id: 30, dismiss: true }]);
		await page.keyboard.press("Escape");

		// Its detail: the tone, said in words too.
		await app.login("alice", `#/projects/${WEB}/tasks/30`);
		const text = page.locator(".tb-budget-text");
		await expect(text).toHaveText("120 de 150 usados · 80 %");
		await expect(text).toHaveClass(/tone-warn/);
		await expect(page.locator(".tb-meter")).toHaveClass(/tone-warn/);
	});

	test("a spent epic with a spent task inside: one send raises both, in four gestures", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend, false);
		await app.login("alice", `#/projects/${WEB}/tasks`);
		const badge = page.locator("#inbox-btn");
		await expect(badge.locator(".inbox-count")).toHaveText("3");
		// 1: Pendientes.
		await badge.click();
		const panel = page.locator(PANEL);
		const spent = panel.locator(".acp-ib-item.is-budget");
		await expect(spent).toHaveCount(2);
		// 2: «Ampliar…» on the epic.
		await spent.first().getByRole("button", { name: "Ampliar el presupuesto de #30" }).click();
		const d = page.getByRole("dialog", { name: "Ampliar el presupuesto de «Optimización de CI»" });
		await expect(d.getByRole("checkbox")).toBeChecked();
		// 3: ×2.
		await d.getByRole("radio", { name: "+150 (×2)" }).check();
		// 4: confirm.
		await d.getByRole("button", { name: "Ampliar +150 y 1 tarea" }).click();
		await expect(d).toHaveCount(0);
		expect(backend.taskWrites).toEqual([
			{ id: 30, add: 150, scope: "goal", also: [{ id: 32, add: 40, scope: "task" }] },
		]);
		// Both rows gone: in Pendientes and in «Te esperan».
		await expect(badge.locator(".inbox-count")).toHaveText("1");
		await expect(page.locator(".tb-wait")).not.toContainText("se gastaron");
	});
});
