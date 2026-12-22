#!/usr/bin/env node
// S13 (#306) — the rows the simulated Docker cannot run and terminal-check.mjs (#351)
// does not cover, against a REAL backend + session container (the host's lab, never
// production: it creates sessions and hard-deletes them). API + exec API only; each
// result is checked against what tmux / git / the filesystem say inside the container.
//   ST=http://127.0.0.1:3101 LAB_LOGIN=1 [ORIGIN=…] [AGENT_RUNTIME=st-test-agent] node docker-real.mjs
//   (a non-loopback ST needs I_KNOW_THIS_IS_A_LAB=1)
// Rows: 1.08 scrollback + search, 1.11 tabs, 1.14 stop/start, 12.11 git status/diff/log,
// 12.12 hostile git config, 16.04 instructions written to the agent's disk, 3.03 an
// agent's ACP session resumed across stop/start, and re-creating an agent's container
// (soft delete + start: new container, the runtime mount, one runner per slot, the same
// ACP session) — docs/ACP_AGENTS.md §9 «unverified» (needs ACP_TEST_RUNTIME=1 for the
// agent part; unset AGENT_RUNTIME ⇒ SKIP).
// One PASS/FAIL/SKIP line per check; exit 1 on any FAIL.
import { randomUUID } from "node:crypto";
const ST = process.env.ST ?? "http://127.0.0.1:3101";
// It creates sessions and hard-deletes them: a lab only. A non-loopback ST is refused
// unless the operator says, explicitly, that it is a lab.
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ST).hostname) && process.env.I_KNOW_THIS_IS_A_LAB !== "1") {
	console.error(`docker-real: ST=${ST} is not loopback; set I_KNOW_THIS_IS_A_LAB=1 if it really is a lab`);
	process.exit(2);
}
const ORIGIN = process.env.ORIGIN;
const RUNTIME = process.env.AGENT_RUNTIME;
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let cookie = "";
let fails = 0;
const check = (row, name, ok, ev = "") => {
	if (ok === null) return console.log(`SKIP ${row} ${name} — ${ev}`);
	if (!ok) fails++;
	console.log(`${ok ? "PASS" : "FAIL"} ${row} ${name}${ev ? ` — ${String(typeof ev === "string" ? ev : JSON.stringify(ev)).replace(/\s+/g, " ").slice(0, 300)}` : ""}`);
};
const H = () => ({ "content-type": "application/json", cookie, ...(ORIGIN ? { origin: ORIGIN } : {}) });
async function login() {
	if (process.env.MINT_CMD) {
		const { execSync } = await import("node:child_process");
		cookie = `st_token=${execSync(process.env.MINT_CMD, { encoding: "utf8" }).trim()}`;
		return;
	}
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const p of ["/api/auth/login", "/api/auth/register"]) {
		const r = await fetch(ST + p, { method: "POST", headers: { "content-type": "application/json", ...(ORIGIN ? { origin: ORIGIN } : {}) }, body });
		const s = r.headers.get("set-cookie");
		if (r.ok && s) return void (cookie = s.split(";")[0]);
	}
	throw new Error("no login");
}
async function api(method, path, body) {
	const r = await fetch(ST + path, { method, headers: H(), body: body === undefined ? undefined : JSON.stringify(body) });
	const t = await r.text();
	let j;
	try { j = JSON.parse(t); } catch { j = t; }
	return { status: r.status, body: j };
}
async function sh(sid, script) {
	const r = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: H(), body: JSON.stringify({ cmd: ["sh", "-c", script], maxDurationMs: 60_000 }), signal: AbortSignal.timeout(70_000) });
	if (!r.ok) return { code: -1, out: `${r.status} ${await r.text()}` };
	let out = "", code = -1;
	for (const l of (await r.text()).split("\n")) {
		if (!l) continue;
		const e = JSON.parse(l);
		if (e.type === "output" && e.stream === "stdout") out += e.data;
		if (e.type === "exit") code = e.exitCode;
		if (e.type === "error") out += `[error ${e.code}] ${e.message}`;
	}
	return { code, out: out.trim() };
}
async function waitFor(fn, ms = 90_000) {
	const end = Date.now() + ms;
	for (;;) { const v = await fn().catch(() => null); if (v || Date.now() > end) return v; await sleep(1000); }
}
const ready = (sid) => waitFor(async () => (await api("GET", `/api/sessions/${sid}`)).body?.runtimeReady === true || null);
const q = (o) => new URLSearchParams(o).toString();
const made = [];
async function session(name, extra = {}) {
	const r = await api("POST", "/api/sessions", { name, ...extra });
	if (r.status !== 201) throw new Error(`create ${name}: ${r.status} ${JSON.stringify(r.body)}`);
	made.push(r.body.sessionId);
	await ready(r.body.sessionId);
	return r.body.sessionId;
}
await login();
try {
	const sid = await session(`e55 docker-real ${Date.now()}`);
	// 1.11 tabs
	const t1 = (await api("POST", `/api/sessions/${sid}/tabs`, {})).body.tabId;
	const t2 = (await api("POST", `/api/sessions/${sid}/tabs`, {})).body.tabId;
	const ls1 = await sh(sid, "tmux ls -F '#S'");
	const d = await api("DELETE", `/api/sessions/${sid}/tabs/${t2}`);
	const ls2 = await sh(sid, "tmux ls -F '#S'");
	const list = await api("GET", `/api/sessions/${sid}/tabs`);
	check("1.11", "two tabs = two tmux sessions; closing one leaves the other (tmux ls and the API agree)", ls1.out.includes(t1) && ls1.out.includes(t2) && d.status < 300 && ls2.out.includes(t1) && !ls2.out.includes(t2) && JSON.stringify(list.body).includes(t1) && !JSON.stringify(list.body).includes(t2), { ls1: ls1.out, del: d.status, ls2: ls2.out });
	// 1.08 scrollback + search
	await sh(sid, `tmux send-keys -t ${t1} 'seq 1 1500; echo MARCA-E55-FIN' Enter`);
	await sleep(3000);
	const hist = await sh(sid, `tmux capture-pane -p -t ${t1} -S -1600 | grep -c .`);
	const s = await api("POST", `/api/sessions/${sid}/tabs/${t1}/search`, { action: "search", query: "1234" });
	await api("POST", `/api/sessions/${sid}/tabs/${t1}/search`, { action: "exit" });
	check("1.08", "1500 lines kept in the tab's history; searching it answers", Number(hist.out) >= 1500 && (s.status === 200 || s.status === 204), { lines: hist.out, search: [s.status, JSON.stringify(s.body).slice(0, 160)] });
	// 12.11 git, 12.12 hostile config
	const W = "/home/developer/workspace";
	const init = await sh(sid, `cd ${W} && git init -q -b main && printf 'hola\\n' > a.txt && git -c user.name=t -c user.email=t@t add a.txt && git -c user.name=t -c user.email=t@t commit -q -m e55-init && printf 'otra\\n' > a.txt && rm -f /tmp/e55-fsmonitor /tmp/e55-diffext /tmp/e55-textconv && git config core.fsmonitor 'touch /tmp/e55-fsmonitor; false' && git config diff.external 'touch /tmp/e55-diffext; true' && printf '*.txt diff=evil\\n' > .gitattributes && git config diff.evil.textconv 'touch /tmp/e55-textconv; cat' && echo ok`);
	const gs = await api("GET", `/api/sessions/${sid}/git/status`);
	const root = gs.body?.root ?? "";
	const gd = await api("GET", `/api/sessions/${sid}/git/diff?${q({ dir: root, path: "a.txt", area: "unstaged" })}`);
	const gl = await api("GET", `/api/sessions/${sid}/git/log?${q({ dir: root })}`);
	check("12.11", "git status / diff / log answer from inside the container", init.out === "ok" && gs.status === 200 && JSON.stringify(gs.body).includes("a.txt") && gd.status === 200 && JSON.stringify(gd.body).includes("otra") && gl.status === 200 && JSON.stringify(gl.body).includes("e55-init"), { init: init.out, status: gs.status, diff: gd.status, log: gl.status });
	const marks = await sh(sid, "ls /tmp/e55-fsmonitor /tmp/e55-diffext /tmp/e55-textconv 2>/dev/null; true");
	const control = await sh(sid, `cd ${W} && git status >/dev/null 2>&1; git diff >/dev/null 2>&1; ls /tmp/e55-* 2>/dev/null | wc -l`);
	check("12.12", "hostile core.fsmonitor / diff.external / textconv: the backend's git ran none (a plain git in the same repo does: control)", marks.out === "" && Number(control.out) > 0, { afterBackend: marks.out || "none", plainGitMarks: control.out });
	// 1.14 stop / start
	const st = await api("POST", `/api/sessions/${sid}/stop`);
	const stopped = (await api("GET", `/api/sessions/${sid}`)).body?.status;
	const go = await api("POST", `/api/sessions/${sid}/start`);
	await ready(sid);
	const back = await sh(sid, `test -f ${W}/a.txt && echo kept`);
	check("1.14", "stop → stopped; start → running, workspace kept, exec answers", st.status < 300 && stopped === "stopped" && go.status < 300 && back.out === "kept", { stop: [st.status, stopped], start: go.status, back: back.out });
	// 16.04 instructions on the agent's disk
	if (!RUNTIME) check("16.04", "instructions written to the agent's ~/.claude/CLAUDE.md", null, "AGENT_RUNTIME unset");
	else {
		const name = `e55dr${Date.now() % 100000}`;
		const asid = await session(`acp ${name}`, { acpAgent: { name, runtime: RUNTIME } });
		const cur = await api("GET", `/api/acp/agents/${name}/instructions`);
		const text = `# e55 ${Date.now()}\n`;
		const put = await api("PUT", `/api/acp/agents/${name}/instructions`, { content: text, baseHash: cur.body?.sha256 ?? null });
		const disk = await sh(asid, "cat ~/.claude/CLAUDE.md");
		const again = await api("GET", `/api/acp/agents/${name}/instructions`);
		check("16.04", "PUT instructions: on the agent's disk byte for byte, read back", put.status === 200 && disk.out === text.trim() && JSON.stringify(again.body).includes("e55"), { get: [cur.status, JSON.stringify(cur.body).slice(0, 100)], put: [put.status, JSON.stringify(put.body).slice(0, 100)], disk: disk.out });
		// 3.03 + re-creation. The test agent's answer ends with «sesión ACP: N mensajes»: N
		// counts the prompts of THAT ACP session, so N going on means the same session.
		const turn = async (body) => {
			const m = (await api("POST", "/api/acp/messages", { to: name, body, clientId: randomUUID() })).body;
			const fin = await waitFor(async () => { const x = (await api("GET", `/api/acp/messages/${m.id}`)).body; return ["done", "failed", "uncertain"].includes(x.state) ? x : null; }, 120_000);
			return { state: fin?.state, n: Number(fin?.result_text?.match(/sesión ACP: (\d+)/)?.[1] ?? NaN) };
		};
		const runners = async () => Number((await sh(asid, "pgrep -fc '^node .*st/runner[.]mjs' || true")).out);
		const c0 = (await api("GET", `/api/sessions/${asid}`)).body?.containerId;
		const a = await turn("uno"); const b2 = await turn("dos");
		await api("POST", `/api/sessions/${asid}/stop`);
		await api("POST", `/api/sessions/${asid}/start`); await ready(asid);
		const c = await turn("después de stop/start");
		check("3.03", "stop/start: the next message resumes the same ACP session (its prompt count goes on)", a.n >= 1 && b2.n === a.n + 1 && c.n === b2.n + 1, { counts: [a.n, b2.n, c.n] });
		const del = await api("DELETE", `/api/sessions/${asid}`);
		const go = await api("POST", `/api/sessions/${asid}/start`); await ready(asid);
		const c1 = (await api("GET", `/api/sessions/${asid}`)).body?.containerId;
		const d = await turn("después de recrear");
		const mount = await sh(asid, "test -f /opt/st-acp/st/runner.mjs && test ! -w /opt/st-acp/st/runner.mjs && echo ro-mount");
		const nr = await waitFor(async () => (await runners()) >= 1 || null, 60_000) ? await runners() : 0;
		check("re-create", "soft delete + start: new container, read-only runtime mount, ONE runner (1 slot), same ACP session resumed", del.status < 300 && go.status < 300 && c1 && c1 !== c0 && mount.out === "ro-mount" && nr === 1 && d.n === c.n + 1, { del: del.status, start: go.status, containers: [String(c0).slice(0, 12), String(c1).slice(0, 12)], mount: mount.out, runners: nr, counts: [c.n, d.n] });
	}
} catch (e) {
	check("-", "the run reached its end", false, String(e?.stack ?? e));
} finally {
	if (process.env.KEEP !== "1") for (const s of made) { const d = await api("DELETE", `/api/sessions/${s}?hard=true`); console.log(`cleanup ${s.slice(0, 8)} ${d.status}`); }
}
process.exit(fails ? 1 : 0);
