// A message that waits (4.5, docs/design/etapa-4.5/ui.md): why it waits —
// only from the backend's `queue[].wait` —, cancelling and editing it, and
// how a cancelled or edited one reads in the topic, the Archive and the board.

import type { Page } from "@playwright/test";
import { type App, expect, test } from "./fixtures.js";
import {
	CONV_IDS,
	type MockAcpMessage,
	type MockBackend,
	PROJECT_IDS,
	PROJECT_SESSION_IDS,
} from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const ROOT = "#project-view";
const THREAD = `${ROOT} .ps-topic .acp-chat-thread`;
const topic = (id: string) => `#/projects/${WEB}/c/${id}`;
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const SHOTS = process.env.ACP_SHOTS;
const ACTIONS = "Acciones del mensaje pendiente";

const post = (page: Page, text: string) => page.locator(`${THREAD} .acp-post`, { hasText: text });
const menuOf = (page: Page, text: string) =>
	post(page, text).getByRole("button", { name: ACTIONS });
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const rs = (page: Page, text: string, agent: string) =>
	post(page, text).locator(`.acp-rs[data-agent="${agent}"]`);
const field = (page: Page) => page.locator(`${ROOT} .acp-chat-input`);
const dialog = (page: Page) => page.locator(".modal.acp-edit.open");
const editor = (page: Page) => dialog(page).getByLabel("Texto del mensaje");

function addQa(backend: MockBackend): void {
	const arq = backend.acpAgents.find((a) => a.name === "arq")!;
	backend.acpAgents.push({ ...arq, name: "qa", sessionId: PROJECT_SESSION_IDS.designer });
}

/** One message in «Rediseño de UI/UX», read already, from the person. */
function add(backend: MockBackend, m: Partial<MockAcpMessage> & { body: string }): MockAcpMessage {
	return backend.addAcpMessage({
		to_id: "dev",
		project_id: WEB,
		conversation_id: CONV_IDS.ui,
		created_at: at(1600),
		...m,
	});
}

function group(backend: MockBackend, body: string, to: string[]): MockAcpMessage[] {
	return to.map((to_id) => add(backend, { to_id, body, client_id: `k-${body}` }));
}

async function open(app: App, page: Page, text: string): Promise<void> {
	await app.login("alice", topic(CONV_IDS.ui));
	await expect(post(page, text)).toBeVisible();
}

/** Holds every POST …/cancel and …/edit until called. */
function gate(backend: MockBackend): () => void {
	let free = () => {};
	backend.pendingGate = new Promise((r) => {
		free = r;
	});
	return () => {
		backend.pendingGate = null;
		free();
	};
}

/** Every text the thread's rows showed from now on (a flash of a wrong state counts). */
async function watchRows(page: Page): Promise<() => Promise<string>> {
	await page.locator(THREAD).evaluate((t) => {
		const w = window as unknown as { __seen: string };
		w.__seen = "";
		const note = () => {
			w.__seen += `${[...t.querySelectorAll(".acp-rs-label")].map((x) => x.textContent).join("|")}\n`;
		};
		new MutationObserver(note).observe(t, { childList: true, subtree: true, characterData: true });
	});
	return () => page.evaluate(() => (window as unknown as { __seen: string }).__seen);
}

test.beforeEach(({ backend }) => backend.enableConversations());

