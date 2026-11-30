#!/usr/bin/env node
// T2 of Etapa 4C (issue #865): what needs Docker. Run through `lab.sh t2 <section>…`.
//   guards   boot and its guards, with the repo's own docker-compose.yml; db:init; SIGTERM;
//            process.abort() as PID 1 (an endless statement: the real path) and Docker's restart
//   restart  backend restarted (SIGTERM, SIGKILL, process.abort) with waiting runners and 8
//            running messages while a client keeps posting: nothing lost, doubled or `uncertain`
//   logs     message ids given again (a restore), a log with no date, a log cut short
//   backup   with 8 running: backup, publication to a local directory, restore into a new
//            destination and over an existing one, every refusal, the two windows of the lock
//   dr       needs `backup`: the restored database AND workspaces run on their own: agents resume
//   import   the lab's D1 → SQLite, timed, and what a boot writes (D1_ENV_FILE, the D1 lab paused)
// One PASS/FAIL line per check; the last line is ALL PASS or N FAILED, exit 0 / 1.
import { spawnSync, execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";

const env = process.env;
const { HERE, SRC, LAB, NAME, IMG, NET, WS, DB, ENV_FILE } = env;
for (const k of ["HERE", "SRC", "LAB", "NAME", "IMG", "NET", "WS", "DB", "ENV_FILE"])
	if (!env[k]) {
		console.error("run it through lab.sh");
		process.exit(2);
	}
const PORT = Number(env.PORT);
const ST = `http://127.0.0.1:${PORT}`;
const I_PORT = Number(env.I_PORT ?? PORT + 13);
const B_PORT = Number(env.B_PORT ?? PORT + 10);
const OUT = `${LAB}/out`;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const t0 = Date.now();
let failures = 0;
const log = (s) => console.log(`   ${s}`);
function check(name, ok, evidence = "") {
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} [${((Date.now() - t0) / 1000).toFixed(0)}s] ${name}${evidence ? ` — ${evidence}` : ""}`);
	return !!ok;
}
class Abort extends Error {}
const need = (name, ok, evidence) => {
	if (!check(name, ok, evidence)) throw new Abort(`cannot go on without: ${name}`);
};

// ── Docker ───────────────────────────────────────────────────────────────

/** Never throws: {code, out} with stdout and stderr together. */
function docker(args, opts = {}) {
	const r = spawnSync("docker", args, { encoding: "utf8", maxBuffer: 64 << 20, timeout: opts.timeout ?? 300_000, input: opts.input, env: opts.env });
	return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim(), stdout: (r.stdout ?? "").trim() };
}
/** The same without blocking this process (its sockets and posts go on). */
const dockerAsync = (args, e) => new Promise((yes) => execFile("docker", args, { env: e, encoding: "utf8", maxBuffer: 64 << 20, timeout: 600_000 }, (err, so, se) => yes({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, out: `${so}${se}`.trim() })));
const tail = (s, n = 2) => s.split("\n").filter((l) => l.trim()).slice(-n).join(" | ").slice(0, 400);
const inspect = (name, f) => docker(["inspect", "-f", f, name]).stdout;
const logs = (name) => docker(["logs", name]).out;
const rm = (name) => docker(["rm", "-f", name]);
/** A command in a throwaway container of the backend image, as root, with $LAB (same path inside). */
const once = (cmd, { e = {}, v = [], timeout } = {}) => docker(["run", "--rm", "--label", "acp-lab=1", "-v", `${LAB}:${LAB}`, "-v", `${HERE}:${HERE}:ro`, ...v.flatMap((x) => ["-v", x]), ...Object.entries({ NODE_ENV: "production", ...e }).flatMap(([k, x]) => ["-e", `${k}=${x}`]), IMG, ...cmd], { timeout });
const sh = (script, o) => once(["sh", "-c", script], o);
const NODE = ["node", "--disable-warning=ExperimentalWarning"];
/** Every file of a directory (root may own it). */
const ls = (dir) => sh(`ls -A ${dir} | sort | tr '\\n' ' '`).out.trim();
const sha = (f) => sh(`sha256sum ${f} | cut -d' ' -f1`).out.trim();
const dbdiff = (a, b) => once([...NODE, `${HERE}/dbdiff.cjs`, a, b]);

/** A backend of IMG with its own database and workspaces (both at the same path inside). */
function backend(name, { db, ws, port, net, alias, probe = false, preload = [], e = {}, restart = "no" }) {
	rm(name);
	const r = docker([
		"run", "-d", "--name", name, "--label", "acp-lab=1", "--network", net, ...(alias ? ["--network-alias", alias] : []), "--restart", restart, "--ulimit", "core=0",
		"-p", `127.0.0.1:${port}:3001`, "--env-file", ENV_FILE, "-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", `${ws}:${ws}`, "-v", `${db}:${db}`, "-v", `${HERE}:${HERE}:ro`,
		...(probe ? ["-v", `${OUT}:${OUT}`] : []),
		...Object.entries({ PORT: 3001, NODE_ENV: "production", CORS_ORIGINS: "http://localhost:5174", TRUST_PROXY: 0, DB_PATH: `${db}/db.sqlite`, WORKSPACE_ROOT: ws, SESSIONS_NETWORK: net, SESSION_IMAGE: "shared-terminal-session", SESSION_IMAGE_PINS: "off", ACP_TEST_RUNTIME: 1, ACP_DEFAULT_RUNTIME: "st-test-agent", ACP_MAX_RUNNING: 8, ...e }).flatMap(([k, v]) => ["-e", `${k}=${v}`]),
		IMG, ...NODE, ...preload.flatMap((p) => ["--require", `${HERE}/${p}`]), "dist/index.js",
	]);
	if (r.code !== 0) throw new Abort(`docker run ${name}: ${tail(r.out)}`);
}
async function until(fn, ms = 60_000, every = 250) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
/** One request on a connection of its own. Not fetch: its pool would reuse a connection the server
 *  closed (5 s idle) while a `docker` call blocked this process, and that is not the backend failing. */
function http(method, url, headers, body, ms) {
	return new Promise((yes, no) => {
		const q = httpRequest(url, { method, headers, agent: false, signal: AbortSignal.timeout(ms) }, (r) => {
			let text = "";
			r.setEncoding("utf8");
			r.on("data", (d) => {
				text += d;
			});
			r.on("end", () => yes({ status: r.statusCode, ok: r.statusCode < 300, text, cookies: r.headers["set-cookie"] ?? [] }));
			r.on("error", no);
		});
		q.on("error", no);
		q.end(body);
	});
}
const answers = (base) => http("GET", `${base}/api/auth/status`, {}, undefined, 3000).then((r) => r.ok, () => false);
const up = (base, ms = 90_000) => until(() => answers(base), ms);

// ── API ──────────────────────────────────────────────────────────────────

function client(base) {
	let cookie = "";
	const call = async (method, path, body) => {
		if (!cookie)
			for (const p of ["/api/auth/login", "/api/auth/register"]) {
				const r = await http("POST", base + p, { "content-type": "application/json" }, JSON.stringify({ username: "labowner", password: "lab-password-1234" }), 60_000);
				if (r.ok && r.cookies[0]) {
					cookie = r.cookies[0].split(";")[0];
					break;
				}
				if (r.status === 429) throw new Error("login: 429");
			}
		const r = await http(method, base + path, { "content-type": "application/json", cookie }, body === undefined ? undefined : JSON.stringify(body), 60_000);
		const text = r.text;
		let json = null;
		try {
			json = text ? JSON.parse(text) : null;
		} catch {}
		return { status: r.status, body: json ?? text };
	};
	return call;
}
const api = client(ST);
const state = () => JSON.parse(readFileSync(env.STATE ?? `${LAB}/state.json`, "utf8"));
const contexts = (S) => S.agents.flatMap((a) => [null, ...S.works[a]].map((w) => ({ a, w })));
const payload = (S, { a, w }, body, clientId = randomUUID()) => ({ to: a, body, conversationId: S.convLive, clientId, ...(w ? { work: w } : {}) });
async function post(call, S, ctx, body) {
	const r = await call("POST", "/api/acp/messages", payload(S, ctx, body));
	if (r.status !== 201) throw new Error(`send: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
	return r.body.id;
}
const row = async (call, id) => (await call("GET", `/api/acp/messages/${id}`)).body;
const FINAL = ["done", "failed", "uncertain"];
async function settled(call, ids, ms) {
	let left = [...ids];
	await until(async () => {
		const still = [];
		for (const id of left) {
			const m = await row(call, id).catch(() => null);
			if (!FINAL.includes(m?.state)) still.push(id);
		}
		left = still;
		return left.length === 0;
	}, ms, 1000);
	return Promise.all(ids.map((id) => row(call, id)));
}
const running = (call, ids, ms = 60_000) =>
	until(async () => {
		for (const id of ids) if ((await row(call, id).catch(() => null))?.state !== "running") return false;
		return true;
	}, ms, 300);
