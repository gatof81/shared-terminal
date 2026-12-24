// The frontend of 8B.1-a on a backend of 8B (@architect, #11804): Pages
// publishes the frontend before the backend's deploy. Without
// `/manager/profile` (404), `displayName` in `GET /manager`, nor `index` and
// origins in the memory, the interface is 8B's: «Manager» in its colour of
// today, no Perfil, no «Borrar» — and the 404 is neither shown nor asked again.

import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

const PAGE = ".mp-page";

test.describe("Manager · on a backend of 8B", () => {
	test.beforeEach(({ backend }) => {
		backend.backend8b = true;
		backend.enableManager();
	});

	test("«Manager» in its colour of today; the profile's 404 is asked once, never shown", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSidebar();
		const row = page.locator("#session-list a.manager-row");
		await expect(row.locator(".project-row-name")).toHaveText("Manager");
		await expect(row.locator(".manager-row-face")).toHaveAttribute("data-initial", "M");
		// hsl(341 45% 32%): the rose agentHue("manager") always gave it.
		await expect(row.locator(".manager-row-face")).toHaveCSS(
			"background-color",
			"rgb(118, 45, 68)",
		);
		await page.goto(`/#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".ps-topic textarea")).toHaveAttribute(
			"placeholder",
			"Escribile a Manager…",
		);
		// Live updates that would read the profile again on a backend that has it.
		backend.pushAcp({ type: "agents" });
		backend.pushAcp({ type: "agents" });
		await page.waitForTimeout(4_000);
		expect(backend.managerProfileReads).toBe(1);
		await expect(page.locator("#toast")).not.toContainText("perfil");
	});

	test("Ajustes without Perfil and no error; Memoria as in 8B, without «Borrar»", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/settings");
		await expect(page.getByRole("checkbox", { name: "Plataforma web" })).toBeVisible();
		await expect(page.locator(`${PAGE} .mp-profile`)).toHaveCount(0);
		await expect(page.locator(PAGE)).not.toContainText("Perfil");
		await expect(page.locator(PAGE)).not.toContainText("No se pudo leer su perfil");
		await expect(page.locator(PAGE)).not.toContainText("¿Lo llamamos");
		await page.goto("/#/manager/memory");
		await expect(page.locator(`${PAGE} .mp-memline-text`)).toHaveText([
			"Trabaja de lunes a viernes; los fines de semana no espera respuestas.",
			"Prefiere listas cortas, primero lo trabado.",
		]);
		await expect(page.locator(`${PAGE} .mp-lead`)).toHaveText(
			"Lo que recuerda entre conversaciones. Para corregirlo, pedíselo: «Corregir…» te lleva a una conversación con el pedido escrito.",
		);
		await expect(page.locator(PAGE).getByRole("button", { name: /^Borrar/ })).toHaveCount(0);
		await expect(page.locator(PAGE).getByRole("button", { name: /^Corregir/ })).toHaveCount(2);
		await expect(page.locator(`${PAGE} .mp-memline-sub`)).toHaveCount(0);
		await expect(page.locator(`${PAGE} .mp-index, ${PAGE} .mp-index-none`)).toHaveCount(0);
		expect(backend.managerMemoryDeletes).toEqual([]);
	});
});