test.describe("why a message waits", () => {
	test("its links lead to the run in the other topic, and to Pendientes", async ({
		app,
		backend,
		page,
	}) => {
		const mine = add(backend, { body: "elegí la variante" });
		backend.queueWait("dev", mine.id, {
			reason: "waiting-owner",
			by: { questionId: 3, conversationId: CONV_IDS.ci, work: null },
		});
		await open(app, page, "elegí la variante");
		await expect(rs(page, "elegí la variante", "dev")).toContainText(
			"en cola — ocupado en «Optimización de CI», espera tu decisión · Responder",
		);
		await rs(page, "elegí la variante", "dev").getByRole("button", { name: "Responder" }).click();
		await expect(page.locator(".modal.acp-inbox.open")).toBeVisible();
		await app.escape();
		const go = rs(page, "revisá los tokens", "dev").getByRole("button", {
			name: "«Optimización de CI»",
		});
		await expect(go).toHaveAttribute("title", "Optimización de CI");
		await go.click();
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		await expect(post(page, "implementalo en un trabajo aparte")).toBeInViewport();
	});

	test("a read of the agents follows another chat's run: the reason goes with it", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const row = rs(page, "revisá los tokens", "dev");
		await expect(row).toContainText("ocupado en «Optimización de CI»");
		const run = backend.acpMessages.find((m) => m.state === "running")!;
		const queued = backend.acpMessages.find((m) => m.body.includes("revisá los tokens"))!;
		backend.queueWait("dev", queued.id, { reason: "starting" });
		backend.updateAcpMessage(run.id, {
			state: "done",
			result_text: "Listo.",
			finished_at: at(1790),
		});
		await expect(row).toContainText("en cola — por empezar");
		// Its own frame wins over what the last read said.
		backend.updateAcpMessage(queued.id, { state: "running", started_at: at(1791) });
		await expect(row).toHaveText(/trabajando$/);
	});

	test("the session stopped: the row and the team say so", async ({ app, backend, page }) => {
		const arq = add(backend, { to_id: "arq", body: "seguí con los estados" });
		backend.queueWait("arq", arq.id, { reason: "runner-down" });
		backend.sessions.find((s) => s.sessionId === PROJECT_SESSION_IDS.architect)!.status = "stopped";
		await open(app, page, "seguí con los estados");
		await expect(rs(page, "seguí con los estados", "arq")).toContainText(
			"en cola — la sesión de @arq está detenida",
		);
		if (app.mobile) await page.locator(".ps-back").click();
		await expect(page.locator('.rail-agent[data-agent="arq"]')).toContainText(
			"1 en cola · sesión detenida",
		);
	});

	test("a session that stops sends no frame: its poll asks for the agents", async ({
		app,
		backend,
		page,
	}) => {
		const arq = add(backend, { to_id: "arq", body: "seguí con los estados" });
		backend.queueWait("arq", arq.id, { reason: "starting" });
		await open(app, page, "seguí con los estados");
		const row = rs(page, "seguí con los estados", "arq");
		await expect(row).toContainText("en cola — por empezar");
		backend.queueWait("arq", arq.id, { reason: "runner-down" });
		backend.sessions.find((s) => s.sessionId === PROJECT_SESSION_IDS.architect)!.status = "stopped";
		// The session list read again at once (not its 15 s: the agents' own
		// period is as long, and would show it too).
		await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
		await expect(row).toContainText("en cola — la sesión de @arq está detenida");
	});
});

