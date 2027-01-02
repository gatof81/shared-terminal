// The Manager by the name and colour the person gave it (8B.1-a, task #1355;
// spec-8b1a §4, ux-8b1a-detalle §2, §4): its sidebar row, its rail, its
// thread, the composer, the account menu — and a save elsewhere (another
// tab) repaints them. Against the mock's profile (`enableManager({ displayName })`).

import { expect, test } from "./fixtures.js";
import { MANAGER_IDS } from "./mockBackend.js";

const ROW = "#session-list a.manager-row";
const THREAD = ".ps-topic .acp-thread";

test.describe("Manager · identity", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager({ displayName: "Ada", hue: 265 });
	});

	test("its name and avatar wherever it shows; its id nowhere", async ({ app, page }) => {
		await app.login("alice");
		await app.openSidebar();
		const row = page.locator(ROW);
		await expect(row.locator(".project-row-name")).toHaveText("Ada");
		const face = row.locator(".manager-row-face");
		await expect(face).toHaveAttribute("data-initial", "A");
		await expect(face).toHaveCSS("background-color", "rgb(75, 45, 118)");
		await page.goto(`/#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".ps-topic-title")).toHaveText("Qué cambió en Plataforma web");
		// Wide, the rail's head is beside the thread (on a phone, its list is a screen of its own).
		if (!app.mobile) await expect(page.locator(".rail-manager-name")).toHaveText("Ada");
		await expect(page.locator(".ps-topic-sub")).toContainText("Ada");
		// Its answer, signed by its name in its colour; the composer speaks to it.
		const who = page.locator(`${THREAD} .acp-agent-id`).first();
		await expect(who).toHaveText("AAda");
		await expect(who.locator(".acp-avatar")).toHaveCSS("background-color", "rgb(75, 45, 118)");
		await expect(page.locator(".ps-topic textarea")).toHaveAttribute(
			"placeholder",
			"Escribile a Ada…",
		);
		await page.getByRole("button", { name: /^(Leyó \d+ fuentes?|Sin fuentes) ▾$/ }).click();
		const answer = page.locator(`${THREAD} .acp-result .mgr-answer`);
		await expect(answer.locator(".mgr-prov", { hasText: "deducido" })).toHaveText(
			" — deducido por Ada",
		);
		await expect(answer.locator("li.mgr-line").last()).toContainText(
			"— opinión de Ada, no un dato registrado",
		);
		// What is on screen (a hidden section, as the rail's Equipo, is not).
		const shown = await page.locator("body").innerText();
		expect(shown).not.toContain("@manager");
		expect(shown).not.toContain("el Manager");
		// The account menu's «Pantalla inicial» names it too.
		await page.goto("/");
		await app.openUserMenu();
		await expect(
			page.getByRole("group", { name: "Pantalla inicial" }).getByRole("menuitemradio"),
		).toHaveText(["Resumen", "Ada"]);
	});

	test("a name saved elsewhere repaints what is on screen", async ({ app, backend, page }) => {
		await app.login("alice", `#/manager/c/${MANAGER_IDS.changes}`);
		await expect(page.locator(".ps-topic textarea")).toHaveAttribute(
			"placeholder",
			"Escribile a Ada…",
		);
		// Another tab saves it: the backend announces the agents (an `agents` frame).
		backend.managerProfile = { ...backend.managerProfile!, displayName: "Nora", hue: 160 };
		backend.pushAcp({ type: "agents" });
		await expect(page.locator(".ps-topic textarea")).toHaveAttribute(
			"placeholder",
			"Escribile a Nora…",
		);
		if (!app.mobile) await expect(page.locator(".rail-manager-name")).toHaveText("Nora");
		await expect(page.locator(".ps-topic-sub")).toContainText("Nora");
		await expect(page.locator(`${THREAD} .acp-agent-id`).first()).toHaveText("NNora");
	});

	test("a name of 32 fits one line with an ellipsis, whole in its title", async ({
		app,
		backend,
		page,
	}) => {
		const long = "Asistente personal de la semana!";
		backend.managerProfile = { ...backend.managerProfile!, displayName: long };
		await app.login("alice");
		await app.openSidebar();
		const name = page.locator(`${ROW} .project-row-name`);
		await expect(name).toHaveText(long);
		await expect(name).toHaveAttribute("title", long);
		// One line: its height is a line's, whatever it cuts.
		expect(await name.evaluate((e) => getComputedStyle(e).whiteSpace)).toBe("nowrap");
	});
});
