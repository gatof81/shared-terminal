import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

/**
 * The board's Árbol view and the bar both views share (Etapa 5E, #1022 §2–§4):
 * the view as a preference of the device, the epics contracted on entry, what
 * is unfolded remembered per project, the search and the filters keeping the
 * context, and the Columns view filtered by the same bar.
 */
const WEB = PROJECT_IDS.web;
const BOARD = `#/projects/${WEB}/tasks`;

const row = (page: Page, id: number) => page.locator(`.tb-trow[data-task="${id}"]`);
const chevOf = (page: Page, id: number) => row(page, id).locator(".tb-chev");

async function tree(
	app: { login: (u: "alice", h: string) => Promise<void> },
	backend: MockBackend,
	page: Page,
): Promise<void> {
	backend.enableConversations();
	backend.enableTaskTree();
	await app.login("alice", BOARD);
	await expect(page.locator(".tb-card").first()).toBeVisible();
	await page.getByRole("button", { name: "Árbol", exact: true }).click();
	await expect(page.getByRole("list", { name: "Árbol de tareas" })).toBeVisible();
}

test.describe("task tree", () => {
	test("Árbol: the epics contracted, «Sin épica» and «Épicas terminadas» apart; the view is the device's", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await expect(page.getByRole("button", { name: "Árbol", exact: true })).toHaveAttribute(
			"aria-pressed",
			"true",
		);
		// The open epics, contracted: nothing under them shows.
		await expect(row(page, 20)).toBeVisible();
		await expect(row(page, 30)).toBeVisible();
		await expect(row(page, 60)).toHaveCount(0);
		await expect(chevOf(page, 20)).toHaveAttribute("aria-expanded", "false");
		await expect(row(page, 20)).toHaveAccessibleName(
			/^Épica, Login con OAuth, número 20, en progreso/,
		);
		await expect(page.getByRole("button", { name: /Expandir Sin épica \(\d+\)/ })).toBeVisible();
		await expect(
			page.getByRole("button", { name: "Expandir Épicas terminadas (1)" }),
		).toBeVisible();
		// The archived one is not on the tree; its list is at the foot.
		await expect(row(page, 75)).toHaveCount(0);
		await page.getByRole("button", { name: /^Archivadas/ }).click();
		await expect(page.locator(".tb-archived")).toContainText("Lanzamiento viejo");
		// The view is a preference of the device: it stays after a reload.
		await page.reload();
		await expect(page.getByRole("list", { name: "Árbol de tareas" })).toBeVisible();
	});

	test("the view's segmented by keyboard: one tab stop, ←/→ and Home/End choose (CMP-9, #386)", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		const cols = page.getByRole("button", { name: "Columnas", exact: true });
		const treeBtn = page.getByRole("button", { name: "Árbol", exact: true });
		// The chosen one is the only tab stop.
		await expect(treeBtn).toHaveAttribute("tabindex", "0");
		await expect(cols).toHaveAttribute("tabindex", "-1");
		await treeBtn.focus();
		await page.keyboard.press("ArrowRight");
		await expect(cols).toHaveAttribute("aria-pressed", "true");
		await expect(cols).toBeFocused();
		await expect(page.locator(".tb-card").first()).toBeVisible();
		await expect(cols).toHaveAttribute("tabindex", "0");
		await expect(treeBtn).toHaveAttribute("tabindex", "-1");
		await page.keyboard.press("End");
		await expect(treeBtn).toHaveAttribute("aria-pressed", "true");
		await expect(treeBtn).toBeFocused();
		await expect(page.getByRole("list", { name: "Árbol de tareas" })).toBeVisible();
		await page.keyboard.press("Home");
		await expect(cols).toHaveAttribute("aria-pressed", "true");
		await page.keyboard.press("ArrowLeft");
		await expect(treeBtn).toHaveAttribute("aria-pressed", "true");
		await expect(treeBtn).toBeFocused();
	});

	test("unfolding: in place, remembered per project; done children folded; past 20, «Ver N más»", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await chevOf(page, 20).click();
		await expect(chevOf(page, 20)).toHaveAttribute("aria-expanded", "true");
		await expect(row(page, 60)).toBeVisible();
		// The done one is folded in a row of its own.
		await expect(page.getByRole("button", { name: "1 terminada" }).first()).toBeVisible();
		await chevOf(page, 60).click();
		await chevOf(page, 61).click();
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 61)).toContainText("Pantalla de error con un título largo");
		await page.reload();
		await expect(row(page, 62)).toBeVisible();
		// A story with 25 children: 20 and «Ver 5 más».
		await chevOf(page, 30).click();
		await chevOf(page, 90).click();
		const tests = page.locator(".tb-ttitle", { hasText: /^Test \d+$/ });
		await expect(tests).toHaveCount(20);
		await page.getByRole("button", { name: "Ver 5 más" }).click();
		await expect(tests).toHaveCount(25);
	});

	test("a row's word goes under its title, which keeps the row's width (#236)", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		// A phone has «Expandir todo» at the head of «Filtros» (#239).
		if (app.mobile) await page.getByRole("button", { name: "Filtros" }).click();
		await page.getByRole("button", { name: "Expandir todo" }).click();
		const rows = page.locator(".tb-trow:has(.tb-tsub .tb-word)");
		await expect(rows.first()).toBeVisible();
		for (const r of await rows.all()) {
			const box = (await r.boundingBox())!;
			const title = (await r.locator(".tb-ttitle").boundingBox())!;
			const word = (await r.locator(".tb-tsub .tb-word").boundingBox())!;
			// On a phone the word once sat beside the title and left it ~90 px of a 350 px row.
			if (app.mobile) expect(title.width).toBeGreaterThanOrEqual(box.width * 0.6);
			expect(word.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
		}
	});

	test("a search keeps the context: the path opens by itself, muted, and the match is marked", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("searchbox", { name: "Buscar por título o #id" }).fill("reintentar");
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 62).locator("mark")).toHaveText("Reintentar");
		await expect(row(page, 20)).toHaveAccessibleName(/no coincide; contiene coincidencias$/);
		await expect(row(page, 30)).toHaveCount(0);
		await expect(page.getByRole("status").filter({ hasText: "Mostrando" })).toHaveText(
			/^Mostrando 1 de \d+$/,
		);
		// By #id.
		await page.getByRole("searchbox", { name: "Buscar por título o #id" }).fill("#81");
		await expect(row(page, 81)).toBeVisible();
		await expect(row(page, 62)).toHaveCount(0);
		await page.getByRole("button", { name: "Limpiar filtros" }).click();
		await expect(row(page, 62)).toHaveCount(0);
		await expect(row(page, 30)).toBeVisible();
	});

	test("filters: type, blocked; their chips; the Columns view filtered by the same bar", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("button", { name: "Filtros" }).click();
		await page
			.getByRole("group", { name: "Filtros" })
			.getByRole("checkbox", { name: "Bug" })
			.check();
		await expect(page.getByRole("button", { name: "Filtros · 1" })).toBeVisible();
		await expect(row(page, 62)).toBeVisible();
		await expect(row(page, 82)).toBeVisible();
		await expect(row(page, 21)).toHaveCount(0);
		await expect(page.locator(".tb-fchip")).toHaveText(["Bug×"]);
		// The same filter on the Columns view: only bugs, and an empty stripe hides.
		await page.getByRole("button", { name: "Columnas", exact: true }).click();
		// #62 and #82 open, #63 discarded (on a wide board, folded in its lane's Terminado).
		if (app.mobile) await expect(page.locator(".tb-card")).toHaveCount(3);
		else {
			await expect(page.locator(".tb-card")).toHaveCount(2);
			await expect(page.locator(".tb-done-btn")).toHaveText(["1 terminada ›"]);
		}
		await page.getByRole("button", { name: "Quitar el filtro Bug" }).click();
		await expect(page.getByRole("button", { name: "Filtros", exact: true })).toBeVisible();
		// Only blocked: a reason or a dependency not done (#64 waits for a discarded bug: resolved).
		// The panel stays open while it is used.
		await page.getByRole("switch", { name: "Solo bloqueadas" }).check();
		await expect(page.locator(".tb-card[data-task='24']")).toBeVisible();
		await expect(page.locator(".tb-card[data-task='64']")).toHaveCount(0);
	});
});

