#!/usr/bin/env node
// #1713 (from experiments/checkout-qa, #1707) — c1, c8, c9 of the main checkout's sync with and without
// the project's reference branch (#1710): REF=main (none: origin/HEAD) or REF=develop (named in the project).
// #1707 — the main checkout's sync (#1706) with real sessions: the real runner and backend
// of the ref in ../acp-claude-lab's local lab, the test agent (no model) for the mechanics
// and claude-agent-acp 0.108.0 (haiku) for the instructions case (c6).
//   L=/tmp/st-tmp/checkout-qa node lab.mjs [c1 c2 …]     (state between runs: $OUT/lab-state.json)
// Lab-only patch (see README): CHECKOUT_EVERY_MS 30 s instead of 10 min, so WAIT = 31 s.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import {
	agentRow,
	api,
	check,
	cloneInto,
	container,
	copyLogin,
	ctx,
	ev,
	fetches,
	G,
	git,
	L,
	LAB,
	procs,
	logMark,
	logSince,
	msgDone,
	msgState,
	newRemote,
	note,
	OUT,
	push,
	q,
	REF,
	rnd,
	row,
	send,
	sh,
	sha256,
	short,
	sleep,
	snap,
	stateFile,
	until,
	write,
} from "./lib.mjs";

const WAIT = Number(process.env.WAIT_MS ?? 31_000);
const STATE = `${OUT}/lab-state.json`;
const S0 = existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {};
// Merged with what is on disk: two runs (c9 next to the rest) each add their own agents.
const save = () => writeFileSync(STATE, JSON.stringify({ ...(existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : {}), ...S0 }, null, 1));
const ONLY = process.argv.slice(2);

