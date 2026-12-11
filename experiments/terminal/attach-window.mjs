#!/usr/bin/env node
// #400, the decisive experiment (lab only): does input typed the instant an attach answers
// `running` get lost, or echo ahead of the wrapper's sentinel, when the window between
// `running` and the sentinel is WIDE? terminal-check 1.05 never hit it with real Docker
// (E55-T1), so this one opens the window on purpose, without touching production code:
//
//   The attach runs `bash -c <TMUX_ATTACH_SCRIPT> st-attach <tab>`, and a non-interactive
//   bash sources $BASH_ENV before its script. The lab session is created with
//   config.envVars BASH_ENV=/tmp/st-lab-attach-delay.sh, a file that sleeps DELAY s only
//   when $0 is st-attach (every other `bash -c` of the backend passes straight through).
//   The pty is in canonical mode with echo meanwhile, as in the real window.
//
// Per attempt (a new tmux client each: the previous one is closed first), input is sent on
// `running` and three things are read:
//   leak    the sentinel line (__ST_TMUX_CLIENT__ <pid>) reached the terminal: the echo came
//           first, withoutSentinel diverged, the pid is unknown
//   arrived the command ran (its computed output came back), i.e. not lost
//   orphan  a tmux client still attached 10 s after closing (pid unknown ⇒ not released)
// Then the same attempts with the file removed (control: the window as it is).
//
//   ST=http://127.0.0.1:3101 LAB_LOGIN=1 [DELAY=2] [TRIES=5] node attach-window.mjs
//
// DELAY must stay under #1122's 3 s release (held input is written anyway after 3 s with no
// byte), or the fixed backend would release it into the window too. Exit 0 always: the
// result is the table, read against the backend under test (with or without #1122).
import { execSync } from "node:child_process";

