// The person's attachments in a topic's composer (#894 R-C): 📎, paste and
// drop; each uploaded at once (X-ST-Upload, the topic's conversationId); the
// design's checks and refusals on the chip; the send waits for uploads and
// takes text + files together (references at the end, `attachments`).

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, solidPng } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const TOPIC = `#/projects/${WEB}/c/${CONV_IDS.backend}`;
const ROOT = "#project-view .ps-topic";
const chips = (page: Page) => page.locator(`${ROOT} .acp-attach-strip .acp-att`);
const field = (page: Page) => page.locator(`${ROOT} .acp-chat-input`);
const send = (page: Page) => page.locator(`${ROOT} .acp-chat-send`);

type F = { name: string; mimeType: string; buffer: Buffer };
const txt = (name: string, text = "hola\n"): F => ({
	name,
	mimeType: "text/plain",
	buffer: Buffer.from(text),
});
const png = (name: string): F => ({
	name,
	mimeType: "image/png",
	buffer: solidPng(8, 8, [10, 120, 200]),
});

function seed(backend: MockBackend): void {
	backend.enableConversations();
	backend.acpConversations.find((c) => c.id === CONV_IDS.backend)!.recipients = { agents: ["dev"] };
}

async function attach(page: Page, files: F[] | string[]): Promise<void> {
	const chooser = page.waitForEvent("filechooser");
	await page.getByRole("button", { name: "Adjuntar archivos" }).click();
	await (await chooser).setFiles(files);
}

