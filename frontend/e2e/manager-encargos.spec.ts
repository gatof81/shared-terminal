// Etapa 8C (#1753) and 8C.1 (#1780, ux-8c1): the Manager asks the
// projects. In the person's conversation with it (T) no request is a row:
// a person's message gets one live line — «Esperando a Plataforma web ▾» —
// under the Manager's last answer to it while its requests go on, opening a
// row per project (kind, state, time) and, with one, the exact text at
// once; «Cancelar» while it waits, «Consolidar ahora» under a joint wait,
// «Responder en … ›» when a team waits for the person. Once answered, the
// answer's foot «Le escribió a … ▾» holds them. An execution request is
// «Decisión tuya» in T until the person authorises it. In X the request is
// never folded and says its kind. In Ajustes, «Qué le puede encargar» per
// project and the project's «Responsable».

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
	DRAFT_TEXT,
	ENCARGO_TEXT,
	JOINT_PROJECTS,
	MANAGER_IDS,
	PROJECT_IDS,
} from "./mockBackend.js";

const T = `#/manager/c/${MANAGER_IDS.encargos}`;
const LINE = ".mgr-act-row";
const ROWS = ".ps-topic .acp-chat-thread > [data-anchor]";

async function openT(page: Page, app: { login: (u: "alice", h?: string) => Promise<void> }) {
	await app.login("alice", T);
	await expect(page.locator(ROWS).first()).toBeVisible();
}

