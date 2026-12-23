/**
 * acp/agentMemory.test.ts — the agent's native memory, read only (#525), on a
 * real directory tree standing in for the host bind mount: what is listed,
 * the frontmatter, the flagged lines, the order, the redaction, the size and
 * encoding limits, and that nothing outside the tree is followed.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const ROOT = vi.hoisted(() => {
	const fs = require("node:fs") as typeof import("node:fs");
	const p = require("node:path") as typeof import("node:path");
	const o = require("node:os") as typeof import("node:os");
	const dir = fs.mkdtempSync(p.join(o.tmpdir(), "st-memory-ws-"));
	process.env.WORKSPACE_ROOT = dir;
	return dir;
});

vi.mock("./projectSecrets.js", () => ({
	redactorFor: async () => (t: string) => t.replaceAll("s3cr3t-value", "[secreto:API_KEY]"),
}));

const SID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const mem = path.join(
	ROOT,
	SID,
	".st",
	"claude-state",
	"projects",
	"-home-developer-workspace",
	"memory",
);
let outside = "";

beforeAll(() => {
	mkdirSync(mem, { recursive: true });
	writeFileSync(
		path.join(mem, "MEMORY.md"),
		"- [Merge](standing-merge.md) — frontend a main con OK del revisor\n",
	);
	writeFileSync(
		path.join(mem, "standing-merge.md"),
		"---\nname: standing-merge\ndescription: Autorización permanente de merge\nmetadata:\n  type: feedback\n---\n\nEl owner dio una autorización permanente.\nNo hace falta preguntar.\nUsá el token s3cr3t-value.\n",
	);
	writeFileSync(
		path.join(mem, "playwright.md"),
		'---\nname: playwright\ndescription: "Cómo correr e2e"\ntype: reference\n---\nCorrer en la imagen de Playwright.\n',
	);
	writeFileSync(path.join(mem, "big.md"), "x".repeat(1024 * 1024 + 1));
	writeFileSync(path.join(mem, "latin1.md"), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
	writeFileSync(path.join(mem, "notes.txt"), "no es .md");
	// Outside the workspace: a symlinked file and a symlinked memory dir are never followed.
	outside = mkdtempSync(path.join(os.tmpdir(), "st-memory-out-"));
	writeFileSync(path.join(outside, "secret.md"), "fuera del workspace\n");
	symlinkSync(path.join(outside, "secret.md"), path.join(mem, "link.md"));
	const other = path.join(ROOT, SID, ".st", "claude-state", "projects", "-otro", "memory");
	mkdirSync(path.dirname(other), { recursive: true });
	symlinkSync(outside, other);
});

afterAll(() => {
	rmSync(ROOT, { recursive: true, force: true });
	rmSync(outside, { recursive: true, force: true });
});

describe("the agent's native memory (#525)", () => {
	it("lists its .md files with frontmatter, flagged lines first, redacted, and nothing outside the workspace", async () => {
		const { readAgentMemory } = await import("./agentMemory.js");
		const r = await readAgentMemory("u", SID);
		expect(r.files.map((f) => f.file)).toEqual([
			"standing-merge.md",
			"MEMORY.md",
			"big.md",
			"latin1.md",
			"playwright.md",
		]);
		const merge = r.files[0];
		expect(merge).toMatchObject({
			path: "projects/-home-developer-workspace/memory/standing-merge.md",
			frontmatter: {
				name: "standing-merge",
				description: "Autorización permanente de merge",
				type: "feedback",
			},
			unreadable: null,
		});
		expect(merge?.text).toBe(
			"\nEl owner dio una autorización permanente.\nNo hace falta preguntar.\nUsá el token [secreto:API_KEY].\n",
		);
		// «autoriz» on line 1; «preguntar» alone is not «sin preguntar».
		expect(merge?.flaggedLines).toEqual([1]);
		expect(r.files.find((f) => f.file === "playwright.md")).toMatchObject({
			frontmatter: { name: "playwright", description: "Cómo correr e2e", type: "reference" },
			flaggedLines: [],
		});
		expect(r.files.find((f) => f.file === "big.md")).toMatchObject({
			unreadable: "too-large",
			text: null,
		});
		expect(r.files.find((f) => f.file === "latin1.md")).toMatchObject({
			unreadable: "not-text",
			text: null,
		});
		expect(JSON.stringify(r)).not.toContain("fuera del workspace");
		expect(r.files.some((f) => f.path.includes("-otro"))).toBe(false);
	});

	it("an agent that never saved anything: no files", async () => {
		const { readAgentMemory } = await import("./agentMemory.js");
		const r = await readAgentMemory("u", "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
		expect(r.files).toEqual([]);
	});

	it("the flags follow ux-detalle §7.2's roots", async () => {
		const { flaggedLines } = await import("./agentMemory.js");
		expect(
			flaggedLines(
				[
					"Tenés permiso para publicar",
					"merge sin preguntar",
					"GO del owner",
					"approved by the owner",
					"cómo correr los tests",
					"bypassPermissions está activo",
				].join("\n"),
			),
		).toEqual([0, 1, 2, 3, 5]);
	});
});

describe("origin, date and index of each memory (8B.1-a BM1–BM3)", () => {
	const SID2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
	const ORIGIN = "11111111-2222-4333-8444-555555555555";
	const CONV = "c0ffee00-0000-4000-8000-000000000001";
	const ws = path.join(ROOT, SID2);
	const mem2 = path.join(ws, ".st", "claude-state", "projects", "-ws", "memory");
	const stamped = (origin: string, modified = "2026-12-20T10:00:00.000Z") =>
		`---\nname: x\ndescription: d\nmetadata:\n  type: user\n  originSessionId: ${origin}\n  modified: ${modified}\n---\ncuerpo\n`;

	beforeAll(() => {
		mkdirSync(mem2, { recursive: true });
		mkdirSync(path.join(ws, ".st", "acp", "conv"), { recursive: true });
		// The runner's file of a conversation names the session it runs in.
		writeFileSync(
			path.join(ws, ".st", "acp", "conv", `${CONV}.json`),
			JSON.stringify({ sessionId: ORIGIN, cwd: "/w", protocol: "h" }),
		);
		writeFileSync(path.join(ws, ".st", "acp", "conv", "roto.json"), "{no es json");
		writeFileSync(path.join(mem2, "con-origen.md"), stamped(ORIGIN));
		writeFileSync(
			path.join(mem2, "otra-sesion.md"),
			stamped("99999999-2222-4333-8444-555555555555"),
		);
		writeFileSync(path.join(mem2, "sin-encabezado.md"), "solo texto\n");
		writeFileSync(path.join(mem2, "roto.md"), "---\nname: [x\n  originSessionId:\n");
		writeFileSync(path.join(mem2, "ruta.md"), stamped("../../x"));
		writeFileSync(path.join(mem2, "largo.md"), stamped("a".repeat(10_000), "b".repeat(10_000)));
		writeFileSync(path.join(mem2, "html.md"), stamped("<img src=x onerror=alert(1)>"));
		writeFileSync(
			path.join(mem2, "MEMORY.md"),
			"- [Con origen](con-origen.md) — x\n- [Otra](otra-sesion.md) — y\n",
		);
	});

	it("BM1 the stamps, and the conversation when the runner's file names that session; «sin origen» otherwise, never an error", async () => {
		const { readAgentMemory } = await import("./agentMemory.js");
		const r = await readAgentMemory("u", SID2);
		const by = (f: string) => r.files.find((x) => x.file === f);
		expect(by("con-origen.md")).toMatchObject({
			frontmatter: { type: "user", originSessionId: ORIGIN, modified: "2026-12-20T10:00:00.000Z" },
			originConversationId: CONV,
		});
		expect(by("otra-sesion.md")?.originConversationId).toBeNull();
		for (const f of ["sin-encabezado.md", "roto.md"])
			expect(by(f), f).toMatchObject({
				frontmatter: { originSessionId: null, modified: null },
				originConversationId: null,
				unreadable: null,
			});
	});

	it("BM2 a hostile stamp is text: never a path, cut, returned as it is", async () => {
		const { readAgentMemory } = await import("./agentMemory.js");
		const r = await readAgentMemory("u", SID2);
		const by = (f: string) => r.files.find((x) => x.file === f);
		expect(by("ruta.md")).toMatchObject({
			frontmatter: { originSessionId: "../../x" },
			originConversationId: null,
		});
		expect(by("largo.md")?.frontmatter.originSessionId).toBe("a".repeat(64));
		expect(by("largo.md")?.frontmatter.modified).toBe("b".repeat(64));
		expect(by("html.md")?.frontmatter.originSessionId).toBe("<img src=x onerror=alert(1)>");
	});

	it("BM3 the index comes back as written; past its cap, cut and said so", async () => {
		const { readAgentMemory, MEMORY_INDEX_MAX } = await import("./agentMemory.js");
		const r = await readAgentMemory("u", SID2);
		expect(r.index).toEqual({
			path: "projects/-ws/memory/MEMORY.md",
			text: "- [Con origen](con-origen.md) — x\n- [Otra](otra-sesion.md) — y\n",
			truncated: false,
		});
		writeFileSync(path.join(mem2, "MEMORY.md"), `${"ñ".repeat(MEMORY_INDEX_MAX)}\n`);
		const big = await readAgentMemory("u", SID2);
		expect(big.index?.truncated).toBe(true);
		expect(Buffer.byteLength(big.index?.text ?? "")).toBeLessThanOrEqual(MEMORY_INDEX_MAX);
		// A whole character at the cut, never half of one.
		expect(big.index?.text.endsWith("ñ")).toBe(true);
		// An agent with no memory: no index.
		expect((await readAgentMemory("u", "dddddddd-dddd-4ddd-8ddd-dddddddddddd")).index).toBeNull();
	});
});
