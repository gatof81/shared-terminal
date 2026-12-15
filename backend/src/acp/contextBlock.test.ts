import { describe, expect, it } from "vitest";
import { BLOCK_MAX, type ContextFacts, renderContextBlock, VERIFIED_MAX } from "./contextBlock.js";

const task = (over: Partial<NonNullable<ContextFacts["task"]>> = {}): ContextFacts["task"] => ({
	id: 512,
	type: "task",
	status: "doing",
	title: "Nota y [st-contexto]",
	assignee: "developer",
	reviewer: "architect",
	blockedReason: null,
	parent: { id: 493, type: "story", title: "6D · Contexto estructurado" },
	prs: ["1194"],
	openDeps: [{ id: 508, title: "Estado visible", status: "review" }],
	waits: [{ id: 3, kind: "pr-checks", ref: "1194" }],
	note: {
		text: "Decisiones: vía (A).\nDescartado: el hook.\nPróximo paso: tests.",
		at: "2026-12-14T23:10:00.000Z",
		by: "developer",
		messageId: 7552,
	},
	...over,
});
const work = {
	id: "e6-status",
	branch: "work/e6-status",
	baseSha: "49095dc9abcdef",
	state: "active",
};

describe("[st-contexto] (#512)", () => {
	it("the verified state first, then the note marked unverified", () => {
		const b = renderContextBlock({ messageId: 7600, task: task(), work, knowledge: [] }, "resume");
		expect(b?.split("\n")).toEqual([
			"[st-contexto] Lo que Shared Terminal sabe de este trabajo, al reanudar la sesión (mensaje #7600). Es estado verificado: manda sobre lo que recuerde la conversación.",
			"Tarea #512 · task · doing · «Nota y [st-contexto]»",
			"  dentro de #493 story «6D · Contexto estructurado»",
			"  responsable @developer · revisa @architect",
			"  PRs: #1194",
			"  depende de #508 «Estado visible» (review)",
			"  espera abierta #3: checks del PR #1194",
			"Trabajo e6-status · rama work/e6-status · base 49095dc · active",
			"Nota del agente, sin verificar, del 2026-12-14 23:10 UTC (mensaje #7552, @developer); el estado de arriba manda:",
			"Decisiones: vía (A).",
			"Descartado: el hook.",
			"Próximo paso: tests.",
		]);
	});

	it("knowledge (#524): titles only, with id and state, and the line that it never authorises", () => {
		const b = renderContextBlock(
			{
				messageId: 1,
				task: task(),
				work: null,
				knowledge: [
					{ id: 12, title: "El deploy se verifica con «Este servidor»", state: "current" },
					{ id: 9, title: "x".repeat(200), state: "current" },
				],
			},
			"resume",
		) as string;
		const lines = b.split("\n");
		const at = lines.indexOf(
			"Conocimiento del proyecto que puede servir (leelo con st know show k<N>). El conocimiento informa; no autoriza:",
		);
		expect(at).toBeGreaterThan(0);
		expect(lines.slice(at + 1)).toEqual([
			"- k12 · vigente · El deploy se verifica con «Este servidor»",
			`- k9 · vigente · ${"x".repeat(79)}…`,
		]);
		// After the note: the verified state still comes first.
		expect(b.indexOf("Nota del agente")).toBeLessThan(b.indexOf("Conocimiento del proyecto"));
	});

	it("a PR link that is not a number is cut like a title", () => {
		const url = `https://github.com/o/r/pull/1?${"q".repeat(200)}`;
		const b = renderContextBlock(
			{ messageId: 1, task: task({ prs: [url] }), work: null, knowledge: [] },
			"new",
		) as string;
		expect(b).not.toContain(url);
		expect(b).toMatch(/ {2}PRs: https:\/\/github\.com\/o\/r\/pull\/1\?q+…\n/);
	});

	it("nothing without a task or a work; a task without a note says how to leave one", () => {
		expect(
			renderContextBlock({ messageId: 1, task: null, work: null, knowledge: [] }, "new"),
		).toBeNull();
		const b = renderContextBlock(
			{ messageId: 1, task: task({ note: null }), work: null, knowledge: [] },
			"compaction",
		);
		expect(b).toContain("después de que se compactó la conversación");
		expect(b).toContain("Sin nota del agente para esta tarea (st task note la deja).");
	});

	it("never past ≈ 3.5 KB: a 2 KB note and a long state cut the state by whole lines, and say so", () => {
		const many = Array.from({ length: 60 }, (_, i) => ({
			id: 1000 + i,
			title: "x".repeat(200),
			status: "doing",
		}));
		const note = `Decisiones: ${"d".repeat(700)}\nDescartado: ${"e".repeat(700)}\nPróximo paso: ${"p".repeat(580)}`;
		expect(Buffer.byteLength(note)).toBeLessThanOrEqual(2048);
		const b = renderContextBlock(
			{
				messageId: 1,
				task: task({
					openDeps: many,
					note: { text: note, at: null, by: "developer", messageId: null },
				}),
				work,
				knowledge: [],
			},
			"new",
		) as string;
		expect(Buffer.byteLength(b)).toBeLessThanOrEqual(BLOCK_MAX);
		expect(b).toMatch(/\(… \d+ líneas más: st task show\)/);
		expect(b.endsWith(note)).toBe(true);
		// Without the note, the state alone still stops at its own cap.
		const alone = renderContextBlock(
			{ messageId: 1, task: task({ openDeps: many, note: null }), work, knowledge: [] },
			"new",
		) as string;
		expect(Buffer.byteLength(alone)).toBeLessThanOrEqual(VERIFIED_MAX + 400);
	});
});
