/**
 * acp/checkout.scripts.test.ts — the main checkout's sync (#1706,
 * acp-runtime/checkout.mjs) run for real (sh + git + flock) against throwaway
 * repos standing in for an agent's workspace: it advances by fast-forward only
 * when nothing can be lost, and otherwise says why and leaves everything as it
 * was — works' worktrees and every branch but the default one included.
 */

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

interface State {
	state: string;
	reason: string | null;
	head: string | null;
	target: string | null;
	default: string | null;
	named: string | null;
	behind: number | null;
	branch: string | null;
	operation: string | null;
	path: string | null;
	detail: string | null;
	checkedAt: string;
	fetchedAt: string | null;
}
type Lock = { held: boolean; busy: boolean; release: () => Promise<void> };
interface Checkout {
	check: (
		cwd: string,
		stateDir: string,
		o: { opening: boolean; everyMs: number; waitS?: number; fetchS?: number; named?: string },
	) => Promise<{ c: State; ran: boolean }>;
	hold: (stateDir: string, file: string, o?: { shared?: boolean; waitS?: number }) => Promise<Lock>;
	summary: (c: Record<string, unknown> | null) => string;
	headerNote: (c: Record<string, unknown>) => string | null;
	headOf: (cwd: string) => string | null;
	moved: (cwd: string, from: string | null, to: string | null) => Promise<Moved | null>;
	movedNote: (mv: Moved | null) => string | null;
	legacyNote: (head: string | null) => string | null;
	SYNC_LOCK: string;
	TURN_LOCK: string;
}
interface Moved {
	advanced: boolean;
	gone: boolean;
	from: string;
	to: string;
	commits: number | null;
	files: string[];
	lockfiles: string[];
}
// A path in a variable: the module is the runner's plain JS, with no types.
const MODULE = path.resolve(__dirname, "../../../acp-runtime/checkout.mjs");
let m: Checkout;

const env = {
	...process.env,
	GIT_AUTHOR_NAME: "t",
	GIT_AUTHOR_EMAIL: "t@t",
	GIT_COMMITTER_NAME: "t",
	GIT_COMMITTER_EMAIL: "t@t",
};
const quiet = { env, stdio: ["ignore", "pipe", "pipe"] as ("ignore" | "pipe")[] };
const git = (cwd: string, ...a: string[]) =>
	execFileSync("git", ["-C", cwd, ...a], quiet)
		.toString()
		.trim();

let root: string;
let n = 0;

/** A remote with one commit on main, the agent's clone of it, and a seed clone that pushes. */
function fresh() {
	const dir = path.join(root, String(++n));
	const remote = path.join(dir, "remote.git");
	const seed = path.join(dir, "seed");
	const ws = path.join(dir, "ws");
	const state = path.join(dir, "state");
	mkdirSync(state, { recursive: true });
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], quiet);
	execFileSync("git", ["clone", "-q", remote, seed], quiet);
	writeFileSync(path.join(seed, "CLAUDE.md"), "v1\n");
	git(seed, "add", ".");
	git(seed, "commit", "-q", "-m", "init");
	git(seed, "push", "-q", "origin", "HEAD:main");
	execFileSync("git", ["clone", "-q", remote, ws], quiet);
	/** One more commit on the remote's main (CLAUDE.md, or `file`). */
	const push = (text: string, file = "CLAUDE.md") => {
		mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
		writeFileSync(path.join(seed, file), text);
		git(seed, "add", ".");
		git(seed, "commit", "-q", "-m", text.trim());
		git(seed, "push", "-q", "origin", "HEAD:main");
		return git(seed, "rev-parse", "HEAD");
	};
	/** One more commit on the remote's `branch` (born from main if it is new). */
	const pushTo = (branch: string, text: string, file = "CLAUDE.md") => {
		git(seed, "checkout", "-q", "-B", branch, `origin/${branch === "main" ? "main" : branch}`);
		writeFileSync(path.join(seed, file), text);
		git(seed, "add", ".");
		git(seed, "commit", "-q", "-m", text.trim());
		git(seed, "push", "-q", "origin", `HEAD:${branch}`);
		const tip = git(seed, "rev-parse", "HEAD");
		git(seed, "checkout", "-q", "-B", "main", "origin/main");
		return tip;
	};
	/** One check as when a session opens; `everyMs` 0: it fetches too. `named`: the project's reference. */
	const sync = async (everyMs = 0, named = "") =>
		(await m.check(ws, state, { opening: true, everyMs, named })).c;
	const head = () => git(ws, "rev-parse", "HEAD");
	const branches = () => git(ws, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads");
	return { dir, remote, seed, ws, state, push, pushTo, sync, head, branches };
}

