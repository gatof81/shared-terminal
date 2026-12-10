#!/usr/bin/env node
// Etapa 5.5 S12 (#305) D/E in the browser: what a topic shows for each recipient (its row:
// «en cola — <why>», «trabajando», «respondió») against the database, sampled every 300 ms
// while the queue moves. Desktop and phone viewports. Lab: 5d-sim/local/lab.sh + vite.
//   BASE=http://localhost:20420 ST=http://127.0.0.1:20410 DB_PATH=/tmp/e55s/db/n.sqlite node ui-states.mjs
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright");
const BASE = process.env.BASE ?? "http://localhost:20420";
const ST = process.env.ST ?? "http://127.0.0.1:20410";
const DB_PATH = process.env.DB_PATH ?? "/tmp/e55s/db/n.sqlite";
const OUT = process.env.OUT ?? "/tmp/e55s/ui";
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let failures = 0;
const check = (name, ok, ev) => {
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${ev !== undefined ? ` — ${(typeof ev === "string" ? ev : JSON.stringify(ev)).replace(/\s+/g, " ").slice(0, 600)}` : ""}`);
	return ok;
};
const note = (name, ev) => console.log(`NOTE ${name} — ${(typeof ev === "string" ? ev : JSON.stringify(ev)).replace(/\s+/g, " ").slice(0, 900)}`);
function q(sql, ...p) {
	const d = new DatabaseSync(DB_PATH, { readOnly: true });
	try {
		d.exec("PRAGMA busy_timeout = 5000");
		return d.prepare(sql).all(...p);
	} finally {
		d.close();
	}
}
const row = (id) => q("SELECT * FROM agent_messages WHERE id = ?", id)[0];
let cookie = "";
async function api(method, path, body) {
	if (!cookie) {
		const b = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
		for (const p of ["/api/auth/register", "/api/auth/login"]) {
			const r = await fetch(ST + p, { method: "POST", headers: { "content-type": "application/json" }, body: b });
			const s = r.headers.get("set-cookie");
			if (s) {
				cookie = s.split(";")[0];
				break;
			}
		}
	}
	const r = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const t = await r.text();
	try {
		return { status: r.status, body: JSON.parse(t) };
	} catch {
		return { status: r.status, body: t };
	}
}
async function until(fn, ms = 60_000, every = 300) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const send = async (to, body, conv, work) => (await api("POST", "/api/acp/messages", { to, body, conversationId: conv, ...(work ? { work } : {}), clientId: randomUUID() })).body;
const msgOf = (r) => (Array.isArray(r) ? r[0] : (r.message ?? r.messages?.[0] ?? r));
const done = (id, ms = 90_000) => until(async () => (["done", "failed", "uncertain"].includes(row(id)?.state) ? row(id) : null), ms);

// ── setup ──
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `UI S12 ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const Y = `uy${tag}`; // 1 slot, conversations not in parallel
const W = `uw${tag}`; // 2 slots, works
for (const a of [Y, W]) {
	const r = await api("POST", "/api/sessions", { name: `acp ${a}`, acpAgent: { name: a, runtime: "st-test-agent", projectId: pid } });
	if (r.status !== 201) throw new Error(`agent ${a}: ${r.status} ${JSON.stringify(r.body)}`);
}
await until(async () => (await api("GET", "/api/acp/agents")).body.filter((a) => [Y, W].includes(a.name) && a.runnerSeenAt).length === 2, 90_000);
await api("PATCH", `/api/acp/agents/${W}`, { maxConcurrency: 2 });
const conv = async (t) => (await api("POST", "/api/acp/conversations", { projectId: pid, title: t, clientRequestId: randomUUID() })).body.id;
const T1 = await conv(`uno ${tag}`);
const T2 = await conv(`dos ${tag}`);

const browser = await chromium.launch();
const errors = [];
async function open(viewport, label) {
	const ctx = await browser.newContext({ viewport, ...(viewport.width < 600 ? { isMobile: true, hasTouch: true } : {}) });
	const page = await ctx.newPage();
	page.on("pageerror", (e) => errors.push(`${label} pageerror ${e.message}`));
	await page.goto(`${BASE}/`);
	await page.fill("#auth-username", "labowner");
	await page.fill("#auth-password", "lab-password-1234");
	await page.keyboard.press("Enter");
	await page.waitForSelector("#auth-username", { state: "detached", timeout: 20_000 }).catch(() => {});
	return { ctx, page };
}
/** The text of a message's row in the open topic (the element carrying its id). */
const rowText = async (page, id) => {
	const el = page.locator(`[data-ids~="${id}"]`).first();
	return (await el.count()) ? (await el.innerText()).replace(/\s+/g, " ") : null;
};
/** DB state → what the row must say. */
const expectFor = (m) => (m.state === "pending" ? /en cola/ : m.state === "running" ? /trabajando/ : m.state === "done" ? /✓ @|respondió/ : /./);
/** Samples the rows of ids every 300 ms until all are terminal: mismatches lasting more than `grace` ms. */
async function watch(page, ids, label, grace = 2500) {
	const seen = new Map(ids.map((id) => [id, []]));
	const bad = new Map();
	for (;;) {
		const now = Date.now();
		let allDone = true;
		for (const id of ids) {
			const m = row(id);
			const t = (await rowText(page, id)) ?? "";
			if (!["done", "failed", "uncertain"].includes(m.state)) allDone = false;
			const ok = expectFor(m).test(t);
			const arr = seen.get(id);
			const k = `${m.state}|${/en cola[^·|]*/.exec(t)?.[0]?.trim() ?? (/trabajando/.test(t) ? "trabajando" : /✓ @/.test(t) ? "✓"  : t.slice(-40))}`;
			if (arr.at(-1)?.k !== k) arr.push({ k, t: now });
			if (!ok) {
				if (!bad.has(id)) bad.set(id, { since: now, db: m.state, ui: t.slice(-120) });
			} else if (bad.has(id)) {
				const b = bad.get(id);
				if (now - b.since > grace) b.long = now - b.since;
				else bad.delete(id);
			}
		}
		if (allDone) break;
		await sleep(300);
	}
	await sleep(1500);
	for (const id of ids) {
		const m = row(id);
		const t = (await rowText(page, id)) ?? "";
		if (!expectFor(m).test(t)) bad.set(id, { since: 0, long: 9999, db: m.state, ui: t.slice(-120), final: true });
	}
	const long = [...bad.entries()].filter(([, b]) => b.long || b.final);
	note(`${label}: what each row said, in order`, Object.fromEntries([...seen.entries()].map(([id, a]) => [id, a.map((x) => x.k)])));
	check(`${label}: every row agreed with the database (live, ≤ ${grace} ms lag)`, long.length === 0, Object.fromEntries(long));
	return seen;
}

for (const [vp, label] of [
	[{ width: 1280, height: 800 }, "desktop"],
	[{ width: 390, height: 844 }, "phone"],
]) {
	const { ctx, page } = await open(vp, label);
	await page.goto(`${BASE}/#/projects/${pid}/c/${T1}`);
	await sleep(2000);
	// Y: one slot. M runs in T1; N waits behind it (session-busy) in T1; O waits in T2 (checkout-busy, shown there).
	const M = msgOf(await send(Y, "esperá 8", T1));
	await until(async () => row(M.id).state === "running", 20_000);
	const N = msgOf(await send(Y, `hola cola ${label}`, T1));
	const O = msgOf(await send(Y, `hola otro tema ${label}`, T2));
	await until(async () => (await rowText(page, N.id)) !== null, 15_000);
	const nText = await rowText(page, N.id);
	check(`${label}: queued behind the running message in the same topic says so`, /en cola — detrás del mensaje anterior/.test(nText ?? ""), nText);
	await page.screenshot({ path: `${OUT}-${label}-queue.png` });
	await watch(page, [M.id, N.id], `${label} T1`);
	// O, seen from its own topic
	await page.goto(`${BASE}/#/projects/${pid}/c/${T2}`);
	const oText = await until(async () => rowText(page, O.id), 15_000);
	note(`${label}: the other topic's row once opened`, { db: row(O.id).state, ui: oText });
	await done(O.id);

	// W: a server left in a work that is then closed holds a slot (#373): what the person is told.
	if (label === "desktop") {
		const mk = async (id) => (await api("POST", "/api/acp/works", { agent: W, id })).status;
		// W needs a repo
		await fetch(`${ST}/api/sessions/${q("SELECT session_id FROM acp_agents WHERE name = ?", W)[0].session_id}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd: ["sh", "-c", "cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init"] }) }).then((r) => r.text());
		const k1 = `k1${tag}`, k2 = `k2${tag}`, k3 = `k3${tag}`;
		note("works", [await mk(k1), await mk(k2), await mk(k3)]);
		await done(msgOf(await send(W, "servidor", T1, k1)).id);
		note("close of the work with its server alive", (await api("POST", `/api/acp/works/${k1}/close`)).status);
		await page.goto(`${BASE}/#/projects/${pid}/c/${T1}`);
		await sleep(1500);
		const a = msgOf(await send(W, "esperá 6", T1, k2));
		const b = msgOf(await send(W, "hola", T1, k3));
		const bt = await until(async () => {
			const t = await rowText(page, b.id);
			return t && /en cola/.test(t) ? t : null;
		}, 15_000);
		check("held slot (#373): the waiting message tells the person what holds it", /ocupado en .*proceso en curso/.test(bt ?? ""), { db: row(b.id).state, ui: bt });
		await page.screenshot({ path: `${OUT}-held.png` });
		await done(a.id);
		// kill the server (from /proc: argv ends in st-work-server with ST_WORK=k1)
		const { readdirSync, readFileSync } = await import("node:fs");
		for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x)))
			try {
				const env = readFileSync(`/proc/${p}/environ`, "latin1");
				if (env.includes(`ST_WORK=${k1}\0`) && readFileSync(`/proc/${p}/cmdline`, "latin1").includes("st-work-server")) process.kill(Number(p), "SIGTERM");
			} catch {}
		await done(b.id);
		await sleep(1500);
		check("…and once it is gone the row says it answered", /✓ @|respondió/.test((await rowText(page, b.id)) ?? ""), await rowText(page, b.id));
	}
	await ctx.close();
}
check("no page errors", errors.length === 0, errors.slice(0, 5).join(" | "));
await browser.close();
console.log(`\n${failures} FAIL`);
process.exit(failures ? 1 : 0);
