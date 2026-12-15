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
