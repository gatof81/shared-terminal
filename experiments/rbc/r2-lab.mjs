#!/usr/bin/env node
// r2-lab.mjs — lab checks of Release 2 (integration/ux-r2: Files phase 1, Adjuntos II)
// against a running Shared Terminal, API only. Sections:
//   F  Files writes inside the session container (#895): save with baseHash / stale,
//      create, rename, delete, upload into a folder, batches; the denylist (rename
//      `.config`, delete a tree holding `.git`); a stopped session ⇒ 409
//      session-not-running, back after /start.
//   S  Search by name and the tar.gz download: check=1, the archive extracts with the
//      same bytes, 413 over the limit (a sparse file), 429 while a download is in
//      course (one per person), restricted entries never listed nor archived.
//   C  CSRF: without `X-ST-Upload: 1` ⇒ 403 on POST /sessions/:id/files and fs/upload;
//      with it ⇒ 201.
//   V  Adjuntos II: a video of VIDEO_MB−1 KiB (default 95) goes in, one byte past the
//      cap is 413 (maxBytes says the cap), a non-video past 25 MiB is 413, a UTF-8 name
//      survives (folded); the library's filters, facets and space; delete / restore in
//      batch; «Liberar espacio» (collect: dry run = write; with ACP_SHARED_RETAIN_DAYS=0
//      in the lab it frees what was deleted, else it frees nothing).
//      Also prints (INFO, no verdict) what DELETE /api/acp/shared/:id answers: the
//      route the frontend published before Release 2 uses.
//
// Needs Node ≥ 22. Run:
//   ST=http://127.0.0.1:3171 LAB_LOGIN=1 BACKEND=rbc-backend node r2-lab.mjs
// Variables (defaults in brackets):
//   ST [http://127.0.0.1:3171] (loopback only)  LAB_LOGIN=1  PREFIX [q<4 hex>]  KEEP=1
//   SECTIONS [F,S,C,V]  VIDEO_MB [95]  BACKEND [rbc-backend]
//   ROOT_A   WORKSPACE_ROOT of the lab [printenv in $BACKEND]
//   HOST_SH  runs a shell script (on stdin) where WORKSPACE_ROOT is a path: used to
//            plant what the API refuses to write (.config/gh, a .git, a sparse file)
//            [docker exec -i $BACKEND sh]; a local harness: `sh`
// Prints one PASS/FAIL/SKIP/INFO line per check; exit 1 on any FAIL.
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const env = process.env;
const ST = env.ST ?? "http://127.0.0.1:3171";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ST).hostname)) {
	console.log(`FAIL refusing to run: ${ST} is not loopback (lab only)`);
	process.exit(1);
}
const PREFIX = env.PREFIX ?? `q${randomBytes(2).toString("hex")}`;
const BACKEND = env.BACKEND ?? "rbc-backend";
const SECTIONS = (env.SECTIONS ?? "F,S,C,V").split(",").map((s) => s.trim());
const on = (s) => SECTIONS.includes(s);
const VIDEO_MB = Number(env.VIDEO_MB ?? 95);
const HOST_SH = env.HOST_SH ?? `docker exec -i ${BACKEND} sh`;
const sha = (b) => createHash("sha256").update(b).digest("hex");

