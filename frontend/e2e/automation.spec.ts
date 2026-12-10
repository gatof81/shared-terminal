// Stage 5B (#1019 UX spec, Parte A): Ajustes › «Automatización» — the repo
// and its read line, the mode (never optimistic), the
// open waits and the record —, «Dejar de esperar», and the task's «Esperas».

import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const SETTINGS = `#/projects/${HZ}/settings`;

const section = (page: import("@playwright/test").Page) =>
	page.getByRole("region", { name: "Automatización" });

function withWaits(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableWaits();
}

test.describe("Ajustes › Automatización", () => {
	test("is the first section: repo, read line, mode, open waits and the record", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", SETTINGS);
		const s = section(page);
		await expect(page.locator(".pset-section").first()).toHaveAttribute(
			"aria-labelledby",
			"pset-automation-h",
		);
		await expect(s).toContainText("gatof81/shared-terminal");
		await expect(s).toContainText("leyendo · última lectura hace 30 s");
		await expect(s.getByRole("radio", { name: /Observando/ })).toBeChecked();
		// 5C: with a repo, «Activa» can be chosen.
		await expect(s.getByRole("radio", { name: /Activa/ })).toBeEnabled();
		await expect(s.getByRole("heading", { name: "Esperas abiertas (2)" })).toBeVisible();
		const open = s.locator(".pset-list").first().locator(".pset-wait");
		await expect(open).toHaveCount(2);
		// Newest first: @qa's merge (a topic's, no task), then the task's checks on a new head.
		await expect(open.nth(0)).toContainText("merge del PR #415");
		await expect(open.nth(0)).toContainText("esperando · todavía sin leer");
		await expect(
			open.nth(0).getByRole("button", { name: "Abrir el tema donde se declaró" }),
		).toBeVisible();
		await expect(open.nth(1)).toContainText("esperando · sigue al commit eeeeeee");
		await expect(open.nth(1)).toContainText("@dev · tarea #21 · ⎇ oauth-callback");
		const log = s.locator(".pset-list").nth(1).locator(".pset-wait");
		await expect(log).toHaveCount(3);
		await expect(log.nth(1)).toContainText("checks del PR #409 · fallaron (2 de 5)");
		await expect(log.nth(1)).toContainText("se cumplió · se habría entregado a @dev");
		await expect(log.nth(2)).toContainText("cancelada: la canceló @dev");
		await expect(log.nth(0)).toContainText("venció sin resultado (24 h)");
		// «Tarea ›» is a link (CMP-2, #327), 44 px tall on a phone, and opens the task's detail.
		const go = open.nth(1).getByRole("button", { name: "Abrir la tarea #21" });
		await expect(go).toHaveClass(/acp-inbox-link/);
		if ((page.viewportSize()?.width ?? 0) <= 768)
			expect((await go.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		await go.click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}/tasks/21$`));
	});

	// #328: on a phone a wait is what + [Tarea ›][⋯] on one line, then its state and
	// who/where each at the row's whole width — never a text column halved beside the buttons.
	for (const [width, size] of [
		[390, "large"],
		[360, "xlarge"],
	] as const) {
		test(`a phone at ${width} px with ${size}: the wait rows stack, nothing overflows`, async ({
			app,
			backend,
			page,
		}) => {
			test.skip((page.viewportSize()?.width ?? 0) > 768, "the phone's layout");
			await page.setViewportSize({ width, height: 844 });
			await page.addInitScript((v) => localStorage.setItem("st:text-size", v), size);
			withWaits(backend);
			await app.login("alice", SETTINGS);
			const rows = section(page).locator(".pset-wait");
			await expect(rows).toHaveCount(5);
			for (const row of await rows.all()) {
				const box = (sel: string) => row.locator(sel).first().boundingBox();
				const [r, what, acts, sub] = await Promise.all([
					row.boundingBox(),
					box(".pset-wait-what"),
					box(".pset-acts"),
					box(".pset-wait-sub"),
				]);
				if (!r || !what || !acts || !sub) throw new Error("a wait row without its parts");
				// The actions sit on the title's line, at the row's end.
				expect(acts.y).toBeLessThan(what.y + what.height);
				expect(Math.abs(acts.x + acts.width - (r.x + r.width))).toBeLessThanOrEqual(1);
				// The rest starts at the row's left edge, under the title and the actions.
				expect(Math.abs(sub.x - r.x)).toBeLessThanOrEqual(1);
				expect(sub.y).toBeGreaterThanOrEqual(
					Math.max(what.y + what.height, acts.y + acts.height) - 1,
				);
			}
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
				),
			).toBeLessThanOrEqual(0);
			const scroll = page.locator(".pset-scroll");
			expect(await scroll.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
		});
	}

	test("the mode changes with the server's answer, never before it", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", SETTINGS);
		const s = section(page);
		await s.getByRole("radio", { name: /Apagada/ }).click();
		await expect(page.getByText("Automatización: apagada")).toBeVisible();
		await expect(s.getByRole("radio", { name: /Apagada/ })).toBeChecked();
		await expect(s).toContainText("sin leer: la automatización está apagada");
		expect(backend.automationWrites).toContainEqual({ projectId: HZ, automation: "off" });
		// The open waits say they are not read.
		await expect(s.locator(".pset-wait").first()).toContainText("sin leer: automatización apagada");
	});

	test("without a repo: say it, offer it, and «Observando» waits for it", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", SETTINGS);
		const s = section(page);
		await expect(s).toContainText("Sin repositorio: los agentes no pueden declarar esperas.");
		await expect(s.getByRole("radio", { name: /Apagada/ })).toBeChecked();
		await expect(s.getByRole("radio", { name: /Observando/ })).toBeDisabled();
		await expect(s).toContainText("Definí el repositorio primero.");
		await expect(s).toContainText("Ninguna espera abierta.");
		await expect(s).toContainText("Nada registrado en los últimos 30 días.");
		await s.getByRole("button", { name: "Definir el repositorio" }).click();
		const field = s.getByLabel("Repositorio (owner/nombre)");
		await expect(field).toBeFocused();
		await field.fill("https://github.com/x");
		await s.getByRole("button", { name: "Guardar" }).click();
		await expect(s).toContainText("Escribí owner/nombre, por ejemplo gatof81/shared-terminal.");
		expect(backend.automationWrites).toEqual([]);
		await field.fill("gatof81/shared-terminal");
		await s.getByRole("button", { name: "Guardar" }).click();
		await expect(s).toContainText("gatof81/shared-terminal");
		await expect(s.getByRole("radio", { name: /Observando/ })).toBeEnabled();
		expect(backend.automationWrites).toEqual([{ projectId: HZ, repo: "gatof81/shared-terminal" }]);
	});

	test("a new repo with open waits asks first: they are cancelled", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", SETTINGS);
		const s = section(page);
		await s.getByRole("button", { name: "Cambiar el repositorio gatof81/shared-terminal" }).click();
		await s.getByLabel("Repositorio (owner/nombre)").fill("gatof81/otro");
		await s.getByRole("button", { name: "Guardar" }).click();
		const dialog = page.getByRole("dialog", { name: "¿Cambiar el repositorio?" });
		await expect(dialog).toContainText(
			"Las 2 esperas abiertas son del repositorio anterior y se cancelan.",
		);
		await dialog.getByRole("button", { name: "Cambiar" }).click();
		await expect(s.getByRole("heading", { name: "Esperas abiertas (0)" })).toBeVisible();
		await expect(s.locator(".pset-list .pset-wait").first()).toContainText(
			"cancelada: cambió el repositorio",
		);
	});

	test("no token: the read line leads to Secretos with the name written", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		backend.automation.set(HZ, {
			automation: "observe",
			repo: "gatof81/shared-terminal",
			read: { state: "unreadable", reason: "no-token", since: null, lastReadAt: null },
		});
		await app.login("alice", SETTINGS);
		const s = section(page);
		await expect(s).toContainText("no se puede leer: falta el secreto ST_GITHUB_TOKEN");
		await expect(s.locator(".pset-wait").first()).toContainText(
			"sin leer: no se puede leer GitHub",
		);
		await s.getByRole("button", { name: "Agregarlo en Secretos ↓" }).click();
		const form = page.getByRole("form", { name: "Agregar secreto" });
		await expect(form.getByRole("textbox", { name: "Nombre" })).toHaveValue("ST_GITHUB_TOKEN");
		await expect(form.getByLabel("Valor", { exact: true })).toBeFocused();
	});

	test("«Dejar de esperar» asks, then the row goes to the record", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", SETTINGS);
		const s = section(page);
		const row = s.locator('.pset-wait[data-wait="5"]').first();
		await row.getByRole("button", { name: "Acciones de la espera: merge del PR #415" }).click();
		await page.getByRole("menuitem", { name: "Dejar de esperar…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "¿Dejar de esperar merge del PR #415?" });
		await expect(dialog).toContainText(
			"@qa no va a recibir el resultado. Puede volver a declararla.",
		);
		await dialog.getByRole("button", { name: "Dejar de esperar" }).click();
		await expect(s.getByRole("heading", { name: "Esperas abiertas (1)" })).toBeVisible();
		await expect(s.locator(".pset-list").nth(1)).toContainText("cancelada: la cancelaste");
		expect(backend.automationWrites).toEqual([{ cancel: 5 }]);
	});
});

test.describe("the task's «Esperas»", () => {
	test("open ones, GitHub's link from the repo, the closed ones folded", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", `#/projects/${HZ}/tasks/21`);
		const s = page
			.locator(".tb-sec")
			.filter({ has: page.getByRole("heading", { name: "Esperas" }) });
		await expect(s.locator(".tb-ext-row")).toHaveCount(1);
		// «qué · @agente» on the first line, the state as prose on the second.
		await expect(s.locator(".tb-ext-what")).toHaveText("checks del PR #412 · @dev");
		await expect(s.locator(".tb-ext-line")).toHaveText("esperando · sigue al commit eeeeeee");
		await expect(
			s.getByRole("link", { name: "checks del PR #412 en GitHub (pestaña nueva)" }),
		).toHaveAttribute("href", "https://github.com/gatof81/shared-terminal/pull/412");
		const fold = s.getByRole("button", { name: "2 esperas anteriores" });
		await expect(fold).toHaveAttribute("aria-expanded", "false");
		await fold.click();
		await expect(s.locator(".tb-ext-row")).toHaveCount(3);
		await expect(s).toContainText("fallaron (2 de 5)");
		// Between Enlaces and Historial.
		const heads = await page.locator(".tb-sec-h").allTextContents();
		expect(heads.indexOf("Esperas")).toBe(heads.indexOf("Enlaces") + 1);
		expect(heads.indexOf("Historial")).toBe(heads.indexOf("Esperas") + 1);
		// «Dejar de esperar» from its ⋯: the frame closes it here.
		await s.getByRole("button", { name: "Acciones de la espera: checks del PR #412" }).click();
		await page.getByRole("menuitem", { name: "Dejar de esperar…" }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Dejar de esperar" }).click();
		// Unfolded, the button says how to fold them (#1034 NIT); the cancelled one joined them.
		await expect(s.getByRole("button", { name: "Ocultar esperas anteriores" })).toBeVisible();
		await expect(s.locator(".tb-ext-row")).toHaveCount(3);
	});
});

// QA on #1034: the repo's trigger cancels the open waits in its statement; the
// backend announces each with a `wait` frame (#1042). The card and the detail
// follow those frames — no re-read, as when another tab changed the repo.
test.describe("a new repo cancels the open waits everywhere", () => {
	const taskReads = (backend: MockBackend) =>
		backend.requests.filter((r) => /^\/acp\/tasks(\?|\/|$)/.test(r.path)).length;

	test("the card stops saying it waits", async ({ app, backend, page }) => {
		withWaits(backend);
		// Only its wait, so the wait is the card's one word (running would come first).
		const t21 = backend.acpTasks.find((t) => t.id === 21)!;
		t21.activity = t21.activity.filter((a) => a.kind === "externalWait");
		await app.login("alice", `#/projects/${HZ}/tasks`);
		const word = page.locator('.tb-card[data-task="21"] .tb-word');
		await expect(word).toHaveText("espera checks del PR #412");
		const before = taskReads(backend);
		backend.setAutomation(HZ, { repo: "gatof81/otro" });
		await expect(word).not.toHaveText("espera checks del PR #412");
		expect(taskReads(backend)).toBe(before);
	});

	test("the detail's open wait goes to the record", async ({ app, backend, page }) => {
		withWaits(backend);
		await app.login("alice", `#/projects/${HZ}/tasks/21`);
		const s = page
			.locator(".tb-sec")
			.filter({ has: page.getByRole("heading", { name: "Esperas" }) });
		const actions = s.getByRole("button", {
			name: "Acciones de la espera: checks del PR #412",
		});
		await expect(actions).toBeVisible();
		await expect(s.getByRole("button", { name: "2 esperas anteriores" })).toBeVisible();
		const before = taskReads(backend);
		backend.setAutomation(HZ, { repo: "gatof81/otro" });
		await expect(actions).toHaveCount(0);
		await expect(s.getByRole("button", { name: "3 esperas anteriores" })).toBeVisible();
		expect(taskReads(backend)).toBe(before);
	});
});
