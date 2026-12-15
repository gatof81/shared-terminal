// 6B (#526, ux-detalle §4–§6): continuity as the person sees it — the note in
// the topic, «N tareas listas», the reason in «Ahora», the held ones in
// Pendientes — built from the backend's structured fields, never from text.

import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;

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
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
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
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}/tasks/21$`));
	});

	test("a continuation is no news: no «Nuevos desde tu última visita», the topic not bold", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		await app.login("alice", `#/projects/${HZ}`);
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
		await app.login("alice", `#/projects/${HZ}/tasks/23`);
		// Equipo in the rail (desktop): the short form; its accessible name says the whole state.
		if ((page.viewportSize()?.width ?? 0) > 768)
			await expect(page.getByText("2 tareas listas").first()).toBeVisible();
		// «Ahora» of #23: it waits for #21.
		const now = page.locator(".tb-now");
		await expect(now).toContainText("No sigue sola: espera a #21.");
		// #31: its held continuation, with the short why and the way to Pendientes.
		await page.goto(`/#/projects/${HZ}/tasks/31`);
		await expect(now).toContainText(
			"No sigue sola hasta que des por vista su continuación retenida (sin avances)",
		);
		await expect(now.getByRole("button", { name: "Pendientes ›" })).toBeVisible();
		// #21 runs because Shared Terminal asked.
		await page.goto(`/#/projects/${HZ}/tasks/21`);
		await expect(now).toContainText("siguió solo: terminó lo anterior y es su próxima tarea lista");
	});
});

test.describe("Pendientes: a held continuation (§4.5)", () => {
	test("«Retenidos» with what, why and the way out; «Tarea ›» and «Dar por vista», no «pedírselo igual»", async ({
		app,
		backend,
		page,
	}) => {
		withContinuity(backend);
		await app.login("alice", `#/projects/${HZ}`);
		await page.locator("#inbox-btn").click();
		const box = page.getByRole("dialog");
		await expect(box.getByRole("heading", { name: /^Retenidos · \d+/ })).toBeVisible();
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
		await expect(page).toHaveURL(new RegExp(`#/projects/${HZ}/tasks/21$`));
	});
});
