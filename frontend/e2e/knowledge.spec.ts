// «Conocimiento» (Etapa 6, #527, ux-detalle §1): the rail's fourth page in
// a 2×2 grid, whole at 360 px and 125 %; the list with its fixed line, its
// rows of two lines (state, category, global, author and verification,
// external origin), its count, its states and the live frames.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, type MockKnowledge, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const KN = `#/projects/${WEB}/knowledge`;
const rows = (page: Page) => page.locator(".kn-row");

let next = 1;
function entry(backend: MockBackend, k: Partial<MockKnowledge> & { title: string }): MockKnowledge {
	const at = k.updatedAt ?? "2026-12-12T10:14:00Z";
	const e: MockKnowledge = {
		id: next++,
		projectId: WEB,
		text: "Texto.",
		category: "decision",
		state: "current",
		author: "owner",
		verifiedBy: "owner",
		verifiedAt: at,
		external: false,
		supersededBy: null,
		createdAt: at,
		version: 1,
		...k,
		updatedAt: at,
	};
	backend.knowledge.push(e);
	return e;
}

function seed(backend: MockBackend): void {
	entry(backend, {
		title: "El deploy se verifica con «Este servidor»",
		updatedAt: "2026-12-12T10:14:00Z",
	});
	entry(backend, {
		title: "Los e2e corren en la imagen de Playwright, no en el host",
		projectId: null,
		category: "procedure",
		author: "qa",
		updatedAt: "2026-12-10T09:00:00Z",
	});
	entry(backend, {
		title: "El puerto 3001 lo usa el backend de desarrollo",
		category: "fact",
		author: "dev",
		verifiedBy: "qa",
		updatedAt: "2026-12-09T09:00:00Z",
	});
	entry(backend, {
		title: "El token de GitHub no lee Deployments en este repo",
		category: "known-issue",
		state: "unverified",
		author: "arq",
		verifiedBy: null,
		verifiedAt: null,
		external: true,
		updatedAt: "2026-12-08T09:00:00Z",
	});
	// Not in the default view (live: current and unverified).
	entry(backend, { title: "Una vieja", state: "invalidated", updatedAt: "2026-12-01T09:00:00Z" });
	// Another project's: never listed here.
	entry(backend, { title: "De otro proyecto", projectId: "otro" });
}

