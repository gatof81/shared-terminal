/**
 * acp/works.scripts.test.ts — the three container scripts of acp/works.ts run
 * for real (sh + git) against a throwaway repo standing in for the agent's
 * workspace: what they report, and that they never touch what is there.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLEAN, CREATE, HEADS, INSPECT, PREFLIGHT, WORKSPACE } from "./works.js";

let root: string;
let ws: string;
const env = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@t",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@t",
};
const git = (...a: string[]) => execFileSync("git", a, { env }).toString().trim();
// In a session container every process is the agent user's and readable; a CI
// host has others' (and non-dumpable ones of this user): the sweep looks only at
// the readable ones of this user, as there.
const OWN_PROCS =
	'for p in $(for q in /proc/[0-9]*; do [ -O "$q" ] && readlink "$q/cwd" >/dev/null 2>&1 && [ -r "$q/environ" ] && echo "$q"; done); do';
function run(script: string, ...args: string[]) {
	const text = script.replaceAll(WORKSPACE, ws).replace("for p in /proc/[0-9]*; do", OWN_PROCS);
	const r = spawnSync("sh", ["-c", text, "sh", ...args], { env });
	const lines = r.stdout.toString().trim().split("\n").filter(Boolean);
	return { code: r.status, lines: lines.filter((l) => !l.startsWith("free_kb=")), all: lines };
}

beforeAll(() => {
	root = mkdtempSync(path.join(tmpdir(), "works-"));
	ws = path.join(root, "ws");
	git("init", "-q", "--bare", "-b", "main", path.join(root, "remote.git"));
	git("clone", "-q", path.join(root, "remote.git"), path.join(root, "seed"));
	git("-C", path.join(root, "seed"), "commit", "-q", "--allow-empty", "-m", "init");
	git("-C", path.join(root, "seed"), "push", "-q", "origin", "HEAD:main");
	git("clone", "-q", path.join(root, "remote.git"), ws);
	mkdirSync(path.join(ws, ".st/acp/ctx"), { recursive: true });
	writeFileSync(path.join(ws, ".st/.gitignore"), "*\n");
	writeFileSync(path.join(ws, ".st/acp/ctx/viejo.json"), "{}");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("works: container scripts", () => {
	it("preflight: free space, the remote's default branch, what is in the way, a bad base", () => {
		const head = git("-C", ws, "rev-parse", "origin/main");
		const ok = run(PREFLIGHT, "st-1", "");
		expect(ok.all[0]).toMatch(/^free_kb=\d+$/);
		expect(ok.lines).toEqual(["base=origin/main", `sha=${head}`]);
		expect(run(PREFLIGHT, "viejo", "").lines).toContain("exists=session");
		expect(run(PREFLIGHT, "x", "no-such-ref").lines).toEqual(["bad-base=no-such-ref"]);
	});

	it("preflight without a base: the project's reference branch (#1710); one not on origin is refused; a base given wins", () => {
		const seed = path.join(root, "seed");
		git("-C", seed, "commit", "-q", "--allow-empty", "-m", "dev");
		git("-C", seed, "push", "-q", "origin", "HEAD:develop");
		const dev = git("-C", seed, "rev-parse", "HEAD");
		const main = git("-C", ws, "rev-parse", "origin/main");
		try {
			expect(run(PREFLIGHT, "st-9", "", "develop").lines).toEqual([
				"base=origin/develop",
				`sha=${dev}`,
			]);
			expect(run(PREFLIGHT, "st-9", "", "").lines).toEqual(["base=origin/main", `sha=${main}`]);
			expect(run(PREFLIGHT, "st-9", "", "no-esta").lines).toEqual(["no-reference=no-esta"]);
			expect(run(PREFLIGHT, "st-9", "origin/main", "develop").lines).toEqual([
				"base=origin/main",
				`sha=${main}`,
			]);
		} finally {
			git("-C", ws, "update-ref", "-d", "refs/remotes/origin/develop");
			git("--git-dir", path.join(root, "remote.git"), "branch", "-D", "develop");
		}
	});

	it("create makes the worktree on work/<id> once; inspect tells ok / none / branch-only / other", () => {
		const sha = git("-C", ws, "rev-parse", "origin/main");
		expect(run(CREATE, "st-1", sha)).toMatchObject({ code: 0, lines: ["created"] });
		expect(git("-C", path.join(ws, ".st/ctx/st-1"), "symbolic-ref", "--short", "HEAD")).toBe(
			"work/st-1",
		);
		expect(run(CREATE, "st-1", sha)).toMatchObject({ code: 5, lines: ["exists"] });
		expect(run(PREFLIGHT, "st-1", "").lines).toEqual(
			expect.arrayContaining(["exists=directory", "exists=branch"]),
		);
		expect(run(INSPECT, "st-1").lines).toEqual(["state=ok", `sha=${sha}`]);
		expect(run(INSPECT, "st-2").lines).toEqual(["state=none"]);
		git("-C", ws, "branch", "work/st-3");
		expect(run(INSPECT, "st-3").lines).toEqual(["state=branch-only"]);
		mkdirSync(path.join(ws, ".st/ctx/st-4"));
		expect(run(INSPECT, "st-4").lines).toEqual(["state=other"]);
		// The main checkout never sees any of it.
		expect(git("-C", ws, "status", "--porcelain")).toBe("");
	});
});

describe("works: what each worktree is on (#1716)", () => {
	it("HEAD, its branch and the distance to the reference; detached, no reference, not a worktree", () => {
		const base = git("-C", ws, "rev-parse", "origin/main");
		run(CREATE, "cabeza", base);
		run(CREATE, "suelta", base);
		const dir = path.join(ws, ".st/ctx/cabeza");
		git("-C", dir, "commit", "-q", "--allow-empty", "-m", "uno");
		git("-C", dir, "commit", "-q", "--allow-empty", "-m", "dos");
		git("-C", dir, "checkout", "-q", "-b", "fix/pr");
		const head = git("-C", dir, "rev-parse", "HEAD");
		git("-C", path.join(ws, ".st/ctx/suelta"), "checkout", "-q", "--detach");
		mkdirSync(path.join(ws, ".st/ctx/hueco"), { recursive: true });
		expect(run(HEADS, "", "cabeza", "suelta", "hueco", "no-hay").lines).toEqual([
			"ref=main",
			`work=cabeza ${head} fix/pr 0	2`,
			`work=suelta ${base} - 0	0`,
		]);
		expect(run(HEADS, "no-esta", "cabeza").lines).toEqual([`work=cabeza ${head} fix/pr - -`]);
		// Read only: nothing in the main checkout or the worktrees changed.
		expect(git("-C", ws, "status", "--porcelain")).toBe("");
		expect(git("-C", dir, "status", "--porcelain")).toBe("");
	});
});

describe("works: the cleaning's checks", () => {
	let sha = "";
	const wt = (id: string) => path.join(ws, ".st/ctx", id);
	const clean = (id: string, mode = "remove") => run(CLEAN, id, sha, mode).lines;
	const reasons = (id: string) => clean(id, "check").filter((l) => l.startsWith("reason="));
	beforeAll(() => {
		sha = git("-C", ws, "rev-parse", "origin/main");
	});

	it("an untouched work is removed without --force; the branch stays; a second run finds it absent", () => {
		run(CREATE, "limpio", sha);
		expect(clean("limpio")).toEqual(["removed"]);
		expect(git("-C", ws, "rev-parse", "work/limpio")).toBe(sha);
		expect(clean("limpio")).toEqual(["absent"]);
	});

	it("uncommitted changes, unpublished commits and ignored files other than node_modules/ and dist/ hold it", () => {
		run(CREATE, "sucio", sha);
		writeFileSync(path.join(wt("sucio"), "nuevo.txt"), "x");
		expect(reasons("sucio")).toEqual([
			expect.stringMatching(/^reason=cambios sin commitear: \?\? nuevo\.txt/),
		]);
		git("-C", wt("sucio"), "add", "nuevo.txt");
		git("-C", wt("sucio"), "commit", "-q", "-m", "trabajo");
		expect(reasons("sucio")).toEqual([expect.stringMatching(/^reason=commits sin publicar/)]);
		// Published (any remote ref — here a PR-style one, no branch): preserved.
		git("-C", wt("sucio"), "push", "-q", "origin", "HEAD:refs/pull/1/head");
		expect(reasons("sucio")).toEqual([]);
		writeFileSync(path.join(wt("sucio"), ".gitignore"), "node_modules/\ndist/\n.env\n");
		git("-C", wt("sucio"), "add", ".gitignore");
		git("-C", wt("sucio"), "commit", "-q", "-m", "ignores");
		git("-C", wt("sucio"), "push", "-q", "origin", "HEAD:refs/pull/1/head");
		for (const d of ["node_modules/a", "web/dist", "web/node_modules/b"])
			mkdirSync(path.join(wt("sucio"), d), { recursive: true });
		writeFileSync(path.join(wt("sucio"), "web/dist/x.js"), "x");
		writeFileSync(path.join(wt("sucio"), "node_modules/a/i.js"), "x");
		expect(reasons("sucio")).toEqual([]);
		writeFileSync(path.join(wt("sucio"), ".env"), "SECRET=1");
		expect(reasons("sucio")).toEqual([
			expect.stringMatching(/^reason=archivos ignorados que se perderían: \.env/),
		]);
		// With a reason, "remove" removes nothing.
		expect(clean("sucio")).not.toContain("removed");
		expect(execFileSync("ls", ["-a", wt("sucio")]).toString()).toContain(".env");
	});

	it("a detached HEAD with a commit of its own holds it; the commit keeps its ref", () => {
		run(CREATE, "suelto", sha);
		git("-C", wt("suelto"), "checkout", "-q", "--detach");
		git("-C", wt("suelto"), "commit", "-q", "--allow-empty", "-m", "fuera de la rama");
		const head = git("-C", wt("suelto"), "rev-parse", "--short", "HEAD");
		expect(reasons("suelto")).toEqual([`reason=HEAD no está en work/suelto: detached en ${head}`]);
		expect(clean("suelto")).not.toContain("removed");
		expect(git("-C", wt("suelto"), "rev-parse", "--short", "HEAD")).toBe(head);
	});

	it("a rebase stopped half-way holds it", () => {
		run(CREATE, "rebase", sha);
		writeFileSync(path.join(wt("rebase"), "f.txt"), "a\n");
		git("-C", wt("rebase"), "add", "f.txt");
		git("-C", wt("rebase"), "commit", "-q", "-m", "a");
		git("-C", wt("rebase"), "push", "-q", "origin", "HEAD:refs/pull/2/head");
		git("-C", wt("rebase"), "checkout", "-q", "-b", "otra", sha);
		writeFileSync(path.join(wt("rebase"), "f.txt"), "b\n");
		git("-C", wt("rebase"), "add", "f.txt");
		git("-C", wt("rebase"), "commit", "-q", "-m", "b");
		git("-C", wt("rebase"), "checkout", "-q", "work/rebase");
		const r = spawnSync("git", ["-C", wt("rebase"), "rebase", "-q", "otra"], { env });
		expect(r.status).not.toBe(0);
		// Resolved and staged, not continued: the status is clean, the branch tip
		// untouched — only the stopped rebase (and its detached HEAD) tells.
		writeFileSync(path.join(wt("rebase"), "f.txt"), "b\n");
		git("-C", wt("rebase"), "add", "f.txt");
		expect(reasons("rebase")).toEqual([
			expect.stringMatching(/^reason=HEAD no está en work\/rebase: detached en /),
			"reason=operación de git a medias en el trabajo: rebase-merge",
		]);
		expect(clean("rebase")).not.toContain("removed");
	});

	it("a process with its cwd in the worktree, or ST_WORK=<id> in its environment, holds it", async () => {
		run(CREATE, "vivo", sha);
		const inside = spawn("sleep", ["30"], { cwd: wt("vivo") });
		const tagged = spawn("sleep", ["30"], { cwd: root, env: { ...process.env, ST_WORK: "vivo" } });
		try {
			await new Promise((ok) => setTimeout(ok, 200));
			const r = reasons("vivo");
			expect(r).toEqual(
				expect.arrayContaining([
					`reason=proceso ${inside.pid} (sleep 30 ) con cwd en el trabajo`,
					`reason=proceso ${tagged.pid} (sleep 30 ) del trabajo (ST_WORK)`,
				]),
			);
		} finally {
			inside.kill();
			tagged.kill();
		}
		await new Promise((ok) => setTimeout(ok, 200));
		expect(clean("vivo")).toEqual(["removed"]);
	});

	// #507: a stand-in runner (`…/st/runner.mjs`, leading its own group like the
	// real one under flock) with a child in its group (the session's Claude / MCP)
	// and a detached one (a shell the agent started), both with cwd in the work.
	it("the agent's own ACP session is a `session=` line; a detached process of the agent is a reason", async () => {
		run(CREATE, "sesion", sha);
		mkdirSync(path.join(root, "st"), { recursive: true });
		const runner = path.join(root, "st/runner.mjs");
		writeFileSync(
			runner,
			`import { spawn } from "node:child_process";
const cwd = process.argv[2];
const own = spawn("sleep", ["30"], { cwd, stdio: "ignore" });
const shell = spawn("sleep", ["31"], { cwd, stdio: "ignore", detached: process.argv[3] === "shell" });
console.log(JSON.stringify({ own: own.pid, shell: shell.pid }));
setTimeout(() => {}, 30_000);`,
		);
		const start = async (mode: string) => {
			const p = spawn(process.execPath, [runner, wt("sesion"), mode], { detached: true });
			const line = await new Promise<string>((ok) => p.stdout.once("data", (b) => ok(String(b))));
			return { p, ...(JSON.parse(line) as { own: number; shell: number }) };
		};
		const kill = (...pgids: number[]) => {
			for (const g of pgids)
				try {
					process.kill(-g, "SIGKILL");
				} catch {}
		};
		const only = await start("session");
		try {
			const out = clean("sesion");
			expect(out).toEqual(
				expect.arrayContaining([
					`session=${only.own} (sleep 30 )`,
					`session=${only.shell} (sleep 31 )`,
				]),
			);
			expect(out.filter((l) => !l.startsWith("session="))).toEqual([]);
		} finally {
			kill(only.p.pid as number);
		}
		const mixed = await start("shell");
		try {
			expect(clean("sesion")).toEqual(
				expect.arrayContaining([
					`session=${mixed.own} (sleep 30 )`,
					`reason=proceso ${mixed.shell} (sleep 31 ) con cwd en el trabajo`,
				]),
			);
		} finally {
			kill(mixed.p.pid as number, mixed.shell);
		}
		await new Promise((ok) => setTimeout(ok, 200));
		expect(clean("sesion")).toEqual(["removed"]);
	});
});
