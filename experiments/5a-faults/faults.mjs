#!/usr/bin/env node
// Etapa 5A·A (task #200): real faults against a lab Shared Terminal running the
// deterministic test agent (ACP_TEST_RUNTIME=1). Each scenario cuts something
// for real — the backend process (SIGTERM / SIGKILL), a claim or a settle in
// flight (faultproxy.mjs between runners and backend), the runner, the adapter,
// the runner's restart loop, the container, a work's git step — and then checks
// the same guarantees:
//   - no accepted message is lost (every id the test got a 201 for ends
//     done / uncertain, never missing, never stuck pending/running);
//   - none ran twice: the runner's own log of each message (m-<id>.ndjson, all
//     copies) records at most ONE prompt for it, and the test agent's prompt
//     counter of the ACP session moved by exactly the prompts the runs say;
//     violations.ndjson (two adapters on one session) stays empty;
//   - what was interrupted is `uncertain`, in Pendientes, with its report;
//   - the slots come back (a probe message per slot runs, slots concurrently);
//   - persisted = real after the restart (no `running` row without a runner
//     working on it, no `open` question without its running message, works).
//
// Two modes:
//   MODE=local (default): the backend runs on this host against a fake Docker
//     (local/fakedock.mjs: "containers" are directories, their processes share
//     this /proc). PROXY is faultproxy.mjs's control port (the backend's
//     ACP_BACKEND_URL points at the proxy); DOCKER the fake Docker API.
//       ST=http://127.0.0.1:20010 PROXY=http://127.0.0.1:20012 DOCKER=http://127.0.0.1:20003 \
//       DB_PATH=… WORKSPACE_ROOT=… BE=local/be.sh node faults.mjs [scenario…]
//   MODE=docker: a lab-st.sh lab on a real Docker host. Everything in a container
//     goes through `docker exec`; the database is read inside the backend
//     container (LAB_BACKEND, default acplab-backend, /db/db.sqlite). No proxy and
//     no exec delay there: the scenarios that need them are skipped.
//       MODE=docker ST=http://127.0.0.1:3101 BE=./be-docker.sh node faults.mjs
// BE <start|stop|crash> controls the backend process. Prints PASS/FAIL lines;
// exit 1 on a FAIL; RESULTS=<file> also writes them as JSON.
import { execSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:20010";
const PROXY = process.env.PROXY ?? "http://127.0.0.1:20012";
const MODE = process.env.MODE ?? "local";
const DOCKER = process.env.DOCKER ?? "";
const LAB_BACKEND = process.env.LAB_BACKEND ?? "acplab-backend";
const sh = (cmd) => execSync(cmd, { encoding: "utf8", timeout: 60_000 });
const q = (s) => `'${String(s).replaceAll("'", "'\\''")}'`;
const cname = (sid) => `st-${sid.slice(0, 12)}`;
// A shell script inside a session's container (docker mode).
const inC = (sid, script) => sh(`docker exec ${cname(sid)} sh -c ${q(script)}`);
const BE = process.env.BE ?? "/tmp/e5f/be.sh";
const WSROOT = process.env.WORKSPACE_ROOT ?? "/tmp/e5f/ws";
const FK_DELAY = process.env.FK_DELAY ?? "/tmp/e5f/fk-delay";
const PREFIX = process.env.PREFIX ?? `f${randomBytes(2).toString("hex")}`;
const DOWN_S = Number(process.env.DOWN_S ?? 5);

let cookie = "";
let failures = 0;
const results = [];
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
let SCEN = "";
function check(name, ok, evidence) {
	if (!ok) failures++;
	results.push({ scenario: SCEN, name, ok: !!ok, evidence: evidence ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} [${at()}] ${SCEN} ${name}${evidence ? ` — ${evidence}` : ""}`);
	return ok;
}
const short = (s, n = 140) => String(s ?? "").replace(/\s+/g, " ").slice(0, n);

// ── API ───────────────────────────────────────────────────────────────────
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
async function api(method, path, body) {
	await auth();
	for (let i = 0; ; i++) {
		try {
			const res = await fetch(ST + path, {
				method,
				headers: { "content-type": "application/json", cookie },
				body: body === undefined ? undefined : JSON.stringify(body),
			});
			const text = await res.text();
			let json = null;
			try {
				json = text ? JSON.parse(text) : null;
			} catch {}
			return { status: res.status, body: json ?? text };
		} catch (err) {
			// The backend is down on purpose in most scenarios: reads wait for it.
			if (i > 90) throw err;
			await sleep(1_000);
		}
	}
}
const proxy = async (path, body) =>
	(await fetch(PROXY + path, { method: body === undefined ? "GET" : "POST", body: body && JSON.stringify(body) })).json();

let PID = null;
const SENT = []; // every message id the test got a 201 for: none may be lost
async function send(to, body, { conv, work } = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, ...(conv ? { conversationId: conv } : {}), ...(work ? { work } : {}), clientId: randomUUID() });
	if (r.status !== 201) throw new Error(`send ${to}: ${r.status} ${JSON.stringify(r.body)}`);
	SENT.push(r.body.id);
	return r.body;
}
const get = async (id) => (await api("GET", `/api/acp/messages/${id}`)).body;
async function waitFor(fn, ms = 120_000, every = 1_000) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
const waitMsg = (id, states = ["done", "uncertain", "failed"], ms = 150_000) =>
	waitFor(async () => {
		const m = await get(id);
		return states.includes(m?.state) ? m : null;
	}, ms).then(async (m) => m ?? get(id));
const agents = async () => (await api("GET", "/api/acp/agents")).body;
const agentFeed = async (n) => (await api("GET", `/api/acp/agents/${n}/feed`)).body;
const msgsOf = async (n) => ({ messages: (await api("GET", `/api/acp/messages?agent=${n}`)).body ?? [] });
const waitTurnStarted = (n, id, ms = 60_000) =>
	waitFor(async () => (await agentFeed(n)).activity?.[n]?.some((e) => e.kind === "turn" && e.phase === "start" && e.messageId === id), ms, 300);
const runnerFresh = (name, since) =>
	waitFor(async () => {
		const a = (await agents()).find((x) => x.name === name);
		return a?.runnerSeenAt && Date.parse(a.runnerSeenAt) > since ? a : null;
	}, 120_000);
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: PID, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body.id;
};
// The test agent's prompt counter of the ACP session the answer came from.
const countOf = (text) => Number([...(text ?? "").matchAll(/sesión ACP: (\d+)/g)].at(-1)?.[1] ?? 0);

// ── Backend process ───────────────────────────────────────────────────────
const be = (cmd) => execSync(`${BE} ${cmd}`, { stdio: "ignore", timeout: 120_000 });
async function backendCut(how, downS = DOWN_S) {
	const t = Date.now();
	be(how);
	await sleep(downS * 1000);
	be("start");
	return Date.now() - t;
}

// ── Database (read only): persisted state ─────────────────────────────────
function db(sql, ...args) {
	if (MODE === "docker") {
		const js = `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync("/db/db.sqlite",{readOnly:true});process.stdout.write(JSON.stringify(d.prepare(process.argv[1]).all(...JSON.parse(process.argv[2]))))`;
		return JSON.parse(sh(`docker exec ${LAB_BACKEND} node --no-warnings -e ${q(js)} ${q(sql)} ${q(JSON.stringify(args))}`));
	}
	const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e5f/db/n.sqlite", { readOnly: true });
	try {
		return d.prepare(sql).all(...args);
	} finally {
		d.close();
	}
}

// ── Processes of the lab's containers (they share this host's /proc) ─────
function procs() {
	const out = [];
	for (const p of readdirSync("/proc")) {
		if (!/^\d+$/.test(p)) continue;
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			const agent = env.find((e) => e.startsWith("ST_AGENT="))?.slice(9);
			if (!agent) continue;
			const cmd = readFileSync(`/proc/${p}/cmdline`, "latin1").split("\0").filter(Boolean).join(" ");
			const kind = /runner\.mjs( \d)?$/.test(cmd)
				? "runner"
				: /test-agent\.mjs/.test(cmd)
					? "adapter"
					: /st-acp-runner-loop/.test(cmd)
						? "loop"
						: "other";
			const slot = kind === "runner" ? Number(cmd.match(/runner\.mjs (\d)$/)?.[1] ?? 1) : kind === "loop" ? Number(cmd.match(/st-acp-runner-loop-?(\d)?/)?.[1] ?? 1) : null;
			out.push({ pid: Number(p), agent, kind, slot, cmd });
		} catch {}
	}
	return out;
}
// SIGKILL what of an agent's container: runner (slot 1) | adapter | loop (restart loop + runner).
// Returns what was found, as evidence.
function killWhat(agent, what) {
	if (MODE === "docker") {
		const pat = { runner: "^node --no-warnings /opt/st-acp/st/runner[.]mjs$", adapter: "st/test-agent[.]mjs", loop: "st-acp-runner-loop$|^node --no-warnings /opt/st-acp/st/runner[.]mjs$" }[what];
		return inC(SIDS[agent], `pgrep -f ${q(pat)} | grep -vx $$ | tr '\\n' ' '; pkill -KILL -f ${q(pat)}; true`).trim();
	}
	const ps = procs().filter((p) => p.agent === agent && (what === "loop" ? p.kind === "runner" || p.kind === "loop" : p.kind === what) && (p.kind !== "runner" || p.slot === 1));
	kill(ps.map((p) => p.pid));
	return ps.map((p) => `${p.pid} ${p.kind}`).join(", ");
}
async function container(sid, verb) {
	if (MODE === "docker") {
		sh(`docker ${verb} ${cname(sid)}`);
		return 204;
	}
	return (await fetch(`${DOCKER}/containers/${cname(sid)}/${verb}`, { method: "POST" })).status;
}
// A script in the agent's container through the backend's exec API (both modes).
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
const kill = (pids, sig = "SIGKILL") => {
	for (const p of pids)
		try {
			process.kill(p, sig);
		} catch {}
};

// ── Evidence ──────────────────────────────────────────────────────────────
// Every runner log of a message (the live one and any set aside): prompts sent for it.
function promptsOf(sid, id) {
	if (MODE === "docker") {
		const out = inC(sid, `cd /home/developer/workspace/.st/acp/log 2>/dev/null && cat m-${Number(id)}.ndjson m-${Number(id)}.other-*.ndjson 2>/dev/null; true`);
		return out.split("\n").filter((l) => {
			try {
				return JSON.parse(l).prompt === id;
			} catch {
				return false;
			}
		}).length;
	}
	const dir = `${WSROOT}/${sid}/.st/acp/log`;
	if (!existsSync(dir)) return 0;
	let n = 0;
	for (const f of readdirSync(dir).filter((f) => f === `m-${id}.ndjson` || f.startsWith(`m-${id}.other-`)))
		for (const l of readFileSync(`${dir}/${f}`, "utf8").split("\n").filter(Boolean)) {
			try {
				if (JSON.parse(l).prompt === id) n++;
			} catch {}
		}
	return n;
}
const violations = (sid) => {
	if (MODE === "docker") return inC(sid, "cat /home/developer/workspace/.st/acp/test-agent/violations.ndjson 2>/dev/null; true").trim().split("\n").filter(Boolean);
	const f = `${WSROOT}/${sid}/.st/acp/test-agent/violations.ndjson`;
	return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean) : [];
};
const SIDS = {}; // agent → session id

// The guarantees, for the messages of one scenario.
async function audit(ids, { uncertain = [], name, reviewed = false } = {}) {
	const ms = [];
	for (const id of ids) ms.push(await waitMsg(id));
	const lost = ms.filter((m) => !m || !["done", "uncertain", "failed"].includes(m.state));
	check(`${name}: no accepted message lost or stuck`, lost.length === 0, ms.map((m) => `#${m.id} ${m.state}/${m.attempts}`).join(" "));
	const twice = ms.filter((m) => promptsOf(SIDS[m.to_id], m.id) > 1);
	check(
		`${name}: none sent to the agent twice (runner logs)`,
		twice.length === 0,
		ms.map((m) => `#${m.id}:${promptsOf(SIDS[m.to_id], m.id)}`).join(" "),
	);
	const unc = ms.filter((m) => m.state === "uncertain").map((m) => m.id);
	check(`${name}: exactly the interrupted ones are uncertain`, JSON.stringify(unc.sort()) === JSON.stringify([...uncertain].sort()), `uncertain: ${unc.join(" ") || "none"}; expected: ${uncertain.join(" ") || "none"}`);
	if (uncertain.length && !reviewed) {
		const inbox = (await api("GET", "/api/acp/inbox")).body;
		const shown = uncertain.filter((id) => inbox?.action?.interrupted?.some((m) => m.id === id));
		check(`${name}: interrupted ones visible in Pendientes`, shown.length === uncertain.length, `${shown.length}/${uncertain.length}`);
		const reports = await waitFor(async () => {
			const all = [];
			for (const a of new Set(ms.map((m) => m.to_id))) all.push(...(await msgsOf(a)).messages);
			const r = uncertain.map((id) => all.find((m) => m.recovery_of === id && m.state === "done"));
			return r.every(Boolean) ? r : null;
		}, 90_000);
		check(`${name}: each interrupted run got its read-only report`, !!reports, reports?.map((m) => `#${m.id}`).join(" "));
		await sleep(3_000);
		const again = [];
		for (const id of uncertain) again.push(await get(id));
		check(`${name}: uncertain ones not run again`, again.every((m) => m.state === "uncertain" && promptsOf(SIDS[m.to_id], m.id) <= 1), again.map((m) => `#${m.id} ${m.state} prompts ${promptsOf(SIDS[m.to_id], m.id)}`).join(" "));
		for (const id of uncertain) await api("POST", `/api/acp/messages/${id}/review`);
	}
	const v = Object.values(SIDS).flatMap((s) => violations(s));
	check(`${name}: no two adapters on one ACP session`, v.length === 0, v.slice(0, 2).join(" | ") || undefined);
	return ms;
}

// Persisted = real, once everything is quiet: no `running` row unless its runner
// is on it, no question open without its message running, works vs worktrees.
async function quietState(name, agentsOf) {
	const idle = await waitFor(async () => {
		const as = (await agents()).filter((a) => agentsOf.includes(a.name));
		return as.every((a) => !a.running?.length && !a.pending) ? as : null;
	}, 120_000);
	check(`${name}: agents idle (nothing pending or running)`, !!idle);
	const ph = agentsOf.map(() => "?").join(",");
	const running = db(`SELECT id, to_id, slot FROM agent_messages WHERE to_id IN (${ph}) AND state IN ('running','pending')`, ...agentsOf);
	check(`${name}: database has no running/pending row for them`, running.length === 0, JSON.stringify(running));
	const openQ = db(
		`SELECT q.id, q.state, m.state AS mstate FROM agent_questions q JOIN agent_messages m ON m.id = q.message_id WHERE m.to_id IN (${ph}) AND q.state IN ('open','answered') AND m.state <> 'running'`,
		...agentsOf,
	);
	check(`${name}: no open/answered question without its running message`, openQ.length === 0, JSON.stringify(openQ));
}

// The slots are back: one probe per slot, all at once (each in its own key).
async function slotsBack(name, agent, keys) {
	const t = Date.now();
	const probes = [];
	for (const k of keys) probes.push(await send(agent, "esperá 3", k));
	const both = await waitFor(async () => {
		const ms = await Promise.all(probes.map((p) => get(p.id)));
		return ms.every((m) => m.state === "running" || m.state === "done") ? ms : null;
	}, 90_000, 300);
	const done = await Promise.all(probes.map((p) => waitMsg(p.id)));
	const overlap = keys.length < 2 || Date.parse(done[1].started_at) < Date.parse(done[0].finished_at);
	check(
		`${name}: slots recovered (${keys.length} probe(s) done${keys.length > 1 ? ", concurrently" : ""})`,
		!!both && done.every((m) => m.state === "done") && overlap,
		`${done.map((m) => `#${m.id} ${m.state} slot ${m.slot}`).join(", ")} in ${Date.now() - t} ms`,
	);
	return done;
}

// ── Scenarios ─────────────────────────────────────────────────────────────
const A = `${PREFIX}-a`; // 2 slots, works
const B = `${PREFIX}-b`; // 1 slot
let C1;
let C2;
let W1;

async function setup() {
	SCEN = "setup";
	const p = await api("POST", "/api/projects", { name: `Fallos 5A ${PREFIX}`, clientRequestId: randomUUID() });
	PID = p.body.projectId;
	for (const name of [A, B]) {
		const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: PID } });
		check(`session @${name}`, r.status === 201, String(r.status));
		SIDS[name] = r.body.sessionId;
	}
	for (const name of [A, B]) check(`runner @${name} online`, !!(await runnerFresh(name, 0)));
	await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 2 });
	C1 = await newConv(`F ${PREFIX} 1`);
	C2 = await newConv(`F ${PREFIX} 2`);
	// A git repo in @a's workspace for its works (host side of the bind mount).
	const repo = await execOut(
		SIDS[A],
		"cd /home/developer/workspace && git init -q -b main && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m init && rm -rf /tmp/f-remote.git && git init -q --bare -b main /tmp/f-remote.git && git remote add origin /tmp/f-remote.git && git push -q origin main && git remote set-head origin main && git rev-parse HEAD",
	);
	check("git repo with a remote in @a's workspace", repo.code === 0, short(repo.out));
	W1 = `${PREFIX}-w1`;
	const w = await api("POST", "/api/acp/works", { agent: A, id: W1 });
	check(`work ${W1} active`, w.status === 201 && w.body?.state === "active", JSON.stringify(w.body?.state ?? w.body));
	for (const m of [await send(A, "hola", { conv: C1 }), await send(B, "hola", { conv: C1 })]) await waitMsg(m.id);
}