const interrupted = async (call) => (await call("GET", "/api/acp/inbox")).body.action.interrupted.length;
async function execIn(base, call, sid, script) {
	const r = await call("POST", `/api/sessions/${sid}/exec`, { cmd: ["sh", "-c", script] });
	return String(typeof r.body === "string" ? r.body : JSON.stringify(r.body))
		.split("\n")
		.map((l) => {
			try {
				return JSON.parse(l);
			} catch {
				return {};
			}
		})
		.filter((e) => e.type === "output")
		.map((e) => e.data ?? e.chunk ?? "")
		.join("");
}
/** message id → how many times a runner sent it to its agent (the runner's own logs). */
async function prompts(call, S, base = ST) {
	const n = new Map();
	for (const a of S.agents) {
		const out = await execIn(base, call, S.sessions[a], 'cd /home/developer/workspace/.st/acp && grep -rhoE "\\"prompt\\":[0-9]+" . | sort | uniq -c');
		for (const m of out.matchAll(/(\d+) "prompt":(\d+)/g)) n.set(Number(m[2]), (n.get(Number(m[2])) ?? 0) + Number(m[1]));
	}
	return n;
}
/** Every body of the live topic that carries `tag`: how many rows each marker has. */
async function markers(call, S, tag) {
	const n = new Map();
	let before = "";
	for (;;) {
		const page = (await call("GET", `/api/acp/conversations/${S.convLive}/feed${before}`)).body.messages;
		for (const m of page) {
			const k = new RegExp(`${tag}-\\d+`).exec(m.body ?? "")?.[0];
			if (k && m.kind === "request" && m.from_id === "owner") n.set(k, (n.get(k) ?? 0) + 1);
		}
		if (page.length < 100) return n;
		before = `?before=${page[0].id}`;
	}
}
async function verdict(what, call, S, ids, base = ST, ms = 240_000) {
	const rows = await settled(call, ids, ms);
	const states = {};
	for (const r of rows) states[r.state] = (states[r.state] ?? 0) + 1;
	check(`${what}: every message done, with its answer`, rows.every((r) => r.state === "done" && r.result_text), JSON.stringify(states));
	const p = await prompts(call, S, base);
	const wrong = ids.filter((id) => p.get(id) !== 1);
	check(`${what}: each one was given to its agent exactly once`, wrong.length === 0, wrong.length ? wrong.slice(0, 5).map((id) => `#${id}×${p.get(id) ?? 0}`).join(" ") : `${ids.length} messages`);
	const att = {};
	for (const r of rows) att[r.attempts] = (att[r.attempts] ?? 0) + 1;
	log(`attempts: ${JSON.stringify(att)}`);
	return rows;
}

// ── Compose (the repo's own file; project of this lab) ───────────────────

const COMPOSE_NET = `${NAME}-compose-net`;
const CWS = "/var/shared-terminal/workspaces"; // compose's own path inside
function composeArgs(args, { db, ws }) {
	const file = `${OUT}/compose.env`;
	writeFileSync(
		file,
		[...readFileSync(ENV_FILE, "utf8").trim().split("\n"), ...(db ? [`DB_DIR=${db}`] : []), `WORKSPACE_ROOT=${ws}`, `PORT=127.0.0.1:${PORT + 20}`, `SESSIONS_NETWORK=${COMPOSE_NET}`, "SESSION_IMAGE_PINS=off", "CORS_ORIGINS=http://localhost:5174", "CLOUDFLARE_ACCOUNT_ID=", "CLOUDFLARE_API_TOKEN=", "D1_DATABASE_ID="].join("\n") + "\n",
		{ mode: 0o600 },
	);
	// Only this file decides: a DB_DIR of the caller's shell would win over it.
	const clean = Object.fromEntries(["PATH", "HOME", "DOCKER_HOST", "XDG_RUNTIME_DIR", "DOCKER_CONFIG", "DOCKER_CONTEXT", "FAKE_ROOT"].filter((k) => env[k]).map((k) => [k, env[k]]));
	return { args: ["compose", "-p", `${NAME}-compose`, "--project-directory", SRC, "--env-file", file, "-f", `${SRC}/docker-compose.yml`, ...args], env: clean };
}
function compose(args, { db, ws, opts = {} }) {
	const c = composeArgs(args, { db, ws });
	return docker(c.args, { ...opts, env: c.env });
}
const composeRun = (where, cmd) => compose(["run", "--rm", "--no-deps", "-T", "app", ...cmd], { ...where });
const composeRunAsync = (where, cmd) => {
	const c = composeArgs(["run", "--rm", "--no-deps", "-T", "app", ...cmd], where);
	return dockerAsync(c.args, c.env);
};
function composeReady() {
	if (docker(["network", "inspect", COMPOSE_NET]).code !== 0) docker(["network", "create", "--label", "acp-lab=1", COMPOSE_NET]);
	mkdirSync(`${LAB}/c/ws`, { recursive: true });
	return compose(["build", "-q", "app"], { db: `${LAB}/c/db`, ws: `${LAB}/c/ws`, opts: { timeout: 900_000 } });
}
const line = (out, re) => out.split("\n").find((l) => re.test(l))?.slice(0, 260) ?? "";

// ── guards ───────────────────────────────────────────────────────────────