async function newAgent(name, runtime, { model, login = false, slots = 1 } = {}) {
	const r = await api("POST", "/api/sessions", { name: `acp ${name}`, acpAgent: { name, runtime, projectId: S0.project, ...(model ? { model } : {}) } });
	if (r.status !== 201) throw new Error(`agent ${name}: ${ev(r)}`);
	const sid = r.body.sessionId;
	const c = await until(async () => container(sid), 30_000);
	if (login) copyLogin(c.dir);
	if (!(await until(async () => ((await agentRow(name))?.runnerSeenAt ? true : null), 90_000))) throw new Error(`runner @${name} never online`);
	if (slots > 1) {
		const p = await api("PATCH", `/api/acp/agents/${name}`, { maxConcurrency: slots, parallelConversations: true });
		if (p.status !== 200) throw new Error(`slots: ${ev(p)}`);
	}
	return { name, sid, ws: c.ws, dir: c.dir };
}
const newConv = async (title) => {
	const r = await api("POST", "/api/acp/conversations", { projectId: S0.project, title, clientRequestId: randomUUID() });
	if (r.status !== 201) throw new Error(`conversation: ${ev(r)}`);
	return r.body.id;
};
async function setup() {
	if (S0.project) return;
	const p = await api("POST", "/api/projects", { name: `checkout lab ${REF} ${Date.now()}`, clientRequestId: randomUUID() });
	S0.project = p.body.projectId;
	if (REF !== "main") {
		const pr = await api("PATCH", `/api/projects/${S0.project}`, { referenceBranch: REF });
		if (pr.status !== 200) throw new Error(`PATCH referenceBranch: ${ev(pr)}`);
		note("project reference branch", { status: pr.status, referenceBranch: pr.body?.referenceBranch ?? pr.body?.project?.referenceBranch });
	}
	const P = `q${Math.random().toString(36).slice(2, 5)}`;
	// U first: nothing of it is checked before c10 reads its «unknown».
	S0.U = await newAgent(`${P}u`, "st-test-agent");
	S0.T = await newAgent(`${P}t`, "st-test-agent", { slots: 2 });
	const R = newRemote("t", { "README.md": "lab\n", "CLAUDE.md": "v1\n", ".gitignore": "*.log\nbuild/\n" });
	cloneInto(S0.T.ws, R.bare);
	S0.TR = R;
	save();
	note("setup", S0);
}
/** One message of the main checkout in a NEW conversation (the slot opens a session: the sync always runs). */
async function trigger(a, body = "hola", conv) {
	const c = conv ?? (await newConv(`c ${Date.now()}`));
	const mark = logMark(a.sid);
	const f0 = fetches();
	const m = await send(a.name, body, { conv: c });
	const d = await msgDone(m.id, 120_000);
	return { conv: c, id: m.id, state: d?.state, text: d?.result_text ?? "", log: logSince(a.sid, mark).filter((l) => /checkout|session|message #/.test(l)), fetched: fetches() - f0 };
}
const T = () => S0.T;
const ok3 = (s, st, reason) => s.api?.state === st && (reason === undefined || s.api?.reason === reason);

// ── Cases ─────────────────────────────────────────────────────────────────
const C = {};
C.c1 = async () => {
	const { ws } = T();
	const { mg } = S0.TR;
	const before = await snap(T().name, ws);
	const target = push(mg, "c1 a1");
	push(mg, "c1 a2");
	const t2 = G(mg, "rev-parse", "HEAD");
	await sleep(WAIT);
	const r1 = await trigger(T());
	const s1 = await snap(T().name, ws);
	check(`on ${REF}, origin/${REF} 2 ahead → updated, the branch moved by ff`, ok3(s1, "updated") && s1.head === t2.slice(0, 8) && s1.branch === REF && /Fast-forward/.test(s1.reflogMain), { before, after: s1, fetched: r1.fetched, log: r1.log });
	const r2 = await trigger(T());
	const s2 = await snap(T().name, ws);
	check("next check → current", ok3(s2, "current") && s2.head === s1.head, { state: s2.api, fetched: r2.fetched });
	// detached HEAD
	G(ws, "checkout", "-q", "--detach");
	const heads0 = (await snap(T().name, ws)).heads;
	const t3 = push(mg, "c1 detached");
	await sleep(WAIT);
	const r3 = await trigger(T());
	const s3 = await snap(T().name, ws);
	check("detached, origin 1 ahead → updated, NO branch moved", ok3(s3, "updated") && s3.head === t3.slice(0, 8) && s3.branch === "(detached)" && s3.heads === heads0, { heads0, after: s3, fetched: r3.fetched });
	G(ws, "checkout", "-q", REF);
	const r4 = await trigger(T());
	const s4 = await snap(T().name, ws);
	check(`back on ${REF} (1 behind, already fetched) → updated without a fetch`, ok3(s4, "updated") && s4.head === t3.slice(0, 8) && r4.fetched === 0, { s4, fetched: r4.fetched });
	if (REF !== "main") {
		// origin/HEAD (main) moves, the reference (develop) does not: nothing moves, the checkout stays current on develop.
		const h0 = G(ws, "rev-parse", "HEAD");
		const tm = push(mg, "c1 only main", {}, "main");
		await sleep(WAIT);
		const r5 = await trigger(T());
		const s5 = await snap(T().name, ws);
		const om = G(ws, "rev-parse", "origin/main");
		check("origin/HEAD (main) 1 ahead, develop not → fetched, current, nothing moved", ok3(s5, "current") && G(ws, "rev-parse", "HEAD") === h0 && om === tm && s5.branch === REF && r5.fetched === 1, { s5, originMain: om.slice(0, 8), fetched: r5.fetched });
		const oh = G(ws, "symbolic-ref", "refs/remotes/origin/HEAD");
		note("origin/HEAD of the checkout", oh);
	}
	note("c1 target sha", { target, t2, t3 });
};
C.c2 = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	// (a) two openings at once on two slots
	const t = push(mg, "c2 concurrent");
	await sleep(WAIT);
	const f0 = fetches();
	const mark = logMark(a.sid);
	const [ca, cb] = [await newConv("c2 a"), await newConv("c2 b")];
	const [ma, mb] = await Promise.all([send(a.name, "esperá 3", { conv: ca }), send(a.name, "esperá 3", { conv: cb })]);
	const [da, db] = [await msgDone(ma.id), await msgDone(mb.id)];
	const s = await snap(a.name, ws);
	const lines = logSince(a.sid, mark).filter((l) => /checkout|message #|session/.test(l));
	const ffAt = G(ws, "reflog", "-n", "1", "--date=iso-strict", "--format=%gd", "main");
	const overlap = Date.parse(da.started_at) < Date.parse(db.finished_at) && Date.parse(db.started_at) < Date.parse(da.finished_at);
	const syncLines = lines.filter((l) => / checkout: /.test(l));
	check(
		"two openings at once: one fetch, one merge, both on the synced checkout",
		ok3(s, "updated") && s.head === t.slice(0, 8) && fetches() - f0 === 1 && syncLines.length === 1 && da.slot !== db.slot && overlap && da.state === "done" && db.state === "done",
		{ fetchesDuring: fetches() - f0, slots: [da.slot, db.slot], overlap, started: [da.started_at, db.started_at], ffAt, syncLines, reflog: s.reflogMain },
	);
	note("c2 runner lines", lines);
};
C.c2b = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	// (b) a turn in progress in the main checkout blocks the advance; the next one advances.
	// The commit is pushed once the long turn runs (its own opening already synced), and the
	// opening that follows comes after the fetch threshold, so it fetches and finds it.
	const cl = await newConv("c2 long");
	const long = await send(a.name, "esperá 50", { conv: cl });
	await msgState(long.id, "running");
	await sleep(1000);
	const t2 = push(mg, "c2 turn");
	await sleep(WAIT);
	const headDuring0 = G(ws, "rev-parse", "HEAD");
	const r = await trigger(a, "hola durante el turno largo");
	const sb = await snap(a.name, ws);
	check("another opening during a running turn → behind (turn), nothing moved", ok3(sb, "behind", "turn") && G(ws, "rev-parse", "HEAD") === headDuring0, { state: sb.api, reply: short(r.text, 400), fetched: r.fetched });
	check("its header says «atrasado … otra conversación tuya tenía un turno»", /checkout atrasado 1: otra conversación tuya tenía un turno en curso/.test(r.text), short(r.text, 400));
	const dl = await msgDone(long.id);
	const r2 = await trigger(a);
	const s2 = await snap(a.name, ws);
	check("after the long turn: next opening advances", dl?.state === "done" && ok3(s2, "updated") && s2.head === t2.slice(0, 8), { s2: s2.api, reflog: s2.reflogMain, fetched: r2.fetched });
};
C.c3 = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	const sub = [
		{
			name: "tracked file modified",
			reason: "dirty",
			file: "README.md",
			prep: () => write(`${ws}/README.md`, "lab\nlocal edit\n"),
			undo: () => G(ws, "checkout", "--", "README.md"),
			remote: { "other.txt": "x\n" },
		},
		{
			name: "staged change",
			reason: "index",
			file: "staged.txt",
			prep: () => (write(`${ws}/staged.txt`, "staged\n"), G(ws, "add", "staged.txt")),
			undo: () => (G(ws, "rm", "-q", "--cached", "staged.txt"), rmSync(`${ws}/staged.txt`)),
			remote: { "other2.txt": "x\n" },
		},
		{
			name: "untracked file that the target adds",
			reason: "untracked",
			file: "added.txt",
			prep: () => write(`${ws}/added.txt`, "local untracked\n"),
			undo: () => rmSync(`${ws}/added.txt`),
			remote: { "added.txt": "remote\n" },
		},
		{
			name: "IGNORED file that the target adds (git would overwrite it silently)",
			reason: "untracked",
			file: "debug.log",
			prep: () => write(`${ws}/debug.log`, "local ignored\n"),
			undo: () => rmSync(`${ws}/debug.log`),
			remote: { "debug.log": "remote log\n" },
		},
		{
			name: "ignored file inside an ignored dir the target adds",
			reason: "untracked",
			file: "build/out.bin",
			prep: () => write(`${ws}/build/out.bin`, "local build\n"),
			undo: () => rmSync(`${ws}/build`, { recursive: true }),
			remote: { "build/out.bin": "remote build\n" },
		},
		{
			name: "a parent of an added path is a file",
			reason: "untracked",
			file: "docs",
			prep: () => write(`${ws}/docs`, "a file named docs\n"),
			undo: () => rmSync(`${ws}/docs`),
			remote: { "docs/x.md": "remote doc\n" },
		},
	];
	for (const k of sub) {
		k.prep();
		const h0 = sha256(`${ws}/${k.file}`);
		const head0 = G(ws, "rev-parse", "HEAD");
		push(mg, `c3 ${k.name}`, k.remote);
		await sleep(WAIT);
		const r = await trigger(a);
		const s = await snap(a.name, ws);
		const h1 = sha256(`${ws}/${k.file}`);
		check(`${k.name} → behind (${k.reason}), file untouched`, ok3(s, "behind", k.reason) && h0 === h1 && G(ws, "rev-parse", "HEAD") === head0, {
			sha256: [h0, h1],
			api: s.api,
			status: s.status,
			header: /checkout atrasado/.test(r.text) ? short(r.text.slice(r.text.indexOf("checkout atrasado")), 200) : "(no note)",
		});
		k.undo();
		const r2 = await trigger(a);
		const s2 = await snap(a.name, ws);
		check(`${k.name}: once removed, the next opening advances`, ok3(s2, "updated") && r2.fetched === 0, { api: s2.api?.summary, fetched: r2.fetched });
	}
};
C.c3danger = async () => {
	// Plain git, no runner: does `git merge --ff-only` overwrite an ignored file the target adds?
	const R = newRemote("danger", { "README.md": "x\n", ".gitignore": "*.log\n" });
	const ws = `${L}/git/danger-ws`;
	sh(`rm -rf '${ws}' && git clone -q '${R.bare}' '${ws}'`);
	write(`${ws}/secret.log`, "local ignored content\n");
	const h0 = sha256(`${ws}/secret.log`);
	push(R.mg, "adds secret.log", { "secret.log": "remote\n" });
	G(ws, "fetch", "-q");
	const m = git(ws, "merge", "--ff-only", "origin/main");
	const h1 = sha256(`${ws}/secret.log`);
	note("plain git merge --ff-only with an ignored file the target adds", { exit: m.code, err: m.err, sha256: [h0, h1], overwritten: h0 !== h1, content: readFileSync(`${ws}/secret.log`, "utf8").trim() });
};
C.c4 = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	// other branch
	G(ws, "checkout", "-q", "-b", "feature");
	const refs0 = (await snap(a.name, ws)).heads;
	push(mg, "c4 other branch");
	await sleep(WAIT);
	const r1 = await trigger(a);
	const s1 = await snap(a.name, ws);
	check("on another branch → behind (other-branch), no ref moved", ok3(s1, "behind", "other-branch") && s1.heads === refs0 && s1.branch === "feature", { api: s1.api, refs0, refs1: s1.heads, header: short(r1.text, 300) });
	G(ws, "checkout", "-q", "main");
	G(ws, "branch", "-q", "-D", "feature");
	await trigger(a);
	// diverged: a local unpublished commit + one more upstream
	write(`${ws}/local.txt`, "local commit\n");
	G(ws, "add", "local.txt");
	G(ws, "commit", "-q", "-m", "local unpublished");
	const local = G(ws, "rev-parse", "HEAD");
	push(mg, "c4 diverge");
	await sleep(WAIT);
	await trigger(a);
	const s2 = await snap(a.name, ws);
	check("diverged → behind (diverged), local commit kept", ok3(s2, "behind", "diverged") && G(ws, "rev-parse", "HEAD") === local, { api: s2.api, head: s2.head });
	// ahead only: reset main to origin/main + 1 local commit
	G(ws, "reset", "-q", "--hard", "origin/main");
	write(`${ws}/local2.txt`, "ahead\n");
	G(ws, "add", "local2.txt");
	G(ws, "commit", "-q", "-m", "local ahead");
	const ahead = G(ws, "rev-parse", "HEAD");
	await sleep(WAIT);
	await trigger(a);
	const s3 = await snap(a.name, ws);
	check("ahead only (nothing upstream) → current «al nivel … o adelante», nothing touched", ok3(s3, "current") && G(ws, "rev-parse", "HEAD") === ahead, { api: s3.api });
	G(ws, "reset", "-q", "--hard", "origin/main");
};
C.c5 = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	for (const b of ["conf", "rb", "cp"]) git(ws, "branch", "-q", "-D", b);
	// merge in progress: a local branch that conflicts with main on README.md
	G(ws, "checkout", "-q", "-b", "conf");
	write(`${ws}/README.md`, `conf side ${Date.now()}\n`);
	G(ws, "commit", "-q", "-am", "conf");
	G(ws, "checkout", "-q", "main");
	write(`${ws}/README.md`, `main side ${Date.now()}\n`);
	G(ws, "commit", "-q", "-am", "main side");
	G(ws, "push", "-q", "origin", "main");
	G(mg, "fetch", "-q", "origin");
	G(mg, "reset", "-q", "--hard", "origin/main");
	const m = git(ws, "merge", "conf");
	push(mg, "c5 upstream");
	await sleep(WAIT);
	const head0 = G(ws, "rev-parse", "HEAD");
	await trigger(a);
	const s1 = await snap(a.name, ws);
	check("merge in progress (MERGE_HEAD) → behind (operation), nothing moved", ok3(s1, "behind", "operation") && stateFile(ws).operation === "MERGE_HEAD" && G(ws, "rev-parse", "HEAD") === head0 && existsSync(`${ws}/.git/MERGE_HEAD`), { mergeExit: m.code, api: s1.api });
	G(ws, "merge", "--abort");
	// rebase in progress, stopped at a `break` (worktree clean, HEAD detached)
	G(ws, "branch", "-q", "-D", "conf");
	G(ws, "checkout", "-q", "-b", "rb", "HEAD~1");
	write(`${ws}/rb.txt`, "rb\n");
	G(ws, "add", "rb.txt");
	G(ws, "commit", "-q", "-m", "rb");
	G(ws, "checkout", "-q", "main");
	const rb = sh(`GIT_SEQUENCE_EDITOR="sed -i '1i break'" git rebase -q -i rb`, ws);
	const head1 = G(ws, "rev-parse", "HEAD");
	push(mg, "c5 upstream 2");
	await sleep(WAIT);
	await trigger(a);
	const s2 = await snap(a.name, ws);
	check("rebase in progress onto a branch with its own commits → behind (diverged: checked before the operation), nothing moved", ok3(s2, "behind", "diverged") && G(ws, "rev-parse", "HEAD") === head1, { rebase: rb, api: s2.api, branch: s2.branch });
	G(ws, "rebase", "--abort");
	// rebase stopped at its first line (`break`): HEAD detached at an ANCESTOR of the target, clean worktree
	const rb2 = sh(`GIT_SEQUENCE_EDITOR="sed -i '1i break'" git rebase -q -i HEAD~1`, ws);
	const head2 = G(ws, "rev-parse", "HEAD");
	const anc = git(ws, "merge-base", "--is-ancestor", "HEAD", "origin/main").code === 0;
	await trigger(a);
	const s2b = await snap(a.name, ws);
	check("rebase stopped on an ancestor of the target → behind (operation rebase-merge), nothing moved", ok3(s2b, "behind", "operation") && stateFile(ws).operation === "rebase-merge" && G(ws, "rev-parse", "HEAD") === head2 && anc, { rebase: rb2, ancestor: anc, api: s2b.api, branch: s2b.branch });
	G(ws, "rebase", "--abort");
	G(ws, "branch", "-q", "-D", "rb");
	// cherry-pick with a conflict (one more of the 7)
	G(ws, "checkout", "-q", "-b", "cp", "HEAD~1");
	write(`${ws}/README.md`, `cp side ${Date.now()}\n`);
	G(ws, "commit", "-q", "-am", "cp");
	const cpSha = G(ws, "rev-parse", "HEAD");
	G(ws, "checkout", "-q", "main");
	const cp = git(ws, "cherry-pick", cpSha);
	await trigger(a);
	const s3 = await snap(a.name, ws);
	check("cherry-pick in progress → behind (operation)", ok3(s3, "behind", "operation") && stateFile(ws).operation === "CHERRY_PICK_HEAD", { cp: cp.code, api: s3.api });
	G(ws, "cherry-pick", "--abort");
	G(ws, "branch", "-q", "-D", "cp");
	const r = await trigger(a);
	const s4 = await snap(a.name, ws);
	check("operations aborted → advances", ok3(s4, "updated"), { api: s4.api?.summary, fetched: r.fetched });
};
C.c6 = async () => {
	const w = { a: `ALFA-${rnd()}`, b: `BETA-${rnd()}`, v: `VERDE-${rnd()}` };
	if (!S0.M) {
		S0.M = await newAgent(`${S0.T.name.slice(0, -1)}m`, "claude-acp-0.108.0", { model: "claude-haiku-5-5", login: true });
		S0.MR = newRemote("m", { "README.md": "m\n", "CLAUDE.md": `# Proyecto\n\nLa palabra clave del proyecto es ${w.a}.\n` });
		cloneInto(S0.M.ws, S0.MR.bare);
		save();
	}
	const M = S0.M;
	const { mg } = S0.MR;
	const A = await newConv("c6 A");
	const B = await newConv("c6 B");
	const ask = "Sin usar herramientas ni leer archivos: según las instrucciones del repo que tenés cargadas ahora (CLAUDE.md y reglas), ¿cuál es la palabra clave del proyecto y cuál es el color oficial? Respondé solo: palabra=<x> color=<y o ninguno>";
	const turn = async (body, conv) => {
		const mark = logMark(M.sid);
		const d = await msgDone((await send(M.name, body, { conv })).id, 240_000);
		return { state: d?.state, text: d?.result_text ?? "", log: logSince(M.sid, mark).filter((l) => /session|checkout|instructions|reopened/.test(l)) };
	};
	const t1 = await turn(ask, A);
	check("m1 (new session) sees the first CLAUDE.md", t1.text.includes(w.a), t1);
	const t2 = await turn("Respondé solo OK", B);
	const t3 = await turn("Respondé solo OK", A);
	check("m3 resumes A (opened, closed by B, resumed)", t3.log.some((l) => /resumed session/.test(l)), { t2: t2.log, t3: t3.log });
	push(mg, "c6 new instructions", { "CLAUDE.md": `# Proyecto\n\nLa palabra clave del proyecto es ${w.b}.\n`, ".claude/rules/x.md": `# Regla\n\nEl color oficial del proyecto es ${w.v}.\n` });
	await sleep(WAIT);
	const t4 = await turn(ask, A);
	const reopened4 = t4.log.filter((l) => /instructions changed: reopened/.test(l)).length;
	check("m4: sync → updated, ONE reopen, the agent sees the new CLAUDE.md and the rule", reopened4 === 1 && t4.text.includes(w.b) && t4.text.includes(w.v) && t4.log.some((l) => /checkout: actualizado/.test(l)), t4);
	const t5 = await turn("Respondé solo OK", A);
	check("m5 without changes: no reopen", !t5.log.some((l) => /reopened|resumed session|new session/.test(l)), t5);
	push(mg, "c6 delete CLAUDE.md", { "CLAUDE.md": null });
	await sleep(WAIT);
	const t6 = await turn("Sin usar herramientas ni leer archivos: ¿el CLAUDE.md del repo sigue entre tus instrucciones cargadas ahora? ¿Qué palabra clave del proyecto tenés vigente? Respondé en dos líneas: claude_md=<si|no|no sé> y palabra=<x o ninguna>", A);
	note("m6 after deleting CLAUDE.md (#1711 validates the deletion)", t6);
	S0.c6 = w;
	save();
	// What reached the transcript: each marker's count in the session's jsonl files.
	const tr = sh(`grep -rl '${w.a}' '${M.dir}/home/.claude/projects' 2>/dev/null | head -3`).out.split("\n").filter(Boolean);
	const counts = {};
	for (const f of tr) for (const k of Object.values(w)) counts[`${f.split("/").pop()}:${k}`] = Number(sh(`grep -o '${k}' '${f}' | wc -l`).out);
	note("markers in the transcript (jsonl)", counts);
};
C.c7 = async () => {
	const a = T();
	const { ws } = a;
	const { mg } = S0.TR;
	const id = `${a.name}-w${Date.now() % 1000}`;
	const mk = await api("POST", "/api/acp/works", { agent: a.name, id });
	const active = await until(async () => q("SELECT state FROM agent_works WHERE id = ?", id)[0]?.state === "active", 60_000);
	const wt = `${ws}/.st/ctx/${id}`;
	check("work active with its worktree", active && existsSync(wt), `${ev(mk)} ${wt}`);
	write(`${wt}/work.txt`, "work commit\n");
	G(wt, "add", "work.txt");
	G(wt, "commit", "-q", "-m", "work unpublished 1");
	write(`${wt}/work2.txt`, "uncommitted in the work\n");
	const w0 = { head: G(wt, "rev-parse", "HEAD"), branch: G(wt, "symbolic-ref", "--short", "HEAD"), status: G(wt, "status", "--porcelain"), reflog: G(ws, "reflog", "-n", "3", "--format=%h %gs", `work/${id}`) };
	const t = push(mg, "c7 upstream");
	await sleep(WAIT);
	await trigger(a);
	const s = await snap(a.name, ws);
	const w1 = { head: G(wt, "rev-parse", "HEAD"), branch: G(wt, "symbolic-ref", "--short", "HEAD"), status: G(wt, "status", "--porcelain"), reflog: G(ws, "reflog", "-n", "3", "--format=%h %gs", `work/${id}`) };
	check("main advanced; the work's worktree, branch, status and reflog untouched", ok3(s, "updated") && s.head === t.slice(0, 8) && JSON.stringify(w0) === JSON.stringify(w1), { w0, w1, main: s.heads });
	// a message inside the work syncs nothing
	push(mg, "c7 upstream 2");
	await sleep(WAIT);
	const st0 = stateFile(ws);
	const f0 = fetches();
	const mark = logMark(a.sid);
	const m = await msgDone((await send(a.name, "st: status", { work: id })).id);
	const lines = logSince(a.sid, mark).filter((l) => /checkout/.test(l));
	const st1 = stateFile(ws);
	check("a message in the work: no check, no fetch, nothing moved", m?.state === "done" && st0.checkedAt === st1.checkedAt && fetches() === f0 && lines.length === 0 && G(ws, "rev-parse", "HEAD") === t, { checkedAt: [st0.checkedAt, st1.checkedAt], fetched: fetches() - f0, lines, statusLine: (m?.result_text ?? "").split("\n").find((l) => /checkout principal:/.test(l)) });
	note("st status inside the work (checkout line)", short((m?.result_text ?? "").split("checkout principal:")[1] ?? m?.result_text, 400));
	S0.work = id;
	save();
	await trigger(a);
};
C.c8 = async () => {
	// #1734 (main e5a8e460): a failed fetch keeps «error de fetch» inside the threshold, says it once in
	// the header even with nothing behind, and only a correct fetch clears it.
	const a = T();
	const { ws } = a;
	const { bare, mg } = S0.TR;
	const FNOTE = new RegExp(`checkout fetch-error: el fetch del checkout principal falló \\(comprobado con git [^)]*\\): no se sabe si está al nivel de origin/${REF}`);
	await sleep(WAIT);
	renameSync(bare, `${bare}.off`);
	const X = await newConv("c8 X");
	const r1 = await trigger(a, "hola 1", X);
	const s1 = await snap(a.name, ws);
	check("(a) remote gone, nothing behind → fetch-error, never «al día»; header says it", ok3(s1, "fetch-error") && !/al día/.test(s1.api.summary) && FNOTE.test(r1.text), { fetchAttempts: r1.fetched, api: s1.api, header: short(r1.text.slice(r1.text.indexOf("checkout fetch-error")), 300) });
	const r2 = await trigger(a, "hola 2");
	const s2 = await snap(a.name, ws);
	const st2 = stateFile(ws);
	check("(b) another opening inside the threshold (no fetch) → still fetch-error, not current", ok3(s2, "fetch-error") && !/al día/.test(s2.api.summary) && st2.fetchTriedAt !== st2.fetchedAt, { api: s2.api, fetchTriedAt: st2.fetchTriedAt, fetchedAt: st2.fetchedAt, log: r2.log.filter((l) => /checkout:/.test(l)) });
	await sleep(WAIT);
	const r3 = await trigger(a, "hola 3", X);
	const s3 = await snap(a.name, ws);
	check("(c) same session, next check (fetch fails again) → fetch-error, header NOT repeated", ok3(s3, "fetch-error") && !/checkout fetch-error/.test(r3.text) && r3.log.some((l) => /checkout: error de fetch/.test(l)), { api: s3.api, reply: short(r3.text, 300), log: r3.log.filter((l) => /checkout:/.test(l)) });
	renameSync(`${bare}.off`, bare);
	const r4 = await trigger(a, "hola 4");
	const s4 = await snap(a.name, ws);
	check("(d) remote back, still inside the threshold (no fetch yet) → still fetch-error", ok3(s4, "fetch-error"), { api: s4.api?.summary, log: r4.log.filter((l) => /checkout:/.test(l)) });
	await sleep(WAIT);
	const f0 = fetches();
	const r5 = await trigger(a, "hola 5");
	const s5 = await snap(a.name, ws);
	check("(e) past the threshold, a correct fetch clears it → current", ok3(s5, "current") && fetches() - f0 === 1, { api: s5.api?.summary, fetched: fetches() - f0 });
	// (f) failed fetch with commits already known (behind > 0): header «atrasado … el fetch falló»
	push(mg, "c8 a");
	G(ws, "fetch", "-q", "origin");
	renameSync(bare, `${bare}.off`);
	await sleep(WAIT);
	const r6 = await trigger(a);
	const s6 = await snap(a.name, ws);
	check("(f) fetch failed with commits already known → fetch-error with behind, nothing moved; header «atrasado … el fetch falló»", ok3(s6, "fetch-error") && s6.api.behind >= 1 && /checkout atrasado \d+: el fetch falló/.test(r6.text), { api: s6.api, header: short(r6.text, 400) });
	// (g) unreachable host (connection refused)
	renameSync(`${bare}.off`, bare);
	G(ws, "remote", "set-url", "origin", "git://127.0.0.1:21698/t.git");
	await sleep(WAIT);
	await trigger(a);
	const s7 = await snap(a.name, ws);
	check("(g) connection refused → fetch-error", ok3(s7, "fetch-error"), { api: s7.api?.summary });
	G(ws, "remote", "set-url", "origin", bare);
	await sleep(WAIT);
	await trigger(a);
	const s8 = await snap(a.name, ws);
	check("(h) remote fixed, past the threshold → updated", ok3(s8, "updated"), s8.api?.summary);
};
C.c9 = async () => {
	// #1735 (main e5a8e460): W's origin is the 200 MB-behind repo (2000 objects) behind slowproxy.mjs
	// (127.0.0.1:21691 → git daemon 21690, 4 MB/s). (a) with FETCH_S lowered to 20 in the lab copy;
	// (b, c9b) with the real 120 s. Times: claim (started_at) → finished_at.
	const D = `${L}/git/daemon`;
	if (!S0.W) {
		S0.W = await newAgent(`${S0.T.name.slice(0, -1)}w`, "st-test-agent", { slots: 2 });
		const base = G(`${D}/manymg`, "rev-parse", "HEAD~1");
		sh(`rm -rf '${D}/manybase.git' && git init -q --bare -b main '${D}/manybase.git' && git -C '${D}/manymg' push -q '${D}/manybase.git' ${base}:refs/heads/main ${base}:refs/heads/develop`);
		cloneInto(S0.W.ws, `${D}/manybase.git`);
		G(S0.W.ws, "config", "--unset", "remote.origin.uploadpack");
		G(S0.W.ws, "remote", "set-url", "origin", "git://127.0.0.1:21691/many.git");
		save();
	}
	const W = S0.W;
	const PACK = `${W.ws}/.git/objects/pack`;
	const DECOY = `${PACK}/tmp_pack_DECOYqa1707`;
	if (!existsSync(DECOY)) writeFileSync(DECOY, `decoy of another git, not of the sync ${Date.now()}\n`);
	const decoy0 = sha256(DECOY);
	const tmpList = () => sh(`ls -A '${PACK}' | grep '^tmp_pack' || true`).out.split("\n").filter(Boolean);
	const gitMB = () => Number(sh(`du -sm '${W.ws}/.git' | cut -f1`).out);
	const times = (id) => {
		const m = row(id);
		return { slot: m.slot, claimToFinishMs: Date.parse(m.finished_at) - Date.parse(m.started_at), state: m.state };
	};
	// Every git process of W's agent while a sync runs: any gc/prune/repack would show here.
	const sampler = () => {
		const seen = new Set();
		const iv = setInterval(() => {
			for (const p of procs()) if (p.home === `${W.dir}/home` && /\bgit\b|git-/.test(p.cmd)) seen.add(p.cmd.replace(/\s+/g, " ").slice(0, 120));
			for (const f of tmpList()) seen.add(`pack dir: ${f}`);
		}, 100);
		return () => (clearInterval(iv), [...seen]);
	};
	const one = async (label, conv) => {
		const before = tmpList();
		const stop = sampler();
		const r = await trigger(W, "hola", conv);
		const gits = stop();
		const s = await snap(W.name, W.ws);
		const out = { label, ...times(r.id), api: { state: s.api?.state, reason: s.api?.reason, behind: s.api?.behind, summary: s.api?.summary }, header: short(r.text.slice(Math.max(0, r.text.indexOf("checkout"))), 260), tmpBefore: before, tmpAfter: tmpList(), decoy: sha256(DECOY) === decoy0, gitMB: gitMB(), head: s.head, gits, during: gits.filter((c) => c.startsWith("pack dir: ")), gcOrPrune: gits.filter((c) => /(^|\/|\s)git(\s+-c\s+\S+)*\s+(gc|prune|repack|maintenance|prune-packed)(\s|$)|git-(gc|prune|repack)\b/.test(c)) };
		note(`c9 ${label}`, out);
		return out;
	};
	const bound = Number(/^export const FETCH_S = (\d+)/m.exec(readFileSync(`${LAB}/ws/.acp-runtime/st/checkout.mjs`, "utf8"))?.[1]);
	if (process.env.C9 !== "b") {
		const conv = await newConv("c9 cut");
		const a1 = await one(`cut 1 (FETCH_S ${bound})`, conv);
		check("(a) fetch over the bound → fetch-error, reason fetch-timeout, «el fetch superó el tope»", a1.api.state === "fetch-error" && a1.api.reason === "fetch-timeout" && /el fetch superó el tope/.test(a1.api.summary) && a1.claimToFinishMs >= bound * 1000, a1);
		check("(a) no tmp_pack_* of that attempt left; the decoy stays byte for byte; no gc/prune/repack ran", a1.tmpAfter.length === 1 && a1.tmpAfter[0] === "tmp_pack_DECOYqa1707" && a1.decoy && a1.gcOrPrune.length === 0, { before: a1.tmpBefore, during: a1.during, after: a1.tmpAfter, decoy: a1.decoy, gits: a1.gits });
		check("(a) header says it once («no se sabe si está al nivel», with the bound)", /checkout fetch-error: el fetch del checkout principal falló[^)]*el fetch superó el tope/.test(a1.header), a1.header);
		await sleep(WAIT);
		const a2 = await one("cut 2 (retry past the threshold, same session)", conv);
		check("(a) retry cut again: still nothing left, garbage does not grow, header not repeated", a2.api.reason === "fetch-timeout" && a2.tmpAfter.length === 1 && a2.decoy && a2.gcOrPrune.length === 0 && !/checkout fetch-error/.test(a2.header) && a2.gitMB <= a1.gitMB + 1, { a1MB: a1.gitMB, a2MB: a2.gitMB, after: a2.tmpAfter, header: a2.header });
	}
	if (process.env.C9 !== "a") {
		check("(b) the lab copy runs with the real bound", bound === 120, bound);
		await sleep(WAIT);
		const b1 = await one(`converge (FETCH_S ${bound})`);
		check("(b) with 120 s the fetch finishes → updated; only the decoy left", b1.api.state === "updated" && b1.tmpAfter.length === 1 && b1.decoy, b1);
		note("c9 (b) numbers", { claimToFinishMs: b1.claimToFinishMs, gitMB: b1.gitMB, developer: "53 s, 192 MB" });
	}
};
C.c10 = async () => {
	// U never had a message of its main checkout: GET /agents → checkout null; st status from a work says «desconocido».
	const u = S0.U;
	const ar = await agentRow(u.name);
	check("before the first check: GET /agents checkout null", ar.checkout == null, short(ar.checkout));
	// a work needs a repo: U's workspace becomes one with a commit and NO origin
	G(u.ws, "init", "-q", "-b", "main");
	G(u.ws, "config", "user.name", "agent");
	G(u.ws, "config", "user.email", "agent@lab.invalid");
	write(`${u.ws}/.git/info/exclude`, ".st/\n");
	write(`${u.ws}/README.md`, "u\n");
	G(u.ws, "add", "README.md");
	G(u.ws, "commit", "-q", "-m", "u init");
	const id = `${u.name}-w`;
	const mk = await api("POST", "/api/acp/works", { agent: u.name, id });
	await until(async () => q("SELECT state FROM agent_works WHERE id = ?", id)[0]?.state === "active", 60_000);
	const m = await msgDone((await send(u.name, "st: status", { work: id })).id);
	const line = (m?.result_text ?? "").match(/checkout principal: [^\n]*/)?.[0];
	check("st status (from a work, before any check): «desconocido · todavía no se comprobó»", /desconocido · todavía no se comprobó/.test(line ?? ""), { work: ev(mk), line: line ?? short(m?.result_text, 400), api: short((await agentRow(u.name)).checkout) });
	// repo without origin → unknown (no-origin)
	const r0 = await trigger(u, "st: status");
	const s2 = await agentRow(u.name);
	check("repo without origin → unknown (no-origin), not «al día»", s2.checkout?.state === "unknown" && s2.checkout.reason === "no-origin" && !/al día/.test(s2.checkout.summary), { summary: s2.checkout?.summary, st: r0.text.match(/checkout principal: [^\n]*/)?.[0] });
	// not a repo: V's workspace has no git
	if (!S0.V) {
		S0.V = await newAgent(`${u.name.slice(0, -1)}v`, "st-test-agent");
		save();
	}
	await trigger(S0.V);
	const s = await agentRow(S0.V.name);
	check("workspace not a repo → not-repo, «no es repo»", s.checkout?.state === "not-repo" && /no es repo/.test(s.checkout.summary), s.checkout?.summary);
};
C.c10h = async () => {
	// the header note once per change of state, per session (same conversation, T)
	const a = T();
	const { ws } = a;
	const conv = await newConv("c10 header");
	write(`${ws}/README.md`, "dirty for c10\n");
	push(S0.TR.mg, "c10 behind");
	await sleep(WAIT);
	const h1 = await trigger(a, "hola 1", conv);
	await sleep(WAIT);
	const h2 = await trigger(a, "hola 2", conv);
	G(ws, "checkout", "--", "README.md");
	write(`${ws}/README.md`, "staged for c10\n");
	G(ws, "add", "README.md");
	await sleep(WAIT);
	const h3 = await trigger(a, "hola 3", conv);
	const has = (r) => /checkout atrasado/.test(r.text);
	check("header: note on the 1st, not on the 2nd (same state), again on a change of reason", has(h1) && !has(h2) && has(h3), { h1: short(h1.text, 200), h2: short(h2.text, 200), h3: short(h3.text, 200), log: [h2.log, h3.log] });
	G(ws, "reset", "-q", "--hard", "HEAD");
	const st = await msgDone((await send(a.name, "st: status", { conv })).id);
	note("st status line (T)", (st?.result_text ?? "").match(/checkout principal: [^\n]*/)?.[0]);
	await trigger(a);
	note("T final", (await snap(a.name, ws)).api?.summary);
};

await setup();
const order = ONLY.length ? ONLY : ["c1", "c8"];
for (const s of order) {
	ctx.scen = s;
	await C[s]().catch((e) => check("scenario crashed", false, e.stack));
}
console.log(`done: ${ctx.failures} failure(s)`);
process.exit(ctx.failures ? 1 : 0);
