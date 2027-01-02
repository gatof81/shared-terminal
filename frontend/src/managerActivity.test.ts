import { describe, expect, it } from "vitest";
import type { AcpEncargo, AcpEncargoDraft, AcpEncargoWait, AcpMessage } from "./api.js";
import {
	activityPlan,
	decisionFoot,
	decisionNot,
	draftLine,
	footWords,
	refusalText,
	rowWords,
	untilText,
} from "./managerActivity.js";

const R = 10;
const enc = (id: number, o: Partial<AcpEncargo> = {}): AcpEncargo => ({
	id,
	rootId: R,
	to: "arq",
	projectId: `p${id}`,
	projectName: `Proyecto ${id}`,
	conversationId: `x${id}`,
	conversationTitle: "Tema",
	body: "texto",
	notice: false,
	state: "pending",
	note: null,
	cancelledAt: null,
	createdAt: "2026-11-01T10:00:00.000Z",
	finishedAt: null,
	resultText: null,
	type: "consulta",
	awaitingOwner: false,
	...o,
});
const answer = (id: number, finished: string, root: number | null = R): AcpMessage =>
	({
		id,
		from_id: id === R ? "owner" : "system",
		to_id: "manager",
		kind: "request",
		state: "done",
		result_text: "dice",
		finished_at: finished,
		root_id: root,
	}) as AcpMessage;
const isManager = (n: string) => n === "manager";
const wait = (o: Partial<AcpEncargoWait> = {}): AcpEncargoWait => ({
	id: 1,
	rootId: R,
	state: "open",
	reason: null,
	expiresAt: "2026-11-01T18:30:00",
	closedAt: null,
	deliveredMessageId: null,
	...o,
});
const NOW = new Date("2026-11-01T12:00:00").getTime();

describe("activityPlan", () => {
	it("open requests are R's live line: under R's message while its turn runs, then under its last answer", () => {
		const running = activityPlan([enc(1), enc(2)], [], [], [], isManager);
		expect([...running.live.keys()]).toEqual([`post:${R}`]);
		const answered = activityPlan(
			[enc(1), enc(2)],
			[],
			[],
			[answer(R, "2026-11-01T10:01:00.000Z")],
			isManager,
		);
		expect([...answered.live.keys()]).toEqual([`result:${R}`]);
		expect(answered.feet.size).toBe(0);
	});

	it("each settled request goes to the first answer after it; a late one to the next, the earlier foot unchanged", () => {
		const done = (id: number, at: string) =>
			enc(id, { state: "done", finishedAt: at, resultText: "ok" });
		const plan = activityPlan(
			[done(1, "2026-11-01T10:05:00.000Z"), done(2, "2026-11-01T11:00:00.000Z")],
			[],
			[],
			[
				answer(R, "2026-11-01T10:01:00.000Z"),
				answer(20, "2026-11-01T10:06:00.000Z"),
				answer(30, "2026-11-01T11:01:00.000Z"),
			],
			isManager,
		);
		expect(plan.live.size).toBe(0);
		expect(plan.feet.get(R)).toBeUndefined();
		expect(plan.feet.get(20)?.map((e) => e.id)).toEqual([1]);
		expect(plan.feet.get(30)?.map((e) => e.id)).toEqual([2]);
	});

	it("finished and not answered yet (the wake-up running): still the line, with its final states", () => {
		const plan = activityPlan(
			[enc(1, { state: "done", finishedAt: "2026-11-01T10:05:00.000Z" })],
			[],
			[],
			[answer(R, "2026-11-01T10:01:00.000Z")],
			isManager,
		);
		expect(plan.live.get(`result:${R}`)?.live.map((e) => e.id)).toEqual([1]);
	});

	it("a notice settles when it went out; the open wait and the live drafts are R's", () => {
		const d = { rootId: R, state: "live" } as AcpEncargoDraft;
		const plan = activityPlan(
			[enc(1, { notice: true, state: "done" }), enc(2)],
			[wait(), wait({ id: 2, rootId: 99 })],
			[d, { ...d, state: "discarded" }],
			[answer(R, "2026-11-01T10:01:00.000Z")],
			isManager,
		);
		expect(plan.feet.get(R)?.map((e) => e.id)).toEqual([1]);
		const a = plan.live.get(`result:${R}`)!;
		expect(a.live.map((e) => e.id)).toEqual([2]);
		expect(a.wait?.id).toBe(1);
		expect(a.liveDrafts).toBe(1);
	});
});

