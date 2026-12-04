/**
 * fsWrite.smoke.ts — Files writes (#895) against a REAL dockerd and the real
 * session image. Run by the Session Image workflow:
 *
 *   cd backend && npx tsx src/fsWrite.smoke.ts <image>
 *
 * What only the real thing can show:
 *   - `execCapture({stdin})`: the bytes reach the process and the
 *     half-close becomes its EOF (empty, small and 1 MiB inputs);
 *   - `writeWorkspaceFile` through the image's python3, as `developer`:
 *     exact bytes (CRLF, BOM), the original mode kept, owner `developer`;
 *     `stale` leaves the file alone; a symlink leaf, a parent symlinked out
 *     of the workspace and one symlinked onto a restricted dir are refused;
 *     an old `.st-edit-*.tmp` is swept and a write leaves none; a work's
 *     root is written and nothing outside it; an upload's taken name
 *     carries the file's sha256 (≤ 25 MB, a regular file) and a replacing
 *     write with it lands (#147).
 *
 * Isolated: a fresh container from the image, a temp workspace, removed on
 * exit. No database (the SessionManager is a stub holding one row).
 */

import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import Dockerode from "dockerode";
import { DockerManager } from "./dockerManager.js";
import type { SessionManager } from "./sessionManager.js";
import {
	batchWorkspace,
	createWorkspaceEntry,
	deleteWorkspaceEntry,
	renameWorkspaceEntry,
	WorkspaceWriteError,
	type WriteTarget,
	writeWorkspaceFile,
} from "./workspaceWrite.js";

const IMAGE = process.argv[2] ?? "shared-terminal-session";
const SID = randomUUID();
const ROOT = path.join(os.tmpdir(), `st-fswrite-${process.pid}`);
process.env.WORKSPACE_ROOT = ROOT;
process.env.SESSION_IMAGE = IMAGE;
process.env.LOG_LEVEL = process.env.LOG_LEVEL ?? "warn";

const docker = new Dockerode();
let failures = 0;
let containerId = "";

