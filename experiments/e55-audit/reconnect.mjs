#!/usr/bin/env node
// Etapa 5.5 S1 (#269): what the UI shows vs what the API says after the
// browser loses the network, and after the backend restarts, with a topic open.
//   BASE=http://localhost:20080 ST=http://127.0.0.1:20070 BE='…/lab.sh be' node reconnect.mjs
// Runs Playwright's Chromium from frontend/node_modules.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright");
const BASE = process.env.BASE ?? "http://localhost:20080";
const ST = process.env.ST ?? "http://127.0.0.1:20070";
const BE = process.env.BE;
const OUT = process.env.OUT ?? "/tmp/e55r/ui";
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let failures = 0;
const check = (name, ok, ev) => {
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ev ? ` — ${String(ev).replace(/\s+/g, " ").slice(0, 400)}` : ""}`);
	return ok;
};
let cookie = "";
async function api(method, path, body) {
	if (!cookie) {
		const r = await fetch(`${ST}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: "lab-password-1234" }) });
		cookie = r.headers.get("set-cookie").split(";")[0];
	}
	for (let i = 0; ; i++)
		try {
			const r = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
			const t = await r.text();
			let j;
			try {
				j = JSON.parse(t);
			} catch {
				j = t;
			}
			return { status: r.status, body: j };
		} catch (e) {
			if (i > 60) throw e;
			await sleep(1000);
		}
}
async function waitFor(fn, ms = 60_000) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(400);
	}
}
const waitMsg = (id) => waitFor(async () => {
	const m = (await api("GET", `/api/acp/messages/${id}`)).body;
	return ["done", "failed", "uncertain"].includes(m.state) ? m : null;
});

// ── setup: a project, an agent, a topic ──
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `UI ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const agent = `u${tag}`;
await api("POST", "/api/sessions", { name: `acp ${agent}`, acpAgent: { name: agent, runtime: "st-test-agent", projectId: pid } });
await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === agent)?.runnerSeenAt, 90_000);
const conv = (await api("POST", "/api/acp/conversations", { projectId: pid, title: `reconexión ${tag}`, clientRequestId: randomUUID() })).body.id;
await waitMsg((await api("POST", "/api/acp/messages", { to: agent, body: "primero", conversationId: conv, clientId: randomUUID() })).body.id);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`console ${m.text()}`));
await page.goto(`${BASE}/`);
await page.fill("#auth-username", "labowner");
await page.fill("#auth-password", "lab-password-1234");
await page.keyboard.press("Enter");
await page.waitForSelector("#auth-username", { state: "detached", timeout: 20_000 }).catch(() => {});
await page.goto(`${BASE}/#/projects/${pid}/c/${conv}`);
const thread = () => page.locator("main, body").first().innerText();
check("topic open with the first answer", !!(await waitFor(async () => (await thread()).includes("Recibido por @" + agent + ": primero"), 30_000)));
await page.screenshot({ path: `${OUT}-0.png` });

// ── A: browser offline while things happen ──
await ctx.setOffline(true);
await sleep(1500);
const ids = [];
for (const t of ["esperá 2", "fuera dos", "fuera tres"]) ids.push((await api("POST", "/api/acp/messages", { to: agent, body: t, conversationId: conv, clientId: randomUUID() })).body.id);
const cancel = await api("POST", `/api/acp/messages/${ids[2]}/cancel`, {});
for (const id of ids) await waitMsg(id);
const task = await api("POST", "/api/acp/tasks", { projectId: pid, title: `tarea offline ${tag}`, type: "epic", conversationId: conv });
await ctx.setOffline(false);
const shown = await waitFor(async () => {
	const t = await thread();
	return t.includes("fuera dos") && t.includes("Recibido por @" + agent + ": fuera dos") ? t : null;
}, 45_000);
check("after reconnect: answers that landed while offline are shown", !!shown, shown ? "" : (await thread()).slice(-600));
const t1 = await thread();
check(`after reconnect: the message cancelled while offline (cancel ${cancel.status}) is not shown as waiting`, cancel.status !== 200 || !/fuera tres[\s\S]{0,200}(en cola|esperando|pendiente)/i.test(t1), t1.slice(-500));
await page.screenshot({ path: `${OUT}-a.png` });

// ── B: backend down while the person sends from the composer ──
if (BE) {
	execSync(`${BE} stop`);
	await sleep(1500);
	const input = page.getByRole("textbox", { name: "Mensaje" });
	await input.click();
	await input.fill(`@${agent} enviado con el backend caído ${tag}`);
	await page.getByRole("button", { name: "Enviar" }).click();
	await sleep(3000);
	const during = await thread();
	const draft = await input.inputValue().catch(() => "");
	await page.screenshot({ path: `${OUT}-b-down.png` });
	console.log(`INFO while down: draft=${JSON.stringify(draft)} tail=${JSON.stringify(during.slice(-300))}`);
	check("while down: the text is not lost (kept in the box or shown as failed/retrying)", draft.includes("backend caído") || /backend caído[\s\S]{0,300}(no se pudo|reintentar|error|sin conexión|falló)/i.test(during), during.slice(-300));
	execSync(`${BE} start`);
	await sleep(8000);
	const rows = (await api("GET", `/api/acp/conversations/${conv}/feed`)).body;
	const list = rows.messages ?? rows.items ?? rows;
	const landed = (Array.isArray(list) ? list : []).filter((m) => String(m.body ?? "").includes("backend caído"));
	const after = await thread();
	await page.screenshot({ path: `${OUT}-b-up.png` });
	console.log(`INFO after up: API rows with the text: ${landed.length} (${landed.map((m) => m.state).join(",")}); UI shows it: ${after.includes("backend caído")}`);
	check("after the backend is back: UI and API agree on whether it was sent", landed.length === 0 ? !/backend caído[\s\S]{0,200}(Recibido|en cola|trabajando)/.test(after) : after.includes("backend caído"), `api ${landed.length}`);
	check("after the backend is back: never sent twice", landed.length <= 1, String(landed.length));
	// A new message after the restart reaches the UI live (socket reconnected).
	const id = (await api("POST", "/api/acp/messages", { to: agent, body: "después del reinicio", conversationId: conv, clientId: randomUUID() })).body.id;
	await waitMsg(id);
	check("after the backend is back: live updates resume", !!(await waitFor(async () => (await thread()).includes("Recibido por @" + agent + ": después del reinicio"), 30_000)));
}
check("no page errors", errors.length === 0, errors.slice(0, 5).join(" | "));
await browser.close();
console.log(`\n${failures} FAIL`);
process.exit(failures ? 1 : 0);