test.describe("cancelling", () => {
	test("never optimistic: «cancelando…» until the 200; the text can be used again", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const free = gate(backend);
		await menuOf(page, "revisá los tokens").click();
		await expect(page.locator(".action-menu-caption")).toHaveText("Mensaje pendiente");
		await expect(page.getByRole("menuitem")).toHaveText([
			"Editar el mensaje",
			"Cancelar el mensaje",
			// Every topic message's own (#147, #406).
			"Copiar texto",
			"Copiar enlace",
			"Guardar",
			"Guardar como conocimiento…",
		]);
		await item(page, "Cancelar el mensaje").click();
		const row = rs(page, "revisá los tokens", "dev");
		await expect(row).toContainText("cancelando…");
		await expect(menuOf(page, "revisá los tokens")).toBeDisabled();
		await expect(menuOf(page, "revisá los tokens")).toBeFocused();
		free();
		await expect(row).toContainText("cancelado antes de empezar · usar el texto");
		await expect(app.toast("Cancelado: no se va a ejecutar")).toBeVisible();
		await expect(menuOf(page, "revisá los tokens")).toHaveCount(0);
		// No longer pending: its ⋯ stays (every message's, #147) and keeps the focus.
		const post = page.locator(`${THREAD} .acp-post`, { hasText: "revisá los tokens" });
		await expect(post.getByRole("button", { name: "Acciones del mensaje" })).toBeFocused();
		const use = row.getByRole("button", { name: "usar el texto" });
		await expect(use).toBeVisible();
		await expect(row.locator(".acp-rs-label")).toHaveAttribute("title", /^Cancelado a las /);
		// Grey, not red; nothing in Pendientes, nothing to review.
		const muted = await row.locator(".acp-rs-state").evaluate((e) => getComputedStyle(e).color);
		expect(await row.locator(".acp-rs-label").evaluate((e) => getComputedStyle(e).color)).toBe(
			muted,
		);
		await expect(page.locator("#inbox-btn .inbox-count")).toBeHidden();
		await expect(page.getByRole("button", { name: "Revisar interrupción" })).toHaveCount(0);
		await use.click();
		await expect(field(page)).toHaveValue("@dev cuando puedas, revisá los tokens.");
		await expect(page.locator(`${ROOT} .acp-to-chips .acp-chip-name`)).toHaveText(["@dev"]);
		await expect(field(page)).toBeFocused();
		expect(backend.pendingCalls).toHaveLength(1);
	});

	test("over a draft, the text goes to the clipboard", async ({ app, backend, page, context }) => {
		await context.grantPermissions(["clipboard-read", "clipboard-write"]);
		add(backend, { body: "reusame", state: "failed", cancelled_at: at(1700) });
		await open(app, page, "reusame");
		await field(page).fill("un borrador");
		await rs(page, "reusame", "dev").getByRole("button", { name: "usar el texto" }).click();
		await expect(app.toast("El cuadro ya tiene texto: lo copié al portapapeles")).toBeVisible();
		await expect(field(page)).toHaveValue("un borrador");
		expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("reusame");
	});

	test("409 running: «trabajando», an error, and «cancelado» never read", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		backend.pendingAnswers.set(m.id, {
			status: 409,
			body: { error: "not-pending", id: m.id, to_id: "dev", state: "running", cancelled_at: null },
		});
		m.state = "running";
		const seen = await watchRows(page);
		await menuOf(page, "revisá los tokens").click();
		await item(page, "Cancelar el mensaje").click();
		await expect(app.toast("@dev ya empezó: no se canceló")).toHaveClass(/error/);
		await expect(rs(page, "revisá los tokens", "dev")).toHaveText(/trabajando$/);
		expect(await seen()).not.toContain("cancelado");
		// No longer pending: its ⋯ is the message's own now (#147), the focus stays on it.
		await expect(
			page
				.locator(`${THREAD} .acp-post`, { hasText: "revisá los tokens" })
				.getByRole("button", { name: "Acciones del mensaje" }),
		).toBeFocused();
	});

	test("the frame that starts it lands before the 409: «trabajando» stays", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		const free = gate(backend);
		const seen = await watchRows(page);
		await menuOf(page, "revisá los tokens").click();
		await item(page, "Cancelar el mensaje").click();
		const row = rs(page, "revisá los tokens", "dev");
		await expect(row).toContainText("cancelando…");
		backend.updateAcpMessage(m.id, { state: "running", started_at: at(1795) });
		await expect(row).toHaveText(/trabajando$/);
		free();
		await expect(app.toast("@dev ya empezó: no se canceló")).toBeVisible();
		await expect(row).toHaveText(/trabajando$/);
		expect(await seen()).not.toContain("cancelado");
	});

	test("a lost answer: what the server says, and the doubt said", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		backend.pendingAnswers.set(m.id, { status: 500, body: { error: "internal" } });
		await menuOf(page, "revisá los tokens").click();
		await item(page, "Cancelar el mensaje").click();
		await expect(
			app.toast("No se pudo confirmar si se canceló. Mirá el estado del mensaje."),
		).toBeVisible();
		await expect(rs(page, "revisá los tokens", "dev")).toContainText("en cola");
		await expect(menuOf(page, "revisá los tokens")).toBeEnabled();
	});

	test("a group: one recipient, then the ones that wait; each row its own state", async ({
		app,
		backend,
		page,
	}) => {
		addQa(backend);
		const [arq] = group(backend, "comparen los chips", ["arq", "dev", "qa"]);
		await open(app, page, "comparen los chips");
		await menuOf(page, "comparen los chips").click();
		await expect(page.getByRole("menuitem")).toHaveText([
			"Editar el mensaje",
			"Cancelar para @arq",
			"Cancelar para @dev",
			"Cancelar para @qa",
			"Cancelar para los 3 pendientes",
			"Copiar texto",
			"Copiar enlace",
			"Guardar",
			"Guardar como conocimiento…",
		]);
		// One after «Editar», one before the message's own items (#147).
		await expect(page.locator(".action-menu-sep")).toHaveCount(2);
		if (SHOTS)
			await page.screenshot({ path: `${SHOTS}/${app.mobile ? "mobile" : "desktop"}-menu.png` });
		await item(page, "Cancelar para @qa").click();
		await expect(rs(page, "comparen los chips", "qa")).toContainText(
			"cancelado antes de empezar · usar el texto",
		);
		expect(backend.pendingCalls[0]!.body).toEqual({});
		// @arq starts with the menu open: the rest is cancelled, and it says who goes on.
		await menuOf(page, "comparen los chips").click();
		Object.assign(arq!, { state: "running" });
		await item(page, "Cancelar para los 2 pendientes").click();
		expect(backend.pendingCalls[1]!.body).toEqual({ group: true });
		await expect(app.toast("Cancelado para @dev. @arq ya había empezado y sigue.")).toBeVisible();
		await expect(rs(page, "comparen los chips", "arq")).toContainText("trabajando");
		// «usar el texto» once per message.
		await expect(post(page, "comparen los chips").getByText("usar el texto")).toHaveCount(1);
	});

	test("what may not be touched has no ⋯; what had an attempt is only cancelled", async ({
		app,
		backend,
		page,
	}) => {
		add(backend, { body: "ya la tomaron una vez", attempts: 1 });
		add(backend, { body: "en curso", state: "running" });
		await open(app, page, "ya la tomaron una vez");
		await expect(menuOf(page, "en curso")).toHaveCount(0);
		await menuOf(page, "ya la tomaron una vez").click();
		await expect(page.getByRole("menuitem")).toHaveText([
			"Cancelar el mensaje",
			"Copiar texto",
			"Copiar enlace",
			"Guardar",
			"Guardar como conocimiento…",
		]);
		await item(page, "Cancelar el mensaje").click();
		await expect(app.toast("Cancelado: no se vuelve a ejecutar")).toBeVisible();
		await expect(rs(page, "ya la tomaron una vez", "dev")).toContainText("cancelado en la cola");
	});

	test("a consult: asked first; its notice never reads as an answer", async ({
		app,
		backend,
		page,
	}) => {
		const c = add(backend, { from_id: "arq", body: "¿Medís el alto?", depth: 1 });
		await app.login("alice", topic(CONV_IDS.ui));
		const card = page.locator(`${THREAD} .acp-topic-consult`);
		await card.getByRole("button", { name: ACTIONS }).click();
		await item(page, "Cancelar la consulta…").click();
		const ask = page.locator(".dialog-card", { hasText: "¿Cancelar la consulta?" });
		await expect(ask).toContainText("@arq le preguntó a @dev y espera su respuesta.");
		await ask.getByRole("button", { name: "Volver" }).click();
		expect(backend.pendingCalls).toHaveLength(0);
		await expect(card.getByRole("button", { name: ACTIONS })).toBeFocused();
		await card.getByRole("button", { name: ACTIONS }).click();
		await item(page, "Cancelar la consulta…").click();
		await ask.getByRole("button", { name: "Cancelar la consulta" }).click();
		await expect(card.locator('.acp-rs[data-agent="dev"]')).toHaveText(
			/–cancelado antes de empezar$/,
		);
		// Something between them, then the notice (already run: its note is gone).
		add(backend, { to_id: "arq", body: "otra cosa", created_at: at(1799) });
		const notice = add(backend, {
			from_id: "dev",
			to_id: "arq",
			kind: "reply",
			reply_to: c.id,
			body: "[Shared Terminal] Tu pedido fue cancelado.",
			state: "done",
			created_at: at(1800),
		});
		backend.pushAcp({ type: "message", message: notice });
		const last = backend.acpMessages.find((m) => m.body === "otra cosa")!;
		backend.pushAcp({ type: "message", message: last });
		await expect(page.locator(`${THREAD} .acp-late`)).toHaveText(
			"↳ Shared Terminal avisó a @arq que su consulta a @dev fue cancelada",
		);
		await expect(page.locator(THREAD)).not.toContainText("respondió la consulta");
	});

	test("the Archive: the reason and a cancellation, never an edit nor «usar el texto»", async ({
		app,
		backend,
		page,
	}) => {
		const m = backend.addAcpMessage({ to_id: "arq", body: "pendiente viejo" });
		backend.queueWait("arq", m.id, { reason: "starting" });
		await app.login("alice", `#/projects/${WEB}/archive/@arq`);
		const row = page.locator(`${ROOT} .acp-post`, { hasText: "pendiente viejo" });
		await expect(row).toContainText("en cola — por empezar");
		await row.getByRole("button", { name: ACTIONS }).click();
		await expect(page.getByRole("menuitem")).toHaveText(["Cancelar el mensaje"]);
		await item(page, "Cancelar el mensaje").click();
		await expect(row).toContainText("cancelado antes de empezar");
		await expect(row.getByText("usar el texto")).toHaveCount(0);
	});

	test("a reader further up is not moved by a cancellation or an edit", async ({
		app,
		backend,
		page,
	}) => {
		const early = group(backend, "arriba de todo", ["arq", "dev"]);
		for (let i = 0; i < 30; i++)
			add(backend, {
				to_id: "arq",
				body: `pregunta ${i}`,
				state: "done",
				result_text: `Respuesta ${i}.`,
				created_at: at(1610 + i),
				finished_at: at(1610 + i),
			});
		backend.acpConversations.find((c) => c.id === CONV_IDS.ui)!.readAt = at(1799);
		await open(app, page, "pregunta 29");
		const t = page.locator(THREAD);
		const row = post(page, "pregunta 15");
		await t.evaluate((e) => {
			e.scrollTop = e.scrollHeight / 2;
		});
		await row.evaluate((e) => e.scrollIntoView({ block: "center" }));
		const top = () => row.evaluate((e) => Math.round(e.getBoundingClientRect().top));
		const before = await top();
		// From another tab: the rows above change height.
		for (const m of early)
			backend.updateAcpMessage(m.id, { body: "arriba de todo\nnueva\nlínea", edited_at: at(1796) });
		await expect(post(page, "arriba de todo").locator(".acp-msg-edited")).toHaveText("editado");
		expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
		for (const m of early)
			backend.updateAcpMessage(m.id, { state: "failed", cancelled_at: at(1797) });
		await expect(post(page, "arriba de todo")).toContainText("cancelado antes de empezar");
		expect(Math.abs((await top()) - before)).toBeLessThanOrEqual(1);
		// A cancellation is not news; an answer below is.
		const count = page.locator(`${ROOT} .chat-end-count`);
		await expect(page.locator(`${ROOT} .chat-end`)).toBeVisible();
		await expect(count).toBeHidden();
		const news = add(backend, { to_id: "arq", body: "una más", created_at: at(1798) });
		backend.pushAcp({ type: "message", message: news });
		await expect(count).toHaveText("1 nuevo");
	});
});

