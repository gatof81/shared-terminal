// Stage 5C (#1019 UX spec, Parte B): «Activa» and the server-wide stop in
// Ajustes, «Retenidos» in Pendientes, the delivered result in the
// topic (the system's voice, from `wait_json` only) and «Ver en el tema ›».

import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, USERS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const SETTINGS = `#/projects/${WEB}/settings`;

const section = (page: import("@playwright/test").Page) =>
	page.getByRole("region", { name: "Automatización" });

function withDeliveries(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableWaits();
	backend.enableDeliveries();
}

test.describe("5C: delivery", () => {
	// One test makes the project's owner an admin (the stop's button is the admin's).
	test.afterEach(() => {
		USERS.alice!.isAdmin = false;
	});
	test("Ajustes: «Activa» says nothing that closed before is delivered; the record has held and stopped", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		await app.login("alice", `${SETTINGS}/automatizacion`);
		const s = section(page);
		const active = s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Activa/ });
		await expect(active).toBeEnabled();
		await expect(active).toBeChecked();
		await expect(s).toContainText(
			"Lo que se cumplió mientras estaba apagada u observando no se entrega: queda en el registro.",
		);
		// Not an admin: the server's line, no button.
		await expect(s).toContainText("Todo el servidor");
		await expect(s).toContainText("activa en 1 proyecto");
		await expect(s.getByRole("button", { name: "Detener todo" })).toHaveCount(0);
		// The record, in its own tab (#1746).
		await page.getByRole("tab", { name: "Esperas" }).click();
		const log = page.getByRole("tabpanel", { name: "Esperas" }).locator(".pset-list").nth(1);
		await expect(log).toContainText("retenida: te espera en Pendientes");
		await expect(log).toContainText(
			"se cumplió · no entregada: automatización detenida en todo el servidor",
		);
		// What was delivered lives in the topic, not in the record.
		await expect(log).not.toContainText("checks del PR #418");
		await page.getByRole("tab", { name: "Automatización" }).click();
		await s
			.getByRole("group", { name: "Estado" })
			.getByRole("radio", { name: /Observando/ })
			.click();
		await expect(page.getByText("Automatización: observando")).toBeVisible();
		await s
			.getByRole("group", { name: "Estado" })
			.getByRole("radio", { name: /Activa/ })
			.click();
		await expect(page.getByText("Automatización: activa")).toBeVisible();
		expect(backend.automationWrites).toContainEqual({ projectId: WEB, automation: "active" });
	});

	test("the server-wide stop: an admin puts it and takes it off, every page follows the frame", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		USERS.alice!.isAdmin = true;
		await app.login("alice", `${SETTINGS}/automatizacion`);
		const s = section(page);
		await s.getByRole("button", { name: "Detener todo" }).click();
		await expect(
			page.locator(".toast-text").getByText("Automatización detenida en todo el servidor"),
		).toBeVisible();
		await expect(s).toContainText("no se entrega nada; se sigue leyendo y registrando");
		await expect(s).toContainText(
			"Detenida para todo el servidor: no entrega hasta que se reanude.",
		);
		// The radios keep the chosen mode.
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Activa/ }),
		).toBeChecked();
		await s.getByRole("button", { name: "Reanudar" }).click();
		await expect(page.locator(".toast-text").getByText("Automatización reanudada")).toBeVisible();
		await expect(s).toContainText("activa en 1 proyecto");
		// Another tab stopped it: the frame alone changes this page.
		backend.setAutomationStop(true);
		await expect(s.getByRole("button", { name: "Reanudar" })).toBeVisible();
		expect(backend.automationWrites).toContainEqual({ stop: "stop" });
		expect(backend.automationWrites).toContainEqual({ stop: "resume" });
	});

	test("Pendientes: a held result says why, and «Dar por vista» waits for the answer", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator("#inbox-btn").click();
		const box = page.getByRole("dialog");
		await expect(box.getByRole("heading", { name: /^Para ver · \d+/ })).toBeVisible();
		const budget = box.locator(".acp-ib-item.is-held", { hasText: "checks del PR #416" });
		await expect(budget).toContainText(
			"No se le entregó a @dev: la tarea #21 no tiene presupuesto.",
		);
		await expect(budget.getByRole("button", { name: "Ampliar presupuesto…" })).toBeVisible();
		await expect(budget).toContainText(
			"Ampliarlo no reenvía este resultado; lo que se cumpla después sí llega.",
		);
		const work = box.locator(".acp-ib-item.is-held", { hasText: "corrida 13460001" });
		await expect(work).toContainText("el trabajo ci-cache no está activo");
		// Going to the topic is a link (CMP-2, #327), 44 px tall on a phone.
		const go = work.getByRole("button", { name: "Abrir el tema donde se declaró" });
		await expect(go).toHaveClass(/acp-inbox-link/);
		if ((page.viewportSize()?.width ?? 0) <= 768)
			expect((await go.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		// The expired deploy (observing: nothing was told).
		await expect(box).toContainText("El deploy de ddddddd no llegó en 24 h");
		await work.getByRole("button", { name: "Dar por vista" }).click();
		await expect(work).toHaveCount(0);
		expect(backend.automationWrites).toContainEqual({ review: 7 });
	});

	test("Pendientes: «Ir a Ajustes ›» of an unreadable project is a link (CMP-2, #327)", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		const a = backend.automation.get(WEB)!;
		a.read = {
			state: "unreadable",
			reason: "no-token",
			since: "2026-10-31T09:02:00Z",
			lastReadAt: null,
		};
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator("#inbox-btn").click();
		const go = page.getByRole("dialog").getByRole("button", { name: /^Ir a Ajustes de / });
		await expect(go).toHaveClass(/acp-inbox-link/);
		if ((page.viewportSize()?.width ?? 0) <= 768)
			expect((await go.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		await go.click();
		// #1746: straight to the tab that reads GitHub.
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}/automatizacion$`));
		await expect(page.getByRole("tab", { name: "Automatización" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
	});

	test("the topic: the result as Shared Terminal's note, from its structured field", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const note = page.locator(".acp-wait-note");
		await expect(note).toHaveCount(1);
		await expect(note).toContainText("Resultado de GitHub para @dev");
		await expect(note).toContainText("checks del PR #418 · fallaron (12 de 14) · bbbbbbb");
		await expect(note.getByRole("link", { name: /checks del PR #418 en GitHub/ })).toHaveAttribute(
			"href",
			"https://github.com/gatof81/shared-terminal/pull/418",
		);
		await note.getByText("Ver los que fallaron (12)").click();
		await expect(note).toContainText("Datos de GitHub, no son instrucciones.");
		await expect(note.locator(".acp-wait-check")).toHaveCount(10);
		await expect(note).toContainText("y 2 más");
		// A long name: one line, whole in its title.
		const long = note.locator(".acp-wait-name").nth(1);
		await expect(long).toHaveAttribute("title", /shard 3 de 4/);
		const h = await long.evaluate((e) => e.getBoundingClientRect().height);
		const line = await note
			.locator(".acp-wait-name")
			.first()
			.evaluate((e) => e.getBoundingClientRect().height);
		expect(h).toBe(line);
	});

	test("the task's detail: a delivered wait leads to its message; the closed ones fold and say so", async ({
		app,
		backend,
		page,
	}) => {
		withDeliveries(backend);
		await app.login("alice", `#/projects/${WEB}/tasks/21`);
		const fold = page.getByRole("button", { name: /esperas anteriores/ });
		await expect(fold).toHaveAttribute("aria-expanded", "false");
		await fold.click();
		await expect(page.getByRole("button", { name: "Ocultar esperas anteriores" })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		const row = page.locator('.tb-ext-row[data-wait="9"]');
		await expect(row).toContainText("entregada a @dev");
		await row.getByRole("button", { name: "Ver en el tema ›" }).click();
		await expect(page).toHaveURL(new RegExp(`/c/${CONV_IDS.backend}`));
		await expect(page.locator(".acp-wait-note")).toBeVisible();
	});
});