describe("rowWords", () => {
	const a = (live: AcpEncargo[], w: AcpEncargoWait | null = null, liveDrafts = 0) => ({
		rootId: R,
		live,
		wait: w,
		liveDrafts,
	});

	it("«Esperando a …»: the project, or the count of projects with how many finished", () => {
		const one = rowWords(a([enc(1)]), NOW);
		expect(one.lead + one.who + one.rest).toBe("Esperando a Proyecto 1");
		const three = rowWords(a([enc(1, { state: "done" }), enc(2), enc(3)]), NOW);
		expect(three.who).toBe("3 proyectos");
		expect(three.rest).toBe(" · 1 de 3");
		expect(three.live).toBe("1 de 3");
		expect(three.tone).toBe("busy");
	});

	it("with a joint wait: until when, and a draft still to authorise", () => {
		const w = rowWords(a([enc(1), enc(2)], wait(), 1), NOW);
		expect(w.rest).toBe(" · 0 de 2 · hasta las 18:30 · 1 sin autorizar");
	});

	it("a team waiting for the person: amber, said, in the live region too", () => {
		const w = rowWords(a([enc(1, { awaitingOwner: true }), enc(2)]), NOW);
		expect(w.tone).toBe("warn");
		expect(w.warn).toBe(" · 1 espera tu decisión");
		expect(w.live).toBe("0 de 2, 1 espera tu decisión");
	});

	it("all cancelled by the person: a quiet line", () => {
		const w = rowWords(a([enc(1, { cancelledAt: "x" }), enc(2, { cancelledAt: "x" })]), NOW);
		expect(w.lead + w.who).toBe("Cancelaste los 2 encargos");
		expect(w.tone).toBe("off");
	});
});

describe("words", () => {
	it("until: today, tomorrow, another day", () => {
		expect(untilText("2026-11-01T18:30:00", NOW)).toBe("hasta las 18:30");
		expect(untilText("2026-11-02T09:10:00", NOW)).toBe("hasta mañana 09:10");
		expect(untilText("2026-11-13T09:10:00", NOW)).toBe("hasta el 13 nov 09:10");
	});

	it("the foot: who it wrote to, what it read", () => {
		const two = [enc(1), enc(2)];
		expect(footWords(two, 3, true)).toEqual({
			lead: "Le escribió a ",
			who: "2 proyectos",
			rest: " · leyó 3 fuentes",
		});
		expect(footWords([enc(1)], 0, false).rest).toMatch(/^ · \d\d:\d\d$/);
		expect(footWords([], 3, true).lead).toBe("Leyó 3 fuentes");
		expect(footWords([], 0, true).lead).toBe("Sin fuentes");
	});

	it("«Decisión tuya»: its foot, its line after, why it was not sent", () => {
		expect(decisionFoot("2026-11-02T18:30:00", NOW)).toBe(
			"Lo autorizás vos y queda a tu nombre. Vence mañana a las 18:30.",
		);
		const d = { projectName: "Plataforma web", state: "confirmed" } as AcpEncargoDraft;
		expect(draftLine(d, "2026-11-01T10:40:00")).toBe(
			"✓ Autorizaste la ejecución · Plataforma web · 10:40",
		);
		expect(draftLine({ ...d, state: "discarded" }, null)).toBe(
			"Descartaste la ejecución · Plataforma web",
		);
		expect(draftLine({ ...d, state: "expired" }, null)).toBe(
			"La ejecución para Plataforma web venció sin autorizar",
		);
		expect(draftLine({ ...d, state: "replaced" }, null)).toBe(
			"Reemplazada por una nueva · Plataforma web",
		);
		expect(draftLine({ ...d, state: "live" }, null)).toBeNull();
		expect(refusalText("draft-expired", "Plataforma web", "Ada")).toBe(
			"No se envió: venció (pasaron 24 h).",
		);
		expect(refusalText("manager-execution-off", "Plataforma web", "Ada")).toBe(
			"No se envió: pusiste Plataforma web en «Consulta y pide propuestas».",
		);
		expect(refusalText("manager-revoked", "Plataforma web", "Ada")).toBe(
			"No se envió: sacaste Plataforma web de los proyectos de Ada.",
		);
		expect(refusalText("manager-too-many", "Plataforma web", "Ada")).toBe(
			"No se envió: este mensaje ya tiene demasiados pedidos en curso.",
		);
		expect(decisionNot("Plataforma web")).toBe(
			"Aprobar su alcance: si el equipo abre un objetivo, lo aprobás vos en Plataforma web.",
		);
		expect(refusalText(undefined, "Plataforma web", "Ada")).toBeNull();
	});
});