// F1/F2: the backend process dies (SIGTERM / SIGKILL) with messages running and pending.
// Runners and adapters live in the containers: the turns go on; what the backend lost is
// only its process. Expected: nothing interrupted, everything done once.
async function backendDies(how) {
	SCEN = `backend-${how}`;
	const run = [await send(A, "esperá 15", { conv: C1 }), await send(A, "esperá 15", { work: W1 }), await send(B, "esperá 15", { conv: C1 })];
	for (const m of run) await waitTurnStarted(m.to_id, m.id);
	const pend = [await send(A, "en cola 1", { conv: C1 }), await send(A, "en cola 2", { work: W1 }), await send(B, "en cola 3", { conv: C2 })];
	const ms = await backendCut(how === "sigterm" ? "stop" : "crash");
	check(`backend ${how} and back`, true, `${ms} ms down`);
	await audit([...run, ...pend].map((m) => m.id), { name: SCEN });
	await quietState(SCEN, [A, B]);
	await slotsBack(SCEN, A, [{ conv: C1 }, { work: W1 }]);
}

// F3: the claim is applied in the database but its answer never reaches the runner, and
// the backend is SIGKILLed right then. Expected: the runner's next claim gets 409, it judges
// the message (no prompt in its log) and releases it; it runs once.
async function claimLost() {
	SCEN = "claim-lost";
	await proxy("/reset", {});
	await proxy("/arm", { method: "POST", path: "^/api/acp/runner/claim$", mode: "lose", status: 200 });
	const m = await send(B, "esperá 2", { conv: C1 });
	const fired = await waitFor(async () => ((await proxy("/state")).fired.length ? true : null), 60_000, 200);
	check("a claim answered 200 was lost on its way to the runner", !!fired);
	const row = db("SELECT state, attempts, slot FROM agent_messages WHERE id = ?", m.id)[0];
	check("…the database holds it running (claimed)", row?.state === "running", JSON.stringify(row));
	await backendCut("crash");
	const [r] = await audit([m.id], { name: SCEN });
	check("…released (never sent) and run once", r.state === "done" && promptsOf(SIDS[B], m.id) === 1, `attempts ${r.attempts}, note ${short(r.note)}`);
	await quietState(SCEN, [B]);
	await slotsBack(SCEN, B, [{ conv: C1 }]);
}

