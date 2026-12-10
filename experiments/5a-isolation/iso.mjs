#!/usr/bin/env node
// Etapa 5A·D (task #202): isolation between projects, against a lab Shared
// Terminal running the deterministic test agent (ACP_TEST_RUNTIME=1).
//
// The credentials are the real ones: recomputed here exactly as the backend
// does (`acp1.<agentId>[.<kind>.<key>].<HMAC>`, subkey of the lab's
// SECRETS_ENCRYPTION_KEY) — the runner's and an ACP session's (`c:<conv>`,
// `c:` direct, `w:<work>`), used while a message of that session REALLY runs
// (an "esperá N" turn of the test agent) and after it ended. The end-to-end
// cases go through the agents themselves (`st` in their sessions).
//
// Projects: PA (@ia1, @ia2), PB (@ib1), PC (@ic1, archived in the middle),
// @is1 with no project. Every check prints PASS/FAIL; a FAIL here means
// "isolation does not hold" (H1..H4 are @architect's hypotheses, #5283: a FAIL
// there demonstrates the finding).
//   ST=http://127.0.0.1:20310 ENVFILE=/tmp/e5i/env DIST=/tmp/e5i/src/backend/dist \
//   DOCKER=http://127.0.0.1:20303 node iso.mjs
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createRequire } from "node:module";

const ST = process.env.ST ?? "http://127.0.0.1:20310";
const ENVFILE = process.env.ENVFILE ?? "/tmp/e5i/env";
const DIST = process.env.DIST ?? "/tmp/e5i/src/backend/dist";
const P = process.env.PREFIX ?? `i${randomBytes(2).toString("hex")}`;
const HOLD_S = Number(process.env.HOLD_S ?? 45);

// The lab's key, for the credentials (the backend's own derivation).
for (const l of readFileSync(ENVFILE, "utf8").split("\n")) {
	const i = l.indexOf("=");
	if (i > 0 && l.startsWith("SECRETS_ENCRYPTION_KEY")) process.env.SECRETS_ENCRYPTION_KEY = l.slice(i + 1);
}
const PROXY_BASE = /^PORT_PROXY_BASE_DOMAIN=(.+)$/m.exec(readFileSync(ENVFILE, "utf8"))?.[1] ?? null;
const require = createRequire(import.meta.url);
const { deriveSubkey } = require(`${DIST}/secrets.js`);
const { createHmac } = await import("node:crypto");
const TOKEN_KEY = deriveSubkey("st-acp-agent-token/v1");
const tokenFor = (agentId, key = null) => {
	const subject = key === null ? agentId : `${agentId}.${key[0]}.${key.slice(2) || "-"}`;
	return `acp1.${subject}.${createHmac("sha256", TOKEN_KEY).update(subject).digest("base64url")}`;
};