test.describe("editing", () => {
	test("the text changes in place; «editado» stays", async ({ app, backend, page }) => {
		await open(app, page, "revisá los tokens");
		await menuOf(page, "revisá los tokens").click();
		await item(page, "Editar el mensaje").click();
		await expect(dialog(page).locator("h2")).toHaveText("Editar mensaje pendiente");
		await expect(dialog(page)).toContainText("Para @dev. Conserva su lugar en la cola.");
		await expect(editor(page)).toBeFocused();
		const text = "@dev cuando puedas, revisá los tokens.";
		expect(await editor(page).evaluate((e) => (e as HTMLTextAreaElement).selectionStart)).toBe(
			text.length,
		);
		const save = dialog(page).getByRole("button", { name: "Guardar" });
		await expect(save).toBeDisabled();
		await editor(page).fill("   ");
		await expect(save).toBeDisabled();
		await editor(page).fill("@dev revisá solo los del composer.");
		await editor(page).press("Enter");
		await expect(editor(page)).toHaveValue("@dev revisá solo los del composer.\n");
		await editor(page).press("Backspace");
		const free = gate(backend);
		await editor(page).press("Control+Enter");
		await expect(dialog(page).getByRole("button", { name: "Guardando…" })).toBeDisabled();
		await expect(editor(page)).toBeDisabled();
		await app.escape();
		await expect(dialog(page)).toBeVisible();
		free();
		await expect(dialog(page)).toHaveCount(0);
		await expect(app.toast("Mensaje editado")).toBeVisible();
		const mine = post(page, "revisá solo los del composer");
		await expect(mine.locator(".acp-msg-time")).toHaveText(/ · editado$/);
		await expect(mine.locator(".acp-msg-edited")).toHaveAttribute(
			"title",
			/^Editado a las .+, antes de que empezara$/,
		);
		await expect(menuOf(page, "revisá solo los del composer")).toBeFocused();
		expect(backend.pendingCalls.at(-1)!.body).toEqual({
			body: "@dev revisá solo los del composer.",
		});
		// For good: also once it ran.
		const m = backend.acpMessages.find((x) => x.edited_at)!;
		backend.updateAcpMessage(m.id, { state: "done", result_text: "Listo.", finished_at: at(1799) });
		await expect(mine.locator(".acp-rs-check")).toBeVisible();
		await expect(mine.locator(".acp-msg-edited")).toBeVisible();
	});

	test("closing with changes asks; without, it does not", async ({ app, page }) => {
		await open(app, page, "revisá los tokens");
		const edit = async () => {
			await menuOf(page, "revisá los tokens").click();
			await item(page, "Editar el mensaje").click();
		};
		await edit();
		await app.escape();
		await expect(dialog(page)).toHaveCount(0);
		await expect(menuOf(page, "revisá los tokens")).toBeFocused();
		await edit();
		await editor(page).fill("otra cosa");
		await app.escape();
		const ask = page.locator(".dialog-card", { hasText: "¿Descartar los cambios?" });
		await expect(ask).toContainText("El mensaje queda como estaba.");
		await ask.getByRole("button", { name: "Seguir editando" }).click();
		await expect(editor(page)).toHaveValue("otra cosa");
		await dialog(page).getByRole("button", { name: "Cerrar", exact: true }).last().click();
		await ask.getByRole("button", { name: "Descartar", exact: true }).click();
		await expect(dialog(page)).toHaveCount(0);
		await expect(post(page, "revisá los tokens")).toBeVisible();
	});

	test("a group of three, one in course: two messages on screen, not three", async ({
		app,
		backend,
		page,
	}, info) => {
		addQa(backend);
		const rows = group(backend, "comparen el contraste", ["arq", "dev", "qa"]);
		// The middle one: old, new, old in id order would be three.
		Object.assign(rows[1]!, { state: "running" });
		await open(app, page, "comparen el contraste");
		await menuOf(page, "comparen el contraste").click();
		await item(page, "Editar el mensaje").click();
		await expect(dialog(page)).toContainText("Para @arq y @qa.");
		await expect(dialog(page).getByRole("status")).toHaveText(
			"@dev ya empezó con el texto anterior: el cambio no le llega.",
		);
		await editor(page).fill("comparen el contraste, solo el composer");
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-edit.png` });
		await dialog(page).getByRole("button", { name: "Guardar" }).click();
		await expect(
			app.toast("Editado para @arq y @qa. @dev ya había empezado: recibió el texto anterior."),
		).toBeVisible();
		expect(backend.pendingCalls[0]!.body).toMatchObject({ group: true });
		const both = post(page, "comparen el contraste");
		await expect(both).toHaveCount(2);
		const old = both.filter({ hasNotText: "solo el composer" });
		const now = both.filter({ hasText: "solo el composer" });
		await expect(old.locator(".acp-msg-who")).toHaveText("Vos → @dev");
		await expect(old.locator(".acp-msg-edited")).toHaveCount(0);
		await expect(now.locator(".acp-msg-who")).toHaveText("Vos → @arq, @qa");
		await expect(now.locator(".acp-msg-edited")).toHaveText("editado");
	});

	test("the recipient starts meanwhile: the text is not lost, it goes to the message box", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		await menuOf(page, "revisá los tokens").click();
		await item(page, "Editar el mensaje").click();
		await editor(page).fill("lo que escribí");
		backend.updateAcpMessage(m.id, { state: "running", started_at: at(1795) });
		await expect(dialog(page).getByRole("status")).toHaveText(
			"@dev ya empezó: el mensaje no se puede editar.",
		);
		await expect(editor(page)).toHaveValue("lo que escribí");
		await expect(dialog(page).getByRole("button", { name: "Guardar" })).toHaveCount(0);
		await dialog(page).getByRole("button", { name: "Pasar al cuadro de mensaje" }).click();
		await expect(field(page)).toHaveValue("lo que escribí");
		await expect(field(page)).toBeFocused();
		expect(backend.pendingCalls).toHaveLength(0);
	});

	test("Back with the dialog open: the message is not said cancelled, the text is kept", async ({
		app,
		backend,
		page,
	}) => {
		const go = async (id: string, title: string) => {
			await page.evaluate((h) => {
				location.hash = h;
			}, topic(id));
			await expect(page.locator("#ps-topic-title")).toHaveText(title);
		};
		const edit = async (text: string) => {
			await menuOf(page, text).click();
			await item(page, "Editar el mensaje").click();
		};
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		const status = dialog(page).getByRole("status");
		await go(CONV_IDS.ci, "Optimización de CI");
		await go(CONV_IDS.ui, "Rediseño de UI/UX");
		await edit("revisá los tokens");
		await editor(page).fill("lo que escribí");
		await page.goBack();
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		await expect(post(page, "implementalo en un trabajo aparte")).toBeVisible();
		await expect(status).toBeEmpty();
		await expect(dialog(page)).toContainText("Para @dev.");
		await expect(editor(page)).toHaveValue("lo que escribí");
		await dialog(page).getByRole("button", { name: "Guardar" }).click();
		await expect(app.toast("Mensaje editado")).toBeVisible();
		expect(m.body).toBe("lo que escribí");
		// Refused while away: the real reason, and the text waits in its topic.
		await go(CONV_IDS.ui, "Rediseño de UI/UX");
		await edit("lo que escribí");
		await editor(page).fill("otra vuelta");
		await page.goBack();
		await expect(page.locator("#ps-topic-title")).toHaveText("Optimización de CI");
		await expect(post(page, "implementalo en un trabajo aparte")).toBeVisible();
		m.state = "running";
		await dialog(page).getByRole("button", { name: "Guardar" }).click();
		await expect(status).toHaveText("@dev ya empezó: el mensaje no se puede editar.");
		await dialog(page).getByRole("button", { name: "Pasar al cuadro de mensaje" }).click();
		await expect(app.toast("El texto quedó en el cuadro de mensaje de su tema")).toBeVisible();
		await expect(field(page)).toHaveValue("");
		await go(CONV_IDS.ui, "Rediseño de UI/UX");
		await expect(field(page)).toHaveValue("otra vuelta");
	});

	test("refused, gone, cancelled elsewhere, a lost answer: it stays open with what to do", async ({
		app,
		backend,
		page,
	}) => {
		await open(app, page, "revisá los tokens");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		const status = dialog(page).getByRole("status");
		const save = dialog(page).getByRole("button", { name: "Guardar" });
		const pass = dialog(page).getByRole("button", { name: "Pasar al cuadro de mensaje" });
		const edit = async () => {
			await menuOf(page, "revisá los tokens").click();
			await item(page, "Editar el mensaje").click();
			await editor(page).fill("otro texto");
		};
		const discard = async () => {
			await app.escape();
			await page.getByRole("button", { name: "Descartar", exact: true }).click();
			await expect(dialog(page)).toHaveCount(0);
		};
		await edit();
		// A lost answer: again.
		backend.pendingAnswers.set(m.id, { status: 502, body: { error: "bad-gateway" } });
		await save.click();
		await expect(status).toHaveText("No se pudo confirmar el cambio. Volvé a intentar.");
		await expect(editor(page)).toHaveValue("otro texto");
		await expect(save).toBeEnabled();
		backend.pendingAnswers.set(m.id, {
			status: 409,
			body: { error: "not-editable", id: m.id, to_id: "dev", state: "pending", cancelled_at: null },
		});
		await save.click();
		await expect(status).toHaveText("Este mensaje ya no se puede editar.");
		await expect(pass).toBeFocused();
		await discard();
		await edit();
		backend.pendingAnswers.set(m.id, { status: 404, body: { error: "not-found" } });
		await save.click();
		await expect(status).toHaveText("El mensaje ya no existe.");
		await expect(pass).toBeVisible();
		await discard();
		await edit();
		backend.pendingAnswers.set(m.id, {
			status: 409,
			body: { error: "not-pending", id: m.id, to_id: "dev", state: "running", cancelled_at: null },
		});
		m.state = "running";
		await save.click();
		await expect(status).toHaveText("@dev ya empezó: el mensaje no se puede editar.");
		await discard();
		backend.updateAcpMessage(m.id, { state: "pending" });
		await edit();
		backend.updateAcpMessage(m.id, { state: "failed", cancelled_at: at(1796) });
		await expect(status).toHaveText("El mensaje fue cancelado.");
		await expect(pass).toBeVisible();
	});

	test("a phone with its keyboard up (390 × 450): Guardar in view, the body scrolls", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "phone");
		const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
		m.body = Array.from({ length: 40 }, (_, i) => `línea ${i}`).join("\n");
		await page.setViewportSize({ width: 390, height: 450 });
		await app.login("alice", topic(CONV_IDS.ui));
		const btn = menuOf(page, "línea 39");
		const box = (await btn.boundingBox())!;
		expect(Math.round(box.width)).toBe(44);
		expect(Math.round(box.height)).toBe(44);
		await btn.click();
		await item(page, "Editar el mensaje").click();
		await expect(dialog(page).getByRole("button", { name: "Guardar" })).toBeInViewport({
			ratio: 1,
		});
		await expect(dialog(page).getByRole("button", { name: "Cerrar" }).last()).toBeInViewport({
			ratio: 1,
		});
		const h = await editor(page).evaluate((e) => [e.clientHeight, e.scrollHeight]);
		expect(h[0]!).toBeLessThanOrEqual(181);
		expect(h[1]!).toBeGreaterThan(h[0]!);
		expect(await editor(page).evaluate((e) => getComputedStyle(e).fontSize)).toBe("16px");
	});
});

test("320, 390, 1280 and 1440 px: no sideways scroll, the reason continues under itself", async ({
	app,
	backend,
	page,
}, info) => {
	addQa(backend);
	const rows = group(backend, "comparen el contraste de los chips con la guía", [
		"arq",
		"dev",
		"qa",
	]);
	backend.queueWait("dev", rows[1]!.id, {
		reason: "session-busy",
		by: { messageId: 1, conversationId: CONV_IDS.ui, work: null },
	});
	backend.queueWait("qa", rows[2]!.id, {
		reason: "waiting-owner",
		by: { questionId: 1, conversationId: CONV_IDS.ci, work: null },
	});
	add(backend, { to_id: "qa", body: "probá el menú", state: "failed", cancelled_at: at(1700) });
	await open(app, page, "comparen el contraste");
	for (const w of app.mobile ? [320, 390] : [1280, 1440]) {
		await page.setViewportSize({ width: w, height: 800 });
		const t = page.locator(THREAD);
		await expect
			.poll(() => t.evaluate((e) => e.scrollWidth - e.clientWidth), { message: `thread at ${w}` })
			.toBeLessThanOrEqual(0);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
		const [label, name] = await Promise.all([
			rs(page, "comparen el contraste", "qa").locator(".acp-rs-state").boundingBox(),
			rs(page, "comparen el contraste", "qa").locator(".acp-rs-name").boundingBox(),
		]);
		expect(label!.x).toBeGreaterThan(name!.x + name!.width);
		if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-topic-${w}.png` });
	}
});