beforeAll(async () => {
	m = (await import(MODULE)) as Checkout;
	root = mkdtempSync(path.join(tmpdir(), "checkout-sync-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the main checkout's sync", () => {
	it("on the default branch: fetches and advances by fast-forward; then it is current", async () => {
		const r = fresh();
		const tip = r.push("v2\n");
		const c = await r.sync();
		expect(c).toMatchObject({
			state: "updated",
			default: "main",
			target: tip,
			head: tip,
			behind: 0,
		});
		expect(c.fetchedAt).toBe(c.checkedAt);
		expect(r.head()).toBe(tip);
		expect(readFileSync(path.join(r.ws, "CLAUDE.md"), "utf8")).toBe("v2\n");
		expect(git(r.ws, "symbolic-ref", "--short", "HEAD")).toBe("main");
		expect(await r.sync()).toMatchObject({ state: "current", behind: 0, head: tip });
	});

	it("with HEAD detached: advances too, HEAD stays detached and no branch moves", async () => {
		const r = fresh();
		git(r.ws, "checkout", "-q", "--detach");
		git(r.ws, "branch", "feat/a");
		const before = r.branches();
		const tip = r.push("v2\n");
		expect(await r.sync()).toMatchObject({ state: "updated", head: tip });
		expect(r.head()).toBe(tip);
		expect(() => git(r.ws, "symbolic-ref", "-q", "HEAD")).toThrow();
		expect(r.branches()).toBe(before);
	});

	it("the fetch only past its bound: within it, it compares with what was fetched last", async () => {
		const r = fresh();
		const first = await r.sync(60_000);
		expect(first).toMatchObject({ state: "current" });
		r.push("v2\n");
		const second = await r.sync(60_000);
		expect(second).toMatchObject({ state: "current", fetchedAt: first.fetchedAt });
		// Not opening and checked within the bound: nothing runs at all.
		const t = await m.check(r.ws, r.state, { opening: false, everyMs: 60_000 });
		expect(t.ran).toBe(false);
	});

	it("changes in tracked files, or in the index: atrasado, nothing touched", async () => {
		const r = fresh();
		const old = r.head();
		r.push("v2\n");
		writeFileSync(path.join(r.ws, "CLAUDE.md"), "local\n");
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "dirty", behind: 1 });
		expect(readFileSync(path.join(r.ws, "CLAUDE.md"), "utf8")).toBe("local\n");
		git(r.ws, "add", "CLAUDE.md");
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "index" });
		expect(git(r.ws, "diff", "--cached", "--name-only")).toBe("CLAUDE.md");
		expect(r.head()).toBe(old);
	});

	it("an untracked file the advance would overwrite: not advanced, the file kept and named", async () => {
		const r = fresh();
		const old = r.head();
		r.push("del remoto\n", "nuevo.txt");
		writeFileSync(path.join(r.ws, "nuevo.txt"), "mío\n");
		expect(await r.sync()).toMatchObject({
			state: "behind",
			reason: "untracked",
			path: "nuevo.txt",
		});
		expect(readFileSync(path.join(r.ws, "nuevo.txt"), "utf8")).toBe("mío\n");
		expect(r.head()).toBe(old);
		// An untracked file that does not collide is no obstacle.
		rmSync(path.join(r.ws, "nuevo.txt"));
		writeFileSync(path.join(r.ws, "otro.txt"), "mío\n");
		expect(await r.sync()).toMatchObject({ state: "updated" });
		expect(existsSync(path.join(r.ws, "otro.txt"))).toBe(true);
	});

	it("an IGNORED file the advance would overwrite (git would do it silently): not advanced, kept", async () => {
		const r = fresh();
		writeFileSync(path.join(r.ws, ".git/info/exclude"), ".env\nbuild/\n");
		const old = r.head();
		r.push("del remoto\n", ".env");
		writeFileSync(path.join(r.ws, ".env"), "SECRETO=mío\n");
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "untracked", path: ".env" });
		expect(readFileSync(path.join(r.ws, ".env"), "utf8")).toBe("SECRETO=mío\n");
		expect(r.head()).toBe(old);
		// Inside an ignored directory, and where a parent is an untracked file.
		const s = fresh();
		writeFileSync(path.join(s.ws, ".git/info/exclude"), "build/\n");
		s.push("x\n", "build/out.js");
		mkdirSync(path.join(s.ws, "build"));
		writeFileSync(path.join(s.ws, "build/out.js"), "mío\n");
		expect(await s.sync()).toMatchObject({ reason: "untracked", path: "build/out.js" });
		const t = fresh();
		t.push("x\n", "docs/a.md");
		writeFileSync(path.join(t.ws, "docs"), "un archivo\n");
		expect(await t.sync()).toMatchObject({ reason: "untracked", path: "docs" });
		// A tracked file that the target turns into a directory is not a collision.
		const u = fresh();
		u.push("archivo\n", "x");
		await u.sync();
		git(u.seed, "rm", "-q", "x");
		const tip = u.push("ahora es un directorio\n", "x/y");
		expect(await u.sync()).toMatchObject({ state: "updated", head: tip });
	});

	it("diverged (a local commit): atrasado por divergencia, the commit kept; only ahead is current", async () => {
		const r = fresh();
		r.push("v2\n");
		writeFileSync(path.join(r.ws, "local.txt"), "x\n");
		git(r.ws, "add", ".");
		git(r.ws, "commit", "-q", "-m", "local");
		const mine = r.head();
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "diverged" });
		expect(r.head()).toBe(mine);
		const s = fresh();
		writeFileSync(path.join(s.ws, "local.txt"), "x\n");
		git(s.ws, "add", ".");
		git(s.ws, "commit", "-q", "-m", "local");
		expect(await s.sync()).toMatchObject({ state: "current", behind: 0 });
	});

	it("on another branch: not touched, no branch moves", async () => {
		const r = fresh();
		git(r.ws, "checkout", "-q", "-b", "feat/x");
		const old = r.head();
		const before = r.branches();
		r.push("v2\n");
		expect(await r.sync()).toMatchObject({
			state: "behind",
			reason: "other-branch",
			branch: "feat/x",
		});
		expect([r.head(), git(r.ws, "symbolic-ref", "--short", "HEAD")]).toEqual([old, "feat/x"]);
		expect(r.branches()).toBe(before);
	});

	describe("the project's reference branch (#1710)", () => {
		/** A remote with develop (one commit past main) and the agent's clone, fetched. */
		const withDevelop = () => {
			const r = fresh();
			git(r.seed, "push", "-q", "origin", "HEAD:develop");
			const tip = r.pushTo("develop", "dev1\n");
			git(r.ws, "fetch", "-q", "origin");
			return { ...r, tip };
		};

		it("on the named branch: follows origin/<it> by fast-forward; main is never moved", async () => {
			const r = withDevelop();
			git(r.ws, "checkout", "-q", "-b", "develop", "origin/develop~1");
			const main = git(r.ws, "rev-parse", "main");
			const c = await r.sync(0, "develop");
			expect(c).toMatchObject({
				state: "updated",
				default: "develop",
				named: "develop",
				head: r.tip,
			});
			expect(git(r.ws, "rev-parse", "main")).toBe(main);
			expect(m.summary(c)).toContain("avanzó por fast-forward a origin/develop");
			// Another commit on develop: atrasado and advanced again; on main, never.
			const next = r.pushTo("develop", "dev2\n");
			r.push("main2\n", "otro.txt");
			expect(await r.sync(0, "develop")).toMatchObject({ state: "updated", head: next });
			expect(git(r.ws, "rev-parse", "main")).toBe(main);
		});

		it("a checkout on main when the reference is develop: never touched nor switched, and the reason names both", async () => {
			const r = withDevelop();
			const old = r.head();
			const before = r.branches();
			const c = await r.sync(0, "develop");
			expect(c).toMatchObject({
				state: "behind",
				reason: "other-branch",
				branch: "main",
				default: "develop",
			});
			expect([r.head(), git(r.ws, "symbolic-ref", "--short", "HEAD")]).toEqual([old, "main"]);
			expect(r.branches()).toBe(before);
			expect(m.summary(c)).toContain(
				"no avanzó: en otra rama: está en main, la referencia del proyecto es develop; no se toca ni se cambia de rama",
			);
			expect(m.headerNote(c)).toContain("está en main, la referencia del proyecto es develop");
			// Not behind (main has develop's commits): still said, never as «al nivel» alone.
			git(r.ws, "merge", "-q", "--no-edit", "origin/develop");
			const ahead = await r.sync(0, "develop");
			expect(ahead).toMatchObject({ state: "current", reason: "other-branch", branch: "main" });
			expect(m.summary(ahead)).toContain(
				"en otra rama: está en main, la referencia del proyecto es develop",
			);
			expect(m.headerNote(ahead)).toBeNull();
		});

		it("none named: the remote's default, and the reason says so", async () => {
			const r = withDevelop();
			git(r.ws, "checkout", "-q", "-b", "develop", "origin/develop");
			r.push("v2\n");
			const c = await r.sync();
			expect(c).toMatchObject({
				state: "behind",
				reason: "other-branch",
				default: "main",
				named: null,
			});
			expect(m.summary(c)).toContain(
				"en otra rama: está en develop, la referencia es main (la rama por defecto del remoto); no se toca",
			);
		});

		it("a named branch that is not on origin: desconocido, nothing touched, the name said", async () => {
			const r = fresh();
			const old = r.head();
			r.push("v2\n");
			const c = await r.sync(0, "develop");
			expect(c).toMatchObject({ state: "unknown", reason: "no-reference", named: "develop" });
			expect(r.head()).toBe(old);
			expect(m.summary(c)).toContain(
				"la rama de referencia del proyecto, develop, no está en origin",
			);
		});

		it("a change of the reference checks again at once, within the bound", async () => {
			const r = withDevelop();
			expect((await r.sync(60_000)).state).toBe("current");
			const again = await m.check(r.ws, r.state, {
				opening: false,
				everyMs: 60_000,
				named: "develop",
			});
			expect(again.ran).toBe(true);
			expect(again.c).toMatchObject({ reason: "other-branch", default: "develop" });
			const same = await m.check(r.ws, r.state, {
				opening: false,
				everyMs: 60_000,
				named: "develop",
			});
			expect(same.ran).toBe(false);
		});
	});

	it.each([
		"MERGE_HEAD",
		"CHERRY_PICK_HEAD",
		"REVERT_HEAD",
		"BISECT_LOG",
		"index.lock",
		"rebase-merge",
		"rebase-apply",
	])("an operation in progress (%s): not touched", async (f) => {
		const r = fresh();
		const old = r.head();
		r.push("v2\n");
		const p = path.join(r.ws, ".git", f);
		if (f.startsWith("rebase-")) mkdirSync(p);
		else writeFileSync(p, `${old}\n`);
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "operation", operation: f });
		expect(r.head()).toBe(old);
	});

	it("a fetch that fails: «error de fetch», never «al día», nothing touched", async () => {
		const r = fresh();
		const old = r.head();
		r.push("v2\n");
		git(r.ws, "fetch", "-q", "origin");
		rmSync(r.remote, { recursive: true, force: true });
		const c = await r.sync();
		expect(c).toMatchObject({ state: "fetch-error", behind: 1, fetchedAt: null });
		expect(r.head()).toBe(old);
		expect(m.summary({ ...c })).toMatch(
			/^error de fetch · el fetch falló y no se tocó nada \(contra lo último traído: 1 commits/,
		);
		// Up to date as far as it knows, still not «al día».
		const s = fresh();
		rmSync(s.remote, { recursive: true, force: true });
		expect(await s.sync()).toMatchObject({ state: "fetch-error", behind: 0 });
	});

	it("within the bound after a failed fetch: still «error de fetch», never «al día», until a fetch succeeds (#1734)", async () => {
		const r = fresh();
		const away = `${r.remote}.away`;
		renameSync(r.remote, away);
		const first = await r.sync();
		expect(first).toMatchObject({ state: "fetch-error", behind: 0, fetchedAt: null });
		// Opened again within the bound: no fetch, the failure stands.
		const again = (await m.check(r.ws, r.state, { opening: true, everyMs: 3_600_000 })).c;
		expect(again).toMatchObject({ state: "fetch-error", behind: 0, fetchedAt: null });
		expect(m.summary({ ...again })).toMatch(/^error de fetch · .*último fetch correcto nunca$/);
		// The header says it even when what was fetched last shows nothing behind.
		expect(m.headerNote({ ...again })).toMatch(
			/^el fetch del checkout principal falló .*no se sabe si está al nivel de origin\/main/,
		);
		renameSync(away, r.remote);
		r.push("v2\n");
		const ok = await r.sync();
		expect(ok).toMatchObject({ state: "updated", behind: 0, fetchedAt: ok.checkedAt });
		expect((await m.check(r.ws, r.state, { opening: true, everyMs: 3_600_000 })).c).toMatchObject({
			state: "current",
		});
	});

	it("a fetch cut by its bound: its own reason, and only the tmp_pack_* it left are removed (#1735)", async () => {
		const r = fresh();
		r.push("v2\n");
		const packs = path.join(r.ws, ".git", "objects", "pack");
		writeFileSync(path.join(packs, "tmp_pack_before"), "x");
		// An upload-pack that hangs once the fetch has started writing its pack, as
		// a slow link does: the half-received pack is what timeout leaves.
		const slow = path.join(r.dir, "slow-upload-pack");
		writeFileSync(slow, `#!/bin/sh\n: > '${path.join(packs, "tmp_pack_cut")}'\nsleep 30\n`);
		chmodSync(slow, 0o755);
		git(r.ws, "config", "remote.origin.uploadpack", slow);
		const t0 = Date.now();
		const c = (await m.check(r.ws, r.state, { opening: true, everyMs: 0, fetchS: 1 })).c;
		expect(Date.now() - t0).toBeLessThan(15_000);
		expect(c).toMatchObject({ state: "fetch-error", reason: "fetch-timeout", fetchedAt: null });
		expect(m.summary({ ...c })).toContain("el fetch superó el tope (120 s)");
		expect(readdirSync(packs).filter((f) => f.startsWith("tmp_pack_"))).toEqual([
			"tmp_pack_before",
		]);
		// Within the bound, the reason stays with the failure.
		expect((await m.check(r.ws, r.state, { opening: true, everyMs: 3_600_000 })).c).toMatchObject({
			state: "fetch-error",
			reason: "fetch-timeout",
		});
	});

	it("without origin: desconocido; not a repo (or a subdirectory of one): no es repo", async () => {
		const r = fresh();
		git(r.ws, "remote", "remove", "origin");
		expect(await r.sync()).toMatchObject({ state: "unknown", reason: "no-origin" });
		const plain = path.join(root, "plain");
		mkdirSync(plain);
		const opts = { opening: true, everyMs: 0 };
		expect((await m.check(plain, r.state, opts)).c).toMatchObject({ state: "not-repo" });
		mkdirSync(path.join(r.ws, "sub"));
		expect((await m.check(path.join(r.ws, "sub"), r.state, opts)).c).toMatchObject({
			state: "not-repo",
		});
		// Never checked: desconocido, never «al día».
		expect(m.summary(null)).toBe("desconocido · todavía no se comprobó");
	});

	it("works' worktrees and their branches are left as they are", async () => {
		const r = fresh();
		const base = r.head();
		const wt = path.join(r.ws, ".st/ctx/w1");
		writeFileSync(path.join(r.ws, ".git/info/exclude"), ".st/\n");
		git(r.ws, "worktree", "add", "-q", wt, "-b", "work/w1", base);
		writeFileSync(path.join(wt, "CLAUDE.md"), "del trabajo\n");
		writeFileSync(path.join(wt, "suelto.txt"), "x\n");
		const tip = r.push("v2\n");
		expect(await r.sync()).toMatchObject({ state: "updated", head: tip });
		expect(git(wt, "rev-parse", "HEAD")).toBe(base);
		expect(git(wt, "symbolic-ref", "--short", "HEAD")).toBe("work/w1");
		expect(git(r.ws, "rev-parse", "work/w1")).toBe(base);
		expect(readFileSync(path.join(wt, "CLAUDE.md"), "utf8")).toBe("del trabajo\n");
		expect(git(wt, "diff", "--name-only")).toBe("CLAUDE.md");
		expect(git(wt, "ls-files", "--others", "--exclude-standard")).toBe("suelto.txt");
		// Only main moved.
		expect(r.branches()).toBe(`refs/heads/main ${tip}\nrefs/heads/work/w1 ${base}`);
	});

	it("two sessions opened at once: one syncs, the other waits for it and starts on its outcome", async () => {
		const r = fresh();
		const tip = r.push("v2\n");
		const both = await Promise.all([
			m.check(r.ws, r.state, { opening: true, everyMs: 0 }),
			m.check(r.ws, r.state, { opening: true, everyMs: 0 }),
		]);
		expect(both.map((x) => x.ran).sort()).toEqual([false, true]);
		for (const x of both) expect(x.c).toMatchObject({ state: "updated", head: tip });
		expect(r.head()).toBe(tip);
	});

	it("the lock covers the whole sync: while another holds it, nothing runs (fetch included) until it ends", async () => {
		const r = fresh();
		r.push("v2\n");
		const other = await m.hold(r.state, m.SYNC_LOCK);
		expect(other.held).toBe(true);
		const waiting = m.check(r.ws, r.state, { opening: true, everyMs: 0, waitS: 30 });
		await new Promise((ok) => setTimeout(ok, 500));
		// Nothing fetched or moved meanwhile.
		expect(() => git(r.ws, "rev-parse", "--verify", "-q", "FETCH_HEAD")).toThrow();
		await other.release();
		// The other "sync" wrote no state: the waiter's outcome is what is on file (none).
		expect(await waiting).toEqual({ c: null, ran: false });
		expect(await r.sync()).toMatchObject({ state: "updated" });
	});

	it("a turn in progress in the main checkout (the shared lock): not touched until it ends", async () => {
		const r = fresh();
		const old = r.head();
		r.push("v2\n");
		const turn = await m.hold(r.state, m.TURN_LOCK, { shared: true, waitS: 5 });
		expect(turn.held).toBe(true);
		// Two turns at once share it.
		const second = await m.hold(r.state, m.TURN_LOCK, { shared: true, waitS: 2 });
		expect(second.held).toBe(true);
		await second.release();
		expect(await r.sync()).toMatchObject({ state: "behind", reason: "turn" });
		expect(r.head()).toBe(old);
		await turn.release();
		expect(await r.sync()).toMatchObject({ state: "updated" });
	});

	it("in words: what git said, then what is inferred; the header only when left behind", () => {
		const at = "2026-12-30T15:20:00.000Z";
		const behind = {
			state: "behind",
			reason: "dirty",
			behind: 3,
			default: "main",
			target: "a".repeat(40),
			checkedAt: at,
			fetchedAt: at,
		};
		expect(m.summary(behind)).toBe(
			"atrasado · 3 commits detrás de origin/main (aaaaaaaa) · no avanzó: hay cambios sin commitear en archivos versionados · comprobado con git 2026-12-30 15:20 UTC · último fetch correcto 2026-12-30 15:20 UTC",
		);
		expect(m.headerNote(behind)).toMatch(
			/^el checkout principal quedó atrasado \(comprobado con git 2026-12-30 15:20 UTC\): 3 commits detrás de origin\/main; no avanzó solo porque hay cambios sin commitear/,
		);
		const updated = {
			state: "updated",
			head: "b".repeat(40),
			default: "main",
			checkedAt: at,
			fetchedAt: null,
		};
		expect(m.summary(updated)).toContain(
			"avanzó por fast-forward a origin/main (bbbbbbbb) · las conversaciones leen las instrucciones nuevas al reanudarse en reposo (inferido)",
		);
		expect(m.summary(updated)).toContain("último fetch correcto nunca");
		expect(m.headerNote(updated)).toBeNull();
		expect(m.headerNote({ state: "current" })).toBeNull();
		expect(m.headerNote({ state: "fetch-error", behind: 0, default: "main" })).toMatch(
			/^el fetch del checkout principal falló/,
		);
		expect(m.headerNote({ state: "fetch-error", behind: 2, default: "main" })).toMatch(
			/porque el fetch falló/,
		);
	});
});

