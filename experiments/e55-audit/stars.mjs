#!/usr/bin/env node
// Etapa 5.5 cierre (#468): the parts of the ★ rows 18.01, 6.15 and 3.01 that
// had only unit tests or the e2e against the mock, now against the real
// backend (fake-Docker lab of 5d-sim/local/lab.sh) and the production build
// of the frontend (`vite build` + `vite preview`, cross-origin like Pages →
// Tunnel). Independent sources: the browser's cookie jar, the backend's
// answers to a raw fetch, the WebSocket frames, the SQLite file, /proc.
//   ST=http://127.0.0.1:20010 BASE=http://localhost:20020 DB_PATH=… BE='…/lab.sh be' LAB=… node stars.mjs [L] [R] [B]
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { BASE, ST, api, browserLogin, check, chromium, failures, sleep, waitFor } from "./lablib.mjs";

const only = new Set(process.argv.slice(2));
const run = (k) => only.size === 0 || only.has(k);
const BE = process.env.BE;
const LAB = process.env.LAB;
const OUT = process.env.OUT ?? "/tmp/stars";
const tag = randomUUID().slice(0, 4);
const browser = await chromium.launch();
const errors = [];
const watch = (page, name) => {
	page.on("pageerror", (e) => errors.push(`${name} pageerror ${e.message}`));
	page.on("console", (m) => m.type() === "error" && !/Failed to load resource|ERR_CONNECTION_REFUSED|WebSocket connection/.test(m.text()) && errors.push(`${name} console ${m.text()}`));
};
const loginForm = (page) => page.locator("#auth-username");
// The backend's view of a cookie jar: a raw request with exactly that cookie.
const statusWith = async (cookie) => {
	const r = await fetch(`${ST}/api/auth/status`, { headers: cookie ? { cookie } : {} });
	return { status: r.status, body: await r.json().catch(() => null) };
};
const sessionsWith = async (cookie) => (await fetch(`${ST}/api/sessions`, { headers: cookie ? { cookie } : {} })).status;

await api("GET", "/api/auth/status"); // registers the lab owner on a fresh database

// ── L · 18.01 login, logout, relogin ─────────────────────────────────────────
if (run("L")) {
	const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
	const page = await ctx.newPage();
	watch(page, "L");
	await page.goto(`${BASE}/`);
	check("18.01", "a fresh browser lands on the login form", await loginForm(page).isVisible({ timeout: 15_000 }).catch(() => false));
	await page.fill("#auth-username", "labowner");
	await page.fill("#auth-password", "wrong-password-0000");
	await page.keyboard.press("Enter");
	await sleep(1500);
	const jar0 = await ctx.cookies();
	check("18.01", "a wrong password keeps the login form and sets no cookie", (await loginForm(page).isVisible()) && jar0.length === 0, JSON.stringify(jar0.map((c) => c.name)));
	await browserLogin(page);
	const inApp = await waitFor(async () => (await page.locator("#app-view").isVisible()) && !(await loginForm(page).isVisible()), 20_000);
	check("18.01", "the right password opens the app", !!inApp);
	const jar = await ctx.cookies(ST.replace("127.0.0.1", "localhost"));
	const c = jar.find((x) => x.httpOnly);
	check("18.01", "the session cookie is httpOnly, SameSite=None and Secure (production mode)", !!c && c.sameSite === "None" && c.secure, JSON.stringify(jar.map(({ name, httpOnly, sameSite, secure, domain, expires }) => ({ name, httpOnly, sameSite, secure, domain, ttlH: Math.round((expires - Date.now() / 1000) / 3600) }))));
	const docCookie = await page.evaluate(() => document.cookie);
	check("18.01", "the page's JS cannot read it (document.cookie)", c && !docCookie.includes(c.name), JSON.stringify(docCookie));
	const before = c ? `${c.name}=${c.value}` : "";
	check("18.01", "the backend accepts that cookie (status + a gated route)", (await statusWith(before)).body?.authenticated === true && (await sessionsWith(before)) === 200, JSON.stringify((await statusWith(before)).body));
	await page.reload();
	check("18.01", "a reload keeps the session (no login form)", !!(await waitFor(async () => (await page.locator("#app-view").isVisible()) && !(await loginForm(page).isVisible()), 15_000)));
	// Logout from the account menu, as a person does.
	if (await page.locator("#user-menu-btn").isVisible()) await page.click("#user-menu-btn");
	else {
		await page.click("#sidebar-toggle").catch(() => {});
		await page.click("#sidebar-account-btn");
	}
	await page.locator('[role="menu"].action-menu [data-action="logout"]').click();
	check("18.01", "logout returns to the login form", !!(await waitFor(() => loginForm(page).isVisible(), 15_000)));
	const jarAfter = (await ctx.cookies(ST.replace("127.0.0.1", "localhost"))).filter((x) => x.httpOnly);
	check("18.01", "logout deletes the cookie from the browser", jarAfter.length === 0, JSON.stringify(jarAfter.map((x) => x.name)));
	const inPage = await page.evaluate(async (st) => {
		const r = await fetch(`${st}/api/sessions`, { credentials: "include" });
		return r.status;
	}, ST.replace("127.0.0.1", "localhost"));
	check("18.01", "after logout the page's own requests get 401", inPage === 401, String(inPage));
	await page.reload();
	check("18.01", "after logout a reload stays on the login form", await loginForm(page).isVisible({ timeout: 15_000 }).catch(() => false));
	// Not a FAIL of 18.01 (its «Esperado» is the cookie and the return to the
	// login): the JWT is stateless, so a copy of the cookie taken before the
	// logout keeps working until it expires. Recorded for C2 (#466).
	const replay = await statusWith(before);
	console.log(`INFO 18.01 a copy of the cookie taken before the logout, replayed after it: /auth/status authenticated=${replay.body?.authenticated}, /api/sessions ${await sessionsWith(before)}`);
	await browserLogin(page);
	check("18.01", "relogin opens the app again", !!(await waitFor(async () => (await page.locator("#app-view").isVisible()) && !(await loginForm(page).isVisible()), 20_000)));
	await page.screenshot({ path: `${OUT}-L.png` });
	await ctx.close();
}