async function guards() {
	log(once(["node", "-p", "`Node ${process.version}, SQLite ${process.versions.sqlite}`"]).out);
	sh(`rm -rf ${LAB}/c`);
	const built = composeReady();
	need("compose builds the image", built.code === 0, tail(built.out));
	const ws = `${LAB}/c/ws`;

	let r = compose(["up", "-d", "--no-deps", "app"], { ws });
	check("DB_DIR unset: compose refuses and says so", r.code !== 0 && /DB_DIR must be set/.test(r.out), tail(r.out, 1));

	const missing = `${LAB}/c/missing`;
	r = compose(["up", "-d", "--no-deps", "app"], { db: missing, ws });
	check("DB_DIR that does not exist: compose fails", r.code !== 0, tail(r.out, 1));
	check("…and did not create it", !existsSync(missing));
	compose(["rm", "-sf", "app"], { db: missing, ws });

	const empty = `${LAB}/c/empty`;
	mkdirSync(empty);
	r = composeRun({ db: empty, ws }, []);
	check("empty directory: the backend refuses to start", r.code === 1 && /cannot open .*db\.sqlite/.test(r.out), `exit ${r.code}: ${line(r.out, /failed to start/)}`);
	check("…and created nothing", ls(empty) === "", `[${ls(empty)}]`);

	const zero = `${LAB}/c/zero`;
	mkdirSync(zero);
	writeFileSync(`${zero}/db.sqlite`, "");
	r = composeRun({ db: zero, ws }, []);
	check("empty file: the backend refuses to start", r.code === 1 && /not an initialised database/.test(r.out), `exit ${r.code}: ${line(r.out, /failed to start/)}`);
	check("…and left no other file", ls(zero) === "db.sqlite", `[${ls(zero)}]`);
	log(`size of the empty file afterwards: ${sh(`stat -c %s ${zero}/db.sqlite`).out} bytes`);

	const db = `${LAB}/c/db`;
	mkdirSync(db);
	r = composeRun({ db, ws }, ["npm", "run", "-s", "db:init"]);
	check("db:init creates the database", r.code === 0, tail(r.out, 1));
	check("…as a single file", ls(db) === "db.sqlite", `[${ls(db)}]`);
	const h = sha(`${db}/db.sqlite`);
	r = composeRun({ db, ws }, ["npm", "run", "-s", "db:init"]);
	check("db:init a second time is refused", r.code !== 0 && /already exists/.test(r.out), tail(r.out, 1));
	check("…and the file did not change", sha(`${db}/db.sqlite`) === h && ls(db) === "db.sqlite");

	// Normal boot and stop, as `docker compose` does them.
	r = compose(["up", "-d", "--no-deps", "app"], { db, ws });
	need("normal boot: compose up", r.code === 0, tail(r.out, 1));
	const c = compose(["ps", "-aq", "app"], { db, ws }).stdout.split("\n")[0];
	const ok = await up(`http://127.0.0.1:${PORT + 20}`);
	const lg = logs(c);
	check("normal boot answers", ok, `${line(lg, /open \(SQLite/).replace(/.*\[db\]/, "[db]")} ${line(lg, /migrations complete/).replace(/.*\[db\]/, "[db]")}`);
	check("normal boot: schema up to date, nothing applied", /schema up to date/.test(lg));
	check("compose's own healthcheck turns healthy", (await until(() => inspect(c, "{{.State.Health.Status}}") === "healthy", 90_000, 1000)) === true);
	const t = Date.now();
	compose(["stop", "-t", "30", "app"], { db, ws });
	check("SIGTERM: exit 0", inspect(c, "{{.State.ExitCode}}") === "0", `exit ${inspect(c, "{{.State.ExitCode}}")} in ${Date.now() - t} ms${/watchdog fired/.test(logs(c)) ? ", WATCHDOG" : ""}`);
	check("SIGTERM leaves one file", ls(db) === "db.sqlite", `[${ls(db)}]`);
	compose(["rm", "-sf", "app"], { db, ws });

	// process.abort() as PID 1, by its real path.
	const name = `${NAME}-stall`;
	const since = Math.floor(Date.now() / 1000) - 1;
	backend(name, { db, ws, port: PORT + 21, net: COMPOSE_NET, preload: ["stall.cjs"], restart: "unless-stopped" });
	need("abort: a backend is up", await up(`http://127.0.0.1:${PORT + 21}`));
	check("abort: the backend is PID 1", docker(["exec", name, "sh", "-c", "tr '\\0' ' ' < /proc/1/cmdline"]).out.includes("dist/index.js"));
	// From inside: Docker takes `docker kill` (any signal) as a manual stop and does not restart.
	docker(["exec", name, "sh", "-c", "kill -USR2 1"]);
	const t1 = Date.now();
	const restarted = await until(() => Number(inspect(name, "{{.RestartCount}}")) >= 1, 90_000, 500);
	check("abort: the process ended by itself and Docker restarted it", restarted, `${((Date.now() - t1) / 1000).toFixed(1)} s after the statement; RestartCount ${inspect(name, "{{.RestartCount}}")}`);
	const ev = docker(["events", "--since", String(since), "--until", String(Math.floor(Date.now() / 1000) + 1), "--filter", `container=${name}`, "--filter", "event=die", "--format", "{{.Actor.Attributes.exitCode}}"]).stdout;
	// The kernel drops the SIGABRT a PID 1 sends itself; abort() then ends on a fault (SIGSEGV).
	check("abort: it died by a signal (134 or 139), not by exit()", ["134", "139"].includes(ev.split("\n")[0]), `exit codes of its deaths: ${ev.replace(/\n/g, " ")}`);
	const slg = logs(name);
	check("abort: the log says why", /no answer in 30000 ms/.test(slg) && /unknown outcome/.test(slg), line(slg, /no answer in/).replace(/.*\[db\]/, "[db]"));
	check("abort: the restarted backend answers", await up(`http://127.0.0.1:${PORT + 21}`));
	check("abort: no core file", docker(["exec", name, "sh", "-c", "ls / /app | grep -c '^core' || true"]).out.trim() === "0");
	docker(["stop", "-t", "30", name]);
	check("abort: a later SIGTERM still leaves one file", ls(db) === "db.sqlite", `[${ls(db)}]`);
	rm(name);
}

// ── restart ──────────────────────────────────────────────────────────────

