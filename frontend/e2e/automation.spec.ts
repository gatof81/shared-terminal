// Stage 5B (#1019 UX spec, Parte A): Ajustes › «Automatización» — the repo
// and its read line, the mode (never optimistic), the
// open waits and the record —, «Dejar de esperar», and the task's «Esperas».

import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const SETTINGS = `#/projects/${WEB}/settings`;
// #1746: the two tabs of Ajustes this spec reads.
const AUTO = `${SETTINGS}/automatizacion`;
const WAITS = `${SETTINGS}/esperas`;

type Page = import("@playwright/test").Page;
const section = (page: Page) => page.getByRole("region", { name: "Automatización" });
const waits = (page: Page) => page.getByRole("tabpanel", { name: "Esperas" });
const toTab = (page: Page, name: "General" | "Automatización" | "Esperas") =>
	page.getByRole("tab", { name }).click();

function withWaits(backend: MockBackend): void {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableWaits();
}

test.describe("Ajustes › Automatización", () => {
	test("its tab: repo, read line, mode; Esperas: the open waits and the record", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", AUTO);
		const s = section(page);
		await expect(page.getByRole("tab", { name: "Automatización" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(s).toContainText("gatof81/shared-terminal");
		await expect(s).toContainText("leyendo · última lectura hace 30 s");
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Observando/ }),
		).toBeChecked();
		// 5C: with a repo, «Activa» can be chosen.
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Activa/ }),
		).toBeEnabled();
		await toTab(page, "Esperas");
		await expect(page).toHaveURL(new RegExp(`${WAITS}$`));
		const w = waits(page);
		await expect(w.getByRole("heading", { name: "Esperas abiertas (2)" })).toBeVisible();
		const open = w.locator(".pset-list").first().locator(".pset-wait");
		await expect(open).toHaveCount(2);
		// Newest first: @qa's merge (a topic's, no task), then the task's checks on a new head.
		await expect(open.nth(0)).toContainText("merge del PR #415");
		await expect(open.nth(0)).toContainText("esperando · todavía sin leer");
		await expect(
			open.nth(0).getByRole("button", { name: "Abrir el tema donde se declaró" }),
		).toBeVisible();
		await expect(open.nth(1)).toContainText("esperando · sigue al commit eeeeeee");
		await expect(open.nth(1)).toContainText("@dev · tarea #21 · ⎇ oauth-callback");
		const log = w.locator(".pset-list").nth(1).locator(".pset-wait");
		await expect(log).toHaveCount(3);
		await expect(log.nth(1)).toContainText("checks del PR #409 · fallaron (2 de 5)");
		await expect(log.nth(1)).toContainText("se cumplió · se habría entregado a @dev");
		await expect(log.nth(2)).toContainText("cancelada: la canceló @dev");
		await expect(log.nth(0)).toContainText("venció sin resultado (24 h)");
		// «Tarea ›» is a link (CMP-2, #327), 44 px tall on a phone, and opens the task's detail.
		const go = open.nth(1).getByRole("button", { name: "Abrir la tarea #21" });
		await expect(go).toHaveClass(/acp-inbox-link/);
		if ((page.viewportSize()?.width ?? 0) <= 768)
			expect((await go.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		await go.click();
		await expect(page).toHaveURL(new RegExp(`#/projects/${WEB}/tasks/21$`));
	});

	// #328: on a phone a wait is what + [Tarea ›][⋯] on one line, then its state and
	// who/where each at the row's whole width — never a text column halved beside the buttons.
	for (const [width, size] of [
		[390, "large"],
		[360, "xlarge"],
	] as const) {
		test(`a phone at ${width} px with ${size}: the wait rows stack, nothing overflows`, async ({
			app,
			backend,
			page,
		}) => {
			test.skip((page.viewportSize()?.width ?? 0) > 768, "the phone's layout");
			await page.setViewportSize({ width, height: 844 });
			await page.addInitScript((v) => localStorage.setItem("st:text-size", v), size);
			withWaits(backend);
			await app.login("alice", WAITS);
			const rows = waits(page).locator(".pset-wait");
			await expect(rows).toHaveCount(5);
			for (const row of await rows.all()) {
				const box = (sel: string) => row.locator(sel).first().boundingBox();
				const [r, what, acts, sub] = await Promise.all([
					row.boundingBox(),
					box(".pset-wait-what"),
					box(".pset-acts"),
					box(".pset-wait-sub"),
				]);
				if (!r || !what || !acts || !sub) throw new Error("a wait row without its parts");
				// The actions sit on the title's line, at the row's end.
				expect(acts.y).toBeLessThan(what.y + what.height);
				expect(Math.abs(acts.x + acts.width - (r.x + r.width))).toBeLessThanOrEqual(1);
				// The rest starts at the row's left edge, under the title and the actions.
				expect(Math.abs(sub.x - r.x)).toBeLessThanOrEqual(1);
				expect(sub.y).toBeGreaterThanOrEqual(
					Math.max(what.y + what.height, acts.y + acts.height) - 1,
				);
			}
			expect(
				await page.evaluate(
					() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
				),
			).toBeLessThanOrEqual(0);
			const scroll = page.locator(".pset-scroll");
			expect(await scroll.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
		});
	}

	test("the mode changes with the server's answer, never before it", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", AUTO);
		const s = section(page);
		await s
			.getByRole("group", { name: "Estado" })
			.getByRole("radio", { name: /Apagada/ })
			.click();
		await expect(page.getByText("Automatización: apagada")).toBeVisible();
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Apagada/ }),
		).toBeChecked();
		await expect(s).toContainText("sin leer: la automatización está apagada");
		expect(backend.automationWrites).toContainEqual({ projectId: WEB, automation: "off" });
		// The open waits say they are not read.
		await toTab(page, "Esperas");
		await expect(waits(page).locator(".pset-wait").first()).toContainText(
			"sin leer: automatización apagada",
		);
	});

	// #526 (ux-detalle §4.4): Continuidad, right after «Estado»; the backend's cap and
	// the use of the last 24 h; the record's continuations, delivered or not, with why.
	test("Continuidad: the chosen mode and what limits it, the cap and the last 24 h, the record's continuations", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		backend.enableContinuity();
		await app.login("alice", WAITS);
		// The record: a delivered one, an observed one, one held for no progress.
		const log = waits(page).locator(".pset-list").nth(1).locator(".pset-wait");
		await expect(log.filter({ hasText: "seguir con #22" })).toContainText(
			"@dev · seguir con #22 «",
		);
		await expect(log.filter({ hasText: "seguir con #22" })).toContainText(
			"se habría entregado (observando)",
		);
		await expect(log.filter({ hasText: "retenida: sin avances" })).toContainText(
			"terminó lo anterior y es su próxima tarea lista",
		);
		await expect(log.filter({ hasText: "entregada" }).first()).toBeVisible();
		await expect(
			log
				.filter({ hasText: "retenida: sin avances" })
				.getByRole("button", { name: "Abrir la tarea #21" }),
		).toBeVisible();
		await toTab(page, "Automatización");
		const s = section(page);
		const cont = s.getByRole("group", { name: "Continuidad" });
		await expect(cont.getByRole("radio", { name: /Activa/ })).toBeChecked();
		// The automation observes: the chosen «Activa» only observes, and says so on its row.
		await expect(cont).toContainText("Ahora solo observa: la Automatización está en Observando.");
		await expect(cont).toContainText(
			"Solo tareas bajo un alcance que aprobaste, nunca después de una ejecución interrumpida.",
		);
		await expect(cont).toContainText(
			"Hasta 20 por agente en las últimas 24\u00a0h; las que pasan el tope quedan en Pendientes.",
		);
		await expect(cont).toContainText("Últimas 24\u00a0h: @dev 3 de 20");
		// Never optimistic: the server's answer moves the radio, and a toast says it.
		await cont.getByRole("radio", { name: /Apagada/ }).click();
		await expect(page.getByText("Continuidad: apagada")).toBeVisible();
		await expect(cont.getByRole("radio", { name: /Apagada/ })).toBeChecked();
		// Off: no limit to say.
		await expect(cont).not.toContainText("Ahora solo observa");
		expect(backend.automationWrites).toContainEqual({ projectId: WEB, continuation: "off" });
	});

	test("without a repo: say it, offer it, and «Observando» waits for it", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", WAITS);
		await expect(waits(page)).toContainText("Ninguna espera abierta.");
		await expect(waits(page)).toContainText("Nada registrado en los últimos 30 días.");
		await toTab(page, "Automatización");
		const s = section(page);
		await expect(s).toContainText("Sin repositorio: los agentes no pueden declarar esperas.");
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Apagada/ }),
		).toBeChecked();
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Observando/ }),
		).toBeDisabled();
		await expect(s).toContainText("Definí el repositorio primero.");
		await s.getByRole("button", { name: "Definir el repositorio" }).click();
		const field = s.getByLabel("Repositorio (owner/nombre)");
		await expect(field).toBeFocused();
		await field.fill("https://github.com/x");
		await s.getByRole("button", { name: "Guardar" }).click();
		await expect(s).toContainText("Escribí owner/nombre, por ejemplo gatof81/shared-terminal.");
		expect(backend.automationWrites).toEqual([]);
		await field.fill("gatof81/shared-terminal");
		await s.getByRole("button", { name: "Guardar" }).click();
		await expect(s).toContainText("gatof81/shared-terminal");
		await expect(
			s.getByRole("group", { name: "Estado" }).getByRole("radio", { name: /Observando/ }),
		).toBeEnabled();
		expect(backend.automationWrites).toEqual([{ projectId: WEB, repo: "gatof81/shared-terminal" }]);
	});

	test("a new repo with open waits asks first: they are cancelled", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", AUTO);
		const s = section(page);
		await s.getByRole("button", { name: "Cambiar el repositorio gatof81/shared-terminal" }).click();
		await s.getByLabel("Repositorio (owner/nombre)").fill("gatof81/otro");
		await s.getByRole("button", { name: "Guardar" }).click();
		const dialog = page.getByRole("dialog", { name: "¿Cambiar el repositorio?" });
		await expect(dialog).toContainText(
			"Las 2 esperas abiertas son del repositorio anterior y se cancelan.",
		);
		await dialog.getByRole("button", { name: "Cambiar" }).click();
		await expect(page.getByText(/^Repositorio: gatof81\/otro/)).toBeVisible();
		await toTab(page, "Esperas");
		await expect(waits(page).getByRole("heading", { name: "Esperas abiertas (0)" })).toBeVisible();
		await expect(waits(page).locator(".pset-list .pset-wait").first()).toContainText(
			"cancelada: cambió el repositorio",
		);
	});

	test("deploy source (#338): disabled without a repo; server saves on choosing; GitHub asks its environment, and confirms when it cancels open deploy waits", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", AUTO);
		let s = section(page);
		const deploy = () => s.getByRole("group", { name: "Cómo se verifica un deploy" });
		await expect(deploy().getByRole("radio", { name: /No configurado/ })).toBeChecked();
		await expect(deploy().getByRole("radio", { name: /Este servidor/ })).toBeDisabled();
		await expect(deploy().getByRole("radio", { name: /GitHub Deployments/ })).toBeDisabled();
		await expect(deploy()).toContainText("Definí el repositorio primero.");

		withWaits(backend);
		await page.reload();
		s = section(page);
		await deploy()
			.getByRole("radio", { name: /Este servidor/ })
			.check();
		await expect(page.getByText("Deploy: Este servidor.")).toBeVisible();
		await expect(deploy().getByRole("radio", { name: /Este servidor/ })).toBeChecked();
		expect(backend.automation.get(WEB)?.deploy).toEqual({ source: "server", env: null });

		// GitHub: the form opens with the focus; nothing is saved until Guardar; Cancelar goes back.
		await deploy()
			.getByRole("radio", { name: /GitHub Deployments/ })
			.check();
		const env = deploy().getByLabel("Environment", { exact: true });
		await expect(env).toBeFocused();
		await deploy().getByRole("button", { name: "Guardar" }).click();
		await expect(deploy()).toContainText(
			"Escribí el nombre del environment (hasta 64 caracteres).",
		);
		await deploy().getByRole("button", { name: "Cancelar" }).click();
		await expect(deploy().getByRole("radio", { name: /Este servidor/ })).toBeChecked();
		await expect(deploy().getByRole("radio", { name: /Este servidor/ })).toBeFocused();
		expect(backend.automation.get(WEB)?.deploy).toEqual({ source: "server", env: null });

		// An open deploy wait: the change cancels it, so it asks first.
		const open = backend.waits.find((w) => w.projectId === WEB && w.state === "open");
		if (!open) throw new Error("no open wait in the mock");
		Object.assign(open, { kind: "deploy", ref: "e".repeat(40) });
		await page.reload();
		s = section(page);
		await deploy()
			.getByRole("radio", { name: /GitHub Deployments/ })
			.check();
		await env.fill("production");
		await deploy().getByRole("button", { name: "Guardar" }).click();
		const dialog = page.getByRole("dialog", { name: "¿Cambiar cómo se verifica un deploy?" });
		await expect(dialog).toContainText("Se cancela 1 espera de deploy abierta.");
		await dialog.getByRole("button", { name: "Cambiar y cancelar 1 espera" }).click();
		await expect(page.getByText("Deploy: GitHub · production.")).toBeVisible();
		await expect(deploy()).toContainText("Environment:production");
		await expect(deploy().getByRole("button", { name: "Cambiar el environment" })).toBeFocused();
		// The saved environment hangs from the GitHub row's text, not from the fieldset's edge.
		const left = (sel: string) =>
			deploy()
				.locator(sel)
				.first()
				.evaluate((n) => n.getBoundingClientRect().left);
		const textLeft = await deploy()
			.locator(".pset-auto-mode", { hasText: "GitHub Deployments" })
			.locator(".pset-auto-mode-text")
			.evaluate((n) => n.getBoundingClientRect().left);
		expect(Math.abs((await left(".pset-auto-mode-extra > :first-child")) - textLeft)).toBeLessThan(
			1,
		);
		await expect(deploy().locator("code", { hasText: "st wait deploy" })).toBeVisible();
		expect(backend.automation.get(WEB)?.deploy).toEqual({ source: "github", env: "production" });
		expect(open.state).toBe("cancelled");
	});

	test("Acceso a GitHub (#335): folded when all is available; «Probar acceso» busy, then the rows say what to do; no answer keeps the last result; never tested", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", AUTO);
		const s = section(page);
		const box = s.locator(".pset-auto-access");
		await expect(box.locator(".pset-auto-access-head")).toContainText(
			/^6 de 6 disponibles · Probado \d\d:\d\d/,
		);
		// All available: the list folds into «Ver detalle».
		await expect(box.locator("details > summary", { hasText: "Ver detalle" })).toBeVisible();
		await expect(box.getByText("Repositorio visible")).toBeHidden();

		// A missing permission, checks through Actions: the list opens with what to do.
		backend.probeItems = [
			{ key: "repo", state: "available" },
			{ key: "pulls", state: "available" },
			{ key: "actions", state: "available" },
			{ key: "checks", state: "via-actions" },
			{ key: "statuses", state: "missing-permission", permission: "Commit statuses" },
			{ key: "protection", state: "available" },
			{ key: "deployments", state: "not-configured" },
		];
		let release = () => {};
		backend.probeGate = new Promise<void>((r) => {
			release = r;
		});
		const btn = box.getByRole("button", { name: "Probar acceso" });
		await btn.click();
		await expect(box).toContainText("Probando acceso…");
		await expect(btn).toBeDisabled();
		await expect(btn).toHaveAttribute("aria-busy", "true");
		release();
		await expect(box.locator(".pset-auto-access-head")).toContainText(
			"5 de 6 disponibles · Probado",
		);
		await expect(box.locator('[aria-live="polite"]')).toHaveText(
			"Acceso probado: 5 de 6 disponibles.",
		);
		await expect(box).toContainText("vía Actions");
		await expect(box).toContainText(
			"El token no ve los checks directamente; se leen de los jobs de Actions. Lo que no sea de Actions no se ve.",
		);
		await expect(box).toContainText("falta permiso: Commit statuses");
		await expect(box).toContainText(
			"Agregá el permiso de lectura “Commit statuses” al token en GitHub › Settings › Fine-grained tokens.",
		);
		await expect(btn).toBeEnabled();

		// GitHub does not answer: the rows stay, the summary says it with the last time.
		backend.probeGate = null;
		backend.probeUnreachable = true;
		await btn.click();
		await expect(box.locator(".pset-auto-access-head")).toContainText(
			/No se pudo probar el acceso: GitHub no respondió\. Último resultado: \d\d:\d\d\./,
		);
		await expect(box).toContainText("falta permiso: Commit statuses");
	});

	test("Acceso a GitHub: never tested, and without a repo", async ({ app, backend, page }) => {
		withWaits(backend);
		backend.access.set(WEB, {
			projectId: WEB,
			testedAt: null,
			items: ["repo", "pulls", "actions", "checks", "statuses", "protection", "deployments"].map(
				(key) => ({
					key,
					state: "untested",
				}),
			),
			failedAt: null,
			testing: false,
		});
		await app.login("alice", AUTO);
		const box = section(page).locator(".pset-auto-access");
		await expect(box).toContainText("Sin probar");
		await expect(box.getByText("sin probar").first()).toBeVisible();
		await expect(box.locator("details")).toHaveCount(0);
		backend.setAutomation(WEB, { repo: null });
		await expect(box).toHaveText("Acceso a GitHubDefiní el repositorio para probar el acceso.");
	});

	test("no token: the read line leads to Secretos with the name written", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		backend.automation.set(WEB, {
			automation: "observe",
			repo: "gatof81/shared-terminal",
			deploy: { source: null, env: null },
			read: { state: "unreadable", reason: "no-token", since: null, lastReadAt: null },
		});
		await app.login("alice", WAITS);
		await expect(waits(page).locator(".pset-wait").first()).toContainText(
			"sin leer: falta el secreto ST_GITHUB_TOKEN",
		);
		await toTab(page, "Automatización");
		const s = section(page);
		await expect(s).toContainText("no se puede leer: falta el secreto ST_GITHUB_TOKEN");
		await s.getByRole("button", { name: "Agregarlo en Secretos ›" }).click();
		// #1746: Secretos is in General — the tab first, then the form open.
		await expect(page).toHaveURL(new RegExp(`${SETTINGS}$`));
		await expect(page.getByRole("tab", { name: "General" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		const form = page.getByRole("form", { name: "Agregar secreto" });
		await expect(form.getByRole("textbox", { name: "Nombre" })).toHaveValue("ST_GITHUB_TOKEN");
		await expect(form.getByLabel("Valor", { exact: true })).toBeFocused();
	});

	test("«Dejar de esperar» asks, then the row goes to the record", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", WAITS);
		const s = waits(page);
		const row = s.locator('.pset-wait[data-wait="5"]').first();
		await row.getByRole("button", { name: "Acciones de la espera: merge del PR #415" }).click();
		await page.getByRole("menuitem", { name: "Dejar de esperar…" }).click();
		const dialog = page.getByRole("alertdialog", { name: "¿Dejar de esperar merge del PR #415?" });
		await expect(dialog).toContainText(
			"@qa no va a recibir el resultado. Puede volver a declararla.",
		);
		await dialog.getByRole("button", { name: "Dejar de esperar" }).click();
		await expect(s.getByRole("heading", { name: "Esperas abiertas (1)" })).toBeVisible();
		await expect(s.locator(".pset-list").nth(1)).toContainText("cancelada: la cancelaste");
		expect(backend.automationWrites).toEqual([{ cancel: 5 }]);
	});

	// #1746: the record shows its ten newest; «Ver 20 más» adds from what was
	// read, then reads the next page; past the last row the button goes.
	test("the record: ten rows, «Ver 20 más» from what was read, then the next page", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		const closed = backend.waits.find((w) => w.projectId === WEB && w.state !== "open")!;
		const before = backend.waits.filter((w) => w.projectId === WEB && w.state !== "open").length;
		for (let i = 0; i < 35 - before; i++) backend.waits.push({ ...closed, id: 100 + i });
		backend.automationLogPage = 30;
		await app.login("alice", WAITS);
		const log = waits(page).locator(".pset-list").nth(1).locator(".pset-wait");
		await expect(log).toHaveCount(10);
		await expect(log.first()).toHaveAttribute("data-wait", String(100 + 35 - before - 1));
		const more = waits(page).getByRole("button", { name: "Ver 20 más" });
		const reads = () =>
			backend.requests.filter((r) => r.path.startsWith(`/acp/projects/${WEB}/automation?before=`));
		await more.click();
		await expect(log).toHaveCount(30);
		expect(reads()).toHaveLength(0);
		// What was read is shown: the same button reads the next page.
		await more.click();
		await expect(log).toHaveCount(35);
		expect(reads()).toHaveLength(1);
		await expect(more).toHaveCount(0);
		await expect(
			waits(page).getByRole("heading", { name: "Registro · últimos 30 días" }),
		).toBeFocused();
		expect(app.errors).toEqual([]);
	});
});

