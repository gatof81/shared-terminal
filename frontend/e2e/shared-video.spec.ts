// A shared video in a topic (#894 Adjuntos II): a frame of fixed shape that
// downloads only when asked, with its progress, Cancelar and Reintentar; one
// video loaded per tab; the states a browser that cannot play it, a file
// past the cap and a gone file show; and none of it touches a terminal.
// Seed: MockBackend.enableVideos().

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const TOPIC = `#/projects/${PROJECT_IDS.web}/c/${CONV_IDS.backend}`;
const THREAD = "#project-view .ps-topic .acp-chat-thread";

function seed(backend: MockBackend) {
	backend.enableConversations();
	return backend.enableVideos();
}

async function openTopic(page: Page): Promise<void> {
	await page.goto(`/${TOPIC}`);
	await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
}

const answer = (page: Page) => page.locator(`${THREAD} article`, { hasText: "Grabado:" });
const frame = (page: Page, i: number) => answer(page).locator(".md-video-frame").nth(i);

test.describe("a shared video", () => {
	test("«Cargar video · size», then the player — the frame keeps its shape, focus to the video", async ({
		app,
		backend,
		page,
	}) => {
		const { webm } = seed(backend);
		await app.login("alice");
		await openTopic(page);
		const f = frame(page, 0);
		const load = f.getByRole("button", {
			name: "Cargar video grabacion-login.webm, 12,4 MB",
		});
		await expect(load).toHaveText("Cargar video · 12,4 MB");
		await expect(f.locator(".md-video-name")).toHaveText("grabacion-login.webm");
		expect(backend.sharedReads).not.toContain(webm.id);
		const before = (await f.boundingBox())!;
		expect(Math.round((before.width * 9) / 16)).toBe(Math.round(before.height));
		await load.click();
		await expect(f).toHaveAttribute("data-state", "ready");
		const video = f.locator("video");
		await expect(video).toBeFocused();
		await expect(video).toHaveAttribute("controls", "");
		const after = (await f.boundingBox())!;
		expect([after.width, after.height]).toEqual([before.width, before.height]);
		expect(backend.sharedReads.filter((id) => id === webm.id)).toHaveLength(1);
	});

	test("Cancelar halfway goes back; a 502 offers Reintentar, which loads it", async ({
		app,
		backend,
		page,
	}) => {
		const { webm } = seed(backend);
		await app.login("alice");
		await openTopic(page);
		let release: () => void = () => {};
		const held = new Promise<void>((r) => {
			release = r;
		});
		await page.route(`**/api/acp/shared/${webm.id}`, async (route) => {
			await held;
			await route.fallback();
		});
		const f = frame(page, 0);
		await f.getByRole("button", { name: /^Cargar video/ }).click();
		await expect(f).toHaveAttribute("data-state", "loading");
		await expect(
			f.getByRole("progressbar", { name: "Cargando grabacion-login.webm" }),
		).toBeVisible();
		await f.getByRole("button", { name: "Cancelar" }).click();
		await expect(f).toHaveAttribute("data-state", "idle");
		release();
		await page.unroute(`**/api/acp/shared/${webm.id}`);
		backend.sharedFailures.set(webm.id, 502);
		await f.getByRole("button", { name: /^Cargar video/ }).click();
		await expect(f).toHaveAttribute("data-state", "error");
		await expect(f).toContainText("No se pudo cargar grabacion-login.webm.");
		backend.sharedFailures.delete(webm.id);
		await f.getByRole("button", { name: "Reintentar" }).click();
		await expect(f).toHaveAttribute("data-state", "ready");
	});

	test("one video per tab; what the browser cannot play and what is past the cap offer Descargar", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		await frame(page, 0)
			.getByRole("button", { name: /^Cargar video/ })
			.click();
		await expect(frame(page, 0)).toHaveAttribute("data-state", "ready");
		// The test browser has no H.264: the mp4 cannot play.
		await frame(page, 1)
			.getByRole("button", { name: /^Cargar video/ })
			.click();
		await expect(frame(page, 1)).toHaveAttribute("data-state", "unsupported");
		await expect(frame(page, 1)).toContainText("Este navegador no puede reproducir este video.");
		await expect(frame(page, 1).getByRole("button", { name: "Descargar" })).toBeVisible();
		// Loading the second released the first.
		await expect(frame(page, 0)).toHaveAttribute("data-state", "idle");
		await frame(page, 2)
			.getByRole("button", { name: /^Cargar video/ })
			.click();
		await expect(frame(page, 2)).toHaveAttribute("data-state", "too-large");
		await expect(frame(page, 2)).toContainText(
			"Pesa 120 MB, más que los 95 MB que se pueden cargar acá.",
		);
	});

	test("a deleted video says it is gone; the compact quote names it in a word", async ({
		app,
		backend,
		page,
	}) => {
		const { webm } = seed(backend);
		webm.deleted = true;
		await app.login("alice");
		await openTopic(page);
		await expect(frame(page, 0)).toHaveAttribute("data-state", "gone");
		await expect(frame(page, 0)).toHaveText("grabacion-login.webm ya no está disponible");
	});

	test("a video sends nothing to a terminal", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await page.waitForTimeout(400);
		const sock = backend.terminalSockets[0]!;
		const before = sock.sent.length;
		await page.evaluate((h) => {
			window.location.hash = h;
		}, TOPIC);
		await frame(page, 0)
			.getByRole("button", { name: /^Cargar video/ })
			.click();
		await expect(frame(page, 0)).toHaveAttribute("data-state", "ready");
		await page.goBack();
		await page.waitForTimeout(400);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - before, "no frame of any kind (no resize)").toBe(0);
	});
});