// ── R · 6.15 live updates to two open tabs; reload on reconnect ──────────────
if (run("R")) {
	const waitMsg = (id) => waitFor(async () => {
		const m = (await api("GET", `/api/acp/messages/${id}`)).body;
		return ["done", "failed", "uncertain"].includes(m.state) ? m : null;
	}, 60_000);
	const pid = (await api("POST", "/api/projects", { name: `Live ${tag}`, clientRequestId: randomUUID() })).body.projectId;
	const agent = `l${tag}`;
	await api("POST", "/api/sessions", { name: `acp ${agent}`, acpAgent: { name: agent, runtime: "st-test-agent", projectId: pid } });
	await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === agent)?.runnerSeenAt, 90_000);
	const conv = (await api("POST", "/api/acp/conversations", { projectId: pid, title: `en vivo ${tag}`, clientRequestId: randomUUID() })).body.id;
	await waitMsg((await api("POST", "/api/acp/messages", { to: agent, body: "primero", conversationId: conv, clientId: randomUUID() })).body.id);
	const topic = `${BASE}/#/projects/${pid}/c/${conv}`;
	const open = async (name) => {
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
		const page = await ctx.newPage();
		watch(page, name);
		const frames = [];
		let sockets = 0;
		let navs = 0;
		page.on("framenavigated", (f) => f === page.mainFrame() && navs++);
		// Tab 2's socket goes through a route we can cut: `blocked` closes the
		// live one and refuses reconnects, as a network drop does to one tab.
		const ctl = { blocked: false, server: null };
		await page.routeWebSocket(/\/ws\/acp/, (ws) => {
			// 4000: an application close code (1006 cannot be sent); a route that
			// never connects would leave the page a mock socket that looks open.
			if (ctl.blocked) return void ws.close({ code: 4000, reason: "lab cut" }).catch(() => {});
			sockets++;
			const server = ws.connectToServer();
			ctl.server = server;
			server.onMessage((m) => {
				frames.push({ at: Date.now(), m: String(m) });
				ws.send(m);
			});
			ws.onMessage((m) => server.send(m));
			ws.onClose(() => server.close().catch(() => {}));
			server.onClose(() => ws.close().catch(() => {}));
		});
		await browserLogin(page);
		await page.goto(topic);
		return { ctx, page, frames, ctl, sockets: () => sockets, navs: () => navs };
	};
	const t1 = await open("R1");
	const t2 = await open("R2");
	const thread = (t) => t.page.locator("#project-view .ps-topic .acp-chat-thread").innerText().catch(() => "");
	const shows = (t, s, ms = 30_000) => waitFor(async () => (await thread(t)).includes(s), ms);
	check("6.15", "both tabs open the topic with the first answer", !!(await shows(t1, `Recibido por @${agent}: primero`)) && !!(await shows(t2, `Recibido por @${agent}: primero`)));
	const navs0 = t2.navs();
	const f0 = t2.frames.length;
	// Tab 1 sends from the composer; tab 2 must see the message and the answer live.
	const input = t1.page.getByRole("textbox", { name: "Mensaje" });
	await input.click();
	await input.fill(`@${agent} desde la pestaña 1 ${tag}`);
	await t1.page.getByRole("button", { name: "Enviar" }).click();
	const t0 = Date.now();
	// The composer's text keeps the mention, and the test agent echoes the body:
	// the message and its answer both carry the phrase.
	const twice = (t, s, ms = 30_000) => waitFor(async () => (await thread(t)).split(s).length - 1 >= 2, ms);
	const seen = await twice(t2, `desde la pestaña 1 ${tag}`);
	const newFrames = t2.frames.slice(f0).map((f) => { try { return JSON.parse(f.m).type; } catch { return "?"; } });
	check("6.15", "tab 2 shows tab 1's message and the agent's answer without a reload", !!seen && t2.navs() === navs0, `${Date.now() - t0} ms; navigations ${t2.navs() - navs0}; frames ${JSON.stringify(newFrames)}`);
	check("6.15", "tab 2 received message frames on /ws/acp (not a poll)", newFrames.some((t) => /message/.test(t)), JSON.stringify([...new Set(newFrames)]));
	// Cut tab 2's socket and keep it down past the 3 s banner threshold; tab 1 writes meanwhile.
	t2.ctl.blocked = true;
	await t2.ctl.server?.close().catch(() => {});
	const DOWN = "Sin conexión en vivo · reintentando…";
	const banner = await waitFor(async () => (await t2.page.locator(".acp-live-banner").filter({ hasText: DOWN }).count()) > 0, 10_000, 200);
	check("6.15", "tab 2 shows «Sin conexión en vivo» while its socket is down", !!banner);
	const s0 = t2.sockets();
	await input.fill(`@${agent} mientras la pestaña 2 está sin socket ${tag}`);
	await t1.page.getByRole("button", { name: "Enviar" }).click();
	const answered = await twice(t1, `mientras la pestaña 2 está sin socket ${tag}`);
	check("6.15", "tab 1 gets its answer while tab 2 is cut", !!answered);
	const missed = (await thread(t2)).includes(`mientras la pestaña 2 está sin socket ${tag}`);
	console.log(`INFO 6.15 while cut, tab 2 already showed the new message: ${missed} (expected false)`);
	t2.ctl.blocked = false;
	const back = await twice(t2, `mientras la pestaña 2 está sin socket ${tag}`, 45_000);
	check("6.15", "on reconnect tab 2 reloads the topic: the exchange it missed appears, no page reload", !!back && t2.navs() === navs0 && !missed, `sockets ${s0} → ${t2.sockets()}; navigations ${t2.navs() - navs0}`);
	check("6.15", "tab 2 says «Conectado» and then clears the banner", !!(await waitFor(async () => (await t2.page.locator(".acp-live-banner").first().textContent()) === "", 10_000, 200)));
	// Backend restart: both tabs come back and live updates resume.
	if (BE) {
		execSync(`${BE} stop`);
		await sleep(4000);
		execSync(`${BE} start`);
		const id = (await api("POST", "/api/acp/messages", { to: agent, body: `después del reinicio ${tag}`, conversationId: conv, clientId: randomUUID() })).body.id;
		await waitMsg(id);
		check("6.15", "after a backend restart both tabs show what was written after it", !!(await shows(t1, `Recibido por @${agent}: después del reinicio ${tag}`, 45_000)) && !!(await shows(t2, `Recibido por @${agent}: después del reinicio ${tag}`, 45_000)));
	}
	const txt = await thread(t2);
	const dup = (txt.match(new RegExp(`desde la pestaña 1 ${tag}`, "g")) ?? []).length;
	check("6.15", "nothing shown twice in tab 2", dup <= 2, `occurrences ${dup} (message + answer)`);
	await t2.page.screenshot({ path: `${OUT}-R.png` });
	await t1.ctx.close();
	await t2.ctx.close();
}