test.describe("Manager · the turn's activity in T (8C.1)", () => {
	let id = 0;
	test.beforeEach(({ backend }) => {
		backend.enableManager();
		id = backend.enableEncargos();
	});

	test("one project: the line under the answer; open, the project at once with the exact text; it moves on live and gives way to the foot", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		// No row of its own: the person's message and the Manager's answer.
		await expect(page.locator(ROWS)).toHaveCount(2);
		await expect(page.locator(".acp-encargo")).toHaveCount(0);
		const line = page.locator(`${ROWS}.acp-result ${LINE}`);
		await expect(line).toHaveText("Actividad: Esperando a Plataforma web▾");
		await expect(line).toHaveAccessibleName("Actividad: Esperando a Plataforma web");
		await expect(line).toHaveAttribute("aria-expanded", "false");
		// The kind is not in the thread (ux-8c1 §1).
		await expect(line).not.toContainText("Consulta");
		await line.click();
		await expect(line).toHaveAttribute("aria-expanded", "true");
		const item = page.locator(".mgr-act-item");
		await expect(item).toHaveCount(1);
		// One project: the line names it; its row does not repeat it (ux-8c1 §1).
		await expect(item.locator(".mgr-act-proj")).toHaveCount(0);
		await expect(item.locator(".mgr-act-head")).toHaveText(/^Consulta · en cola · \d\d:\d\d$/);
		await expect(item.locator(".mgr-act-state")).toHaveText("en cola");
		// One project: open at once, the exact text whole (@architect #15316).
		await expect(item.locator(".acp-encargo-text")).toHaveText(ENCARGO_TEXT);
		await expect(item.getByRole("button", { name: "Cancelar el encargo a @arq" })).toBeVisible();
		backend.updateAcpMessage(id, { state: "running", started_at: "2026-10-31T10:25:00.000Z" });
		await expect(item.locator(".mgr-act-state")).toHaveText(/trabajando/);
		await expect(item.getByRole("button", { name: /Cancelar/ })).toHaveCount(0);
		backend.answerEncargo(
			id,
			"Listo: el exportador corre de nuevo.\n\nEl problema era el formato de fecha.\n\nQuedó un test que lo cubre.",
			"Plataforma web respondió: el exportador corre de nuevo.",
		);
		// The reply the trigger wrote in T is no row; the Manager's answer carries the foot.
		await expect(page.getByText("Respuesta de @arq a tu mensaje")).toHaveCount(0);
		await expect(page.locator(LINE)).toHaveCount(0);
		const answer = page.locator(".acp-result", {
			hasText: "Plataforma web respondió: el exportador corre de nuevo.",
		});
		const foot = answer.getByRole("button", {
			name: /^Le escribió a Plataforma web · \d\d:\d\d ▾$/,
		});
		await expect(foot).toHaveAttribute("aria-expanded", "false");
		await foot.click();
		const block = answer.locator(".mgr-prov-block");
		await expect(block.locator(".mgr-act-state")).toHaveText("respondió");
		await expect(block.locator(".acp-encargo-text")).toHaveText(ENCARGO_TEXT);
		await expect(block.locator(".acp-nested .acp-msg-head")).toContainText("@arqrespondió");
		// The earlier answer's foot does not change: it has none.
		await expect(page.locator(".mgr-prov-btn")).toHaveCount(1);
		expect(app.errors).toEqual([]);
	});

	test("«Cancelar» only while it waits, with its confirmation; all cancelled, a quiet line", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		await page.locator(LINE).click();
		const item = page.locator(".mgr-act-item");
		await item.getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		const dialog = page.getByRole("dialog", { name: "¿Cancelar el encargo?" });
		await expect(dialog).toContainText(
			"@arq todavía no lo empezó. El tema queda en Plataforma web.",
		);
		await dialog.getByRole("button", { name: "Volver" }).click();
		expect(backend.pendingCalls).toEqual([]);
		await item.getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		await page.getByRole("button", { name: "Cancelar el encargo", exact: true }).click();
		await expect
			.poll(() => backend.pendingCalls.map((c) => [c.id, c.verb]))
			.toEqual([[id, "cancel"]]);
		await expect(item.locator(".mgr-act-state")).toHaveText("cancelado antes de empezar");
		await expect(item.getByRole("button", { name: /Cancelar/ })).toHaveCount(0);
		await expect(page.locator(LINE)).toHaveText("Actividad: Cancelaste el encargo▴");
	});

	test("V7 · already started: the server says so and the row stops offering «Cancelar»", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		backend.acpMessages.find((m) => m.id === id)!.state = "running";
		backend.pendingAnswers.set(id, {
			status: 409,
			body: { error: "not-pending", id, to_id: "arq", state: "running", cancelled_at: null },
		});
		await page.locator(LINE).click();
		await page.getByRole("button", { name: "Cancelar el encargo a @arq" }).click();
		await page.getByRole("button", { name: "Cancelar el encargo", exact: true }).click();
		await expect(page.locator(".mgr-act-state")).toHaveText(/trabajando/);
		await expect(page.getByRole("button", { name: /Cancelar el encargo/ })).toHaveCount(0);
	});

	test("not delivered: the foot says why, naming nothing of the project's content", async ({
		app,
		backend,
		page,
	}) => {
		backend.acpMessages.find((m) => m.id === id)!.state = "failed";
		backend.acpMessages.find((m) => m.id === id)!.note = "manager-execution-off";
		await openT(page, app);
		await page.getByRole("button", { name: /^Le escribió a Plataforma web/ }).click();
		const note = page.locator(".mgr-prov-block .acp-rs-note");
		await expect(note).toHaveText("No se entregó: sacaste la ejecución de Plataforma web.");
		backend.updateAcpMessage(id, { note: "manager-send-off" });
		await expect(note).toHaveText('No se entregó: pusiste Plataforma web en "Solo lee".');
	});

	test("«Detalle técnico» → «Abrir en el proyecto ›» opens X at the request: its kind, whole", async ({
		app,
		page,
	}) => {
		await openT(page, app);
		await page.locator(LINE).click();
		const tech = page.locator(".mgr-act-item details");
		await tech.locator("summary", { hasText: "Detalle técnico" }).click();
		await expect(tech).toContainText("@arq · tema «Destrabá el exportador antes del viernes»");
		await expect(tech).toContainText(`Mensaje #`);
		await page.getByRole("link", { name: "Abrir el encargo en Plataforma web" }).click();
		await expect(page).toHaveURL(
			new RegExp(`#/projects/${PROJECT_IDS.web}/c/${MANAGER_IDS.encargoTopic}`),
		);
		const thread = page.locator(".ps-topic .acp-chat-thread");
		await expect(thread.locator(".acp-origin-note")).toHaveText(
			"Shared Terminal · El Manager abrió este tema por un pedido tuyo",
		);
		const req = thread.locator(".acp-consult", { hasText: ENCARGO_TEXT });
		await expect(req.locator(".acp-msg-to")).toHaveText("pedido a @arq");
		// X is level 4: there the kind is data (ux-8c1 §6).
		await expect(req.locator(".acp-encargo-kind")).toHaveText(/^Consulta del Manager/);
		await expect(req.getByRole("button", { name: /Ver detalle/ })).toHaveCount(0);
		await expect(req).toBeInViewport();
		if (app.mobile) await page.getByRole("link", { name: "Volver al proyecto" }).click();
		const row = page.locator(`a.rail-conv[data-conversation="${MANAGER_IDS.encargoTopic}"]`);
		await expect(row.locator(".rail-row-sub")).toHaveText("abierto por el Manager");
		expect(app.errors).toEqual([]);
	});
});

