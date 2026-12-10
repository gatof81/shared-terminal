import type { Page } from "@playwright/test";
import { test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS } from "./mockBackend.js";
const HZ = PROJECT_IDS.hz;
function seed(b: MockBackend) { b.enableConversations(); b.enableTaskTree(); b.enableWorks(); b.enableWaits(); b.enableDeliveries(); b.enableTaskDetails(); b.enableShared?.(); }
const R: string[] = [];
async function check(page: Page, proj: string, j: string, label: string, ok: boolean | Promise<boolean>, extra = "") {
	const v = await Promise.resolve(ok).catch(() => false);
	const line = `${v ? "PASS" : "FAIL"} [${proj}] ${j} · ${label} ${extra}`;
	console.log(line);
	if (!v) await page.screenshot({ path: `/tmp/func/${proj}-${j}-${label.replace(/[^a-z0-9]+/gi, "_").slice(0, 40)}.png` });
}
const vis = (p: Page, sel: string) => p.locator(sel).first().isVisible({ timeout: 2500 }).catch(() => false);
const hash = (p: Page) => p.evaluate(() => location.hash);
const wait = (p: Page, ms = 500) => p.waitForTimeout(ms);

test("J1 board view pref survives navigation and reload", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 900);
	await page.getByRole("radio", { name: "Árbol" }).or(page.getByRole("button", { name: "Árbol" })).first().click(); await wait(page);
	const treeOn = () => page.getByRole("radio", { name: "Árbol" }).or(page.getByRole("button", { name: "Árbol" })).first().evaluate((e) => e.getAttribute("aria-checked") === "true" || e.getAttribute("aria-pressed") === "true" || e.classList.contains("active") || e.classList.contains("is-active"));
	await check(page, P, "J1", "árbol activo tras click", treeOn());
	await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.backend}`); await wait(page, 800);
	await page.goBack(); await wait(page, 800);
	await check(page, P, "J1", "Back vuelve al tablero", hash(page).then((h) => h.endsWith("/tasks")), await hash(page));
	await check(page, P, "J1", "árbol sigue tras ir y volver", treeOn());
	await page.reload(); await wait(page, 1200);
	await check(page, P, "J1", "árbol sigue tras recargar", treeOn());
});

test("J2 filter + detail + back keeps filter and scroll", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	for (let k = 0; k < 60; k++) backend.addTask({ id: 400 + k, parentId: 20, title: `Relleno ${k}`, assignee: k % 2 ? "dev" : "qa" });
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 900);
	const search = page.getByPlaceholder("Buscar por título o #id");
	await search.fill("Relleno"); await wait(page, 600);
	const sc = page.locator("[aria-label='Tareas']").first();
	await sc.evaluate((e) => { e.scrollTop = 900; }); await wait(page);
	const before = await sc.evaluate((e) => e.scrollTop);
	await page.screenshot({ path: `/tmp/func/${P}-J2-before.png` });
	const card = page.getByRole("link", { name: /Relleno 3[0-9]/ }).first();
	const name = await card.textContent().catch(() => "");
	await card.click(); await wait(page, 800);
	await check(page, P, "J2", "abre el detalle", hash(page).then((h) => /\/tasks\/\d+$/.test(h)), `${await hash(page)} ${name?.slice(0, 20)}`);
	await page.goBack(); await wait(page, 900);
	await check(page, P, "J2", "Back cierra el detalle", hash(page).then((h) => h.endsWith("/tasks")), await hash(page));
	await check(page, P, "J2", "búsqueda conservada", search.inputValue().then((v) => v === "Relleno"));
	const after = await sc.evaluate((e) => e.scrollTop).catch(() => -1);
	console.log("J2 scrollers", await page.evaluate(() => [...document.querySelectorAll("[aria-label='Tareas']")].map((e) => `${e.tagName}.${e.className} ${e.scrollTop}/${e.scrollHeight}`)));
	const inView = await page.getByRole("link", { name: name?.trim() ?? "" }).first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }).catch(() => false);
	await check(page, P, "J2", "tras Atrás, la tarjeta abierta sigue a la vista", Promise.resolve(inView), `scrollTop ${before}→${after}`);
});

test("J3 composer draft survives topic switch and tools round-trip", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`); await wait(page, 900);
	const box = page.locator(".acp-chat-input").first();
	await box.fill("borrador de prueba"); await wait(page);
	await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.ui}`); await wait(page, 800);
	await page.goBack(); await wait(page, 900);
	await check(page, P, "J3", "borrador tras cambiar de tema y Back", page.locator(".acp-chat-input").first().inputValue().then((v) => v.includes("borrador de prueba")));
	await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.backend}/tools/dev/~/terminal`); await wait(page, 1200);
	await page.goBack(); await wait(page, 900);
	await check(page, P, "J3", "Back de Herramientas vuelve al tema", hash(page).then((h) => h.endsWith(CONV_IDS.backend)), await hash(page));
	await check(page, P, "J3", "borrador tras Herramientas", page.locator(".acp-chat-input").first().inputValue().then((v) => v.includes("borrador de prueba")));
});