// F4: the claim request never reaches the backend (held at the proxy), backend SIGKILLed.
async function claimHeld() {
	SCEN = "claim-held";
	await proxy("/reset", {});
	await proxy("/arm", { method: "POST", path: "^/api/acp/runner/claim$", mode: "hold" });
	await waitFor(async () => ((await proxy("/state")).held.length ? true : null), 60_000, 200);
	const m = await send(B, "esperá 2", { conv: C1 });
	await sleep(1_000);
	be("crash");
	await proxy("/drop", {});
	await sleep(DOWN_S * 1000);
	be("start");
	await audit([m.id], { name: SCEN });
	await quietState(SCEN, [B]);
}

// F5: the settle never reaches the backend (held), backend SIGKILLed; the runner retries it.
// F6: the settle is applied (reply written by trigger) and its answer lost, backend SIGKILLed;
// the runner retries it: no second reply, no second run.
async function settleCut(mode) {
	SCEN = `settle-${mode}`;
	await proxy("/reset", {});
	// @a consults @b; @b's run (a request from an agent) is what we cut at its settle.
	const ask = await send(A, `consultá a @${B}: esperá 4`, { conv: C1 });
	const req = await waitFor(async () => (await msgsOf(B)).messages.find((x) => x.from_id === A && x.kind === "request" && x.id > ask.id), 60_000, 300);
	check("@a's consult to @b exists", !!req, req && `#${req.id}`);
	SENT.push(req.id);
	await proxy("/arm", { method: "POST", path: `^/api/acp/runner/messages/${req.id}/result$`, mode: mode === "held" ? "hold" : "lose", ...(mode === "lost" ? { status: 200 } : {}) });
	const fired = await waitFor(async () => ((await proxy("/state")).fired.length ? true : null), 60_000, 200);
	check(`the settle of #${req.id} ${mode === "held" ? "held before the backend" : "applied, answer lost"}`, !!fired);
	const row = db("SELECT state FROM agent_messages WHERE id = ?", req.id)[0];
	check(`…database says ${mode === "held" ? "running" : "done"}`, row?.state === (mode === "held" ? "running" : "done"), JSON.stringify(row));
	be("crash");
	await proxy("/drop", {});
	await sleep(DOWN_S * 1000);
	be("start");
	const ms = await audit([ask.id, req.id], { name: SCEN });
	const replies = db("SELECT id, state FROM agent_messages WHERE reply_to = ? AND kind = 'reply'", req.id);
	check("exactly one reply to the consult", replies.length === 1, JSON.stringify(replies));
	check("…the consult kept its result text", !!ms[1]?.result_text, short(ms[1]?.result_text));
	await quietState(SCEN, [A, B]);
}

