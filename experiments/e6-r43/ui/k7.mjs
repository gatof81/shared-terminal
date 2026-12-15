// Final pass (#7953): «cont» = the continuation note in its topic + «Ahora» of the run it started;
// «ready» = Equipo «N tareas listas». Desktop and phone; screenshots in /tmp/e6q/ui6.
import { chromium, BASE, login } from "./lib.mjs";
import { readFileSync } from "node:fs";
const S = JSON.parse(readFileSync("/tmp/e6q/r43-state.json", "utf8"));
const mode = process.argv[2];
const txt = async (loc) => ((await loc.count()) ? (await loc.first().innerText()).replace(/\n+/g, " ¶ ").slice(0, 900) : null);
const b = await chromium.launch();
const out = {};
for (const [name, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
	const page = await login(b, vp);
	const errs = [];
	page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
	page.on("pageerror", (e) => errs.push(`pageerror ${String(e).slice(0, 200)}`));
	const r = {};
	const shot = (k) => page.screenshot({ path: `/tmp/e6q/ui6/${name}-${k}.png` });
	if (mode === "cont") {
		const c = S.UI_CONT;
		await page.goto(`${BASE}/#/projects/${S.PA}/tasks/${c.task}`);
		await page.waitForTimeout(2000);
		r.nowRunning = await txt(page.locator(".tb-now"));
		await shot("now-started");
		await page.goto(`${BASE}/#/projects/${S.PA}/c/${c.conv}`);
		await page.waitForTimeout(2500);
		const n = page.locator(".acp-cont-note").last();
		r.notes = await page.locator(".acp-cont-note").count();
		await n.scrollIntoViewIfNeeded().catch(() => {});
		r.note = await txt(n);
		r.bodyHidden = !(await n.getByText(/Seguí con la tarea/).first().isVisible().catch(() => false));
		const vt = n.getByText("Ver el texto");
		if (await vt.count()) { await vt.first().click(); await page.waitForTimeout(300); r.bodyShown = await n.getByText(/Seguí con la tarea/).first().isVisible(); }
		await shot("cont-note");
		const tb = n.getByRole("button", { name: `Abrir la tarea #${c.task}` });
		r.taskBtn = await tb.count();
		if (r.taskBtn) { await tb.click(); await page.waitForTimeout(800); r.taskUrl = page.url().replace(BASE, ""); }
		// Not news: the conversation list item of c7 vs the API's unread.
		await page.goto(`${BASE}/#/projects/${S.PA}`);
		await page.waitForTimeout(1500);
	}
	if (mode === "ready") {
		await page.goto(`${BASE}/#/projects/${S.PA}`);
		await page.waitForTimeout(2500);
		r.ready = await txt(page.getByText(/\d+ tareas? listas?/));
		r.equipo = (await page.evaluate(() => document.body.innerText)).match(/Equipo[\s\S]{0,400}/)?.[0].replace(/\n+/g, " ¶ ");
		await shot("ready");
	}
	r.errs = errs;
	out[name] = r;
	await page.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));