async function restart() {
	const S = state();
	const C = `${NAME}-backend`;
	need("the lab's backend is up", await up(ST, 5000));
	need("the lab's backend holds the preload (lab.sh up)", /stall\.cjs/.test(inspect(C, "{{json .Config.Cmd}}")));
	const inbox0 = await interrupted(api);
	const ctx = contexts(S);

	// SIGTERM with the runners waiting, as in any deploy: the orderly end, not the watchdog's.
	await sleep(35_000);
	const t0 = Date.now();
	docker(["stop", "-t", "30", C]);
	const lg = logs(C).split("\n").slice(-12).join("\n");
	check("SIGTERM with runners waiting: exit 0, without the shutdown watchdog", inspect(C, "{{.State.ExitCode}}") === "0" && !/watchdog fired/.test(lg), `exit ${inspect(C, "{{.State.ExitCode}}")} in ${((Date.now() - t0) / 1000).toFixed(1)} s${/watchdog fired/.test(lg) ? ", watchdog fired" : ""}`);
	check("SIGTERM with runners waiting: one file left", ls(DB) === "db.sqlite", `[${ls(DB)}]`);
	docker(["start", C]);
	need("the backend answers again", await up(ST));

	// Runners waiting (a long-poll claim open), nothing running.
	for (const [i, how] of [["SIGTERM", ["restart", "-t", "30", C]], ["SIGKILL", ["restart", "-t", "0", C]]].entries()) {
		await sleep(5000);
		docker(how[1]);
		need(`idle + ${how[0]}: the backend answers again`, await up(ST));
		const ids = [];
		for (const x of ctx) ids.push(await post(api, S, x, `hola idle${i}`));
		await verdict(`idle + ${how[0]}`, api, S, ids);
	}

	const rounds = [
		["SIGTERM", () => dockerAsync(["restart", "-t", "30", C])],
		["SIGKILL", async () => (await dockerAsync(["kill", C]), await dockerAsync(["start", C]))],
		[
			"process.abort (endless statement)",
			async () => {
				await dockerAsync(["exec", C, "sh", "-c", "kill -USR2 1"]);
				await until(() => inspect(C, "{{.State.Running}}") === "false", 90_000, 500);
				log(`the process ended with exit ${inspect(C, "{{.State.ExitCode}}")}`);
				await dockerAsync(["start", C]);
			},
		],
	];
	for (const [k, [what, kill]] of rounds.entries()) {
		const tag = `r${k}x${Date.now() % 100000}`;
		const busy = [];
		for (const x of ctx) busy.push(await post(api, S, x, `esperá 25`));
		need(`${what}: 8 messages running`, await running(api, busy));
		// A client that keeps posting through it and retries the SAME clientId until it is told 201.
		const posted = [];
		let stop = false;
		let retries = 0;
		const poster = (async () => {
			for (let i = 0; !stop && i < 60; i++) {
				const p = payload(S, ctx[i % ctx.length], `hola ${tag}-${i}`);
				for (;;) {
					const r = await api("POST", "/api/acp/messages", p).catch(() => null);
					if (r?.status === 201) {
						posted.push(r.body.id);
						break;
					}
					if (r && r.status < 500 && r.status !== 429) throw new Error(`post: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
					retries++;
					await sleep(400);
				}
				await sleep(500);
			}
			return posted.length;
		})();
		poster.catch(() => {});
		await sleep(5000);
		const t = Date.now();
		await kill();
		need(`${what}: the backend answers again`, await up(ST), `${((Date.now() - t) / 1000).toFixed(1)} s`);
		await sleep(8000);
		stop = true;
		const n = await poster;
		check(`${what}: every post was accepted`, n > 0, `${n} posts, ${retries} retries`);
		await verdict(what, api, S, [...busy, ...posted], ST, 360_000);
		const mk = await markers(api, S, tag);
		check(`${what}: one row per post (no duplicate, none lost)`, mk.size === n && [...mk.values()].every((x) => x === 1), `${mk.size} markers, rows ${[...new Set(mk.values())].join(",")}`);
	}
	check("no interrupted run appeared", (await interrupted(api)) === inbox0, `${inbox0} before (seeded), ${await interrupted(api)} after`);
	const ag = (await api("GET", "/api/acp/agents")).body;
	log(`agents: ${ag.map((a) => `@${a.name} seen ${a.runnerSeenAt}`).join(", ")}`);
	const bad = logs(C).split("\n").filter((l) => /"level":(50|60)/.test(l));
	log(`error lines in the backend's log: ${bad.length}`);
	for (const l of [...new Set(bad.map((x) => /"msg":"([^"]{0,180})/.exec(x)?.[1] ?? x.slice(0, 180)))].slice(0, 12)) log(`  ${l}`);
}

// ── logs ─────────────────────────────────────────────────────────────────

/** The runner's log of a message whose id the database gives again, or that a backup cut short. */
async function logsOfMessages() {
	const S = state();
	const C = `${NAME}-backend`;
	const a = S.agents[0];
	const dir = `${WS}/${S.sessions[a]}/.st/acp/log`;
	const ctx = { a, w: null };
	need("the lab's backend is up", await up(ST, 5000));
	const stop = () => docker(["stop", "-t", "30", C]);
	const start = async () => {
		docker(["start", C]);
		need("the backend answers", await up(ST));
	};
	const js = (code, ...args) => {
		const r = once([...NODE, "-e", `const{DatabaseSync:D}=require("node:sqlite");${code}`, ...args.map(String)]);
		if (r.code !== 0) throw new Abort(tail(r.out));
		return r.out.trim();
	};
	stop();
	sh(`rm -rf ${LAB}/logs; mkdir ${LAB}/logs; cp ${DB}/db.sqlite ${LAB}/logs/pre.sqlite`);
	await start();
	const id = await post(api, S, ctx, "hola primera vida");
	const [m1] = await settled(api, [id], 60_000);
	need("a message and its log", m1.state === "done" && sh(`test -s ${dir}/m-${id}.ndjson`).code === 0, `#${id} ${m1.result_text}`.slice(0, 120));
	stop();
	sh(`cp ${DB}/db.sqlite ${LAB}/logs/life1.sqlite; cp -p ${dir}/m-${id}.ndjson ${LAB}/logs/own.ndjson`);
	check("the log's prompt line has the message's date", sh(`grep -c '"createdAt":"${m1.created_at}"' ${LAB}/logs/own.ndjson`).out === "1");
	const db = (from) => sh(`rm -f ${DB}/db.sqlite-wal ${DB}/db.sqlite-shm; cp ${LAB}/logs/${from}.sqlite ${DB}/db.sqlite`);
	const n = async (f) => Number(sh(`cat ${dir}/${f} 2>/dev/null | grep -c '"prompt":${id}[,}]'`).out);
	const others = () => sh(`ls ${dir} | grep -c '^m-${id}\\.other-' || true`).out.trim();
	const newRow = (st) =>
		js(
			`const[f,d,id,st]=process.argv.slice(1);const r=new D(f).prepare("SELECT * FROM agent_messages WHERE id=?").get(+id);delete r.id;Object.assign(r,{body:"hola segunda vida",client_id:"t2-"+Date.now(),state:st,attempts:st==="running"?1:0,result_text:null,stop_reason:null,note:null,finished_at:null,started_at:st==="running"?new Date().toISOString():null,slot:st==="running"?1:null,root_id:null,created_at:new Date().toISOString()});const k=Object.keys(r);const x=new D(d);console.log(x.prepare("INSERT INTO agent_messages ("+k+") VALUES ("+k.map(()=>"?")+")").run(...Object.values(r)).lastInsertRowid)`,
			`${LAB}/logs/life1.sqlite`, `${DB}/db.sqlite`, id, st,
		);
	const runningAgain = () => js(`new D(process.argv[1]).prepare("UPDATE agent_messages SET state='running',result_text=NULL,stop_reason=NULL,note=NULL,finished_at=NULL WHERE id=?").run(+process.argv[2])`, `${DB}/db.sqlite`, id);

	// 1. Rewound ids, the new one claimed and its answer lost: the old log must not answer it.
	db("pre");
	need("the id is given again", newRow("running") === String(id));
	await start();
	let [m] = await settled(api, [id], 90_000);
	check("another message's log, claim's answer lost: released, run once, with its own answer", m.state === "done" && /segunda vida/.test(m.result_text ?? "") && m.attempts === 2, `${m.state}/${m.attempts} ${String(m.result_text).slice(0, 60)}`);
	check("…its log has one prompt, the other message's log is kept aside", (await n(`m-${id}.ndjson`)) === 1 && others() === "1", `${await n(`m-${id}.ndjson`)} prompt(s), ${others()} aside`);
	stop();

	// 2. The same with the new one still pending (the ordinary path).
	sh(`rm -f ${dir}/m-${id}.*; cp -p ${LAB}/logs/own.ndjson ${dir}/m-${id}.ndjson`);
	db("pre");
	need("the id is given again", newRow("pending") === String(id));
	await start();
	[m] = await settled(api, [id], 90_000);
	check("another message's log, pending: run once, the log kept aside", m.state === "done" && /segunda vida/.test(m.result_text ?? "") && (await n(`m-${id}.ndjson`)) === 1 && others() === "1", `${m.state}/${m.attempts}`);
	stop();

	// 3-6. The message's own log: judged as always, never run again.
	const cases = [
		["own log, settled and not posted", "", (x) => x.state === "done" && x.result_text === m1.result_text],
		["a line with no date, settled and not posted", `sed -i -E 's/,"createdAt":"[^"]*"//'`, (x) => x.state === "done" && x.result_text === m1.result_text],
		["a line with no date, the turn in progress", `sed -i -E -e 's/,"createdAt":"[^"]*"//' -e '/"settled"|"promptResult"/d'`, (x) => x.state === "uncertain"],
		["log cut in the middle of its last line", "truncate -s -20", (x) => x.state === "uncertain" && /cannot be read/.test(x.note ?? "")],
	];
	for (const [what, edit, want] of cases) {
		sh(`rm -f ${dir}/m-${id}.*; cp -p ${LAB}/logs/own.ndjson ${dir}/m-${id}.ndjson${edit ? `; ${edit} ${dir}/m-${id}.ndjson` : ""}`);
		const p0 = await n(`m-${id}.ndjson`);
		db("life1");
		runningAgain();
		await start();
		[m] = await settled(api, [id], 90_000);
		check(`${what}: as it must`, want(m), `${m.state}/${m.attempts} ${m.note ?? String(m.result_text).slice(0, 60)}`);
		const next = await post(api, S, ctx, "hola después");
		const [x] = await settled(api, [next], 90_000);
		check("…not sent again, and the runner goes on (a later message is done)", x.state === "done" && (await n(`m-${id}.ndjson`)) === p0, `#${next} ${x.state}; prompts ${p0} → ${await n(`m-${id}.ndjson`)}`);
		stop();
	}
	// The lab goes on from the first life, past every id used here.
	sh(`rm -f ${dir}/m-${id}.*; cp -p ${LAB}/logs/own.ndjson ${dir}/m-${id}.ndjson`);
	db("life1");
	js(`new D(process.argv[1]).prepare("UPDATE sqlite_sequence SET seq = seq + 1000 WHERE name = 'agent_messages'").run()`, `${DB}/db.sqlite`);
	await start();
}

// ── backup ───────────────────────────────────────────────────────────────

const B = { db: `${LAB}/b/db`, ws: `${LAB}/b/ws`, name: `${NAME}-b`, net: `${NAME}-b-net`, st: `http://127.0.0.1:${B_PORT}` };
const startB = (o = {}) => backend(B.name, { db: B.db, ws: B.ws, port: B_PORT, net: B.net, alias: "st-backend", ...o });
const stopB = () => docker(["stop", "-t", "30", B.name]);
/** The restore as the docs say it: compose's `app`, a container of its own. */
const restoreB = (name, ...flags) => composeRun({ db: B.db, ws: B.ws }, ["npm", "run", "-s", "restore", "--", `${CWS}/.backups/${name}`, ...flags]);
const replaced = () => ls(B.db).split(" ").filter((f) => f.includes(".replaced-"));

async function backup() {
	const S = state();
	need("the lab's backend is up", await up(ST, 5000));
	need("compose builds the image", composeReady().code === 0);
	sh(`rm -rf ${LAB}/b ${LAB}/nas ${LAB}/bstate`);
	for (const d of [B.db, `${B.ws}/.backups`, `${LAB}/nas`, `${LAB}/bstate`]) mkdirSync(d, { recursive: true });
	if (docker(["network", "inspect", B.net]).code !== 0) docker(["network", "create", "--label", "acp-lab=1", B.net]);

	// 8 slots busy for the whole backup, and posts and reads meanwhile.
	const ids = [];
	for (const x of contexts(S)) ids.push(await post(api, S, x, "esperá 90"));
	need("8 messages running", await running(api, ids));
	const conf = `${OUT}/backup.conf`;
	writeFileSync(conf, `BACKUPS_DIR=${WS}/.backups\nBACKUP_CMD="docker exec -w /app ${NAME}-backend npm run -s backup --"\nNAS_DEST=${LAB}/nas\nNAS_RSH=\nSTATE_DIR=${LAB}/bstate\nMIN_FREE_GB=1\n`);
	docker(["exec", `${NAME}-backend`, "mkdir", "-p", `${WS}/.backups`]); // the script measures its free space first
	let slow = 0;
	let reads = 0;
	let over = false;
	const load = (async () => {
		while (!over) {
			const t = Date.now();
			const r = await api("GET", `/api/acp/conversations/${S.convLive}/feed`).catch(() => null);
			if (r?.status === 200) reads++;
			slow = Math.max(slow, Date.now() - t);
			await sleep(50);
		}
	})();
	const t = Date.now();
	const r = await new Promise((yes) => execFile("bash", [`${SRC}/ops/backup/st-backup-nas.sh`, "run"], { env: { ...env, ST_BACKUP_CONF: conf }, encoding: "utf8", maxBuffer: 64 << 20, timeout: 600_000 }, (err, so, se) => yes({ code: err ? 1 : 0, out: `${so}${se}` })));
	const took = Date.now() - t;
	over = true;
	await load;
	writeFileSync(`${OUT}/backup.log`, r.out);
	const name = /published (\S+Z) /.exec(r.out)?.[1];
	need("backup, local verification (host's SQLite), copy and publication", r.code === 0 && !!name, `${(took / 1000).toFixed(1)} s; ${tail(r.out.split("\n").filter((l) => /local ok|published|FAILED/.test(l)).join("\n")) || tail(r.out)}`);
	log(`host's python SQLite: ${spawnSync("python3", ["-I", "-c", "import sqlite3; print(sqlite3.sqlite_version)"], { encoding: "utf8" }).stdout.trim()}`);
	log(`reads during it: ${reads}, slowest ${slow} ms`);
	const at = (await Promise.all(ids.map((id) => row(api, id)))).filter((m) => m.state === "running").length;
	check("the 8 were still running when the backup ended", at === 8, `${at}`);
	const st = spawnSync("bash", [`${SRC}/ops/backup/st-backup-nas.sh`, "status"], { env: { ...env, ST_BACKUP_CONF: conf }, encoding: "utf8" });
	check("status shows it published", new RegExp(`published on the NAS:\\s+${name}`).test(st.stdout), tail(st.stdout, 1));
	await verdict("the 8 of the backup", api, S, ids);

	// ── the restore uses the PUBLISHED copy, in a new destination ──
	const bk = `${B.ws}/.backups/${name}`;
	need("the published copy is taken to the new host", sh(`cp -r ${LAB}/nas/${name} ${bk}`).code === 0);
	const man = JSON.parse(sh(`cat ${bk}/manifest.json`).out);
	log(`backup: ${man.database.bytes} bytes, schema ${man.schemaVersion}, ${Object.keys(man.tables).length} tables, ${man.tables.agent_messages} messages, ${Object.keys(man.workspaces).length} workspaces, concurrentChanges ${Object.values(man.workspaces).map((w) => w.concurrentChanges?.count ?? 0).join("+")}`);
	const bkSha = sha(`${bk}/db.sqlite`);
	let t1 = Date.now();
	let x = restoreB(name);
	writeFileSync(`${OUT}/restore-new.log`, x.out);
	need("restore into a new destination (docker compose run)", x.code === 0, `${((Date.now() - t1) / 1000).toFixed(1)} s; ${tail(x.out, 1)}`);
	check("…one database file, nothing beside it", ls(B.db) === "db.sqlite", `[${ls(B.db)}]`);
	check("…the backup itself did not change", sha(`${bk}/db.sqlite`) === bkSha && !/-wal|-shm/.test(ls(bk)));
	x = dbdiff(`${bk}/db.sqlite`, `${B.db}/db.sqlite`);
	check("…the same rows, sequences and schema, but running sessions as stopped", /^sessions: .*\+0 -0 changed \d+ \((container_id|status)×\d+, (container_id|status)×\d+\)\nDIFFERENT \(1 line/m.test(x.out), x.out.replace(/\n/g, " | "));
	for (const sid of Object.keys(man.workspaces)) {
		x = sh(`rm -rf /tmp/x && mkdir /tmp/x && tar -xzf ${bk}/workspaces/${sid}.tar.gz -C /tmp/x && diff -r --no-dereference /tmp/x/${sid} ${B.ws}/${sid} | head -5; echo "acp files: $(find ${B.ws}/${sid}/.st/acp -type f | wc -l) transcripts: $(find ${B.ws}/${sid}/.st/acp -path '*test-agent*' -type f | wc -l)"`);
		check(`…workspace ${sid.slice(0, 8)} equals its tarball, .st/acp included`, /^acp files: [1-9]/.test(x.out), x.out);
	}

	// ── it boots without migrating; what that boot writes ──
	const trace = `${OUT}/trace-b.jsonl`;
	sh(`rm -f ${trace}`);
	sh(`cp ${B.db}/db.sqlite ${OUT}/b-restored.sqlite`);
	startB({ probe: true, preload: ["trace.cjs"], e: { TRACE_FILE: trace } });
	need("the restored database boots", await up(B.st));
	check("…without applying a migration", /schema up to date/.test(logs(B.name)), line(logs(B.name), /migrations complete/).replace(/.*\[db\]/, "[db]"));
	const b = client(B.st);
	const sees = (await b("GET", `/api/acp/conversations/${S.convHistory}/feed`)).body.messages?.length;
	check("…and serves the history", sees === 100, `${sees} messages in the first page`);
	const sess = (await b("GET", "/api/sessions")).body;
	check("…with the sessions stopped", Array.isArray(sess) && sess.length >= 2 && sess.every((s) => s.status === "stopped"), JSON.stringify(Array.isArray(sess) ? sess.map((s) => s.status) : sess).slice(0, 200));
	const mark = `marca-${Date.now()}`;
	const cv = await b("POST", "/api/acp/conversations", { projectId: S.project, title: mark, clientRequestId: randomUUID() });
	check("…and takes writes", cv.status < 300, String(cv.status));
	report(trace, "boot of the restored database");

	// ── refusals: another container has the same bind open ──
	const life0 = inspect(B.name, "{{.RestartCount}} {{.State.StartedAt}}");
	const before = (await b("GET", `/api/acp/projects/${S.project}/conversations`)).status;
	x = restoreB(name);
	check("backend live in another container: refused without --force", x.code !== 0 && /not empty/.test(x.out), `exit ${x.code}: ${tail(x.out, 1)}`);
	// A client keeps writing to it while the restore tries to lock the file and is refused.
	let stopW = false;
	const w = { n: 0, bad: 0, max: 0 };
	const writer = (async () => {
		while (!stopW) {
			const t = Date.now();
			const r = await b("PATCH", `/api/projects/${S.project}`, { name: "Bench 4C" }).catch(() => null);
			w.n++;
			if (!r || r.status >= 300) w.bad++;
			w.max = Math.max(w.max, Date.now() - t);
			await sleep(250); // under the route's rate limit
		}
	})();
	x = await composeRunAsync({ db: B.db, ws: B.ws }, ["npm", "run", "-s", "restore", "--", `${CWS}/.backups/${name}`, "--force"]);
	stopW = true;
	await writer;
	check("…writes to it meanwhile all succeed", w.n > 0 && w.bad === 0, `${w.n} writes, ${w.bad} failed, slowest ${w.max} ms`);
	check("backend live in another container: refused with --force", x.code !== 0 && /open in another process/.test(x.out), `exit ${x.code}: ${tail(x.out, 1)}`);
	const after = await b("GET", `/api/acp/projects/${S.project}/conversations`);
	const life = inspect(B.name, "{{.RestartCount}} {{.State.StartedAt}}");
	const dbLines = logs(B.name).split("\n").filter((l) => /unknown outcome|outcome unknown|\[db\].*(locked|busy)/i.test(l));
	check("…and that backend neither restarted nor logged a database error", life === life0 && dbLines.length === 0, `${life}${dbLines.length ? `; ${tail(dbLines.join("\n"))}` : ""}`);
	check("…and that backend goes on, with its data", before === 200 && after.status === 200 && JSON.stringify(after.body).includes(mark) && replaced().length === 0);
	const cv2 = await b("POST", "/api/acp/conversations", { projectId: S.project, title: `${mark}-2`, clientRequestId: randomUUID() });
	check("…writes included", cv2.status < 300, String(cv2.status));
	stopB();
	check("stopped (SIGTERM): one file", ls(B.db) === "db.sqlite", `[${ls(B.db)}]`);
	let h = sha(`${B.db}/db.sqlite`);
	x = restoreB(name);
	check("stopped, existing database: refused without --force, untouched", x.code !== 0 && /not empty/.test(x.out) && sha(`${B.db}/db.sqlite`) === h, `exit ${x.code}`);

	// A backend killed leaves a -wal: --force must not replay it into the new file.
	docker(["start", B.name]);
	await up(B.st);
	await b("POST", "/api/acp/conversations", { projectId: S.project, title: `${mark}-3`, clientRequestId: randomUUID() });
	docker(["kill", B.name]);
	log(`after SIGKILL: [${ls(B.db)}]`);
	t1 = Date.now();
	x = restoreB(name, "--force");
	check("over an existing database, --force: restored", x.code === 0, `${((Date.now() - t1) / 1000).toFixed(1)} s; ${tail(x.out, 1)}`);
	let kept = replaced();
	check("…the previous one is kept as db.sqlite.replaced-*, nothing else beside", kept.length === 1 && ls(B.db).split(" ").length === 2, `[${ls(B.db)}]`);
	check("…the new one is the backup's", /^sessions: /m.test(dbdiff(`${bk}/db.sqlite`, `${B.db}/db.sqlite`).out) && /DIFFERENT \(1 line/.test(dbdiff(`${bk}/db.sqlite`, `${B.db}/db.sqlite`).out));
	const titles = (f) => once([...NODE, "-e", `const{DatabaseSync:D}=require("node:sqlite");const d=new D(new URL("file://${f}?mode=ro&immutable=1"));console.log(d.prepare("SELECT COUNT(*) c FROM conversations WHERE title LIKE '${mark}%'").all()[0].c, d.prepare("PRAGMA integrity_check").all()[0].integrity_check)`]).out;
	check("…the kept one has what was written after the first restore, the killed backend's last write included", kept[0] && titles(`${B.db}/${kept[0]}`) === "3 ok", kept[0] ? titles(`${B.db}/${kept[0]}`) : "");
	check("…and the new one does not", titles(`${B.db}/db.sqlite`) === "0 ok", titles(`${B.db}/db.sqlite`));

	// ── the two windows of the lock, with the real backend as the other side ──
	const pause = async (at, during) => {
		const dir = `${LAB}/b/pause-${at}`;
		sh(`rm -rf ${dir}; mkdir -p ${dir}`);
		const p = dockerAsync([
			"run", "--rm", "--label", "acp-lab=1", "--env-file", ENV_FILE, "-v", `${LAB}:${LAB}`, "-v", `${HERE}:${HERE}:ro`, "-e", "NODE_ENV=production", "-e", `DB_PATH=${B.db}/db.sqlite`, "-e", `WORKSPACE_ROOT=${B.ws}`, "-e", `PAUSE_AT=${at}`, "-e", `PAUSE_DIR=${dir}`,
			IMG, ...NODE, "--require", `${HERE}/pause.cjs`, "dist/backup.js", "restore", bk, "--force",
		]);
		const waiting = await until(() => existsSync(`${dir}/waiting`), 60_000, 100);
		await during(waiting);
		sh(`touch ${dir}/go`);
		return p;
	};
	sh(`rm -f ${B.db}/*.replaced-*`);
	sh(`cp ${B.db}/db.sqlite ${OUT}/w1.sqlite`);
	let res = await pause("exclusive", async (waiting) => {
		check("window 1: the restore is between journal_mode=DELETE and BEGIN EXCLUSIVE", waiting);
		startB();
		check("window 1: a backend starts there and answers", await up(B.st, 30_000));
	});
	check("window 1: the restore sees it (mode re-read inside the exclusive) and refuses", res.code !== 0 && /open in another process/.test(res.out), `exit ${res.code}: ${tail(res.out, 1)}`);
	check("window 1: nothing was replaced and that backend still serves", replaced().length === 0 && (await client(B.st)("GET", "/api/acp/agents")).status === 200, `[${ls(B.db)}]`);
	stopB();
	x = dbdiff(`${OUT}/w1.sqlite`, `${B.db}/db.sqlite`);
	check("window 1: after it stops, the same database", x.code === 0, x.out.replace(/\n/g, " | "));
	let refused = "";
	res = await pause("rename", async (waiting) => {
		check("window 2: the restore holds the exclusive lock before the rename", waiting);
		startB({ restart: "unless-stopped" });
		await sleep(6000);
		refused = line(logs(B.name), /failed to start/).replace(/.*"msg":/, "");
		check("window 2: a backend cannot open it meanwhile", !(await answers(B.st)) && /locked|busy/i.test(refused), refused);
	});
	check("window 2: the restore finishes", res.code === 0, `exit ${res.code}: ${tail(res.out, 1)}`);
	check("window 2: the backend then starts by itself on the new file", await up(B.st, 90_000));
	check("window 2: one replaced file", replaced().length === 1, `[${ls(B.db)}]`);
	stopB();
	x = dbdiff(`${bk}/db.sqlite`, `${B.db}/db.sqlite`);
	check("window 2: it is the backup's database", /^DIFFERENT \(1 line|^sessions/m.test(x.out), x.out.replace(/\n/g, " | "));
	writeFileSync(`${OUT}/backup-name`, name);
	rm(B.name);
}

// ── dr ───────────────────────────────────────────────────────────────────

/** The restored database and workspaces on their own: the agents resume where they were. */
async function dr() {
	const S = state();
	const name = readFileSync(`${OUT}/backup-name`, "utf8").trim();
	const bk = `${B.ws}/.backups/${name}`;
	// Same session ids and container names on one daemon: lab A's must be gone first.
	docker(["stop", "-t", "30", `${NAME}-backend`]);
	for (const id of docker(["ps", "-aq", "--filter", `network=${NET}`, "--filter", "name=^st-"]).stdout.split("\n").filter(Boolean)) rm(id);
	sh(`rm -rf ${B.db} && mkdir ${B.db}; find ${B.ws} -mindepth 1 -maxdepth 1 ! -name .backups -exec rm -rf {} +`);
	const r = restoreB(name);
	need("restore into an empty destination", r.code === 0, tail(r.out, 1));
	startB();
	need("the backend is up", await up(B.st));
	const b = client(B.st);
	const sidsSeen = {};
	for (const a of S.agents) {
		const f = sh(`cat ${B.ws}/${S.sessions[a]}/.st/acp/conv/*.json ${B.ws}/${S.sessions[a]}/.st/acp/session.json 2>/dev/null | tr -d '\\n '`).out;
		sidsSeen[a] = [...f.matchAll(/"sessionId":"([^"]+)"/g)].map((m) => m[1]);
		log(`@${a}: ${sidsSeen[a].length} ACP session(s) in the restored workspace`);
		const s = await b("POST", `/api/sessions/${S.sessions[a]}/start`);
		check(`session of @${a} starts from the restored workspace`, s.status < 300, `${s.status} ${JSON.stringify(s.body).slice(0, 120)}`);
	}
	const ready = await until(async () => {
		const ag = (await b("GET", "/api/acp/agents")).body;
		return S.agents.every((a) => ag.find((x) => x.name === a)?.runnerSeenAt);
	}, 120_000, 1000);
	need("both runners connect", ready);
	const interrupted0 = (await b("GET", "/api/acp/inbox")).body.action.interrupted;
	// The 8 that were running when the snapshot was taken: their turn died with the old host.
	const un = interrupted0.filter((m) => m.to_id !== "bench-hist");
	check("exactly the 8 that were running in the snapshot are interrupted (never resent)", un.length === 8, `${un.length}, and ${interrupted0.length - un.length} seeded`);
	const ids = [];
	for (const x of contexts(S)) ids.push(await post(b, S, x, "hola después del restore"));
	const rows = await settled(b, ids, 240_000);
	check("a message to each of the 8 contexts (works included) is answered", rows.every((m) => m.state === "done"), JSON.stringify(rows.map((m) => m.state)));
	log(`answers: ${rows.map((m) => String(m.result_text).replace(/\s+/g, " ").slice(0, 110)).join(" ‖ ")}`);
	const seen = rows.map((m) => Number(/sesión ACP: (\d+) mensajes/.exec(m.result_text ?? "")?.[1] ?? 0));
	// A new session would say 1 (or 2, after the recovery report).
	check("the agents resumed their ACP sessions (messages each session has seen)", seen.every((n) => n > 2), seen.join(" "));
	stopB();
	check("one file after it stops", ls(B.db) === "db.sqlite", `[${ls(B.db)}]`);
	for (const id of docker(["ps", "-aq", "--filter", `network=${B.net}`, "--filter", "name=^st-"]).stdout.split("\n").filter(Boolean)) rm(id);
	rm(B.name);
	log(`lab A has no session containers now: its sessions start again from the web, or \`lab.sh wipe\``);
}

// ── What a boot writes ───────────────────────────────────────────────────

function report(file, title) {
	const ev = sh(`cat ${file}`)
		.out.split("\n")
		.map((l) => {
			try {
				return JSON.parse(l);
			} catch {
				return null;
			}
		})
		.filter(Boolean);
	const start = ev.find((e) => e.ev === "process")?.t ?? ev[0]?.t;
	const listen = ev.find((e) => e.ev === "listening")?.t;
	console.log(`── ${title}: what it wrote (measured by total_changes / schema_version)`);
	log(`process → listening: ${listen - start} ms; statements traced up to the last write: ${Math.max(0, ...ev.filter((e) => e.n).map((e) => e.n))}`);
	const rel = (e) => `${((e.t - start) / 1000).toFixed(2)} s`;
	log("BEFORE listening:");
	const pre = ev.filter((e) => e.ev === "write" && e.t < listen);
	for (const e of ev.filter((x) => x.ev === "pragma" && x.t < listen)) log(`  ${rel(e)} ${e.sql}`);
	for (const e of pre) log(`  ${rel(e)} WRITE rows ${e.rows}${e.schema ? " SCHEMA" : ""}: ${e.sql}`);
	if (!pre.length) log("  no statement changed a row or the schema");
	log("AFTER listening, first 60 s:");
	const first = ev.find((e) => e.ev === "request");
	if (first) log(`  first request: +${first.t - listen} ms ${first.what}`);
	const reqs = {};
	for (const e of ev.filter((x) => x.ev === "request")) reqs[e.what.replace(/\/\d+/g, "/<n>")] = (reqs[e.what.replace(/\/\d+/g, "/<n>")] ?? 0) + 1;
	log(`  requests: ${Object.entries(reqs).map(([k, n]) => `${n}× ${k}`).join(", ") || "none"}`);
	const post = ev.filter((e) => e.ev === "write" && e.t >= listen && e.t < listen + 60_000);
	if (post[0]) log(`  first write: +${post[0].t - listen} ms ${post[0].sql}`);
	const by = {};
	for (const e of post) {
		const k = e.sql.slice(0, 110);
		by[k] ??= { n: 0, rows: 0 };
		by[k].n++;
		by[k].rows += e.rows;
	}
	for (const [k, v] of Object.entries(by)) log(`  ${v.n}× (${v.rows} rows) ${k}`);
	return { pre, post, listen, start };
}

// ── import ───────────────────────────────────────────────────────────────

/** The D1 lab (branch work/4c-bench, paused) becomes a SQLite one: its own workspaces, sessions and key. */
async function importD1() {
	const L = env.D1_LAB ?? `${env.HOME}/bench-4c-d1`;
	const N = env.D1_NAME ?? "bench4c-d1";
	const net = `${N}-net`;
	const I = `${LAB}/import`;
	const dbf = `${I}/db/db.sqlite`;
	const key = `${L}/backend.env`;
	need("D1_ENV_FILE and the D1 lab's directory are readable", env.D1_ENV_FILE && existsSync(env.D1_ENV_FILE) && existsSync(`${L}/state.json`) && existsSync(key));
	need("the D1 lab's backend is stopped", inspect(`${N}-backend`, "{{.State.Running}}") !== "true");
	need("its session containers are up (runners waiting for a backend)", docker(["ps", "-q", "--filter", `network=${net}`, "--filter", "name=^st-"]).stdout.split("\n").filter(Boolean).length === 2);
	const S = JSON.parse(readFileSync(`${L}/state.json`, "utf8"));
	sh(`rm -rf ${I}`);
	mkdirSync(`${I}/db`, { recursive: true });
	const T = [];
	const step = async (what, fn) => {
		const t = Date.now();
		const r = await fn();
		T.push([what, Date.now() - t]);
		return r;
	};

	// 1. Import.
	const r = await step("import (db:import-d1)", () => docker(["run", "--rm", "--label", "acp-lab=1", "--env-file", env.D1_ENV_FILE, "-e", "NODE_ENV=production", "-e", `DB_PATH=${dbf}`, "-v", `${I}/db:${I}/db`, IMG, "npm", "run", "-s", "db:import-d1"], { timeout: 900_000 }));
	writeFileSync(`${OUT}/import.log`, `${r.out}\nexit=${r.code}\n`);
	console.log(r.out.split("\n").map((l) => `   | ${l}`).join("\n"));
	need("import report GO, exit 0", r.code === 0 && /VERDICT: GO/.test(r.out), `exit ${r.code}`);
	check("one file, and nothing else", ls(`${I}/db`) === "db.sqlite", `[${ls(`${I}/db`)}]`);
	sh(`cp ${dbf} ${I}/imported.sqlite`);
	const h0 = sha(dbf);
	const run = (db, name, o = {}) => {
		rm(name);
		const a = docker([
			"run", "-d", "--name", name, "--label", "acp-lab=1", "--network", net, ...(o.alias ? ["--network-alias", "st-backend"] : []), "--ulimit", "core=0", "-p", `127.0.0.1:${o.port}:3001`, "--env-file", key,
			"-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", `${L}/ws:${L}/ws`, "-v", `${LAB}:${LAB}`, "-v", `${HERE}:${HERE}:ro`,
			"-e", "PORT=3001", "-e", "NODE_ENV=production", "-e", "CORS_ORIGINS=http://localhost:5174", "-e", "TRUST_PROXY=0", "-e", `DB_PATH=${db}`, "-e", `WORKSPACE_ROOT=${L}/ws`, "-e", `SESSIONS_NETWORK=${net}`, "-e", "SESSION_IMAGE=shared-terminal-session", "-e", "SESSION_IMAGE_PINS=off",
			"-e", "ACP_TEST_RUNTIME=1", "-e", "ACP_DEFAULT_RUNTIME=st-test-agent", "-e", "ACP_MAX_RUNNING=8", "-e", `TRACE_FILE=${o.trace}`,
			IMG, ...NODE, "--require", `${HERE}/trace.cjs`, "dist/index.js",
		]);
		if (a.code !== 0) throw new Abort(`docker run ${name}: ${tail(a.out)}`);
	};

	// 2. A boot nobody can talk to, on COPIES: what the process alone writes. No alias, so the
	//    runners cannot find it; nothing is sent to its port. `as it is`, and with what
	//    production has and this lab does not: a declared port with its mapping, and a session
	//    the database says is running whose container is gone.
	const sql = `const{DatabaseSync:D}=require("node:sqlite");const d=new D(process.argv[1]);const s=d.prepare("SELECT session_id FROM sessions WHERE status='running' ORDER BY session_id").all().map((r)=>r.session_id);d.prepare("INSERT INTO session_configs (session_id, ports_json) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET ports_json = excluded.ports_json").run(s[0], JSON.stringify([{container:8080,public:false}]));d.prepare("INSERT INTO sessions_port_mappings (session_id, container_port, host_port, is_public) VALUES (?, 8080, 8080, 0)").run(s[0]);d.prepare("UPDATE sessions SET container_id = ? WHERE session_id = ?").run("d".repeat(64), s[1]);d.close()`;
	const bname = `${NAME}-boot`;
	const alone = async (what, dir, change) => {
		sh(`mkdir -p ${I}/${dir} && cp ${dbf} ${I}/${dir}/db.sqlite`);
		if (change) need(`${what}: the copy is prepared`, once([...NODE, "-e", change, `${I}/${dir}/db.sqlite`]).code === 0);
		sh(`cp ${I}/${dir}/db.sqlite ${I}/${dir}-before.sqlite`);
		const t = `${OUT}/trace-${dir}.jsonl`;
		sh(`rm -f ${t}`);
		run(`${I}/${dir}/db.sqlite`, bname, { port: PORT + 12, trace: t });
		need(`${what}: listening`, await until(() => /listening on/.test(logs(bname)), 60_000));
		check(`${what}: schema up to date, no migration applied`, /schema up to date/.test(logs(bname)), line(logs(bname), /migrations complete/).replace(/.*\[db\]/, "[db]"));
		await sleep(70_000); // a whole idle-sweeper period and two watchdog ticks
		docker(["stop", "-t", "30", bname]);
		report(t, `${what}, 70 s`);
		console.log(`   rows: ${dbdiff(`${I}/${dir}-before.sqlite`, `${I}/${dir}/db.sqlite`).out.replace(/\n/g, " | ")}`);
		log(`file hash before ${sha(`${I}/${dir}-before.sqlite`).slice(0, 12)}, after ${sha(`${I}/${dir}/db.sqlite`).slice(0, 12)}; [${ls(`${I}/${dir}`)}]`);
		for (const l of logs(bname).split("\n").filter((x) => /\[docker\]|\[acp\]|\[server\]/.test(x)).slice(0, 12)) log(`  log: ${(/"msg":"([^"]{0,150})/.exec(l) ?? [, l.slice(0, 150)])[1]}`);
		rm(bname);
	};
	await alone("boot alone", "boot", null);
	await alone("boot alone, with a port and a session whose container is gone", "boot2", sql);

	// 3. The real boot: same network alias, the same runners that were on D1.
	check("the imported file was not touched by that", sha(dbf) === h0);
	rm(`${N}-backend`);
	const t2 = `${OUT}/trace-real.jsonl`;
	sh(`rm -f ${t2}`);
	const c0 = Date.now();
	run(dbf, `${N}-backend`, { port: I_PORT, alias: true, trace: t2 });
	const base = `http://127.0.0.1:${I_PORT}`;
	need("real boot: answers", await step("start → answers", () => up(base)), `${((Date.now() - c0) / 1000).toFixed(1)} s`);
	const call = client(base);
	check("real boot: runners that were on D1 connect by themselves", await step("answers → both runners seen", () => until(async () => (await call("GET", "/api/acp/agents")).body.every?.((a) => a.runnerSeenAt), 60_000, 500)));

	// 4. Smoke.
	await step("smoke", async () => {
		const feed = (await call("GET", `/api/acp/conversations/${S.convHistory}/feed`)).body;
		check("smoke: the history is there", feed.messages?.length === 100, `${feed.messages?.length} in the first page`);
		const tasks = (await call("GET", `/api/acp/tasks?project=${S.project}`)).body;
		log(`tasks on the board: ${(tasks.open ?? []).length} open, ${(tasks.done ?? []).length} done`);
		const before = await interrupted(call);
		const ids = [];
		for (const x of contexts(S)) ids.push(await post(call, S, x, "hola en SQLite"));
		await verdict("smoke: one message per context", call, S, ids, base);
		check("smoke: nothing interrupted appeared", (await interrupted(call)) === before, `${before}`);
		const again = await call("POST", "/api/acp/conversations", { projectId: S.project, title: "tema nuevo", clientRequestId: randomUUID() });
		check("smoke: a new topic is created", again.status < 300, String(again.status));
	});
	await sleep(Math.max(0, 62_000 - (Date.now() - c0)));
	report(t2, "real boot, runners connected");

	// 5. Backup and a trial restore.
	const bdir = `${L}/ws/.backups/pre-t2-import`;
	sh(`rm -rf ${bdir}`, { v: [`${L}/ws:${L}/ws`] });
	const bk = await step("backup", () => docker(["exec", "-w", "/app", `${N}-backend`, "npm", "run", "-s", "backup", "--", bdir]));
	check("backup of the imported database, live", bk.code === 0, tail(bk.out, 1));
	const R = `${I}/r`;
	sh(`rm -rf ${R}; mkdir -p ${R}/db ${R}/ws`);
	const rs = await step("trial restore (new destination)", () => docker(["run", "--rm", "--label", "acp-lab=1", "--env-file", key, "-e", "NODE_ENV=production", "-e", `DB_PATH=${R}/db/db.sqlite`, "-e", `WORKSPACE_ROOT=${R}/ws`, "-v", `${R}:${R}`, "-v", `${L}/ws:${L}/ws:ro`, IMG, "npm", "run", "-s", "restore", "--", bdir]));
	check("trial restore", rs.code === 0, tail(rs.out, 1));
	const d = once([...NODE, `${HERE}/dbdiff.cjs`, `${bdir}/db.sqlite`, `${R}/db/db.sqlite`], { v: [`${L}/ws:${L}/ws:ro`] });
	check("trial restore: the backup's rows, sessions as stopped", /DIFFERENT \(1 line/.test(d.out) && /^sessions: /m.test(d.out), d.out.replace(/\n/g, " | "));
	docker(["stop", "-t", "30", `${N}-backend`]);
	check("stopped: one file", ls(`${I}/db`) === "db.sqlite", `[${ls(`${I}/db`)}]`);
	const dd = dbdiff(`${I}/imported.sqlite`, dbf);
	console.log(`   imported → after the rehearsal: ${dd.out.replace(/\n/g, " | ")}`);
	check("no imported row was lost", !/ -[1-9]\d* changed/.test(dd.out.split("\n").filter((l) => !/^(push_|sessions_port)/.test(l)).join("\n")));
	console.log("── times");
	for (const [w, ms] of T) log(`${(ms / 1000).toFixed(1)} s  ${w}`);
	log("the D1 lab's backend container was removed; `lab.sh up` of work/4c-bench recreates it on D1 (its D1 did not change)");
}

// ── Main ─────────────────────────────────────────────────────────────────

const SECTIONS = { guards, restart, logs: logsOfMessages, backup, dr, import: importD1 };
const wanted = process.argv.slice(2);
if (!wanted.length || wanted.some((w) => !SECTIONS[w])) {
	console.error(`sections: ${Object.keys(SECTIONS).join(" ")}`);
	process.exit(2);
}
for (const w of wanted) {
	console.log(`══ ${w}`);
	try {
		await SECTIONS[w]();
	} catch (err) {
		failures++;
		console.log(`FAIL [${((Date.now() - t0) / 1000).toFixed(0)}s] ${w} aborted: ${err instanceof Abort ? err.message : `${err.stack}${err.code ? ` [${err.code}]` : ""}${err.cause ? ` cause: ${err.cause.code ?? ""} ${err.cause.message ?? err.cause}` : ""}`}`);
	}
}
console.log(failures ? `${failures} FAILED` : "ALL PASS");
process.exit(failures ? 1 : 0);
