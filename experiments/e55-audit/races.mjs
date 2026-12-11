#!/usr/bin/env node
// Etapa 5.5 S1 (#269): simultaneous operations and invalid data against a lab
// Shared Terminal with the deterministic test agent (5a-faults/local/lab.sh).
// Each scenario fires the colliding requests at once and then checks one
// invariant on the API and on the database (read only). Prints PASS/FAIL;
// RESULTS=<file> writes them as JSON.
//   ST=http://127.0.0.1:20070 DB_PATH=/tmp/e55r/db/n.sqlite WORKSPACE_ROOT=/tmp/e55r/ws node races.mjs [scenario…]
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20070";
const WSROOT = process.env.WORKSPACE_ROOT ?? "/tmp/e55r/ws";
const PREFIX = process.env.PREFIX ?? `r${randomBytes(2).toString("hex")}`;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let cookie = "";
let failures = 0;
const results = [];
let SCEN = "";
const t0 = Date.now();
function check(name, ok, evidence) {
	if (!ok) failures++;
	results.push({ scenario: SCEN, name, ok: !!ok, evidence: evidence ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${SCEN} ${name}${evidence ? ` — ${evidence}` : ""}`);
	return ok;
}
const short = (s, n = 200) => String(typeof s === "string" ? s : JSON.stringify(s)).replace(/\s+/g, " ").slice(0, n);

async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const path of ["/api/auth/register", "/api/auth/login"]) {
		const r = await fetch(ST + path, { method: "POST", headers: { "content-type": "application/json" }, body });
		const set = r.headers.get("set-cookie");
		if (set) return void (cookie = set.split(";")[0]);
	}
	throw new Error("no lab login");
}
async function raw(method, path, body, headers = {}) {
	await auth();
	const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie, ...headers }, body });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
const api = (method, path, body, headers) => raw(method, path, body === undefined ? undefined : JSON.stringify(body), headers);
// As an agent: the session credential the test agent wrote with «credencial».
const asAgent = (token) => (method, path, body) => raw(method, path, body === undefined ? undefined : JSON.stringify(body), { authorization: `Bearer ${token}`, cookie: "" });

function db(sql, ...args) {
	const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e55r/db/n.sqlite", { readOnly: true });
	try {
		return d.prepare(sql).all(...args);
	} finally {
		d.close();
	}
}
async function waitFor(fn, ms = 60_000, every = 300) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const get = async (id) => (await api("GET", `/api/acp/messages/${id}`)).body;
const waitMsg = (id, states = ["done", "uncertain", "failed"], ms = 90_000) =>
	waitFor(async () => {
		const m = await get(id);
		return states.includes(m?.state) ? m : null;
	}, ms).then(async (m) => m ?? get(id));
async function send(to, body, extra = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, clientId: randomUUID(), ...extra });
	if (r.status !== 201) throw new Error(`send ${to}: ${r.status} ${short(r.body)}`);
	return r.body;
}
const SIDS = {};
function promptsOf(agent, id) {
	const dir = `${WSROOT}/${SIDS[agent]}/.st/acp/log`;
	if (!existsSync(dir)) return 0;
	let n = 0;
	for (const f of readdirSync(dir).filter((f) => f === `m-${id}.ndjson` || f.startsWith(`m-${id}.other-`)))
		for (const l of readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean))
			try {
				if (JSON.parse(l).prompt === id) n++;
			} catch {}
	return n;
}
const tally = (rs) => {
	const t = {};
	for (const r of rs) t[r.status] = (t[r.status] ?? 0) + 1;
	return JSON.stringify(t);
};

let PID;
const A = `${PREFIX}-a`;
const B = `${PREFIX}-b`;
async function setup() {
	SCEN = "setup";
	const p = await api("POST", "/api/projects", { name: `Carreras ${PREFIX}`, clientRequestId: randomUUID() });
	PID = p.body.projectId;
	for (const name of [A, B]) {
		const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: PID } });
		check(`session @${name}`, r.status === 201, String(r.status));
		SIDS[name] = r.body.sessionId;
	}
	for (const name of [A, B])
		check(
			`runner @${name} online`,
			!!(await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((x) => x.name === name)?.runnerSeenAt, 90_000, 1000)),
		);
	await waitMsg((await send(A, "hola")).id);
	await waitMsg((await send(B, "hola")).id);
}

// ── Tasks ─────────────────────────────────────────────────────────────────
const task = async (body) => {
	const r = await api("POST", "/api/acp/tasks", { projectId: PID, ...body });
	if (r.status !== 201) throw new Error(`task: ${r.status} ${short(r.body)}`);
	return r.body;
};
const showTask = async (id) => (await api("GET", `/api/acp/tasks/${id}`)).body;

async function taskVersion() {
	const e = await task({ title: "versiones", type: "epic" });
	const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => api("PATCH", `/api/acp/tasks/${e.id}`, { version: e.version, title: `t${i}` })));
	const ok = rs.filter((r) => r.status === 200);
	check("10 PATCH with one version: exactly one applies, the rest 409 stale", ok.length === 1 && rs.filter((r) => r.status === 409 && r.body?.error === "stale").length === 9, tally(rs));
	const now = await showTask(e.id);
	const cur = now.task ?? now;
	check("the stored title is the winner's", ok[0] && cur.title === ok[0].body.title && cur.version === e.version + 1, `${cur.title} v${cur.version}`);
	const ev = db("SELECT count(*) n FROM task_events WHERE task_id = ?", e.id)[0].n;
	check("one event per applied write (created + 1)", ev === 2, `events ${ev}`);
}

async function taskDepCycle() {
	const e = await task({ title: "deps", type: "epic" });
	const x = await task({ title: "x", parentId: e.id, type: "story", projectId: undefined });
	const y = await task({ title: "y", parentId: e.id, type: "story", projectId: undefined });
	const rs = await Promise.all([
		api("POST", `/api/acp/tasks/${x.id}/links`, { version: x.version, kind: "dep", ref: String(y.id) }),
		api("POST", `/api/acp/tasks/${y.id}/links`, { version: y.version, kind: "dep", ref: String(x.id) }),
	]);
	const deps = db("SELECT task_id, ref FROM task_links WHERE kind = 'dep' AND task_id IN (?, ?)", x.id, y.id);
	check("x dep y and y dep x at once: no cycle stored", deps.length <= 1, `${tally(rs)} links ${JSON.stringify(deps)} ${short(rs.map((r) => r.body?.error))}`);
}

async function closeParentVsChild() {
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 8; i++) {
		const e = await task({ title: `cierre ${i}`, type: "epic" });
		const s = await task({ title: "s", parentId: e.id, type: "story", projectId: undefined });
		const rs = await Promise.all([
			api("PATCH", `/api/acp/tasks/${s.id}`, { version: s.version, status: "done", resolution: "done" }),
			api("POST", "/api/acp/tasks", { title: "hija", parentId: s.id, type: "task" }),
		]);
		const open = db("SELECT c.id FROM tasks c JOIN tasks p ON p.id = c.parent_id WHERE p.id = ? AND p.status = 'done' AND c.status != 'done'", s.id);
		if (open.length) bad++;
		ev.push(`${rs[0].status}/${rs[1].status}`);
	}
	check("close a story while a child is created under it: never an open child under a done parent", bad === 0, `${bad} bad; ${ev.join(" ")}`);
}

async function reparentVsClose() {
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 6; i++) {
		const e1 = await task({ title: `mover ${i}`, type: "epic" });
		const e2 = await task({ title: `destino ${i}`, type: "epic" });
		const s = await task({ title: "s", parentId: e1.id, type: "story", projectId: undefined });
		const t = await task({ title: "t", parentId: s.id, type: "task", projectId: undefined });
		await api("PATCH", `/api/acp/tasks/${t.id}`, { version: t.version, status: "done", resolution: "done" });
		const e2c = await showTask(e2.id);
		const sNow = (await showTask(s.id)).task ?? (await showTask(s.id));
		const rs = await Promise.all([
			api("POST", `/api/acp/tasks/${sNow.id}/parent`, { version: sNow.version, parentId: e2.id }),
			api("PATCH", `/api/acp/tasks/${e2.id}`, { version: (e2c.task ?? e2c).version, status: "done", resolution: "done" }),
		]);
		const open = db("SELECT c.id FROM tasks c JOIN tasks p ON p.id = c.parent_id WHERE p.status = 'done' AND c.status != 'done' AND p.id = ?", e2.id);
		const roots = db("SELECT id, root_id FROM tasks WHERE id IN (?, ?)", s.id, t.id);
		const wrongRoot = roots.filter((r) => r.root_id !== db("SELECT COALESCE(root_id, id) r FROM tasks WHERE id = (SELECT parent_id FROM tasks WHERE id = ?)", s.id)[0].r);
		if (open.length || wrongRoot.length) bad++;
		ev.push(`${rs[0].status}/${rs[1].status}`);
	}
	check("move an open story under an epic being closed: no open child under a done parent, root_id consistent", bad === 0, `${bad} bad; ${ev.join(" ")}`);
}

// ── Messages: cancel / edit against the claim ─────────────────────────────
async function cancelVsClaim() {
	const out = [];
	let bad = 0;
	for (let i = 0; i < 15; i++) {
		const m = await send(A, `cancelar ${i}`);
		await sleep(i * 20);
		const c = await api("POST", `/api/acp/messages/${m.id}/cancel`, {});
		const fin = await waitMsg(m.id);
		await sleep(200);
		const p = promptsOf(A, m.id);
		const ok = c.status === 200 ? fin.cancelled_at && fin.state === "failed" && p === 0 : c.status === 409 && fin.state === "done" && !fin.cancelled_at && p === 1;
		if (!ok) bad++;
		out.push(`${c.status}:${fin.state}${fin.cancelled_at ? "+c" : ""}:p${p}`);
	}
	check("cancel at 0..280 ms after send: 200 ⇔ never prompted, 409 ⇔ ran once", bad === 0, out.join(" "));
}

async function editVsClaim() {
	const out = [];
	let bad = 0;
	for (let i = 0; i < 15; i++) {
		const m = await send(A, `original ${i}`);
		await sleep(i * 20);
		const e = await api("POST", `/api/acp/messages/${m.id}/edit`, { body: `editado ${i}` });
		const fin = await waitMsg(m.id);
		const got = fin.result_text ?? "";
		const ok = e.status === 200 ? got.includes(`editado ${i}`) && fin.body === `editado ${i}` : e.status === 409 && got.includes(`original ${i}`) && fin.body === `original ${i}`;
		if (!ok) bad++;
		out.push(`${e.status}:${got.includes("editado") ? "E" : "O"}:${fin.body.split(" ")[0][0]}`);
	}
	check("edit at 0..280 ms after send: what the agent got = the stored body = the answer to the edit", bad === 0, out.join(" "));
}


// The same, with the slot busy: the message waits behind «esperá 2» and the
// cancel / edit lands around the moment the slot frees and claims it.
async function busyRace(verb) {
	const out = [];
	let bad = 0;
	for (let i = 0; i < Number(process.env.N ?? 24); i++) {
		const busy = await send(B, "esperá 2");
		await waitFor(async () => (await get(busy.id)).state === "running", 20_000, 50);
		const t = Date.now();
		const m = await send(B, `original ${verb} ${i}`);
		await sleep(Math.max(0, (Number(process.env.D0 ?? 1700)) + i * (Number(process.env.DSTEP ?? 25)) - (Date.now() - t)));
		const r = verb === "cancel" ? await api("POST", `/api/acp/messages/${m.id}/cancel`, {}) : await api("POST", `/api/acp/messages/${m.id}/edit`, { body: `editado ${i}` });
		const fin = await waitMsg(m.id);
		await sleep(150);
		const p = promptsOf(B, m.id);
		const got = fin.result_text ?? "";
		let ok;
		if (verb === "cancel") ok = r.status === 200 ? fin.cancelled_at && fin.state === "failed" && p === 0 : r.status === 409 && fin.state === "done" && !fin.cancelled_at && p === 1;
		else ok = r.status === 200 ? got.includes(`editado ${i}`) && fin.body === `editado ${i}` && p === 1 : r.status === 409 && got.includes(`original ${verb} ${i}`) && fin.body === `original ${verb} ${i}` && p === 1;
		if (!ok) bad++;
		out.push(`${r.status}:${fin.state}${fin.cancelled_at ? "+c" : ""}:p${p}${verb === "edit" ? (got.includes("editado") ? ":E" : ":O") : ""}`);
		await waitMsg(busy.id);
	}
	check(`${verb} around the slot freeing (busy agent): the answer matches what ran`, bad === 0, out.join(" "));
}
const cancelBusy = () => busyRace("cancel");
const editBusy = () => busyRace("edit");

async function doubleSend() {
	const clientId = randomUUID();
	const rs = await Promise.all(Array.from({ length: 6 }, () => api("POST", "/api/acp/messages", { to: B, body: "doble clic", clientId })));
	const ids = new Set(rs.filter((r) => r.status < 300).map((r) => r.body.id));
	const rows = db("SELECT id FROM agent_messages WHERE client_id = ?", clientId);
	check("6 sends with one clientId at once: one row, every answer names it", rows.length === 1 && ids.size === 1 && rs.every((r) => r.status < 300), `${tally(rs)} rows ${rows.length} ids ${[...ids]}`);
	await waitMsg(rows[0].id);
	// Same clientId to the team: one row per agent.
	const c2 = randomUUID();
	const conv = (await api("POST", "/api/acp/conversations", { projectId: PID, title: `team ${PREFIX}`, clientRequestId: randomUUID() })).body.id;
	const rs2 = await Promise.all(Array.from({ length: 4 }, () => api("POST", "/api/acp/messages", { team: true, conversationId: conv, body: "equipo", clientId: c2 })));
	const rows2 = db("SELECT id, to_id FROM agent_messages WHERE client_id = ?", c2);
	check("4 team posts with one clientId at once: one row per agent", rows2.length === 2 && rs2.every((r) => r.status < 300), `${tally(rs2)} rows ${JSON.stringify(rows2)}`);
	for (const r of rows2) await waitMsg(r.id);
}

async function questionDouble() {
	const m = await send(B, "preguntá: ¿seguimos? | sí | no");
	const q = await waitFor(async () => db("SELECT id, state FROM agent_questions WHERE message_id = ? AND state = 'open'", m.id)[0], 30_000);
	if (!check("question open", !!q)) return;
	const rs = await Promise.all(
		Array.from({ length: 5 }, (_, i) => api("POST", `/api/acp/questions/${q.id}/answer`, { action: "accept", content: { answer: i % 2 ? "sí" : "no" } })),
	);
	check("5 answers at once: one 200, four 409", rs.filter((r) => r.status === 200).length === 1 && rs.filter((r) => r.status === 409).length === 4, tally(rs));
	const fin = await waitMsg(m.id);
	const qq = db("SELECT state FROM agent_questions WHERE id = ?", q.id)[0];
	check("delivered once and the turn ends", qq.state === "delivered" && fin.state === "done" && promptsOf(B, m.id) === 1, `${qq.state} ${fin.state} ${short(fin.result_text, 120)}`);
}

// ── Works ─────────────────────────────────────────────────────────────────
async function workRaces() {
	const repo = await execOut(
		SIDS[A],
		"cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf /tmp/r-remote.git && git init -q --bare -b main /tmp/r-remote.git && git remote add origin /tmp/r-remote.git && git push -q origin main && git rev-parse HEAD",
	);
	check("git repo in @a's workspace", repo.code === 0, short(repo.out));
	const W = `${PREFIX}-w`;
	const rs = await Promise.all(Array.from({ length: 4 }, () => api("POST", "/api/acp/works", { agent: A, id: W })));
	const rows = db("SELECT id, state FROM agent_works WHERE id = ?", W);
	check("4 st work new with one id at once: one work, active", rows.length === 1 && rows[0].state === "active" && rs.some((r) => r.status === 201), `${tally(rs)} ${JSON.stringify(rows)} ${short(rs.map((r) => r.body?.error ?? r.body?.state))}`);
	// close while a message runs in it: refused; and send vs close at once.
	const m = await send(A, "esperá 4", { work: W });
	await waitFor(async () => (await get(m.id)).state === "running", 20_000);
	const c1 = await api("POST", `/api/acp/works/${W}/close`, {});
	check("close with a message running in the work: refused", c1.status === 409, `${c1.status} ${short(c1.body)}`);
	await waitMsg(m.id);
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 6; i++) {
		const Wi = `${PREFIX}-wc${i}`;
		await api("POST", "/api/acp/works", { agent: A, id: Wi });
		const [s, c] = await Promise.all([
			api("POST", "/api/acp/messages", { to: A, body: "hola", work: Wi, clientId: randomUUID() }),
			api("POST", `/api/acp/works/${Wi}/close`, {}),
		]);
		const w = db("SELECT state FROM agent_works WHERE id = ?", Wi)[0];
		const pend = db("SELECT id, state FROM agent_messages WHERE context = ? AND state IN ('pending','running')", Wi);
		if (s.status === 201) await waitMsg(s.body.id);
		const fin = s.status === 201 ? await get(s.body.id) : null;
		if (s.status === 201 && c.status === 200) bad++; // both won: a message accepted into a closed work
		if (w.state === "closed" && fin && fin.state !== "done" && fin.state !== "failed") bad++;
		ev.push(`${s.status}/${c.status}:${w.state}${pend.length ? `+${pend.length}p` : ""}${fin ? `:${fin.state}` : ""}`);
	}
	check("send into a work and close it at once: never both accepted", bad === 0, ev.join(" "));
}

async function execOut(sid, script) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ cmd: ["sh", "-c", script] }) });
	let out = "";
	let code = null;
	for (const line of (await r.text()).split("\n").filter(Boolean)) {
		const e = JSON.parse(line);
		if (e.type === "output") out += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: out.trim() };
}

// ── Topics and projects ───────────────────────────────────────────────────
const newConv = async (title, pid = PID) => (await api("POST", "/api/acp/conversations", { projectId: pid, title, clientRequestId: randomUUID() })).body.id;

async function archiveTopicVsSend() {
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 8; i++) {
		const c = await newConv(`arch ${i}`);
		const [s, a] = await Promise.all([
			api("POST", "/api/acp/messages", { to: B, body: "hola", conversationId: c, clientId: randomUUID() }),
			api("POST", `/api/acp/conversations/${c}/archive`, {}),
		]);
		const conv = db("SELECT archived_at FROM conversations WHERE id = ?", c)[0];
		const live = db("SELECT id, state FROM agent_messages WHERE conversation_id = ? AND state IN ('pending','running')", c);
		if (s.status === 201 && a.status === 200) bad++;
		ev.push(`${s.status}/${a.status}${conv.archived_at ? ":A" : ""}${live.length ? `:${live.length}live` : ""}`);
		if (s.status === 201) await waitMsg(s.body.id);
	}
	check("post into a topic and archive it at once: never both (a message in course in an archived topic)", bad === 0, ev.join(" "));
	// delete of an archived topic vs a reply landing (in-use)
	const c = await newConv("arch run");
	const m = await send(B, "esperá 3", { conversationId: c });
	await waitFor(async () => (await get(m.id)).state === "running", 20_000);
	const a = await api("POST", `/api/acp/conversations/${c}/archive`, {});
	check("archive a topic with a message running: 409 in-use", a.status === 409, `${a.status} ${short(a.body)}`);
	await waitMsg(m.id);
}

async function archiveProjectInCourse() {
	const p = (await api("POST", "/api/projects", { name: `Arch ${PREFIX}`, clientRequestId: randomUUID() })).body.projectId;
	const name = `${PREFIX}-p`;
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: p } });
	SIDS[name] = r.body.sessionId;
	await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((x) => x.name === name)?.runnerSeenAt, 90_000, 1000);
	const c = await newConv("en curso", p);
	const m1 = await send(name, "esperá 4", { conversationId: c });
	const m2 = await send(name, "después", { conversationId: c });
	await waitFor(async () => (await get(m1.id)).state === "running", 20_000);
	const del = await api("DELETE", `/api/projects/${p}`);
	check("archive a project with a message running and one pending: answered", del.status < 300, `${del.status} ${short(del.body)}`);
	const f1 = await waitMsg(m1.id);
	const f2 = await waitMsg(m2.id);
	check("what was in course ends (done or told), nothing stuck", ["done", "failed", "uncertain"].includes(f1.state) && ["done", "failed", "uncertain"].includes(f2.state), `${f1.state} ${f2.state} ${short(f2.note)}`);
	const inbox = (await api("GET", "/api/acp/inbox")).body;
	check("inbox answers after the archive", !!inbox && typeof inbox === "object", short(inbox, 100));
	const ag = (await api("GET", "/api/acp/agents")).body.find((x) => x.name === name);
	check("the agent left the project", ag && (ag.projectId ?? ag.project_id ?? null) === null, short(ag, 160));
	const post = await api("POST", "/api/acp/messages", { to: name, body: "a un tema de proyecto archivado", conversationId: c, clientId: randomUUID() });
	check("a post into a topic of an archived project is refused", post.status >= 400 && post.status < 500, `${post.status} ${short(post.body)}`);
}

// ── Invalid data ──────────────────────────────────────────────────────────
async function invalidData() {
	const big = "x".repeat(2 * 1024 * 1024);
	const cases = [
		["POST", "/api/acp/messages", { to: 123, body: "x", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: null, clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: { a: 1 }, clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: big, clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "x", conversationId: "no-such", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "x", conversationId: 7, clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "x", projectId: { $ne: 1 }, clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "x", work: "../../etc", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: A, body: "x", clientId: 5 }],
		["POST", "/api/acp/messages", { to: A, body: "x", clientId: "y".repeat(5000) }],
		["POST", "/api/acp/messages", { to: A, body: "x", attachments: ["nope", 1, null], clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: [A, A, A], body: "x", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { to: [], body: "x", clientId: randomUUID() }],
		["POST", "/api/acp/messages", { team: "yes", body: "x", clientId: randomUUID() }],
		["POST", "/api/acp/messages", "not json at all"],
		["POST", "/api/acp/messages", [1, 2, 3]],
		["POST", "/api/acp/messages/abc/cancel", {}],
		["POST", "/api/acp/messages/99999999999999999999/cancel", {}],
		["POST", "/api/acp/messages/-1/edit", { body: "x" }],
		["POST", "/api/acp/messages/1/edit", { body: 5 }],
		["POST", "/api/acp/messages/review", { ids: "all" }],
		["POST", "/api/acp/messages/review", { ids: [1.5, "2", null] }],
		["POST", "/api/acp/messages/review", { ids: Array.from({ length: 50000 }, (_, i) => i) }],
		["GET", "/api/acp/messages/1e3"],
		["GET", "/api/acp/messages?agent=%00"],
		["PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 0 }],
		["PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 9 }],
		["PATCH", `/api/acp/agents/${A}`, { maxConcurrency: "2" }],
		["PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 1.5 }],
		["PATCH", `/api/acp/agents/${A}`, { model: "gpt-4" }],
		["PATCH", `/api/acp/agents/${A}`, { projectId: "no-such" }],
		["PATCH", `/api/acp/agents/${A}`, {}],
		["POST", "/api/acp/works", { agent: A, id: "../x" }],
		["POST", "/api/acp/works", { agent: A, id: "-rf" }],
		["POST", "/api/acp/works", { agent: A, id: "a".repeat(300) }],
		["POST", "/api/acp/works", { agent: A, id: "ok", base: "--upload-pack=touch /tmp/pwn" }],
		["POST", "/api/acp/works", { agent: A, id: "ok2", base: "$(id)" }],
		["POST", "/api/acp/works", { agent: "nobody", id: "ok3" }],
		["POST", "/api/acp/works/..%2F..%2Fetc/close", {}],
		["POST", "/api/acp/tasks", { projectId: PID, title: "" }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "t".repeat(10000) }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", type: "saga" }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", parentId: "abc" }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", parentId: 999999 }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", budgetLimit: -5 }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", budgetLimit: 1e12 }],
		["POST", "/api/acp/tasks", { projectId: PID, title: "x", assignee: "nobody" }],
		["POST", "/api/acp/tasks", { projectId: "nope", title: "x" }],
		["PATCH", "/api/acp/tasks/1", { version: "1", title: "y" }],
		["PATCH", "/api/acp/tasks/1", { version: 1e300, title: "y" }],
		["PATCH", "/api/acp/tasks/1", { status: "flying" }],
		["POST", "/api/acp/tasks/1/parent", { version: 1, parentId: 1 }],
		["POST", "/api/acp/tasks/1/links", { version: 1, kind: "dep", ref: "1" }],
		["POST", "/api/acp/tasks/1/links", { version: 1, kind: "pr", ref: "-3" }],
		["POST", "/api/acp/tasks/1/links", { version: 1, kind: "external", ref: "javascript:alert(1)" }],
		["POST", "/api/acp/tasks/1/budget", { add: -10 }],
		["POST", "/api/acp/tasks/1/budget", { add: 1e9 }],
		["POST", "/api/acp/conversations", { projectId: PID, title: "", clientRequestId: randomUUID() }],
		["POST", "/api/acp/conversations", { projectId: PID, title: "t".repeat(5000), clientRequestId: randomUUID() }],
		["POST", "/api/acp/conversations/archive", { ids: "x" }],
		["POST", "/api/acp/conversations/delete", { ids: [null] }],
		["POST", "/api/acp/conversations/read", { projectId: 5 }],
		["POST", "/api/acp/questions/abc/answer", { action: "accept", content: {} }],
		["POST", "/api/acp/questions/1/answer", { action: "accept", content: "x" }],
		["POST", "/api/projects", { name: "", clientRequestId: randomUUID() }],
		["POST", "/api/projects", { name: "p".repeat(1000), clientRequestId: randomUUID() }],
		["POST", "/api/projects", { name: "ok", clientRequestId: 7 }],
		["PATCH", `/api/projects/${PID}`, { name: "" }],
		["PATCH", `/api/projects/${PID}`, { name: null }],
		["PUT", `/api/acp/projects/${PID}/secrets/${encodeURIComponent("BAD NAME")}`, { value: "x" }],
		["PUT", `/api/acp/projects/${PID}/secrets/OK_NAME`, { value: "" }],
		["PUT", `/api/acp/projects/${PID}/secrets/OK_NAME`, { value: 5 }],
		["PUT", `/api/acp/projects/${PID}/automation`, { mode: "turbo" }],
		["PATCH", `/api/acp/projects/${PID}/automation`, { automation: "turbo" }],
		["GET", "/api/acp/search?q=" + "a".repeat(5000)],
		["GET", "/api/acp/search?q=%22%22%22AND%20OR%20NEAR(*"],
		["GET", "/api/acp/search?q=x&type=messages&cursor=garbage"],
		["GET", `/api/acp/conversations/${"x".repeat(10)}/feed?around=abc`],
		["GET", `/api/acp/tasks?project=${PID}&openAfter=notadate`],
		["POST", "/api/acp/message-templates", { name: "", body: "x" }],
		["POST", "/api/push/preferences", { endpoint: 5 }],
		["PATCH", "/api/sessions/nope", { name: "x" }],
		["PATCH", `/api/sessions/${SIDS[A]}`, { name: "" }],
		["PATCH", `/api/sessions/${SIDS[A]}`, { externalRef: "r".repeat(500) }],
	];
	const fives = [];
	const accepted = [];
	for (const [method, path, body] of cases) {
		const r = typeof body === "string" ? await raw(method, path, body) : await api(method, path, body);
		if (r.status >= 500) fives.push(`${method} ${path.slice(0, 60)} ${short(body, 60)} → ${r.status} ${short(r.body, 80)}`);
		if (r.status < 300) accepted.push(`${method} ${path.slice(0, 60)} ${short(body, 60)} → ${r.status}`);
	}
	check(`${cases.length} invalid requests: no 5xx`, fives.length === 0, fives.join(" | "));
	console.log(`INFO invalid requests accepted (review each): ${accepted.join(" | ")}`);
	const pwn = existsSync("/tmp/pwn");
	check("no command ran from a work base", !pwn);
}


// Invalid input through the agent's own CLI (st inside its session, a message running).
async function stInvalid() {
	const cases = [
		"send", "send @nobody hola", `send @${A} a mí mismo`, `send @${B}`, `send --work nope @${B} x`, `send --task abc @${B} x`, `send --task 999999 @${B} x`,
		"task new", "task new --type saga x", "task new --parent abc x", "task new --parent 999999 x", "task show abc", "task done 999999", "task link 1 pr abc", "task link abc dep 1",
		"wait", "wait pr abc checks", "wait pr 5 nonsense", "wait run -1", "wait deploy zzz", "wait pr 99999999999999999999 merged",
		"work new ../x", "work new", "work close nope", "work clean nope",
		"cancel abc", "cancel 1", "port check abc", "port check 99999",
		"share /etc/passwd", "share /nonexistent", "share",
		"secret run", "secret run --only '' -- true", "agents --bogus", "bogus-subcommand",
	];
	const crash = [];
	const zero = [];
	for (const c of cases) {
		const m = await send(A, `st: ${c}`);
		const fin = await waitMsg(m.id);
		const out = fin.result_text ?? "";
		const code = Number(out.match(/exit (-?\d+)/)?.[1] ?? NaN);
		if (/TypeError|ReferenceError|SyntaxError|\n\s+at [^\n]+:\d+:\d+/.test(out)) crash.push(`st ${c} → ${short(out, 200)}`);
		if (code === 0) zero.push(`st ${c} → ${short(out.replace(/\(sesión ACP[^)]*\)/, ""), 160)}`);
	}
	check(`${cases.length} invalid st invocations: no stack trace`, crash.length === 0, crash.join(" | "));
	console.log(`INFO invalid st invocations that exited 0 (review each): ${zero.join(" | ")}`);
}


// ── Projects, topics, shared files at once ────────────────────────────────
async function projectRaces() {
	const crid = randomUUID();
	const rs = await Promise.all(Array.from({ length: 5 }, () => api("POST", "/api/projects", { name: `idem ${PREFIX}`, clientRequestId: crid })));
	const ids = new Set(rs.filter((r) => r.status < 300).map((r) => r.body.projectId));
	check("5 project creates with one clientRequestId: one project", ids.size === 1 && db("SELECT COUNT(*) n FROM projects WHERE name = ?", `idem ${PREFIX}`)[0].n === 1, tally(rs));
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 6; i++) {
		const p = (await api("POST", "/api/projects", { name: `arch ${PREFIX} ${i}`, clientRequestId: randomUUID() })).body.projectId;
		const [a, c, r] = await Promise.all([
			api("DELETE", `/api/projects/${p}`),
			api("POST", "/api/acp/conversations", { projectId: p, title: "tarde", clientRequestId: randomUUID() }),
			api("PATCH", `/api/projects/${p}`, { name: `renombrado ${i}` }),
		]);
		const live = db("SELECT c.id FROM conversations c JOIN projects p ON p.project_id = c.project_id WHERE p.project_id = ? AND p.archived_at IS NOT NULL AND c.archived_at IS NULL", p);
		if (live.length) bad++;
		ev.push(`${a.status}/${c.status}/${r.status}${live.length ? ":LIVE" : ""}`);
	}
	check("archive a project while a topic is created and it is renamed: no live topic in an archived project", bad === 0, ev.join(" "));
}
async function topicRaces() {
	const crid = randomUUID();
	const rs = await Promise.all(Array.from({ length: 5 }, () => api("POST", "/api/acp/conversations", { projectId: PID, title: `idem ${PREFIX}`, clientRequestId: crid })));
	const n = db("SELECT COUNT(*) n FROM conversations WHERE title = ?", `idem ${PREFIX}`)[0].n;
	check("5 topic creates with one clientRequestId: one topic", n === 1 && new Set(rs.filter((r) => r.status < 300).map((r) => r.body.id)).size === 1, tally(rs));
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 6; i++) {
		const c = await newConv(`pin ${i}`);
		const [p, a] = await Promise.all([api("POST", `/api/acp/conversations/${c}/pin`, {}), api("POST", `/api/acp/conversations/${c}/archive`, {})]);
		const row = db("SELECT archived_at, pinned_at FROM conversations WHERE id = ?", c)[0];
		if (row.archived_at && row.pinned_at) bad++;
		ev.push(`${p.status}/${a.status}${row.archived_at && row.pinned_at ? ":PINNED+ARCHIVED" : ""}`);
	}
	check("pin and archive a topic at once: never pinned and archived", bad === 0, ev.join(" "));
}
async function sharedRaces() {
	const m = await send(A, "compartí carrera.md: hola carrera", { conversationId: await newConv(`shared ${PREFIX}`) });
	const fin = await waitMsg(m.id);
	const id = Number(fin.result_text.match(/shared:(\d+)/)?.[1]);
	if (!check("a file shared", id > 0, short(fin.result_text, 120))) return;
	let bad = 0;
	const ev = [];
	for (let i = 0; i < 6; i++) {
		const [d, r] = await Promise.all([
			api("POST", `/api/acp/projects/${PID}/shared/delete`, { ids: [id] }),
			api("POST", `/api/acp/projects/${PID}/shared/restore`, { ids: [id] }),
		]);
		const row = db("SELECT deleted_at FROM shared_files WHERE id = ?", id)[0];
		const lib = (await api("GET", `/api/acp/projects/${PID}/shared`)).body;
		const listed = JSON.stringify(lib.items ?? lib).includes(`"id":${id},`);
		if (listed === !!row.deleted_at) bad++;
		ev.push(`${d.status}/${r.status}:${row.deleted_at ? "D" : "L"}${listed ? "l" : "-"}`);
		await api("POST", `/api/acp/projects/${PID}/shared/restore`, { ids: [id] });
	}
	const used = (await api("GET", `/api/acp/projects/${PID}/shared`)).body.usedBytes;
	const live = db("SELECT COALESCE(SUM(size),0) s FROM shared_files WHERE project_id = ? AND deleted_at IS NULL", PID)[0].s;
	check("delete and restore one file at once (6×): the library agrees with the row; usedBytes = live rows", bad === 0 && Number(used) === Number(live), `${ev.join(" ")} used ${used} live ${live}`);
}

// ── Main ──────────────────────────────────────────────────────────────────
const ALL = { taskVersion, taskDepCycle, closeParentVsChild, reparentVsClose, cancelVsClaim, editVsClaim, cancelBusy, editBusy, doubleSend, questionDouble, workRaces, archiveTopicVsSend, archiveProjectInCourse, invalidData, stInvalid, projectRaces, topicRaces, sharedRaces };
const which = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(ALL);
await setup();
for (const k of which) {
	SCEN = k;
	try {
		await ALL[k]();
	} catch (err) {
		check("scenario ran", false, short(err?.stack ?? err, 400));
	}
}
if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify(results, null, 1));
console.log(`\n${results.length - failures} PASS / ${failures} FAIL`);
process.exit(failures ? 1 : 0);
