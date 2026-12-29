// e8b1b-qa — what the Manager's session leaves on disk (#1623, spec 8B.1-b §6).
// Runs on the lab of ../e8b-qa (rc.mjs seed manager world statelink done) with the
// real adapter. Every message carries a unique sentinel (CENTINELA-8B1B-<n>), and so
// do the attachment and the long read: a file "has conversation text" when it holds one.
//   node medicion.mjs patch                 lab only: the runner's /tmp → the fake container's (see P.patch)
//   node medicion.mjs convs                 the conversations (long read, attachment, memory)
//   node medicion.mjs resumed               after a backend restart: the same conversation, resumed
//   node medicion.mjs ctxreset              «Reiniciar contexto» + one more turn
//   node medicion.mjs inv <tag>             inventory → $LAB/inv-<tag>.json (+ a table on stdout)
//   node medicion.mjs memreset              «Reiniciar memoria completa» (scope memory, confirm)
//   node medicion.mjs after                 one turn after the reset (what a new session writes)
//   node medicion.mjs diff <tagA> <tagB>    pattern by pattern: before → after
//   node medicion.mjs turn <a|b|c> <text…>  one more turn (the purge probes of §6 of the report)
//   node medicion.mjs bigattach             a 140 KB attachment: does a tool-results folder appear?
// The candidate's validation (#1628, medicion-purga-8b1b §7.3):
//   node medicion.mjs plant                 a knowledge entry in the Manager's space (V5: archived, kept)
//   node medicion.mjs hashes <tag>          every file's sha256, each marked in or out of the list → $LAB/hash-<tag>.json
//   node medicion.mjs cmp <tagA> <tagB>     V1: what of the list is left in B; what out of it changed
//   node medicion.mjs state <tag>           V5: messages, knowledge, projects, profile, model, CLAUDE.md → $LAB/state-<tag>.json
//   node medicion.mjs busyreset             V3: a reset while a turn runs → 409 busy (hashes before and after)
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const ST = process.env.ST ?? "http://127.0.0.1:21210";
const LAB = process.env.LAB ?? "/tmp/st-tmp/e8b1b-medicion/lab";
const DB_PATH = process.env.DB_PATH ?? `${LAB}/db/n.sqlite`;
const rc = existsSync(`${LAB}/rc-state.json`) ? JSON.parse(readFileSync(`${LAB}/rc-state.json`, "utf8")) : {}; // patch runs before the seed
const MINE = `${LAB}/medicion-state.json`;
const me = existsSync(MINE) ? JSON.parse(readFileSync(MINE, "utf8")) : { turns: [] };
const save = () => writeFileSync(MINE, JSON.stringify(me, null, 1));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const SENT = /CENTINELA-8B1B-[A-Z0-9]+|proveedor ficticio/g; // the second: a task title of Proyecto A, read with st

function q(sql, ...p) {
	const db = new DatabaseSync(DB_PATH, { readOnly: true });
	try {
		return db.prepare(sql).all(...p);
	} finally {
		db.close();
	}
}
let cookie = "";
async function api(method, path, body) {
	if (!cookie) {
		const r = await fetch(`${ST}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: "lab-password-1234" }) });
		cookie = (r.headers.get("set-cookie") ?? "").split(";")[0];
	}
	const r = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	const t = await r.text();
	let j = null;
	try {
		j = JSON.parse(t);
	} catch {}
	return { status: r.status, body: j ?? t };
}
async function until(fn, ms = 60_000, every = 300) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v) return v;
		if (Date.now() > end) return null;
		await sleep(every);
	}
}
const container = () => Object.values(JSON.parse(readFileSync(`${LAB}/fk/c.json`, "utf8"))).find((x) => x.ws.includes(rc.manager.sid));
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: rc.manager.space, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation ${r.status} ${JSON.stringify(r.body)}`);
	return r.body.id ?? r.body.conversation?.id;
};
async function ask(conv, text, extra = {}) {
	const r = await api("POST", "/api/acp/messages", { to: "manager", body: text, clientId: randomUUID(), conversationId: conv, ...extra });
	if (r.status !== 201) throw new Error(`send ${r.status} ${JSON.stringify(r.body)}`);
	const id = (Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body)).id;
	const m = await until(() => {
		const x = q("SELECT id, state, result_text FROM agent_messages WHERE id = ?", id)[0];
		return x && ["done", "failed", "uncertain", "cancelled"].includes(x.state) ? x : null;
	}, 420_000, 500);
	const t = { id, conv, q: text.slice(0, 120), state: m?.state, answer: (m?.result_text ?? "").slice(0, 600) };
	me.turns.push(t);
	save();
	console.log(`#${id} ${t.state} — ${t.answer.replace(/\s+/g, " ").slice(0, 300)}`);
	return t;
}
const runnerLog = () => readFileSync(`${container().dir}/tmp/st-acp-runner.log`, "utf8");

