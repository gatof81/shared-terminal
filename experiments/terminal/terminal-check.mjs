#!/usr/bin/env node
// The terminal against a REAL backend and session container, no browser (block C of
// docs/REGRESSIONS.md › Conjunto esencial, #351; mass output 1.10, #354). Talks to the
// backend exactly as the web does — REST + the session WebSocket — and checks what tmux
// in the container says through the exec API (`tmux list-clients`, `display`), which
// reaches the same container with real Docker or with the local fake Docker.
//
//   ST=http://127.0.0.1:3101 LAB_LOGIN=1 [RESTART_CMD='…'] [DOCKER_CLI=1] node terminal-check.mjs
//
//   ST            backend base URL (a lab: it creates and hard-deletes one session);
//                 a non-loopback ST needs I_KNOW_THIS_IS_A_LAB=1
//   LAB_LOGIN=1   registers / logs in labowner (as acp-acceptance.mjs); or MINT_CMD prints a token
//   ORIGIN        sent on REST and WS (must be in CORS_ORIGINS if set); default none
//   RESTART_CMD   restarts the backend (1.13); unset ⇒ that check is SKIP
//   DOCKER_CLI=1  also checks with the docker CLI on this host (1.01 image pin, 1.03 container gone)
//   FAKE_DOCKER=1 the local fake Docker (experiments/5a-isolation/local): its exec resize is a
//                 no-op, so 1.07 is SKIP there
//   FLOOD         lines for 1.10 (default 10000000: `seq 1 1e7`, ~78 MB)
//   KEEP=1        keeps the session (no delete)
//
// One PASS/FAIL/SKIP line per check with its evidence; exit 1 if any FAIL.
import { execSync } from "node:child_process";

const ST = process.env.ST ?? "http://127.0.0.1:3101";
// It creates a session and hard-deletes it: a lab only. A non-loopback ST is refused
// unless the operator says, explicitly, that it is a lab (as docker-real.mjs, #1133).
if (
	!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ST).hostname) &&
	process.env.I_KNOW_THIS_IS_A_LAB !== "1"
) {
	console.error(
		`terminal-check: ST=${ST} is not loopback; set I_KNOW_THIS_IS_A_LAB=1 if it really is a lab`,
	);
	process.exit(2);
}
const ORIGIN = process.env.ORIGIN ?? "";
const FLOOD = Number(process.env.FLOOD ?? 10_000_000);
const nonce = Math.random().toString(36).slice(2, 8);
const t0 = Date.now();
let cookie = "";
let failures = 0;

const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;
function check(name, ok, evidence = "") {
	if (!ok) failures++;
	console.log(
		`${ok ? "PASS" : "FAIL"} [${at()}] ${name}${evidence ? ` — ${evidence}` : ""}`,
	);
	return ok;
}
const skip = (name, why) => console.log(`SKIP [${at()}] ${name} — ${why}`);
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

// ── REST ─────────────────────────────────────────────────────────────────────

