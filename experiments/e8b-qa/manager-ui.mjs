// Run: PLAYWRIGHT_MJS=<frontend>/node_modules/playwright/index.mjs DB_PATH=$LAB/db/n.sqlite node manager-ui.mjs, with the lab backend on :20810 and the frontend of the same ref on vite :20820 (VITE_API_URL=http://localhost:20810).
// Registration is rate-limited per IP: six accounts need a backend restart in between (ONLY=mobile2 runs the rest).
// The Manager's create from the new-session dialog (#1321, PR #1358 bef6a8e7) against the lab's real backend.
const { chromium } = await import(process.env.PLAYWRIGHT_MJS ?? "playwright");
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
const BE = "http://localhost:20810", FE = "http://localhost:20820";
const DB = process.env.DB_PATH ?? "/tmp/st-tmp/e8b-qa/lab4/db/n.sqlite";
const OUT = process.env.OUT ?? "/tmp/st-tmp/e8b-qa/mgrui"; mkdirSync(OUT, { recursive: true });
const q = (sql, ...p) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(sql).all(...p); } finally { d.close(); } };
let fails = 0;
const check = (n, ok, ev) => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"} ${n}${ev !== undefined ? ` — ${JSON.stringify(ev).slice(0, 300)}` : ""}`); };
const cookieOf = async (path, body) => { const r = await fetch(BE + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); return { status: r.status, cookie: r.headers.get("set-cookie")?.split(";")[0], body: await r.json().catch(() => null) }; };
const api = async (cookie, method, path, body) => { const r = await fetch(BE + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) }); return { status: r.status, body: await r.json().catch(() => null) }; };
// The lab's admin (first account) mints one invite per account.
let admin = (await cookieOf("/api/auth/register", { username: "labadmin", password: "lab-password-1234" })).cookie ?? (await cookieOf("/api/auth/login", { username: "labadmin", password: "lab-password-1234" })).cookie;
async function account(name) {
	const inv = await api(admin, "POST", "/api/invites", {});
	const code = inv.body?.code ?? inv.body?.inviteCode ?? inv.body?.token;
	const r = await cookieOf("/api/auth/register", { username: name, password: "lab-password-1234", inviteCode: code });
	if (!r.cookie) throw new Error(`account ${name}: ${r.status} ${JSON.stringify(r.body)} invite ${JSON.stringify(inv.body)}`);
	return { name, cookie: r.cookie, id: q("SELECT id FROM users WHERE username = ?", name)[0].id };
}
const b = await chromium.launch();
async function page(u, mobile) {
	const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
	const [k, v] = u.cookie.split("=");
	await ctx.addCookies([{ name: k, value: v, domain: "localhost", path: "/", httpOnly: true, secure: true, sameSite: "Lax" }]);
	const p = await ctx.newPage();
	p.errors = [];
	p.on("pageerror", (e) => p.errors.push(e.message));
	await p.goto(`${FE}/`);
	await p.waitForTimeout(1500);
	return p;
}
async function openSidebar(p, mobile) {
	if (!mobile) return;
	if (await p.locator("body").evaluate((x) => x.classList.contains("home-on"))) return;
	if (!(await p.locator("main").evaluate((el) => el.classList.contains("sidebar-open")))) await p.click("#sidebar-toggle");
	await p.waitForTimeout(400);
}
async function openDialog(p, mobile) {
	await openSidebar(p, mobile);
	await p.click("#new-session-btn");
	await p.waitForTimeout(800);
}
const rows = (uid) => ({
	agents: q("SELECT name, profile, project_id FROM acp_agents WHERE owner_user_id = ?", uid),
	projects: q("SELECT name, kind FROM projects WHERE owner_user_id = ?", uid),
	sessions: q("SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?", uid)[0].n,
});
for (const mobile of (process.env.ONLY === "mobile2" ? [true] : [false, true])) {
	const V = mobile ? "teléfono" : "escritorio";
	// 1. Create with «Crear mi Manager»; then the option is gone.
	if (process.env.ONLY !== "mobile2") {
	const x = await account(`${mobile ? "m" : "d"}-crea`);
	let p = await page(x, mobile);
	await openDialog(p, mobile);
	check(`${V} · la casilla «Crear mi Manager» aparece sin Manager`, await p.locator("#new-session-manager").isVisible());
	await p.locator("#new-session-manager").check();
	check(`${V} · marcada: nombre «Manager», sin agente/proyecto/runtime`, (await p.locator("#new-session-input").inputValue()) === "Manager" && !(await p.locator("#new-session-acp-agent").isVisible()) && !(await p.locator("#new-session-acp-project").isVisible()));
	await p.click("#new-session-submit");
	await p.waitForTimeout(4000);
	await p.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-1-creado.png` });
	check(`${V} · crear → #/manager`, /#\/manager/.test(p.url()), p.url());
	const r1 = rows(x.id);
	check(`${V} · queda un agente (perfil manager), un espacio y ningún proyecto nuevo`, r1.agents.length === 1 && r1.agents[0].profile === "manager" && r1.projects.length === 1 && r1.projects[0].kind === "personal" && r1.sessions === 1, r1);
	await p.goto(`${FE}/`); await p.waitForTimeout(1500);
	await openSidebar(p, mobile);
	check(`${V} · la fila Manager está en el riel`, await p.locator("#session-list a.manager-row").isVisible());
	await p.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-2-fila.png` });
	await p.click("#new-session-btn"); await p.waitForTimeout(800);
	check(`${V} · con el Manager creado la casilla no aparece`, !(await p.locator("#new-session-manager").isVisible()) && (await p.locator("#new-session-acp-agent").isVisible()));
	// Repeat by API: the backend says it exists (replayed), nothing more is created.
	const rep = await api(x.cookie, "POST", "/api/sessions", { name: "Manager", acpAgent: { name: "manager", profile: "manager" } });
	check(`${V} · repetir el alta: 200 replayed, sin filas nuevas`, rep.status === 200 && rep.body?.replayed === true && JSON.stringify(rows(x.id)) === JSON.stringify(r1), { status: rep.status, replayed: rep.body?.replayed });
	check(`${V} · sin pageerror`, p.errors.length === 0, p.errors);
	await p.context().close();
	}
	let p;
	// 2. Created meanwhile elsewhere: «Ya tenés un Manager. Abrir ›».
	const y = await account(`${mobile ? "m" : "d"}-otra`);
	p = await page(y, mobile);
	await openDialog(p, mobile);
	await p.locator("#new-session-manager").check();
	const other = await api(y.cookie, "POST", "/api/sessions", { name: "Manager", acpAgent: { name: "manager", profile: "manager" } });
	await p.click("#new-session-submit"); await p.waitForTimeout(2500);
	const exists = p.locator("#new-session-manager-exists");
	check(`${V} · creado en otra pestaña: «Ya tenés un Manager. Abrir ›» y la casilla se oculta`, other.status === 201 && (await exists.isVisible()) && (await exists.innerText()).includes("Ya tenés un Manager") && !(await p.locator("#new-session-manager").isVisible()), { other: other.status, text: await exists.innerText().catch(() => null) });
	await p.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-3-ya-existe.png` });
	check(`${V} · sigue habiendo un solo Manager`, rows(y.id).agents.length === 1 && rows(y.id).sessions === 1, rows(y.id));
	await exists.getByRole("link", { name: "Abrir ›" }).click(); await p.waitForTimeout(1500);
	check(`${V} · «Abrir ›» lleva a #/manager`, /#\/manager/.test(p.url()), p.url());
	check(`${V} · sin pageerror`, p.errors.length === 0, p.errors);
	await p.context().close();
	// 3. A common agent already called @manager.
	const z = await account(`${mobile ? "m" : "d"}-ocupado`);
	const pr = await api(z.cookie, "POST", "/api/projects", { name: "Proyecto común", clientRequestId: crypto.randomUUID() });
	const common = await api(z.cookie, "POST", "/api/sessions", { name: "acp manager común", acpAgent: { name: "manager", runtime: "st-test-agent", projectId: pr.body.projectId } });
	check(`${V} · hay un agente común @manager`, common.status === 201 && rows(z.id).agents[0]?.profile === "developer", { status: common.status });
	p = await page(z, mobile);
	await openDialog(p, mobile);
	await p.locator("#new-session-manager").check();
	await p.click("#new-session-submit"); await p.waitForTimeout(2500);
	const agent = p.locator("#new-session-acp-agent");
	const err = await p.locator("#new-session-acp-agent-error").innerText().catch(() => "");
	check(`${V} · 409: pide «Nombre interno», vacío y con el foco, con el error de @designer`, (await agent.isVisible()) && (await agent.inputValue()) === "" && (await agent.evaluate((e) => e === document.activeElement)) && /Ya hay un agente @manager que no es tu Manager/.test(err), err);
	await p.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-4-nombre-interno.png` });
	await agent.fill("asistente");
	await p.click("#new-session-submit"); await p.waitForTimeout(4000);
	const rz = rows(z.id);
	check(`${V} · con otro nombre se crea: el Manager @asistente en su espacio, el común intacto, ningún proyecto nuevo`, /#\/manager/.test(p.url()) && rz.agents.some((a) => a.name === "asistente" && a.profile === "manager") && rz.agents.some((a) => a.name === "manager" && a.profile === "developer") && rz.projects.filter((x) => x.kind === "project").length === 1 && rz.projects.filter((x) => x.kind === "personal").length === 1, { url: p.url(), rz });
	await p.goto(`${FE}/`); await p.waitForTimeout(1500); await openSidebar(p, mobile);
	const row = p.locator("#session-list a.manager-row");
	check(`${V} · la fila se llama «Manager» aunque el nombre interno sea otro`, (await row.isVisible()) && /Manager/.test(await row.innerText()), await row.innerText().catch(() => null));
	await p.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-5-fila-asistente.png` });
	check(`${V} · sin pageerror`, p.errors.length === 0, p.errors);
	await p.context().close();
}
await b.close();
console.log(fails ? `${fails} FAIL` : "all PASS");