// F7: the runner (slot 1 of @b) SIGKILLed mid-turn; its restart loop relaunches it.
// F8: the adapter (test agent) SIGKILLed mid-turn; the runner stays.
// F9: the restart loop AND the runner SIGKILLed: only the watchdog can bring the slot back.
async function killInContainer(what) {
	SCEN = `kill-${what}`;
	const m = await send(B, "esperá 20", { conv: C1 });
	await waitTurnStarted(B, m.id);
	const pend = [await send(B, "después 1", { conv: C1 }), await send(B, "después 2", { conv: C2 })];
	const t = Date.now();
	const killed = killWhat(B, what);
	check(`${what} process(es) of @b SIGKILLed`, !!killed, killed);
	const back = await runnerFresh(B, t + 1_000);
	check(`@b's runner seen again after the kill`, !!back, back && `${Date.parse(back.runnerSeenAt) - t} ms`);
	await audit([m.id, ...pend.map((p) => p.id)], { uncertain: [m.id], name: SCEN });
	await quietState(SCEN, [B]);
	await slotsBack(SCEN, B, [{ conv: C1 }]);
}

// F10: the container stopped and started BEHIND the backend's back (Docker API), mid-turn
// in both slots of @a. The backend only learns through its watchdog.
async function containerBounce() {
	SCEN = "container-bounce";
	const run = [await send(A, "esperá 20", { conv: C1 }), await send(A, "esperá 20", { work: W1 })];
	for (const m of run) await waitTurnStarted(A, m.id);
	const pend = [await send(A, "después 1", { conv: C2 }), await send(A, "después 2", { work: W1 })];
	const t = Date.now();
	const stop = await container(SIDS[A], "stop");
	await sleep(3_000);
	const start = await container(SIDS[A], "start");
	check("container stopped and started outside the backend", stop === 204 && start === 204, `${stop} ${start}`);
	const back = await runnerFresh(A, t + 3_000);
	check("the watchdog brought the runner back", !!back, back && `${Date.parse(back.runnerSeenAt) - t} ms`);
	await audit([...run, ...pend].map((m) => m.id), { uncertain: run.map((m) => m.id), name: SCEN });
	await quietState(SCEN, [A]);
	await slotsBack(SCEN, A, [{ conv: C1 }, { work: W1 }]);
}