test("filtering what is done with older pages not read says so, and reads them from the same line", async ({
	app,
	backend,
	page,
}) => {
	backend.taskDonePage = 2;
	await tree(app, backend, page);
	await page.getByRole("button", { name: "Filtros" }).click();
	await page
		.getByRole("group", { name: "Filtros" })
		.getByRole("checkbox", { name: "Terminado" })
		.check();
	const chips = page.locator(".tb-chips");
	await expect(chips.getByRole("status")).toHaveText(
		/^Mostrando \d+ de las 2 terminadas más recientes$/,
	);
	await chips.getByRole("button", { name: "Ver terminadas anteriores" }).click();
	await expect(chips.getByRole("status")).toHaveText(/de las 4 terminadas más recientes$/);
	// Without the filter on what is done, the plain count.
	await page
		.getByRole("group", { name: "Filtros" })
		.getByRole("checkbox", { name: "Terminado" })
		.uncheck();
	await page.getByRole("group", { name: "Filtros" }).getByRole("checkbox", { name: "Bug" }).check();
	await expect(chips.getByRole("status")).toHaveText(/^Mostrando \d+ de \d+$/);
});

test.describe("task tree at the person's text size (#1028 review)", () => {
	test("«Muy grande» on a desktop window: the narrow tree, laid out in two lines, and «Te esperan» a finger's size", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(app.mobile, "a desktop window at 125 %");
		await tree(app, backend, page);
		await expect(page.locator(".tb-tree")).not.toHaveClass(/is-narrow/);
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Muy grande" }).click();
		await app.escape();
		await expect(page.locator(".tb-tree")).toHaveClass(/is-narrow/);
		await expect(page.locator(".tb-scroll")).toHaveClass(/is-narrow/);
		// Two lines: the meta under the title (a grid row of its own), never squeezed beside it.
		const r = row(page, 20);
		const title = await r.locator(".tb-ttitle").boundingBox();
		const meta = await r.locator(".tb-tmeta").boundingBox();
		expect(meta!.y).toBeGreaterThan(title!.y + title!.height - 1);
		const btn = page.locator(".tb-wait-row > .btn").first();
		expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
	});
});

