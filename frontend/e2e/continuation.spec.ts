// 6B (#526, ux-detalle §4–§6): continuity as the person sees it — the note in
// the topic, «N tareas listas», the reason in «Ahora», the held ones in
// Pendientes — built from the backend's structured fields, never from text.

import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;

function withContinuity(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableWaits();
	backend.enableContinuity();
}

test.describe("the note in the topic (§4.1)", () => {
	test("who, what and why from wait_json; «Tarea ›»; the text folded; the message's status row", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const note = page.locator(".acp-cont-note");
		await expect(note).toHaveCount(1);
		await expect(note).toContainText("Shared Terminal · @dev sigue con #21");
		await expect(note).toContainText(
			"porque terminó lo anterior y es su próxima tarea lista · sin trabajo enlazado: lo crea y sigue ahí",
		);
		// Folded: what the agent got is behind «Ver el texto».
		const body = note.getByText(/Seguí con la tarea #21/);
		await expect(body).toBeHidden();
		await note.getByText("Ver el texto").click();
		await expect(body).toBeVisible();
		// The message's status row, as always (queued here).
		await expect(note).toContainText("en cola");
		await note.getByRole("button", { name: "Abrir la tarea #21" }).click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks/21$`));
	});

	test("a continuation is no news: no «Nuevos desde tu última visita», the topic not bold", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		await app.login("alice", `#/projects/${WEB}`);
		const conv = page.locator(`.rail-conv[data-conversation="${CONV_IDS.backend}"]`);
		await expect(conv).toBeVisible();
		await expect(conv).not.toHaveClass(/\bhas-unread\b/);
		await conv.click();
		await expect(page.locator(".acp-cont-note")).toHaveCount(1);
		await expect(page.locator(".acp-divider")).toHaveCount(0);
	});
});

test.describe("Equipo and «Ahora» (§4.2, §4.3)", () => {
	test("«disponible · N tareas listas» where the word is; the reason in «Ahora» from the code; a run started by a continuation says so", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		const dev = backend.acpAgents.find((a) => a.name === "dev") as unknown as Record<
			string,
			unknown
		>;
		// Idle with ready tasks: nothing running nor queued for @dev.
		dev.running = [];
		dev.runningIn = [];
		dev.queue = [];
		dev.pending = 0;
		dev.externalWaits = [];
		await app.login("alice", `#/projects/${WEB}/tasks/23`);
		// Equipo in the rail (desktop): the short form; its accessible name says the whole state.
		if ((page.viewportSize()?.width ?? 0) > 768)
			await expect(page.getByText("2 tareas listas").first()).toBeVisible();
		// «Ahora» of #23: it waits for #21.
		const now = page.locator(".tb-now");
		await expect(now).toContainText("No sigue sola: espera a #21.");
		// #31: its held continuation, with the short why and the way to Pendientes.
		await page.goto(`/#/projects/${WEB}/tasks/31`);
		await expect(now).toContainText(
			"No sigue sola hasta que des por vista su continuación retenida (sin avances)",
		);
		await expect(now.getByRole("button", { name: "Pendientes ›" })).toBeVisible();
		// #21 runs because Shared Terminal asked.
		await page.goto(`/#/projects/${WEB}/tasks/21`);
		await expect(now).toContainText("siguió solo: terminó lo anterior y es su próxima tarea lista");
	});
});