// F11: host-reboot shape: backend SIGKILLed AND the container stopped while both slots of @a
// work; the backend comes back first (reconcile: container not running), then the person
// starts the session.
async function hostReboot() {
	SCEN = "host-reboot";
	const run = [await send(A, "esperá 20", { conv: C1 }), await send(A, "esperá 20", { work: W1 })];
	for (const m of run) await waitTurnStarted(A, m.id);
	const pend = [await send(A, "después 1", { conv: C1 }), await send(A, "después 2", { work: W1 })];
	be("crash");
	await container(SIDS[A], "stop");
	await sleep(DOWN_S * 1000);
	be("start");
	const s = (await api("GET", `/api/sessions/${SIDS[A]}`)).body?.status;
	check("after the reboot the backend reconciled the session as stopped", s === "stopped", s);
	const mid = db("SELECT id, state FROM agent_messages WHERE id IN (?, ?)", run[0].id, run[1].id);
	check("…and the interrupted runs still read running (judged by the runner, not the backend)", mid.every((r) => r.state === "running"), JSON.stringify(mid));
	const t = Date.now();
	const st = await api("POST", `/api/sessions/${SIDS[A]}/start`);
	check("the person starts the session", st.status < 300, String(st.status));
	await runnerFresh(A, t);
	await audit([...run, ...pend].map((m) => m.id), { uncertain: run.map((m) => m.id), name: SCEN });
	await quietState(SCEN, [A]);
	await slotsBack(SCEN, A, [{ conv: C1 }, { work: W1 }]);
}