async function auth() {
	if (process.env.MINT_CMD) {
		cookie = `st_token=${execSync(process.env.MINT_CMD, { encoding: "utf8" }).trim()}`;
		return;
	}
	const body = JSON.stringify({
		username: "labowner",
		password: "lab-password-1234",
	});
	for (const path of ["/api/auth/register", "/api/auth/login"]) {
		const r = await fetch(ST + path, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body,
		});
		const set = r.headers.get("set-cookie");
		if (set) {
			cookie = set.split(";")[0];
			return;
		}
	}
	throw new Error(
		"no lab login (LAB_LOGIN=1 needs a fresh lab or labowner's password)",
	);
}
async function api(method, path, body) {
	const res = await fetch(ST + path, {
		method,
		headers: {
			"content-type": "application/json",
			cookie,
			...(ORIGIN ? { origin: ORIGIN } : {}),
		},
		body: body === undefined ? undefined : JSON.stringify(body),
		signal: AbortSignal.timeout(30_000),
	});
	const text = await res.text();
	let json = null;
	try {
		json = text ? JSON.parse(text) : null;
	} catch {}
	return { status: res.status, body: json ?? text };
}
// A command in the session's container through the exec API (NDJSON): stdout and exit code.
async function inContainer(sid, cmd) {
	const res = await fetch(`${ST}/api/sessions/${sid}/exec`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			cookie,
			...(ORIGIN ? { origin: ORIGIN } : {}),
		},
		body: JSON.stringify({ cmd, maxDurationMs: 30_000 }),
		signal: AbortSignal.timeout(40_000),
	});
	if (!res.ok) return { code: -1, out: `${res.status} ${await res.text()}` };
	let out = "";
	let code = -1;
	for (const line of (await res.text()).split("\n")) {
		if (!line) continue;
		const e = JSON.parse(line);
		if (e.type === "output" && e.stream === "stdout") out += e.data;
		if (e.type === "exit") code = e.exitCode;
		if (e.type === "error") out += `[error ${e.code}] ${e.message}`;
	}
	return { code, out };
}
// tmux's own view of a tab: how many clients are attached (0 when the session has none).
async function tmuxClients(sid, tab) {
	const r = await inContainer(sid, [
		"tmux",
		"list-clients",
		"-t",
		tab,
		"-F",
		"#{client_pid}",
	]);
	return r.code === 0
		? r.out.split("\n").filter(Boolean).length
		: r.out.includes("no server") || r.out === ""
			? 0
			: -1;
}

// ── The session WebSocket, as the web uses it ────────────────────────────────

function attach(sid, tab, { cols = 100, rows = 30 } = {}) {
	const url = `${ST.replace(/^http/, "ws")}/ws/sessions/${sid}?tab=${tab}&cols=${cols}&rows=${rows}`;
	const ws = new WebSocket(url, {
		headers: { cookie, ...(ORIGIN ? { origin: ORIGIN } : {}) },
	});
	const c = {
		ws,
		frames: [],
		text: "",
		bytes: 0,
		errors: [],
		status: null,
		closed: false,
	};
	c.ready = new Promise((resolve) => {
		ws.onmessage = (ev) => {
			const m = JSON.parse(String(ev.data));
			if (m.type === "status") {
				c.status = m.status;
				if (m.status === "running") resolve(true);
			} else if (m.type === "output") {
				c.frames.push(m.data);
				c.text += m.data;
				c.bytes += m.data.length;
			} else if (m.type === "error") c.errors.push(m.message);
		};
		ws.onclose = () => {
			c.closed = true;
			resolve(false);
		};
		ws.onerror = () => {};
	});
	c.send = (data) => ws.send(JSON.stringify({ type: "input", data }));
	c.resize = (cols, rows) =>
		ws.send(JSON.stringify({ type: "resize", cols, rows }));
	c.close = () =>
		new Promise((r) => {
			if (c.closed) return r();
			ws.onclose = () => {
				c.closed = true;
				r();
			};
			ws.close();
		});
	c.until = (re, ms = 15_000) => waitFor(async () => re.test(c.text), ms, 50);
	// Ready to type: tmux's first redraw after the replay (a new client), or a quiet
	// second (a client joining a shared exec gets no redraw). Input sent before the
	// tmux client runs is #400 territory, checked on its own below.
	c.settled = async () => {
		await c.ready;
		await waitFor(async () => (c.frames.length > 1 ? true : null), 1_500, 50);
		return c;
	};
	return c;
}
// Terminal text without escape sequences (tmux redraws with them).
const plain = (s) =>
	// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping ESC sequences IS the point
	s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][0-9A-Za-z]|\x1b[=>]|\r/g, "");

// ── The run ──────────────────────────────────────────────────────────────────

