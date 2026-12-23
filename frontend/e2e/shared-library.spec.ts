// The Biblioteca (#894 R-C, `#/projects/<pid>/shared`): the project's shared
// files, 50 at a time; open, download, go to the message, delete — and a
// deleted file reads «ya no está disponible» where a message shows it.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const LIB = `#/projects/${WEB}/shared`;
const rows = (page: Page) => page.locator(".sl-list .sl-row");

function many(backend: MockBackend, n: number): void {
	for (let i = 1; i <= n; i++)
		backend.addShared({
			name: `nota-${String(i).padStart(3, "0")}.txt`,
			mime: "text/plain",
			content: Buffer.from(`nota ${i}\n`),
			author: i % 2 ? "dev" : null,
			conversationId: CONV_IDS.ci,
		});
}

test.describe("the Biblioteca", () => {
	test("from the rail; 120 files in 3 pages with «Cargar más», appended below", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		many(backend, 120);
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator(".rail-library-row").click();
		await expect(page).toHaveURL(new RegExp(`${LIB}$`));
		await expect(page.locator("#ps-library-title")).toHaveText("Biblioteca");
		await expect(rows(page)).toHaveCount(50);
		const first = rows(page).first();
		await expect(first.locator(".sl-open")).toHaveAccessibleName("Abrir nota-120.txt");
		if (app.mobile)
			await expect(first.locator(".sl-line2")).toHaveText([
				"TXT · 9 B · 31 oct",
				"Vos en «Optimización de CI»",
			]);
		else {
			await expect(first.locator(".sl-kind")).toHaveText("TXT · 9 B");
			await expect(first.locator(".sl-who")).toHaveText("Vos · Optimización de CI");
		}
		const body = page.locator(".sl-body");
		const more = page.getByRole("button", { name: "Cargar más" });
		await more.scrollIntoViewIfNeeded();
		const top = await body.evaluate((el) => el.scrollTop);
		await more.click();
		await expect(rows(page)).toHaveCount(100);
		expect(await body.evaluate((el) => el.scrollTop)).toBe(top);
		await page.getByRole("button", { name: "Cargar más" }).click();
		await expect(rows(page)).toHaveCount(120);
		await expect(page.getByRole("button", { name: "Cargar más" })).toBeHidden();
		await expect(rows(page).last().locator(".sl-name")).toHaveText("nota-001.txt");
	});

	test("a row opens its file; ⋯ goes to the message", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Abrir informe.md" }).click();
		await expect(page.locator(".shared-text .st-body h1")).toHaveText("Informe");
		await page.keyboard.press("Escape");
		await page.getByRole("button", { name: "Ver imagen: paso-5.png" }).click();
		await expect(page.locator(".shared-viewer .sv-img")).toBeVisible();
		await page.keyboard.press("Escape");
		// A person's file with no message yet: «Abrir tema».
		await page.getByRole("button", { name: "Acciones de login-ok.png" }).click();
		await expect(page.getByRole("menuitem", { name: "Abrir tema" })).toBeVisible();
		await page.keyboard.press("Escape");
		const row = backend.sharedFiles.find((f) => f.name === "informe.md")!;
		row.messageId = backend.acpMessages.at(-1)!.id;
		await page.reload();
		await page.getByRole("button", { name: "Acciones de informe.md" }).click();
		await page.getByRole("menuitem", { name: "Ir al mensaje" }).click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
	});

	test("delete: no confirmation, the row leaves, «Deshacer» in the toast, the focus to the next; the thread says it is gone until restored", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", LIB);
		await page.getByRole("button", { name: "Acciones de datos.json" }).click();
		await page.getByRole("menuitem", { name: "Eliminar" }).click();
		await expect(page.getByRole("alertdialog")).toHaveCount(0);
		await expect(page.locator(".sl-row", { hasText: "datos.json" })).toHaveCount(0);
		await expect(app.toast("datos.json eliminado")).toBeVisible();
		await expect(page.getByRole("button", { name: "Abrir informe.md" })).toBeFocused();
		expect(backend.sharedDeletes).toEqual([5]);
		// «Deshacer» brings it back (one request), and the list is read again.
		await page
			.locator(".toast-item", { hasText: "datos.json eliminado" })
			.getByRole("button", { name: "Deshacer" })
			.click();
		await expect(page.locator(".sl-row", { hasText: "datos.json" })).toHaveCount(1);
		expect(backend.sharedRestores).toEqual([5]);
		// An image deleted: its frame in the topic says so; restored, it shows again.
		await page.getByRole("button", { name: "Acciones de login-error.png" }).click();
		await page.getByRole("menuitem", { name: "Eliminar" }).click();
		await expect(app.toast("login-error.png eliminado")).toBeVisible();
		const topic = `#/projects/${WEB}/c/${CONV_IDS.backend}`;
		await page.evaluate((h) => {
			window.location.hash = h;
		}, topic);
		const frame = page
			.locator(".acp-chat-thread article", { hasText: "Reproduje" })
			.locator(".md-media");
		await expect(frame).toHaveAttribute("data-state", "gone");
		await expect(frame).toContainText("Pantalla de login con el error ya no está disponible");
		await page.evaluate((h) => {
			window.location.hash = h;
		}, `${LIB}/deleted`);
		await page.getByRole("button", { name: "Restaurar login-error.png" }).click();
		await expect(app.toast("login-error.png restaurado")).toBeVisible();
		// The topic read again (a reload) shows it again.
		await page.goto(`/${topic}`);
		await page.reload();
		await frame.scrollIntoViewIfNeeded();
		await expect(frame).toHaveAttribute("data-state", "ok");
	});

	test("from «Ajustes del proyecto»", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", `#/projects/${WEB}/settings`);
		await page.getByRole("link", { name: "Abrir la Biblioteca" }).click();
		await expect(page).toHaveURL(new RegExp(`${LIB}$`));
		await expect(page.locator("#ps-library-title")).toHaveText("Biblioteca");
		await expect(rows(page)).toHaveCount(11);
	});

	test("empty, and a failed read with Reintentar", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.libraryFailure = 500;
		await app.login("alice", LIB);
		await expect(page.locator(".sl-state")).toContainText("No se pudo cargar la biblioteca.");
		backend.libraryFailure = 0;
		await page.locator(".sl-state").getByRole("button", { name: "Reintentar" }).click();
		await expect(page.locator(".sl-state")).toContainText("Todavía no hay archivos.");
	});

	test("the Biblioteca sends nothing to a terminal", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const before = sock.sent.length;
		await page.evaluate((h) => {
			window.location.hash = h;
		}, LIB);
		await expect(rows(page).first()).toBeVisible();
		await page.getByRole("button", { name: "Ver imagen: paso-5.png" }).click();
		await page.keyboard.press("Escape");
		await page.goBack();
		await page.waitForTimeout(400);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - before, "no frame of any kind (no resize)").toBe(0);
	});
});