test.describe("the Árbol's bar on a phone (#239)", () => {
	test("«Grande»: two lines — the view and «+ Nuevo», the search and «Filtros»; «Expandir todo» in «Filtros»", async ({
		app,
		backend,
		page,
	}) => {
		test.skip(!app.mobile, "a phone's bar");
		await page.addInitScript(() => localStorage.setItem("st:text-size", "large"));
		await tree(app, backend, page);
		const controls = page.locator(".tb-bar-controls");
		// Rows by their vertical centre (a button and an input differ by a pixel or two).
		const centres = await controls.locator(":scope > :visible").evaluateAll((els) =>
			els.map((e) => {
				const r = e.getBoundingClientRect();
				return r.top + r.height / 2;
			}),
		);
		const rows = centres
			.sort((x, y) => x - y)
			.filter((c, i, all) => i === 0 || c - all[i - 1]! > 10);
		expect(rows).toHaveLength(2);
		await expect(controls.getByRole("button", { name: "Expandir todo" })).toBeHidden();
		await page.getByRole("button", { name: "Filtros" }).click();
		const all = page
			.getByRole("group", { name: "Filtros" })
			.getByRole("button", { name: "Expandir todo" });
		await expect(all).toBeVisible();
		expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
		await all.click();
		await expect(chevOf(page, 20)).toHaveAttribute("aria-expanded", "true");
		await expect(
			page.getByRole("group", { name: "Filtros" }).getByRole("button", { name: "Contraer todo" }),
		).toBeVisible();
	});
});