let sid = null;
try {
	await auth();

	// 1.01 create: 201 at once, then running.
	const created0 = Date.now();
	const created = await api("POST", "/api/sessions", { name: `term-${nonce}` });
	sid = created.body?.sessionId ?? created.body?.id ?? null;
	check(
		"1.01 create answers 201 at once",
		created.status === 201 && !!sid && Date.now() - created0 < 5_000,
		`${created.status} in ${Date.now() - created0} ms`,
	);
	const ready = await waitFor(
		async () => {
			const s = await api("GET", `/api/sessions/${sid}`);
			return s.body?.status === "running" && s.body?.runtimeReady === true
				? s.body
				: null;
		},
		120_000,
		1_000,
	);
	check(
		"1.01 the session runs and its runtime is ready",
		!!ready,
		ready
			? `container ${String(ready.containerId).slice(0, 12)}`
			: "not running/ready in 120 s",
	);
	if (!ready) throw new Error("no session to test");
	if (process.env.DOCKER_CLI) {
		const name = `st-${sid.slice(0, 12)}`;
		const image = execSync(`docker inspect -f '{{.Image}}' ${name}`, {
			encoding: "utf8",
		}).trim();
		const tags = execSync(
			`docker image inspect -f '{{json .RepoTags}}' ${image}`,
			{ encoding: "utf8" },
		);
		check(
			"1.01 the container runs from a pinned image id",
			tags.includes(
				`shared-terminal-session-pin:${image.replace("sha256:", "")}`,
			),
			`${image.slice(0, 19)} ${tags.trim()}`,
		);
	} else skip("1.01 image pin (docker inspect)", "DOCKER_CLI unset");

	const tabRes = await api("POST", `/api/sessions/${sid}/tabs`, {
		label: "check",
	});
	const tab = tabRes.body?.tabId ?? tabRes.body?.id;
	check(
		"a tab is created",
		tabRes.status === 201 && !!tab,
		JSON.stringify(tabRes.body),
	);

	// 1.05 input and output.
	let a = attach(sid, tab);
	check(
		"1.05 the WebSocket attaches (status running)",
		await a.ready,
		a.errors.join("; "),
	);
	await a.settled();
	a.send(`echo $((6*7))-io-${nonce}\r`);
	check(
		"1.05 typed input reaches tmux and its output comes back",
		!!(await a.until(new RegExp(`42-io-${nonce}`))),
		plain(a.text).slice(-120).trim(),
	);

	// 1.12 two clients share one tmux client; dropping one keeps the other.
	const b = await attach(sid, tab).settled();
	a.send(`echo shared-$((1+1))-${nonce}\r`);
	const both =
		(await a.until(new RegExp(`shared-2-${nonce}`))) &&
		(await b.until(new RegExp(`shared-2-${nonce}`)));
	check("1.12 a second client sees the first one's output", !!both);
	const sharedClients = await tmuxClients(sid, tab);
	check(
		"1.12 both share ONE tmux client (one exec)",
		sharedClients === 1,
		`tmux list-clients: ${sharedClients}`,
	);
	await a.close();
	b.send(`echo alone-$((2+1))-${nonce}\r`);
	check(
		"1.12 closing one leaves the other working",
		!!(await b.until(new RegExp(`alone-3-${nonce}`))),
	);
	await b.close();
	const released = await waitFor(
		async () => ((await tmuxClients(sid, tab)) === 0 ? true : null),
		15_000,
		500,
	);
	check(
		"1.12 with no client left, no tmux client remains",
		!!released,
		`tmux list-clients: ${await tmuxClients(sid, tab)}`,
	);

	// Typing the instant the attach answers `running` (a person typing through a
	// reconnect, or xterm answering a query in the replay): the input is not lost and
	// the tmux client is still identified, so closing releases it (#400).
	for (let i = 0; i < 3; i++) {
		const q = attach(sid, tab);
		await q.ready;
		q.send(`echo $((70+${i}))-early-${nonce}\r`);
		const seen = await q.until(new RegExp(`${70 + i}-early-${nonce}`), 10_000);
		await q.close();
		const gone = await waitFor(
			async () => ((await tmuxClients(sid, tab)) === 0 ? true : null),
			10_000,
			500,
		);
		if (
			!check(
				`1.05 input sent at once on attach #${i + 1}: arrives, and closing leaves no tmux client`,
				!!seen && !!gone,
				`${seen ? "arrived" : "LOST"}; tmux list-clients after close: ${await tmuxClients(sid, tab)}`,
			)
		)
			break;
	}

	// 1.06 reconnect: the replay is the pane, then every live delta in order, none twice.
	a = await attach(sid, tab).settled();
	a.send(
		`clear; for i in $(seq 1 12); do printf 'R%02d-${nonce}\\n' $i; done\r`,
	);
	check(
		"1.06 (setup) the marker lines ran",
		!!(await a.until(new RegExp(`R12-${nonce}`))),
	);
	await a.close();
	a = await attach(sid, tab).settled();
	const replay = plain(a.frames[0] ?? "");
	const rs = [...replay.matchAll(new RegExp(`R(\\d\\d)-${nonce}`, "g"))].map(
		(m) => Number(m[1]),
	);
	check(
		"1.06 the replay brings the pane: R01..R12 once each, in order",
		rs.join(",") === Array.from({ length: 12 }, (_, i) => i + 1).join(","),
		`replay markers: ${rs.join(",") || "none"}`,
	);
	// A stream that runs ACROSS a reconnect: nothing lost, nothing twice, in order.
	a.send(`for i in $(seq 1 300); do echo S$i-${nonce}; sleep 0.02; done\r`);
	await sleep(1_500);
	await a.close();
	await sleep(1_000);
	a = attach(sid, tab);
	await a.ready;
	await a.until(new RegExp(`S300-${nonce}`), 30_000);
	const sRe = new RegExp(`S(\\d+)-${nonce}`, "g");
	const inReplay = [...plain(a.frames[0] ?? "").matchAll(sRe)].map((m) =>
		Number(m[1]),
	);
	const live = [...plain(a.frames.slice(1).join("")).matchAll(sRe)].map((m) =>
		Number(m[1]),
	);
	const top = Math.max(0, ...inReplay);
	// tmux repaints the whole screen when a client attaches and again when its size is
	// applied: those repaints rewrite the same cells (no line appears twice on screen),
	// so a line can come again inside one. What must hold: no later line is lost, and
	// lines first appear in the order they were printed.
	const firsts = [...new Set(live)].filter((n) => n > top);
	const expected = Array.from({ length: 300 - top }, (_, i) => top + 1 + i);
	check(
		"1.06 across a reconnect: replay, then every later line, none lost, in order",
		inReplay.length > 0 && firsts.join(",") === expected.join(","),
		`replay up to S${top}; later lines seen: ${firsts.length}/${expected.length}${firsts.length ? ` (${firsts[0]}…${firsts.at(-1)})` : ""}`,
	);

	// 1.07 resize reaches tmux.
	if (process.env.FAKE_DOCKER)
		skip(
			"1.07 resize reaches tmux",
			"the fake Docker's exec resize is a no-op",
		);
	else {
		a.resize(120, 40);
		// The window is the client minus tmux's status lines: the session image sets
		// `status on` (tmux.conf), so 40 rows give a 120x39 window. Read from tmux itself
		// (`status` is off, on or 2–5 lines), not assumed.
		const lines = (
			await inContainer(sid, ["tmux", "show-options", "-gv", "status"])
		).out.trim();
		const bar = lines === "off" ? 0 : lines === "on" ? 1 : Number(lines);
		const want = `120x${40 - bar}`;
		const size = await waitFor(
			async () => {
				const r = await inContainer(sid, [
					"tmux",
					"display",
					"-p",
					"-t",
					tab,
					"#{window_width}x#{window_height}",
				]);
				return r.out.trim() === want ? r.out.trim() : null;
			},
			10_000,
			500,
		);
		check(
			"1.07 a resize reaches tmux",
			!!size && Number.isInteger(bar),
			`${size ??
				(
					await inContainer(sid, [
						"tmux",
						"display",
						"-p",
						"-t",
						tab,
						"#{window_width}x#{window_height}",
					])
				).out.trim()} (want ${want}: 40 rows − status ${lines})`,
		);
	}

	// 1.10 mass output: the backend keeps answering, Ctrl-C cuts it, the shell is usable.
	const before = a.bytes;
	a.send(`seq 1 ${FLOOD}\r`);
	await sleep(1_000);
	const lat = [];
	for (let i = 0; i < 5; i++) {
		const s = Date.now();
		const r = await api("GET", "/api/auth/status");
		lat.push(r.status === 200 ? Date.now() - s : -1);
		await sleep(400);
	}
	check(
		"1.10 during the flood the backend answers (< 2 s each)",
		lat.every((l) => l >= 0 && l < 2_000),
		`GET /api/auth/status: ${lat.join(", ")} ms; ${((a.bytes - before) / 1e6).toFixed(1)} MB received so far`,
	);
	a.send("\x03");
	a.send(`echo after-$((3+4))-${nonce}\r`);
	const cut = await a.until(new RegExp(`after-7-${nonce}`), 30_000);
	check(
		"1.10 Ctrl-C cuts it and the shell answers again",
		!!cut,
		`${((a.bytes - before) / 1e6).toFixed(1)} MB in total`,
	);
	const finished = new RegExp(`\\b${FLOOD}\\b`).test(
		plain(a.text.slice(-2_000)),
	);
	check(
		"1.10 the flood did not run to its end (Ctrl-C, not completion)",
		!finished || FLOOD < 1_000_000,
		finished ? "the last number was printed" : "",
	);

	// 1.13 backend restart with the session alive.
	if (!process.env.RESTART_CMD)
		skip("1.13 backend restart", "RESTART_CMD unset");
	else {
		a.send(`echo before-restart-${nonce}\r`);
		await a.until(new RegExp(`before-restart-${nonce}`));
		execSync(process.env.RESTART_CMD, { stdio: "ignore" });
		const back = await waitFor(
			async () =>
				(await api("GET", "/api/auth/status")).status === 200 ? true : null,
			120_000,
			1_000,
		);
		check("1.13 the backend comes back", !!back);
		await waitFor(async () => (a.closed ? true : null), 10_000);
		const s = await api("GET", `/api/sessions/${sid}`);
		check(
			"1.13 the session is still running",
			s.body?.status === "running",
			`status ${s.body?.status}`,
		);
		a = await attach(sid, tab).settled();
		check(
			"1.13 a reconnect replays what was there",
			plain(a.frames[0] ?? "").includes(`before-restart-${nonce}`),
		);
		a.send(`echo after-restart-$((5+5))-${nonce}\r`);
		check(
			"1.13 and the terminal works",
			!!(await a.until(new RegExp(`after-restart-10-${nonce}`))),
		);
		const n = await waitFor(
			async () => ((await tmuxClients(sid, tab)) === 1 ? 1 : null),
			15_000,
			500,
		);
		check(
			"1.13 the dead backend's tmux client is gone (one client, this one)",
			n === 1,
			`tmux list-clients: ${await tmuxClients(sid, tab)}`,
		);
	}
	await a.close();
} catch (e) {
	check("the run reached its end", false, String(e?.stack ?? e));
} finally {
	if (sid && !process.env.KEEP) {
		const d = await api("DELETE", `/api/sessions/${sid}?hard=true`);
		check(
			"delete (hard) answers",
			d.status === 200 || d.status === 204,
			String(d.status),
		);
		const gone = await api("GET", `/api/sessions/${sid}`);
		check("the session is gone", gone.status === 404, String(gone.status));
		if (process.env.DOCKER_CLI) {
			let left = "";
			try {
				left = execSync(`docker ps -aq --filter name=st-${sid.slice(0, 12)}`, {
					encoding: "utf8",
				}).trim();
			} catch {}
			check("its container is gone", left === "", left);
		}
	}
	console.log(`${failures ? "FAIL" : "PASS"} — ${failures} failed, ${at()}`);
	process.exit(failures ? 1 : 0);
}