let failures = 0;
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(0)}s`;
function check(name, ok, evidence) {
	if (!ok) failures++;
	console.log(`${ok ? "PASS" : "FAIL"} [${at()}] ${name}${evidence ? ` — ${evidence}` : ""}`);
	return ok;
}
const skip = (name, why) => console.log(`SKIP [${at()}] ${name} — ${why}`);
const info = (name, what) => console.log(`INFO [${at()}] ${name} — ${what}`);
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const short = (s, n = 160) => String(typeof s === "string" ? s : JSON.stringify(s)).replace(/\s+/g, " ").slice(0, n);
function sh(cmd, input) {
	const r = spawnSync("bash", ["-c", cmd], { input, encoding: "utf8", maxBuffer: 64 << 20 });
	return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}
const ROOT_A = env.ROOT_A ?? sh(`docker exec ${BACKEND} printenv WORKSPACE_ROOT`).stdout.trim();
/** Run a script where the lab's WORKSPACE_ROOT is a path (paths single-quoted by the caller). */
const hostSh = (script) => sh(HOST_SH, `set -e\n${script}\n`);

// ── HTTP ─────────────────────────────────────────────────────────────────
let cookie = "";
async function auth() {
	if (cookie) return;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const p of env.LAB_LOGIN === "1" ? ["/api/auth/register", "/api/auth/login"] : ["/api/auth/login"]) {
		const r = await fetch(ST + p, { method: "POST", headers: { "content-type": "application/json" }, body });
		const set = r.headers.get("set-cookie");
		if (r.ok && set) {
			cookie = set.split(";")[0];
			return;
		}
	}
	throw new Error(`no login on ${ST}`);
}
async function api(method, p, body) {
	await auth();
	const res = await fetch(ST + p, {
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
async function bytes(p) {
	await auth();
	const res = await fetch(ST + p, { headers: { cookie } });
	return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
}
/** multipart POST: `files` = [[name, Buffer]], field name `field`. */
async function multipart(p, field, files, header = true) {
	await auth();
	const form = new FormData();
	for (const [name, buf] of files) form.append(field, new Blob([buf]), name);
	const res = await fetch(ST + p, { method: "POST", headers: { cookie, ...(header ? { "x-st-upload": "1" } : {}) }, body: form });
	const text = await res.text();
	let json = null;
	try {
		json = JSON.parse(text);
	} catch {}
	return { status: res.status, body: json ?? text };
}

const created = { sessions: [], projects: [] };
const enc = encodeURIComponent;

async function session(name) {
	const r = await api("POST", "/api/sessions", { name });
	if (r.status !== 201) throw new Error(`session: ${r.status} ${short(r.body)}`);
	const sid = r.body.sessionId;
	created.sessions.push(sid);
	const end = Date.now() + 120_000;
	for (;;) {
		const g = await api("GET", `/api/sessions/${sid}`);
		if (g.body?.status === "running" && g.body?.runtimeReady === true) return sid;
		if (Date.now() > end) throw new Error(`session ${sid} not running/ready: ${short(g.body)}`);
		await sleep(1_000);
	}
}
const preview = (sid, p) => api("GET", `/api/sessions/${sid}/fs/preview?path=${enc(p)}`);
const list = (sid, p) => api("GET", `/api/sessions/${sid}/fs/list?path=${enc(p)}`);
const names = (l) => (l.body?.entries ?? []).map((e) => e.name);

// ── F: Files writes ──────────────────────────────────────────────────────
async function sectionF(sid, ws) {
	console.log("── F Files writes inside the container");
	const D = `${PREFIX}-f`;
	const mk = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: D, type: "dir" });
	const mkf = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/nota.md`, type: "file" });
	const again = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/nota.md`, type: "file" });
	check("F create a folder and an empty file (201); again over it ⇒ 409 exists", mk.status === 201 && mkf.status === 201 && again.status === 409 && again.body?.code === "exists", `${mk.status} ${mkf.status} ${again.status} ${again.body?.code}`);

	const p0 = await preview(sid, `${D}/nota.md`);
	const text = "# Nota\r\nlínea con acento — ñ ✓\n";
	const put = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: `${D}/nota.md`, content: text, baseHash: p0.body?.sha256 });
	const p1 = await preview(sid, `${D}/nota.md`);
	check(
		"F save with the preview's baseHash (200): exact bytes back, the new sha256",
		put.status === 200 && put.body?.sha256 === sha(Buffer.from(text, "utf8")) && p1.body?.content === text && p1.body?.sha256 === put.body?.sha256,
		`${put.status} ${short(put.body, 90)}`,
	);
	const stale = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: `${D}/nota.md`, content: "pisada", baseHash: p0.body?.sha256 });
	const p2 = await preview(sid, `${D}/nota.md`);
	check("F save with an old baseHash ⇒ 409 stale + the current sha256; the file is unchanged", stale.status === 409 && stale.body?.code === "stale" && stale.body?.sha256 === put.body?.sha256 && p2.body?.content === text, `${stale.status} ${short(stale.body, 120)}`);
	const big = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: `${D}/nota.md`, content: "x".repeat(1024 * 1024 + 1), baseHash: put.body?.sha256 });
	check("F save past 1 MiB ⇒ 413 too-large", big.status === 413, `${big.status} ${short(big.body, 80)}`);

	const rn = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: `${D}/nota.md`, to: `${D}/renombrada.md` });
	await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/otra.md`, type: "file" });
	const over = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: `${D}/otra.md`, to: `${D}/renombrada.md` });
	check("F rename (200); never over an existing entry (409 exists)", rn.status === 200 && over.status === 409 && over.body?.code === "exists" && names(await list(sid, D)).includes("renombrada.md"), `${rn.status} ${over.status} ${over.body?.code}`);

	// What the API refuses to write, planted by the host: .config/gh and a repo's .git.
	const plant = hostSh(`mkdir -p '${ws}/.config/gh' '${ws}/${D}/repo/.git' && echo 'hosts' > '${ws}/.config/gh/${PREFIX}-needle-hosts.yml' && echo 'ref: x' > '${ws}/${D}/repo/.git/HEAD' && echo hi > '${ws}/${D}/repo/README.md'`);
	if (!check("F host planted .config/gh and a repo with .git", plant.code === 0, short(plant.out) || "ok")) return;
	const rc = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: ".config", to: `${PREFIX}-config` });
	const dc = await api("DELETE", `/api/sessions/${sid}/fs/entry?path=.config&recursive=true`);
	check("F renaming .config (head of .config/gh) and deleting it recursively ⇒ 403 restricted", rc.status === 403 && dc.status === 403, `${rc.status} ${rc.body?.code} ${dc.status} ${dc.body?.code}`);
	const dg = await api("DELETE", `/api/sessions/${sid}/fs/entry?path=${enc(`${D}/repo`)}&recursive=true`);
	const still = names(await list(sid, `${D}/repo`));
	check("F deleting a tree that holds .git ⇒ 409 protected, the tree whole", dg.status === 409 && dg.body?.code === "protected" && still.includes("README.md"), `${dg.status} ${dg.body?.code} [${still}]`);
	await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/vacia`, type: "dir" });
	await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/vacia/sub`, type: "dir" });
	const ne = await api("DELETE", `/api/sessions/${sid}/fs/entry?path=${enc(`${D}/vacia`)}`);
	const rec = await api("DELETE", `/api/sessions/${sid}/fs/entry?path=${enc(`${D}/vacia`)}&recursive=true`);
	const df = await api("DELETE", `/api/sessions/${sid}/fs/entry?path=${enc(`${D}/otra.md`)}`);
	check("F delete: non-empty without recursive 409 not-empty; recursive 200; a file 200", ne.status === 409 && ne.body?.code === "not-empty" && rec.status === 200 && df.status === 200, `${ne.status} ${ne.body?.code} ${rec.status} ${df.status}`);

	const bin = randomBytes(200_000);
	const up = await multipart(`/api/sessions/${sid}/fs/upload?path=${enc(D)}`, "files", [["subida.bin", bin], ["ñandú.txt", Buffer.from("hola")]]);
	const upAgain = await multipart(`/api/sessions/${sid}/fs/upload?path=${enc(D)}`, "files", [["subida.bin", bin]]);
	const back = await bytes(`/api/sessions/${sid}/files?path=${enc(`${D}/subida.bin`)}`);
	check(
		"F upload into a folder (201, UTF-8 name kept); the bytes download identical; again ⇒ skipped exists",
		up.status === 201 && up.body?.done?.length === 2 && up.body.done.includes(`${D}/ñandú.txt`) && back.status === 200 && sha(back.buf) === sha(bin) && upAgain.status === 201 && upAgain.body?.skipped?.[0]?.reason === "exists",
		`${up.status} ${short(up.body, 100)} | dl ${back.status} ${back.buf.length}B | again ${short(upAgain.body, 80)}`,
	);

	await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/destino`, type: "dir" });
	const mv = await api("POST", `/api/sessions/${sid}/fs/batch`, { op: "move", paths: [`${D}/subida.bin`, `${D}/ñandú.txt`, `${D}/no-existe`], to: `${D}/destino` });
	check("F batch move: each item on its own (2 done, the missing one skipped)", mv.status === 200 && mv.body?.done?.length === 2 && mv.body?.skipped?.length === 1, `${mv.status} ${short(mv.body, 140)}`);
	const bd = await api("POST", `/api/sessions/${sid}/fs/batch`, { op: "delete", paths: [`${D}/repo`, `${D}/destino`] });
	check(
		"F batch delete: the tree with .git skipped contains-protected, the other goes",
		bd.status === 200 && bd.body?.done?.length === 1 && bd.body?.skipped?.[0]?.reason === "contains-protected" && !names(await list(sid, D)).includes("destino"),
		`${bd.status} ${short(bd.body, 140)}`,
	);

	// A stopped session: every write is 409 session-not-running (the UI offers «Poner en marcha»).
	const stop = await api("POST", `/api/sessions/${sid}/stop`);
	const cur = await preview(sid, `${D}/renombrada.md`);
	const w1 = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: `${D}/renombrada.md`, content: "x", baseHash: cur.body?.sha256 ?? "0".repeat(64) });
	const w2 = await multipart(`/api/sessions/${sid}/fs/upload?path=${enc(D)}`, "files", [["parada.txt", Buffer.from("x")]]);
	const w3 = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: `${D}/parada`, type: "dir" });
	check(
		"F stopped session: save, upload and create ⇒ 409 session-not-running (reads still answer)",
		stop.status < 300 && [w1, w2, w3].every((w) => w.status === 409 && w.body?.code === "session-not-running") && cur.status === 200,
		`stop ${stop.status}; ${w1.status} ${w2.status} ${w3.status}; preview ${cur.status}`,
	);
	const start = await api("POST", `/api/sessions/${sid}/start`);
	let ok = false;
	for (let i = 0; i < 60 && !ok; i++) {
		const g = await api("GET", `/api/sessions/${sid}`);
		ok = g.body?.status === "running";
		if (!ok) await sleep(1_000);
	}
	const w4 = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: `${D}/renombrada.md`, content: "de vuelta\n", baseHash: cur.body?.sha256 });
	check("F after /start the same save goes through (200)", start.status < 300 && ok && w4.status === 200, `start ${start.status} running=${ok} save ${w4.status}`);
}

// ── S: search and tar.gz download ────────────────────────────────────────
async function sectionS(sid, ws) {
	console.log("── S search and tar.gz download");
	const D = `${PREFIX}-s`;
	const tmp = mkdtempSync(path.join(tmpdir(), "r2lab-"));
	try {
		const files = { [`${D}/a/${PREFIX}-needle-uno.txt`]: randomBytes(3000), [`${D}/b/c/${PREFIX}-NEEDLE-dos.bin`]: randomBytes(70_000), [`${D}/otro.txt`]: Buffer.from("x\n") };
		for (const d of [D, `${D}/a`, `${D}/b`, `${D}/b/c`]) {
			const m = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: d, type: "dir" });
			if (m.status !== 201) throw new Error(`S setup ${d}: ${m.status} ${short(m.body)}`);
		}
		// The contents go through the API's upload (byte-exact, the container's user);
		// the host plants only what the API refuses or what is too big to send.
		for (const f of Object.keys(files)) {
			const up = await multipart(`/api/sessions/${sid}/fs/upload?path=${enc(path.posix.dirname(f))}`, "files", [[path.posix.basename(f), files[f]]]);
			if (up.status !== 201 || up.body?.done?.length !== 1) throw new Error(`S setup ${f}: ${up.status} ${short(up.body)}`);
		}
		const plant = hostSh(
			[
				`mkdir -p '${ws}/${D}/repo/.git' && echo x > '${ws}/${D}/repo/.git/${PREFIX}-needle-git'`,
				`mkdir -p '${ws}/${D}/huge' && truncate -s 600M '${ws}/${D}/huge/sparse.bin'`,
				`mkdir -p '${ws}/${D}/grande' && head -c 67108864 /dev/urandom > '${ws}/${D}/grande/rand.bin'`,
			].join("\n"),
		);
		if (!check("S host planted a tree, a .git, a 600 MiB sparse file and 64 MiB of random", plant.code === 0, short(plant.out) || "ok")) return;

		const s = await api("GET", `/api/sessions/${sid}/fs/search?q=${enc(`${PREFIX}-needle`)}`);
		const found = (s.body?.results ?? []).map((r) => r.path).sort();
		check(
			"S search by name, case-insensitive: both files; nothing under .git nor .config/gh",
			s.status === 200 && found.length === 2 && found.every((p) => p.startsWith(`${D}/`)) && !found.some((p) => p.includes(".git") || p.includes(".config")),
			`${s.status} ${JSON.stringify(found)} truncated=${s.body?.truncated}`,
		);

		const ck = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/a`)}&path=${enc(`${D}/b`)}&path=${enc(`${D}/otro.txt`)}&check=1`);
		const want = Object.values(files).reduce((n, b) => n + b.length, 0);
		check("S check=1: the plan (files, bytes, not too large)", ck.status === 200 && ck.body?.files === 3 && ck.body?.bytes === want && ck.body?.tooLarge === false, `${ck.status} ${short(ck.body, 160)}`);
		const dl = await bytes(`/api/sessions/${sid}/fs/archive?path=${enc(`${D}/a`)}&path=${enc(`${D}/b`)}&path=${enc(`${D}/otro.txt`)}`);
		const tgz = path.join(tmp, "x.tar.gz");
		writeFileSync(tgz, dl.buf);
		const out = path.join(tmp, "out");
		const x = sh(`mkdir -p '${out}' && tar -xzf '${tgz}' -C '${out}' && cd '${out}' && find . -type f | sort`);
		const extracted = x.stdout.trim().split("\n").filter(Boolean);
		const same = extracted.length === 3 && extracted.every((f) => {
			const b = readFileSync(path.join(out, f));
			return Object.values(files).some((v) => sha(v) === sha(b));
		});
		check(
			"S download: gzip, attachment name, extracts with the same bytes",
			dl.status === 200 && dl.headers.get("content-type") === "application/gzip" && /attachment; filename=".+\.tar\.gz"/.test(dl.headers.get("content-disposition") ?? "") && x.code === 0 && same,
			`${dl.status} ${dl.headers.get("content-disposition")} [${extracted.join(" ")}]`,
		);
		const rest = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/repo`)}&check=1`);
		check("S a folder holding only .git archives nothing of it (excluded, 0 files)", rest.status === 200 && rest.body?.files === 0, `${rest.status} ${short(rest.body, 140)}`);

		const hc = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/huge`)}&check=1`);
		const hd = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/huge`)}`);
		check("S over the limit: check=1 says tooLarge, the download is 413 too-large", hc.status === 200 && hc.body?.tooLarge === true && hd.status === 413 && hd.body?.code === "too-large", `${hc.status} tooLarge=${hc.body?.tooLarge} limit=${hc.body?.limit} | ${hd.status} ${hd.body?.code}`);

		// One download at a time per person: hold one open (headers read, body not), ask again.
		await auth();
		const ctl = new AbortController();
		const first = await fetch(`${ST}/api/sessions/${sid}/fs/archive?path=${enc(`${D}/grande`)}`, { headers: { cookie }, signal: ctl.signal });
		const second = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/a`)}&check=1`);
		ctl.abort();
		await first.body?.cancel().catch(() => undefined);
		let third = null;
		for (let i = 0; i < 20; i++) {
			third = await api("GET", `/api/sessions/${sid}/fs/archive?path=${enc(`${D}/a`)}&check=1`);
			if (third.status === 200) break;
			await sleep(500);
		}
		check(
			"S a second download while one is in course ⇒ 429 (Retry-After); free again once it ends",
			first.status === 200 && second.status === 429 && second.headers.get("retry-after") === "1" && third?.status === 200,
			`first ${first.status}, second ${second.status} retry-after=${second.headers.get("retry-after")}, after ${third?.status}`,
		);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

// ── C: CSRF guard on the cookie-authenticated multipart routes ────────────
async function sectionC(sid) {
	console.log("── C X-ST-Upload on multipart routes");
	const f = [[`${PREFIX}-csrf.txt`, Buffer.from("csrf\n")]];
	const a0 = await multipart(`/api/sessions/${sid}/files`, "files", f, false);
	const a1 = await multipart(`/api/sessions/${sid}/files`, "files", f, true);
	check("C POST /sessions/:id/files: without the header 403 upload-header-required, with it 201", a0.status === 403 && a0.body?.code === "upload-header-required" && a1.status === 201, `${a0.status} ${a0.body?.code} | ${a1.status} ${short(a1.body, 80)}`);
	const b0 = await multipart(`/api/sessions/${sid}/fs/upload`, "files", [[`${PREFIX}-csrf2.txt`, Buffer.from("x")]], false);
	const b1 = await multipart(`/api/sessions/${sid}/fs/upload`, "files", [[`${PREFIX}-csrf2.txt`, Buffer.from("x")]], true);
	check("C POST fs/upload: without the header 403, with it 201", b0.status === 403 && b0.body?.code === "upload-header-required" && b1.status === 201, `${b0.status} | ${b1.status}`);
	const c0 = await multipart("/api/acp/shared", "file", [["x.txt", Buffer.from("x")]], false);
	check("C POST /api/acp/shared without the header ⇒ 403 (as in Release 1)", c0.status === 403, String(c0.status));
}

// ── V: Adjuntos II ───────────────────────────────────────────────────────
async function sectionV() {
	console.log("── V Adjuntos II: video, library, batches, collect");
	const p = await api("POST", "/api/projects", { name: `R2 lab ${PREFIX}`, clientRequestId: randomUUID() });
	if (p.status !== 201) throw new Error(`project: ${p.status}`);
	const P = p.body.projectId;
	created.projects.push(P);
	const t = await api("POST", "/api/acp/conversations", { projectId: P, title: `R2 ${PREFIX}`, clientRequestId: randomUUID() });
	const T = t.body?.id;
	const up = (name, buf) => multipart(`/api/acp/shared?conversationId=${enc(T)}`, "file", [[name, buf]]);
	const cap = VIDEO_MB * 1024 * 1024;

	const vbuf = randomBytes(cap - 1024);
	const v = await up(`grabación ${PREFIX}.mp4`, vbuf);
	const vb = v.status === 201 ? await bytes(`/api/acp/shared/${v.body.id}`) : { status: 0, buf: Buffer.alloc(0) };
	check(
		`V a video of ${VIDEO_MB} MiB − 1 KiB goes in (201), UTF-8 name folded, reads back identical`,
		v.status === 201 && /grabacion/.test(v.body?.name ?? "") && vb.status === 200 && sha(vb.buf) === sha(vbuf),
		`${v.status} name=${v.body?.name} size=${v.body?.size} | read ${vb.status} ${vb.buf.length}B`,
	);
	const over = await up(`${PREFIX}-over.webm`, Buffer.alloc(cap + 1));
	check(`V one byte past ${VIDEO_MB} MiB ⇒ 413 with maxBytes = the cap`, over.status === 413 && over.body?.maxBytes === cap, `${over.status} ${short(over.body, 100)}`);
	const doc = await up(`${PREFIX}-grande.pdf`, Buffer.alloc(25 * 1024 * 1024 + 1));
	check("V a non-video past 25 MiB ⇒ 413", doc.status === 413, `${doc.status} ${short(doc.body, 100)}`);
	const small = await up(`${PREFIX}-nota.md`, Buffer.from("# nota\n"));
	const img = await up(`${PREFIX}-img.png`, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a0e1b5d60000000049454e44ae426082", "hex"));
	if (!check("V two more files for the library", small.status === 201 && img.status === 201, `${small.status} ${img.status}`)) return;
	const ids = [v.body.id, small.body.id, img.body.id];

	const lib = await api("GET", `/api/acp/projects/${P}/shared`);
	const vid = await api("GET", `/api/acp/projects/${P}/shared?type=video`);
	const q = await api("GET", `/api/acp/projects/${P}/shared?q=${enc("grabación")}`);
	const me = await api("GET", `/api/acp/projects/${P}/shared?author=_me&topic=${enc(T)}`);
	const bad = await api("GET", `/api/acp/projects/${P}/shared?type=nope`);
	check(
		"V library: 3 files, space = their bytes; type=video, q=«grabación», author=_me+topic filter; a bad filter 400",
		lib.status === 200 && lib.body?.total === 3 && lib.body?.usedBytes === vbuf.length + 7 + img.body.size && vid.body?.items?.length === 1 && q.body?.items?.[0]?.id === v.body.id && me.body?.total === 3 && bad.status === 400,
		`total=${lib.body?.total} used=${lib.body?.usedBytes} quota=${lib.body?.quotaBytes} retention=${lib.body?.retentionDays} video=${vid.body?.items?.length} q=${q.body?.items?.length} me=${me.body?.total} bad=${bad.status}`,
	);
	const fac = await api("GET", `/api/acp/projects/${P}/shared/facets`);
	info("V facets", `${fac.status} ${short(fac.body, 200)}`);
	check("V facets answer (200)", fac.status === 200, String(fac.status));

	const del = await api("POST", `/api/acp/projects/${P}/shared/delete`, { ids: [ids[0], ids[1], 999_999_999] });
	const after = await api("GET", `/api/acp/projects/${P}/shared`);
	const gone = await api("GET", `/api/acp/projects/${P}/shared?deleted=1`);
	const read = await bytes(`/api/acp/shared/${ids[1]}`);
	check(
		"V batch delete: 2 done, the unknown id skipped; out of the library, in «Eliminados» restorable; its content no longer read",
		del.status === 200 && del.body?.done?.length === 2 && del.body?.skipped?.length === 1 && after.body?.total === 1 && gone.body?.total === 2 && gone.body.items.every((i) => i.restorable === true || lib.body?.retentionDays === 0) && read.status === 404,
		`${del.status} ${short(del.body, 120)} | live ${after.body?.total} deleted ${gone.body?.total} deletedBytes=${gone.body?.deletedBytes} | read ${read.status}`,
	);
	const retention = lib.body?.retentionDays;
	if (retention > 0) {
		const res = await api("POST", `/api/acp/projects/${P}/shared/restore`, { ids: [ids[1]] });
		const back = await bytes(`/api/acp/shared/${ids[1]}`);
		check("V batch restore: done, back in the library and readable", res.status === 200 && res.body?.done?.length === 1 && back.status === 200, `${res.status} ${short(res.body, 120)} | read ${back.status}`);
		const dry = await api("GET", `/api/acp/projects/${P}/shared/collect?dryRun=1`);
		const col = await api("POST", `/api/acp/projects/${P}/shared/collect`);
		const still = await api("GET", `/api/acp/projects/${P}/shared?deleted=1`);
		check(`V «Liberar espacio» inside the ${retention}-day window frees nothing (dry run = write = 0), the deleted video stays restorable`, dry.status === 200 && col.status === 200 && dry.body?.files === 0 && col.body?.files === 0 && still.body?.total === 1, `dry ${short(dry.body)} write ${short(col.body)} deleted ${still.body?.total}`);
		skip("V collect frees past the window", "run again with ACP_SHARED_RETAIN_DAYS=0 in the lab");
	} else {
		const dry = await api("GET", `/api/acp/projects/${P}/shared/collect?dryRun=1`);
		const col = await api("POST", `/api/acp/projects/${P}/shared/collect`);
		const still = await api("GET", `/api/acp/projects/${P}/shared?deleted=1`);
		const res = await api("POST", `/api/acp/projects/${P}/shared/restore`, { ids: [ids[1]] });
		// Content younger than an hour (COLLECT_GRACE_MS) is never removed: with
		// retention 0 the rows go at once and the bytes stay (only the global
		// `npm run shared:collect -- --write` frees them later).
		check(
			"V «Liberar espacio» (retention 0): dry run = write (2 rows), «Eliminados» empty, a restore after it skipped",
			dry.status === 200 && col.status === 200 && dry.body?.files === 2 && col.body?.files === 2 && dry.body?.bytes === col.body?.bytes && still.body?.total === 0 && res.body?.skipped?.length === 1,
			`dry ${short(dry.body)} write ${short(col.body)} deleted ${still.body?.total} restore ${short(res.body, 80)}`,
		);
		info("V bytes freed by the collect (0 while the content is younger than an hour)", String(col.body?.bytes));
	}
	const old = await api("DELETE", `/api/acp/shared/${ids[2]}`);
	info("V DELETE /api/acp/shared/:id (the frontend published before Release 2 uses it)", `${old.status} ${short(old.body, 80)}`);
}

async function cleanup() {
	if (env.KEEP === "1") {
		console.log(`kept (KEEP=1): projects ${created.projects.join(" ")}, sessions ${created.sessions.join(" ")}`);
		return;
	}
	for (const s of created.sessions) {
		const d = await api("DELETE", `/api/sessions/${s}?hard=true`);
		check(`test session ${s.slice(0, 8)} removed (hard)`, d.status < 300, String(d.status));
	}
	for (const p of created.projects) {
		const a = await api("DELETE", `/api/projects/${p}`);
		check(`test project ${p.slice(0, 8)} archived`, a.status < 300, String(a.status));
	}
}

async function main() {
	console.log(`r2-lab against ${ST} — prefix ${PREFIX}, sections ${SECTIONS.join(",")}, ROOT_A ${ROOT_A}`);
	if ((on("F") || on("S")) && !ROOT_A) throw new Error("ROOT_A unknown (set ROOT_A or BACKEND)");
	let sid = null;
	if (on("F") || on("S") || on("C")) {
		sid = await session(`r2 lab ${PREFIX}`);
		console.log(`session ${sid}`);
	}
	const ws = sid ? `${ROOT_A}/${sid}` : "";
	if (on("F")) await sectionF(sid, ws);
	if (on("S")) await sectionS(sid, ws);
	if (on("C")) await sectionC(sid);
	if (on("V")) await sectionV();
}

try {
	await main();
} catch (err) {
	check("the run reached its end", false, short(err?.stack ?? err, 400));
}
try {
	await cleanup();
} catch (err) {
	check("cleanup", false, short(err?.message ?? err));
}
console.log(failures ? `${failures} FAIL` : "ALL PASS");
process.exit(failures ? 1 : 0);
