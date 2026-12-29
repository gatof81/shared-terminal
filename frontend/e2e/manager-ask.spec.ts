// «Preguntarle a Ada sobre esto» (8B.1-b §4, task #1626): in the ⋯ of a task,
// a topic and a PR of a project the Manager may read, it opens the Manager's
// draft with the question written and unsent; nothing is created until it is
// sent. Absent — not disabled — where the Manager reads nothing of the project.
// Detail: docs/design/etapa-8/8b1/ux-8b1b-detalle.md §8.

import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const BOARD = `#/projects/${WEB}/tasks`;
const BOX = ".ps-topic textarea";
const ASK = "Preguntarle a Ada sobre esto";
const TASK_Q = "¿Qué pasa con #22 «Pantalla de login y estados de error»?";
const TOPIC_Q = "¿Qué pasa con el tema «Rediseño de UI/UX» de Plataforma web?";
const PR_Q = "¿Cómo viene el PR #812 de Plataforma web?";

function setUp(backend: MockBackend, projects: string[]): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableTaskDetails();
	backend.enableManager({ projects, displayName: "Ada" });
}

/** The creations the page asked for (POST /api/acp/conversations). */
function creations(page: Page): Request[] {
	const seen: Request[] = [];
	page.on("request", (r) => {
		if (r.method() === "POST" && /\/api\/acp\/conversations$/.test(r.url())) seen.push(r);
	});
	return seen;
}

const titles = (page: Page) => page.locator(".action-menu .actions-menu-item-title");
const taskKebab = (page: Page) => page.locator('.tb-card[data-task="22"] .tb-kebab');
const topicKebab = (page: Page) =>
	page.locator(".rail-body").getByRole("button", { name: "Más acciones de «Rediseño de UI/UX»" });
const prKebab = (page: Page) =>
	page.locator(".tb-detail").getByRole("button", { name: "Más acciones de PR #812" });

async function expectDraft(page: Page, text: string): Promise<void> {
	await expect(page).toHaveURL(/#\/manager\/new$/);
	await expect(page.locator(BOX)).toHaveValue(text);
	await expect(page.locator(BOX)).toBeFocused();
}

test.describe("Manager · Preguntarle sobre esto", () => {
	test("a project it reads: task, topic and PR open the draft written, unsent", async ({
		app,
		backend,
		page,
	}) => {
		setUp(backend, [WEB]);
		const asked = creations(page);
		await app.login("alice", BOARD);
		// The task's ⋯: last, under its hint; the text never goes in the address.
		await taskKebab(page).click();
		await expect(titles(page).last()).toHaveText(ASK);
		await expect(page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) })).toContainText(
			"Escribe la pregunta en una conversación nueva con Ada; no se envía sola.",
		);
		await page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
		await expectDraft(page, TASK_Q);
		expect(decodeURIComponent(page.url())).not.toContain("Pantalla de login");
		// Back: to the board it was asked from; nothing was created.
		await page.goBack();
		await expect(page).toHaveURL(new RegExp(`${BOARD}$`));
		expect(asked).toHaveLength(0);

		// The PR row of a task's detail: a ⋯ after «GitHub ↗» with that one item.
		await page.goto(`/${BOARD}/22`);
		await prKebab(page).click();
		await expect(titles(page)).toHaveText([ASK]);
		await page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
		// The draft held the task's question: kept, the PR's offered over the field.
		await expect(page).toHaveURL(/#\/manager\/new$/);
		await page
			.locator(".ps-topic .acp-composer-note")
			.getByRole("button", { name: "Reemplazar por el texto nuevo" })
			.click();
		await expect(page.locator(BOX)).toHaveValue(PR_Q);
		expect(asked).toHaveLength(0);
	});

	test("a topic's ⋯: after «Silenciar», before «Archivar…»", async ({ app, backend, page }) => {
		setUp(backend, [WEB]);
		await app.login("alice", `#/projects/${WEB}`);
		await topicKebab(page).click();
		// «Marcar como leída» leads only while it has news (a wide screen opens it, and reads it).
		await expect(titles(page).filter({ hasText: ASK })).toBeVisible();
		expect((await titles(page).allTextContents()).slice(-4)).toEqual([
			"Silenciar",
			ASK,
			"Archivar…",
			"Eliminar…",
		]);
		await page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
		await expectDraft(page, TOPIC_Q);
	});

	test("the draft has text already: kept, «Reemplazar por el texto nuevo» offered", async ({
		app,
		backend,
		page,
	}) => {
		setUp(backend, [WEB]);
		await app.login("alice", BOARD);
		await taskKebab(page).click();
		await page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
		await expectDraft(page, TASK_Q);
		await page.locator(BOX).fill("Lo que estaba escribiendo");
		await page.goto(`/#/projects/${WEB}`);
		await topicKebab(page).click();
		await page.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
		await expect(page).toHaveURL(/#\/manager\/new$/);
		await expect(page.locator(BOX)).toHaveValue("Lo que estaba escribiendo");
		const note = page.locator(".ps-topic .acp-composer-note");
		await expect(note).toContainText("Tenías un borrador sin enviar.");
		await note.getByRole("button", { name: "Reemplazar por el texto nuevo" }).click();
		await expect(page.locator(BOX)).toHaveValue(TOPIC_Q);
	});

	test("a project it does not read: no item, and the PR row has no ⋯", async ({
		app,
		backend,
		page,
	}) => {
		setUp(backend, []);
		await app.login("alice", BOARD);
		await taskKebab(page).click();
		await expect(titles(page).first()).toBeVisible();
		await expect(titles(page).filter({ hasText: "Preguntarle" })).toHaveCount(0);
		await app.escape();
		await page.goto(`/${BOARD}/22`);
		await expect(page.locator(".tb-detail .tb-link-row", { hasText: "PR #812" })).toBeVisible();
		await expect(prKebab(page)).toHaveCount(0);
		await page.goto(`/#/projects/${WEB}`);
		await topicKebab(page).click();
		await expect(titles(page).first()).toBeVisible();
		await expect(titles(page).filter({ hasText: "Preguntarle" })).toHaveCount(0);
	});
});
