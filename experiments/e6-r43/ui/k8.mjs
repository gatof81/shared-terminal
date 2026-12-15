// Final pass (#7953): the «Conocimiento» group in Búsqueda (#1218, 25.09) against the lab backend.
import { chromium, BASE, login } from "./lib.mjs";
import { readFileSync } from "node:fs";
const S = JSON.parse(readFileSync("/tmp/e6q/r43-state.json", "utf8"));
const b = await chromium.launch();
const out = {};
for (const [name, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
	const page = await login(b, vp);
	const errs = [];
	page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
	page.on("pageerror", (e) => errs.push(`pageerror ${String(e).slice(0, 200)}`));
	const r = {};
	await page.goto(`${BASE}/#/projects/${S.PA}`);
	await page.waitForTimeout(2000);
	await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).first().click();
	const d = page.getByRole("dialog", { name: "Buscar" });
	await page.getByRole("combobox", { name: "Buscar" }).fill("base de datos");
	await page.waitForTimeout(2500);
	const group = d.getByRole("group", { name: "Conocimiento" });
	r.groups = await d.getByRole("group").evaluateAll((gs) => gs.map((g) => g.getAttribute("aria-label")));
	r.rows = await group.getByRole("option").evaluateAll((os) => os.map((o) => o.innerText.replace(/\n+/g, " ¶ ").slice(0, 200)));
	r.hits = await group.locator(".sr-hit").count();
	await page.screenshot({ path: `/tmp/e6q/ui6/${name}-search.png` });
	if (name === "phone" && (await d.getByRole("button", { name: "Filtros" }).count())) await d.getByRole("button", { name: "Filtros" }).click();
	await d.getByLabel("Incluir reemplazadas e invalidadas").check();
	await page.waitForTimeout(2000);
	r.rowsAll = await group.getByRole("option").evaluateAll((os) => os.map((o) => o.innerText.replace(/\n+/g, " ¶ ").slice(0, 120)));
	await page.screenshot({ path: `/tmp/e6q/ui6/${name}-search-all.png` });
	await group.getByRole("option").first().click();
	await page.waitForTimeout(1500);
	r.url = page.url().replace(BASE, "");
	r.title = await page.locator(".kn-d-title").first().innerText().catch(() => null);
	r.errs = errs;
	out[name] = r;
	await page.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));
