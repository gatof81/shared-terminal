// Managing a project from its rail's selector (projectRail.openSelector, a
// menu anchored under the rail's head): rename without a reload, an archive
// dialog that says it cannot be undone, and the menu itself — its project
// list as radios, the keyboard, and the phone's variant.

import { expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";

const SHOTS = process.env.PROJECT_SHOTS;
const WEB = PROJECT_IDS.web;

/** Renombrar / Archivar live in the selector's menu. */
async function openMenuItem(page: import("@playwright/test").Page, item: string): Promise<void> {
	await page.locator(".rail-project").click();
	await page.getByRole("menuitem", { name: item }).click();
}

test.describe("project management", () => {
	test("rename: the selector, tab title and sidebar follow without a reload; an error leaves the name", async ({
		page,
		app,
		backend,
	}, info) => {
		await app.login("alice", `#/projects/${WEB}`);
		const name = page.locator(".rail-project-name");
		await expect(name).toHaveText("Plataforma web");

		await openMenuItem(page, "Renombrar…");
		const field = page.locator(".dialog-card .modal-field input");
		await expect(field).toHaveValue("Plataforma web");
		await field.fill("Web 2026");
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-rename.png` });
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(page.locator(".dialog-card")).toHaveCount(0);
		await expect(name).toHaveText("Web 2026");
		await expect(page).toHaveTitle(/Web 2026/);
		await expect(page.locator("a.project-row", { hasText: "Web 2026" })).toHaveCount(1);

		// The project was archived elsewhere meanwhile: the error is by the field.
		backend.projects[0]!.archivedAt = "2026-11-19T00:00:00Z";
		await openMenuItem(page, "Renombrar…");
		await field.fill("Otro");
		await page.locator(".dialog-card .modal-primary-action").click();
		await expect(page.locator(".dialog-card .modal-field-error")).toHaveText(
			"El proyecto ya no existe o fue archivado.",
		);
		await page.locator(".dialog-card .dialog-cancel").click();
		await expect(name).toHaveText("Web 2026");
	});

	test("the archive dialog says it cannot be undone", async ({ page, app }, info) => {
		await app.login("alice", `#/projects/${WEB}`);
		await openMenuItem(page, "Archivar proyecto…");
		const body = page.locator(".dialog-card .dialog-body");
		await expect(body).toContainText("no se puede deshacer desde la app");
		await expect(body).toContainText("Sus agentes quedan sin proyecto");
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-archive-dialog.png` });
		await page.locator(".dialog-card .dialog-cancel").click();
		await expect(page.locator(".rail-project-name")).toHaveText("Plataforma web");
	});

	test("the selector is a menu anchored under the head: radios, ✓ on the current one, keyboard, a switch", async ({
		page,
		app,
		backend,
	}) => {
		backend.projects.push({
			projectId: "p-otro",
			ownerUserId: "u-alice",
			name: "Otro proyecto",
			createdAt: "2026-10-31T08:00:00Z",
		});
		await app.login("alice", `#/projects/${WEB}`);
		const selector = page.locator(".rail-project");
		await expect(selector).toHaveAttribute("aria-expanded", "false");
		await selector.click();
		const menu = page.locator('[role="menu"].action-menu-anchored');
		await expect(menu).toBeVisible();
		await expect(selector).toHaveAttribute("aria-expanded", "true");
		await expect(menu).toHaveAccessibleName("Cambiar de proyecto");
		const radios = menu.getByRole("menuitemradio");
		await expect(radios).toHaveCount(2);
		const current = radios.filter({ hasText: "Plataforma web" });
		await expect(current).toHaveAttribute("aria-checked", "true");
		await expect(current.locator(".action-menu-check")).toHaveText("✓");
		await expect(radios.filter({ hasText: "Otro proyecto" })).toHaveAttribute(
			"aria-checked",
			"false",
		);
		// The focus starts on the current project; the arrows walk every item.
		await expect(current).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(radios.filter({ hasText: "Otro proyecto" })).toBeFocused();
		await page.keyboard.press("ArrowDown");
		await expect(menu.getByRole("menuitem", { name: "+ Proyecto nuevo" })).toBeFocused();
		// The actions in their order, the destructive one last.
		await expect(menu.getByRole("menuitem")).toHaveText([
			"+ Proyecto nuevo",
			"Renombrar…",
			"Ajustes del proyecto",
			"Métricas de los agentes",
			"Recrear los agentes…",
			"Archivar proyecto…",
		]);
		// Anchored, not a centred card: right under the head (wide) or the app's header (phone).
		const box = (await menu.boundingBox())!;
		const under = app.mobile
			? (await page.locator("header").boundingBox())!
			: (await page.locator("#project-rail .rail-head").boundingBox())!;
		expect(Math.abs(box.y - (under.y + under.height + (app.mobile ? 0 : 4)))).toBeLessThanOrEqual(
			2,
		);
		if (app.mobile) {
			const vw = await page.evaluate(() => document.documentElement.clientWidth);
			expect(Math.round(box.x)).toBe(8);
			expect(Math.round(box.width)).toBe(vw - 16);
		}
		// Escape closes it and gives the focus back to the selector.
		await page.keyboard.press("Escape");
		await expect(menu).toHaveCount(0);
		await expect(selector).toBeFocused();
		await expect(selector).toHaveAttribute("aria-expanded", "false");
		// Tab out closes it too.
		await selector.click();
		await expect(current).toBeFocused();
		await page.keyboard.press("Tab");
		await expect(menu).toHaveCount(0);
		// Another project: its page.
		await selector.click();
		await radios.filter({ hasText: "Otro proyecto" }).click();
		await expect(page).toHaveURL(/#\/projects\/p-otro/);
		await expect(page.locator(".rail-project-name")).toHaveText("Otro proyecto");
	});
	test("the project list is read whole: never a one-row window, the menu scrolls instead", async ({
		page,
		app,
		backend,
	}) => {
		const add = (n: number) => {
			for (let i = 0; i < n; i++)
				backend.projects.push({
					projectId: `p-${backend.projects.length}`,
					ownerUserId: "u-alice",
					name: `Proyecto ${backend.projects.length}`,
					createdAt: "2026-10-31T08:00:00Z",
				});
		};
		add(1);
		await app.login("alice", `#/projects/${WEB}`);
		// Short enough that the menu meets its max-height.
		const vw = page.viewportSize()!.width;
		await page.setViewportSize({ width: vw, height: app.mobile ? 420 : 340 });
		const selector = page.locator(app.mobile ? "#header-project .rail-project" : ".rail-project");
		const menu = page.locator('[role="menu"].action-menu-anchored');
		const list = menu.locator(".action-menu-scroll");
		const measure = () =>
			list.evaluate((l) => {
				const card = l.closest(".action-menu-anchored")!;
				const row = l.querySelector("[role=menuitemradio]")!.getBoundingClientRect().height;
				return {
					rows: l.clientHeight / row,
					inner: l.scrollHeight - l.clientHeight,
					outer: card.scrollHeight - card.clientHeight,
				};
			});
		await selector.click();
		await expect(menu.getByRole("menuitemradio")).toHaveCount(2);
		let m = await measure();
		// Both projects in full; what does not fit scrolls the whole menu.
		expect(m.inner).toBe(0);
		expect(m.rows).toBeGreaterThanOrEqual(2);
		expect(m.outer).toBeGreaterThan(0);
		await page.keyboard.press("Escape");

		// Many projects: the list scrolls, and shows several rows.
		add(8);
		await page.reload();
		await selector.click();
		await expect(menu.getByRole("menuitemradio")).toHaveCount(10);
		m = await measure();
		expect(m.inner).toBeGreaterThan(0);
		expect(m.rows).toBeGreaterThanOrEqual(6);

		// With room, the whole menu shows: as tall as the screen leaves under the head.
		await page.keyboard.press("Escape");
		if (!app.mobile) {
			await page.setViewportSize({ width: 1280, height: 800 });
			await selector.click();
			m = await measure();
			expect(m.outer).toBe(0);
			await expect(menu.getByRole("menuitem", { name: "Archivar proyecto…" })).toBeInViewport({
				ratio: 1,
			});
		}
	});
});
