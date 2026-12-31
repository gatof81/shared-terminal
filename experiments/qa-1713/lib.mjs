// #1713 lab (from experiments/checkout-qa, #1707; REF = the branch the checkout follows): helpers over the local lab of ../acp-claude-lab/lab-claude.sh (real backend
// and runner of a ref, fake Docker). Throwaway git repos live under $L/git; the agent's
// main checkout is its fake container's workspace (container(sid).ws).
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

export const L = process.env.L ?? "/tmp/st-tmp/qa-1713";
export const LAB = `${L}/lab`;
export const ST = process.env.ST ?? "http://127.0.0.1:21610";
export const OUT = process.env.OUT ?? `${L}/out`;
export const LAB_HOME = `${L}/home`;
export const GIT = `${L}/git`;
// The branch the agent's main checkout follows: main (origin/HEAD, no reference) or develop (the project's reference).
export const REF = process.env.REF ?? "main";
mkdirSync(OUT, { recursive: true });
mkdirSync(GIT, { recursive: true });
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
export const short = (s, n = 300) => String(typeof s === "string" ? s : (JSON.stringify(s) ?? "")).replace(/\s+/g, " ").slice(0, n);
export const rnd = () => Math.random().toString(36).slice(2, 7).toUpperCase();
const t0 = Date.now();
export const ctx = { scen: "", failures: 0 };
function out(kind, name, ok, evidence) {
	const line = { kind, scen: ctx.scen, name, ok, evidence, at: new Date().toISOString(), s: Math.round((Date.now() - t0) / 1000) };
	appendFileSync(`${OUT}/lab.ndjson`, `${JSON.stringify(line)}\n`);
	console.log(`${kind === "note" ? "NOTE" : ok ? "PASS" : "FAIL"} [${line.s}s] ${ctx.scen}: ${name}${evidence === undefined ? "" : ` — ${short(evidence, 700)}`}`);
}
export const check = (name, ok, ev) => {
	if (!ok) ctx.failures++;
	out("check", name, !!ok, ev);
	return ok;
};
export const note = (name, ev) => out("note", name, null, ev);

// ── API, database ─────────────────────────────────────────────────────────
let cookie = "";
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
export async function api(method, path, body) {
	await auth();
	const res = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
export const ev = (r) => `${r.status} ${short(r.body, 200)}`;
export function q(sql, ...params) {
	const d = new DatabaseSync(`${LAB}/db/n.sqlite`, { readOnly: true });
	try {
		d.exec("PRAGMA busy_timeout = 5000");
		return d.prepare(sql).all(...params);
	} finally {
		d.close();
	}
}
export async function until(fn, ms = 60_000, every = 500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
export const row = (id) => q("SELECT * FROM agent_messages WHERE id = ?", id)[0];
const TERMINAL = ["done", "uncertain", "failed"];
export const msgDone = (id, t = 240_000) => until(async () => (TERMINAL.includes(row(id)?.state) ? row(id) : null), t);
export const msgState = (id, st, t = 60_000) => until(async () => (row(id)?.state === st ? row(id) : null), t);
export async function send(to, body, { conv, work } = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, ...(conv ? { conversationId: conv } : {}), ...(work ? { work } : {}), clientId: randomUUID() });
	if (r.status !== 201 && r.status !== 200) throw new Error(`send ${to}: ${ev(r)}`);
	return Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body);
}
export const agentRow = async (name) => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === name);

// ── Fake containers, logs ────────────────────────────────────────────────
export function container(sid) {
	const c = Object.values(JSON.parse(readFileSync(`${LAB}/fk/c.json`, "utf8"))).find((x) => x.ws.includes(sid) || x.name.includes(sid));
	if (!c) throw new Error(`no fake container for ${sid}`);
	return c;
}
export const runnerLog = (sid, slot = 1) => {
	const f = `${container(sid).dir}/tmp/st-acp-runner${slot === 1 ? "" : `-${slot}`}.log`;
	return existsSync(f) ? readFileSync(f, "utf8") : "";
};
export const logMark = (sid) => [runnerLog(sid, 1).length, runnerLog(sid, 2).length];
export const logSince = (sid, mark) =>
	[1, 2]
		.map((s) => runnerLog(sid, s).slice(mark[s - 1]))
		.join("\n")
		.split("\n")
		.filter(Boolean);
export function procs() {
	const res = [];
	for (const p of readdirSync("/proc")) {
		if (!/^\d+$/.test(p)) continue;
		try {
			const env = readFileSync(`/proc/${p}/environ`, "latin1").split("\0");
			const home = env.find((e) => e.startsWith("HOME="))?.slice(5);
			if (!home?.startsWith(`${LAB}/`) && !home?.startsWith(L)) continue;
			const agent = env.find((e) => e.startsWith("ST_AGENT="))?.slice(9);
			const cmd = readFileSync(`/proc/${p}/cmdline`, "latin1").split("\0").filter(Boolean).join(" ");
			const kind = /runner\.mjs( \d)?$/.test(cmd) ? "runner" : /claude-agent-acp\/dist\/index\.js/.test(cmd) ? "adapter" : /claude-agent-sdk[^ ]*\/claude( |$)/.test(cmd) ? "claude" : "other";
			res.push({ pid: Number(p), agent, home, kind, cmd: cmd.slice(0, 140) });
		} catch {}
	}
	return res;
}