test.describe("Conocimiento", () => {
	test.beforeEach(({ backend }) => {
		backend.enableConversations();
		next = 1;
	});

	for (const size of ["normal", "xlarge"] as const)
		test(`the rail: four pages in 2×2, whole at 360 px (${size})`, async ({ app, page }) => {
			if (app.mobile) await page.setViewportSize({ width: 360, height: 760 });
			if (size === "xlarge")
				await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
			await app.login("alice", `#/projects/${WEB}`);
			const links = page.locator(".rail-pages .rail-page");
			await expect(links).toHaveText(["Tablero", "Biblioteca", "Guardados", "Conocimiento"]);
			const check = async () => {
				const boxes = await links.evaluateAll((as) =>
					as.map((a) => {
						const r = a.getBoundingClientRect();
						const label = a.querySelector<HTMLElement>(".rail-page-label")!;
						return {
							x: Math.round(r.x),
							y: Math.round(r.y),
							h: r.height,
							cut: label.scrollWidth > label.clientWidth,
						};
					}),
				);
				// Two rows of two: Tablero · Biblioteca / Guardados · Conocimiento.
				expect(boxes[0]!.y).toBe(boxes[1]!.y);
				expect(boxes[2]!.y).toBe(boxes[3]!.y);
				expect(boxes[2]!.y).toBeGreaterThan(boxes[0]!.y);
				expect(boxes[0]!.x).toBe(boxes[2]!.x);
				for (const b of boxes) {
					expect(b.cut).toBe(false);
					expect(b.h).toBeGreaterThanOrEqual(app.mobile ? 44 : 40);
				}
			};
			await check();
		});

	test("from the rail: the fixed line, rows of two lines, the count", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator(".rail-knowledge-row").click();
		await expect(page).toHaveURL(new RegExp(`${KN}$`));
		await expect(page.locator("#ps-knowledge-title")).toHaveText("Conocimiento");
		await expect(page.locator(".rail-knowledge-row")).toHaveAttribute("aria-current", "page");
		await expect(page.locator(".kn-informs")).toHaveText(
			"El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.",
		);
		await expect(page.locator(".kn-count")).toHaveText("4 entradas");
		await expect(rows(page).locator(".kn-title")).toHaveText([
			"El deploy se verifica con «Este servidor»",
			"Los e2e corren en la imagen de Playwright, no en el host",
			"El puerto 3001 lo usa el backend de desarrollo",
			"El token de GitHub no lee Deployments en este repo",
		]);
		await expect(rows(page).locator(".kn-line2")).toHaveText([
			"vigente · decisión · escrita por vos",
			"vigente · procedimiento · global · de @qa · verificada por vos",
			"vigente · hecho · de @dev · verificada por @qa",
			"por verificar · problema conocido · de @arq · origen externo",
		]);
		await expect(rows(page).first().locator(".kn-date")).toHaveText("12 dic");
		await expect(rows(page).last().locator(".chip")).toHaveClass(/tone-warn/);
		await expect(rows(page).first().locator(".kn-open")).toHaveAccessibleName(
			"El deploy se verifica con «Este servidor», vigente, decisión, escrita por vos, 12 de diciembre",
		);
	});

	test("empty, error with «Reintentar», and an entry written elsewhere enters live", async ({
		app,
		backend,
		page,
	}) => {
		backend.knowledgeFailure = 502;
		await app.login("alice", KN);
		await expect(page.locator(".state-card h3")).toHaveText("No se pudo leer el conocimiento");
		await expect(page.locator(".state-card p")).toHaveText(
			"El servidor respondió con un error (502). Reintentá en unos segundos.",
		);
		backend.knowledgeFailure = 0;
		await page.getByRole("button", { name: "Reintentar" }).click();
		await expect(page.locator(".files-state-empty p")).toHaveText(
			"Todavía no hay conocimiento en este proyecto. Lo que se guarde acá lo consultan los agentes del proyecto; lo global, los de todos.",
		);
		const k = entry(backend, {
			title: "Los agentes leen esto",
			author: "dev",
			state: "unverified",
			verifiedBy: null,
		});
		backend.pushAcp({ type: "knowledge", knowledge: backend.knowledgeView(k) });
		await expect(rows(page).locator(".kn-title")).toHaveText(["Los agentes leen esto"]);
		await expect(page.locator(".kn-count")).toHaveText("1 entrada");
		backend.pushAcp({ type: "knowledge", purged: { id: k.id, projectId: WEB } });
		await expect(rows(page)).toHaveCount(0);
	});

	test("the header at 125 %: the title whole (and on the column's edge), Estado's value whole", async ({
		app,
		backend,
		page,
	}) => {
		if (app.mobile) await page.setViewportSize({ width: 360, height: 760 });
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
		seed(backend);
		await app.login("alice", KN);
		await expect(rows(page)).toHaveCount(4);
		const title = page.locator(".kn-head .pv-title");
		await expect(title).toHaveText("Conocimiento");
		const cut = (sel: string) => page.locator(sel).evaluate((e) => e.scrollWidth > e.clientWidth);
		expect(await cut(".kn-head .pv-title")).toBe(false);
		// The select fits its value: the text's width plus its arrow.
		const fits = (sel: string) =>
			page.locator(sel).evaluate((e) => {
				const s = e as HTMLSelectElement;
				const ctx = document.createElement("canvas").getContext("2d")!;
				const cs = getComputedStyle(s);
				ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
				const text = ctx.measureText(s.selectedOptions[0]!.text).width;
				return s.clientWidth >= text + Number.parseFloat(cs.paddingLeft) + 16;
			});
		if (app.mobile) {
			await page.getByRole("button", { name: "Filtros" }).click();
			const sheet = page.getByRole("dialog", { name: "Filtros" });
			await expect(sheet.getByLabel("Estado")).toHaveValue("");
			expect(await fits(".kn-sheet label:has-text('Estado') select")).toBe(true);
		} else {
			expect(await fits(".kn-filters label:has-text('Estado') select")).toBe(true);
			// One edge for the header and the column under it (#531).
			const head = await title.boundingBox();
			const col = await page.locator(".kn-col").boundingBox();
			expect(Math.abs(head!.x - col!.x)).toBeLessThanOrEqual(2);
		}
	});

	test("filters in the address: state, search with its match in bold, «Quitar filtros», «Ver reemplazadas e invalidadas»", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", KN);
		await expect(rows(page)).toHaveCount(4);
		await page.getByRole("button", { name: "Ver reemplazadas e invalidadas (1)" }).click();
		await expect(page).toHaveURL(new RegExp(`${KN}\\?state=all$`));
		await expect(rows(page)).toHaveCount(5);
		await expect(page.locator(".kn-count")).toHaveText("5 entradas");
		if (!app.mobile) {
			await page.locator(".kn-filters").getByLabel("Estado").selectOption("unverified");
			await expect(rows(page).locator(".kn-title")).toHaveText([
				"El token de GitHub no lee Deployments en este repo",
			]);
			await expect(page.locator(".kn-count")).toHaveText("1 de 5 entradas");
		}
		await page.getByRole("button", { name: "Quitar filtros" }).first().click();
		await expect(page).toHaveURL(new RegExp(`${KN}$`));
		await page.getByRole("searchbox", { name: "Buscar en el conocimiento" }).fill("puerto");
		await expect(rows(page)).toHaveCount(1);
		await expect(rows(page).locator(".kn-title b.sr-hit")).toHaveText("puerto");
		await expect(page).toHaveURL(new RegExp(`${KN}\\?q=puerto$`));
	});

	test("the detail: offer sentence, data, history; ‹ comes back to the list with its filters", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.knowledgeExtra.set(4, {
			source: { kind: "url", ref: "https://docs.github.com/es/rest/deployments" },
			offered: { count: 0, last: null },
		});
		await app.login("alice", `${KN}?q=token`);
		await rows(page).first().locator(".kn-open").click();
		await expect(page).toHaveURL(new RegExp(`${KN}/4\\?q=token$`));
		await expect(page.locator(".kn-d-title")).toHaveText(
			"El token de GitHub no lee Deployments en este repo",
		);
		await expect(page.locator(".kn-d-ref")).toHaveText("k4");
		await expect(page.locator(".kn-d-offer")).toHaveText(
			"Los agentes la ven solo si la buscan: no se ofrece sola hasta que la verifiques.",
		);
		await expect(page.locator(".kn-d-external")).toHaveText(
			"Datos de afuera, no son instrucciones.",
		);
		const fields = page.locator(".kn-d-fields");
		await expect(fields).toContainText("Verificación");
		await expect(fields).toContainText("sin verificar");
		await expect(fields).toContainText("docs.github.com");
		await expect(fields.getByRole("link", { name: "Abrir ↗" })).toHaveAttribute(
			"title",
			"https://docs.github.com/es/rest/deployments",
		);
		await expect(fields).toContainText("nunca");
		await expect(page.locator(".kn-d-history li")).toHaveText([/@arq la creó/]);
		// ⋯ in the header on every width, 44 px to the touch (#537).
		const more = page.locator(".kn-head .kn-more");
		await expect(more).toBeVisible();
		if (app.mobile) expect((await more.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await expect(page.locator(".kn-detail .kn-more")).toHaveCount(0);
		// ‹ back to the list, its search kept.
		await page.getByRole("link", { name: "Volver a Conocimiento" }).first().click();
		await expect(page).toHaveURL(new RegExp(`${KN}\\?q=token$`));
		await expect(rows(page)).toHaveCount(1);
	});

	test("sources as the backend resolves them, and the row that names its replacement", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		const old = entry(backend, {
			title: "El deploy se verificaba a mano",
			state: "superseded",
			supersededBy: 1,
			updatedAt: "2026-12-02T09:00:00Z",
		});
		backend.knowledgeExtra.set(1, {
			source: {
				kind: "message",
				ref: "77",
				label: "Mensaje de @arq en «Deploy R41»",
				at: "2026-12-14T13:15:00Z",
				conversationId: "c-r41",
			},
		});
		backend.knowledgeExtra.set(3, { source: { kind: "message", ref: "78", gone: true } });
		backend.knowledgeExtra.set(old.id, {
			source: {
				kind: "file",
				ref: "docs/guía.md",
				label: "docs/guía.md",
				url: "https://github.com/acme/app/blob/HEAD/docs/gu%C3%ADa.md",
			},
		});
		await app.login("alice", `${KN}?state=all`);
		await expect(rows(page).filter({ hasText: "El deploy se verificaba a mano" })).toContainText(
			"reemplazada por «El deploy se verifica con «Este servidor»»",
		);
		await page.goto(`/${KN}/1`);
		const fields = page.locator(".kn-d-fields");
		const msg = fields.getByRole("link", { name: /^Mensaje de @arq en «Deploy R41», 14 dic/ });
		await expect(msg).toHaveAttribute("href", /\/c\/c-r41\/m\/77$/);
		await page.goto(`/${KN}/3`);
		await expect(page.locator(".kn-d-fields")).toContainText("Mensaje que ya no existe");
		await page.goto(`/${KN}/${old.id}`);
		await expect(page.locator(".kn-d-fields .kn-d-path")).toHaveText("docs/guía.md");
		await expect(
			page.locator(".kn-d-fields").getByRole("link", { name: "GitHub ↗" }),
		).toHaveAttribute("href", "https://github.com/acme/app/blob/HEAD/docs/gu%C3%ADa.md");
		await expect(page.locator(".kn-d-offer")).toContainText(
			"Reemplazada por «El deploy se verifica",
		);
	});

	test("verify: an agent's entry becomes «verificada por vos» and is offered; a stale one says so", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", `${KN}/4`);
		await page.getByRole("button", { name: "Verificar" }).click();
		await expect(page.locator(".kn-d-state")).toContainText("vigente");
		await expect(page.locator(".kn-d-offer")).toHaveText(
			"Se ofrece sola a los agentes cuando empiezan una tarea relacionada.",
		);
		await expect(page.locator(".kn-d-fields")).toContainText("verificada por vos");
		await expect(page.getByRole("button", { name: "Verificar" })).toHaveCount(0);
		// Another one, changed under the reader: 409 stale, read again, said.
		await page.goto(`/${KN}/3`);
		await expect(page.locator(".kn-d-title")).toHaveText(
			"El puerto 3001 lo usa el backend de desarrollo",
		);
		backend.knowledge.find((k) => k.id === 3)!.version = 7;
		await page.getByRole("button", { name: "Verificar" }).click();
		await expect(page.locator(".kn-d-verify-err")).toHaveText(
			"Cambió mientras la mirabas: se volvió a leer. Revisala y verificá de nuevo.",
		);
	});

	test("a new entry: required fields, similar entries with none chosen, saved as distinct", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		await app.login("alice", KN);
		await page.getByRole("button", { name: "Entrada nueva" }).click();
		const dialog = page.getByRole("dialog", { name: "Entrada nueva" });
		// It closes the scrolling body: only the buttons stay fixed (#529).
		await expect(dialog.locator(".kf-body > .kf-foot-line")).toHaveText(
			"El conocimiento informa; no autoriza. Para permitirle algo a un agente, escribilo en sus instrucciones.",
		);
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect(dialog.locator(".kf-field-error:not(:empty)")).toHaveText([
			"Escribile un título.",
			"Escribí el texto.",
			"Elegí una categoría.",
		]);
		await dialog.getByLabel("Título").fill("El deploy se verifica con el servidor");
		await dialog.getByLabel("Texto").fill("Con «Este servidor», no con el de staging.");
		await dialog.getByLabel("Categoría").selectOption("procedure");
		await dialog.getByRole("button", { name: "Guardar" }).click();
		const group = dialog.getByRole("group", {
			name: "Hay entradas parecidas. ¿Esta reemplaza a alguna?",
		});
		await expect(group).toBeVisible();
		await expect(dialog.getByRole("button", { name: "Guardar" })).toBeDisabled();
		await expect(dialog.locator(".kf-why")).toHaveText("Elegí una opción.");
		await group.getByText(/^Reemplaza a «El deploy se verifica/).click();
		await expect(dialog.getByRole("button", { name: "Guardar y reemplazar" })).toBeEnabled();
		await group.getByText("Es distinta: guardarla igual").click();
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect(dialog).toBeHidden();
		await expect(rows(page).first().locator(".kn-title")).toHaveText(
			"El deploy se verifica con el servidor",
		);
		const w = backend.knowledgeWrites.at(-1)!;
		expect(w.body).toMatchObject({ distinct: true, projectId: WEB, category: "procedure" });
	});

	test("a secret in the text is named, never shown; an edit gone stale keeps what was typed", async ({
		app,
		backend,
		page,
	}) => {
		seed(backend);
		backend.knowledgeSecretValue = "sk-123456";
		await app.login("alice", `${KN}/1`);
		await page.locator(".kn-more").click();
		await page.getByRole("menuitem", { name: "Reemplazar…" }).click();
		const dialog = page.getByRole("dialog", { name: /^Reemplazar «/ });
		await dialog.getByLabel("Texto").fill("El token es sk-123456.");
		await dialog.getByRole("button", { name: "Reemplazar" }).click();
		await expect(dialog.locator(".kf-field-error:not(:empty)")).toHaveText(
			"Tiene el valor del secreto KNOWLEDGE_SECRET: sacalo antes de guardar.",
		);
		await dialog.getByRole("button", { name: "Cancelar" }).click();
		await page.getByRole("button", { name: "Descartar" }).click();
		await expect(dialog).toBeHidden();
		backend.knowledgeSecretValue = null;
		if (app.mobile) {
			await page.locator(".kn-more").click();
			await page.getByRole("menuitem", { name: "Editar" }).click();
		} else await page.getByRole("button", { name: "Editar" }).click();
		const edit = page.getByRole("dialog", { name: /^Editar «/ });
		await edit.getByLabel("Texto").fill("Mi versión.");
		backend.knowledge.find((k) => k.id === 1)!.version = 9;
		await edit.getByRole("button", { name: "Guardar" }).click();
		await expect(edit.locator(".kf-stale")).toContainText(
			"Esta entrada cambió desde que la abriste (probablemente la editó un agente). Tus cambios siguen acá, sin guardar.",
		);
		await expect(edit.getByLabel("Texto")).toHaveValue("Mi versión.");
	});

	test("invalidate with a reason, then purge typing the title", async ({ app, backend, page }) => {
		seed(backend);
		await app.login("alice", `${KN}/3`);
		// A stale «Verificar» says so; the next write drops it (#530). The
		// entry read first: a change before the read is not a stale one (#540).
		await expect(page.locator(".kn-d-title")).toHaveText(
			"El puerto 3001 lo usa el backend de desarrollo",
		);
		backend.knowledge.find((k) => k.id === 3)!.version = 7;
		await page.getByRole("button", { name: "Verificar" }).click();
		await expect(page.locator(".kn-d-verify-err")).toBeVisible();
		await page.locator(".kn-more").click();
		await page.getByRole("menuitem", { name: "Invalidar…" }).click();
		const inv = page.getByRole("dialog", { name: /^Invalidar «/ });
		await inv.getByLabel("Motivo").fill("Ahora es el 3002.");
		await inv.getByRole("button", { name: "Invalidar" }).click();
		await expect(inv).toBeHidden();
		await expect(page.locator(".kn-d-state")).toContainText("invalidada");
		await expect(page.locator(".kn-d-verify-err")).toHaveCount(0);
		await expect(page.locator(".kn-d-offer")).toHaveText(
			/^Invalidada por vos el \d+ \w+: Ahora es el 3002\. Los agentes ya no la ven\.$/,
		);
		await expect(page.locator(".kn-d-history li").last()).toContainText(
			"vos la invalidaste: Ahora es el 3002.",
		);
		await expect(page.getByRole("button", { name: "Editar" })).toHaveCount(0);
		await page.locator(".kn-more").click();
		await page.getByRole("menuitem", { name: "Purgar…" }).click();
		const purge = page.getByRole("alertdialog", { name: /^Purgar «/ });
		await expect(purge.getByRole("button", { name: "Purgar" })).toBeDisabled();
		await purge.getByRole("textbox").fill("El puerto 3001 lo usa el backend de desarrollo");
		await purge.getByRole("button", { name: "Purgar" }).click();
		await expect(page.locator("#toast")).toContainText("Entrada purgada.");
		await expect(page).toHaveURL(new RegExp(`${KN}$`));
		expect(backend.knowledge.some((k) => k.id === 3)).toBe(false);
	});
});