// ── B · 3.01 the runner starts only after the creation bootstrap ─────────────
if (run("B")) {
	const pid = (await api("POST", "/api/projects", { name: `Boot ${tag}`, clientRequestId: randomUUID() })).body.projectId;
	const agent = `b${tag}`;
	const SLOW = 12;
	const created = Date.now();
	const r = await api("POST", "/api/sessions", {
		name: `acp ${agent}`,
		config: { postCreateCmd: `sleep ${SLOW}; date +%s%3N > .st-boot-done-${tag}` },
		acpAgent: { name: agent, runtime: "st-test-agent", projectId: pid },
	});
	check("3.01", "agent session with a slow postCreate is created", r.status === 201 || r.status === 200, `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
	const sid = r.body.sessionId ?? r.body.id ?? r.body.session?.sessionId;
	const seenAt = await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === agent)?.runnerSeenAt, 120_000, 250);
	const firstSeen = Date.now();
	// The marker the postCreate wrote last, found on disk (fake containers are directories).
	let done = null;
	const find = (dir, depth = 0) => {
		if (done || depth > 6) return;
		for (const e of readdirSync(dir, { withFileTypes: true })) {
			const p = `${dir}/${e.name}`;
			if (e.isFile() && e.name === `.st-boot-done-${tag}`) done = Number(readFileSync(p, "utf8").trim());
			else if (e.isDirectory() && !e.isSymbolicLink()) try { find(p, depth + 1); } catch {}
		}
	};
	if (LAB) find(LAB);
	// The runner's own process start (/proc), for the agent's session only.
	let runnerStart = null;
	// Start time in ms since the epoch from /proc/uptime (centiseconds), not
	// btime (whole seconds: up to 1 s of error, enough to invert the order).
	const hz = 100;
	const boot = Date.now() / 1000 - Number(readFileSync("/proc/uptime", "utf8").split(" ")[0]);
	for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const cmd = readFileSync(`/proc/${p}/cmdline`, "utf8");
			const env = readFileSync(`/proc/${p}/environ`, "utf8");
			if (/runner\.mjs/.test(cmd) && sid && env.includes(sid)) {
				const st = readFileSync(`/proc/${p}/stat`, "utf8").split(") ")[1].split(" ");
				const t = (boot + Number(st[19]) / hz) * 1000;
				if (runnerStart === null || t < runnerStart) runnerStart = t;
			}
		} catch {}
	}
	let dbBoot = null;
	if (process.env.DB_PATH && sid) {
		const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
		dbBoot = db.prepare("SELECT bootstrapped_at FROM session_configs WHERE session_id = ?").all(sid)[0]?.bootstrapped_at ?? null;
		db.close();
	}
	const log = (await api("GET", `/api/sessions/${sid}/bootstrap-log`)).body?.log ?? "";
	const ev = `created +0; postCreate done +${done ? done - created : "?"} ms; runner process start +${runnerStart ? Math.round(runnerStart - created) : "?"} ms; runnerSeenAt ${seenAt} (seen by the poll at +${firstSeen - created} ms); session_configs.bootstrapped_at ${dbBoot}; bootstrap log ${JSON.stringify(log.slice(-160))}`;
	check("3.01", `the postCreate (${SLOW} s) ran and finished`, !!done && done - created >= SLOW * 1000, ev);
	check("3.01", "the runner process started only after the postCreate finished (/proc)", !!done && !!runnerStart && runnerStart >= done - 10, ev);
	check("3.01", "the agent is reported online only after the bootstrap", !!done && Date.parse(seenAt) >= done - 1000, ev);
	const msg = (await api("POST", "/api/acp/messages", { to: agent, body: "hola", clientId: randomUUID() })).body.id;
	const m = await waitFor(async () => {
		const x = (await api("GET", `/api/acp/messages/${msg}`)).body;
		return x.state === "done" ? x : null;
	}, 60_000);
	check("3.01", "the agent answers once online", !!m);
}

check("—", "no page errors", errors.length === 0, errors.slice(0, 5).join(" | "));
await browser.close();
console.log(`\n${failures} FAIL`);
process.exit(failures ? 1 : 0);