test.describe("the task's «Esperas»", () => {
	test("open ones, GitHub's link from the repo, the closed ones folded", async ({
		app,
		backend,
		page,
	}) => {
		withWaits(backend);
		await app.login("alice", `#/projects/${WEB}/tasks/21`);
		const s = page
			.locator(".tb-sec")
			.filter({ has: page.getByRole("heading", { name: "Esperas" }) });
		await expect(s.locator(".tb-ext-row")).toHaveCount(1);
		// «qué · @agente» on the first line, the state as prose on the second.
		await expect(s.locator(".tb-ext-what")).toHaveText("checks del PR #412 · @dev");
		await expect(s.locator(".tb-ext-line")).toHaveText("esperando · sigue al commit eeeeeee");
		await expect(
			s.getByRole("link", { name: "checks del PR #412 en GitHub (pestaña nueva)" }),
		).toHaveAttribute("href", "https://github.com/gatof81/shared-terminal/pull/412");
		const fold = s.getByRole("button", { name: "2 esperas anteriores" });
		await expect(fold).toHaveAttribute("aria-expanded", "false");
		await fold.click();
		await expect(s.locator(".tb-ext-row")).toHaveCount(3);
		await expect(s).toContainText("fallaron (2 de 5)");
		// Between Enlaces and Historial.
		const heads = await page.locator(".tb-sec-h").allTextContents();
		expect(heads.indexOf("Esperas")).toBe(heads.indexOf("Enlaces") + 1);
		expect(heads.indexOf("Historial")).toBe(heads.indexOf("Esperas") + 1);
		// «Dejar de esperar» from its ⋯: the frame closes it here.
		await s.getByRole("button", { name: "Acciones de la espera: checks del PR #412" }).click();
		await page.getByRole("menuitem", { name: "Dejar de esperar…" }).click();
		await page.getByRole("alertdialog").getByRole("button", { name: "Dejar de esperar" }).click();
		// Unfolded, the button says how to fold them (#1034 NIT); the cancelled one joined them.
		await expect(s.getByRole("button", { name: "Ocultar esperas anteriores" })).toBeVisible();
		await expect(s.locator(".tb-ext-row")).toHaveCount(3);
	});
});

