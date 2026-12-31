// Etapa 8C (#1753): the Manager asks a project. In the person's conversation
// with it (T) each request is a card with the exact text that went out, its
// state moving on by itself, «Cancelar» while it waits, «Abrir en el
// proyecto ›» and the team's answer nested; the answer's foot is «Cómo llegó
// a esto ▾» with the request. In the project's topic (X) a note in the
// system's voice and the request never folded. In Ajustes, «Puede encargarle
// trabajo» per project and the project's «Responsable». Against the mock's
// contracts of PR 2 (`enableEncargos()`). Criterio: #1750, adenda #1757.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { ENCARGO_TEXT, MANAGER_IDS, PROJECT_IDS } from "./mockBackend.js";

const T = `#/manager/c/${MANAGER_IDS.encargos}`;
const CARD = ".acp-encargo";

async function openT(page: Page, app: { login: (u: "alice", h?: string) => Promise<void> }) {
	await app.login("alice", T);
	await expect(page.locator(CARD)).toBeVisible();
}

test.describe("Manager · its requests to the projects (8C)", () => {
	let id = 0;
	test.beforeEach(({ backend }) => {
		backend.enableManager();
		id = backend.enableEncargos();
	});

	test("the card: the exact text whole, its project › topic, its state moving on live, the answer nested", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		const card = page.locator(CARD);
		await expect(card.locator(".acp-msg-to")).toHaveText("encargo a @arq");
		await expect(card.locator(".acp-encargo-where")).toHaveText(
			"Plataforma web › Destrabá el exportador antes del viernes",
		);
		// Whole, unfolded, in the main colour (criterio §1.3).
		await expect(card.locator(".acp-encargo-text")).toHaveText(ENCARGO_TEXT);
		await expect(card.locator(".acp-fold-btn")).toHaveCount(0);
		// Between the person's message and the Manager's answer to it.
		const rows = page.locator(".ps-topic .acp-chat-thread > [data-anchor]");
		await expect(rows).toHaveCount(3);
		await expect(rows.nth(1)).toHaveClass(/\bacp-encargo\b/);
		await expect(card.locator(".acp-rs-label")).toHaveText("en cola");
		await expect(card.getByRole("button", { name: "Cancelar el encargo a @arq" })).toBeVisible();
		// Live, without a reload: working, then answered.
		backend.updateAcpMessage(id, { state: "running", started_at: "2026-11-01T10:25:00.000Z" });
		await expect(card.locator(".acp-rs-label")).toHaveText(/trabajando/);
		await expect(card.getByRole("button", { name: /Cancelar/ })).toHaveCount(0);
		backend.answerEncargo(
			id,
			"Listo: el exportador corre de nuevo.\n\nEl problema era el formato de fecha.\n\nQuedó un test que lo cubre.",
			"Plataforma web respondió: el exportador corre de nuevo.",
		);
		const nested = card.locator(".acp-nested");
		await expect(nested.locator(".acp-msg-head")).toContainText("@arqrespondió");
		await expect(nested.getByRole("button", { name: /Ver detalle/ })).toBeVisible();
		// The reply the trigger wrote in T is in the card: no second row of it.
		await expect(page.getByText("Respuesta de @arq a tu mensaje")).toHaveCount(0);
		await expect(
			page.getByText("Plataforma web respondió: el exportador corre de nuevo."),
		).toBeVisible();
		expect(app.errors).toEqual([]);
	});

	test("«Cómo llegó a esto ▾»: the request under the answer it belongs to, collapsed by default", async ({
		app,
		page,
	}) => {
		await openT(page, app);
		const foot = page.locator(".mgr-prov-foot");
		await expect(foot).toHaveCount(1);
		await expect(foot.locator(".mgr-prov-count")).toHaveText("1 encargo");
		const btn = foot.getByRole("button", { name: "Cómo llegó a esto ▾" });
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		const block = page.locator(`#${await btn.getAttribute("aria-controls")}`);
		await expect(block).toBeHidden();
		await btn.click();
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await expect(block.locator(".mgr-prov-encargos li")).toHaveText(
			"Plataforma web › Destrabá el exportador antes del viernes · @arq · en cola Abrir ›",
		);
		await btn.press("Enter");
		await expect(block).toBeHidden();
	});

	test("«Cancelar» only while it waits, with its confirmation", async ({ app, backend, page }) => {
		await openT(page, app);
		const card = page.locator(CARD);
		await card.getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		const dialog = page.getByRole("dialog", { name: "¿Cancelar el encargo?" });
		await expect(dialog).toContainText(
			"@arq todavía no lo empezó. El tema queda en Plataforma web.",
		);
		await dialog.getByRole("button", { name: "Volver" }).click();
		expect(backend.pendingCalls).toEqual([]);
		await card.getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		await page.getByRole("button", { name: "Cancelar el encargo", exact: true }).click();
		await expect
			.poll(() => backend.pendingCalls.map((c) => [c.id, c.verb]))
			.toEqual([[id, "cancel"]]);
		await expect(card.locator(".acp-rs-label")).toHaveText("cancelado antes de empezar");
		await expect(card.getByRole("button", { name: /Cancelar/ })).toHaveCount(0);
	});

	test("V7 · already started: the server says so and the card stops offering «Cancelar»", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		// It started between the read and the tap.
		backend.acpMessages.find((m) => m.id === id)!.state = "running";
		backend.pendingAnswers.set(id, {
			status: 409,
			body: { error: "not-pending", id, to_id: "arq", state: "running", cancelled_at: null },
		});
		await page.locator(CARD).getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		await page.getByRole("button", { name: "Cancelar el encargo", exact: true }).click();
		await expect(page.locator(CARD).locator(".acp-rs-label")).toHaveText(/trabajando/);
		await expect(page.locator(CARD).getByRole("button", { name: /Cancelar/ })).toHaveCount(0);
	});

	test("not delivered: the card says why, naming nothing of the project's content", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpMessages.find((m) => m.id === id)!.state = "failed";
		backend.acpMessages.find((m) => m.id === id)!.note = "manager-send-off";
		await openT(page, app);
		const card = page.locator(CARD);
		await expect(card.locator(".acp-rs-label")).toHaveText("falló");
		await expect(card.locator(".acp-rs-note")).toHaveText(
			'No se entregó: apagaste "Puede encargarle trabajo" para Plataforma web.',
		);
		backend.updateAcpMessage(id, { note: "manager-revoked" });
		await expect(card.locator(".acp-rs-note")).toHaveText(
			"No se entregó: quitaste Plataforma web del Manager.",
		);
	});

	test("«Abrir en el proyecto ›» opens X at the request: the note, the request whole, the rail's line", async ({
		app,
		page,
	}) => {
		await openT(page, app);
		await page.getByRole("link", { name: "Abrir el encargo en Plataforma web" }).click();
		await expect(page).toHaveURL(
			new RegExp(`#/projects/${PROJECT_IDS.web}/c/${MANAGER_IDS.encargoTopic}`),
		);
		const thread = page.locator(".ps-topic .acp-chat-thread");
		const note = thread.locator(".acp-origin-note");
		await expect(note).toHaveText(
			"Shared Terminal · El Manager abrió este tema por un pedido tuyo",
		);
		await expect(thread.locator(":scope > *").first()).toHaveClass(/\bacp-origin-note\b/);
		// The request: «Manager · pedido a @arq», never folded.
		const req = thread.locator(".acp-consult", { hasText: ENCARGO_TEXT });
		await expect(req.locator(".acp-msg-to")).toHaveText("pedido a @arq");
		await expect(req.locator(".acp-agent-label")).toHaveText("Manager");
		await expect(req.getByRole("button", { name: /Ver detalle/ })).toHaveCount(0);
		await expect(req).toBeInViewport();
		// The rail: who opened it, and no news from the note.
		if (app.mobile) await page.getByRole("link", { name: "Volver al proyecto" }).click();
		const row = page.locator(`a.rail-conv[data-conversation="${MANAGER_IDS.encargoTopic}"]`);
		await expect(row.locator(".rail-row-sub")).toHaveText("abierto por el Manager");
		await expect(row).not.toHaveClass(/\bhas-unread\b/);
		expect(app.errors).toEqual([]);
	});
});