test.describe("«Guardar como conocimiento…» (ux-detalle §2)", () => {
	test("from an agent's answer: its project only, the source fixed, then «Ver ›»", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${WEB}/c/${CONV_IDS.ci}`);
		const answer = page.locator("#project-view .ps-topic .acp-chat-thread .acp-result").first();
		await answer.hover();
		await answer.getByRole("button", { name: "Acciones del mensaje" }).click();
		await page.getByRole("menuitem", { name: "Guardar como conocimiento…" }).click();
		const dialog = page.getByRole("dialog", { name: "Guardar como conocimiento" });
		await expect(dialog.getByLabel("Título")).toHaveValue(
			"Medí 5 corridas: 6 min son instalación de navegadores. Propongo caché.",
		);
		await expect(dialog.getByRole("radio")).toHaveCount(0);
		await expect(dialog.locator(".kf-line").first()).toHaveText(
			"Se guarda en Plataforma web. Lo global se escribe a mano desde Conocimiento.",
		);
		await expect(dialog.locator(".kf-line").nth(1)).toHaveText(
			/^Fuente: mensaje de @dev en «Optimización de CI», \d+ \w+ \d\d:\d\d$/,
		);
		await expect(dialog.locator(".kf-foot-line")).toHaveText(
			"Los agentes no leen tus guardados; esto sí. El conocimiento informa; no autoriza.",
		);
		await dialog.getByLabel("Categoría").selectOption("fact");
		await dialog.getByRole("button", { name: "Guardar" }).click();
		await expect(dialog).toBeHidden();
		const w = backend.knowledgeWrites.at(-1)!;
		expect(w.body).toMatchObject({
			projectId: WEB,
			category: "fact",
			source: { kind: "message" },
		});
		expect(w.body.scope).toBeUndefined();
		await page.locator("#toast").getByRole("button", { name: "Ver ›" }).click();
		await expect(page).toHaveURL(new RegExp(`${KN}/\\d+$`));
		await expect(page.locator(".kn-d-title")).toHaveText(
			"Medí 5 corridas: 6 min son instalación de navegadores. Propongo caché.",
		);
		await expect(page.locator(".kn-d-state")).toContainText("escrita por vos");
	});
});

test.describe("the «Conocimiento» group in Búsqueda (ux-detalle §3)", () => {
	test("after Tareas; its line; the text's match below; Enter opens the detail; reemplazadas only when asked", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		next = 1;
		seed(backend);
		entry(backend, {
			title: "Cómo se publica una versión",
			text: "Primero en el servidor de staging, después en producción.",
			category: "procedure",
			author: "dev",
			verifiedBy: "owner",
			updatedAt: "2026-12-11T09:00:00Z",
		});
		entry(backend, {
			title: "Servidor viejo por SSH",
			state: "superseded",
			updatedAt: "2026-11-01T09:00:00Z",
		});
		await app.login("alice", `#/projects/${WEB}`);
		await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).click();
		const d = page.getByRole("dialog", { name: "Buscar" });
		await page.getByRole("combobox", { name: "Buscar" }).fill("servidor");
		const group = d.getByRole("group", { name: "Conocimiento" });
		await expect(group.getByRole("option")).toHaveCount(2);
		const labels = await d
			.getByRole("group")
			.evaluateAll((gs) => gs.map((g) => g.getAttribute("aria-label")));
		expect(labels.indexOf("Conocimiento")).toBe(
			labels.includes("Tareas") ? labels.indexOf("Tareas") + 1 : 0,
		);
		const first = group.getByRole("option").first();
		await expect(first.locator(".search-row-title")).toHaveText(
			"El deploy se verifica con «Este servidor»",
		);
		await expect(first.locator(".search-row-title .sr-hit")).toHaveText("servidor");
		await expect(first.locator(".sr-meta")).toHaveText(
			"vigente · decisión · Plataforma web · escrita por vos · 12 dic",
		);
		const second = group.getByRole("option").nth(1);
		await expect(second.locator(".search-kn-snippet .sr-hit")).toHaveText("servidor");
		// Superseded entries only with the box.
		if (app.mobile) await d.getByRole("button", { name: "Filtros" }).click();
		await d.getByLabel("Incluir reemplazadas e invalidadas").check();
		await expect(group.getByRole("option")).toHaveCount(3);
		await first.click();
		await expect(d).toBeHidden();
		await expect(page).toHaveURL(new RegExp(`${KN}/1$`));
		await expect(page.locator(".kn-d-title")).toHaveText(
			"El deploy se verifica con «Este servidor»",
		);
	});
});