// QA on #1034: the repo's trigger cancels the open waits in its statement; the
// backend announces each with a `wait` frame (#1042). The card and the detail
// follow those frames — no re-read, as when another tab changed the repo.
test.describe("a new repo cancels the open waits everywhere", () => {
	const taskReads = (backend: MockBackend) =>
		backend.requests.filter((r) => /^\/acp\/tasks(\?|\/|$)/.test(r.path)).length;

	test("the card stops saying it waits", async ({ app, backend, page }) => {
		withWaits(backend);
		// Only its wait, so the wait is the card's one word (running would come first).
		const t21 = backend.acpTasks.find((t) => t.id === 21)!;
		t21.activity = t21.activity.filter((a) => a.kind === "externalWait");
		await app.login("alice", `#/projects/${WEB}/tasks`);
		const word = page.locator('.tb-card[data-task="21"] .tb-word');
		await expect(word).toHaveText("espera checks del PR #412");
		const before = taskReads(backend);
		backend.setAutomation(WEB, { repo: "gatof81/otro" });
		await expect(word).not.toHaveText("espera checks del PR #412");
		expect(taskReads(backend)).toBe(before);
	});

	test("the detail's open wait goes to the record", async ({ app, backend, page }) => {
		withWaits(backend);
		await app.login("alice", `#/projects/${WEB}/tasks/21`);
		const s = page
			.locator(".tb-sec")
			.filter({ has: page.getByRole("heading", { name: "Esperas" }) });
		const actions = s.getByRole("button", {
			name: "Acciones de la espera: checks del PR #412",
		});
		await expect(actions).toBeVisible();
		await expect(s.getByRole("button", { name: "2 esperas anteriores" })).toBeVisible();
		const before = taskReads(backend);
		backend.setAutomation(WEB, { repo: "gatof81/otro" });
		await expect(actions).toHaveCount(0);
		await expect(s.getByRole("button", { name: "3 esperas anteriores" })).toBeVisible();
		expect(taskReads(backend)).toBe(before);
	});
});