test.describe("Manager · a request to three projects under a joint wait (8C.1)", () => {
	test.beforeEach(({ backend }) => backend.enableManager());

	test("«Esperando a 3 proyectos · 1 de 3 · hasta las 18:30»: the list, a project opened, «Consolidar ahora»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableJoint();
		await openT(page, app);
		const line = page.locator(LINE);
		await expect(line).toHaveText("Actividad: Esperando a 3 proyectos · 1 de 3 · hasta las 18:30▾");
		await expect(line).toHaveAccessibleName(
			"Actividad: Esperando a 3 proyectos · 1 de 3 · hasta las 18:30",
		);
		await expect(page.locator(".mgr-act [aria-live=polite]")).toHaveText("1 de 3");
		await line.click();
		const items = page.locator(".mgr-act-item");
		await expect(items.locator(".mgr-act-proj")).toHaveText([
			"Plataforma web",
			"App móvil",
			"Pagos",
		]);
		await expect(items.locator(".mgr-act-type")).toHaveText(["Consulta", "Consulta", "Propuesta"]);
		await expect(items.nth(1).locator(".mgr-act-state")).toHaveText("respondió");
		// Several: closed until tapped.
		await expect(page.locator(".mgr-act-detail")).toHaveCount(0);
		const app_ = items
			.nth(1)
			.getByRole("button", { name: /^App móvil Consulta respondió \d\d:\d\d$/ });
		await app_.click();
		await expect(app_).toHaveAttribute("aria-expanded", "true");
		await expect(items.nth(1).locator(".acp-encargo-text")).toHaveText(
			"¿La app lee el CSV de pagos que genera el exportador, o tiene su propio formato?",
		);
		await expect(page.locator(".mgr-act-until")).toHaveText("Espera hasta las 18:30");
		await page.getByRole("button", { name: "Consolidar ahora" }).click();
		await expect.poll(() => backend.encargoCalls.map((c) => c[0])).toEqual(["wake"]);
		await expect(line).toHaveText("Actividad: Esperando a 3 proyectos · 1 de 3▴");
		await expect(page.getByRole("button", { name: "Consolidar ahora" })).toHaveCount(0);
		expect(app.errors).toEqual([]);
	});

	test("a team waits for the person: the one amber, «Responder en Pagos ›» to its topic", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableJoint({ awaiting: true });
		await openT(page, app);
		const line = page.locator(LINE);
		await expect(line).toContainText("· 1 espera tu decisión");
		await expect(line.locator(".chip")).toHaveClass(/\btone-warn\b/);
		await line.click();
		const pagos = page.locator(".mgr-act-item").nth(2);
		await expect(pagos.locator(".mgr-act-state")).toHaveText("espera tu decisión");
		const go = pagos.getByRole("link", { name: "Responder en Pagos ›" });
		await expect(go).toHaveAttribute("href", new RegExp(`#/projects/${JOINT_PROJECTS.pagos}/c/`));
	});

	test("keyboard: Tab to the line, Enter opens it; Tab to a project, Space opens it", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "a keyboard's path");
		backend.enableJoint();
		await openT(page, app);
		await page.locator(LINE).focus();
		await page.keyboard.press("Enter");
		await expect(page.locator(LINE)).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Tab");
		const web = page.getByRole("button", { name: /^Plataforma web Consulta en cola \d\d:\d\d$/ });
		await expect(web).toBeFocused();
		await page.keyboard.press(" ");
		await expect(web).toHaveAttribute("aria-expanded", "true");
		await page.keyboard.press("Tab");
		await expect(page.getByRole("button", { name: "Cancelar el encargo a @arq" })).toBeFocused();
	});
});

