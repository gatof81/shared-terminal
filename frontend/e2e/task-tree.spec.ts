import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * The board's Árbol view and the bar both views share (Etapa 5E, #1022 §2–§4):
 * the view as a preference of the device, the epics contracted on entry, what
 * is unfolded remembered per project, the search and the filters keeping the
 * context, and the Columns view filtered by the same bar.
 */
const HZ = PROJECT_IDS.hz;
const BOARD = `#/projects/${HZ}/tasks`;

const row = (page: Page, id: number) => page.locator(`.tb-trow[data-task="${id}"]`);
const chevOf = (page: Page, id: number) => row(page, id).locator(".tb-chev");

async function tree(
	app: { login: (u: "alice", h: string) => Promise<void> },
	backend: MockBackend,
	page: Page,
): Promise<void> {
	backend.enableConversations();
	backend.enableTaskTree();
	await app.login("alice", BOARD);
	await expect(page.locator(".tb-card").first()).toBeVisible();
	await page.getByRole("button", { name: "Árbol", exact: true }).click();
	await expect(page.getByRole("list", { name: "Árbol de tareas" })).toBeVisible();
}

test.describe("task tree", () => {
	test("Árbol: the epics contracted, «Sin épica» and «Épicas terminadas» apart; the view is the device's", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await expect(page.getByRole("button", { name: "Árbol", exact: true })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		// The open epics, contracted: nothing under them shows.
		await expect(row(page, 20)).toBeVisible();
		await expect(row(page, 30)).toBeVisible();
		await expect(row(page, 60)).toHaveCount(0);
		await expect(chevOf(page, 20)).toHaveAttribute("aria-expanded", "false");
		await expect(row(page, 20)).toHaveAccessibleName(
			/^Épica, Login con OAuth, número 20, en progreso/,
		);
		await expect(page.getByRole("button", { name: /Expandir Sin épica \(\d+\)/ })).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Expandir Épicas terminadas (1)" }),
		).toBeVisible();
		// The archived one is not on the tree; its list is at the foot.
		await expect(row(page, 75)).toHaveCount(0);
		await page.getByRole("button", { name: /^Archivadas/ }).click();
		await expect(page.locator(".tb-archived")).toContainText("Lanzamiento viejo");
		// The view is a preference of the device: it stays after a reload.
		await page.reload();
		await expect(page.getByRole("list", { name: "Árbol de tareas" })).toBeVisible();
	});

	test("unfolding: in place, remembered per project; done children folded; past 20, «Ver N más»", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await chevOf(page, 20).click();
		await expect(chevOf(page, 20)).toHaveAttribute("aria-expanded", "true");
		await expect(row(page, 60)).toBeVisible();
		// The done one is folded in a row of its own.
		await expect(page.getByRole("button", { name: "1 terminada" }).first()).toBeVisible();
		await chevOf(page, 60).click();
		await chevOf(page, 61).click();
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 61)).toContainText("Pantalla de error con un título largo");
		await page.reload();
		await expect(row(page, 62)).toBeVisible();
		// A story with 25 children: 20 and «Ver 5 más».
		await chevOf(page, 30).click();
		await chevOf(page, 90).click();
		const tests = page.locator(".tb-ttitle", { hasText: /^Test \d+$/ });
		await expect(tests).toHaveCount(20);
		await page.getByRole("button", { name: "Ver 5 más" }).click();
		await expect(tests).toHaveCount(25);
	});

	test("a search keeps the context: the path opens by itself, muted, and the match is marked", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("searchbox", { name: "Buscar por título o #id" }).fill("reintentar");
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 62).locator("mark")).toHaveText("Reintentar");
		await expect(row(page, 20)).toHaveAccessibleName(/no coincide; contiene coincidencias$/);
		await expect(row(page, 30)).toHaveCount(0);
		await expect(page.getByRole("status").filter({ hasText: "Mostrando" })).toHaveText(
			/^Mostrando 1 de \d+$/,
		);
		// By #id.
		await page.getByRole("searchbox", { name: "Buscar por título o #id" }).fill("#81");
		await expect(row(page, 81)).toBeVisible();
		await expect(row(page, 62)).toHaveCount(0);
		await page.getByRole("button", { name: "Limpiar filtros" }).click();
		await expect(row(page, 62)).toHaveCount(0);
		await expect(row(page, 30)).toBeVisible();
	});

	test("filters: type, blocked; their chips; the Columns view filtered by the same bar", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("button", { name: "Filtros" }).click();
		await page
			.getByRole("group", { name: "Filtros" })
			.getByRole("checkbox", { name: "Bug" })
			.check();
		await expect(page.getByRole("button", { name: "Filtros · 1" })).toBeVisible();
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 82)).toBeVisible();
		await expect(row(page, 21)).toHaveCount(0);
		await expect(page.locator(".tb-fchip")).toHaveText(["Bug×"]);
		// The same filter on the Columns view: only bugs, and an empty stripe hides.
		await page.getByRole("button", { name: "Columnas", exact: true }).click();
		// #62 and #82 open, #63 discarded (in Terminado): the bugs, nothing else.
		await expect(page.locator(".tb-card")).toHaveCount(3);
		await page.getByRole("button", { name: "Quitar el filtro Bug" }).click();
		await expect(page.getByRole("button", { name: "Filtros", exact: true })).toBeVisible();
		// Only blocked: a reason or a dependency not done (#64 waits for a discarded bug: resolved).
		// The panel stays open while it is used.
		await page.getByRole("switch", { name: "Solo bloqueadas" }).check();
		await expect(page.locator(".tb-card[data-task='24']")).toBeVisible();
		await expect(page.locator(".tb-card[data-task='64']")).toHaveCount(0);
	});
});
