// Shared files in a topic (#894 R-C): what an agent shares and what the
// person attached, drawn from the `shared:<id>` references of the messages —
// frames of fixed height, a strip, cards, the image and text viewers — and
// that none of it touches a terminal. Seed: MockBackend.enableShared().

import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, solidPng } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const TOPIC = `#/projects/${WEB}/c/${CONV_IDS.backend}`;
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
		// Download: the original name. The button is the thread's last row:
		// reaching it hides «Ir al final» a frame after the scroll, so the
		// click waits for the thread to settle there (#1328).
		const zip = a.getByRole("button", { name: "Descargar export.zip" });
		await zip.scrollIntoViewIfNeeded();
		await expect(page.locator(".chat-end")).toBeHidden();
		const dl = page.waitForEvent("download");
		await zip.click();
		expect((await dl).suggestedFilename()).toBe("export.zip");
	});

	test("a link whose text names no type: the real name, and «Abrir» by the real type (#463, #598)", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const add = (name: string, mime: string, content: Buffer) =>
			backend.addShared({ name, mime, content, author: "dev", conversationId: CONV_IDS.backend });
		const md = add(
			"informe-final.md",
			"text/markdown",
			Buffer.from("# Informe final\n\nTodo **verde**.\n"),
		);
		const txt = add("request.txt", "text/plain", Buffer.from("pedido R33\n"));
		const png = add("login.png", "image/png", solidPng(48, 32, [200, 60, 60]));
		const zip = add("export.zip", "application/zip", Buffer.from("PK\u0005\u0006"));
		backend.addAcpMessage({
			to_id: "dev",
			body: "@dev el informe",
			state: "done",
			result_text:
				`Listo: [informe final](shared:${md.id}), [request.txt R33 (R-5A)](shared:${txt.id}), ` +
				`[captura del login](shared:${png.id}) y [el export](shared:${zip.id}).`,
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
			client_id: "shared-no-ext",
			finished_at: new Date().toISOString(),
		});
		await app.login("alice");
		await openTopic(page);
		const item = page.locator(`${THREAD} article`, { hasText: "Listo:" });
		let downloads = 0;
		page.on("download", () => downloads++);
		const cards = item.locator(".shared-card");
		// The record is read when the card comes near the screen.
		await cards.last().scrollIntoViewIfNeeded();
		// Each card says the file's real name and type, the agent's text below.
		await expect(cards.locator(".shared-card-type")).toHaveText(["MD", "TXT", "PNG", "ZIP"]);
		await expect(cards.locator(".shared-card-name")).toHaveText([
			"informe-final.md",
			"request.txt",
			"login.png",
			"export.zip",
		]);
		await expect(cards.nth(2).locator(".shared-card-sub")).toHaveText(/ · captura del login$/);
		// A ZIP: only «Descargar».
		await expect(cards.nth(3).getByRole("button")).toHaveText(["Descargar"]);
		// The PNG: «Abrir» shows it in the viewer, nothing is downloaded.
		const openPng = cards.nth(2).getByRole("button", { name: "Abrir login.png" });
		await openPng.click();
		const viewer = page.locator(".shared-viewer .modal-card");
		await expect(viewer.locator(".sv-caption")).toHaveText("login.png");
		await expect(viewer.locator(".sv-img")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(viewer).toBeHidden();
		await expect(openPng).toBeFocused();
		// Markdown: the text viewer, rendered.
		const text = page.locator(".shared-text .modal-card");
		await cards.nth(0).getByRole("button", { name: "Abrir informe-final.md" }).click();
		await expect(text.locator(".st-title")).toHaveText("informe-final.md");
		await expect(text.locator(".st-body h1")).toHaveText("Informe final");
		await expect(text.locator(".st-body strong")).toHaveText("verde");
		await page.keyboard.press("Escape");
		await cards.nth(1).getByRole("button", { name: "Abrir request.txt" }).click();
		await expect(text.locator(".st-pre")).toHaveText("pedido R33\n");
		expect(downloads).toBe(0);
		// Each record read once, whatever re-rendered meanwhile.
		for (const f of [md, txt, png, zip])
			expect(backend.sharedMetaReads.filter((id) => id === f.id)).toHaveLength(1);
		expect(backend.sharedReads.filter((id) => id === png.id)).toHaveLength(1);
	});

	test("a card that reads its record never changes height, whatever the names' length (#598)", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const add = (name: string, mime: string) =>
			backend.addShared({
				name,
				mime,
				content: Buffer.from("x"),
				author: "dev",
				conversationId: CONV_IDS.backend,
			});
		const longName = add("Screenshot_2026-12-15_at_22.31.04_login_error_retry.png", "image/png");
		const short = add("a.md", "text/markdown");
		const longText = add("b.zip", "application/zip");
		const broken = add("c.txt", "text/plain");
		// A failed record keeps the drawing from before it: the text as written.
		const brokenLong = add("d.txt", "text/plain");
		backend.sharedFailures.set(broken.id, 500);
		backend.sharedFailures.set(brokenLong.id, 500);
		backend.addAcpMessage({
			to_id: "dev",
			body: "@dev largos",
			state: "done",
			result_text:
				`Largos:\n\n- [captura](shared:${longName.id})\n- [notas](shared:${short.id})\n` +
				`- [captura del error al guardar la plantilla con adjuntos y la sesión vencida](shared:${longText.id})\n` +
				`- [el roto](shared:${broken.id})\n` +
				`- [registro del servidor durante la prueba de carga nocturna](shared:${brokenLong.id})`,
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
			client_id: "shared-long",
			finished_at: new Date().toISOString(),
		});
		// The narrowest phone: two lines of name must still hold the cut name.
		if (app.mobile) await page.setViewportSize({ width: 320, height: 800 });
		await app.login("alice");
		await openTopic(page);
		const cards = page.locator(`${THREAD} article`, { hasText: "Largos:" }).locator(".shared-card");
		await cards.last().scrollIntoViewIfNeeded();
		await expect(cards.locator(".shared-card-type")).toHaveText([
			"PNG",
			"MD",
			"ZIP",
			"ARCHIVO",
			"ARCHIVO",
		]);
		// The failed record: «Abrir» (it reads the content), the text as written.
		await expect(cards.nth(3).getByRole("button", { name: "Abrir el roto" })).toBeVisible();
		// Cut in the middle, the whole name in the buttons' labels.
		await expect(cards.nth(0).locator(".shared-card-name")).toHaveText(
			/^Screenshot_2026.*….*_retry\.png$/,
		);
		await expect(
			cards.nth(0).getByRole("button", { name: `Abrir ${longName.name}` }),
		).toBeVisible();
		const heights = new Set<number>();
		await expect(cards.nth(4).getByRole("button", { name: /^Abrir registro/ })).toBeVisible();
		for (let i = 0; i < 5; i++) heights.add(Math.round((await cards.nth(i).boundingBox())!.height));
		expect([...heights]).toHaveLength(1);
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
			project_id: PROJECT_IDS.web,
			conversation_id: CONV_IDS.backend,
			client_id: "shared-long",
			finished_at: new Date().toISOString(),
		});
		await app.login("alice");
		await openTopic(page);
		const item = page.locator(`${THREAD} article`, { hasText: "Listo:" });
		const cards = item.locator("li .shared-card");
		await expect(cards.locator(".shared-card-type")).toHaveText(["ARCHIVO", "TXT"]);
		// A text that names no type is cut in the middle (its card reads the record
		// and keeps its height, #598); the whole of it in the title.
		await expect(cards.locator(".shared-card-name")).toHaveText([/^request\.txt R33 .*…/, long]);
		await expect(cards.first().locator(".shared-card-name")).toHaveAttribute("title", sentence);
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

	test("«Ir al final» showing or hiding moves nothing under the pointer (#1328)", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice");
		await openTopic(page);
		const thread = page.locator(THREAD);
		const end = page.locator(".chat-end");
		// Opened above the end: the pill is up.
		await expect(end).toBeVisible();
		// Scrolls the thread to its end or its top and says where `row` is in
		// that same task: before the scroll's event, i.e. before the pill hides
		// or shows (a second round trip would read it after).
		const scrollAndMeasure = (row: Locator, to: "end" | "top") =>
			row.evaluate((r, where) => {
				const t = r.closest<HTMLElement>(".acp-chat-thread")!;
				t.scrollTop = where === "end" ? t.scrollHeight : 0;
				return r.getBoundingClientRect().y;
			}, to);
		const y = (row: Locator) => row.evaluate((r) => r.getBoundingClientRect().y);
		// Reached the end: the pill hides on the scroll's event, a frame later.
		const zip = answer(page).getByRole("button", { name: "Descargar export.zip" });
		const reached = await scrollAndMeasure(zip, "end");
		await expect(end).toBeHidden();
		expect(await y(zip)).toBe(reached);
		// Up again, far: the pill shows, and what is in view stays put.
		const first = thread.locator(":scope > article").first();
		const up = await scrollAndMeasure(first, "top");
		await expect(end).toBeVisible();
		expect(await y(first)).toBe(up);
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