// F12: an open question survives a backend SIGKILL (the runner keeps the ACP request);
// F13: the runner SIGKILLed with a question open: orphaned, message uncertain, late answer 409.
async function question(cut) {
	SCEN = `question-${cut}`;
	const m = await send(B, "preguntá: ¿Seguimos? | sí | no", { conv: C1 });
	const q = await waitFor(async () => db("SELECT id, state FROM agent_questions WHERE message_id = ? AND state = 'open'", m.id)[0], 60_000, 300);
	check("question open", !!q, q && `#${q.id}`);
	if (cut === "backend") {
		await backendCut("crash");
		const still = db("SELECT state FROM agent_questions WHERE id = ?", q.id)[0];
		check("…still open after the backend restart", still?.state === "open", JSON.stringify(still));
		const ans = await api("POST", `/api/acp/questions/${q.id}/answer`, { action: "accept", content: { question_0: "sí" } });
		check("answered after the restart", ans.status === 200, String(ans.status));
		const [r] = await audit([m.id], { name: SCEN });
		check("…delivered once, the turn went on with it", /Elegiste: sí/.test(r.result_text ?? "") && db("SELECT state FROM agent_questions WHERE id = ?", q.id)[0]?.state === "delivered", short(r.result_text));
	} else {
		const t = Date.now();
		killWhat(B, "runner");
		await runnerFresh(B, t + 1_000);
		const orph = await waitFor(async () => db("SELECT state FROM agent_questions WHERE id = ? AND state = 'orphaned'", q.id)[0], 60_000);
		check("…orphaned", !!orph);
		const late = await api("POST", `/api/acp/questions/${q.id}/answer`, { action: "accept", content: { question_0: "sí" } });
		check("…a late answer is refused", late.status === 409, String(late.status));
		await audit([m.id], { uncertain: [m.id], name: SCEN });
	}
	await quietState(SCEN, [B]);
}