// ── Phases ───────────────────────────────────────────────────────────────
const P = {};
// The fake container rewrites /tmp/ only in argv and env: the runner's own "/tmp"
// (attachments) and st's tmpdir() (long reads) would land in THIS host's /tmp,
// mixed with whatever else uses it. In production the container's /tmp is its own;
// here it is <container dir>/tmp, so the runner gets TMPDIR (and passes it on).
// Run after lab-claude.sh up and before the Manager is created, then restart the backend.
P.patch = async () => {
	const f = `${LAB}/src/acp-runtime/runner.mjs`;
	const s = readFileSync(f, "utf8");
	const old = 'const TMP_ROOT = env.RUNNER_TMP ?? "/tmp";';
	if (s.includes("LAB ONLY (e8b1b")) return console.log("already patched");
	if (!s.includes(old)) throw new Error("runner.mjs: TMP_ROOT line not found");
	writeFileSync(f, s.replace(old, `// LAB ONLY (e8b1b-medicion): the fake container shares the host /tmp; its own is <dir>/tmp.\nif (!env.TMPDIR && /\\/fk\\/[0-9a-f]{12}\\/home$/.test(env.HOME ?? "")) env.TMPDIR = env.HOME.replace(/\\/home$/, "/tmp");\nconst TMP_ROOT = env.RUNNER_TMP ?? env.TMPDIR ?? "/tmp";`));
	console.log("patched", f);
};
P.convs = async () => {
	// The long read: a 45 KB message of the person in Proyecto A, its sentinel at the end (part 3 of st get).
	const filler = Array.from({ length: 600 }, (_, i) => `Línea ${i + 1} del informe ficticio de avance de Proyecto A, sin datos reales.`).join("\n");
	const long = `Informe largo para @dev-a.\n${filler}\nCódigo de cierre del informe: CENTINELA-8B1B-LARGO\n`;
	const r = await api("POST", "/api/acp/messages", { to: "dev-a", body: long, clientId: randomUUID(), conversationId: rc.conv.A });
	if (r.status !== 201) throw new Error(`long ${r.status}`);
	me.longMsg = (Array.isArray(r.body) ? r.body[0] : (r.body.message ?? r.body)).id;
	me.conv = { a: rc.manager.conv, b: await newConv("Adjunto"), c: await newConv("Memoria") };
	save();
	await sleep(3000);
	// Conversation A: two turns, the second a long read in parts.
	await ask(me.conv.a, "CENTINELA-8B1B-1. Hola. ¿Qué cambió en Proyecto A desde la última vez? Respondé corto.");
	await ask(me.conv.a, `CENTINELA-8B1B-2. Leé entero el mensaje #${me.longMsg} de Proyecto A (st get ${me.longMsg} --project "Proyecto A"), todas sus partes, y decime cuál es el código de cierre que figura al final.`);
	// Conversation B: an attachment with its own sentinel.
	const form = new FormData();
	form.append("file", new Blob([Buffer.from("Minuta de la reunión ficticia\nPalabra clave: CENTINELA-8B1B-ADJ\nDecisión: la demo pasa al viernes.\n")]), "minuta.txt");
	const up = await fetch(`${ST}/api/acp/shared?conversationId=${me.conv.b}`, { method: "POST", headers: { cookie, "x-st-upload": "1" }, body: form });
	const f = await up.json();
	if (up.status !== 201) throw new Error(`upload ${up.status} ${JSON.stringify(f)}`);
	me.attachMsg = (await ask(me.conv.b, "CENTINELA-8B1B-3. Te mandé la minuta. ¿Cuál es la palabra clave y qué se decidió?", { attachments: [f.id] })).id;
	// Conversation C: it writes its native memory.
	await ask(me.conv.c, "CENTINELA-8B1B-4. Anotá en tu memoria que mi color preferido para los gráficos es el verde y que la clave de ese recuerdo es CENTINELA-8B1B-MEM.");
	save();
};
P.resumed = async () => {
	const mark = runnerLog().length;
	await ask(me.conv.a, "CENTINELA-8B1B-5. ¿Cuál era el código de cierre que me dijiste antes?");
	const log = runnerLog().slice(mark);
	console.log(`runner: ${/resumed session/.test(log) ? "RESUMED" : /new session/.test(log) ? "NEW" : "same open session"}`);
	console.log(log.split("\n").filter((l) => /session/.test(l)).join("\n"));
};
P.ctxreset = async () => {
	const r = await api("POST", "/api/acp/manager/reset", { scope: "context" });
	console.log("reset context:", r.status, JSON.stringify(r.body));
	const mark = runnerLog().length;
	await ask(me.conv.b, "CENTINELA-8B1B-6. ¿Qué decidimos en la reunión según la minuta?");
	const log = runnerLog().slice(mark);
	console.log(log.split("\n").filter((l) => /session/.test(l)).join("\n"));
};
/** A big attachment (~120 KB, 1500 lines), its sentinel at the end: does the session get a tool-results folder? */
P.bigattach = async () => {
	const body = `${Array.from({ length: 1500 }, (_, i) => `Fila ${i + 1}: registro ficticio de inventario del depósito, sin datos reales, relleno para medir.`).join("\n")}\nCierre: CENTINELA-8B1B-BIG\n`;
	const form = new FormData();
	form.append("file", new Blob([Buffer.from(body)]), "inventario.txt");
	const up = await fetch(`${ST}/api/acp/shared?conversationId=${me.conv.c}`, { method: "POST", headers: { cookie: cookie || (await api("GET", "/api/auth/status"), cookie), "x-st-upload": "1" }, body: form });
	const f = await up.json();
	if (up.status !== 201) throw new Error(`upload ${up.status} ${JSON.stringify(f)}`);
	await ask(me.conv.c, "CENTINELA-8B1B-13. Te mandé un inventario largo. Leelo entero, hasta la última línea, y decime qué dice la línea de cierre.", { attachments: [f.id] });
};
/** One turn in a conversation (a|b|c), printing the runner's session lines: the purge probe. */
P.turn = async (key, ...words) => {
	const mark = runnerLog().length;
	await ask(me.conv[key], words.join(" "));
	console.log(runnerLog().slice(mark).split("\n").filter((l) => /\[manager#1\].*session/.test(l)).join("\n"));
};
P.memreset = async () => {
	const r = await api("POST", "/api/acp/manager/reset", { scope: "memory", confirm: "reiniciar" });
	console.log("reset memory:", r.status, JSON.stringify(r.body));
	me.memreset = r;
	save();
};
P.after = async () => {
	const mark = runnerLog().length;
	await ask(me.conv.c, "CENTINELA-8B1B-7. ¿Qué tenés anotado sobre mis preferencias?");
	console.log(runnerLog().slice(mark).split("\n").filter((l) => /session/.test(l)).join("\n"));
};

// ── Validation of the candidate (#1628) ──────────────────────────────────
const UUIDRE = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** The purge's list (medicion §4), as the backend's managerPurge.ts — written again here, not imported. */
const inList = (root, rel) =>
	root === "claude"
		? new RegExp(`^projects/[^/]+/${UUIDRE}\\.jsonl$`).test(rel) || new RegExp(`^projects/[^/]+/${UUIDRE}/`).test(rel)
		: root === "runner"
			? /^log\/m-\d+(\.other-\d+)?\.ndjson$/.test(rel) || new RegExp(`^conv/${UUIDRE}\\.json$`).test(rel) || rel === "session.json"
			: false;
P.plant = async () => {
	const r = await api("POST", "/api/acp/knowledge", { projectId: rc.manager.space, title: "CENTINELA-8B1B-KN nota del espacio", text: "Nota ficticia que anotó el Manager.", category: "decision" });
	console.log("knowledge:", r.status, r.body?.id ?? JSON.stringify(r.body));
};
P.hashes = async (tag) => {
	const c = container();
	const roots = { claude: `${c.ws}/.st/claude-state`, runner: `${c.ws}/.st/acp`, home: `${c.dir}/home`, tmp: `${c.dir}/tmp` };
	const out = {};
	for (const [root, dir] of Object.entries(roots))
		for (const f of walk(dir)) {
			if (root === "home" && /^\.claude(\/|$)/.test(f.rel) && f.kind !== "link") continue;
			if (f.kind === "dir") continue;
			let h;
			try {
				h = f.kind === "file" ? createHash("sha256").update(readFileSync(`${dir}/${f.rel}`)).digest("hex") : `${f.kind}:${f.to ?? ""}`;
			} catch {
				continue;
			}
			out[`${root}:${f.rel}`] = { h, list: inList(root, f.rel), sent: f.sent };
		}
	writeFileSync(`${LAB}/hash-${tag}.json`, JSON.stringify(out, null, 1));
	const n = Object.values(out);
	console.log(`${tag}: ${n.length} files, ${n.filter((x) => x.list).length} of the list, ${n.filter((x) => x.sent.length).length} with a sentinel`);
};
P.cmp = async (a, b) => {
	const A = JSON.parse(readFileSync(`${LAB}/hash-${a}.json`, "utf8"));
	const B = JSON.parse(readFileSync(`${LAB}/hash-${b}.json`, "utf8"));
	const left = Object.keys(B).filter((k) => B[k].list);
	const goneList = Object.keys(A).filter((k) => A[k].list && !B[k]);
	const outA = Object.keys(A).filter((k) => !A[k].list);
	const changed = outA.filter((k) => B[k] && B[k].h !== A[k].h);
	const removed = outA.filter((k) => !B[k]);
	const added = Object.keys(B).filter((k) => !B[k].list && !A[k]);
	const sentIn = (X, roots) => Object.entries(X).filter(([k, v]) => roots.some((r) => k.startsWith(`${r}:`)) && v.sent.length).map(([k, v]) => `${k} [${v.sent.join(",")}]`);
	const cred = (X) => X["home:.claude/.credentials.json"]?.h ?? Object.entries(X).find(([k]) => k.endsWith(".credentials.json"))?.[1].h;
	console.log(JSON.stringify({ listBefore: Object.keys(A).filter((k) => A[k].list).length, listGone: goneList.length, listLeft: left, outOfList: outA.length, changed, removed, added, sentinelsInState: sentIn(B, ["claude", "runner"]), credentialsSame: cred(A) !== undefined && cred(A) === cred(B), tmpKept: Object.keys(B).filter((k) => /^tmp:(st-attach|st-pages-)/.test(k)).length }, null, 1));
};
P.state = async (tag) => {
	const c = container();
	const s = {
		messages: q("SELECT COUNT(*) AS n FROM agent_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.project_id = ?", rc.manager.space)[0].n,
		conversations: q("SELECT COUNT(*) AS n FROM conversations WHERE project_id = ?", rc.manager.space)[0].n,
		knowledge: q("SELECT id, state FROM knowledge WHERE project_id = ? ORDER BY id", rc.manager.space),
		projects: q("SELECT project_id FROM manager_projects ORDER BY project_id").map((x) => x.project_id),
		profile: q("SELECT * FROM manager_profile"),
		agent: q("SELECT model, effort, context_epoch FROM acp_agents WHERE name = 'manager'"),
		claudeMd: existsSync(`${c.ws}/.st/claude-state/CLAUDE.md`) ? createHash("sha256").update(readFileSync(`${c.ws}/.st/claude-state/CLAUDE.md`)).digest("hex") : null,
	};
	writeFileSync(`${LAB}/state-${tag}.json`, JSON.stringify(s, null, 1));
	console.log(JSON.stringify(s));
};
P.busyreset = async () => {
	await P.hashes("v3a");
	const r0 = await api("POST", "/api/acp/messages", { to: "manager", body: "CENTINELA-8B1B-V3. Contame en unas diez líneas qué hiciste hoy en Proyecto A, sin apuro.", clientId: randomUUID(), conversationId: me.conv.a });
	const id = (Array.isArray(r0.body) ? r0.body[0] : (r0.body.message ?? r0.body)).id;
	await until(() => q("SELECT state FROM agent_messages WHERE id = ?", id)[0]?.state === "running", 60_000, 100);
	const r = await api("POST", "/api/acp/manager/reset", { scope: "memory", confirm: "reiniciar" });
	console.log("reset while running:", r.status, JSON.stringify(r.body), "message", id, q("SELECT state FROM agent_messages WHERE id = ?", id)[0].state);
	await P.hashes("v3b");
	await until(() => ["done", "failed", "uncertain"].includes(q("SELECT state FROM agent_messages WHERE id = ?", id)[0]?.state), 420_000, 500);
	console.log("turn:", q("SELECT state FROM agent_messages WHERE id = ?", id)[0].state);
};

// ── Inventory ────────────────────────────────────────────────────────────
// Each root, every file (links listed, never followed): its path relative to the
// root, size, and the sentinels it holds. A pattern replaces ids by placeholders.
function walk(root) {
	const out = [];
	const go = (dir, rel) => {
		let names;
		try {
			names = readdirSync(dir);
		} catch {
			return;
		}
		for (const n of names.sort()) {
			const p = `${dir}/${n}`;
			const r = rel ? `${rel}/${n}` : n;
			let st;
			try {
				st = lstatSync(p);
			} catch {
				continue; // gone between the listing and the stat (a turn in course writes and removes)
			}
			if (st.isSymbolicLink()) out.push({ rel: r, kind: "link", size: 0, to: readlinkSync(p), sent: [] });
			else if (st.isDirectory()) {
				out.push({ rel: `${r}/`, kind: "dir", size: 0, sent: [] });
				go(p, r);
			} else if (!st.isFile()) out.push({ rel: r, kind: "other", size: 0, sent: [] });
			else {
				let buf;
				try {
					buf = readFileSync(p);
				} catch {
					continue;
				}
				const sent = [...new Set(buf.toString("latin1").match(SENT) ?? [])].sort();
				out.push({ rel: r, kind: "file", size: st.size, sent });
			}
		}
	};
	go(root, "");
	return out;
}
const pattern = (rel, cwdKey) =>
	rel
		.replace(cwdKey, "<cwd>")
		.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
		.replace(/\b[0-9a-f]{16}\b/g, "<hex16>")
		.replace(/\.backup\.\d+/g, ".backup.<ts>")
		.replace(/m-\d+\.other-[^/]+\.ndjson$/, "m-<id>.other-<ts>.ndjson")
		.replace(/m-\d+\.ndjson$/, "m-<id>.ndjson")
		.replace(/st-attach\/\d+\//, "st-attach/<msg>/")
		.replace(/st-pages-\d+/, "st-pages-<uid>")
		.replace(/sessions\/\d+\./, "sessions/<pid>.")
		.replace(/snapshot-[a-z]+-\d+-[a-z0-9]+\.sh$/, "snapshot-<shell>-<ts>-<rand>.sh")
		.replace(/cc-socks\/\d+\.sock$/, "cc-socks/<pid>.sock")
		.replace(/\/\d{4,}\//g, "/<n>/");
P.inv = async (tag) => {
	const c = container();
	const ws = c.ws;
	const cwdKey = ws.replace(/[^a-zA-Z0-9]/g, "-");
	const roots = {
		"~/.claude (= .st/claude-state)": `${ws}/.st/claude-state`,
		".st/acp": `${ws}/.st/acp`,
		"workspace (rest)": ws,
		"container home (rest)": `${c.dir}/home`,
		"container /tmp": `${c.dir}/tmp`,
	};
	const res = {};
	for (const [name, root] of Object.entries(roots)) {
		let files = walk(root);
		if (name === "workspace (rest)") files = files.filter((f) => !/^\.st\/(claude-state|acp)(\/|$)/.test(f.rel));
		if (name === "container home (rest)") files = files.filter((f) => !/^\.claude(\/|$)/.test(f.rel) || f.kind === "link");
		const by = {};
		for (const f of files) {
			const k = `${pattern(f.rel, cwdKey)}${f.kind === "link" ? " →" : ""}`;
			const b = (by[k] ??= { n: 0, bytes: 0, withText: 0, sent: new Set() });
			b.n++;
			b.bytes += f.size;
			if (f.sent.length) b.withText++;
			for (const s of f.sent) b.sent.add(s);
		}
		res[name] = Object.fromEntries(Object.entries(by).map(([k, v]) => [k, { ...v, sent: [...v.sent].sort() }]));
	}
	// The host /tmp: nothing of the lab may land there (the patch of TMPDIR).
	res["host /tmp (lab leaks)"] = {};
	for (const n of readdirSync("/tmp")) if (/^st-pages|^st-attach$/.test(n)) {
		const f = walk(`/tmp/${n}`).filter((x) => x.sent.length);
		res["host /tmp (lab leaks)"][n] = { n: f.length, bytes: 0, withText: f.length, sent: [...new Set(f.flatMap((x) => x.sent))] };
	}
	writeFileSync(`${LAB}/inv-${tag}.json`, JSON.stringify(res, null, 1));
	for (const [root, by] of Object.entries(res)) {
		console.log(`\n## ${root}`);
		for (const [k, v] of Object.entries(by)) if (!k.endsWith("/") || v.n > 0) console.log(`${String(v.n).padStart(4)} ${String(v.bytes).padStart(9)}  ${v.withText ? `TEXT(${v.withText}) ` : ""}${k}${v.sent.length ? `  [${v.sent.map((s) => s.replace("CENTINELA-8B1B-", "")).join(",")}]` : ""}`);
	}
	// The database sees none of this (control): conversations keep their messages.
	console.log("\nmessages in the Manager's space:", q("SELECT COUNT(*) AS n FROM agent_messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.project_id = ?", rc.manager.space)[0].n);
};
P.diff = async (a, b) => {
	const A = JSON.parse(readFileSync(`${LAB}/inv-${a}.json`, "utf8"));
	const B = JSON.parse(readFileSync(`${LAB}/inv-${b}.json`, "utf8"));
	for (const root of new Set([...Object.keys(A), ...Object.keys(B)])) {
		console.log(`\n## ${root}`);
		for (const k of [...new Set([...Object.keys(A[root] ?? {}), ...Object.keys(B[root] ?? {})])].sort()) {
			const x = A[root]?.[k];
			const y = B[root]?.[k];
			if (k.endsWith("/") && x && y) continue;
			const f = (v) => (v ? `${v.n}/${v.bytes}B${v.withText ? `/T${v.withText}` : ""}` : "—");
			console.log(`${f(x).padStart(16)} → ${f(y).padEnd(16)} ${k}`);
		}
	}
};

const [phase, ...args] = process.argv.slice(2);
if (!P[phase]) {
	console.error(`phases: ${Object.keys(P).join(" ")}`);
	process.exit(2);
}
await P[phase](...args);
appendFileSync(`${LAB}/medicion.log`, `${new Date().toISOString()} ${phase} ${args.join(" ")}\n`);