test.describe("Pendientes: a held continuation (§4.5)", () => {
	test("«Para ver» with what, why and the way out; «Tarea ›» and «Dar por vista», no «pedírselo igual»", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator("#inbox-btn").click();
		const box = page.getByRole("dialog");
		await expect(box.getByRole("heading", { name: /^Para ver · \d+/ })).toBeVisible();
		const loop = box.locator(".acp-ib-item.is-held", { hasText: "seguir con #21" });
		await expect(loop).toContainText("No se le pidió a @dev: 3 continuaciones de #21 sin avances.");
		await expect(loop).toContainText(
			"Mirá la tarea antes de pedirle que siga: tres veces no avanzó.",
		);
		await expect(loop.getByRole("button")).toHaveText(["Tarea ›", "Dar por vista"]);
		// The cap's number comes from the project's page, read on demand.
		const cap = box.locator(".acp-ib-item.is-held", { hasText: "revisar #23" });
		await expect(cap).toContainText(
			"No se le pidió a @qa: llegó al tope de 20 continuaciones en las últimas 24 h.",
		);
		await expect(cap).toContainText(
			"Se vuelven a pedir solas cuando @qa quede debajo del tope. Si es urgente, escribile en la tarea.",
		);
		await cap.getByRole("button", { name: "Dar por vista" }).click();
		await expect(cap).toHaveCount(0);
		expect(backend.automationWrites).toContainEqual({ review: 64 });
		await loop.getByRole("button", { name: "Abrir la tarea #21" }).click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks/21$`));
	});
});

test.describe("Contexto (§5)", () => {
	test("the agent's note in the task: unverified, with its date, folded past 8 lines; the ones before at the foot", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		backend.enableContext();
		await app.login("alice", `#/projects/${WEB}/tasks/21`);
		const note = page.locator(".tb-note");
		await expect(note.locator(".tb-sec-h")).toContainText(
			/Nota de @dev\s+sin verificar · \d+ \w+ \d\d:\d\d/,
		);
		const more = note.getByRole("button", { name: "Ver la nota entera ▾" });
		await expect(more).toBeVisible();
		await expect(note.getByText("Pedir revisión a @qa.").first()).not.toBeInViewport();
		await more.click();
		await expect(note.getByRole("button", { name: "Ocultar la nota ▴" })).toHaveAttribute(
			"aria-expanded",
			"true",
		);
		const old = note.locator(".tb-note-old");
		await expect(old.locator("summary").first()).toHaveText("Notas anteriores (1)");
		await old.locator("summary").first().click();
		await expect(old.locator(".tb-note-one summary")).toContainText("@arq · ");
		// Its place: after «Descripción»'s neighbours and before «Enlaces»; the history says it.
		await expect(page.locator(".tb-history")).toContainText("@dev dejó una nota");
		// A task without a note has no section.
		await page.goto(`/#/projects/${WEB}/tasks/23`);
		await expect(page.locator(".tb-now")).toBeVisible();
		await expect(page.locator(".tb-note")).toHaveCount(0);
	});

	test("«Contexto que recibió @dev…» in the message's ⋯, only where it was kept; read on demand; Copiar", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		const id = backend.enableContext();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.backend}`);
		const row = page.locator(`article[data-ids~="${id}"]`, { hasText: "Valida el estado" });
		await row.hover();
		await row.getByRole("button", { name: "Acciones del mensaje" }).click();
		await page.getByRole("menuitem", { name: "Contexto que recibió @dev…" }).click();
		const dlg = page.getByRole("dialog", { name: "Contexto que recibió @dev" });
		await expect(dlg).toContainText("Tarea #21 · task · doing");
		// Literal, as it went (no Markdown: the contract keeps it as text).
		await expect(dlg.locator(".acp-ctx-text")).toContainText("## Decisiones");
		const help = dlg.getByText(
			"Esto es lo que Shared Terminal le agregó al mensaje; el resto de su contexto es la conversación.",
		);
		await expect(help).toBeVisible();
		// The help ends above the actions, never under them (MOB-8 on a phone).
		await help.scrollIntoViewIfNeeded();
		const helpBox = (await help.boundingBox())!;
		const copyBox = (await dlg.getByRole("button", { name: "Copiar" }).boundingBox())!;
		expect(helpBox.y + helpBox.height).toBeLessThanOrEqual(copyBox.y);
		await dlg.getByRole("button", { name: "Copiar" }).click();
		await expect(page.getByText("Contexto copiado.")).toBeVisible();
		await dlg.getByRole("button", { name: "Cerrar" }).last().click();
		await expect(dlg).toHaveCount(0);
	});
});

test.describe("Deploy (§6)", () => {
	test("an expired deploy says «vencido», goes to its topic and says what to do; Equipo: the pause wins over GitHub", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		const dev = backend.acpAgents.find((a) => a.name === "dev") as unknown as Record<
			string,
			unknown
		>;
		Object.assign(dev, {
			running: [],
			runningIn: [],
			pending: 1,
			queue: [
				{ id: 99, conversationId: CONV_IDS.backend, work: null, wait: { reason: "claims-paused" } },
			],
			// /agents says until when (#526 §6.1); the e2e runs in UTC.
			claimPause: { until: "2026-12-15T10:42:00.000Z" },
		});
		await app.login("alice", `#/projects/${WEB}`);
		// Equipo (the rail, desktop): @dev also waits for GitHub; the pause is what holds it.
		if ((page.viewportSize()?.width ?? 0) > 768)
			await expect(page.getByText("1 en cola · pausa hasta 10:42").first()).toBeVisible();
		await page.locator("#inbox-btn").click();
		const box = page.getByRole("dialog");
		const deploy = box.locator(".acp-ib-item.is-held", { hasText: /^.*deploy de \w{7} · vencido/ });
		await expect(deploy).toContainText("no llegó en 24 h");
		await expect(deploy).toContainText(
			/Si el deploy se hizo después, @\w+ no se enteró: avisale en el tema\./,
		);
		await expect(
			deploy.getByRole("button", { name: "Abrir el tema donde se declaró" }),
		).toBeVisible();
		await expect(deploy.getByRole("button", { name: "Dar por vista" })).toBeVisible();
	});
});