function check(what: string, ok: boolean, detail?: unknown): void {
	if (ok) console.log(`  ok: ${what}`);
	else {
		failures++;
		console.error(`  FAIL: ${what}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
	}
}
function phase(name: string): void {
	console.log(`\n── ${name} ──`);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

/** stdout of `bash -c cmd` inside the container (as developer). */
async function sh(cmd: string): Promise<{ code: number; out: string }> {
	const e = await docker
		.getContainer(containerId)
		.exec({ Cmd: ["bash", "-c", cmd], AttachStdout: true, AttachStderr: true });
	const s = await e.start({});
	const out: Buffer[] = [];
	await new Promise<void>((r) => {
		docker.modem.demuxStream(
			s,
			{ write: (c: Buffer) => out.push(c) } as unknown as NodeJS.WritableStream,
			{ write: () => true } as unknown as NodeJS.WritableStream,
		);
		s.on("end", () => r());
		s.on("close", () => r());
	});
	return { code: (await e.inspect()).ExitCode ?? -1, out: Buffer.concat(out).toString("utf8") };
}

async function shaIn(rel: string): Promise<string> {
	return (await sh(`sha256sum /home/developer/workspace/${rel}`)).out.split(" ")[0] ?? "";
}

function makeDm(): DockerManager {
	const meta = {
		sessionId: SID,
		userId: "u1",
		name: "smoke",
		status: "running" as const,
		containerId,
		containerName: `st-${SID.slice(0, 12)}`,
		cols: 100,
		rows: 30,
		envVars: {},
		createdAt: new Date(),
		lastConnectedAt: null,
	};
	const sessions = {
		getOrThrow: async () => meta,
		get: async () => meta,
	} as unknown as SessionManager;
	return new DockerManager(sessions);
}

async function code(op: () => Promise<unknown>): Promise<string> {
	try {
		await op();
		return "ok";
	} catch (err) {
		return err instanceof WorkspaceWriteError ? err.code : `threw: ${(err as Error).message}`;
	}
}

async function writeCode(
	dm: DockerManager,
	rel: string,
	content: Buffer,
	baseHash: string,
	work?: string,
): Promise<string> {
	try {
		await writeWorkspaceFile(
			{ docker: dm, sessionId: SID, containerId, work },
			{ rel, content, baseHash },
		);
		return "ok";
	} catch (err) {
		return err instanceof WorkspaceWriteError ? err.code : `threw: ${(err as Error).message}`;
	}
}

async function main(): Promise<void> {
	const ws = path.join(ROOT, SID);
	await fs.mkdir(ws, { recursive: true });
	await fs.chmod(ws, 0o777);
	const c = await docker.createContainer({
		Image: IMAGE,
		name: `st-${SID.slice(0, 12)}`,
		Env: [`SESSION_ID=${SID}`],
		HostConfig: {
			Binds: [`${ws}:/home/developer/workspace`],
			Init: true,
			CapDrop: ["ALL"],
			SecurityOpt: ["no-new-privileges:true"],
		},
		OpenStdin: true,
		Tty: true,
	});
	containerId = c.id;
	await c.start();
	for (let i = 0; i < 120 && (await sh("test -f /tmp/.st-ready")).code !== 0; i++) await sleep(500);
	const dm = makeDm();
	const W = "/home/developer/workspace";

	phase("execCapture stdin");
	for (const [label, input] of [
		["empty", Buffer.alloc(0)],
		["small", Buffer.from("hola\r\n")],
		["1 MiB", Buffer.alloc(1024 * 1024, 0x61)],
	] as const) {
		const r = await dm.execCapture(SID, ["sha256sum"], {
			containerId,
			maxBytes: 4096,
			timeoutMs: 20_000,
			stdin: input,
		});
		check(
			`${label}: the bytes arrive and the half-close is EOF`,
			r.exitCode === 0 && r.stdout.toString().startsWith(sha(input)),
			{ exit: r.exitCode, out: r.stdout.toString() },
		);
	}

	phase("write");
	await sh(`mkdir -p ${W}/src && printf old > ${W}/src/a.txt && chmod 640 ${W}/src/a.txt`);
	const content = Buffer.from("﻿línea 1\r\nlínea 2\r\n", "utf8");
	check("a write succeeds", (await writeCode(dm, "src/a.txt", content, sha("old"))) === "ok");
	// Read inside the container: a 640 file of `developer` is not the CI runner's to read.
	check("exact bytes (BOM, CRLF, multi-byte)", (await shaIn("src/a.txt")) === sha(content));
	const st = (await sh(`stat -c '%a %U' ${W}/src/a.txt`)).out.trim();
	check("mode kept and owner developer", st === "640 developer", st);
	check(
		"no temp file left",
		(await sh(`ls -A ${W}/src`)).out.trim() === "a.txt",
		(await sh(`ls -A ${W}/src`)).out,
	);

	phase("conflict");
	check(
		"a stale baseHash is refused",
		(await writeCode(dm, "src/a.txt", Buffer.from("mine"), sha("old"))) === "stale",
	);
	check("…and the file is unchanged", (await shaIn("src/a.txt")) === sha(content));

	await sh(`head -c 2000000 /dev/zero > ${W}/big.bin`);
	check(
		"a file past the 1 MiB cap is stale at once (no valid baseHash exists for it)",
		(await writeCode(dm, "big.bin", Buffer.from("x"), sha("x"))) === "stale",
	);

	phase("symlinks");
	await sh(
		`printf secret > ${W}/target.txt && ln -s target.txt ${W}/link.txt && ln -s /etc ${W}/out && mkdir -p ${W}/.ssh && ln -s .ssh ${W}/docs`,
	);
	check(
		"a symlink leaf is refused",
		(await writeCode(dm, "link.txt", Buffer.from("x"), sha("secret"))) === "symlink",
	);
	check("…and its target is unchanged", (await sh(`cat ${W}/target.txt`)).out === "secret");
	check(
		"a parent symlinked out of the workspace is refused",
		(await writeCode(dm, "out/hostname", Buffer.from("x"), sha("x"))) === "outside-workspace",
	);
	await sh(`printf k > ${W}/.ssh/authorized_keys`);
	check(
		"a parent symlinked onto .ssh is restricted",
		(await writeCode(dm, "docs/authorized_keys", Buffer.from("x"), sha("k"))) === "restricted",
	);
	check("…and .ssh is unchanged", (await sh(`cat ${W}/.ssh/authorized_keys`)).out === "k");

	phase("leftovers");
	await sh(
		`printf x > ${W}/src/.st-edit-old.tmp && touch -d '20 minutes ago' ${W}/src/.st-edit-old.tmp && printf y > ${W}/src/.st-edit-new.tmp`,
	);
	await writeCode(dm, "src/a.txt", Buffer.from("v2"), sha(content));
	const left = (await sh(`ls -A ${W}/src`)).out.trim().split("\n").sort();
	check(
		"an old temp is swept, a recent one (maybe a write in course) stays",
		JSON.stringify(left) === JSON.stringify([".st-edit-new.tmp", "a.txt"]),
		left,
	);

	phase("work root");
	await sh(
		`mkdir -p ${W}/.st/ctx/w1 && printf base > ${W}/.st/ctx/w1/f.txt && printf main > ${W}/f.txt`,
	);
	check(
		"a work's file is written under its worktree",
		(await writeCode(dm, "f.txt", Buffer.from("in-work"), sha("base"), "w1")) === "ok",
	);
	check(
		"…there and nowhere else",
		(await sh(`cat ${W}/.st/ctx/w1/f.txt; echo; cat ${W}/f.txt`)).out === "in-work\nmain",
	);

	phase("create, rename, delete (#895 PR 2)");
	const t: WriteTarget = { docker: dm, sessionId: SID, containerId };
	await sh(`mkdir -p ${W}/ops`);
	check(
		"create a file",
		(await code(() => createWorkspaceEntry(t, { rel: "ops/new.txt", kind: "file" }))) === "ok",
	);
	check(
		"…empty, 644, developer",
		(await sh(`stat -c '%s %a %U' ${W}/ops/new.txt`)).out.trim() === "0 644 developer",
	);
	check(
		"never over an existing entry",
		(await code(() => createWorkspaceEntry(t, { rel: "ops/new.txt", kind: "dir" }))) === "exists",
	);
	check(
		"create a directory",
		(await code(() => createWorkspaceEntry(t, { rel: "ops/d", kind: "dir" }))) === "ok",
	);
	check("…755", (await sh(`stat -c '%a' ${W}/ops/d`)).out.trim() === "755");
	const up = Buffer.from([0, 1, 2, 255, 10, 13]);
	check(
		"an upload's bytes go in exact (binary)",
		(await code(() =>
			createWorkspaceEntry(t, { rel: "ops/up.bin", kind: "file", content: up }),
		)) === "ok" && (await shaIn("ops/up.bin")) === sha(up),
	);

	phase("upload replace (#147)");
	const taken = async (rel: string) => {
		try {
			await createWorkspaceEntry(t, {
				rel,
				kind: "file",
				content: Buffer.from("new"),
				hashExisting: true,
			});
			return { code: "ok", sha256: undefined };
		} catch (err) {
			if (!(err instanceof WorkspaceWriteError)) throw err;
			return { code: err.code, sha256: err.currentSha256 };
		}
	};
	const e = await taken("ops/up.bin");
	check(
		"a taken upload name is exists with the file's sha256",
		e.code === "exists" && e.sha256 === sha(up),
		e,
	);
	await sh(`head -c 2000000 /dev/zero > ${W}/ops/two-mb.bin`);
	const big = await taken("ops/two-mb.bin");
	check(
		"past the editor's 1 MiB, still hashed for an upload (≤ 25 MB)",
		big.code === "exists" && big.sha256 === (await shaIn("ops/two-mb.bin")),
		big,
	);
	check(
		"…and a replacing upload with that base writes it",
		(await code(() =>
			writeWorkspaceFile(t, {
				rel: "ops/two-mb.bin",
				content: Buffer.from("small"),
				baseHash: big.sha256 ?? "",
				maxBytes: 25 * 1024 * 1024,
			}),
		)) === "ok" && (await sh(`cat ${W}/ops/two-mb.bin`)).out === "small",
	);
	check(
		"the editor's write keeps its 1 MiB cap: a 2 MB file is stale at once",
		(await sh(`head -c 2000000 /dev/zero > ${W}/ops/two-mb.bin`)).code === 0 &&
			(await code(() =>
				writeWorkspaceFile(t, {
					rel: "ops/two-mb.bin",
					content: Buffer.from("x"),
					baseHash: big.sha256 ?? "",
				}),
			)) === "stale",
	);
	await sh(`head -c 27000000 /dev/zero > ${W}/ops/huge.bin && ln -s up.bin ${W}/ops/up-link`);
	const huge = await taken("ops/huge.bin");
	check(
		"past 25 MB: exists with no sha256 (cannot be replaced)",
		huge.code === "exists" && !huge.sha256,
		huge,
	);
	const link = await taken("ops/up-link");
	check("a symlink's name: exists with no sha256", link.code === "exists" && !link.sha256, link);
	const dirTaken = await taken("ops/d");
	check(
		"a directory's name: exists with no sha256",
		dirTaken.code === "exists" && !dirTaken.sha256,
		dirTaken,
	);
	await sh(`rm -f ${W}/ops/two-mb.bin ${W}/ops/huge.bin ${W}/ops/up-link`);

	check(
		"rename a file",
		(await code(() => renameWorkspaceEntry(t, { from: "ops/new.txt", to: "ops/d/moved.txt" }))) ===
			"ok" && (await sh(`test -f ${W}/ops/d/moved.txt && ! test -e ${W}/ops/new.txt`)).code === 0,
	);
	check(
		"rename never over an existing entry",
		(await code(() => renameWorkspaceEntry(t, { from: "ops/up.bin", to: "ops/d/moved.txt" }))) ===
			"exists",
	);
	check(
		"a directory into its own subtree is invalid",
		(await code(() => renameWorkspaceEntry(t, { from: "ops/d", to: "ops/d/inner" }))) === "invalid",
	);
	check(
		"a rename through a symlink onto .ssh is restricted",
		(await code(() => renameWorkspaceEntry(t, { from: "ops/up.bin", to: "docs/up.bin" }))) ===
			"restricted",
	);
	await sh(`printf keep > ${W}/keep.txt && ln -s ../keep.txt ${W}/ops/link`);
	check(
		"deleting a symlink removes the link, not its target",
		(await code(() => deleteWorkspaceEntry(t, { rel: "ops/link", recursive: false }))) === "ok" &&
			(await sh(`! test -L ${W}/ops/link && cat ${W}/keep.txt`)).out === "keep",
	);
	check(
		"a non-empty directory needs recursive",
		(await code(() => deleteWorkspaceEntry(t, { rel: "ops/d", recursive: false }))) === "not-empty",
	);
	await sh(`mkdir -p ${W}/ops/repo/sub/.git && printf x > ${W}/ops/repo/sub/.git/HEAD`);
	check(
		"a tree holding a .git is protected, whole",
		(await code(() => deleteWorkspaceEntry(t, { rel: "ops", recursive: true }))) === "protected" &&
			(await sh(`test -f ${W}/ops/repo/sub/.git/HEAD && test -f ${W}/ops/d/moved.txt`)).code === 0,
	);
	await sh(
		`rm -rf ${W}/ops/repo && mkdir -p ${W}/ops/proj/.config/gh ${W}/.config/gh && printf tok > ${W}/.config/gh/hosts.yml`,
	);
	check(
		"a tree holding .config/gh is restricted, whole",
		(await code(() => deleteWorkspaceEntry(t, { rel: "ops", recursive: true }))) === "restricted" &&
			(await sh(`test -d ${W}/ops/proj/.config/gh && test -f ${W}/ops/d/moved.txt`)).code === 0,
	);
	check(
		"renaming .config (head of .config/gh) is restricted",
		(await code(() => renameWorkspaceEntry(t, { from: ".config", to: "cfg" }))) === "restricted" &&
			(await sh(`cat ${W}/.config/gh/hosts.yml`)).out === "tok",
	);
	check(
		"deleting .config recursively is restricted",
		(await code(() => deleteWorkspaceEntry(t, { rel: ".config", recursive: true }))) ===
			"restricted",
	);
	await sh(`rm -rf ${W}/ops/proj`);
	await sh(
		`mkdir -p ${W}/b1/dst ${W}/b1/repo/.git && printf 1 > ${W}/b1/one && printf 2 > ${W}/b1/two && printf x > ${W}/b1/dst/two`,
	);
	const moved = await batchWorkspace(t, {
		op: "move",
		paths: ["b1/one", "b1/two", "b1/nope"],
		to: "b1/dst",
	});
	check(
		"a batch move: one run, each item on its own",
		JSON.stringify(moved) ===
			JSON.stringify({
				done: ["b1/one"],
				skipped: [
					{ path: "b1/two", reason: "exists" },
					{ path: "b1/nope", reason: "not-found" },
				],
			}) && (await sh(`cat ${W}/b1/dst/one ${W}/b1/dst/two`)).out === "1x",
		moved,
	);
	const deleted = await batchWorkspace(t, { op: "delete", paths: ["b1/repo", "b1/dst"] });
	check(
		"a batch delete: a tree with .git is contains-protected, the other goes",
		JSON.stringify(deleted) ===
			JSON.stringify({
				done: ["b1/dst"],
				skipped: [{ path: "b1/repo", reason: "contains-protected" }],
			}) && (await sh(`test -d ${W}/b1/repo/.git && ! test -e ${W}/b1/dst`)).code === 0,
		deleted,
	);
	check(
		"a recursive delete removes the tree",
		(await code(() => deleteWorkspaceEntry(t, { rel: "ops", recursive: true }))) === "ok" &&
			(await sh(`test -e ${W}/ops`)).code !== 0,
	);
}

async function cleanup(): Promise<void> {
	if (containerId)
		await docker
			.getContainer(containerId)
			.remove({ force: true })
			.catch(() => undefined);
	await fs.rm(ROOT, { recursive: true, force: true }).catch(() => undefined);
}

main()
	.catch((err) => {
		failures++;
		console.error("smoke crashed:", err);
	})
	.then(async () => {
		await cleanup();
		if (failures > 0) {
			console.error(`\n${failures} check(s) FAILED`);
			process.exit(1);
		}
		console.log("\nall fs-write smoke checks passed");
	});