test.describe("Ajustes · asking and the lead (8C §4.10, §4.11)", () => {
	const B = "6b1f2c3d-0000-4000-8000-0000000000b2";

	test.beforeEach(({ backend }) => {
		backend.enableManager();
		backend.projects.push({
			projectId: B,
			ownerUserId: "u-alice",
			name: "Proyecto B",
			createdAt: "2026-10-31T09:00:00.000Z",
		});
	});

	test("«Puede encargarle trabajo» only under a project it reads; saved with the list, off when taken away", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/access");
		await expect(page.getByRole("heading", { name: "Proyectos", exact: true })).toBeVisible();
		const send = page.getByRole("checkbox", { name: "Puede encargarle trabajo" });
		// One: under Plataforma web (read), none under Proyecto B (not read). Off by default.
		await expect(send).toHaveCount(1);
		await expect(send).not.toBeChecked();
		await expect(send).toHaveAccessibleDescription(
			'Con "Puede encargarle trabajo", le escribe al equipo en tu nombre. Ves el texto exacto en la conversación.',
		);
		await send.check();
		await expect.poll(() => backend.managerSendWrites).toEqual([[PROJECT_IDS.web]]);
		expect(backend.managerProjectWrites).toEqual([[PROJECT_IDS.web]]);
		await expect(send).toBeChecked();
		// Reading Proyecto B: its box appears, off.
		await page.getByRole("checkbox", { name: "Proyecto B" }).check();
		await expect(send).toHaveCount(2);
		await expect.poll(() => backend.managerSendWrites.at(-1)).toEqual([PROJECT_IDS.web]);
		// Taken away with asking on: the note says it comes back off, and «Deshacer» does so.
		await page.getByRole("checkbox", { name: "Plataforma web" }).uncheck();
		const said = page.locator(".mp-removed[role=status]");
		await expect(said).toContainText(
			'Si lo volvés a agregar, "Puede encargarle trabajo" empieza apagado.',
		);
		await said.getByRole("button", { name: "Deshacer" }).click();
		await expect.poll(() => backend.managerProjectWrites.at(-1)).toEqual([B, PROJECT_IDS.web]);
		expect(backend.managerSendWrites.at(-1)).toEqual([]);
		await expect(
			page.getByRole("checkbox", { name: "Puede encargarle trabajo" }).first(),
		).not.toBeChecked();
		expect(app.errors).toEqual([]);
	});

	test("«Responsable»: the project's agents, saved by its «Guardar»; one that left reads «sin responsable»", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings`);
		const section = page.getByRole("region", { name: "Responsable" });
		await expect(section).toContainText(
			"A quién le escribe primero el Manager cuando encarga algo a este proyecto. No le da permisos.",
		);
		const select = section.getByRole("combobox", { name: "Responsable" });
		await expect(select.locator("option")).toHaveText(["Ninguno", "@arq", "@dev"]);
		await expect(select).toHaveValue("");
		const save = section.getByRole("button", { name: "Guardar" });
		await expect(save).toBeHidden();
		await select.selectOption("arq");
		await save.click();
		await expect.poll(() => backend.projectLeadWrites).toEqual(["arq"]);
		await expect(section.getByRole("status")).toHaveText("Guardado");
		await expect(save).toBeHidden();
		// Refused (the agent left meanwhile): the field's error, the list read again.
		backend.leadRefusal = true;
		await select.selectOption("dev");
		await save.click();
		await expect(section.locator(".pset-err[role=alert]")).toHaveText(
			"@dev ya no es de este proyecto. Elegí otro.",
		);
		await expect(select).toHaveValue("arq");
		expect(app.errors).toEqual([]);
	});

	test("«Responsable» that is no longer in the project, and a project without agents", async ({
		app,
		backend,
		page,
	}) => {
		backend.projects.find((p) => p.projectId === PROJECT_IDS.web)!.lead = "ida";
		await app.login("alice", `#/projects/${PROJECT_IDS.web}/settings`);
		const section = page.getByRole("region", { name: "Responsable" });
		await expect(section.getByRole("combobox", { name: "Responsable" })).toHaveValue("");
		await expect(section).toContainText("@ida ya no está en el proyecto: sin responsable.");
		await page.goto(`/#/projects/${B}/settings`);
		const empty = page.getByRole("region", { name: "Responsable" });
		await expect(empty.getByRole("combobox", { name: "Responsable" })).toBeDisabled();
		await expect(empty).toContainText("Agregá un agente al Equipo para elegirlo.");
	});
});