test.describe("attachments in the composer", () => {
	test("3 files uploaded at once, one removed (deleted on the server); sent with the text", async ({
		app,
		backend,
		page,
		browserName,
	}) => {
		// The mock reads the upload through page.route, and in WebKit that
		// multipart body arrives without the Blob's bytes (the file lands empty).
		test.skip(browserName === "webkit", "WebKit's route() drops the multipart file bytes");
		seed(backend);
		await app.login("alice", TOPIC);
		await attach(page, [png("login.png"), txt("notas.txt"), txt("otro.md", "# x")]);
		await expect(chips(page)).toHaveCount(3);
		await expect(chips(page).locator(".acp-att-ok")).toHaveCount(3);
		expect(backend.uploads.map((u) => [u.name, u.conversationId, u.header])).toEqual([
			["login.png", CONV_IDS.backend, "1"],
			["notas.txt", CONV_IDS.backend, "1"],
			["otro.md", CONV_IDS.backend, "1"],
		]);
		await page.getByRole("button", { name: "Quitar otro.md" }).click();
		await expect(chips(page)).toHaveCount(2);
		await expect.poll(() => backend.sharedDeletes).toEqual([3]);
		await field(page).fill("Probá con estas");
		await send(page).click();
		await expect(chips(page)).toHaveCount(0);
		await expect
			.poll(() => backend.postedAttachments)
			.toEqual([
				{ ids: [1, 2], body: "Probá con estas\n\n![login.png](shared:1)\n[notas.txt](shared:2)" },
			]);
		// The thread draws them from the references.
		const post = page.locator(`${ROOT} .acp-post`).last();
		await expect(post.locator(".acp-msg-text")).toHaveText("Probá con estas");
		await expect(post.locator(".md-media")).toHaveAttribute("data-state", "ok");
		await expect(post.locator(".shared-card-name")).toHaveText("notas.txt");
	});

	test("only attachments: the message is its references", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice", TOPIC);
		await expect(send(page)).toBeDisabled();
		await attach(page, [txt("solo.txt")]);
		await expect(chips(page).locator(".acp-att-ok")).toHaveCount(1);
		await expect(send(page)).toBeEnabled();
		await send(page).click();
		await expect
			.poll(() => backend.postedAttachments)
			.toEqual([{ ids: [1], body: "[solo.txt](shared:1)" }]);
	});

	test("checks before uploading: a type, 26 MB, a video past 95 MB, more than 10", async ({
		app,
		backend,
		page,
	}, info) => {
		seed(backend);
		// Past Playwright's 50 MB buffer: a sparse file on disk.
		const larga = info.outputPath("larga.webm");
		await fs.mkdir(path.dirname(larga), { recursive: true });
		await fs.writeFile(larga, "");
		await fs.truncate(larga, 101 * 1024 * 1024);
		await app.login("alice", TOPIC);
		await attach(page, [
			{ name: "dump.sql", mimeType: "text/plain", buffer: Buffer.from("x") },
			{ name: "grande.zip", mimeType: "application/zip", buffer: Buffer.alloc(26 * 1024 * 1024) },
		]);
		await attach(page, [larga]);
		await expect(chips(page).nth(0)).toContainText(
			"No se puede adjuntar .sql. Se aceptan imágenes, video (mp4, webm, mov), PDF, Markdown, texto, JSON, CSV y ZIP.",
		);
		await expect(chips(page).nth(1)).toContainText("Pesa 26 MB; el máximo es 25 MB.");
		await expect(chips(page).nth(2)).toContainText("Pesa 101 MB; el máximo para video es 95 MB.");
		expect(backend.uploads).toEqual([]);
		await page.getByRole("button", { name: "Quitar larga.webm" }).click();
		// A video of 30 MB is under its own cap: it uploads.
		await attach(page, [
			{ name: "corta.webm", mimeType: "video/webm", buffer: Buffer.alloc(30 * 1024 * 1024) },
		]);
		// 30 MB through page.route on a loaded CI runner takes longer than the
		// default 7 s (it failed twice in #965's CI, passing locally 21/21).
		await expect
			.poll(() => backend.uploads.map((u) => u.name), { timeout: 30_000 })
			.toEqual(["corta.webm"]);
		await page.getByRole("button", { name: "Quitar corta.webm" }).click();
		// What an iPhone records (#147): a .mov is a video, it uploads.
		await attach(page, [
			{ name: "IMG_0412.mov", mimeType: "video/quicktime", buffer: Buffer.alloc(1024) },
		]);
		await expect
			.poll(() => backend.uploads.map((u) => u.name))
			.toEqual(["corta.webm", "IMG_0412.mov"]);
		await page.getByRole("button", { name: "Quitar IMG_0412.mov" }).click();
		await field(page).fill("@dev hola");
		await expect(send(page)).toBeDisabled();
		await expect(
			page.locator(`${ROOT} .acp-chat-hint, ${ROOT} .acp-to-line`).first(),
		).toContainText("Quitá o reintentá los adjuntos con error.");
		await page.getByRole("button", { name: "Quitar dump.sql" }).click();
		await page.getByRole("button", { name: "Quitar grande.zip" }).click();
		await expect(send(page)).toBeEnabled();
		await attach(
			page,
			Array.from({ length: 12 }, (_, i) => txt(`n${i}.txt`)),
		);
		await expect(app.toast("Hasta 10 adjuntos por mensaje: se agregaron 10 de 12.")).toBeVisible();
		await expect(chips(page)).toHaveCount(10);
	});

	test("the server's refusals: a secret, the quota (→ Biblioteca), 429 and Reintentar", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.uploadRefusals.set("secreto.txt", { status: 422, body: { error: "contains-secret" } });
		backend.uploadRefusals.set("lleno.txt", {
			status: 413,
			body: {
				error: "quota-exceeded",
				usedBytes: 1.98 * 1024 ** 3,
				quotaBytes: 2 * 1024 ** 3,
				bytes: 5,
			},
		});
		backend.uploadRefusals.set("rapido.txt", { status: 429, body: { error: "rate-limited" } });
		await app.login("alice", TOPIC);
		await attach(page, [txt("secreto.txt"), txt("lleno.txt"), txt("rapido.txt")]);
		await expect(chips(page).nth(0)).toContainText(
			"Contiene el valor de un secreto del proyecto. Sacalo del archivo y volvé a adjuntarlo.",
		);
		await expect(chips(page).nth(1)).toContainText(
			"El proyecto se quedó sin espacio (usa 1,98 de 2 GB).",
		);
		await expect(chips(page).nth(2)).toContainText(
			"Demasiadas subidas seguidas; probá en un minuto.",
		);
		backend.uploadRefusals.delete("rapido.txt");
		await chips(page).nth(2).getByRole("button", { name: "Reintentar" }).click();
		await expect(chips(page).nth(2).locator(".acp-att-ok")).toBeVisible();
		await chips(page).nth(1).getByRole("button", { name: "Biblioteca ›" }).click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/shared$`));
	});

	test("the send waits for an upload; a file gone at send time is marked and nothing leaves", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.uploadDelayMs = 800;
		await app.login("alice", TOPIC);
		await field(page).fill("@dev mirá");
		await attach(page, [txt("lento.txt")]);
		await expect(chips(page).getByRole("progressbar")).toBeVisible();
		await expect(send(page)).toBeDisabled();
		await expect(page.locator(`${ROOT}`)).toContainText("Subiendo 1 adjunto…");
		await expect(chips(page).locator(".acp-att-ok")).toBeVisible();
		await expect(send(page)).toBeEnabled();
		backend.sharedFiles[0]!.deleted = true;
		await send(page).click();
		await expect(chips(page)).toContainText("Ya no está disponible");
		await expect(field(page)).toHaveValue("@dev mirá");
		expect(backend.postedAttachments).toEqual([]);
	});

	test("paste an image; text and image: only the text", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice", TOPIC);
		await field(page).focus();
		const paste = (withText: boolean) =>
			field(page).evaluate((input, withText) => {
				const dt = new DataTransfer();
				dt.items.add(
					new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }),
				);
				if (withText) dt.setData("text/plain", "texto");
				input.dispatchEvent(
					new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }),
				);
			}, withText);
		await paste(true);
		await expect(chips(page)).toHaveCount(0);
		await paste(false);
		await expect(chips(page)).toHaveCount(1);
		await expect(chips(page).locator(".acp-att-name")).toHaveAttribute(
			"title",
			/^pegado-\d{4}-\d\d-\d\d-\d{4}\.png$/,
		);
	});

	test("files dragged over the topic: the layer, and dropped ones attach", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "A phone attaches with 📎 only.");
		seed(backend);
		await app.login("alice", TOPIC);
		const dt = await page.evaluateHandle(() => {
			const d = new DataTransfer();
			d.items.add(new File(["x"], "soltado.txt", { type: "text/plain" }));
			return d;
		});
		const thread = page.locator(`${ROOT} .acp-chat-thread`);
		await thread.dispatchEvent("dragenter", { dataTransfer: dt });
		await expect(page.locator(`${ROOT} .acp-drop`)).toBeVisible();
		await expect(page.locator(`${ROOT} .acp-drop`)).toHaveText(
			"Soltá para adjuntar · hasta 10 archivos (25 MB; video, 95 MB)",
		);
		await thread.dispatchEvent("drop", { dataTransfer: dt });
		await expect(page.locator(`${ROOT} .acp-drop`)).toBeHidden();
		await expect(chips(page).locator(".acp-att-ok")).toHaveCount(1);
	});
});