test.describe("the tree's hierarchy on a phone (#405)", () => {
	for (const size of ["large", "xlarge"] as const)
		test(`360 px at «${size === "large" ? "Grande" : "Muy grande"}»: parent and child read apart — indent, guide, chevron, weight — with no overflow`, async ({
			app,
			backend,
			page,
		}) => {
			test.skip(!app.mobile, "a phone's tree");
			await page.setViewportSize({ width: 360, height: 844 });
			await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size);
			await tree(app, backend, page);
			await page.getByRole("button", { name: "Filtros", exact: true }).click();
			await page
				.getByRole("group", { name: "Filtros" })
				.getByRole("button", { name: "Expandir todo" })
				.click();
			await page.keyboard.press("Escape");
			// Epic › story › task › bug: four levels.
			await expect(row(page, 62)).toBeVisible();
			const m = await page.evaluate(() => {
				const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
				const r = (id: number) =>
					document.querySelector<HTMLElement>(`.tb-trow[data-task="${id}"]`)!;
				const title = (id: number) => r(id).querySelector(".tb-ttitle")!.getBoundingClientRect();
				const chev = r(20).querySelector(".tb-chev")!;
				const kids = r(20).parentElement!.querySelector(":scope > .tb-tree-sub")!;
				const first = kids.firstElementChild!;
				const last = kids.lastElementChild!;
				const guide = (e: Element) => getComputedStyle(e, "::before");
				return {
					rem,
					overflow: document.documentElement.scrollWidth - 360,
					cut: [20, 60, 61, 62].filter(
						(id) => title(id).right > r(id).getBoundingClientRect().right,
					),
					steps: [title(61).left - title(60).left, title(62).left - title(61).left],
					deepest: title(62).width,
					weights: [20, 60, 61, 62, 64].map(
						(id) => getComputedStyle(r(id).querySelector(".tb-ttitle")!).fontWeight,
					),
					chevColor: getComputedStyle(chev).color,
					text2: (() => {
						const probe = document.body.appendChild(document.createElement("span"));
						probe.style.color = "var(--c-text-2)";
						const c = getComputedStyle(probe).color;
						probe.remove();
						return c;
					})(),
					chevSize: Number.parseFloat(getComputedStyle(chev).fontSize),
					chevMid:
						chev.getBoundingClientRect().left +
						chev.getBoundingClientRect().width / 2 -
						first.getBoundingClientRect().left,
					guideLeft: Number.parseFloat(guide(first).left),
					guideColor: guide(first).backgroundColor,
					lastGuide: Number.parseFloat(guide(last).height),
					parentGuide: getComputedStyle(r(20), "::before").content,
				};
			});
			expect(m.overflow).toBeLessThanOrEqual(0);
			expect(m.cut).toEqual([]);
			// A level is 1.25rem; from the third on, 1rem.
			expect(Math.abs(m.steps[0]! - 1.25 * m.rem)).toBeLessThanOrEqual(1);
			expect(Math.abs(m.steps[1]! - m.rem)).toBeLessThanOrEqual(1);
			// The 4th level keeps a title that reads in lines of words (~150 px).
			expect(m.deepest).toBeGreaterThanOrEqual(140);
			expect(m.weights).toEqual(["700", "700", "700", "500", "500"]);
			expect(m.chevColor).toBe(m.text2);
			expect(m.chevSize).toBeCloseTo(1.125 * m.rem, 0);
			// The guide hangs from the parent's chevron, and stops at its last child's.
			expect(Math.abs(m.guideLeft - m.chevMid)).toBeLessThanOrEqual(1);
			expect(m.lastGuide).toBe(24);
			expect(m.parentGuide).toBe('""');
			expect(app.errors).toEqual([]);
		});
});

