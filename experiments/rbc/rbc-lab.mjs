#!/usr/bin/env node
// rbc-lab.mjs — what R-B + R-C (#896) add, end to end against a LAB Shared Terminal
// (never production: it refuses any ST that is not loopback). Agents run the test
// adapter (runtime `st-test-agent`, backend with ACP_TEST_RUNTIME=1): no model, no
// credentials; containers, runner, `st`, database, backup and restore are real.
// What acp-acceptance.mjs and tasks-acceptance.mjs already cover is not repeated.
//
//   R1 secrets: a project secret created while the agents' containers already run;
//      `st secret list|run` sees it (the child gets the value: its sha256 matches);
//      what the agent prints and what it `st send`s carries [secreto:NAME], never
//      the value; an agent of another project gets none of it. Then the value is
//      searched in EVERY text column of EVERY table of the lab's database and in
//      every /ws/acp frame of the run: 0 hits. The value is never printed.
//   R2 shared files: `st share` of a .md and of a .png; the person reads them (same
//      bytes, download headers); 415, 413 (> 25 MiB) and 422 (a text file holding the
//      secret's value); an agent of the same project reads one (`st shared get`), an
//      agent of another project gets the same 404 as a missing one; the library.
//   R3 attachments: the person uploads (X-ST-Upload: 1; without it 403) and attaches
//      to a post to one agent and to a team post: each recipient's runner downloaded
//      it to /tmp/st-attach/<its msgId>/<name> with its size.
//   R4 backup and restore with `.shared`: backup (every named file in it); one file is
//      removed from the lab's store ⇒ its read answers 404 content-missing and the next
//      backup lists it in manifest.shared.missing; restore of that backup into lab B
//      (fresh, same SECRETS_ENCRYPTION_KEY): the others read back with the same
//      sha256, the missing one answers content-missing.
//   R5 push preferences (#924): with Web Push configured (VAPID_* in the lab's env), a
//      test subscription, read/change/validate its kinds, then removed — no notice is
//      sent by this script. Without VAPID: SKIP of that part, said in the output,
//      and only the refusals are checked.
//   R6 trigger v36 alone: a NEW project with a topic, archived ⇒ the topic is archived
//      in the same statement (read in the database). No agent needed (step 5 of the
//      OPS-REQUEST runs only this one after the swap).
//
// Needs Node ≥ 22 (global WebSocket, FormData). Run (after the acceptances, same lab):
//   ST=http://127.0.0.1:3171 LAB_LOGIN=1 BACKEND=rbc-backend \
//     LAB_B_ST=http://127.0.0.1:3174 LAB_B_CONTAINER=rbc3-backend node rbc-lab.mjs
// Lab B must be FRESH (`lab-st.sh up` with ENV_FILE of lab A, nobody registered): R4
// stops it, restores into it with --force, starts it, compares and stops it again.
//
// Variables (defaults in brackets; the run prints them):
//   ST [http://127.0.0.1:3171]  LAB_LOGIN=1  PREFIX [r<4 hex>]  KEEP=1  SECTIONS [R1,R2,R3,R4,R5,R6]
//   BACKEND [rbc-backend] — lab A's backend container; LAB_B_ST [http://127.0.0.1:3174];
//   LAB_B_CONTAINER [rbc3-backend]
//   Shell templates (defaults for the Docker lab; a local harness overrides them):
//     DB_CMD     reads lab A's database: a Node ESM script arrives on stdin and opens
//                process.env.DB_PATH read-only [docker exec -i $BACKEND node --input-type=module -]
//     ROOT_A / ROOT_B  WORKSPACE_ROOT of each lab [printenv in each container]
//     BACKUP_CMD [docker exec -w /app $BACKEND npm run -s backup -- {dir}]
//     CAT_CMD    prints {dir}/manifest.json [docker exec $BACKEND cat {dir}/manifest.json]
//     RM_STORE_CMD removes {rootA}/.shared/{sha} [docker exec $BACKEND rm {rootA}/.shared/{sha}]
//     COPY_CMD / RESTORE_CMD / START_B_CMD / STOP_B_CMD as in tasks-acceptance.mjs S15
//     ({dir} lab A's backup dir, {dirB} the same under lab B's root)
// Prints one PASS/FAIL/SKIP line per check; exit 1 on any FAIL.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";