// F14: a work's creation cut by a backend SIGKILL while its git step runs in the container.
// (a) the git step completes anyway (the exec lives in the container; slowed by a
//     post-checkout hook): the row stays `creating` though the worktree exists; asking
//     again finds it and makes it active.
// (b) local only: the git step never runs (fake Docker's exec delay, killed with the
//     backend): row `creating`, nothing on disk; asking again creates it.
async function workCreating(variant) {
	SCEN = `work-creating-${variant}`;
	if (variant === "b" && MODE !== "local") return console.log("SKIP work-creating-b: needs the fake Docker's exec delay");
	const id = `${PREFIX}-c${variant}`;
	if (variant === "a") {
		const h = await execOut(SIDS[A], "cd /home/developer/workspace && printf '#!/bin/sh\\nsleep 5\\n' > .git/hooks/post-checkout && chmod +x .git/hooks/post-checkout");
		check("post-checkout hook (5 s) in @a's repo", h.code === 0, h.out);
	} else writeFileSync(FK_DELAY, "worktree add\t30");
	// Sent ONCE (api() retries while the backend is down: that would be a second request).
	await auth();
	const pending = fetch(`${ST}/api/acp/works`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ agent: A, id }) })
		.then((r) => ({ status: r.status }))
		.catch((e) => ({ status: 0, body: String(e.cause?.code ?? e) }));
	const row = await waitFor(async () => db("SELECT state FROM agent_works WHERE id = ?", id)[0], 20_000, 100);
	check("row written creating before git", row?.state === "creating", JSON.stringify(row));
	await sleep(1_000);
	be("crash");
	if (variant === "b")
		for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x)))
			try {
				const c = readFileSync(`/proc/${p}/cmdline`, "latin1");
				if (c.includes("delayed") && c.includes("worktree add")) process.kill(Number(p), "SIGKILL");
			} catch {}
	if (variant === "b") rmSync(FK_DELAY, { force: true });
	await sleep(variant === "a" ? 8_000 : DOWN_S * 1000);
	be("start");
	const first = await pending;
	check("the request in flight got no answer (cut)", first.status === 0, JSON.stringify(first));
	const wt = (await execOut(SIDS[A], `test -d /home/developer/workspace/.st/ctx/${id}`)).code === 0;
	if (variant === "a") await execOut(SIDS[A], "rm -f /home/developer/workspace/.git/hooks/post-checkout");
	const after = db("SELECT state, note FROM agent_works WHERE id = ?", id)[0];
	check(
		`after the restart: row ${after?.state}, worktree ${wt ? "present" : "absent"} (persisted vs real)`,
		after?.state === "creating" && wt === (variant === "a"),
		`${JSON.stringify(after)} worktree=${wt}`,
	);
	const again = await api("POST", "/api/acp/works", { agent: A, id });
	check("asking again settles it: active", (again.status === 200 || again.status === 201) && again.body?.state === "active", `${again.status} ${JSON.stringify(again.body?.state ?? again.body)}`);
	const m = await waitMsg((await send(A, "hola", { work: id })).id);
	check("…and a message runs in it", m.state === "done" && (m.result_text ?? "").includes(`trabajo ${id}`), short(m.result_text));
}