test.describe("Manager · «Decisión tuya»: authorising an execution (8C.1)", () => {
	let draft = 0;
	test.beforeEach(({ backend }) => {
		backend.enableManager();
		draft = backend.enableDraft();
	});

	const REGION = "Decisión tuya: autorizar una ejecución en Facturación";

	test("the block: fixed words, the exact text whole; authorised, one line and the request in the activity", async ({
		app,
		backend,
		page,
	}) => {
		await openT(page, app);
		const block = page.getByRole("region", { name: REGION });
		await expect(block.locator(".mgr-decision-title")).toHaveText("Decisión tuya");
		await expect(block.locator(".mgr-decision-sub")).toHaveText(
			"Autorizar una ejecución · Facturación",
		);
		await expect(block.locator(".mgr-decision-terms")).toHaveText(
			"Qué autorizásQue Facturación haga lo que dice este texto.No incluyeAprobar su alcance: si el equipo abre un objetivo, lo aprobás vos en Facturación.",
		);
		await expect(block.locator(".acp-encargo-text")).toHaveText(DRAFT_TEXT);
		await expect(block.locator(".mgr-decision-foot")).toHaveText(
			"Lo autorizás vos y queda a tu nombre. Vence mañana a las 18:30.",
		);
		await block.getByRole("button", { name: "Autorizar y enviar" }).click();
		await expect.poll(() => backend.encargoCalls).toEqual([["confirm", draft]]);
		await expect(page.getByRole("region", { name: REGION })).toHaveCount(0);
		await expect(page.locator(".mgr-decision-done .acp-note-line")).toHaveText(
			/^✓ Autorizaste la ejecución · Facturación · \d\d:\d\d$/,
		);
		await expect(page.locator(LINE)).toHaveText("Actividad: Esperando a 2 proyectos · 0 de 2▾");
		await page.locator(LINE).click();
		await expect(page.locator(".mgr-act-type")).toHaveText(["Consulta", "Ejecución"]);
		expect(app.errors).toEqual([]);
	});

	test("refused when sent: the block stays with the reason and only «Descartar»", async ({
		app,
		backend,
		page,
	}) => {
		backend.draftRefusal = "manager-execution-off";
		await openT(page, app);
		const block = page.getByRole("region", { name: REGION });
		await block.getByRole("button", { name: "Autorizar y enviar" }).click();
		await expect(block.locator(".mgr-decision-refused")).toHaveText(
			"No se envió: pusiste Facturación en «Consulta y pide propuestas».",
		);
		await expect(block.locator(".mgr-decision-refused")).toHaveAttribute("role", "alert");
		await expect(block.getByRole("button")).toHaveText(["Descartar"]);
		await expect(block.locator(".acp-encargo-text")).toHaveText(DRAFT_TEXT);
	});

	test("«Descartar»: one line, its text under «Ver texto»", async ({ app, backend, page }) => {
		await openT(page, app);
		await page
			.getByRole("region", { name: REGION })
			.getByRole("button", { name: "Descartar" })
			.click();
		await expect.poll(() => backend.encargoCalls).toEqual([["discard", draft]]);
		const done = page.locator(".mgr-decision-done");
		await expect(done.locator(".acp-note-line")).toHaveText(
			"Descartaste la ejecución · Facturación",
		);
		await done.locator("summary", { hasText: "Ver texto" }).click();
		await expect(done.locator(".acp-encargo-text")).toHaveText(DRAFT_TEXT);
	});
});