if (typeof WebSocket !== "function" || typeof FormData !== "function") {
	console.log(`FAIL refusing to run: Node ${process.version} lacks WebSocket/FormData — use Node 22 or later`);
	process.exit(1);
}
const env = process.env;
const ST = env.ST ?? "http://127.0.0.1:3171";
const LAB_B_ST = env.LAB_B_ST ?? "http://127.0.0.1:3174";
for (const u of [ST, LAB_B_ST]) {
	const h = new URL(u).hostname;
	if (!["127.0.0.1", "localhost", "[::1]"].includes(h)) {
		console.log(`FAIL refusing to run: ${u} is not loopback (lab only)`);
		process.exit(1);
	}
}
const PREFIX = env.PREFIX ?? `r${randomBytes(2).toString("hex")}`;
const A1 = `${PREFIX}-a`;
const A2 = `${PREFIX}-b`;
const C1 = `${PREFIX}-c`; // in another project
const BACKEND = env.BACKEND ?? "rbc-backend";
const B_C = env.LAB_B_CONTAINER ?? "rbc3-backend";
const SECTIONS = (env.SECTIONS ?? "R1,R2,R3,R4,R5,R6").split(",").map((s) => s.trim());
const on = (s) => SECTIONS.includes(s);
const NEEDS_AGENTS = ["R1", "R2", "R3", "R4"].some(on);
const SECRET = "RBC_TOKEN";
const VALUE = randomBytes(24).toString("hex"); // never printed
const sha = (b) => createHash("sha256").update(b).digest("hex");

let failures = 0;
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
const scrub = (s) => String(s ?? "").split(VALUE).join("<VALOR>");
function check(name, ok, evidence) {
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} [${at()}] ${name}${evidence ? ` — ${scrub(evidence)}` : ""}`);
	return ok;
}
const skip = (name, why) => console.log(`SKIP [${at()}] ${name} — ${why}`);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const short = (s, n = 140) => scrub(s).replace(/\s+/g, " ").slice(0, n);
async function waitFor(fn, ms = 120_000, step = 1_500) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v || Date.now() > end) return v;
		await sleep(step);
	}
}
function sh(cmd, input) {
	const r = spawnSync("bash", ["-c", cmd], { input, encoding: "utf8", maxBuffer: 64 << 20 });
	return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}
const fill = (t, vars) => t.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? `{${k}}`);

// ── HTTP ─────────────────────────────────────────────────────────────────
function client(base, register = env.LAB_LOGIN === "1") {
	let cookie = "";
	async function auth() {
		if (cookie) return;
		const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
		for (const path of register ? ["/api/auth/register", "/api/auth/login"] : ["/api/auth/login"]) {
			const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body });
			const set = r.headers.get("set-cookie");
			if (r.ok && set) {
				cookie = set.split(";")[0];
				return;
			}
		}
		throw new Error(`no login on ${base}`);
	}
	async function api(method, path, body) {
		await auth();
		const res = await fetch(base + path, {
			method,
			headers: { "content-type": "application/json", cookie },
			body: body === undefined ? undefined : JSON.stringify(body),
		});
		const text = await res.text();
		let json = null;
		try {
			json = text ? JSON.parse(text) : null;
		} catch {}
		return { status: res.status, body: json ?? text, headers: res.headers };
	}
	async function bytes(path) {
		await auth();
		const res = await fetch(base + path, { headers: { cookie } });
		return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
	}
	async function upload(path, name, buf, header = true) {
		await auth();
		const form = new FormData();
		form.append("file", new Blob([buf]), name);
		const res = await fetch(base + path, { method: "POST", headers: { cookie, ...(header ? { "x-st-upload": "1" } : {}) }, body: form });
		const text = await res.text();
		let json = null;
		try {
			json = JSON.parse(text);
		} catch {}
		return { status: res.status, body: json ?? text };
	}
	return { api, bytes, upload, auth, cookie: () => cookie };
}
const A = client(ST);
const api = A.api;

// ── Lab A's database, read-only, through DB_CMD ──────────────────────────
// The script travels on stdin (never argv: the value must not show in `ps`).
const DB_CMD = env.DB_CMD ?? `docker exec -i ${BACKEND} node --disable-warning=ExperimentalWarning --input-type=module -`;
function dbRead(body) {
	const script = `import { DatabaseSync } from "node:sqlite";
