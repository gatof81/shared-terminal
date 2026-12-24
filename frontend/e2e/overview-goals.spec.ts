// Resumen's «Objetivos abiertos» (I-16, ux-e7-especificacion §5.2): one line
// per open goal of a live project, newest change first, five at most with
// «Ver los N objetivos»; the whole line leads to the goal's detail. Text
// only: no bars, no tokens, no cost.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";
import { expectTarget } from "./px.js";

const WEB = PROJECT_IDS.web;
const SECTION = "section.ov-goals";

async function openOverview(page: Page, mobile: boolean): Promise<void> {
	if (mobile) {
		await page.locator("#session-list a.overview-row").click();
		await expect(page).toHaveURL(/#\/overview$/);
	}
	await expect(page.locator(".ov-page")).toBeVisible();
}

test.describe("Resumen: «Objetivos abiertos» (I-16)", () => {
	test("one line per open goal, newest change first, each leading to its detail", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		await app.login("alice");
		await openOverview(page, app.mobile);
		const sec = page.locator(SECTION);
		await expect(sec.getByRole("heading", { name: "Objetivos abiertos" })).toBeVisible();
		const lines = sec.locator("a.ov-goal");
		await expect(lines).toHaveCount(2);
		// #30 spent its budget: said in words, in the warn tone.
		await expect(lines.nth(0)).toHaveAccessibleName(
			/^Optimización de CI · Plataforma web — \d+ de \d+ hechas · 150 de 150 pedidos \(agotado\)( · \d+ decisi(ón|ones))?$/,
		);
		await expect(lines.nth(0).locator(".tone-warn")).toHaveText("150 de 150 pedidos (agotado)");
		await expect(lines.nth(1)).toHaveAccessibleName(/^Login con OAuth · Plataforma web — /);
		await expect(sec).not.toContainText(/costo|gasto|\$|€/i);
		for (const line of await lines.all())
			expectTarget(await line.boundingBox(), 44, "a goal's line");
		await expect(sec.locator(".ov-goals-more")).toBeHidden();
		if (process.env.ACP_SHOTS)
			await page.screenshot({
				path: `${process.env.ACP_SHOTS}/goals-${app.mobile ? "phone" : "wide"}.png`,
			});
		await lines.nth(1).click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks/20$`));
		expect(app.errors).toEqual([]);
	});

	test("more than five: the newest five and «Ver los N objetivos», which shows them all", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		for (let i = 1; i <= 5; i++)
			backend.addTask({
				title: `Objetivo ${i}`,
				type: "epic",
				status: "todo",
				updatedAt: `2026-01-0${i}T00:00:00.000Z`,
			});
		await app.login("alice");
		await openOverview(page, app.mobile);
		const sec = page.locator(SECTION);
		await expect(sec.locator("a.ov-goal")).toHaveCount(5);
		const more = sec.getByRole("button", { name: "Ver los 7 objetivos" });
		await expect(more).toHaveAttribute("aria-expanded", "false");
		await more.click();
		await expect(sec.locator("a.ov-goal")).toHaveCount(7);
		await sec.getByRole("button", { name: "Ver menos" }).click();
		await expect(sec.locator("a.ov-goal")).toHaveCount(5);
		expect(app.errors).toEqual([]);
	});

	test("a goal's decisions use the rule of «te esperan»; none, nothing said", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableTasks();
		const goal = backend.addTask({ title: "Etapa 9", type: "epic", status: "doing" });
		backend.addTask({ title: "Aprobar", parentId: goal.id, status: "review" });
		const quiet = backend.addTask({ title: "Etapa tranquila", type: "epic", status: "doing" });
		backend.addTask({ title: "Hecha", parentId: quiet.id, status: "done" });
		await app.login("alice");
		await openOverview(page, app.mobile);
		const line = (name: string) => page.locator(`${SECTION} a.ov-goal`).filter({ hasText: name });
		await expect(line("Etapa 9")).toContainText("0 de 1 hechas · 0 de 150 pedidos · 1 decisión ›");
		await expect(line("Etapa tranquila")).toContainText("1 de 1 hechas · 0 de 150 pedidos ›");
		await expect(line("Etapa tranquila")).not.toContainText(/decisi/);
	});

	test("a phone at 360 px with «Muy grande»: name and project, the numbers below; nothing overflows", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "the phone's layout");
		await page.setViewportSize({ width: 360, height: 760 });
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		backend.enableTasks();
		backend.addTask({
			title: "Un objetivo con un nombre largo que no entra en una línea del teléfono",
			type: "epic",
			status: "doing",
			updatedAt: "2027-01-01T00:00:00.000Z",
		});
		await app.login("alice");
		await openOverview(page, app.mobile);
		const lines = page.locator(`${SECTION} a.ov-goal`);
		await expect(lines).toHaveCount(3);
		for (const line of await lines.all()) {
			const [head, facts] = [line.locator(".ov-goal-head"), line.locator(".ov-goal-facts")];
			const h = await head.boundingBox();
			const f = await facts.boundingBox();
			expect(f!.y).toBeGreaterThanOrEqual(h!.y + h!.height - 1);
			expect(
				await line.evaluate((e) => e.scrollWidth <= e.clientWidth),
				"a goal's line overflows",
			).toBe(true);
		}
		// Only the name gives way, with an ellipsis; the accessible name keeps it whole.
		await expect(lines.first()).toHaveAccessibleName(
			/^Un objetivo con un nombre largo que no entra/,
		);
		if (process.env.ACP_SHOTS)
			await page.screenshot({ path: `${process.env.ACP_SHOTS}/goals-360-xlarge.png` });
	});

	test("no open goal, or a backend without the read: no section", async ({
		app,
		backend,
		page,
	}) => {
		backend.goalsStatus = 404;
		backend.enableTasks();
		await app.login("alice");
		await openOverview(page, app.mobile);
		await expect(page.locator(".ov-agents")).toBeVisible();
		await expect(page.locator(SECTION)).toBeHidden();
		expect(app.errors).toEqual([]);
	});
});
