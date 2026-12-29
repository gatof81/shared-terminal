// The Manager's conversation without a title first (8B.1-b §3, task #1625):
// «+» opens a draft that creates nothing; its first send creates ONE
// conversation, titled from the text, and sends to it; a retry — of the
// creation or of the send — never makes a second one. A project's topics keep
// asking for a title. Detail: docs/design/etapa-8/8b1/ux-8b1b-detalle.md §7.

import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { MANAGER_IDS, type MockBackend } from "./mockBackend.js";

const SHOTS = process.env.ACP_SHOTS;
const BOX = ".ps-topic textarea";
const SEND = ".ps-topic .acp-chat-send";

const spaceTopics = (backend: MockBackend) =>
	backend.acpConversations.filter((c) => c.projectId === MANAGER_IDS.space);

/** The Manager's list, then its «+» (the phone's is at the foot of the list). */
async function openDraft(page: Page, mobile: boolean): Promise<void> {
	if (mobile) await page.locator(".rail-foot-new").click();
	else
		await page
			.locator(".rail-body")
			.getByRole("button", { name: "Conversación nueva", exact: true })
			.click();
	await expect(page).toHaveURL(/#\/manager\/new$/);
	await expect(page.locator(".ps-topic-title")).toHaveText("Conversación nueva");
}

/** The creations the page asked for (POST /api/acp/conversations). */
function creations(page: Page): Request[] {
	const seen: Request[] = [];
	page.on("request", (r) => {
		if (r.method() === "POST" && /\/api\/acp\/conversations$/.test(r.url())) seen.push(r);
	});
	return seen;
}

test.describe("Manager · conversación sin título", () => {
	test.beforeEach(({ backend }) => {
		backend.enableManager();
	});

	test("«+» opens a draft; leaving it creates nothing and keeps what was written", async ({
		app,
		backend,
		page,
	}, info) => {
		const asked = creations(page);
		const before = spaceTopics(backend).length;
		await app.login("alice", "#/manager");
		await openDraft(page, app.mobile);
		await expect(page.locator(".ps-topic-sub")).toHaveText("Se crea al enviar el primer mensaje.");
		// Nothing to rename, archive or search yet; no row of its own in the list.
		await expect(page.locator(".ps-topic .pv-menu-btn")).toBeHidden();
		await expect(page.locator(".rail-convs a.rail-conv")).toHaveCount(before);
		// The field has the focus; the first use with its suggestions.
		await expect(page.locator(BOX)).toBeFocused();
		await expect(page.locator(".mgr-first-sugg")).toBeVisible();
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-draft.png` });
		await page.locator(BOX).fill("Algo que todavía no mando");
		// Out of it (Back): nothing was created, on the server or in the list.
		await page.goBack();
		await expect(page).not.toHaveURL(/#\/manager\/new$/);
		expect(asked).toHaveLength(0);
		expect(spaceTopics(backend)).toHaveLength(before);
		// «+» again finds the text where it was left.
		await openDraft(page, app.mobile);
		await expect(page.locator(BOX)).toHaveValue("Algo que todavía no mando");
		expect(asked).toHaveLength(0);
	});

	test("sending creates one conversation, titled from its first line, and sends to it", async ({
		app,
		backend,
		page,
	}) => {
		const before = spaceTopics(backend).length;
		await app.login("alice", "#/manager");
		await openDraft(page, app.mobile);
		await page
			.locator(BOX)
			.fill(
				"Contame qué pasó con el deploy de ayer y por qué tardó tanto en terminar la etapa de pruebas\nGracias",
			);
		await page.locator(SEND).click();
		await expect(page).toHaveURL(/#\/manager\/c\/[^/]+$/);
		const title = "Contame qué pasó con el deploy de ayer y por qué tardó…";
		await expect(page.locator(".ps-topic-title")).toHaveText(title);
		const mine = spaceTopics(backend);
		expect(mine).toHaveLength(before + 1);
		const created = mine.find((c) => c.title === title)!;
		expect(page.url()).toContain(created.id);
		await expect.poll(() => backend.acpMessages.at(-1)?.conversation_id).toBe(created.id);
		expect(backend.acpMessages.at(-1)?.body).toContain("Gracias");
		await expect(page.locator(BOX)).toHaveValue("");
		// The draft was spent: the address replaced it (Back does not return to it).
		await page.goBack();
		await expect(page).not.toHaveURL(/#\/manager\/new$/);
	});

	test("a creation whose answer is lost is retried as the same one: still one conversation", async ({
		app,
		backend,
		page,
	}) => {
		const asked = creations(page);
		const before = spaceTopics(backend).length;
		await app.login("alice", "#/manager");
		await openDraft(page, app.mobile);
		let cut = true;
		await page.route(/\/api\/acp\/conversations$/, async (r) => {
			if (r.request().method() !== "POST" || !cut) return r.fallback();
			cut = false;
			await r.abort("connectionreset");
		});
		await page.locator(BOX).fill("¿Qué quedó trabado en Plataforma web?");
		await page.locator(SEND).click();
		await expect(page.locator(".ps-topic .acp-chat-error")).toHaveText(
			"No se pudo confirmar. Volvé a intentar: no se duplica.",
		);
		await expect(page).toHaveURL(/#\/manager\/new$/);
		await expect(page.locator(BOX)).toHaveValue("¿Qué quedó trabado en Plataforma web?");
		await page.locator(SEND).click();
		await expect(page).toHaveURL(/#\/manager\/c\/[^/]+$/);
		await expect(page.locator(".ps-topic-title")).toHaveText(
			"¿Qué quedó trabado en Plataforma web?",
		);
		expect(spaceTopics(backend)).toHaveLength(before + 1);
		// The retry was the same creation: same client request id, same title.
		expect(asked).toHaveLength(2);
		const [a, b] = asked.map((r) => r.postDataJSON() as { clientRequestId: string; title: string });
		expect(b).toEqual(a);
	});

	test("a send that fails after the creation stays in that conversation; its retry makes no other", async ({
		app,
		backend,
		page,
	}) => {
		const before = spaceTopics(backend).length;
		await app.login("alice", "#/manager");
		await openDraft(page, app.mobile);
		await page.route(/\/api\/acp\/messages$/, (r) =>
			r.request().method() === "POST" ? r.fulfill({ status: 500, body: "{}" }) : r.fallback(),
		);
		await page.locator(BOX).fill("Anotá que los jueves reviso informes");
		await page.locator(SEND).click();
		await expect(page).toHaveURL(/#\/manager\/c\/[^/]+$/);
		await expect(page.locator(".ps-topic .acp-chat-error")).toContainText("No se envió a Manager.");
		await expect(page.locator(BOX)).toHaveValue("Anotá que los jueves reviso informes");
		expect(spaceTopics(backend)).toHaveLength(before + 1);
		await page.unroute(/\/api\/acp\/messages$/);
		await page.locator(SEND).click();
		await expect(page.locator(BOX)).toHaveValue("");
		const created = spaceTopics(backend).find(
			(c) => c.title === "Anotá que los jueves reviso informes",
		)!;
		await expect.poll(() => backend.acpMessages.at(-1)?.conversation_id).toBe(created.id);
		expect(spaceTopics(backend)).toHaveLength(before + 1);
	});

	test("«Corregir…» over a written draft keeps it and offers the new text", async ({
		app,
		page,
	}, info) => {
		await app.login("alice", "#/manager");
		await openDraft(page, app.mobile);
		await page.locator(BOX).fill("Lo que estaba escribiendo");
		// In the same tab (a reload would empty it, as it should).
		await page.evaluate(() => {
			window.location.hash = "#/manager/memory";
		});
		await page
			.getByRole("button", { name: "Corregir «Prefiere listas cortas, primero lo trabado.»" })
			.click();
		await expect(page).toHaveURL(/#\/manager\/new$/);
		await expect(page.locator(BOX)).toHaveValue("Lo que estaba escribiendo");
		const note = page.locator(".ps-topic .acp-composer-note");
		await expect(note).toContainText("Tenías un borrador sin enviar.");
		if (SHOTS)
			await page.screenshot({ path: `${SHOTS}/${info.project.name}-manager-draft-offer.png` });
		await note.getByRole("button", { name: "Reemplazar por el texto nuevo" }).click();
		await expect(page.locator(BOX)).toHaveValue(
			"Corregí en tu memoria: «Prefiere listas cortas, primero lo trabado.» → ",
		);
		await expect(note).not.toContainText("Tenías un borrador sin enviar.");
		// It came written: no suggestions to write over it.
		await expect(page.locator(".mgr-first-sugg")).toHaveCount(0);
	});
});