const db = new DatabaseSync(process.env.DB_PATH, { readOnly: true });
const out = (() => { ${body} })();
db.close();
process.stdout.write(JSON.stringify(out));`;
	const r = sh(DB_CMD, script);
	if (r.code !== 0) throw new Error(`DB_CMD exit ${r.code}: ${short(r.out, 300)}`);
	return JSON.parse(r.stdout);
}

// ── ACP helpers ──────────────────────────────────────────────────────────
const get = async (id) => (await api("GET", `/api/acp/messages/${id}`)).body;
const waitMsg = async (id, ms = 120_000) =>
	waitFor(async () => {
		const m = await get(id);
		return ["done", "failed", "uncertain"].includes(m?.state) ? m : null;
	}, ms, 1_000);
let CONV = null;
async function send(to, body, extra = {}) {
	const r = await api("POST", "/api/acp/messages", { to, body, conversationId: extra.conv ?? CONV, clientId: randomUUID(), ...extra.more });
	if (r.status !== 201) throw new Error(`send @${to}: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body;
}
/** The person asks; the answer's text once the message is done. */
async function ask(to, body, extra) {
	const m = await send(to, body, extra);
	const d = await waitMsg(m.id);
	return { id: m.id, state: d?.state, text: d?.result_text ?? "" };
}
const exitOf = (text) => Number(/→ exit (\d+):/.exec(text)?.[1] ?? -1);
const runnerOnline = async (name) =>
	((await api("GET", "/api/acp/agents")).body ?? []).find((a) => a.name === name && a.runnerSeenAt && Date.now() - Date.parse(a.runnerSeenAt) < 15_000);