const ST = process.env.ST ?? "http://127.0.0.1:3101";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ST).hostname) && process.env.I_KNOW_THIS_IS_A_LAB !== "1") {
	console.error(`attach-window: ST=${ST} is not loopback; set I_KNOW_THIS_IS_A_LAB=1 if it really is a lab`);
	process.exit(2);
}
const ORIGIN = process.env.ORIGIN ?? "";
const DELAY = Number(process.env.DELAY ?? 2);
const TRIES = Number(process.env.TRIES ?? 5);
const FILE = "/tmp/st-lab-attach-delay.sh";
const SENTINEL = "__ST_TMUX_CLIENT__";
const nonce = Math.random().toString(36).slice(2, 8);
let cookie = "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms, every = 250) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v) return v;
		if (Date.now() > end) return null;
		await sleep(every);
	}
}
async function auth() {
	if (process.env.MINT_CMD) {
		cookie = `st_token=${execSync(process.env.MINT_CMD, { encoding: "utf8" }).trim()}`;
		return;
	}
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
const headers = () => ({ "content-type": "application/json", cookie, ...(ORIGIN ? { origin: ORIGIN } : {}) });
async function api(method, path, body) {
	const res = await fetch(ST + path, { method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body) });
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
async function inContainer(sid, cmd) {
	const res = await fetch(`${ST}/api/sessions/${sid}/exec`, { method: "POST", headers: headers(), body: JSON.stringify({ cmd }) });
	let out = "";
	let code = -1;
	for (const line of (await res.text()).split("\n")) {
		if (!line) continue;
		const e = JSON.parse(line);
		if (e.type === "output" && e.stream === "stdout") out += e.data;
		if (e.type === "exit") code = e.exitCode;
	}
	return { code, out: out.trim() };
}
async function tmuxClients(sid, tab) {
	const r = await inContainer(sid, ["tmux", "list-clients", "-t", tab, "-F", "#{client_pid}"]);
	return r.code === 0 ? r.out.split("\n").filter(Boolean).length : 0;
}
/** Attach, send `input` the moment `running` arrives, collect the output for `ms`. */
function attachAndType(sid, tab, input, ms) {
	return new Promise((resolve) => {
		const ws = new WebSocket(`${ST.replace(/^http/, "ws")}/ws/sessions/${sid}?tab=${tab}&cols=100&rows=30`, { headers: headers() });
		let text = "";
		let sentAt = 0;
		ws.onmessage = (ev) => {
			const m = JSON.parse(String(ev.data));
			if (m.type === "status" && m.status === "running" && !sentAt) {
				ws.send(JSON.stringify({ type: "input", data: input }));
				sentAt = Date.now();
				setTimeout(() => {
					ws.onclose = () => resolve(text);
					ws.close();
				}, ms);
			} else if (m.type === "output") text += m.data;
		};
		ws.onerror = () => {};
		ws.onclose = () => resolve(text);
	});
}

async function round(sid, tab, label) {
	const rows = [];
	for (let i = 0; i < TRIES; i++) {
		const n = 70 + i;
		const text = await attachAndType(sid, tab, `echo $((${n}+0))-${label}-${nonce}\r`, (DELAY + 4) * 1000);
		const orphan = !(await waitFor(async () => ((await tmuxClients(sid, tab)) === 0 ? true : null), 10_000, 500));
		const row = { leak: text.includes(SENTINEL), arrived: text.includes(`${n}-${label}-${nonce}`), orphan };
		rows.push(row);
		console.log(`${label} #${i + 1}: leak ${row.leak ? "YES" : "no"} · arrived ${row.arrived ? "yes" : "LOST"} · orphan client ${row.orphan ? "YES" : "no"}`);
		// An orphan pins the next attempt's count: release it as the next attach's sweep would.
		if (orphan) await inContainer(sid, ["sh", "-c", `tmux list-clients -t ${tab} -F '#{client_tty}' | xargs -r -n1 tmux detach-client -t`]);
	}
	const count = (k, v = true) => rows.filter((r) => r[k] === v).length;
	console.log(`${label}: leak ${count("leak")}/${TRIES} · lost ${count("arrived", false)}/${TRIES} · orphan ${count("orphan")}/${TRIES}`);
	return rows;
}

let sid = null;
try {
	await auth();
	const created = await api("POST", "/api/sessions", {
		name: `window-${nonce}`,
		config: { envVars: [{ name: "BASH_ENV", type: "plain", value: FILE }] },
	});
	sid = created.body?.sessionId ?? null;
	if (created.status !== 201 || !sid) throw new Error(`create: ${created.status} ${JSON.stringify(created.body)}`);
	const ready = await waitFor(async () => {
		const s = await api("GET", `/api/sessions/${sid}`);
		return s.body?.status === "running" && s.body?.runtimeReady === true ? true : null;
	}, 120_000, 1_000);
	if (!ready) throw new Error("session not running/ready in 120 s");
	const w = await inContainer(sid, ["sh", "-c", `printf '[ "$0" = st-attach ] && sleep ${DELAY}\\n' > ${FILE}; chmod 644 ${FILE}`]);
	// The window is really open: a `bash -c` named st-attach now takes DELAY s, another does not.
	const timed = async (name) => {
		const t = Date.now();
		await inContainer(sid, ["bash", "-c", "true", name]);
		return (Date.now() - t) / 1000;
	};
	const [slow, fast] = [await timed("st-attach"), await timed("other")];
	console.log(`setup: delay file ${w.code === 0 ? "written" : `NOT written (${w.out})`} · bash -c as st-attach ${slow.toFixed(1)} s · as other ${fast.toFixed(1)} s`);
	if (slow < DELAY) throw new Error(`the delay is not in effect (BASH_ENV not in the exec's environment?): ${slow} s`);
	const tab = (await api("POST", `/api/sessions/${sid}/tabs`, { label: "window" })).body?.tabId;
	if (!tab) throw new Error("no tab");
	await round(sid, tab, `window-${DELAY}s`);
	await inContainer(sid, ["rm", "-f", FILE]);
	await round(sid, tab, "control");
} catch (e) {
	console.log(`ERROR ${e?.stack ?? e}`);
	process.exitCode = 1;
} finally {
	if (sid && !process.env.KEEP) console.log(`delete: ${(await api("DELETE", `/api/sessions/${sid}?hard=true`)).status}`);
}