// F15: soft delete of @b (DELETE /sessions/:id) while it runs a request of @a in C1, with
// another request of @a pending and a message of the person pending in C1; then /start.
// Expected (#1021): the pending request of @a ends `failed` with ONE unfinished notice;
// the running one STAYS running with ONE `unfinished:uncertain` notice to @a now; the
// person's message stays pending. After /start: the running one is `uncertain` with its
// report (`recovery_of`) in C1, before any other message of C1 starts; no second notice.
async function softDelete() {
	SCEN = "soft-delete";
	const ask = await send(A, `consultá a @${B}: esperá 30`, { conv: C1 });
	const req = await waitFor(async () => (await msgsOf(B)).messages.find((x) => x.from_id === A && x.kind === "request" && x.id > ask.id), 60_000, 300);
	check("@a's request to @b exists", !!req, req && `#${req.id}`);
	SENT.push(req.id);
	await waitTurnStarted(B, req.id);
	const ask2 = await send(A, `consultá a @${B}: segundo pedido`, { conv: C2 });
	const req2 = await waitFor(async () => (await msgsOf(B)).messages.find((x) => x.from_id === A && x.kind === "request" && x.id > ask2.id), 60_000, 300);
	check("…and a second request of @a to @b, pending", req2?.state === "pending", req2 && `#${req2.id} ${req2.state}`);
	const own = await send(B, "de la persona en C1", { conv: C1 });
	await waitMsg(ask.id);
	await waitMsg(ask2.id);
	const del = await api("DELETE", `/api/sessions/${SIDS[B]}`);
	check("soft delete of @b's session", del.status < 300, String(del.status));
	// Every reply to the request: a settled notice loses its `note` (the settle writes its own).
	const notices = (id) => db("SELECT id, note, state FROM agent_messages WHERE reply_to = ? AND kind = 'reply'", id);
	const after = db("SELECT id, state FROM agent_messages WHERE id IN (?, ?, ?) ORDER BY id", req.id, req2.id, own.id);
	check(
		"right after: running one still running, pending request failed, the person's message pending",
		after.map((r) => r.state).join(",") === "running,failed,pending",
		JSON.stringify(after),
	);
	const n1 = notices(req.id);
	const n2 = notices(req2.id);
	check("…@a told now: one unfinished:uncertain for the running one", n1.length === 1 && n1[0].note === "unfinished:uncertain", JSON.stringify(n1));
	check("…and one unfinished:failed for the pending one", n2.length === 1 && n2[0].note === "unfinished:failed", JSON.stringify(n2));
	// The usual order: @a has handled both notices long before the person starts @b again.
	const handled = await waitFor(async () => {
		const n = [...notices(req.id), ...notices(req2.id)];
		return n.length === 2 && n.every((x) => x.state === "done") ? n : null;
	}, 60_000);
	check("@a handled both notices before the /start", !!handled, JSON.stringify(handled ?? [...notices(req.id), ...notices(req2.id)]));
	const t = Date.now();
	const st = await api("POST", `/api/sessions/${SIDS[B]}/start`);
	check("/start of @b's session", st.status < 300, String(st.status));
	check("@b's runner back", !!(await runnerFresh(B, t)));
	const [r] = await audit([req.id], { uncertain: [req.id], name: SCEN });
	const rep = db("SELECT id, conversation_id, started_at FROM agent_messages WHERE recovery_of = ?", req.id)[0];
	const ownDone = await waitMsg(own.id);
	const firstAfter = db(
		"SELECT id, started_at FROM agent_messages WHERE to_id = ? AND conversation_id = ? AND started_at >= ? AND id <> ? ORDER BY started_at LIMIT 1",
		B,
		C1,
		rep?.started_at ?? "",
		req.id,
	)[0];
	check(
		"the report runs in C1 before any other message of C1",
		!!rep && rep.conversation_id === C1 && firstAfter?.id === rep.id && Date.parse(ownDone.started_at) > Date.parse(rep.started_at),
		`report #${rep?.id} ${rep?.started_at}; the person's #${own.id} ${ownDone.started_at} (${ownDone.state})`,
	);
	await sleep(5_000);
	const n1b = notices(req.id);
	check("no second notice after the recovery (one reply to the request in all)", n1b.length === 1, JSON.stringify(n1b));
	check("the person's message ran once after the restart", ownDone.state === "done" && promptsOf(SIDS[B], own.id) === 1, `${ownDone.state} prompts ${promptsOf(SIDS[B], own.id)}`);
	await quietState(SCEN, [A, B]);
	return r;
}

const ALL = {
	"backend-sigterm": () => backendDies("sigterm"),
	"backend-sigkill": () => backendDies("sigkill"),
	"claim-lost": claimLost,
	"claim-held": claimHeld,
	"settle-held": () => settleCut("held"),
	"settle-lost": () => settleCut("lost"),
	"kill-runner": () => killInContainer("runner"),
	"kill-adapter": () => killInContainer("adapter"),
	"kill-loop": () => killInContainer("loop"),
	"container-bounce": containerBounce,
	"host-reboot": hostReboot,
	"question-backend": () => question("backend"),
	"question-runner": () => question("runner"),
	"work-creating-a": () => workCreating("a"),
	"work-creating-b": () => workCreating("b"),
	"soft-delete": softDelete,
};

async function main() {
	const pick = process.argv.slice(2);
	const list = pick.length ? pick : Object.keys(ALL);
	console.log(`5A·A faults against ${ST} — prefix ${PREFIX}; scenarios: ${list.join(" ")}`);
	await setup();
	const needsProxy = ["claim-lost", "claim-held", "settle-held", "settle-lost"];
	for (const s of list) {
		if (MODE !== "local" && needsProxy.includes(s)) {
			console.log(`SKIP ${s}: needs faultproxy.mjs between runners and backend`);
			continue;
		}
		try {
			await ALL[s]();
		} catch (err) {
			SCEN = s;
			check("scenario ran to the end", false, short(err.stack, 400));
			try {
				execSync(`curl -fsS -o /dev/null ${ST}/api/auth/status`);
			} catch {
				be("start");
			}
		}
	}
	SCEN = "global";
	// Each scenario already checked (and reviewed) its interrupted ones.
	await audit(SENT, { name: "all messages of the run", reviewed: true, uncertain: db(`SELECT id FROM agent_messages WHERE state = 'uncertain' AND id IN (${SENT.join(",")})`).map((r) => r.id) });
	const stuck = db(`SELECT state, note FROM agent_works WHERE state = 'creating'`);
	check("no work left creating", stuck.length === 0, JSON.stringify(stuck));
	if (process.env.RESULTS) writeFileSync(process.env.RESULTS, JSON.stringify({ prefix: PREFIX, results }, null, 1));
	console.log(`${results.filter((r) => r.ok).length} PASS, ${failures} FAIL`);
	process.exit(failures ? 1 : 0);
}
main();