test.describe("task hierarchy actions (§5)", () => {
	const menuOf = (page: Page) => page.getByRole("menu");

	test("create in context: the types the parent admits, the default following it; the new row marked", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await chevOf(page, 20).click();
		await chevOf(page, 60).click();
		await row(page, 61).locator(".tb-kebab").click();
		await menuOf(page).getByRole("menuitem", { name: "Agregar hijo…" }).click();
		const d = page.getByRole("dialog", { name: /^Agregar dentro de «Pantalla de error/ });
		// Under a task only a bug fits.
		await expect(d.getByRole("radio")).toHaveCount(1);
		await expect(d.getByRole("radio", { name: "Bug" })).toBeChecked();
		await expect(d).toContainText("Esto no le avisa a nadie.");
		await d.getByRole("textbox", { name: "Título" }).fill("El spinner no para");
		// Enter in the title creates.
		await d.getByRole("textbox", { name: "Título" }).press("Enter");
		await expect(d).toHaveCount(0);
		await expect(app.toast(/^Creada #\d+$/)).toBeVisible();
		const made = backend.acpTasks.find((t) => t.title === "El spinner no para")!;
		expect(made).toMatchObject({ type: "bug", parentId: 61, rootId: 20 });
		await expect(row(page, made.id)).toBeVisible();
		// The new row has the focus, in its place (§5.1).
		await expect(row(page, made.id).locator(".tb-ttitle")).toBeFocused();
	});

	test("move: only valid destinations, the current one marked; the consequence said before", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("button", { name: /Expandir Sin épica/ }).click();
		await chevOf(page, 80).click();
		await row(page, 81).locator(".tb-kebab").click();
		await menuOf(page).getByRole("menuitem", { name: "Mover a…" }).click();
		const d = page.getByRole("dialog", { name: "Mover «Guía de instalación» #81" });
		await expect(d).toContainText("una tarea va bajo una épica o una historia");
		// A task never goes under a task or a bug; the current parent is there, disabled.
		await expect(d.getByRole("radio", { name: /Callback OAuth/ })).toHaveCount(0);
		await expect(d.getByRole("radio", { name: /Documentación #80/ })).toBeDisabled();
		// A done epic is not a place for an open element: offered disabled, with its reason.
		await expect(d.getByRole("radio", { name: /Migración de datos #70/ })).toBeDisabled();
		await expect(d.locator(".tb-pick-option", { hasText: "Migración de datos" })).toContainText(
			"no: está terminada",
		);
		await d.getByRole("searchbox").fill("pantallas");
		await d.getByRole("radio", { name: /Pantallas de login #60/ }).check();
		await expect(d.locator(".tb-move-foot")).toContainText("Pasa a «Pantallas de login».");
		await d.getByRole("button", { name: "Mover" }).click();
		await expect(app.toast("Movida a «Pantallas de login»")).toBeVisible();
		expect(backend.acpTasks.find((t) => t.id === 81)).toMatchObject({ parentId: 60, rootId: 20 });
		await expect(row(page, 81)).toBeVisible();
		// The moved row has the focus in its new place (§3.4).
		await expect(row(page, 81).locator(".tb-ttitle")).toBeFocused();
	});

	test("change type: the ones that do not fit are disabled with their reason in sight", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await row(page, 20).locator(".tb-kebab").click();
		await menuOf(page).getByRole("menuitem", { name: "Cambiar tipo…" }).click();
		const d = page.getByRole("dialog", { name: "Cambiar el tipo de #20" });
		// #20 is the goal of a request: it keeps its type.
		await expect(d.getByRole("radio", { name: "Historia" })).toBeDisabled();
		await expect(d).toContainText("no: es el objetivo de un pedido");
		await d.getByRole("button", { name: "Cancelar" }).click();
		await page.goto(`/${BOARD}/60`);
		await page.locator(".tb-fields").getByRole("button", { name: "Cambiar" }).click();
		const s = page.getByRole("dialog", { name: "Cambiar el tipo de #60" });
		await expect(s.getByRole("radio", { name: "Épica" })).toBeDisabled();
		await expect(s).toContainText("no: tiene un padre");
		await expect(s.getByRole("radio", { name: "Bug" })).toBeDisabled();
		await expect(s).toContainText(/no: tiene \d hijos/);
	});

	test("close with a resolution; with open descendants, the list and nothing written", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTaskTree();
		await app.login("alice", `${BOARD}/61`);
		await page.getByRole("button", { name: /^Estado: En progreso/ }).click();
		await page.getByRole("menuitemradio", { name: "Terminado" }).click();
		const d = page.getByRole("dialog", { name: "Terminar #61" });
		await d.getByRole("button", { name: "Terminar" }).click();
		await expect(d.getByRole("alert")).toContainText("No se puede terminar: tiene 1 abierto");
		await expect(d.locator(".tb-open-children")).toContainText(
			"#62 El botón Reintentar no responde",
		);
		expect(backend.acpTasks.find((t) => t.id === 61)!.status).toBe("doing");
		await d.getByRole("button", { name: "Cancelar" }).click();
		// The bug, discarded.
		await page.goto(`/${BOARD}/62`);
		await page.getByRole("button", { name: /^Estado: Por hacer/ }).click();
		await page.getByRole("menuitemradio", { name: "Terminado" }).click();
		const b = page.getByRole("dialog", { name: "Terminar #62" });
		await b.getByRole("radio", { name: "No se hace" }).check();
		await b.getByRole("button", { name: "Descartar" }).click();
		await expect(b).toHaveCount(0);
		await expect(page.locator(".tb-detail-state")).toContainText("no se hace");
		expect(backend.acpTasks.find((t) => t.id === 62)).toMatchObject({
			status: "done",
			resolution: "wontdo",
		});
	});

	test("relations: added from the detail, refused when they would close a cycle, removed", async ({
		app,
		backend,
		page,
	}) => {
		backend.enableConversations();
		backend.enableTaskTree();
		await app.login("alice", `${BOARD}/64`);
		const rel = page.locator(".tb-sec", { hasText: "Relaciones" });
		await expect(rel).toContainText("Bloqueada por");
		await expect(rel.locator(".tb-child.is-resolved")).toContainText("resuelta");
		await rel.getByRole("button", { name: "+ Agregar relación" }).click();
		const d = page.getByRole("dialog", { name: "Agregar relación a #64" });
		await d.getByRole("radio", { name: "Relacionada con" }).check();
		await d.getByRole("searchbox").fill("#81");
		await d.getByRole("radio", { name: /Guía de instalación #81/ }).check();
		await d.getByRole("button", { name: "Agregar" }).click();
		await expect(app.toast("Relación agregada")).toBeVisible();
		await expect(rel).toContainText("Relacionada con");
		await rel.getByRole("button", { name: "Quitar la relación «relacionada con #81»" }).click();
		await expect(app.toast("Relación quitada")).toBeVisible();
		await expect(rel).not.toContainText("Guía de instalación");
		// #63 blocks #64; #63 blocked by #64 would close the circle.
		await page.goto(`/${BOARD}/63`);
		await page
			.locator(".tb-sec", { hasText: "Relaciones" })
			.getByRole("button", { name: "+ Agregar relación" })
			.click();
		const c = page.getByRole("dialog", { name: "Agregar relación a #63" });
		await c.getByRole("searchbox").fill("#64");
		await c.getByRole("radio", { name: /Textos de la pantalla #64/ }).check();
		await c.getByRole("button", { name: "Agregar" }).click();
		await expect(c.getByRole("alert")).toContainText("#64 ya depende de esta");
	});

	test("archive an epic done, and bring it back from «Archivadas»", async ({
		app,
		backend,
		page,
	}) => {
		await tree(app, backend, page);
		await page.getByRole("button", { name: "Expandir Épicas terminadas (1)" }).click();
		await row(page, 70).locator(".tb-kebab").click();
		await menuOf(page).getByRole("menuitem", { name: "Archivar" }).click();
		await expect(app.toast("Archivaste «Migración de datos»")).toBeVisible();
		await expect(row(page, 70)).toHaveCount(0);
		await page.getByRole("button", { name: /^Archivadas/ }).click();
		await page.getByRole("button", { name: "Desarchivar «Migración de datos»" }).click();
		await expect(app.toast("Desarchivaste «Migración de datos»")).toBeVisible();
		expect(backend.acpTasks.find((t) => t.id === 70)!.archivedAt).toBeNull();
	});
});
