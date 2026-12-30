// «Notificaciones…» (#893 R-B): the account menu's dialog for THIS device —
// its state, activating it, the kinds kept per subscription on the server
// (saved at once, one PATCH each), and the blocked state. Playwright blocks
// service workers, so the browser's push plumbing (permission, registration,
// PushManager) is stubbed in the page; the server side is the mock's.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import type { MockBackend } from "./mockBackend.js";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-1";

/** The browser's push APIs, as a device with `permission` would answer them. */
async function stubPush(page: Page, permission: NotificationPermission, subscribed: boolean) {
	await page.addInitScript(
		({ permission, subscribed, endpoint }) => {
			const w = window as unknown as Record<string, unknown>;
			let sub: unknown = null;
			const makeSub = () => ({
				endpoint,
				toJSON: () => ({ endpoint, keys: { p256dh: "k", auth: "a" } }),
				unsubscribe: async () => {
					sub = null;
					return true;
				},
			});
			if (subscribed) sub = makeSub();
			const reg = {
				pushManager: {
					getSubscription: async () => sub,
					subscribe: async () => {
						sub = makeSub();
						return sub;
					},
				},
			};
			let perm = permission;
			class FakeNotification {
				static get permission() {
					return perm;
				}
				static async requestPermission() {
					if (perm === "default") perm = "granted";
					return perm;
				}
			}
			w.Notification = FakeNotification;
			Object.defineProperty(navigator, "serviceWorker", {
				configurable: true,
				value: {
					register: async () => reg,
					getRegistration: async () => reg,
					ready: Promise.resolve(reg),
					addEventListener: () => {},
				},
			});
		},
		{ permission, subscribed, endpoint: ENDPOINT },
	);
}

async function openDialog(app: { openUserMenu: () => Promise<void> }, page: Page) {
	await app.openUserMenu();
	await page.getByRole("menuitem", { name: "Notificaciones…" }).click();
	await expect(page.locator(".notif-card")).toBeVisible();
}

const box = (page: Page, label: string) => page.locator(".notif-card").getByLabel(label);

function on(backend: MockBackend) {
	backend.pushEnabled = true;
	backend.pushSubs.set(ENDPOINT, {});
}

// The `webkit` project runs as an iPhone: outside the installed app the menu
// offers to install it instead (right for iOS), so the dialog is not there.
const AS_IPHONE = "WebKit runs as an iPhone: the menu offers to install the app instead";

test.describe("Notificaciones en este dispositivo", () => {
	test("on: the seven kinds, each saved at once by its subscription; none left says so", async ({
		app,
		backend,
		page,
		browserName,
	}) => {
		test.skip(browserName === "webkit", AS_IPHONE);
		on(backend);
		await stubPush(page, "granted", true);
		await app.login("alice");
		await openDialog(app, page);
		const card = page.locator(".notif-card");
		await expect(card.locator(".notif-state-text")).toHaveText("Estado: Activadas");
		await expect(card.getByRole("button", { name: "Desactivar" })).toBeVisible();
		await expect(card.locator(".notif-kind")).toHaveText([
			"Un agente te hace una pregunta",
			"Se interrumpe una ejecución y hay que revisarla",
			"Termina una épica",
			"Una sesión de terminal pide atención",
			"Un resultado de GitHub necesita tu decisión",
			"Manager te recuerda algo que le pediste",
			"Llega un resumen de Manager",
		]);
		// The digest starts off on a device that never chose (pushKinds.ts).
		await expect(box(page, "Llega un resumen de Manager")).not.toBeChecked();
		await expect(card).toContainText(
			"No se avisa mientras la app está visible en este dispositivo.",
		);
		await box(page, "Termina una épica").uncheck();
		await expect(card.locator(".notif-status")).toHaveText("Guardado");
		expect(backend.pushPrefWrites).toEqual([{ endpoint: ENDPOINT, goal: false }]);
		for (const l of [
			"Un agente te hace una pregunta",
			"Se interrumpe una ejecución y hay que revisarla",
			"Una sesión de terminal pide atención",
			"Un resultado de GitHub necesita tu decisión",
			"Manager te recuerda algo que le pediste",
		]) {
			await box(page, l).uncheck();
			await expect(card.locator(".notif-status")).toHaveText("Guardado");
		}
		await expect(card.locator(".notif-state-text")).toHaveText(
			"Estado: Activadas, pero sin ningún tipo de aviso",
		);
		// Opened again: what the server keeps.
		await app.escape();
		await openDialog(app, page);
		await expect(box(page, "Termina una épica")).not.toBeChecked();
		expect(app.errors).toEqual([]);
	});

	test("off: the boxes disabled with their values; «Activar en este dispositivo» subscribes", async ({
		app,
		backend,
		page,
		browserName,
	}) => {
		test.skip(browserName === "webkit", AS_IPHONE);
		backend.pushEnabled = true;
		await stubPush(page, "default", false);
		await app.login("alice");
		await openDialog(app, page);
		const card = page.locator(".notif-card");
		await expect(card.locator(".notif-state-text")).toHaveText("Estado: Desactivadas");
		await expect(box(page, "Termina una épica")).toBeDisabled();
		await expect(box(page, "Termina una épica")).toBeChecked();
		await card.getByRole("button", { name: "Activar en este dispositivo" }).click();
		await expect(card.locator(".notif-state-text")).toHaveText("Estado: Activadas");
		await expect(box(page, "Termina una épica")).toBeEnabled();
		expect([...backend.pushSubs.keys()]).toEqual([ENDPOINT]);
	});

	test("blocked: the words, no boxes; unsupported: no item in the menu", async ({
		app,
		backend,
		page,
		browserName,
	}) => {
		test.skip(browserName === "webkit", AS_IPHONE);
		backend.pushEnabled = true;
		await stubPush(page, "denied", false);
		await app.login("alice");
		await openDialog(app, page);
		const card = page.locator(".notif-card");
		await expect(card.locator(".notif-state-text")).toHaveText(
			"El navegador bloqueó las notificaciones de este sitio. Habilitalas en la configuración del sitio y volvé a abrir este diálogo.",
		);
		await expect(card.locator(".notif-kinds")).toBeHidden();
		await expect(card.getByRole("button", { name: /Activar|Desactivar/ })).toBeHidden();
	});

	test("the server cannot push: the menu has no «Notificaciones…»", async ({ app, page }) => {
		await app.login("alice");
		await app.openUserMenu();
		await expect(page.getByRole("menuitem", { name: "Salir", exact: true })).toBeVisible();
		await expect(page.getByRole("menuitem", { name: "Notificaciones…" })).toHaveCount(0);
	});
});
