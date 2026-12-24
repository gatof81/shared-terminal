// Preview of a work's port (#149, r4-design §5): «Abrir ↗» next to the work
// that owns the port's range — Herramientas' strip, the rail's work row,
// Resumen and the ports dialog. Nothing is checked before the click (O-4);
// exposing stays explicit and private by default.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";
import { expectMinPx } from "./px.js";

const WEB = PROJECT_IDS.web;
const DEV = PROJECT_SESSION_IDS.developer2;
const strip = (page: Page) => page.locator("#tools-strip");
const url = (port: number) => `https://p${port}-${DEV}.preview.test`;

function setup(backend: MockBackend, ports: Array<{ container: number; public: boolean }>): void {
	backend.enableConversations();
	backend.enableWorks();
	backend.sessionPorts.set(DEV, ports);
}

test.describe("preview", () => {
	test("a work's port opens from its strip, its rail row and Resumen; the principal's apart", async ({
		app,
		backend,
		page,
	}) => {
		// 20074 is ci-cache's (20000–20099); 3000 is the principal's.
		setup(backend, [
			{ container: 20074, public: false },
			{ container: 3000, public: false },
		]);
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/git`);
		await expect(strip(page)).toContainText("puertos 20000–20099");
		const open = strip(page).locator(".preview-open");
		await expect(strip(page)).toContainText("preview :20074");
		await expect(open).toHaveText("Abrir ↗");
		await expect(open).toHaveAttribute("href", url(20074));
		await expect(open).toHaveAttribute("target", "_blank");
		await expect(open).toHaveAttribute("rel", "noopener");
		await expect(open).toHaveAttribute(
			"aria-label",
			"Abrir el puerto 20074 de ci-cache en una pestaña nueva",
		);
		// The principal: the port outside every range.
		await page.locator(".tools-ws").selectOption("");
		await expect(strip(page)).toContainText("preview :3000");
		await expect(strip(page).locator(".preview-open")).toHaveAttribute("href", url(3000));
		// The rail's work row: a second line, only with a port.
		await page.goto(`/#/projects/${WEB}`);
		const row = page.locator(".rail-body .rail-work-item", { hasText: "ci-cache" });
		await expect(row.locator(".rail-work-preview")).toContainText("preview :20074 · Abrir ↗");
		// Resumen: «↗» beside the agent's work.
		await page.goto("/#/overview");
		const dev = page.locator(".ov-row", { hasText: "@dev" });
		await expect(dev.locator(".ov-work")).toHaveText("ci-cache");
		await expect(dev.locator(".preview-open")).toHaveAttribute("href", url(20074));
	});

	test("none exposed: «Exponer un puerto…» opens the dialog with a new row, private", async ({
		app,
		backend,
		page,
	}) => {
		setup(backend, []);
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await expect(strip(page)).toContainText("ninguno expuesto");
		await strip(page).getByRole("button", { name: "Exponer un puerto…" }).click();
		const dialog = page.locator("#ports-modal");
		await expect(dialog.locator("#ports-modal-title")).toContainText("Puertos expuestos de «");
		await expect(dialog.locator("#ports-modal-works")).toContainText("ci-cache 20000–20099");
		const input = dialog.locator(".ports-modal-port-input").last();
		await expect(input).toBeFocused();
		await expect(dialog.locator(".ports-modal-public-input").last()).not.toBeChecked();
		await input.fill("20074");
		await expect(dialog.locator(".ports-modal-work").last()).toHaveText("ci-cache");
		await expect(dialog.locator(".ports-modal-open").last()).toHaveText("sin guardar");
		await dialog.locator("#ports-modal-save").click();
		await expect(dialog).toBeHidden();
		// The strip reads the set again: now it opens.
		await expect(strip(page).locator(".preview-open")).toHaveAttribute("href", url(20074));
		expect(backend.sessionPorts.get(DEV)).toEqual([{ container: 20074, public: false }]);
	});

	test("the dialog: a saved row opens, an edited one says «sin guardar», a public one says so", async ({
		app,
		backend,
		page,
	}) => {
		setup(backend, [
			{ container: 20074, public: true },
			{ container: 3000, public: false },
		]);
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await expect(strip(page)).toContainText("preview :20074");
		await page.locator("#session-menu-btn").click();
		await page.getByRole("menuitem", { name: /Puertos expuestos/ }).click();
		const dialog = page.locator("#ports-modal");
		const rows = dialog.locator(".ports-modal-row");
		await expect(rows).toHaveCount(2);
		await expect(rows.nth(0).locator(".ports-modal-work")).toHaveText("ci-cache");
		await expect(rows.nth(0).locator(".ports-modal-open")).toContainText("Abrir ↗");
		await expect(rows.nth(0).locator(".ports-modal-open")).toContainText("público");
		await expect(rows.nth(1).locator(".ports-modal-work")).toHaveText("principal");
		await rows.nth(1).locator(".ports-modal-port-input").fill("3001");
		await expect(rows.nth(1).locator(".ports-modal-open")).toHaveText("sin guardar");
		await rows.nth(1).locator(".ports-modal-port-input").fill("3000");
		await expect(rows.nth(1).locator(".preview-open")).toHaveAttribute("href", url(3000));
		await expect(dialog.locator("#ports-modal-cancel")).toHaveClass(/dialog-cancel/);
	});

	test("the dialog: the help folds behind «Más ▸», < 1024 is said only when typed; a phone gets one card per port", async ({
		app,
		backend,
		page,
		isMobile,
	}) => {
		setup(backend, [{ container: 3000, public: false }]);
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await page.locator("#session-menu-btn").click();
		await page.getByRole("menuitem", { name: /Puertos expuestos/ }).click();
		const dialog = page.locator("#ports-modal");
		const row = dialog.locator(".ports-modal-row");
		await expect(row).toHaveCount(1);
		if (!isMobile) {
			// «+ Agregar puerto» keeps its distance from «Cancelar / Guardar».
			const add = await dialog.locator("#ports-modal-add-row").boundingBox();
			const actions = await dialog.locator(".modal-actions").boundingBox();
			expect((actions?.y ?? 0) - ((add?.y ?? 0) + (add?.height ?? 0))).toBeGreaterThanOrEqual(8);
		}
		const more = dialog.locator("#ports-modal-more");
		await expect(dialog.locator("#ports-modal-help-more")).toBeHidden();
		await more.click();
		await expect(more).toHaveAttribute("aria-expanded", "true");
		await expect(dialog.locator("#ports-modal-help-more")).toContainText("Los puertos públicos");
		// Under the field that asks for it (CMP-3), never before.
		const hint = row.locator(".ports-modal-row-error");
		await expect(hint).toBeHidden();
		await row.locator(".ports-modal-port-input").fill("80");
		await expect(hint).toContainText("menor a 1024");
		await expect(row.locator(".ports-modal-port-input")).toHaveAttribute("aria-invalid", "true");
		await row.locator(".ports-modal-port-input").fill("3000");
		await expect(hint).toBeHidden();
		const path = row.locator(".ports-modal-readiness-path-input");
		const fold = row.getByRole("button", { name: /Disponibilidad/ });
		if (!isMobile) {
			// The table: both readiness columns open, no fold.
			await expect(path).toBeVisible();
			await expect(fold).toBeHidden();
			return;
		}
		// A card: no sideways scroll, «Público» named, 44-px controls, readiness folded.
		expect(
			await dialog.locator("#ports-modal-table").evaluate((t) => t.scrollWidth <= t.clientWidth),
		).toBe(true);
		await expect(row.getByText("Público", { exact: true })).toBeVisible();
		for (const c of [row.locator(".ports-modal-port-input"), row.locator(".ports-modal-remove")]) {
			expectMinPx((await c.boundingBox())?.height, 44);
		}
		// A full-screen sheet ≤ 600 px, like Plantillas (MOB-9).
		const card = await dialog.locator(".modal-card").boundingBox();
		expect(card?.x).toBe(0);
		expect(card?.width).toBe(page.viewportSize()?.width);
		await expect(path).toBeHidden();
		await expect(fold).toHaveAttribute("aria-expanded", "false");
		await fold.click();
		await expect(path).toBeVisible();
		await expect(row.getByRole("button", { name: /Disponibilidad/ })).toBeFocused();
		// A readiness mistake opens the folded row: the message names a field in view.
		await row.locator(".ports-modal-readiness-timeout-input").fill("30");
		await row.getByRole("button", { name: /Disponibilidad/ }).click();
		await expect(path).toBeHidden();
		await dialog.locator("#ports-modal-save").click();
		await expect(dialog.locator("#ports-modal-error")).toContainText(
			"tiene tiempo de espera pero no ruta",
		);
		await expect(path).toBeVisible();
		await expect(row.locator(".ports-modal-readiness-timeout-input")).toHaveValue("30");
	});

	test("a stopped session: the strip says so and the rail offers no «Abrir ↗»", async ({
		app,
		backend,
		page,
	}) => {
		setup(backend, [{ container: 20074, public: false }]);
		backend.sessions.find((s) => s.sessionId === DEV)!.status = "stopped";
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await expect(strip(page)).toContainText("sesión detenida");
		await expect(strip(page).locator(".preview-open")).toHaveCount(0);
		await page.goto(`/#/projects/${WEB}`);
		await page.getByRole("button", { name: /^Desplegar Trabajos/ }).click();
		const row = page.locator(".rail-body .rail-work-item", { hasText: "ci-cache" });
		await expect(row).toBeVisible();
		await expect(row.locator(".rail-work-preview")).toHaveCount(0);
	});

	test("no base domain: no «Abrir», and the dialog says why", async ({ app, backend, page }) => {
		setup(backend, [{ container: 20074, public: false }]);
		backend.portBaseDomain = null;
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await expect(strip(page)).toContainText("sin preview en este servidor");
		await expect(strip(page).locator(".preview-open")).toHaveCount(0);
		await page.locator("#session-menu-btn").click();
		await page.getByRole("menuitem", { name: /Puertos expuestos/ }).click();
		await expect(page.locator("#ports-modal-no-domain")).toBeVisible();
		await expect(page.locator("#ports-modal .preview-open")).toHaveCount(0);
	});

	test("several ports of a work: one menu, open and copy for each", async ({
		app,
		backend,
		page,
	}) => {
		setup(backend, [
			{ container: 20074, public: false },
			{ container: 20080, public: false },
		]);
		await app.login("alice", `#/projects/${WEB}/tools/dev/ci-cache/files`);
		await strip(page).getByRole("button", { name: "preview :20074 y 1 más ▾" }).click();
		await expect(page.getByRole("menuitem")).toHaveText([
			/Abrir :20074 ↗/,
			/Copiar enlace de :20074/,
			/Abrir :20080 ↗/,
			/Copiar enlace de :20080/,
		]);
	});

	test("opening the ports dialog sends no resize and opens no socket (INV-1)", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const sockets = backend.terminalSockets.length;
		const frames = sock.sent.length;
		await page.locator("#session-menu-btn").click();
		await page.getByRole("menuitem", { name: /Puertos expuestos/ }).click();
		await expect(page.locator("#ports-modal .ports-modal-row")).toHaveCount(1);
		await page.locator("#ports-modal-cancel").click();
		await page.waitForTimeout(400);
		expect(backend.terminalSockets.length).toBe(sockets);
		expect(sock.sent.length - frames, "no frame of any kind").toBe(0);
	});
});
