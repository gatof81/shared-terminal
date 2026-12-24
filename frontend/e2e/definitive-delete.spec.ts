// Definitive deletion (#13): an ARCHIVED topic from its ⋯ in «Conversaciones
// archivadas», and an Archive chat with «Vaciar…» — never one tap: the
// person types the topic's title, the project's name or the @agent. What is
// still in course stays (the server refuses a topic in use with its reasons).

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const rail = (page: Page) => page.locator(".rail-body");
const archivedRow = (page: Page, title: string) =>
	rail(page)
		.locator("li")
		.filter({ has: page.locator(".rail-conv.is-archived", { hasText: title }) });
const dialog = (page: Page) => page.locator(".dialog-card");

test.describe("definitive deletion", () => {
	test.beforeEach(({ backend }) => {
		backend.enableConversations();
		backend.enableArchive();
	});

	test("an archived topic: ⋯ → «Eliminar definitivamente…», confirmed by typing its title", async ({
		app,
		backend,
		page,
	}) => {
		const c = backend.acpConversations.find((x) => x.id === CONV_IDS.backend)!;
		c.archivedAt = "2026-10-31T11:00:00Z";
		await app.login("alice", `#/projects/${WEB}`);
		await rail(page)
			.getByRole("button", { name: /^Desplegar Archivo/ })
			.click();
		await rail(page).getByRole("button", { name: "Conversaciones archivadas" }).click();
		const row = archivedRow(page, "Mejoras del backend");
		await row.getByRole("button", { name: "Más acciones de «Mejoras del backend»" }).click();
		await page.getByRole("menuitem", { name: "Eliminar definitivamente…" }).click();
		await expect(dialog(page)).toContainText("Eliminar el tema definitivamente");
		await expect(dialog(page)).toContainText("No se puede deshacer desde la app.");
		await expect(dialog(page)).toContainText("salen de Pendientes");
		const confirm = dialog(page).locator(".modal-danger-action");
		await expect(confirm).toBeDisabled();
		const field = dialog(page).locator(".dialog-require input");
		await field.fill("Mejoras");
		await expect(confirm).toBeDisabled();
		await field.fill("Mejoras del backend");
		await confirm.click();
		await expect(row).toHaveCount(0);
		await expect(page.locator("#toast")).toContainText("Se eliminó «Mejoras del backend».");
		// No archived row left: the focus goes to the list's toggle.
		await expect(
			rail(page).getByRole("button", { name: "Ocultar conversaciones archivadas" }),
		).toBeFocused();
		expect(backend.acpConversations.some((x) => x.id === CONV_IDS.backend)).toBe(false);
		expect(backend.requests.filter((r) => r.method === "DELETE").map((r) => r.path)).toEqual([
			`/acp/conversations/${CONV_IDS.backend}`,
		]);
		expect(app.errors).toEqual([]);
	});

	test("a topic still in use is not deleted: the reasons are said", async ({
		app,
		backend,
		page,
	}) => {
		const c = backend.acpConversations.find((x) => x.id === CONV_IDS.ci)!;
		c.archivedAt = "2026-10-31T11:00:00Z";
		backend.convInUse = ["question-open", "work-open", "task-open"];
		await app.login("alice", `#/projects/${WEB}`);
		await rail(page)
			.getByRole("button", { name: /^Desplegar Archivo/ })
			.click();
		await rail(page).getByRole("button", { name: "Conversaciones archivadas" }).click();
		await archivedRow(page, "Optimización de CI")
			.getByRole("button", { name: "Más acciones de «Optimización de CI»" })
			.click();
		await page.getByRole("menuitem", { name: "Eliminar definitivamente…" }).click();
		await dialog(page).locator(".dialog-require input").fill("Optimización de CI");
		await dialog(page).locator(".modal-danger-action").click();
		// The reasons stay on screen, in a dialog.
		await expect(dialog(page)).toContainText("Todavía no se puede eliminar");
		await expect(dialog(page).locator(".modal-hint")).toHaveText([
			"«Optimización de CI» tiene cosas en curso:",
			"Cuando terminen, volvé a intentarlo.",
		]);
		// One line per reason, each with where to act on it (#893 R-B, the 409 of archive's shape).
		const lines = dialog(page).locator(".dialog-line");
		await expect(lines.locator(".dialog-line-text")).toHaveText([
			"· tiene mensajes en cola o en curso",
			"· tiene una pregunta sin responder",
			"· tiene un trabajo sin limpiar",
			"· tiene una tarea sin terminar",
		]);
		await expect(lines.locator(".dialog-line-link")).toHaveText([
			"Abrir tema ›",
			"Responder ›",
			"Abrir tema ›",
			// No task ids in the answer: the board.
			"Ver en el tablero ›",
		]);
		await expect(dialog(page).locator(".modal-actions button")).toHaveText(["Entendido"]);
		await dialog(page).getByRole("button", { name: "Entendido" }).click();
		expect(backend.acpConversations.some((x) => x.id === CONV_IDS.ci)).toBe(true);
		await expect(archivedRow(page, "Optimización de CI")).toHaveCount(1);
	});

	test("an Archive chat: «Vaciar…», confirmed by typing @agent; what is in course stays", async ({
		app,
		backend,
		page,
	}) => {
		const running = backend.addAcpMessage({
			to_id: "arq",
			body: "Sigue en curso",
			state: "running",
		});
		// Interrupted and not reviewed: in Pendientes until it is deleted.
		backend.addAcpMessage({ to_id: "arq", body: "Se cortó", state: "uncertain" });
		await app.login("alice", `#/projects/${WEB}/archive/@arq`);
		const inbox = page.locator("#inbox-btn .inbox-count");
		await expect(inbox).toHaveText("1");
		await page.getByRole("button", { name: "Vaciar…" }).click();
		await expect(dialog(page)).toContainText("Vaciar el chat individual de @arq");
		await expect(dialog(page)).toContainText("mensajes directos entre @arq y otros agentes");
		await expect(dialog(page)).toContainText("salen de Pendientes");
		const confirm = dialog(page).locator(".modal-danger-action");
		await dialog(page).locator(".dialog-require input").fill("arq");
		await expect(confirm).toBeDisabled();
		await dialog(page).locator(".dialog-require input").fill("@arq");
		await confirm.click();
		await expect(page.locator("#toast")).toContainText(
			"Se borraron 3 mensajes. Quedó 1 en curso: podés vaciar de nuevo cuando terminen.",
		);
		await expect(inbox).toBeHidden();
		const thread = page.locator("#project-view .ps-archive .acp-chat-thread");
		await expect(thread).not.toContainText("OAuth con PKCE");
		await expect(thread).toContainText("Sigue en curso");
		expect(
			backend.acpMessages.filter((m) => !m.conversation_id && !m.project_id && m.to_id === "arq"),
		).toEqual([running]);
	});

	test("the previous Project Chat: «Vaciar…» typing the project's name, then back to the list", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", `#/projects/${WEB}/archive/project`);
		await page.getByRole("button", { name: "Vaciar…" }).click();
		await expect(dialog(page)).toContainText("Vaciar el Project Chat anterior");
		// A phone's keyboard must not change what is typed.
		for (const [name, value] of [
			["autocapitalize", "off"],
			["autocorrect", "off"],
			["spellcheck", "false"],
		] as const)
			await expect(dialog(page).locator(".dialog-require input")).toHaveAttribute(name, value);
		await dialog(page).locator(".dialog-require input").fill("Plataforma web");
		await dialog(page).locator(".modal-danger-action").click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/archive$`));
		expect(backend.acpMessages.filter((m) => !m.conversation_id && m.project_id === WEB)).toEqual(
			[],
		);
		await expect(page.locator("#project-view .ps-archive-row")).toHaveText([
			/@arq · chat individual/,
		]);
	});
});
