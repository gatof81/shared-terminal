// The system's Back with a dialog open (#333): Pendientes, Buscar and the
// shared-file viewer are steps of the person's history (`history: true` in
// components/dialog.ts). Back — the phone's gesture — closes the dialog and
// leaves the page under it as it was (address, scroll, no resize); closing
// it another way takes its entry with it; navigating from it replaces its
// entry, so Back from the destination lands on the page it was opened over.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const topic = (id: string) => `#/projects/${WEB}/c/${id}`;
const THREAD = "#project-view .ps-topic .acp-chat-thread";
const INBOX = ".acp-inbox-card";
const T0 = Date.parse("2026-11-01T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();

/** «Optimización de CI» long enough to scroll; «Mejoras del backend» with a result not seen. */
function seed(backend: MockBackend): void {
	backend.enableConversations();
	for (let i = 1; i <= 40; i++)
		backend.addAcpMessage({
			to_id: "dev",
			body: `nota ${i}`,
			state: "done",
			result_text: `listo ${i}`,
			project_id: WEB,
			conversation_id: CONV_IDS.ci,
			created_at: at(i * 60),
			finished_at: at(i * 60 + 30),
		});
	backend.addAcpMessage({
		to_id: "dev",
		body: "@dev medí el endpoint de sesiones",
		state: "done",
		result_text: "El endpoint tarda 40 ms en p95.",
		project_id: WEB,
		conversation_id: CONV_IDS.backend,
		finished_at: at(5000),
	});
}

/** The thread's scroll, a little above its end (a place a re-render would lose). */
async function scrollThread(page: Page): Promise<number> {
	const thread = page.locator(THREAD);
	await expect(thread).toContainText("listo 40");
	return thread.evaluate((el: HTMLElement) => {
		const scroller = (function find(n: HTMLElement | null): HTMLElement {
			for (let e = n; e; e = e.parentElement)
				if (e.scrollHeight > e.clientHeight + 1 && getComputedStyle(e).overflowY !== "visible")
					return e;
			return document.scrollingElement as HTMLElement;
		})(el);
		scroller.scrollTop = Math.max(0, scroller.scrollTop - 150);
		(window as unknown as { __scroller: HTMLElement }).__scroller = scroller;
		return scroller.scrollTop;
	});
}

const scrollNow = (page: Page) =>
	page.evaluate(() => (window as unknown as { __scroller: HTMLElement }).__scroller.scrollTop);

/** Logged in with a terminal attached, then the topic over it (the resize invariant's set-up). */
async function onTopicOverTerminal(
	app: {
		login: (u: string) => Promise<void>;
		openSession: (n: string) => Promise<void>;
		expectTerminalReady: () => Promise<void>;
	},
	backend: MockBackend,
	page: Page,
) {
	await app.login("alice");
	await app.openSession("my-project");
	await app.expectTerminalReady();
	await page.waitForTimeout(400);
	const sock = backend.terminalSockets.at(-1)!;
	await page.evaluate((h) => {
		window.location.hash = h;
	}, topic(CONV_IDS.ci));
	return sock;
}

test.describe("Back with a dialog open (#333)", () => {
	test("Pendientes: Back closes it and the page stays — address, scroll, no resize; a second Back navigates", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const sock = await onTopicOverTerminal(app, backend, page);
		const scrolled = await scrollThread(page);
		const url = page.url();
		const frames = sock.sent.length;

		await page.locator("#inbox-btn").click();
		await expect(page.locator(INBOX)).toBeVisible();
		await expect(page).toHaveURL(url);
		await page.goBack();
		await expect(page.locator(INBOX)).toBeHidden();
		await expect(page).toHaveURL(url);
		await expect(page.locator(THREAD)).toBeVisible();
		expect(await scrollNow(page)).toBe(scrolled);
		// Not inert any more: the page answers.
		await expect(page.locator("#app-view")).not.toHaveAttribute("inert");
		await page.waitForTimeout(300);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - frames, "no frame of any kind (no resize)").toBe(0);

		// The next Back is the page's: the topic goes.
		await page.goBack();
		await expect(page).not.toHaveURL(url);
		expect(app.errors).toEqual([]);
	});

	test("× and then Back goes back once, not twice", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice", topic(CONV_IDS.backend));
		await page.evaluate((h) => {
			window.location.hash = h;
		}, topic(CONV_IDS.ci));
		await expect(page.locator(THREAD)).toContainText("listo 40");
		const url = page.url();

		await page.locator("#inbox-btn").click();
		await page
			.locator(INBOX)
			.getByRole("button", { name: /^(Close|Cerrar)/ })
			.first()
			.click();
		await expect(page.locator(INBOX)).toBeHidden();
		// Its entry went with it (the back() over it is the dialog's own).
		await expect.poll(() => page.evaluate(() => history.state?.layer ?? null)).toBeNull();
		await expect(page).toHaveURL(url);
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}$`));
		expect(app.errors).toEqual([]);
	});

	test("navigating from Pendientes takes its place: Back from the topic lands on the origin, not on the dialog", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", `#/projects/${WEB}/tasks`);
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks$`));
		const origin = page.url();

		await page.locator("#inbox-btn").click();
		const panel = page.locator(INBOX);
		await panel.getByRole("tab", { name: /^Actividad/ }).click();
		await panel.getByRole("button", { name: "Abrir «Mejoras del backend»" }).click();
		await expect(panel).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.backend)}`));
		await page.waitForTimeout(100);
		await page.goBack();
		await expect(page).toHaveURL(origin);
		await expect(panel).toBeHidden();
		await expect(page.locator("#app-view")).not.toHaveAttribute("inert");
		expect(app.errors).toEqual([]);
	});

	test("Buscar: Back closes it on the same page", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice", topic(CONV_IDS.ci));
		const scrolled = await scrollThread(page);
		const url = page.url();
		await page.locator("#search-btn").click();
		const search = page.getByRole("dialog", { name: "Buscar" });
		await expect(search).toBeVisible();
		await page.goBack();
		await expect(search).toBeHidden();
		await expect(page).toHaveURL(url);
		expect(await scrollNow(page)).toBe(scrolled);
		expect(app.errors).toEqual([]);
	});

	test("the Biblioteca's viewer: Back closes it and the list stays; then Back leaves the Biblioteca", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", topic(CONV_IDS.ci));
		const lib = `#/projects/${WEB}/shared`;
		await page.evaluate((h) => {
			window.location.hash = h;
		}, lib);
		await page.getByRole("button", { name: "Ver imagen: paso-5.png" }).click();
		const viewer = page.locator(".shared-viewer .sv-img");
		await expect(viewer).toBeVisible();
		await page.goBack();
		await expect(viewer).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`${lib}$`));
		await expect(page.getByRole("button", { name: "Ver imagen: paso-5.png" })).toBeVisible();
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`${topic(CONV_IDS.ci)}$`));
		expect(app.errors).toEqual([]);
	});
});
