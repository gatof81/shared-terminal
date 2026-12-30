// «Ajustes del agente» (acpSettings.ts, 3B F5): a dialog from the ⋯ of the
// agent's session and from the agent's menu in its project — model, effort,
// project and «Conectar cuenta» survive the individual chat they lived in.
// What the settings need is flagged on the ⋯; an agent without a project
// is told where it gets one.

import { expect, test } from "./fixtures.js";
import { PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";

const SOLO = `#/sessions/${PROJECT_SESSION_IDS.scratch}`; // @solo: no project
const ARQ = `#/sessions/${PROJECT_SESSION_IDS.architect}`; // @arq: in Plataforma web
const DIALOG = ".acp-settings-dialog";

test.describe("agent settings", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());

	test("a dialog from the session's ⋯; Escape gives the focus back to the ⋯", async ({
		app,
		page,
	}) => {
		await app.login("alice", ARQ);
		const more = await app.openAgentSettings();
		const dialog = page.locator(DIALOG);
		await expect(dialog.getByRole("dialog")).toBeVisible();
		await expect(dialog.locator("h2")).toHaveText("Ajustes de @arq");
		await expect(dialog.locator(".acp-project-select")).toHaveValue(PROJECT_IDS.web);
		await app.escape();
		await expect(dialog.getByRole("dialog")).toBeHidden();
		await expect(more).toBeFocused();
	});

	test("the model changes there and reads pending until applied", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const select = page.locator(`${DIALOG} .acp-model-select`);
		await expect(select).toHaveValue("");
		await select.selectOption({ label: "Claude Opus 5.5" });
		await page.locator(`${DIALOG} .acp-chat-model button`, { hasText: "Cambiar modelo" }).click();
		await expect(page.locator(`${DIALOG} .acp-model-state`)).toContainText(
			"Se aplica cuando @arq esté libre",
		);
		await expect(select).toHaveValue("claude-opus-5-5");
		expect(backend.acpAgents.find((a) => a.name === "arq")?.model).toBe("claude-opus-5-5");
		expect(
			backend.requests.filter((r) => r.method === "PATCH" && r.path === "/acp/agents/arq"),
		).toHaveLength(1);
	});

	test("effort: exactly the reported levels; a change reads pending until applied", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpAgents.find((a) => a.name === "arq")!.effortApplied = {
			model: null,
			requested: "default",
			current: "default",
			levels: ["default", "low", "extra_high"],
			error: null,
		};
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const select = page.locator(`${DIALOG} .acp-effort-select`);
		const state = page.locator(`${DIALOG} .acp-effort-state`);
		expect(await select.locator("option").allTextContents()).toEqual([
			"Por defecto",
			"Low",
			"Extra High",
		]);
		await expect(state).toHaveText("Aplicado.");
		await select.selectOption("extra_high");
		await page
			.locator(`${DIALOG} .acp-chat-effort button`, { hasText: "Cambiar esfuerzo" })
			.click();
		await expect(state).toContainText("Se aplica cuando @arq esté libre");
		expect(backend.acpAgents.find((a) => a.name === "arq")?.effort).toBe("extra_high");
	});

	test("«Trabajo simultáneo» (H23): each says what it changes, «Sí» needs more than 1, each field says its save", async ({
		app,
		backend,
		page,
	}) => {
		const arq = backend.acpAgents.find((a) => a.name === "arq")!;
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const labels = page.locator(`${DIALOG} .acp-set-label`);
		await expect(labels).toHaveText([
			"Runtime",
			"Checkout principal",
			"Modelo",
			"Esfuerzo",
			"Mensajes a la vez",
			"Conversaciones a la vez",
			"Proyecto",
			"Conectores de la cuenta",
		]);
		await expect(page.locator(`${DIALOG} .acp-set-sub`)).toHaveText("Trabajo simultáneo");
		const max = page.getByLabel("Mensajes a la vez", { exact: true });
		const par = page.getByLabel("Conversaciones a la vez", { exact: true });
		const maxRow = page.locator(`${DIALOG} .acp-chat-concurrency`);
		const parRow = page.locator(`${DIALOG} .acp-chat-parallel`);
		expect(await max.locator("option").allTextContents()).toEqual([
			"1 a la vez",
			"2 a la vez",
			"3 a la vez",
			"4 a la vez",
		]);
		await expect(maxRow).toContainText("Cuántos mensajes atiende al mismo tiempo.");
		await expect(parRow).toContainText(
			"No: atiende tus temas de a uno. Sí: puede atender varios temas",
		);
		// With 1 at once: disabled, the reason in sight.
		await expect(par).toBeDisabled();
		await expect(parRow.locator(".acp-parallel-why")).toHaveText(
			"Con 1 mensaje a la vez no tiene efecto.",
		);
		await max.selectOption("2");
		await maxRow.getByRole("button", { name: "Guardar" }).click();
		await expect.poll(() => arq.maxConcurrency).toBe(2);
		await expect(maxRow.locator(".acp-field-state")).toHaveText("Guardado");
		await expect(par).toBeEnabled();
		await expect(parRow.locator(".acp-parallel-why")).toHaveCount(0);
		await par.selectOption({ label: "Sí" });
		await parRow.getByRole("button", { name: "Guardar" }).click();
		await expect.poll(() => arq.parallelConversations).toBe(true);
		await expect(parRow.locator(".acp-field-state")).toHaveText("Guardado");
		expect(
			backend.requests.filter((r) => r.method === "PATCH" && r.path === "/acp/agents/arq"),
		).toHaveLength(2);
		// Nothing of this is flagged on the session's ⋯.
		await expect(page.locator("#session-menu-btn .bar-menu-flag")).toHaveCount(0);
	});

	test("the account's connectors: off by default, the note says what on means (#1705)", async ({
		app,
		backend,
		page,
	}) => {
		const arq = backend.acpAgents.find((a) => a.name === "arq")!;
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const sel = page.getByLabel("Conectores de la cuenta", { exact: true });
		const row = page.locator(`${DIALOG} .acp-chat-connectors`);
		await expect(sel).toHaveValue("off");
		expect(await sel.locator("option").allTextContents()).toEqual(["Apagados", "Encendidos"]);
		await expect(row).toContainText("sin pedirte confirmación en cada uso");
		await sel.selectOption({ label: "Encendidos" });
		await row.getByRole("button", { name: "Guardar" }).click();
		await expect.poll(() => arq.accountConnectors).toBe(true);
		await expect(row.locator(".acp-field-state")).toHaveText("Guardado");
	});

	test("more in course than the saved cap: they finish", async ({ app, backend, page }) => {
		backend.acpAgents.find((a) => a.name === "arq")!.runningIn = [
			{ id: 1, conversationId: null, work: "a" },
			{ id: 2, conversationId: null, work: "b" },
		];
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		await expect(page.locator(`${DIALOG} .acp-chat-concurrency`)).toContainText(
			"Los que ya están en curso terminan; después respeta el tope.",
		);
	});

	test("a refused model or effort is flagged on the ⋯ and said in the dialog", async ({
		app,
		backend,
		page,
	}) => {
		const arq = backend.acpAgents.find((a) => a.name === "arq")!;
		arq.model = "claude-opus-5-5";
		arq.modelApplied = {
			requested: "claude-opus-5-5",
			current: null,
			error: "modelo no disponible",
		};
		await app.login("alice", ARQ);
		const more = page.locator("#session-menu-btn");
		await expect(more).toHaveAccessibleName("Acciones de la sesión (el modelo no se aplicó)");
		await expect(more.locator(".bar-menu-flag")).toBeVisible();
		await app.openAgentSettings();
		// The adapter's own words only in the title (CMP-16).
		const state = page.locator(`${DIALOG} .acp-model-state`);
		await expect(state).toHaveText("El adaptador rechazó Claude Opus 5.5. Probá con otro modelo.");
		await expect(state).toHaveAttribute("title", "modelo no disponible");
	});

	test("a failed save says why under its field, not in a toast; a new choice clears it (CMP-16)", async ({
		app,
		backend,
		page,
	}) => {
		backend.override = async (method, path, route) => {
			if (method !== "PATCH" || path !== "/acp/agents/arq") return false;
			await route.fulfill({
				status: 502,
				contentType: "application/json",
				body: JSON.stringify({ error: "Request failed (502)" }),
			});
			return true;
		};
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const select = page.locator(`${DIALOG} .acp-model-select`);
		await select.selectOption({ label: "Claude Opus 5.5" });
		await page.locator(`${DIALOG} .acp-chat-model button`, { hasText: "Cambiar modelo" }).click();
		const error = page.locator(`${DIALOG} .acp-chat-model .acp-set-error`);
		await expect(error).toHaveText(
			"No se pudo cambiar el modelo: el servidor respondió con un error (502). Volvé a intentar en unos segundos.",
		);
		await expect(error).toHaveAttribute("role", "alert");
		await expect(error).toHaveAttribute("title", "Request failed (502)");
		await expect(select).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
		await expect(select).toHaveValue("");
		await expect(page.locator("#toast .toast-item")).toHaveCount(0);
		await select.selectOption({ label: "Claude Opus 5.5" });
		await expect(error).toBeHidden();
		await expect(select).not.toHaveAttribute("aria-describedby", /.*/);
	});

	test("a save that lost to another change: says so and shows the value the server has", async ({
		app,
		backend,
		page,
	}) => {
		backend.override = async (method, path, route) => {
			if (method !== "PATCH" || path !== "/acp/agents/arq") return false;
			// Someone else's change landed first.
			backend.acpAgents.find((a) => a.name === "arq")!.model = "claude-fable-5-2";
			await route.fulfill({
				status: 409,
				contentType: "application/json",
				body: JSON.stringify({ error: "conflict" }),
			});
			return true;
		};
		await app.login("alice", ARQ);
		await app.openAgentSettings();
		const select = page.locator(`${DIALOG} .acp-model-select`);
		await select.selectOption({ label: "Claude Opus 5.5" });
		await page.locator(`${DIALOG} .acp-chat-model button`, { hasText: "Cambiar modelo" }).click();
		const error = page.locator(`${DIALOG} .acp-chat-model .acp-set-error`);
		await expect(error).toHaveText(
			"No se pudo cambiar el modelo: otro cambio llegó antes. Ya se muestra el valor actual.",
		);
		await expect(select).toHaveValue("claude-fable-5-2");
		// The row was rebuilt by the re-read: the words stay, tied to the field,
		// but are not an alert again (a screen reader would repeat them).
		await expect(error).not.toHaveAttribute("role", "alert");
		await expect(select).toHaveAttribute("aria-describedby", (await error.getAttribute("id"))!);
	});

	test("a login missing: «Conectar cuenta» opens the login in a terminal tab of its session", async ({
		app,
		backend,
		page,
	}) => {
		const arq = backend.acpAgents.find((a) => a.name === "arq")!;
		arq.authRequired = true;
		arq.loginMethods = [{ id: "claude-ai", name: "Claude.ai", description: "Cuenta de Claude.ai" }];
		await app.login("alice", ARQ);
		await expect(page.locator("#session-menu-btn")).toHaveAccessibleName(
			"Acciones de la sesión (falta conectar una cuenta)",
		);
		await app.openAgentSettings();
		await page.locator(DIALOG).getByRole("button", { name: "Conectar cuenta · Claude.ai" }).click();
		await expect
			.poll(() =>
				backend.requests.some((r) => r.method === "POST" && r.path === "/acp/agents/arq/login"),
			)
			.toBe(true);
		await expect(page.locator(`${DIALOG} [role=dialog]`)).toBeHidden();
	});

	test("an agent without a project: the ⋯ says so; assigned there, it is in the project's team", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", SOLO);
		await expect(page.locator("#session-menu-btn")).toHaveAccessibleName(
			"Acciones de la sesión (Sin proyecto · Asignale uno para conversar)",
		);
		await app.openAgentSettings();
		const dialog = page.locator(DIALOG);
		await expect(dialog).toContainText(
			"Sin proyecto no tiene conversaciones ni Archivo. Asignale un proyecto para hablarle en sus temas; sus mensajes anteriores pasan al Archivo de ese proyecto.",
		);
		await dialog.locator(".acp-project-select").selectOption(PROJECT_IDS.web);
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect
			.poll(() => backend.acpAgents.find((a) => a.name === "solo")?.projectId)
			.toBe(PROJECT_IDS.web);
		await expect(dialog).not.toContainText("Sin proyecto no tiene conversaciones");
		// And back to «Sin proyecto» with the same select.
		await dialog.locator(".acp-project-select").selectOption("");
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect.poll(() => backend.acpAgents.find((a) => a.name === "solo")?.projectId).toBeNull();
		await expect(dialog).toContainText("Sin proyecto no tiene conversaciones ni Archivo");
		await dialog.locator(".acp-project-select").selectOption(PROJECT_IDS.web);
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect(dialog).not.toContainText("Sin proyecto no tiene conversaciones");
		await app.escape();
		await expect(page.locator("#session-menu-btn")).toHaveAccessibleName("Acciones de la sesión");
	});

	test("from the project: the agent's menu has «Ajustes del agente»", async ({ app, page }) => {
		await app.login("alice", `#/projects/${PROJECT_IDS.web}`);
		await page.getByRole("button", { name: "Más acciones de @arq" }).click();
		await page.getByRole("menuitem", { name: /^Ajustes del agente/ }).click();
		await expect(page.locator(`${DIALOG} h2`)).toHaveText("Ajustes de @arq");
	});
});