const created = { sessions: [], projects: [] };
async function project(name) {
	const p = await api("POST", "/api/projects", { name, clientRequestId: randomUUID() });
	if (p.status !== 201) throw new Error(`project: ${p.status} ${JSON.stringify(p.body)}`);
	created.projects.push(p.body.projectId);
	return p.body.projectId;
}
async function topic(pid, title) {
	const r = await api("POST", "/api/acp/conversations", { projectId: pid, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${r.status} ${JSON.stringify(r.body)}`);
	return r.body.id;
}
async function agent(name, pid) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime: "st-test-agent", projectId: pid } });
	if (r.status !== 201) throw new Error(`session @${name}: ${r.status} ${JSON.stringify(r.body)}`);
	created.sessions.push(r.body.sessionId);
}
// Every /ws/acp frame of the run (R1 searches them for the value).
const frames = [];
let ws = null;
async function openWs() {
	await A.auth();
	ws = await new Promise((ok, ko) => {
		const w = new WebSocket(`${ST.replace(/^http/, "ws")}/ws/acp`, { headers: { cookie: A.cookie() } });
		w.onmessage = (e) => frames.push(String(e.data));
		w.onopen = () => ok(w);
		w.onerror = (e) => ko(new Error(`ws: ${e.message ?? "error"}`));
	});
	await waitFor(async () => frames.length > 0, 5_000, 100);
}

const ctx = { shared: [] }; // {id, name, sha, size} of every shared file the run created

async function main() {
	console.log(`rbc-lab against ${ST} — prefix ${PREFIX}, sections ${SECTIONS.join(",")}`);
	console.log(`config: ${JSON.stringify({ BACKEND, LAB_B_ST, LAB_B_CONTAINER: B_C, DB_CMD })}`);
	let P1;
	let P2;
	if (NEEDS_AGENTS) {
		const rt = await api("GET", "/api/acp/runtimes");
		if (!check("runtime st-test-agent installed", rt.body?.available?.includes("st-test-agent"), JSON.stringify(rt.body))) return;
		P1 = await project(`RBC lab ${PREFIX}`);
		P2 = await project(`RBC lab otro ${PREFIX}`);
		await agent(A1, P1);
		await agent(A2, P1);
		await agent(C1, P2);
		for (const n of [A1, A2, C1]) check(`runner of @${n} online`, !!(await waitFor(() => runnerOnline(n), 90_000)));
		CONV = await topic(P1, `RBC ${PREFIX}`);
		ctx.conv2 = await topic(P2, `RBC otro ${PREFIX}`);
		await openWs();
		check("/ws/acp open for the owner", frames.length > 0, `${frames.length} frame(s)`);
	}

	// ── R1 secrets ──
	if (on("R1")) {
		console.log("── R1 secrets");
		const c = await api("POST", `/api/acp/projects/${P1}/secrets`, { name: SECRET, value: VALUE });
		check("R1 secret created by the person (containers already running)", c.status === 201 && !JSON.stringify(c.body).includes(VALUE), `${c.status}`);
		const l = await api("GET", `/api/acp/projects/${P1}/secrets`);
		check("R1 the list carries the name and never the value", l.status === 200 && JSON.stringify(l.body).includes(SECRET) && !JSON.stringify(l.body).includes(VALUE), `${l.status} ${short(JSON.stringify(l.body), 120)}`);
		const ls = await ask(A1, "st: secret list");
		check("R1 st secret list in a running container sees it", exitOf(ls.text) === 0 && ls.text.includes(SECRET), short(ls.text));
		const h = await ask(A1, `st: secret run --only ${SECRET} -- sh -c "printf %s $${SECRET} | sha256sum"`);
		check("R1 st secret run: the child gets the value (sha256 matches)", exitOf(h.text) === 0 && h.text.includes(sha(VALUE)), short(h.text, 100));
		const p = await ask(A1, `st: secret run --only ${SECRET} -- sh -c "echo valor=$${SECRET}"`);
		check("R1 what the agent prints is stored redacted", p.state === "done" && p.text.includes(`[secreto:${SECRET}]`) && !p.text.includes(VALUE), short(p.text, 120));
		const s = await ask(A1, `st: secret run --only ${SECRET} -- sh -c "st send @${A2} valor-$${SECRET}"`);
		const fwd = await waitFor(async () =>
			((await api("GET", `/api/acp/conversations/${CONV}/feed`)).body?.messages ?? []).find((m) => m.from_id === A1 && m.to_id === A2 && m.kind === "request"),
		);
		check("R1 what the agent st-sends is stored redacted", exitOf(s.text) === 0 && !!fwd && fwd.body.includes(`[secreto:${SECRET}]`) && !fwd.body.includes(VALUE), fwd ? `#${fwd.id} ${short(fwd.body, 80)}` : short(s.text));
		if (fwd) {
			const d = await waitMsg(fwd.id);
			check("R1 …and its recipient answered", d?.state === "done", short(d?.result_text, 80));
			const rep = await waitFor(async () =>
				((await api("GET", `/api/acp/conversations/${CONV}/feed`)).body?.messages ?? []).find((m) => m.kind === "reply" && m.reply_to === fwd.id),
			);
			if (rep) await waitMsg(rep.id);
		}
		const o1 = await ask(C1, "st: secret list", { conv: ctx.conv2 });
		const o2 = await ask(C1, `st: secret run --only ${SECRET} -- sh -c "printf %s $${SECRET} | sha256sum"`, { conv: ctx.conv2 });
		check(
			"R1 an agent of another project: no secrets, and that name is refused",
			exitOf(o1.text) === 0 && /no tiene secretos/.test(o1.text) && exitOf(o2.text) !== 0 && !o2.text.includes(sha(VALUE)),
			`${short(o1.text, 60)} | ${short(o2.text, 80)}`,
		);
		await sleep(3_000); // the last activity batches
		const hits = dbRead(`
			const needle = ${JSON.stringify(VALUE)};
			const hits = {};
			for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) {
				const cols = db.prepare(\`PRAGMA table_info("\${name}")\`).all().map((c) => c.name);
				for (const c of cols) {
					const n = db.prepare(\`SELECT COUNT(*) AS n FROM "\${name}" WHERE instr(CAST("\${c}" AS TEXT), ?) > 0\`).get(needle).n;
					if (n) hits[\`\${name}.\${c}\`] = n;
				}
			}
			const marked = db.prepare("SELECT COUNT(*) AS n FROM agent_messages WHERE instr(COALESCE(body,'') || COALESCE(result_text,''), '[secreto:${SECRET}]') > 0").get().n;
			return { hits, marked };`);
		check("R1 the value is in no column of any table of the lab's database", Object.keys(hits.hits).length === 0, `hits ${JSON.stringify(hits.hits)}; ${hits.marked} message(s) carry [secreto:${SECRET}]`);
		const inFrames = frames.filter((f) => f.includes(VALUE)).length;
		const marked = frames.filter((f) => f.includes(`[secreto:${SECRET}]`)).length;
		check("R1 the value is in no /ws/acp frame of the run", inFrames === 0 && marked > 0, `${frames.length} frames, ${inFrames} with the value, ${marked} with the mark`);
	}

	// ── R2 shared files ──
	if (on("R2")) {
		console.log("── R2 shared files");
		const md = { name: `${PREFIX}-nota.md`, text: `# R2 ${randomUUID()}` };
		const r1 = await ask(A1, `compartí ${md.name}: ${md.text}`);
		const id1 = Number(/\(shared:(\d+)\)/.exec(r1.text)?.[1]);
		check("R2 st share of a .md answers its reference", exitOf(r1.text) === 0 && id1 > 0, short(r1.text, 120));
		const b1 = await A.bytes(`/api/acp/shared/${id1}`);
		const want = Buffer.from(`${md.text}\n`);
		check("R2 the person reads it: same bytes", b1.status === 200 && b1.buf.equals(want), `${b1.status} ${b1.buf.length}B`);
		const hd = (k) => b1.headers.get(k) ?? "";
		check(
			"R2 …as a download (attachment, nosniff, sandbox CSP, text/markdown; charset=utf-8, no-store)",
			/^attachment;/.test(hd("content-disposition")) && hd("x-content-type-options") === "nosniff" && /sandbox/.test(hd("content-security-policy")) && hd("content-type") === "text/markdown; charset=utf-8" && /no-store/.test(hd("cache-control")),
			`${hd("content-type")} | ${hd("content-disposition")}`,
		);
		ctx.shared.push({ id: id1, name: md.name, sha: sha(b1.buf), size: b1.buf.length });
		const png = `${PREFIX}-captura.png`;
		const r2 = await ask(A1, `compartí ${png}: imagen ${randomUUID()}`);
		const id2 = Number(/\(shared:(\d+)\)/.exec(r2.text)?.[1]);
		const meta2 = await api("GET", `/api/acp/shared/${id2}/meta`);
		check("R2 st share of a .png: an image reference, image/png", exitOf(r2.text) === 0 && /!\[[^\]]*\]\(shared:\d+\)/.test(r2.text) && meta2.body?.mime === "image/png", `${short(r2.text, 80)} | ${meta2.body?.mime}`);
		const b2 = await A.bytes(`/api/acp/shared/${id2}`);
		if (b2.status === 200) ctx.shared.push({ id: id2, name: png, sha: sha(b2.buf), size: b2.buf.length });
		const r415 = await ask(A1, `compartí ${PREFIX}-x.exe: hola`);
		check("R2 an unsupported type is refused (415)", exitOf(r415.text) !== 0 && /no admitido|unsupported-type/.test(r415.text), short(r415.text, 120));
		const r413 = await ask(A1, `st: secret run -- sh -c "head -c 26214401 /dev/zero > /tmp/${PREFIX}-big.log && st share /tmp/${PREFIX}-big.log; e=$?; rm -f /tmp/${PREFIX}-big.log; exit $e"`);
		check("R2 a file over 25 MiB is refused (413)", exitOf(r413.text) !== 0 && /supera el tope|too-large/.test(r413.text), short(r413.text, 120));
		if (on("R1")) {
			const r422 = await ask(A1, `st: secret run --only ${SECRET} -- sh -c "printf %s $${SECRET} > /tmp/${PREFIX}-s.txt && st share /tmp/${PREFIX}-s.txt; e=$?; rm -f /tmp/${PREFIX}-s.txt; exit $e"`);
			check("R2 a text file holding a secret's value is refused (422)", exitOf(r422.text) !== 0 && /secreto|contains-secret/.test(r422.text) && !r422.text.includes(VALUE), short(r422.text, 120));
		} else skip("R2 422 contains-secret", "needs R1's secret");
		const same = await ask(A2, `st: shared get ${id1}`);
		check("R2 an agent of the same project reads it (st shared get)", exitOf(same.text) === 0, short(same.text, 120));
		const other = await ask(C1, `st: shared get ${id1}`, { conv: ctx.conv2 });
		const none = await ask(C1, "st: shared get 999999999", { conv: ctx.conv2 });
		check(
			"R2 an agent of another project gets the same refusal as a missing one",
			exitOf(other.text) !== 0 && exitOf(none.text) !== 0 && other.text.replace(/\d+/g, "N").split(" (sesión ACP")[0] === none.text.replace(/\d+/g, "N").split(" (sesión ACP")[0],
			`${short(other.text, 70)} | ${short(none.text, 70)}`,
		);
		const lib = await api("GET", `/api/acp/projects/${P1}/shared`);
		const ids = (lib.body?.items ?? []).map((x) => x.id);
		check("R2 the project's library lists both", lib.status === 200 && ids.includes(id1) && ids.includes(id2), `${lib.status} ${ids.length} item(s)`);
		const lib2 = await api("GET", `/api/acp/projects/${P2}/shared`);
		check("R2 the other project's library does not", lib2.status === 200 && !(lib2.body?.items ?? []).some((x) => x.id === id1 || x.id === id2), `${lib2.status}`);
	}

	// ── R3 attachments ──
	if (on("R3")) {
		console.log("── R3 attachments");
		const f1 = { name: `${PREFIX}-adjunto.txt`, buf: Buffer.from(`adjunto ${randomUUID()}\n`) };
		const noHdr = await A.upload(`/api/acp/shared?conversationId=${CONV}`, f1.name, f1.buf, false);
		check("R3 an upload without X-ST-Upload is refused (403)", noHdr.status === 403, `${noHdr.status} ${JSON.stringify(noHdr.body)}`);
		const u1 = await A.upload(`/api/acp/shared?conversationId=${CONV}`, f1.name, f1.buf);
		check("R3 the person uploads into the topic", u1.status === 201 && u1.body?.projectId === P1 && u1.body?.conversationId === CONV, `${u1.status} #${u1.body?.id}`);
		ctx.shared.push({ id: u1.body.id, name: f1.name, sha: sha(f1.buf), size: f1.buf.length });
		const m1 = await send(A1, "recibí el adjunto", { more: { attachments: [u1.body.id] } });
		const d1 = await waitMsg(m1.id);
		const path1 = `/tmp/st-attach/${m1.id}/${f1.name}`;
		check("R3 the recipient's runner downloaded it before the prompt (path and size)", d1?.state === "done" && (d1.result_text ?? "").includes(`${path1} ${f1.buf.length}B`), short(d1?.result_text, 200));
		const f2 = { name: `${PREFIX}-equipo.csv`, buf: Buffer.from(`a,b\n${randomUUID()},2\n`) };
		const u2 = await A.upload(`/api/acp/shared?conversationId=${CONV}`, f2.name, f2.buf);
		ctx.shared.push({ id: u2.body?.id, name: f2.name, sha: sha(f2.buf), size: f2.buf.length });
		const t = await api("POST", "/api/acp/messages", { team: true, body: "adjunto para el equipo", conversationId: CONV, clientId: randomUUID(), attachments: [u2.body?.id] });
		const team = t.body?.messages ?? [];
		check("R3 a team post with an attachment: one message per agent of the project", t.status === 201 && team.length === 2, `${t.status} ${team.map((m) => `@${m.to_id}#${m.id}`).join(" ")}`);
		for (const m of team) {
			const d = await waitMsg(m.id);
			check(`R3 @${m.to_id} got it at /tmp/st-attach/${m.id}/ with its size`, d?.state === "done" && (d.result_text ?? "").includes(`/tmp/st-attach/${m.id}/${f2.name} ${f2.buf.length}B`), short(d?.result_text, 200));
		}
		const other = await ask(C1, `st: shared get ${u2.body?.id}`, { conv: ctx.conv2 });
		check("R3 an agent of another project cannot read the attachment", exitOf(other.text) !== 0, short(other.text, 100));
	}

	// ── R4 backup and restore with .shared ──
	if (on("R4")) {
		console.log("── R4 backup and restore with .shared");
		if (ctx.shared.length < 2) {
			for (const n of [1, 2]) {
				const f = { name: `${PREFIX}-r4-${n}.txt`, buf: Buffer.from(`r4 ${randomUUID()}\n`) };
				const u = await A.upload(`/api/acp/shared?conversationId=${CONV}`, f.name, f.buf);
				if (u.status === 201) ctx.shared.push({ id: u.body.id, name: f.name, sha: sha(f.buf), size: f.buf.length });
			}
		}
		const rootA = env.ROOT_A ?? sh(`docker exec ${BACKEND} printenv WORKSPACE_ROOT`).out.trim();
		const rootB = env.ROOT_B ?? sh(`docker exec ${B_C} printenv WORKSPACE_ROOT`).out.trim();
		const stamp = new Date().toISOString().replace(/[-:.]/g, "");
		const vars = (name) => ({ dir: `${rootA}/.backups/${name}`, dirB: `${rootB}/.backups/${name}`, rootA, rootB, name });
		const T = {
			backup: env.BACKUP_CMD ?? `docker exec -w /app ${BACKEND} npm run -s backup -- {dir}`,
			cat: env.CAT_CMD ?? `docker exec ${BACKEND} cat {dir}/manifest.json`,
			rm: env.RM_STORE_CMD ?? `docker exec ${BACKEND} rm {rootA}/.shared/{sha}`,
			copy: env.COPY_CMD ?? `docker exec ${B_C} mkdir -p {rootB}/.backups && docker cp ${BACKEND}:{dir} - | docker cp - ${B_C}:{rootB}/.backups/`,
			restore:
				env.RESTORE_CMD ??
				`docker run --rm --volumes-from ${B_C} --env-file <(docker inspect -f '{{range .Config.Env}}{{println .}}{{ end }}' ${B_C}) $(docker inspect -f '{{.Config.Image}}' ${B_C}) npm run -s restore -- {dirB} --force`,
			start: env.START_B_CMD ?? `docker start ${B_C}`,
			stop: env.STOP_B_CMD ?? `docker stop ${B_C}`,
		};
		const v1 = vars(`rbc-${PREFIX}-${stamp}-1`);
		const bk1 = sh(fill(T.backup, v1));
		const line1 = bk1.out.split("\n").find((l) => /shared files:/.test(l)) ?? "";
		const m1 = bk1.code === 0 ? JSON.parse(sh(fill(T.cat, v1)).stdout || "{}") : {};
		// A reused lab may already lack files of earlier runs: only this run's count.
		const missing1 = m1.shared?.missing ?? [];
		check(
			"R4 backup 1 carries .shared (shared.tar.gz) with every file of this run",
			bk1.code === 0 && m1.shared?.fileCount >= ctx.shared.length && ctx.shared.every((f) => !missing1.includes(f.sha)),
			`${short(line1, 120)} | fileCount ${m1.shared?.fileCount}, missing ${missing1.length} (of earlier runs)`,
		);
		const gone = ctx.shared[0];
		const rm = sh(fill(T.rm, { ...v1, sha: gone.sha }));
		const miss = await api("GET", `/api/acp/shared/${gone.id}`);
		check("R4 a file removed from the store reads 404 content-missing", rm.code === 0 && miss.status === 404 && miss.body?.error === "content-missing", `${rm.code} ${short(rm.out, 80)} | ${miss.status} ${JSON.stringify(miss.body)}`);
		const v2 = vars(`rbc-${PREFIX}-${stamp}-2`);
		const bk2 = sh(fill(T.backup, v2));
		const line2 = bk2.out.split("\n").find((l) => /shared files:/.test(l)) ?? "";
		const m2 = bk2.code === 0 ? JSON.parse(sh(fill(T.cat, v2)).stdout || "{}") : {};
		check("R4 backup 2 succeeds and lists it in manifest.shared.missing", bk2.code === 0 && (m2.shared?.missing ?? []).includes(gone.sha) && ctx.shared.every((f) => f === gone || !(m2.shared?.missing ?? []).includes(f.sha)), `${short(line2, 120)} | missing ${(m2.shared?.missing ?? []).length}`);
		const cp = sh(fill(T.copy, v2));
		check("R4 backup 2 copied to lab B", cp.code === 0, short(cp.out) || "ok");
		const stop = sh(fill(T.stop, v2));
		const rs = sh(fill(T.restore, v2));
		const said = rs.out.split("\n").filter((l) => /shared/.test(l)).map((l) => short(l, 140)).join(" | ");
		check("R4 restore into lab B (stopped, --force)", stop.code === 0 && rs.code === 0, `${said || short(rs.out.trim().split("\n").slice(-2).join(" | "), 240)}`);
		const st = sh(fill(T.start, v2));
		const up = st.code === 0 && (await waitFor(async () => (await fetch(`${LAB_B_ST}/api/auth/status`).catch(() => null))?.ok, 120_000, 2_000));
		check("R4 lab B up after the restore", !!up, short(st.out) || "ok");
		if (up) {
			const B = client(LAB_B_ST, false);
			for (const f of ctx.shared) {
				const b = await B.bytes(`/api/acp/shared/${f.id}`);
				if (f === gone) {
					let j = null;
					try {
						j = JSON.parse(b.buf.toString());
					} catch {}
					check(`R4 lab B: #${f.id} (missing at backup) answers 404 content-missing`, b.status === 404 && j?.error === "content-missing", `${b.status} ${b.buf.toString().slice(0, 60)}`);
				} else check(`R4 lab B: #${f.id} reads back with the same sha256`, b.status === 200 && sha(b.buf) === f.sha && b.buf.length === f.size, `${b.status} ${b.buf.length}B`);
			}
		}
		const stop2 = sh(fill(T.stop, v2));
		check("R4 lab B stopped after the comparison", stop2.code === 0, short(stop2.out) || "ok");
		console.log(`R4 backups left in lab A: ${v1.dir} ${v2.dir} (lab data, remove with the lab)`);
	}

	// ── R5 push preferences ──
	if (on("R5")) {
		console.log("── R5 push preferences");
		const status = await api("GET", "/api/push/status");
		const ep = `https://fcm.googleapis.com/fcm/send/rbc-lab-${PREFIX}-${randomUUID()}`;
		const noEp = await api("POST", "/api/push/preferences", {});
		const unknown = await api("POST", "/api/push/preferences", { endpoint: ep });
		check("R5 preferences: no endpoint 400, someone else's / unknown endpoint 404", noEp.status === 400 && unknown.status === 404, `${noEp.status} ${unknown.status}`);
		if (status.body?.enabled !== true) {
			skip("R5 subscription and kinds", "Web Push is not configured in this lab (no VAPID_*): no subscription can be stored, nothing is sent");
		} else {
			const keys = { p256dh: Buffer.from(randomBytes(65)).toString("base64url"), auth: randomBytes(16).toString("base64url") };
			const sub = await api("POST", "/api/push/subscribe", { endpoint: ep, keys });
			const r0 = await api("POST", "/api/push/preferences", { endpoint: ep });
			check("R5 a new subscription has every kind on", sub.status === 204 && r0.status === 200 && Object.values(r0.body ?? {}).every((v) => v === true), `${sub.status} ${r0.status} ${JSON.stringify(r0.body)}`);
			const p = await api("PATCH", "/api/push/preferences", { endpoint: ep, question: false, goal: false });
			const r1 = await api("POST", "/api/push/preferences", { endpoint: ep });
			check("R5 PATCH turns two kinds off and the read agrees", p.status === 200 && r1.body?.question === false && r1.body?.goal === false && r1.body?.uncertain === true, JSON.stringify(r1.body));
			const bad = await api("PATCH", "/api/push/preferences", { endpoint: ep, nope: true });
			const badV = await api("PATCH", "/api/push/preferences", { endpoint: ep, question: "no" });
			check("R5 an unknown kind or a non-boolean is refused (400)", bad.status === 400 && badV.status === 400, `${bad.status} ${badV.status}`);
			const del = await api("DELETE", "/api/push/subscribe", { endpoint: ep });
			const after = await api("POST", "/api/push/preferences", { endpoint: ep });
			check("R5 the test subscription is removed", del.status === 204 && after.status === 404, `${del.status} ${after.status}`);
		}
	}

	// ── R6 trigger v36 ──
	if (on("R6")) {
		console.log("── R6 archiving a project archives its topics (v36 trigger)");
		const p = await project(`RBC trigger ${PREFIX}`);
		const t1 = await topic(p, `R6 ${PREFIX} 1`);
		const t2 = await topic(p, `R6 ${PREFIX} 2`);
		const a = await api("DELETE", `/api/projects/${p}`);
		created.projects = created.projects.filter((x) => x !== p);
		const r = dbRead(`
			const trg = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'trigger' AND name = 'trg_conversations_project_archive'").get().n;
			const p = db.prepare("SELECT archived_at FROM projects WHERE project_id = ?").get(${JSON.stringify(p)});
			const ts = db.prepare("SELECT archived_at FROM conversations WHERE id IN (?, ?)").all(${JSON.stringify(t1)}, ${JSON.stringify(t2)});
			return { trg, project: p?.archived_at ?? null, topics: ts.map((t) => t.archived_at) };`);
		// projects.archived_at is `datetime('now')` (UTC, no suffix, seconds); the trigger
		// writes ISO with ms: the same instant within the second.
		const pAt = r.project ? Date.parse(`${r.project.replace(" ", "T")}Z`) : Number.NaN;
		check(
			"R6 the archive archived both topics in the same statement (same time as the project)",
			a.status < 300 && r.trg === 1 && r.topics.length === 2 && r.topics.every((x) => x && x === r.topics[0] && Math.abs(Date.parse(x) - pAt) < 1_000),
			`${a.status} trigger=${r.trg} project=${r.project} topics=${JSON.stringify(r.topics)}`,
		);
	}
}

async function cleanup() {
	if (env.KEEP === "1") {
		console.log(`kept (KEEP=1): projects ${created.projects.join(" ")}, sessions ${created.sessions.join(" ")}`);
		return;
	}
	ws?.close();
	// Nothing of this run in Pendientes: it opens no question and interrupts nothing; checked.
	const inbox = (await api("GET", "/api/acp/inbox")).body;
	const mine = (n) => typeof n === "string" && n.startsWith(`${PREFIX}-`);
	const left = [...(inbox?.action?.questions ?? []).filter((q) => mine(q.agent)), ...(inbox?.action?.interrupted ?? []).filter((m) => mine(m.from_id) || mine(m.to_id))];
	check("nothing of this run in Pendientes (questions, interruptions)", left.length === 0, `${left.length} left`);
	for (const s of created.sessions) {
		const d = await api("DELETE", `/api/sessions/${s}?hard=true`);
		check(`test session ${s.slice(0, 8)} removed`, d.status < 300, String(d.status));
	}
	for (const p of created.projects) {
		const a = await api("DELETE", `/api/projects/${p}`);
		check(`test project ${p.slice(0, 8)} archived`, a.status < 300, String(a.status));
	}
	if (created.projects.length) {
		const r = dbRead(`
			const ids = ${JSON.stringify(created.projects)};
			return db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE archived_at IS NULL AND project_id IN (SELECT value FROM json_each(?))").get(JSON.stringify(ids)).n;`);
		check("no live topic of this run is left (archived with its project)", r === 0, `${r} live`);
	}
}

main()
	.catch((err) => {
		failures++;
		console.log(`FAIL [${at()}] aborted: ${scrub(err.message)}`);
	})
	.then(() =>
		cleanup().catch((err) => {
			failures++;
			console.log(`FAIL [${at()}] cleanup aborted: ${scrub(err.message)}`);
		}),
	)
	.finally(() => {
		console.log(failures ? `${failures} FAILED` : "ALL PASS");
		process.exit(failures ? 1 : 0);
	});