test.describe("Ajustes · what it may ask and the lead (8C.1 §2.3, 8C §4.11)", () => {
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

	test("«Qué le puede encargar» only under a project it reads; saved by its «Guardar»; a failure under the field", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/manager/access");
		await expect(page.getByRole("heading", { name: "Proyectos", exact: true })).toBeVisible();
		const mode = page.getByRole("combobox", { name: "Qué le puede encargar" });
		// One: under Plataforma web (read), none under Proyecto B. «Solo lee» by default.
		await expect(mode).toHaveCount(1);
		await expect(mode.locator("option")).toHaveText([
			"Solo lee",
			"Consulta y pide propuestas",
			"También encarga ejecución, con tu confirmación",
		]);
		await expect(mode).toHaveValue("0");
		await expect(mode).toHaveAccessibleDescription(
			"«Consulta y pide propuestas»: el equipo recibe el pedido como consulta: no puede abrir un objetivo ni un trabajo nuevo por él. Que no implemente por otra vía se lo pide el encabezado. «También encarga ejecución»: además puede pedirle que haga algo, pero el pedido no sale hasta que lo autorices en la conversación.",
		);
		const save = page.locator(`[data-ctl="mode-save:${PROJECT_IDS.web}"]`);
		await expect(save).toBeHidden();
		await mode.selectOption("3");
		// Never saved on change (CMP-16).
		expect(backend.managerModeWrites).toEqual([]);
		await save.click();
		await expect.poll(() => backend.managerModeWrites).toEqual([{ [PROJECT_IDS.web]: 3 }]);
		expect(backend.managerProjectWrites).toEqual([[PROJECT_IDS.web]]);
		await expect(page.locator(".mp-mode-said")).toHaveText("Guardado");
		await expect(mode).toHaveValue("3");
		await expect(save).toBeHidden();
		// Refused: back to the saved value, the reason under the field.
		backend.managerProjectsFailure = 502;
		await mode.selectOption("2");
		await save.click();
		const error = page.locator(".mp-mode .acp-set-error");
		await expect(error).toHaveText(
			"No se guardó: el servidor respondió con un error (502). Volvé a elegir.",
		);
		await expect(mode).toHaveValue("3");
		// Reading Proyecto B: its field appears, in «Solo lee»; no mode moves.
		await page.getByRole("checkbox", { name: "Proyecto B" }).check();
		await expect(mode).toHaveCount(2);
		await expect.poll(() => backend.managerModeWrites.at(-1)).toEqual({});
		// Taken away past «Solo lee»: it comes back there.
		await page.getByRole("checkbox", { name: "Plataforma web" }).uncheck();
		await expect(page.locator(".mp-removed[role=status]")).toContainText(
			'Si lo volvés a agregar, empieza en "Solo lee".',
		);
		await page.locator(".mp-removed").getByRole("button", { name: "Deshacer" }).click();
		await expect.poll(() => backend.managerProjectWrites.at(-1)).toEqual([B, PROJECT_IDS.web]);
		await expect(page.locator(`[data-ctl="mode:${PROJECT_IDS.web}"]`)).toHaveValue("0");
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