describe("what moved under a session between its turns (#1721)", () => {
	it("an advance: from what to what, its commits, a few files and how many more, the lockfiles among them", async () => {
		const r = fresh();
		const from = r.head();
		r.push("x\n", "backend/package-lock.json");
		for (const f of ["a", "b", "c", "d", "e", "f"]) r.push(`${f}\n`, `docs/${f}.md`);
		const tip = r.push("y\n", "go.sum");
		git(r.ws, "pull", "-q", "--ff-only");
		expect(m.headOf(r.ws)).toBe(tip);
		const mv = await m.moved(r.ws, from, tip);
		expect(mv).toMatchObject({ advanced: true, gone: false, commits: 8 });
		expect(mv?.files).toHaveLength(8);
		expect(mv?.lockfiles).toEqual(["backend/package-lock.json", "go.sum"]);
		expect(m.movedNote(mv)).toBe(
			`desde tu último turno tu checkout avanzó de ${from.slice(0, 8)} a ${tip.slice(0, 8)} (8 commits); ` +
				"cambiaron 8 archivos: backend/package-lock.json, docs/a.md, docs/b.md, docs/c.md, docs/d.md y 3 más; " +
				"entre ellos archivos de dependencias (backend/package-lock.json, go.sum): lo instalado puede no corresponder",
		);
		expect(await m.moved(r.ws, tip, tip)).toBeNull();
		expect(await m.moved(r.ws, null, tip)).toBeNull();
		expect(m.movedNote(null)).toBeNull();
	});

	it("no advance (a reset back, another branch) and a commit that is gone: said in other words", async () => {
		const r = fresh();
		const from = r.head();
		const tip = r.push("v2\n");
		git(r.ws, "pull", "-q", "--ff-only");
		const back = await m.moved(r.ws, tip, from);
		expect(back).toMatchObject({
			advanced: false,
			gone: false,
			commits: null,
			files: ["CLAUDE.md"],
		});
		expect(m.movedNote(back)).toBe(
			`desde tu último turno tu checkout cambió de ${tip.slice(0, 8)} a ${from.slice(0, 8)} sin avanzar (un rebase, un reset u otra rama); cambiaron 1 archivo: CLAUDE.md`,
		);
		const gone = await m.moved(r.ws, "0".repeat(40), tip);
		expect(gone).toMatchObject({ advanced: false, gone: true, files: [] });
		expect(m.movedNote(gone)).toBe(
			`desde tu último turno tu checkout cambió de 00000000 a ${tip.slice(0, 8)}, y el commit anterior ya no está en el repo`,
		);
		expect(m.headOf(path.join(r.dir))).toBeNull(); // not a repo
		expect(m.legacyNote(tip)).toBe(
			`esta sesión es anterior al registro de su commit: tu checkout está ahora en ${tip.slice(0, 8)} y pudo haber cambiado desde tu último turno`,
		);
		expect(m.legacyNote(null)).toBeNull();
	});

	it("file names: non-ASCII as they are; one with a control character never shown, only counted", async () => {
		const r = fresh();
		const from = r.head();
		r.push("a\n", "docs/año.md");
		const tip = r.push("b\n", "x\ny.txt");
		git(r.ws, "pull", "-q", "--ff-only");
		const mv = await m.moved(r.ws, from, tip);
		expect(mv?.files).toEqual(["docs/año.md", "(un nombre con caracteres de control)"]);
		expect(m.movedNote(mv)).not.toMatch(/\n/);
	});
});