test.describe("a new agent's model and effort", () => {
	test.beforeEach(({ backend }) => backend.enableAcp());

	test("creating an agent with Opus sends its model id; Sonnet stays the default", async ({
		page,
		app,
		backend,
	}) => {
		const created: Array<Record<string, unknown>> = [];
		backend.override = async (method, path, route) => {
			if (method !== "POST" || path !== "/sessions") return false;
			created.push(JSON.parse(route.request().postData() ?? "{}"));
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: '{"error":"stop here"}',
			});
			return true;
		};
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await page.fill("#new-session-input", "arquitectura");
		await page.fill("#new-session-acp-agent", "architect");
		const model = page.locator("#new-session-acp-model");
		await expect(model).toHaveValue("claude-sonnet-5-5");
		expect(await model.locator("option").allTextContents()).toEqual([
			"Claude Sonnet 5.5",
			"Claude Opus 5.5",
			"Claude Fable 5.2",
		]);
		await model.selectOption({ label: "Claude Opus 5.5" });
		await page.click("#new-session-submit");
		await expect.poll(() => created.length).toBe(1);
		expect(created[0]?.acpAgent).toMatchObject({ name: "architect", model: "claude-opus-5-5" });
	});

	test("its levels are the ones reported for the chosen model; Default is not sent", async ({
		page,
		app,
		backend,
	}) => {
		backend.acpAgents.find((a) => a.name === "arq")!.effortApplied = {
			model: "claude-opus-5-5",
			requested: "default",
			current: "default",
			levels: ["default", "low", "max"],
			error: null,
		};
		const created: Array<Record<string, unknown>> = [];
		backend.override = async (method, path, route) => {
			if (method !== "POST" || path !== "/sessions") return false;
			created.push(JSON.parse(route.request().postData() ?? "{}"));
			await route.fulfill({
				status: 400,
				contentType: "application/json",
				body: '{"error":"stop here"}',
			});
			return true;
		};
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await page.fill("#new-session-input", "arquitectura");
		await page.fill("#new-session-acp-agent", "architect");
		const effort = page.locator("#new-session-acp-effort");
		await expect.poll(() => effort.locator("option").allTextContents()).toEqual(["Por defecto"]);
		await page.locator("#new-session-acp-model").selectOption("claude-opus-5-5");
		expect(await effort.locator("option").allTextContents()).toEqual(["Por defecto", "Low", "Max"]);
		await page.click("#new-session-submit");
		await expect.poll(() => created.length).toBe(1);
		expect(created[0]?.acpAgent).not.toHaveProperty("effort");
		await effort.selectOption("max");
		await page.click("#new-session-submit");
		await expect.poll(() => created.length).toBe(2);
		expect(created[1]?.acpAgent).toMatchObject({ model: "claude-opus-5-5", effort: "max" });
	});
});