test("the board: the word on the card, the reason in the detail, which leads to the topic", async ({
	app,
	backend,
	page,
}) => {
	backend.enableTasks();
	backend.enableTaskDetails();
	const t = backend.acpTasks.find((x) => x.activity.some((a) => a.kind === "queued"))!;
	const a = t.activity.find((x) => x.kind === "queued")!;
	const m = backend.acpMessages.find((x) => x.body.includes("revisá los tokens"))!;
	Object.assign(a, { agent: "dev", messageId: m.id, conversationId: CONV_IDS.ui });
	m.task_id = t.id;
	await app.login("alice", `#/projects/${WEB}/tasks`);
	const card = page.locator(`.tb-card[data-task="${t.id}"]`);
	// The card says only its word; the reason is the detail's.
	await expect(card.locator(".tb-word")).toHaveText("en cola");
	await card.locator(".tb-open").click();
	const line = page.locator(".tb-detail .tb-act.is-queued");
	await expect(line).toContainText("en cola para @dev — ocupado en «Optimización de CI»");
	await line.getByRole("button", { name: /^Ver en el tema/ }).click();
	await expect(page.locator("#ps-topic-title")).toHaveText("Rediseño de UI/UX");
	// Cancelled: no line, and the task stays where it was.
	backend.updateAcpMessage(m.id, { state: "failed", cancelled_at: at(1796) });
	await page.evaluate((h) => {
		location.hash = h;
	}, `#/projects/${WEB}/tasks`);
	await expect(card).toBeVisible();
	await expect(card.locator(".tb-word")).toHaveCount(0);
});

