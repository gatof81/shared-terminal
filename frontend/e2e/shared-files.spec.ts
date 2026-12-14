// Shared files in a topic (#894 R-C): what an agent shares and what the
// person attached, drawn from the `shared:<id>` references of the messages —
// frames of fixed height, a strip, cards, the image and text viewers — and
// that none of it touches a terminal. Seed: MockBackend.enableShared().

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const TOPIC = `#/projects/${HZ}/c/${CONV_IDS.backend}`;
const THREAD = "#project-view .ps-topic .acp-chat-thread";

function seed(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableShared();
}

async function openTopic(page: Page): Promise<void> {
	await page.goto(`/${TOPIC}`);
	await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
}

const answer = (page: Page) => page.locator(`${THREAD} article`, { hasText: "Reproduje el error" });
const frameH = (mobile: boolean) => (mobile ? 200 : 240);

test.describe("shared files in a topic", () => {
	test("an agent's answer: one frame of fixed height, a strip with +N, a card per file", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		const a = answer(page);
		const frame = a.locator(".md-media");
		await expect(frame).toHaveCount(1);
		await expect(frame).toHaveAttribute("data-state", "ok");
		await expect(
			a.getByRole("button", { name: "Ver imagen: Pantalla de login con el error" }),
		).toBeVisible();
		await expect(a.locator(".md-media-cap")).toHaveText("Pantalla de login con el error");
		expect(Math.round((await frame.boundingBox())!.height)).toBe(frameH(app.mobile));
		// 64×40 at the frame's height: width follows the image's proportion.
		expect(Math.round((await frame.boundingBox())!.width)).toBe(
			Math.round((frameH(app.mobile) * 64) / 40),
		);
		// Five images in a row: four tiles, the 4th says +2.
		const tiles = a.locator(".md-strip .md-tile");
		await expect(tiles).toHaveCount(4);
		await expect(a.locator(".md-tile-more")).toHaveText("+2");
		await expect(tiles.nth(1)).toHaveAccessibleName("Ver imagen 3 de 6: paso-2.png");
		// A card per file; a ZIP has no «Abrir».
		const cards = a.locator(".shared-card");
		await expect(cards.locator(".shared-card-type")).toHaveText([
			"MD",
			"JSON",
			"LOG",
			"PDF",
			"ZIP",
		]);
		await expect(cards.last().getByRole("button")).toHaveText(["Descargar"]);
		await expect(cards.first().getByRole("button", { name: "Abrir informe.md" })).toBeVisible();
		// Each image read once, whatever re-rendered meanwhile.
		const reads = backend.sharedReads;
		expect(new Set(reads).size).toBe(reads.length);
	});

	test("the person's message: text as typed, its files; a deleted one says so", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		const post = page.locator(`${THREAD} .acp-post`).last();
		await expect(post.locator(".acp-msg-text")).toHaveText("@dev probá con estas capturas");
		const tiles = post.locator(".md-tile");
		await expect(tiles).toHaveCount(2);
		await expect(tiles.nth(1)).toHaveAttribute("data-state", "gone");
		await expect(tiles.nth(1)).toHaveAccessibleName("viejo.png ya no está disponible");
		await expect(tiles.nth(0)).toHaveAttribute("data-state", "ok");
	});

	test("the image viewer: the message's images, ← →, download, zoom, and focus back", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		const open = answer(page).getByRole("button", { name: /^Ver imagen: Pantalla/ });
		await open.click();
		const viewer = page.locator(".shared-viewer .modal-card");
		await expect(viewer).toBeVisible();
		await expect(viewer.locator(".sv-caption")).toHaveText("Pantalla de login con el error");
		await expect(viewer.locator(".sv-count")).toHaveText("1 de 6");
		await page.keyboard.press("ArrowRight");
		await expect(viewer.locator(".sv-count")).toHaveText("2 de 6");
		await expect(viewer.locator(".sv-caption")).toHaveText("login-error.png");
		await viewer.getByRole("button", { name: "Imagen siguiente" }).click();
		await expect(viewer.locator(".sv-caption")).toHaveText("paso-2.png");
		await expect(viewer.locator(".sv-img")).toBeVisible();
		await viewer.getByRole("button", { name: "Ampliar" }).click();
		await expect(viewer.getByRole("button", { name: "Ajustar" })).toBeVisible();
		const dl = page.waitForEvent("download");
		await viewer.getByRole("button", { name: "Descargar" }).click();
		expect((await dl).suggestedFilename()).toBe("paso-2.png");
		await page.keyboard.press("Escape");
		await expect(viewer).toBeHidden();
		await expect(open).toBeFocused();
	});

	test("the text viewer: Markdown rendered, JSON highlighted, a log in mono", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		const a = answer(page);
		const text = page.locator(".shared-text .modal-card");
		await a.getByRole("button", { name: "Abrir informe.md" }).click();
		await expect(text.locator(".st-title")).toHaveText("informe.md");
		await expect(text.locator(".st-body h1")).toHaveText("Informe");
		await expect(text.locator(".st-body strong")).toHaveText("401");
		await page.keyboard.press("Escape");
		await a.getByRole("button", { name: "Abrir datos.json" }).click();
		await expect(text.locator(".st-pre")).toContainText('"code": 401');
		expect(await text.locator(".st-pre span").count()).toBeGreaterThan(0);
		await page.keyboard.press("Escape");
		await a.getByRole("button", { name: "Abrir server.log" }).click();
		await expect(text.locator(".st-pre")).toHaveText("10:00 start\n10:01 GET /login 401\n");
		await expect(text.locator(".st-pre")).toHaveCSS("white-space", "pre-wrap");
		await page.keyboard.press("Escape");
		await expect(text).toBeHidden();
		// Download: the original name.
		const dl = page.waitForEvent("download");
		await a.getByRole("button", { name: "Descargar export.zip" }).click();
		expect((await dl).suggestedFilename()).toBe("export.zip");
	});

	test("«Abrir» of a link whose text names no type: the text viewer, not a download (#463)", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const file = (name: string, mime: string, text: string) =>
			backend.addShared({
				name,
				mime,
				content: Buffer.from(text),
				author: "dev",
				conversationId: CONV_IDS.backend,
			});
		const md = file("informe-final.md", "text/markdown", "# Informe final\n\nTodo **verde**.\n");
		const txt = file("request.txt", "text/plain", "pedido R33\n");
		backend.addAcpMessage({
			to_id: "dev",
			body: "@dev el informe",
			state: "done",
			result_text: `Listo: [informe final](shared:${md.id}) y [request.txt R33 (R-5A)](shared:${txt.id}).`,
			project_id: PROJECT_IDS.hz,
			conversation_id: CONV_IDS.backend,
			client_id: "shared-no-ext",
			finished_at: new Date().toISOString(),
		});
		await app.login("alice");
		await openTopic(page);
		const item = page.locator(`${THREAD} article`, { hasText: "Listo:" });
		let downloads = 0;
		page.on("download", () => downloads++);
		const text = page.locator(".shared-text .modal-card");
		const open = item.getByRole("button", { name: "Abrir informe final" });
		await open.click();
		await expect(text.locator(".st-title")).toHaveText("informe final");
		await expect(text.locator(".st-body h1")).toHaveText("Informe final");
		await expect(text.locator(".st-body strong")).toHaveText("verde");
		// One read: the one that told its type is the one shown.
		expect(backend.sharedReads.filter((id) => id === md.id)).toHaveLength(1);
		await page.keyboard.press("Escape");
		await expect(text).toBeHidden();
		await expect(open).toBeFocused();
		await item.getByRole("button", { name: "Abrir request.txt R33 (R-5A)" }).click();
		await expect(text.locator(".st-pre")).toHaveText("pedido R33\n");
		expect(downloads).toBe(0);
	});

	test("a failed read: «No se pudo cargar» and Reintentar, in the same frame", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.sharedFailures.set(1, 500);
		await app.login("alice");
		await openTopic(page);
		const frame = answer(page).locator(".md-media");
		await expect(frame).toHaveAttribute("data-state", "error");
		await expect(frame).toContainText("No se pudo cargar Pantalla de login con el error");
		expect(Math.round((await frame.boundingBox())!.height)).toBe(frameH(app.mobile));
		backend.sharedFailures.delete(1);
		await frame.getByRole("button", { name: "Reintentar" }).click();
		await expect(frame).toHaveAttribute("data-state", "ok");
	});

	test("a long name never widens the thread: a card in a list item and in a person's group (#225)", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		// The owner's case: a link text with a dot that is not an extension.
		const sentence = "request.txt R33 (R-5A) 20261207T210505Z-767fc034e9fd";
		const long = "informe-de-la-etapa-5-sin-espacios-20261207T210505Z-767fc034e9fd-v43.txt";
		const file = (name: string) =>
			backend.addShared({
				name,
				mime: "text/plain",
				content: Buffer.from("x"),
				author: "dev",
				conversationId: CONV_IDS.backend,
			});
		const a = file(sentence);
		const b = file(long);
		backend.addAcpMessage({
			to_id: "dev",
			body: `@dev el pedido\n\n[${long}](shared:${b.id})`,
			state: "done",
			result_text: `Listo:\n\n- [${sentence}](shared:${a.id})\n- [${long}](shared:${b.id})`,
			project_id: PROJECT_IDS.hz,
			conversation_id: CONV_IDS.backend,
			client_id: "shared-long",
			finished_at: new Date().toISOString(),
		});
		await app.login("alice");
		await openTopic(page);
		const item = page.locator(`${THREAD} article`, { hasText: "Listo:" });
		const cards = item.locator("li .shared-card");
		await expect(cards.locator(".shared-card-type")).toHaveText(["ARCHIVO", "TXT"]);
		await expect(cards.locator(".shared-card-name")).toHaveText([sentence, long]);
		const post = page.locator(`${THREAD} .acp-post`, { hasText: "el pedido" });
		const all = [cards.nth(0), cards.nth(1), post.locator(".md-media-group .shared-card")];
		for (const w of app.mobile ? [320, 390] : [1280]) {
			await page.setViewportSize({ width: w, height: 800 });
			const t = page.locator(THREAD);
			await expect
				.poll(() => t.evaluate((e) => e.scrollWidth - e.clientWidth), { message: `thread at ${w}` })
				.toBeLessThanOrEqual(0);
			expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
				w,
			);
			for (const card of all) {
				await card.scrollIntoViewIfNeeded();
				const [box, type, name] = await Promise.all([
					card.boundingBox(),
					card.locator(".shared-card-type").boundingBox(),
					card.locator(".shared-card-name").boundingBox(),
				]);
				// The chip stays a chip (5rem); the name gets the rest of the card's width.
				expect(type!.width).toBeLessThanOrEqual(80.5);
				// Card padding 0.75rem + 1px border: the name fills the column up to it.
				const end = box!.x + box!.width - 13;
				expect(name!.x).toBeGreaterThanOrEqual(type!.x + type!.width);
				expect(Math.abs(name!.x + name!.width - end)).toBeLessThanOrEqual(1);
				// The buttons, on their own row, stay inside the card.
				for (const b of await card.getByRole("button").all()) {
					const bb = (await b.boundingBox())!;
					expect(bb.x + bb.width).toBeLessThanOrEqual(box!.x + box!.width + 0.5);
				}
			}
			// One chip width: consecutive cards' names line up.
			const [n0, n1] = await Promise.all(
				[0, 1].map((i) => cards.nth(i).locator(".shared-card-name").boundingBox()),
			);
			expect(Math.abs(n0!.x - n1!.x)).toBeLessThanOrEqual(0.5);
		}
	});

	test("viewers send nothing to a terminal", async ({ app, backend, page }) => {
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
		await expect(page.locator("#ps-topic-title")).toHaveText("Mejoras del backend");
		await answer(page)
			.getByRole("button", { name: /^Ver imagen: Pantalla/ })
			.click();
		await expect(page.locator(".shared-viewer .modal-card")).toBeVisible();
		await page.keyboard.press("Escape");
		await answer(page).getByRole("button", { name: "Abrir informe.md" }).click();
		await expect(page.locator(".shared-text .st-body h1")).toHaveText("Informe");
		await page.keyboard.press("Escape");
		await page.goBack();
		await page.waitForTimeout(400);
		expect(sock.closed).toBe(false);
		expect(sock.sent.length - before, "no frame of any kind (no resize)").toBe(0);
	});
});