// #337 (@designer #7200): an open wait says how long it waits and when it
// expires; «Detalle ▾» opens in place what the row does not say.
test.describe("Ajustes › Esperas: time and detail (#337)", () => {
	const iso = (sec: number) =>
		new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

	function detailWaits(backend: MockBackend): void {
		withWaits(backend);
		const w = (id: number) => backend.waits.find((x) => x.id === id)!;
		Object.assign(w(4), { total: 7, passed: 4, failed: 1, skipped: 2 });
		Object.assign(w(5), {
			expiresAt: iso(3600),
			readError: `GraphQL: ${"Resource not accessible by integration. ".repeat(12)}`,
		});
		backend.waits.push({
			...w(2),
			id: 6,
			ref: "420",
			outcome: "success",
			failed: 0,
			total: null,
			delivery: "held",
			deliveryNote: null,
			heldReason: "no-recipient",
			heldDetail: "agent-left",
			closedAt: iso(1500),
		} as (typeof backend.waits)[number]);
	}

	test("the row: since when and when it expires, the warn tone under an hour; the detail, open and closed", async ({
		app,
		backend,
		page,
	}) => {
		detailWaits(backend);
		await app.login("alice", WAITS);
		const s = waits(page);
		const checks = s.locator('.pset-wait[data-wait="4"]').first();
		const merge = s.locator('.pset-wait[data-wait="5"]').first();
		await expect(checks.locator(".pset-wait-sub")).toHaveText(
			"@dev · tarea #21 · ⎇ oauth-callback · desde hace 7 min · vence mañana 10:10",
		);
		const due = merge.locator(".pset-wait-due");
		await expect(due).toHaveText("vence 11:00");
		expect(await due.evaluate((e) => getComputedStyle(e).color)).toBe("rgb(227, 179, 65)");
		await expect(checks.locator(".pset-wait-due")).not.toHaveClass(/tone-warn/);
		// Closed by default; a button with aria-expanded and aria-controls.
		const btn = checks.getByRole("button", { name: "Detalle" });
		await expect(btn).toHaveAttribute("aria-expanded", "false");
		const dl = checks.locator(".pset-wait-detail");
		await expect(dl).toBeHidden();
		expect(await btn.getAttribute("aria-controls")).toBe(await dl.getAttribute("id"));
		if ((page.viewportSize()?.width ?? 0) <= 768)
			expect((await btn.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
		await btn.click();
		await expect(btn).toHaveAttribute("aria-expanded", "true");
		await expect(btn).toHaveText("Ocultar detalle ▴");
		await expect(dl.locator("dt")).toHaveText(["Commit", "Desde", "Vence", "Checks"]);
		await expect(dl.locator("dd")).toHaveText([
			"aaaaaaa → eeeeeee (sigue al último commit)",
			"31 oct, 10:23",
			"1 nov, 10:10",
			"pasaron 4 · fallaron 1 · salteados 2 (de 7)",
		]);
		await expect(dl.locator("dd a").first()).toHaveAttribute(
			"href",
			`https://github.com/gatof81/shared-terminal/commit/${"a".repeat(40)}`,
		);
		// Redrawn with new data, it stays open.
		const four = backend.waits.find((x) => x.id === 4)!;
		Object.assign(four, { passed: 5, failed: 0 });
		backend.pushWait(four);
		const redrawn = s.locator('.pset-wait[data-wait="4"] .pset-wait-detail').first();
		await expect(redrawn.locator("dd").last()).toHaveText("pasaron 5 · salteados 2 (de 7)");
		await expect(redrawn).toBeVisible();
		// An unknown answer from GitHub: raw, in mono, cut at 300.
		await merge.getByRole("button", { name: "Detalle" }).click();
		const raw = merge.locator(".pset-wait-detail dd").last();
		await expect(merge.locator(".pset-wait-detail dt").last()).toHaveText("Respuesta de GitHub");
		expect((await raw.textContent())?.length).toBe(301);
		// The record: «Cerró» in place of «Vence», no «desde hace» in the row; the held one's delivery.
		const held = s.locator('.pset-wait[data-wait="6"]').first();
		await expect(held).not.toContainText("desde hace");
		await held.getByRole("button", { name: "Detalle" }).click();
		await expect(held.locator(".pset-wait-detail dt")).toHaveText([
			"Commit",
			"Desde",
			"Cerró",
			"Entrega",
		]);
		await expect(held.locator(".pset-wait-detail dd").last()).toHaveText(
			"@dev ya no está en el proyecto.",
		);
		await held.getByRole("button", { name: "Ocultar detalle" }).click();
		await expect(held.locator(".pset-wait-detail")).toBeHidden();
		expect(app.errors).toEqual([]);
	});

	test("a phone at 360 px with «Muy grande»: each label over its value, nothing overflows", async ({
		app,
		backend,
		page,
	}) => {
		test.skip((page.viewportSize()?.width ?? 0) > 768, "the phone's layout");
		await page.setViewportSize({ width: 360, height: 844 });
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		detailWaits(backend);
		await app.login("alice", WAITS);
		const s = waits(page);
		for (const id of [4, 5, 6]) {
			const row = s.locator(`.pset-wait[data-wait="${id}"]`).first();
			await row.getByRole("button", { name: "Detalle" }).click();
		}
		// The bottom line breaks only between data: each one on a single line.
		const parts = s.locator(".pset-wait-line .pset-wait-part");
		expect(await parts.count()).toBeGreaterThan(0);
		for (const part of await parts.all())
			expect(
				await part.evaluate((e) => e.getClientRects().length),
				(await part.textContent()) ?? "",
			).toBe(1);
		const dl = s.locator('.pset-wait[data-wait="4"] .pset-wait-detail').first();
		const [dt, dd] = await Promise.all([
			dl.locator("dt").first().boundingBox(),
			dl.locator("dd").first().boundingBox(),
		]);
		expect(dd!.y).toBeGreaterThanOrEqual(dt!.y + dt!.height - 1);
		expect(
			await page.evaluate(
				() => document.documentElement.scrollWidth - document.documentElement.clientWidth,
			),
		).toBeLessThanOrEqual(0);
		const scroll = page.locator(".pset-scroll");
		expect(await scroll.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
		expect(app.errors).toEqual([]);
	});
});