test("J4 Pendientes held → origin → Back", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 900);
	await page.locator("#inbox-btn").click(); await wait(page, 700);
	const dlg = page.getByRole("dialog");
	const n0 = await page.locator("#inbox-btn").textContent();
	await dlg.getByRole("button", { name: "Tema ›" }).first().click(); await wait(page, 900);
	await check(page, P, "J4", "Tema › abre el tema y cierra Pendientes", Promise.all([hash(page), dlg.isVisible()]).then(([h, v]) => h.includes("/c/") && !v), await hash(page));
	await page.goBack(); await wait(page, 900);
	await check(page, P, "J4", "Back vuelve a donde estaba (tablero)", hash(page).then((h) => h.endsWith("/tasks")), await hash(page));
	await page.locator("#inbox-btn").click(); await wait(page, 700);
	const item = dlg.locator(".acp-ib-item.is-held").first();
	await item.getByRole("button", { name: "Dar por vista" }).click(); await wait(page, 800);
	const n1 = await page.locator("#inbox-btn").textContent();
	await check(page, P, "J4", "contador baja tras Dar por vista", Promise.resolve(n1 !== n0), `${n0?.trim()}→${n1?.trim()}`);
});

test("J5 search result → Back reopens search?", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 900);
	await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).click(); await wait(page);
	const f = page.getByRole("combobox", { name: "Buscar" });
	await f.fill("Login"); await wait(page, 1200);
	const hit = page.getByRole("dialog", { name: "Buscar" }).getByRole("option").filter({ hasText: /^#\d+/ }).first();
	const t = await hit.textContent().catch(() => "none");
	console.log("J5 hit", t); await hit.click({ timeout: 5000 }).catch((e) => console.log("J5 click fail", String(e).slice(0, 120))); await wait(page, 900);
	await check(page, P, "J5", "resultado navega", hash(page).then((h) => !h.endsWith("/tasks")), `${await hash(page)} hit=${t?.slice(0, 30)}`);
	await page.goBack(); await wait(page, 900);
	await check(page, P, "J5", "Back vuelve al tablero", hash(page).then((h) => h.endsWith("/tasks")), await hash(page));
});

test("J6 files: open file, terminal, files again keeps file; Back", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice"); await wait(page, 600);
	await app.openSession("my-project"); await wait(page, 800);
	await app.switchView("files"); await wait(page, 800);
	await page.getByText("README.md").first().click(); await wait(page, 900);
	const h1 = await hash(page);
	await app.switchView("terminal"); await wait(page, 600);
	await app.switchView("files"); await wait(page, 800);
	await check(page, P, "J6", "archivo sigue abierto tras Terminal→Files", hash(page).then((h) => h === h1), `${h1} vs ${await hash(page)}`);
	await page.goBack(); await wait(page, 700);
	await check(page, P, "J6", "Back sale del archivo/vista", hash(page).then((h) => h !== h1), await hash(page));
});

test("J7 library: open file viewer, Escape/Back stay in library", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	// The rail's «Biblioteca» row: on a phone the rail is the project's own screen.
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 1000);
	if (i.project.name === "mobile") { await page.goto(`/#/projects/${HZ}`); await wait(page, 900); }
	await page.locator(".rail-library-row").click(); await wait(page, 900);
	const h0 = await hash(page);
	const open = page.locator(".sl-list .sl-row .sl-open").first();
	await check(page, P, "J7", "hay archivos en la Biblioteca", open.isVisible(), h0);
	await open.click().catch(() => {}); await wait(page, 800);
	const h1 = await hash(page);
	const viewerOpen = await page.getByRole("dialog").count();
	console.log("J7 viewer dialogs", viewerOpen, h1);
	await page.goBack(); await wait(page, 800);
	console.log("J7 dialogs after back", await page.getByRole("dialog").count());
	await check(page, P, "J7", "Back cierra el visor y queda en la Biblioteca", Promise.all([hash(page), vis(page, ".sl-list")]).then(([h, v]) => h === h0 && v), `${h0} → ${h1} → ${await hash(page)}`);
});

test("J8 detail action feedback: priority change visible", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/tasks/23`); await wait(page, 1000);
	const seg = page.getByRole("radio", { name: "Alta" }).or(page.getByRole("button", { name: "Alta" })).first();
	await seg.click().catch((e) => console.log("J8 click", String(e).slice(0, 80))); await wait(page, 900);
	await check(page, P, "J8", "prioridad Alta marcada", seg.evaluate((e) => e.getAttribute("aria-checked") === "true" || e.getAttribute("aria-pressed") === "true"));
	await page.goBack(); await wait(page, 800);
	await check(page, P, "J8", "Back desde detalle abierto por URL", hash(page).then((h) => h !== `#/projects/${HZ}/tasks/23`), await hash(page));
});

test("J9 Pendientes open + system Back", async ({ app, backend, page }, i) => {
	seed(backend); const P = i.project.name;
	await app.login("alice", `#/projects/${HZ}/tasks`); await wait(page, 900);
	await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.backend}`); await wait(page, 900);
	await page.locator("#inbox-btn").click(); await wait(page, 700);
	await page.goBack(); await wait(page, 900);
	const open = await page.getByRole("dialog").isVisible().catch(() => false);
	console.log(`J9 [${P}] after Back: dialog=${open} hash=${await hash(page)}`);
	await check(page, P, "J9", "Atrás con Pendientes abierto: cierra el diálogo y queda en el tema", hash(page).then((h) => h.endsWith(CONV_IDS.backend) && !open), await hash(page));
});