// ── git ───────────────────────────────────────────────────────────────────
export function git(dir, ...args) {
	const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
	return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
}
export const G = (dir, ...args) => {
	const r = git(dir, ...args);
	if (r.code !== 0) throw new Error(`git ${args.join(" ")} in ${dir}: ${r.err}`);
	return r.out;
};
export const sh = (cmd, cwd) => {
	const r = spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8" });
	return { code: r.status, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() };
};
export const sha256 = (f) => (existsSync(f) ? createHash("sha256").update(readFileSync(f)).digest("hex").slice(0, 16) : "absent");
export const COUNTER = `${L}/bin/upload-pack-count`;
/** A bare remote + the clone of "the one who merges"; returns their paths. */
export function newRemote(name, files) {
	const bare = `${GIT}/${name}.git`;
	const mg = `${GIT}/${name}-merger`;
	sh(`rm -rf '${bare}' '${mg}' && git init -q --bare -b main '${bare}' && git init -q -b main '${mg}'`);
	G(mg, "config", "user.name", "merger");
	G(mg, "config", "user.email", "merger@lab.invalid");
	for (const [f, c] of Object.entries(files)) write(`${mg}/${f}`, c);
	G(mg, "add", "-A");
	G(mg, "commit", "-q", "-m", "init");
	G(mg, "remote", "add", "origin", bare);
	G(mg, "push", "-q", "origin", "main");
	G(mg, "push", "-q", "origin", "main:develop");
	return { bare, mg };
}
export function write(f, c) {
	mkdirSync(f.slice(0, f.lastIndexOf("/")), { recursive: true });
	writeFileSync(f, c);
}
/** The merger commits (files: path → content, null = delete; force-add) and pushes. */
export function push(mg, msg, files = {}, branch = REF) {
	G(mg, "fetch", "-q", "origin");
	G(mg, "checkout", "-q", "-B", branch, `origin/${branch}`);
	for (const [f, c] of Object.entries(files)) {
		if (c === null) G(mg, "rm", "-q", "-r", f);
		else {
			write(`${mg}/${f}`, c);
			G(mg, "add", "-f", f);
		}
	}
	if (!Object.keys(files).length) write(`${mg}/log.txt`, `${msg} ${Date.now()}\n`), G(mg, "add", "log.txt");
	G(mg, "commit", "-q", "-m", msg);
	G(mg, "push", "-q", "origin", `HEAD:${branch}`);
	return G(mg, "rev-parse", "HEAD");
}
/** The agent's workspace becomes a clone of `bare` (in place: the runner already made .st/). */
export function cloneInto(ws, bare) {
	G(ws, "init", "-q", "-b", "main");
	G(ws, "config", "user.name", "agent");
	G(ws, "config", "user.email", "agent@lab.invalid");
	G(ws, "remote", "add", "origin", bare);
	G(ws, "config", "remote.origin.uploadpack", COUNTER);
	G(ws, "fetch", "-q", "origin");
	G(ws, "remote", "set-head", "origin", "main");
	G(ws, "checkout", "-q", "-B", REF, `origin/${REF}`);
	G(ws, "branch", "-q", "-u", `origin/${REF}`);
	write(`${ws}/.git/info/exclude`, ".st/\n");
}
export const fetches = () => (existsSync(`${L}/fetches.log`) ? readFileSync(`${L}/fetches.log`, "utf8").split("\n").filter(Boolean).length : 0);
export const stateFile = (ws) => {
	try {
		return JSON.parse(readFileSync(`${ws}/.st/acp/checkout.json`, "utf8"));
	} catch {
		return null;
	}
};
/** What the evidence says about the main checkout now. */
export async function snap(name, ws) {
	const a = await agentRow(name);
	const ck = a?.checkout ?? null;
	return {
		api: ck ? { state: ck.state, reason: ck.reason, behind: ck.behind, path: ck.path, operation: ck.operation, branch: ck.branch, checkedAt: ck.checkedAt, fetchedAt: ck.fetchedAt, summary: ck.summary } : null,
		head: git(ws, "rev-parse", "--short=8", "HEAD").out,
		branch: git(ws, "symbolic-ref", "-q", "--short", "HEAD").out || "(detached)",
		heads: git(ws, "for-each-ref", "--format=%(refname:short)=%(objectname:short=8)", "refs/heads").out.split("\n").join(" "),
		status: git(ws, "status", "--porcelain=v1", "--untracked-files=all", "--ignored").out.split("\n").filter(Boolean).join(" | "),
		reflogMain: git(ws, "reflog", "-n", "2", "--date=iso", "--format=%gd %h %gs", REF).out.split("\n").join(" | "),
		fetches: fetches(),
	};
}
export function copyLogin(dir) {
	mkdirSync(`${dir}/home/.claude`, { recursive: true });
	copyFileSync(`${LAB_HOME}/.claude/.credentials.json`, `${dir}/home/.claude/.credentials.json`);
}