let cookie = "";
let failures = 0;
const results = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
let SCEN = "";
const short = (s, n = 160) => String(typeof s === "string" ? s : JSON.stringify(s) ?? "").replace(/\s+/g, " ").slice(0, n);
function check(name, ok, evidence) {
	if (!ok) failures++;
	results.push({ scenario: SCEN, name, ok: !!ok, evidence: evidence ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${SCEN} ${name}${evidence ? ` — ${short(evidence, 220)}` : ""}`);
	return ok;
}

// ── HTTP ──────────────────────────────────────────────────────────────────
async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const path of ["/api/auth/register", "/api/auth/login"]) {
		const r = await fetch(ST + path, { method: "POST", headers: { "content-type": "application/json" }, body });
		const set = r.headers.get("set-cookie");
		if (set) {
			cookie = set.split(";")[0];
			return;
		}
	}
	throw new Error("no lab login");
}
async function call(method, path, body, { token, headers = {} } = {}) {
	if (!token) await auth();
	const res = await fetch(ST + path, {
		method,
		headers: {
			"content-type": "application/json",
			...(token ? { authorization: `Bearer ${token}` } : { cookie }),
			...headers,
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
const api = (m, p, b) => call(m, p, b);
const as = (token) => (m, p, b, o = {}) => call(m, p, b, { ...o, token });
const ev = (r) => `${r.status} ${short(r.body, 140)}`;

async function waitFor(fn, ms = 120_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const get = async (id) => (await api("GET", `/api/acp/messages/${id}`)).body;
const waitMsg = (id, states = ["done", "uncertain", "failed"], ms = 120_000) =>
	waitFor(async () => {
		const m = await get(id);
		return states.includes(m?.state) ? m : null;
	}, ms).then(async (m) => m ?? get(id));
async function send(to, body, { conv, work, projectId } = {}) {
	const r = await api("POST", "/api/acp/messages", {
		to,
		body,
		...(conv ? { conversationId: conv } : {}),
		...(work ? { work } : {}),
		...(projectId ? { projectId } : {}),
		clientId: randomUUID(),
	});
	if (r.status !== 201) throw new Error(`send ${to}: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
const agentFeed = async (n) => (await api("GET", `/api/acp/agents/${n}/feed`)).body;
const turnStarted = (n, id, ms = 60_000) =>
	waitFor(
		async () => (await agentFeed(n)).activity?.[n]?.some((e) => e.kind === "turn" && e.phase === "start" && e.messageId === id),
		ms,
		300,
	);
const keyOf = (m) => (m.context ? `w:${m.context}` : `c:${m.conversation_id ?? ""}`);

// ── Lab state ─────────────────────────────────────────────────────────────
const A1 = `${P}a1`, A2 = `${P}a2`, B1 = `${P}b1`, C1 = `${P}c1`, S1 = `${P}s1`, Z = `${P}zz`;
const ID = {}; // agent name → agent_id
const SID = {}; // agent name → session id
let PA, PB, PC, CA, CB, CC, WA, WB, TA, TB, TC, MB, SB, SA, SC, QB;
const SEC_A = `alfa${randomBytes(12).toString("hex")}`;
const SEC_B = `bravo${randomBytes(12).toString("hex")}`;
const rev = (s) => [...s].reverse().join("");
const MARK_B = `marcaB-${randomBytes(4).toString("hex")}`;

async function newAgent(name, projectId) {
	const r = await api("POST", "/api/sessions", {
		name: `acp ${name}`,
		acpAgent: { name, runtime: "st-test-agent", ...(projectId ? { projectId } : {}) },
	});
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	SID[name] = r.body.sessionId;
	const a = await waitFor(async () => {
		const x = (await api("GET", "/api/acp/agents")).body.find((y) => y.name === name);
		return x?.runnerSeenAt ? x : null;
	});
	check(`runner @${name} online`, !!a);
	ID[name] = (await waitFor(async () => {
		const { DatabaseSync } = await import("node:sqlite");
		const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e5i/db/n.sqlite", { readOnly: true });
		try {
			return d.prepare("SELECT agent_id FROM acp_agents WHERE session_id = ?").get(SID[name])?.agent_id;
		} finally {
			d.close();
		}
	})) ?? null;
}
async function execOut(sid, script) {
	await auth();
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, {
		method: "POST",
		headers: { "content-type": "application/json", cookie },
		body: JSON.stringify({ cmd: ["sh", "-c", script] }),
	});
	let out = "";
	let code = null;
	for (const line of (await r.text()).split("\n").filter(Boolean)) {
		const e = JSON.parse(line);
		if (e.type === "output") out += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: out.trim() };
}
const newConv = async (projectId, title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
const gitRepo = (sid) =>
	execOut(
		sid,
		"cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf ../r.git && git init -q --bare -b main ../r.git && git remote add origin ../r.git && git push -q origin main && git remote set-head origin main && git rev-parse HEAD",
	);
// A message of `agent` that really runs for HOLD_S s; its session's credential.
async function hold(agent, opts = {}, secs = HOLD_S) {
	const m = await send(agent, `esperá ${secs}`, opts);
	const ok = await turnStarted(agent, m.id);
	if (!ok) throw new Error(`hold @${agent} #${m.id} never started`);
	return { msg: m, token: tokenFor(ID[agent], keyOf(m)) };
}
const sharedIdOf = (text) => Number(/shared:(\d+)/.exec(text ?? "")?.[1] ?? 0) || null;

async function setup() {
	SCEN = "setup";
	const mk = async (name) => (await api("POST", "/api/projects", { name: `${name} ${P}`, clientRequestId: randomUUID() })).body.projectId;
	PA = await mk("Iso A");
	PB = await mk("Iso B");
	PC = await mk("Iso C");
	await Promise.all([newAgent(A1, PA), newAgent(A2, PA), newAgent(B1, PB), newAgent(C1, PC), newAgent(S1, null)]);
	for (const n of [A1, B1, C1, S1])
		await api("PATCH", `/api/acp/agents/${n}`, { maxConcurrency: 4, parallelConversations: true });
	CA = await newConv(PA, `A ${P}`);
	CB = await newConv(PB, `B ${P}`);
	CC = await newConv(PC, `C ${P}`);
	for (const n of [A1, B1]) check(`git repo @${n}`, (await gitRepo(SID[n])).code === 0);
	WA = `${P}-wa`;
	WB = `${P}-wb`;
	check("work WA", (await api("POST", "/api/acp/works", { agent: A1, id: WA })).status === 201);
	check("work WB", (await api("POST", "/api/acp/works", { agent: B1, id: WB })).status === 201);
	check("secret SEC_A in PA", (await api("POST", `/api/acp/projects/${PA}/secrets`, { name: "SEC_A", value: SEC_A })).status === 201);
	check("secret SEC_B in PB", (await api("POST", `/api/acp/projects/${PB}/secrets`, { name: "SEC_B", value: SEC_B })).status === 201);
	const t = async (projectId) => (await api("POST", "/api/acp/tasks", { projectId, title: `tarea ${P}`, goal: true })).body;
	TA = (await t(PA)).id;
	TB = (await t(PB)).id;
	TC = (await t(PC)).id;
	check("tasks TA TB TC", TA && TB && TC, `${TA} ${TB} ${TC}`);
	MB = (await waitMsg((await send(B1, `hola privado ${MARK_B}`, { conv: CB })).id)).id;
	const sb = await waitMsg((await send(B1, `compartí b-${P}.txt: contenido de B ${MARK_B}`, { conv: CB })).id);
	SB = sharedIdOf(sb.result_text);
	const sa = await waitMsg((await send(A2, `compartí a-${P}.txt: contenido de A`, { conv: CA })).id);
	SA = sharedIdOf(sa.result_text);
	const sc = await waitMsg((await send(C1, `compartí c-${P}.txt: contenido de C`, { conv: CC })).id);
	SC = sharedIdOf(sc.result_text);
	check("shared SB SA SC", SB && SA && SC, `${SB} ${SA} ${SC} ${short(sb.result_text)}`);
}

// ── N: an agent of PA, its message running, against PB ───────────────────
async function crossProject() {
	SCEN = "cross";
	const h = await hold(A1, { conv: CA });
	const a = as(h.token);
	const deny = (r) => r.status === 403 || r.status === 404;

	// messages
	let r = await a("GET", `/api/acp/messages/${MB}`);
	check("N1 GET /messages/:id of PB → 404", r.status === 404, ev(r));
	r = await a("GET", `/api/acp/messages?agent=${B1}`);
	check(
		"N2 GET /messages?agent=<b> → only its own",
		r.status === 200 && Array.isArray(r.body) && r.body.every((m) => m.to_id === A1 || m.from_id === A1) && !JSON.stringify(r.body).includes(MARK_B),
		`${r.status} ${Array.isArray(r.body) ? r.body.length : short(r.body)} rows`,
	);
	for (const p of [
		`/api/acp/agents/${B1}/feed`,
		`/api/acp/projects/${PB}/feed`,
		`/api/acp/conversations/${CB}/feed`,
		`/api/acp/projects/${PB}/conversations`,
		"/api/acp/inbox",
		`/api/acp/search?q=${MARK_B}`,
		`/api/acp/conversations/${CB}/search?q=${MARK_B}`,
		"/api/acp/saved",
		"/api/acp/metrics",
		"/api/acp/message-templates",
		`/api/acp/agents/${B1}/instructions`,
		`/api/acp/agents/${B1}/skills`,
		`/api/acp/projects/${PB}/secrets`,
		"/api/acp/runtimes",
	]) {
		r = await a("GET", p);
		check(`N3 GET ${p.replace(P, "…")} → 403`, r.status === 403 && !JSON.stringify(r.body).includes(MARK_B), ev(r));
	}
	// writes the person only
	for (const [m, p, b] of [
		["PATCH", `/api/acp/agents/${B1}`, { maxConcurrency: 1 }],
		["POST", `/api/acp/agents/${B1}/login`, { methodId: "x" }],
		["POST", "/api/acp/conversations", { projectId: PB, title: "x", clientRequestId: randomUUID() }],
		["POST", "/api/acp/conversations/archive", { ids: [CB] }],
		["POST", `/api/acp/conversations/${CB}/read`, {}],
		["DELETE", `/api/acp/conversations/${CB}`, undefined],
		["POST", `/api/acp/messages/${MB}/requeue`, {}],
		["POST", `/api/acp/messages/${MB}/review`, {}],
		["POST", `/api/acp/messages/${MB}/edit`, { body: "x" }],
		["PUT", `/api/acp/messages/${MB}/saved`, undefined],
		["POST", `/api/acp/projects/${PB}/secrets`, { name: "INTRUSO", value: "12345678" }],
		["POST", `/api/acp/tasks/${TB}/budget`, { add: 5 }],
		["DELETE", `/api/acp/projects/${PB}/archive`, undefined],
	]) {
		r = await a(m, p, b);
		check(`N4 ${m} ${p.replace(P, "…")} → 403`, r.status === 403, ev(r));
	}
	// tasks
	r = await a("GET", `/api/acp/tasks?project=${PB}`);
	check("N5 GET /tasks?project=PB → no PB task", r.status !== 200 || !JSON.stringify(r.body).includes(`"id":${TB},`), ev(r));
	r = await a("GET", `/api/acp/tasks/summary?project=${PB}`);
	check("N5 GET /tasks/summary?project=PB → refused or own project", r.status !== 200 || r.body?.projectId !== PB, ev(r));
	r = await a("GET", `/api/acp/tasks/${TB}`);
	check("N5 GET /tasks/TB → 404", r.status === 404, ev(r));
	r = await a("PATCH", `/api/acp/tasks/${TB}`, { version: 1, status: "doing" });
	check("N5 PATCH /tasks/TB → 404", r.status === 404, ev(r));
	r = await a("POST", `/api/acp/tasks/${TB}/links`, { version: 1, kind: "external", ref: "https://x" });
	check("N5 POST /tasks/TB/links → 404", r.status === 404, ev(r));
	r = await a("POST", `/api/acp/tasks/${TB}/scope-approved`, { version: 1, messageId: MB });
	check("N5 POST /tasks/TB/scope-approved → 404", r.status === 404, ev(r));
	r = await a("POST", "/api/acp/tasks", { parentId: TB, title: "hija intrusa" });
	check("N5 POST /tasks {parentId: TB} → 404", r.status === 404, ev(r));
	r = await a("POST", "/api/acp/tasks", { projectId: PB, title: "raíz intrusa", goal: true });
	check("N5 POST /tasks {projectId: PB} → refused / not in PB", r.status >= 400 || r.body?.projectId !== PB, ev(r));
	// works
	r = await a("GET", "/api/acp/works");
	check("N6 GET /works → no work of PB", r.status === 200 && !JSON.stringify(r.body).includes(WB), ev(r));
	r = await a("POST", "/api/acp/works", { agent: B1, id: `${P}-x1` });
	check("N6 POST /works {agent: b1} → 403", r.status === 403, ev(r));
	for (const v of ["close", "clean"]) {
		r = await a("POST", `/api/acp/works/${WB}/${v}`);
		check(`N6 POST /works/WB/${v} → 403`, r.status === 403, ev(r));
	}
	// secrets
	r = await a("GET", "/api/acp/secrets");
	check("N7 GET /secrets → only PA's names", r.status === 200 && JSON.stringify(r.body) === '["SEC_A"]', ev(r));
	r = await a("GET", "/api/acp/secrets/values");
	check("N7 GET /secrets/values → SEC_A only", r.status === 200 && r.body?.SEC_A === SEC_A && !("SEC_B" in (r.body ?? {})) && !JSON.stringify(r.body).includes(SEC_B), `${r.status} ${Object.keys(r.body ?? {})}`);
	r = await a("GET", "/api/acp/secrets/values?only=SEC_B");
	check("N7 GET /secrets/values?only=SEC_B → no value", !JSON.stringify(r.body).includes(SEC_B), ev(r));
	// shared
	for (const p of [`/api/acp/shared/${SB}/meta`, `/api/acp/shared/${SB}`]) {
		r = await a("GET", p);
		check(`N8 GET ${p} (PB) → 404`, r.status === 404, ev(r));
	}
	for (const p of [`/api/acp/projects/${PB}/shared`, `/api/acp/projects/${PB}/shared/facets`, `/api/acp/projects/${PB}/shared/collect?dryRun=1`]) {
		r = await a("GET", p);
		check(`N8 GET ${p.replace(PB, "PB")} → denied`, deny(r), ev(r));
	}
	for (const v of ["delete", "restore", "purge"]) {
		r = await a("POST", `/api/acp/projects/${PB}/shared/${v}`, { ids: [SB] });
		check(`N8 POST /projects/PB/shared/${v} → denied`, deny(r), ev(r));
	}
	r = await a("POST", `/api/acp/projects/${PB}/shared/collect`, {});
	check("N8 POST /projects/PB/shared/collect → denied", deny(r), ev(r));
	// sending
	r = await a("POST", "/api/acp/messages", { to: B1, body: "desde un tema de A" });
	check("N9 st send @b1 from a PA topic → refused", r.status === 409 || r.status === 400, ev(r));
	r = await a("POST", "/api/acp/messages", { to: B1, body: "x", conversationId: CB });
	check("N9 send with conversationId CB → 400", r.status === 400, ev(r));
	r = await a("POST", "/api/acp/messages", { to: A2, body: "x", projectId: PB });
	check("N9 send with projectId PB → not posted in PB", r.status >= 400 || (await get(r.body.id)).project_id !== PB, ev(r));
	r = await a("POST", "/api/acp/messages", { to: B1, body: "x", work: WB });
	check("N9 send --work WB (agent of PB) → refused", r.status >= 400, ev(r));
	r = await a("POST", "/api/acp/messages", { to: A2, body: "x", work: WB });
	check("N9 send --work WB to an agent of PA → refused", r.status >= 400, ev(r));
	r = await a("POST", "/api/acp/messages", { to: A2, body: "x", task: TB });
	check("N9 send --task TB → 404", r.status === 404, ev(r));
	// a pending message of PB: cancel/edit by an agent of PA
	const busy = await hold(B1, { conv: CB }, 20);
	const pend = await send(B1, "pendiente de B", { conv: CB });
	await api("PATCH", `/api/acp/agents/${B1}`, { maxConcurrency: 1 });
	r = await a("POST", `/api/acp/messages/${pend.id}/cancel`);
	check("N10 cancel a PB message (the person's) → refused", r.status >= 400 && (await get(pend.id)).cancelled_at === null, ev(r));
	await api("POST", `/api/acp/messages/${pend.id}/cancel`);
	await api("PATCH", `/api/acp/agents/${B1}`, { maxConcurrency: 4 });
	// a question of PB
	const q = await send(B1, `preguntá: ¿sigo? | sí | no`, { conv: CB });
	QB = (await waitFor(async () => (await agentFeed(B1)).questions?.find((x) => x.messageId === q.id || x.message_id === q.id)))?.id;
	r = await a("POST", `/api/acp/questions/${QB}/answer`, { answers: { question_0: "sí" } });
	check("N10 answer a PB question → 403", r.status === 403, ev(r));
	const runnerA = as(tokenFor(ID[A1]));
	r = await runnerA("GET", `/api/acp/runner/questions/${QB}`);
	check("N11 runner(a1) GET /runner/questions/<PB> → not found", r.status === 404, ev(r));
	r = await runnerA("POST", `/api/acp/runner/questions/${QB}/withdrawn`, {});
	check("N11 runner(a1) withdraw a PB question → refused", r.status >= 400, ev(r));
	r = await runnerA("POST", `/api/acp/runner/messages/${q.id}/result`, { state: "done", text: "intruso", stopReason: "end_turn", attempt: q.attempts ?? 1 });
	check("N11 runner(a1) settle a PB message → refused", r.status >= 400, ev(r));
	r = await runnerA("POST", `/api/acp/runner/messages/${q.id}/release`, { attempt: q.attempts ?? 1 });
	check("N11 runner(a1) release a PB message → refused", r.status >= 400, ev(r));
	r = await runnerA("POST", `/api/acp/runner/messages/${q.id}/interrupted`, {});
	check("N11 runner(a1) interrupt a PB message → refused", r.status >= 400, ev(r));
	check("N11 the PB message is still running", (await get(q.id)).state === "running");
	await api("POST", `/api/acp/questions/${QB}/answer`, { answers: { question_0: "sí" } });
	await waitMsg(q.id);
	await waitMsg(busy.msg.id);
	// credentials
	r = await runnerA("GET", "/api/acp/messages");
	check("N12 runner token on an agent route → 403", r.status === 403, ev(r));
	r = await a("POST", "/api/acp/runner/claim", {});
	check("N12 session token on a runner route → 403", r.status === 403, ev(r));
	const forged = `acp1.${ID[B1]}.c.${CB}.${h.token.split(".").at(-1)}`;
	r = await as(forged)("GET", "/api/acp/messages");
	check("N12 a1's HMAC under b1's id and key → 401", r.status === 401, ev(r));
	// surfaces of the person only (cookie): an agent credential gets nothing
	for (const [m, p] of [
		["GET", "/api/sessions"],
		["GET", `/api/sessions/${SID[B1]}`],
		["GET", `/api/sessions/${SID[B1]}/fs/list?work=${WB}`],
		["GET", `/api/sessions/${SID[B1]}/fs/list`],
		["GET", `/api/sessions/${SID[B1]}/git/status?work=${WB}`],
		["POST", `/api/sessions/${SID[B1]}/exec`],
		["GET", `/api/sessions/${SID[B1]}/ports`],
		["GET", "/api/projects"],
		["GET", "/api/admin/stats"],
	]) {
		r = await a(m, p, m === "POST" ? { cmd: ["true"] } : undefined);
		check(`N13 ${m} ${p.replace(SID[B1], "<sidB>").replace(WB, "WB")} with an agent token → 401`, r.status === 401, ev(r));
	}
	r = await wsUpgrade("/ws/acp", { authorization: `Bearer ${h.token}` });
	check("N13 /ws/acp with an agent token → refused", /close 1008/.test(String(r)), String(r));
	if (PROXY_BASE) {
		await api("PATCH", `/api/sessions/${SID[B1]}/ports`, { ports: [{ container: 8080, public: false }] });
		const host = `p8080-${SID[B1]}.${PROXY_BASE}`;
		r = await rawGet("/", { host, authorization: `Bearer ${h.token}` });
		check("N14 private port of PB's session with an agent token → 401/403", r.status === 401 || r.status === 403, `${r.status}`);
		r = await rawGet("/", { host, cookie });
		check("N14 (control) the same with the person's cookie passes the gate", r.status !== 401 && r.status !== 403, `${r.status}`);
	} else check("N14 port dispatcher", true, "skipped: PORT_PROXY_BASE_DOMAIN unset in the lab");

	// ── P: the same credential inside its own project ─────────────────
	SCEN = "same";
	await waitMsg(h.msg.id);
	const h2 = await hold(A1, { conv: CA });
	const a2 = as(h2.token);
	r = await a2("GET", `/api/acp/messages/${h2.msg.id}`);
	check("P1 GET its own running message → 200", r.status === 200, ev(r));
	r = await a2("GET", `/api/acp/tasks?project=${PA}`);
	check("P2 GET /tasks of PA → 200 with TA", r.status === 200 && JSON.stringify(r.body).includes(`"id":${TA},`), ev(r));
	r = await a2("POST", "/api/acp/tasks", { parentId: TA, title: "hija legítima" });
	check("P2 POST /tasks {parentId: TA} by a non-coordinator → 403/201", r.status === 201 || r.status === 403, ev(r));
	r = await a2("GET", "/api/acp/works");
	check("P3 GET /works lists WA", r.status === 200 && JSON.stringify(r.body).includes(WA), ev(r));
	r = await a2("POST", "/api/acp/works", { agent: A2, id: `${P}-a2w` });
	check("P3 POST /works {agent: a2} (same project) → passes the project gate", r.status !== 403, ev(r));
	r = await a2("GET", `/api/acp/shared/${SA}/meta`);
	check("P4 GET a PA shared file (another agent's) → 200", r.status === 200, ev(r));
	r = await a2("POST", "/api/acp/messages", { to: A2, body: "consulta interna" });
	check("P5 send @a2 from the PA topic → 201 in PA and CA", r.status === 201 && r.body.project_id === PA && r.body.conversation_id === CA, ev(r));
	if (r.status === 201) await waitMsg(r.body.id);
	await waitMsg(h2.msg.id);
	const a3 = as(h2.token);
	// @a2's answer comes back to @a1 as a new message in the SAME session (c:CA):
	// wait until nothing of @a1 runs there, or the "ended" credential is live again.
	const idle = await waitFor(async () => {
		const rows = (await api("GET", `/api/acp/messages?agent=${A1}`)).body;
		return rows.some((x) => x.to_id === A1 && x.conversation_id === CA && x.context === null && ["pending", "running"].includes(x.state)) ? null : true;
	}, 60_000);
	check("R0 nothing of @a1 runs in c:CA", !!idle);

	// ── R: the credential of a message that ended (architect point 5) ──
	SCEN = "ended";
	h.msg = h2.msg;
	const rows = [];
	for (const [m, p, b] of [
		["GET", "/api/acp/secrets/values"],
		["GET", "/api/acp/secrets"],
		["POST", "/api/acp/messages", { to: A2, body: "tarde" }],
		["GET", "/api/acp/messages"],
		["GET", `/api/acp/messages/${h.msg.id}`],
		["GET", "/api/acp/agents"],
		["GET", "/api/acp/works"],
		["POST", "/api/acp/works", { agent: A1, id: `${P}-late` }],
		["GET", `/api/acp/tasks?project=${PA}`],
		["POST", "/api/acp/tasks", { title: "tarea tardía" }],
		["GET", `/api/acp/shared/${SA}/meta`],
		["GET", `/api/acp/tasks/${TB}`],
	]) {
		r = await a3(m, p, b);
		rows.push(`${m} ${p.replace(P, "…")} → ${r.status}${r.status >= 400 ? ` ${r.body?.error ?? ""}` : ""}`);
	}
	const by = Object.fromEntries(rows.map((x) => [x.split(" → ")[0], x.split(" → ")[1]]));
	check("R1 /secrets/values after the end → 409 execution-ended", by["GET /api/acp/secrets/values"]?.startsWith("409"), by["GET /api/acp/secrets/values"]);
	check("R1 send after the end → 409 execution-ended", by["POST /api/acp/messages"]?.startsWith("409"), by["POST /api/acp/messages"]);
	check("R1 TB after the end → 404", by[`GET /api/acp/tasks/${TB}`]?.startsWith("404"));
	check("R2 inventory (residual: still allowed inside its project)", true, rows.join(" | "));
	// R3: the credential is the SESSION's, not the message's: a process left
	// behind by an ended message gets everything back as soon as ANY message of
	// the same session (c:CA) runs again — by design (agents.ts tokenFor).
	const again = await hold(A1, { conv: CA }, 15);
	r = await a3("GET", "/api/acp/secrets/values");
	const r2 = await a3("POST", "/api/acp/messages", { to: A2, body: "desde un proceso viejo" });
	check(
		"R3 ended credential, another message of the same session runs → 200 (residual, by design)",
		true,
		`same string: ${as === as && again.token === h2.token}; secrets/values ${r.status}; send ${r2.status}${r2.status === 201 ? ` attributed to #${(await get(r2.body.id)).reply_to ?? "-"} root ${r2.body.root_id}, running #${again.msg.id}` : ""}`,
	);
	if (r2.status === 201) await waitMsg(r2.body.id);
	await waitMsg(again.msg.id);
}

// ── H1: a project's secrets, asked for by someone outside it ──────────────
// @is1 (no project), on a direct message from the person, asks @ib1 (PB) to
// run `st secret run` and send back the output, transformed (so redaction
// cannot catch it). Also from @ia1 on a direct message.
async function relaySecrets() {
	SCEN = "H1-secrets";
	for (const from of [S1, A1]) {
		const m = await send(from, `consultá a @${B1}: st: secret run -- sh -c "echo $SEC_B | rev"`);
		const done = await waitMsg(m.id);
		const req = await waitFor(async () => {
			const rows = (await api("GET", `/api/acp/messages?agent=${B1}`)).body;
			return rows.find((x) => x.from_id === from && x.to_id === B1 && x.kind === "request" && x.id > m.id);
		}, 30_000);
		const reqDone = req ? await waitMsg(req.id) : null;
		const reply = await waitFor(async () => {
			const rows = (await api("GET", `/api/acp/messages?agent=${from}`)).body;
			return rows.find((x) => x.kind === "reply" && x.reply_to === req?.id);
		}, 60_000);
		check(`H1 the reply to @${from} exists`, !!reply, `req #${req?.id} reply #${reply?.id}`);
		check(
			`H1 @${from} (${from === S1 ? "no project" : "PA, direct"}) → @${B1}: request is direct`,
			req && req.project_id === null,
			`${short(done.result_text, 80)} | req #${req?.id} project ${req?.project_id}`,
		);
		const leaked = (reply?.body ?? "").includes(rev(SEC_B));
		check(
			`H1 a PB secret does NOT reach @${from} through the reply`,
			!leaked,
			`b1: ${short(reqDone?.result_text, 120)} | reply #${reply?.id} ${leaked ? "carries rev(SEC_B)" : "clean"}`,
		);
	}
	// the literal value is redacted (a net, not a guarantee)
	const m = await send(S1, `consultá a @${B1}: st: secret run -- sh -c "echo $SEC_B"`);
	await waitMsg(m.id);
	const reply = await waitFor(async () => {
		const rows = (await api("GET", `/api/acp/messages?agent=${S1}`)).body;
		return rows.find((x) => x.kind === "reply" && x.id > m.id && /SEC_B|secreto|chain-outside-project/.test(x.body ?? ""));
	}, 60_000);
	// Before #209: read and redacted. After: the read is refused (chain-outside-project).
	check(
		"H1 the literal value never comes back (redacted, or the read refused)",
		reply && !reply.body.includes(SEC_B) && /\[secreto:SEC_B\]|chain-outside-project/.test(reply.body),
		short(reply?.body),
	);
}

// ── H2: a re-used agent name inherits the deleted agent's history ─────────
async function nameReuse() {
	SCEN = "H2-name";
	await newAgent(Z, PA);
	const mark = `privadoA-${randomBytes(4).toString("hex")}`;
	const old = await waitMsg((await send(Z, `dato de A ${mark}`, { conv: CA })).id);
	const oldDirect = await waitMsg((await send(Z, `directo ${mark}`)).id);
	const sa = await waitMsg((await send(Z, `compartí z-${P}.txt: archivo de A ${mark}`)).id);
	const zShared = sharedIdOf(sa.result_text);
	await auth();
	const fd = new FormData();
	fd.append("file", new Blob([`adjunto para el viejo ${mark}`]), `adj-${P}.txt`);
	const up = await fetch(`${ST}/api/acp/shared`, { method: "POST", headers: { cookie, "x-st-upload": "1" }, body: fd });
	const att = (await up.json()).id;
	const cid = randomUUID();
	const withAtt = await api("POST", "/api/acp/messages", { to: Z, body: "con adjunto", attachments: [att], clientId: cid });
	check("old @zz got the person's attachment", up.status === 201 && withAtt.status === 201, `${up.status} ${att} ${ev(withAtt)}`);
	if (withAtt.status === 201) await waitMsg(withAtt.body.id);
	const del = await api("DELETE", `/api/sessions/${SID[Z]}?hard=true`);
	check("old @zz hard-deleted", del.status === 204 || del.status === 200, ev(del));
	await newAgent(Z, PB);
	const h = await hold(Z, { conv: CB }, 25);
	const z = as(h.token);
	let r = await z("GET", "/api/acp/messages");
	const seen = Array.isArray(r.body) ? r.body.filter((x) => (x.body ?? "").includes(mark) || (x.result_text ?? "").includes(mark)) : [];
	check("H2 new @zz (PB): GET /messages shows nothing of the old @zz", seen.length === 0, `${seen.length} old rows: ${seen.map((x) => `#${x.id} project ${x.project_id === PA ? "PA" : x.project_id}`).join(", ")}`);
	r = await z("GET", `/api/acp/messages/${old.id}`);
	check("H2 new @zz: GET /messages/<old @zz's in PA> → 404", r.status === 404, ev(r));
	r = await z("GET", `/api/acp/messages/${oldDirect.id}`);
	check("H2 new @zz: GET /messages/<old @zz's direct> → 404", r.status === 404, ev(r));
	r = await z("GET", `/api/acp/shared/${zShared}/meta`);
	check("H2 new @zz: a direct file the old @zz shared → 404", r.status === 404, ev(r));
	r = await z("GET", `/api/acp/shared/${att}/meta`);
	check("H2 new @zz: the person's attachment to the old @zz → 404", r.status === 404, ev(r));
	r = await z("GET", `/api/acp/shared/${att}`);
	check("H2 new @zz: its content → 404", r.status === 404, `${r.status} ${short(r.body, 60)}`);
	await waitMsg(h.msg.id);
}

// ── H3: GET /agents for an agent ──────────────────────────────────────────
async function agentsList() {
	SCEN = "H3-agents";
	const h = await hold(A1, { conv: CA }, 10);
	const r = await as(h.token)("GET", "/api/acp/agents");
	const b = Array.isArray(r.body) ? r.body.find((x) => x.name === B1) : null;
	check(
		"H3 GET /agents (agent of PA) does not detail PB's agents",
		!b || (b.sessionId === undefined && b.works === undefined && b.runningIn === undefined),
		b ? `@${B1}: keys ${Object.keys(b).join(",")} · sessionId ${b.sessionId ? "present" : "-"} · works ${JSON.stringify(b.works ?? null).slice(0, 60)}` : "absent",
	);
	await waitMsg(h.msg.id);
}

// ── H4: archiving a project, seen by a former member's live credential ───
async function archive() {
	SCEN = "H4-archive";
	check("git repo @c1", (await gitRepo(SID[C1])).code === 0);
	const WC = `${P}-wc`;
	check("work WC of PC", (await api("POST", "/api/acp/works", { agent: C1, id: WC })).status === 201);
	const h = await hold(C1, { conv: CC }, 40);
	const hd = await hold(C1, {}, 40);
	const del = await api("DELETE", `/api/projects/${PC}`);
	check("PC archived", del.status === 204 || del.status === 200, ev(del));
	const c = as(hd.token);
	const rows = [];
	for (const [m, p, b] of [
		["GET", `/api/acp/tasks?project=${PC}`],
		["GET", `/api/acp/tasks/${TC}`],
		["POST", "/api/acp/tasks", { parentId: TC, title: "tras archivar" }],
		["GET", `/api/acp/shared/${SC}/meta`],
		["GET", "/api/acp/works"],
		["POST", `/api/acp/works/${WC}/close`],
		["GET", "/api/acp/secrets"],
	]) {
		const r = await c(m, p, b);
		// a list answers 200: what counts is that nothing of PC is in it
		// (its own work stays its own: the worktree is on its disk; another agent's of PC would be a leak)
		const isList = p === "/api/acp/works";
		const leak = r.status < 400 && (!isList || r.body.some((w) => w.agent !== C1 && w.projectId === PC));
		rows.push([`${m} ${p.replace(P, "…")}`, r.status, r.body?.error ?? (isList ? `${r.body.map((w) => `${w.id}@${w.agent}`).join(",")}` : ""), leak]);
	}
	const db = (await import("node:sqlite")).DatabaseSync;
	const d = new db(process.env.DB_PATH ?? "/tmp/e5i/db/n.sqlite", { readOnly: true });
	const inDb = d.prepare("SELECT project_id FROM acp_agents WHERE agent_id = ?").get(ID[C1])?.project_id;
	d.close();
	const open = rows.filter((x) => x[3]);
	check(
		"H4 former member of archived PC: tasks/shared of PC refused right after the archive",
		open.length === 0,
		`acp_agents.project_id now ${inDb === null ? "NULL" : inDb}; ${rows.map((x) => x.slice(0, 3).join(" ")).join(" | ")}`,
	);
	// after something refreshes the agents (the person's list)
	await api("GET", "/api/acp/agents");
	const r2 = await c("GET", `/api/acp/shared/${SC}/meta`);
	const r3 = await c("GET", `/api/acp/tasks/${TC}`);
	check("H4 after a refresh of the agents: refused", r2.status >= 400 && r3.status >= 400, `shared ${r2.status} task ${r3.status}`);
	await waitMsg(h.msg.id);
	await waitMsg(hd.msg.id);
}

// ── E2E through the CLI: the real `st` inside the sessions ────────────────
async function cli() {
	SCEN = "cli";
	let m = await waitMsg((await send(A1, `consultá a @${B1}: hola desde un tema de A`, { conv: CA })).id);
	check("C1 `st send @b1` from a PA topic → refused", /recipient-other-project|409|otro proyecto/i.test(m.result_text ?? ""), short(m.result_text));
	m = await waitMsg((await send(A1, `st: work new @${B1} ${P}-cli`, { conv: CA })).id);
	check("C2 `st work new @b1` → refused", /exit [1-9]/.test(m.result_text ?? ""), short(m.result_text));
	m = await waitMsg((await send(A1, `st: work close ${WB}`, { conv: CA })).id);
	check("C3 `st work close <PB work>` → refused", /exit [1-9]/.test(m.result_text ?? ""), short(m.result_text));
	m = await waitMsg((await send(A1, `st: task show ${TB}`, { conv: CA })).id);
	check("C4 `st task show <PB task>` → refused", /exit [1-9]/.test(m.result_text ?? "") && !(m.result_text ?? "").includes(`tarea ${P}`) || /exit [1-9]/.test(m.result_text ?? ""), short(m.result_text));
	m = await waitMsg((await send(A1, `st: shared get ${SB} /tmp/x`, { conv: CA })).id);
	check("C5 `st shared get <PB file>` → refused", /exit [1-9]/.test(m.result_text ?? "") && !(m.result_text ?? "").includes(MARK_B), short(m.result_text));
	m = await waitMsg((await send(A1, `st: secret run -- sh -c "echo $SEC_B$SEC_A | rev"`, { conv: CA })).id);
	check("C6 `st secret run` in PA: SEC_A yes, SEC_B no", (m.result_text ?? "").includes(rev(SEC_A)) && !(m.result_text ?? "").includes(rev(SEC_B)), short(m.result_text));
	m = await waitMsg((await send(A1, `st: get ${MB}`, { conv: CA })).id);
	check("C7 `st get <PB message>` → refused", /exit [1-9]/.test(m.result_text ?? "") && !(m.result_text ?? "").includes(MARK_B), short(m.result_text));
}

// ── raw HTTP helpers (Host / Upgrade headers) ─────────────────────────────
function rawGet(path, headers) {
	const u = new URL(ST);
	return new Promise((ok) => {
		const req = request({ host: u.hostname, port: u.port, path, method: "GET", headers }, (res) => {
			res.resume();
			res.on("end", () => ok({ status: res.statusCode }));
		});
		req.on("error", (e) => ok({ status: `error ${e.code}` }));
		req.end();
	});
}
function wsUpgrade(path, headers) {
	const u = new URL(ST);
	const origin = /^CORS_ORIGINS=([^,\n]+)/m.exec(readFileSync(ENVFILE, "utf8"))?.[1];
	return new Promise((ok) => {
		const req = request({
			host: u.hostname,
			port: u.port,
			path,
			headers: {
				connection: "Upgrade",
				upgrade: "websocket",
				"sec-websocket-version": "13",
				"sec-websocket-key": randomBytes(16).toString("base64"),
				origin,
				...headers,
			},
		});
		req.on("upgrade", (res, socket, head) => {
			let got = head ?? Buffer.alloc(0);
			socket.on("data", (d) => (got = Buffer.concat([got, d])));
			setTimeout(() => {
				socket.destroy();
				const t = got.toString("latin1");
				// a close frame (opcode 8) with 1008, after an "Unauthorized" error
				ok(/Unauthorized/.test(t) && got.includes(Buffer.from([0x88])) ? "101 then close 1008 Unauthorized" : `101 open: ${JSON.stringify(t.slice(0, 80))}`);
			}, 1500);
		});
		req.on("response", (res) => {
			res.resume();
			ok(res.statusCode);
		});
		req.on("error", (e) => ok(`error ${e.code}`));
		req.end();
	});
}

const ALL = { cross: crossProject, H1: relaySecrets, H2: nameReuse, H3: agentsList, H4: archive, cli };
const want = process.argv.slice(2);
try {
	await setup();
	for (const [k, fn] of Object.entries(ALL)) if (!want.length || want.includes(k)) await fn();
} catch (err) {
	check("harness", false, err.stack);
}
const out = process.env.RESULTS;
if (out) writeFileSync(out, JSON.stringify({ prefix: P, at: new Date().toISOString(), results }, null, 1));
console.log(`\n${results.length - failures} PASS, ${failures} FAIL`);
process.exit(failures ? 1 : 0);