test("settings over the Terminal, a cancel and an edit in a topic: nothing touches the terminal", async ({
	app,
	backend,
	page,
}) => {
	add(backend, { body: "para cancelar" });
	await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.architect}`);
	await app.expectTerminalReady();
	await page.waitForTimeout(400);
	const sockets = backend.terminalSockets.length;
	const sock = backend.terminalSockets[0]!;
	const frames = sock.sent.length;
	await app.openAgentSettings();
	const settings = page.locator(".acp-settings-dialog");
	await settings.getByLabel("Mensajes a la vez").selectOption("3");
	await settings.locator(".acp-chat-concurrency button").click();
	await expect.poll(() => backend.acpAgents.find((a) => a.name === "arq")!.maxConcurrency).toBe(3);
	await app.escape();
	await page.evaluate((h) => {
		location.hash = h;
	}, topic(CONV_IDS.ui));
	await menuOf(page, "para cancelar").click();
	await item(page, "Cancelar el mensaje").click();
	await expect(rs(page, "para cancelar", "dev")).toContainText("cancelado");
	await menuOf(page, "revisá los tokens").click();
	await item(page, "Editar el mensaje").click();
	await editor(page).fill("editado sin tocar la terminal");
	await dialog(page).getByRole("button", { name: "Guardar" }).click();
	await expect(post(page, "editado sin tocar la terminal")).toBeVisible();
	await page.goBack();
	await expect(page.locator(ROOT)).toBeHidden();
	await page.waitForTimeout(400);
	expect(backend.terminalSockets.length, "no new terminal socket").toBe(sockets);
	expect(sock.closed, "the attach stayed open").toBe(false);
	expect(sock.sent.length - frames, "no frame of any kind (no resize)").toBe(0);
});
