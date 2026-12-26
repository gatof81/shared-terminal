import { describe, expect, it } from "vitest";
import type { ExternalWait, ProjectAutomation } from "./api.js";
import { applyAutomation, applyWait, type Board, boardOf, taskWord } from "./taskModel.js";
import {
	agentWaitShort,
	agentWaitText,
	cardWaitText,
	deliveredWait,
	dueText,
	heldReasonText,
	outcomeTone,
	pendingAction,
	pendingText,
	readLine,
	repoProblem,
	sinceText,
	upsertWait,
	waitDetail,
	waitOutcome,
	waitState,
	waitUrl,
	waitWhat,
} from "./waitModel.js";
import { wait } from "./waitModel.testutil.js";

const NOW = Date.parse("2026-12-07T14:00:00Z");
const SHA = "a1b2c3d4e5f6".padEnd(40, "0");
const SHA2 = "e4f5a6b7c8d9".padEnd(40, "0");

const project = (
	a: Partial<ProjectAutomation> = {},
	read: Partial<ProjectAutomation["read"]> = {},
) =>
	({
		projectId: "p",
		automation: "observe",
		repo: "gatof81/shared-terminal",
		...a,
		read: { state: "ok", reason: null, since: null, lastReadAt: null, ...read },
	}) as ProjectAutomation;

describe("«pasaron» apart from skipped and neutral (#399)", () => {
	it("never counts a skipped or neutral check as passed; an older result says «pasaron»", () => {
		const ok = (o: Partial<ExternalWait>) =>
			waitOutcome(wait(1, { state: "met", outcome: "success", ...o }));
		// A met deploy: it runs now (§6.1), not «en curso».
		expect(ok({ kind: "deploy", ref: SHA })).toBe("ya corre");
		expect(ok({ total: 5, passed: 2, skipped: 3, neutral: 0 })).toBe(
			"pasaron 2 · salteados 3 (de 5)",
		);
		expect(ok({ total: 6, passed: 2, skipped: 3, neutral: 1 })).toBe(
			"pasaron 2 · salteados 3 · neutral 1 (de 6)",
		);
		expect(ok({ total: 5, passed: 5, skipped: 0, neutral: 0 })).toBe("pasaron");
		expect(ok({ total: 5 })).toBe("pasaron");
		const d = deliveredWait({
			from_id: "system",
			wait_json: JSON.stringify({
				id: 1,
				kind: "pr-checks",
				ref: "9",
				outcome: "success",
				total: 5,
				passed: 2,
				skipped: 3,
				neutral: 0,
				result: [],
			}),
		});
		expect(d && waitOutcome(d)).toBe("pasaron 2 · salteados 3 (de 5)");
	});
});

describe("closed by the access diagnosis (#335)", () => {
	it("a not-found with error access-unavailable: its own words, never «no existe»", () => {
		const w = wait(1, {
			state: "met",
			outcome: "not-found",
			result: { error: "access-unavailable", capability: "checks", missing: "Actions" },
		});
		expect(waitOutcome(w)).toBe("no se puede leer con este token");
		expect(waitOutcome({ ...w, result: [], error: "access-unavailable" })).toBe(
			"no se puede leer con este token",
		);
		expect(
			waitOutcome(
				wait(1, { state: "met", outcome: "not-found", result: { error: "pr-not-found" } }),
			),
		).toBe("el PR #412 no existe");
	});
});

describe("waitWhat (spec §0)", () => {
	it("says what is waited for, a deploy by its short sha", () => {
		expect(waitWhat(wait(1))).toBe("checks del PR #412");
		expect(waitWhat(wait(1, { kind: "pr-merged" }))).toBe("merge del PR #412");
		expect(waitWhat(wait(1, { kind: "run", ref: "123456789" }))).toBe("corrida 123456789");
		expect(waitWhat(wait(1, { kind: "deploy", ref: SHA }))).toBe("deploy de a1b2c3d");
	});
});

describe("waitState: the first rule that applies", () => {
	const reading = { automation: "observe", readState: "ok" };
	it("open: off, unreadable, a new head, last read, never read", () => {
		const w = wait(1, { checkedAt: "2026-12-07T13:59:20.000Z" });
		expect(waitState(w, { automation: "off", readState: "unreadable" }, NOW)).toEqual({
			text: "sin leer: automatización apagada",
			tone: "off",
		});
		expect(waitState(w, { automation: "observe", readState: "unreadable" }, NOW)).toEqual({
			text: "sin leer: no se puede leer GitHub",
			tone: "err",
		});
		// With the project's reason (#335): the wait says why, as Ajustes does.
		expect(
			waitState(w, { automation: "observe", readState: "unreadable", readReason: "rejected" }, NOW)
				.text,
		).toBe("sin leer: GitHub rechazó el token (vencido o sin permiso para este repositorio)");
		expect(
			waitState(w, { automation: "observe", readState: "unreadable", readReason: "no-token" }, NOW)
				.text,
		).toBe("sin leer: falta el secreto ST_GITHUB_TOKEN");
		expect(waitState(wait(1, { declaredSha: SHA, headSha: SHA2 }), reading, NOW).text).toBe(
			"esperando · sigue al commit e4f5a6b",
		);
		expect(waitState(w, reading, NOW).text).toBe("esperando · leído hace 40 s");
		expect(waitState(wait(1), reading, NOW).text).toBe("esperando · todavía sin leer");
	});
	it("open «checks» with hidden check runs (#1065): its own line, the project still readable", () => {
		const hidden = wait(1, {
			readError: "checks-unreadable",
			checkedAt: "2026-12-07T13:59:20.000Z",
		});
		expect(waitState(hidden, reading, NOW)).toEqual({
			text: "sin leer los checks: GitHub no deja leer el detalle de los checks con este tipo de token",
			tone: "warn",
		});
		// A project that cannot be read at all says so first.
		expect(waitState(hidden, { automation: "observe", readState: "unreadable" }, NOW).tone).toBe(
			"err",
		);
		expect(
			waitState(
				wait(1, { kind: "deploy", ref: SHA, readError: "deploy-unreadable" }),
				reading,
				NOW,
			),
		).toEqual({
			text: "sin leer el deploy: el token no puede leer los deployments (falta el permiso Deployments)",
			tone: "warn",
		});
		expect(
			waitState(
				wait(1, {
					readError: "checks-unreadable",
					observed: { unreadable: 3, missing: "Actions: read" },
				}),
				reading,
				NOW,
			).text,
		).toBe(
			"sin leer los checks: el token no puede leer los checks ni Actions (falta el permiso Actions)",
		);
		expect(waitState(wait(1, { readError: "checks-contradiction" }), reading, NOW)).toEqual({
			text: "sin decidir: lo que se ve de los checks y el estado de GitHub no coinciden · se vuelve a leer",
			tone: "warn",
		});
		// Any other read error is the usual retry.
		expect(waitState(wait(1, { readError: "GitHub 502" }), reading, NOW).text).toBe(
			"esperando · todavía sin leer",
		);
	});
	it("closed: by delivery, expiry, cancellation with its reason", () => {
		const met = (delivery: ExternalWait["delivery"]) =>
			waitState(wait(1, { state: "met", delivery }), reading, NOW);
		expect(met("suppressed").text).toBe("se cumplió · se habría entregado a @developer");
		expect(met("held")).toEqual({ text: "retenida: te espera en Pendientes", tone: "warn" });
		expect(met(null).text).toBe("se cumplió · entregando…");
		expect(waitState(wait(1, { state: "expired" }), reading, NOW).text).toBe(
			"venció sin resultado (24\u00a0h)",
		);
		const cancelled = (reason: string) =>
			waitState(wait(1, { state: "cancelled", reason }), reading, NOW).text;
		expect(cancelled("task-done")).toBe("cancelada: la tarea terminó");
		expect(cancelled("cancelled-by-owner")).toBe("cancelada: la cancelaste");
		expect(cancelled("cancelled-by-agent")).toBe("cancelada: la canceló @developer");
		expect(cancelled("repo-changed")).toBe("cancelada: cambió el repositorio");
		expect(cancelled("deploy-source-changed")).toBe("cancelada: cambió cómo se verifica un deploy");
		expect(cancelled("deploy-not-configured")).toBe(
			"cancelada: el proyecto no tiene configurado cómo verificar un deploy",
		);
		expect(cancelled("unknown")).toBe("cancelada");
	});
});

describe("waitOutcome: GitHub's result, never ours", () => {
	it("says passed / failed with the count / merged / not found with the repo", () => {
		const done = (w: Partial<ExternalWait>) => waitOutcome(wait(1, { state: "met", ...w }), "o/r");
		expect(done({ outcome: "success" })).toBe("pasaron");
		expect(done({ outcome: "failure", failed: 2, total: 5 })).toBe("fallaron (2 de 5)");
		expect(done({ kind: "pr-merged", outcome: "success" })).toBe("mergeado");
		expect(done({ outcome: "closed" })).toBe("cerrado sin merge");
		expect(done({ outcome: "not-found" })).toBe("el PR #412 no existe en o/r");
		expect(done({ kind: "run", ref: "9", outcome: "not-found" })).toBe(
			"la corrida 9 no existe en o/r",
		);
		expect(waitOutcome(wait(1))).toBeNull();
	});
});

describe("waitUrl: built from the repo and the number (Adenda 2)", () => {
	it("links a PR or a run; nothing for a deploy or without a repo", () => {
		expect(waitUrl(wait(1), "o/r")).toBe("https://github.com/o/r/pull/412");
		expect(waitUrl(wait(1, { kind: "run", ref: "77" }), "o/r")).toBe(
			"https://github.com/o/r/actions/runs/77",
		);
		expect(waitUrl(wait(1, { kind: "deploy", ref: SHA }), "o/r")).toBeNull();
		expect(waitUrl(wait(1), null)).toBeNull();
		expect(waitUrl(wait(1), "evil.com/x/../y")).toBeNull();
	});
});

describe("readLine (A1)", () => {
	it("says off, nothing to read, each reason, and the last read", () => {
		expect(readLine(project({ automation: "off" }), 3, NOW).text).toBe(
			"sin leer: la automatización está apagada",
		);
		expect(readLine(project(), 0, NOW).text).toBe("nada que leer: ninguna espera abierta");
		expect(readLine(project({}, { state: "unreadable", reason: "no-token" }), 1, NOW)).toEqual({
			text: "no se puede leer: falta el secreto ST_GITHUB_TOKEN",
			tone: "err",
		});
		expect(readLine(project({}, { state: "unreadable", reason: "rejected" }), 1, NOW).text).toMatch(
			/GitHub rechazó el token/,
		);
		expect(readLine(project({}, { state: "retrying", reason: "quota" }), 1, NOW).tone).toBe("warn");
		// The network recovers alone: not an error's tone.
		expect(readLine(project({}, { state: "retrying", reason: "network" }), 1, NOW).tone).toBe(
			"off",
		);
		expect(readLine(project({}, { lastReadAt: "2026-12-07T13:59:30.000Z" }), 1, NOW).text).toBe(
			"leyendo · última lectura hace 30 s",
		);
	});
});

describe("the agent's and the card's words, the repo's format", () => {
	it("words them", () => {
		expect(agentWaitText(wait(1))).toBe("esperando GitHub · checks del PR #412");
		// The rail's line is narrow: the number must fit (NIT of #1034).
		expect(agentWaitShort(wait(1))).toBe("esperando GitHub · PR #412");
		expect(agentWaitShort(wait(2, { kind: "deploy", ref: "a1b2c3d4e5" }))).toBe(
			"esperando GitHub · deploy a1b2c3d",
		);
		expect(cardWaitText([wait(1), wait(2, { kind: "run", ref: "5" })])).toBe(
			"espera checks del PR #412 y 1 más",
		);
		expect(cardWaitText([])).toBeNull();
		expect(repoProblem("gatof81/shared-terminal")).toBeNull();
		expect(repoProblem("https://github.com/o/r")).not.toBeNull();
		expect(repoProblem("o/..")).not.toBeNull();
	});
	it("upsertWait keeps the newest first and replaces by id", () => {
		const list = upsertWait([wait(3), wait(1)], wait(2));
		expect(list.map((w) => w.id)).toEqual([3, 2, 1]);
		expect(upsertWait(list, wait(2, { state: "met" }))[1]?.state).toBe("met");
	});
});

describe("the board follows the wait frames (A2)", () => {
	const t1 = {
		id: 1,
		projectId: "p",
		parentId: null,
		title: "T",
		description: "",
		assignee: "developer",
		reviewer: null,
		coordinator: null,
		priority: "normal" as const,
		status: "doing" as const,
		blockedReason: null,
		version: 1,
		originKey: null,
		originMessageId: null,
		conversationId: null,
		budget: null,
		requestsUsed: 0,
		createdBy: "o",
		updatedBy: "o",
		createdAt: "2026-12-07T10:00:00.000Z",
		updatedAt: "2026-12-07T10:00:00.000Z",
		doneAt: null,
		doneBy: null,
		links: [],
		activity: [],
		contradiction: null,
		dependencies: [],
		previousRunActive: [],
	};
	const b0: Board = boardOf({
		projectId: "p",
		open: [t1],
		done: [],
		nextOpen: null,
		nextDone: null,
	} as never);
	const word = (b: Board) => taskWord(b.tasks.get(1)!, b);
	it("an open wait is the card's word; closed, it leaves", () => {
		const b = applyWait(b0, wait(7, { taskId: 1 }), project());
		expect(word(b)).toEqual({ text: "espera checks del PR #412", tone: "off" });
		const two = applyWait(b, wait(8, { taskId: 1, kind: "pr-merged" }), project());
		expect(word(two)?.text).toBe("espera checks del PR #412 y 1 más");
		const gone = applyWait(two, wait(7, { taskId: 1, state: "met" }), project());
		expect(word(gone)?.text).toBe("espera merge del PR #412");
	});
	it("unreadable: an error word unless automation is off on purpose", () => {
		const b = applyWait(b0, wait(7, { taskId: 1 }), project());
		const bad = applyAutomation(b, project({}, { state: "unreadable", reason: "rejected" }));
		expect(word(bad)).toEqual({ text: "no se puede leer GitHub", tone: "err" });
		const off = applyAutomation(
			b,
			project({ automation: "off" }, { state: "unreadable", reason: "rejected" }),
		);
		expect(word(off)?.text).toBe("espera checks del PR #412");
	});
});

describe("5C: delivery, held results and the delivered note", () => {
	const reading = { automation: "active", readState: "ok" };
	it("states: stopped, held reviewed, an expired deploy told", () => {
		expect(waitState(wait(1, { state: "met", delivery: "stopped" }), reading, NOW).text).toBe(
			"se cumplió · no entregada: automatización detenida en todo el servidor",
		);
		expect(
			waitState(wait(1, { state: "met", delivery: "held", reviewedAt: "x" }), reading, NOW),
		).toEqual({ text: "retenida · la diste por vista", tone: "off" });
		expect(
			waitState(
				wait(1, { kind: "deploy", ref: SHA, state: "expired", delivery: "delivered" }),
				reading,
				NOW,
			).text,
		).toBe("venció sin resultado (24\u00a0h) · se le avisó a @developer");
	});
	it("task-deps and not-started words", () => {
		const deps = wait(1, { kind: "task-deps", ref: "210", state: "met", outcome: "success" });
		expect(waitWhat(deps)).toBe("que terminen las dependencias de #210");
		expect(waitOutcome(deps)).toBe("sin dependencias abiertas");
		const ns = wait(1, {
			state: "met",
			outcome: "not-started",
			total: 5,
			result: { notStarted: [{}, {}] },
		});
		expect(waitOutcome(ns)).toBe("no arrancaron (2 de 5)");
	});
	it("an operator's PARTIAL result (comment wait): «parcial», a warning", () => {
		const w = wait(1, { kind: "comment", ref: "88/e9", state: "met", outcome: "partial" });
		expect(waitOutcome(w)).toBe("parcial");
		expect(outcomeTone("partial")).toBe("warn");
	});
	it("Pendientes: the sentence and the way out per reason", () => {
		const held = (
			heldReason: ExternalWait["heldReason"],
			heldDetail: ExternalWait["heldDetail"] = null,
		) =>
			wait(1, {
				state: "met",
				outcome: "failure",
				failed: 2,
				total: 5,
				delivery: "held",
				heldReason,
				heldDetail,
				taskId: 210,
				context: "e5-wait",
				conversationId: "c1",
			});
		expect(pendingText(held("task-budget"))).toBe(
			"No se le entregó a @developer: la tarea #210 no tiene presupuesto.",
		);
		expect(pendingAction(held("task-budget"))).toBe("budget-task");
		expect(pendingAction(held("goal-budget"))).toBe("budget-goal");
		expect(pendingAction(held("chain-budget"))).toBe("topic");
		expect(pendingAction(held("loop"))).toBe("task");
		expect(heldReasonText(held("no-recipient", "work-inactive"))).toBe(
			"el trabajo e5-wait no está activo",
		);
		expect(heldReasonText(held("no-recipient", "session-ended"))).toBe(
			"la sesión de @developer está terminada",
		);
		expect(heldReasonText(held("no-recipient", "no-assignee"))).toBe(
			"la tarea #210 no tiene un agente responsable",
		);
		expect(heldReasonText(held("chain-budget"))).toBe(
			"esta conversación ya usó su tope de pedidos entre agentes",
		);
		const deploy = wait(2, {
			kind: "deploy",
			ref: SHA,
			state: "expired",
			delivery: "delivered",
			result: { running: SHA2 },
		});
		// Where it was declared, not the task (§6.1).
		expect(pendingAction({ ...deploy, conversationId: "c1", taskId: 210 })).toBe("topic");
		expect(pendingAction({ ...deploy, conversationId: null, taskId: 210 })).toBe("task");
		expect(pendingText(deploy)).toBe(
			"El deploy de a1b2c3d no llegó en 24\u00a0h: el backend corre e4f5a6b. Se le avisó a @developer.",
		);
		expect(pendingText({ ...deploy, result: { running: null } })).toContain(
			"no se sabe qué versión corre el backend",
		);
		// A project that verifies deploys on GitHub never shows this backend's build (#338).
		expect(pendingText({ ...deploy, result: { environment: "production" } })).toBe(
			"El deploy de a1b2c3d no llegó en 24\u00a0h: ningún deployment exitoso de ese commit (o uno posterior) en «production». Se le avisó a @developer.",
		);
	});
	it("Pendientes: a held continuation says why it was not asked (#526, §4.5)", () => {
		const cont = (heldReason: ExternalWait["heldReason"]) =>
			wait(3, {
				kind: "continuation",
				ref: "22",
				state: "met",
				delivery: "held",
				heldReason,
				taskId: 22,
			});
		expect(pendingText(cont("loop"))).toBe(
			"No se le pidió a @developer: 3 continuaciones de #22 sin avances.",
		);
		expect(pendingText(cont("agent-daily-cap"), 20)).toBe(
			"No se le pidió a @developer: llegó al tope de 20 continuaciones en las últimas 24\u00a0h.",
		);
		// Until the project's page is read, the sentence goes without the number.
		expect(pendingText(cont("agent-daily-cap"))).toBe(
			"No se le pidió a @developer: llegó al tope de continuaciones en las últimas 24\u00a0h.",
		);
		expect(pendingText(cont("task-budget"))).toBe(
			"No se le entregó a @developer: la tarea #22 no tiene presupuesto.",
		);
		expect(pendingAction(cont("loop"))).toBe("task");
		expect(pendingAction(cont("agent-daily-cap"))).toBe("task");
	});
	it("deliveredWait: only from system's structured field; malformed is null; only https links", () => {
		const json = JSON.stringify({
			id: 7,
			kind: "pr-checks",
			ref: "412",
			repoUrl: "https://github.com/o/r",
			outcome: "failure",
			outcomeSha: SHA,
			failed: 2,
			total: 5,
			result: [
				{ name: "e2e", conclusion: "failure", url: "https://github.com/o/r/runs/1" },
				{ name: "lint", conclusion: "failure", url: "javascript:alert(1)" },
				// Another repo, or one whose name only starts like it: no link (#303).
				{ name: "otro", conclusion: "failure", url: "https://github.com/x/y/runs/2" },
				{ name: "prefijo", conclusion: "failure", url: "https://github.com/o/r-evil/runs/3" },
			],
		});
		const d = deliveredWait({ from_id: "system", wait_json: json });
		expect(d?.result.map((c) => c.url)).toEqual([
			"https://github.com/o/r/runs/1",
			null,
			null,
			null,
		]);
		// No repo said (a result of before): no link at all.
		const old = JSON.parse(json);
		delete old.repoUrl;
		expect(
			deliveredWait({ from_id: "system", wait_json: JSON.stringify(old) })?.result.every(
				(c) => c.url === null,
			),
		).toBe(true);
		expect(deliveredWait({ from_id: "developer", wait_json: json })).toBeNull();
		expect(deliveredWait({ from_id: "system", wait_json: "{not json" })).toBeNull();
		expect(deliveredWait({ from_id: "system", wait_json: null })).toBeNull();
	});
});

describe("#337: a wait's time and its detail", () => {
	// Local time: the row says the person's clock.
	const now = new Date(2026, 11, 11, 12, 0).getTime();
	const iso = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).toISOString();

	it("«vence» today with the time, «mañana», else the date; soon under an hour", () => {
		expect(dueText({ expiresAt: iso(11, 14, 30) }, now)).toEqual({
			text: "vence 14:30",
			soon: false,
		});
		expect(dueText({ expiresAt: iso(11, 12, 40) }, now)).toEqual({
			text: "vence 12:40",
			soon: true,
		});
		expect(dueText({ expiresAt: iso(12, 9, 10) }, now)?.text).toBe("vence mañana 09:10");
		expect(dueText({ expiresAt: iso(13, 9, 10) }, now)?.text).toBe("vence 13 dic 09:10");
		expect(sinceText({ createdAt: iso(11, 10) }, now)).toBe("desde hace 2 h");
	});

	it("the detail, in order, leaving out what is empty", () => {
		const open = wait(1, {
			state: "open",
			declaredSha: SHA,
			headSha: SHA2,
			createdAt: iso(11, 14, 2),
			expiresAt: iso(12, 14, 2),
			total: 7,
			passed: 4,
			failed: 1,
			skipped: 2,
			readError: `GraphQL: ${"x".repeat(400)}`,
		});
		const d = waitDetail(open, "o/r");
		expect(d.map((f) => f.label)).toEqual([
			"Commit",
			"Desde",
			"Vence",
			"Checks",
			"Respuesta de GitHub",
		]);
		expect(d[0]!.parts.map((p) => p.text).join("")).toBe(
			"a1b2c3d → e4f5a6b (sigue al último commit)",
		);
		expect(d[0]!.parts[0]!.href).toBe(`https://github.com/o/r/commit/${SHA}`);
		expect(d[1]!.parts[0]!.text).toBe("11 dic, 14:02");
		expect(d[3]!.parts[0]!.text).toBe("pasaron 4 · fallaron 1 · salteados 2 (de 7)");
		expect(d[4]!.parts[0]!.text).toHaveLength(301);
		// A known read error is the chip's: not repeated raw. Closed: «Cerró».
		const closed = wait(2, {
			state: "met",
			readError: "checks-unreadable",
			closedAt: iso(11, 15),
			delivery: "held",
			heldReason: "no-recipient",
			heldDetail: "agent-left",
			agent: "dev",
		});
		const c = waitDetail(closed, null);
		expect(c.map((f) => f.label)).toEqual(["Desde", "Cerró", "Entrega"]);
		expect(c[1]!.parts[0]!.text).toBe("11 dic, 15:00");
		expect(c[2]!.parts[0]!.text).toBe("@dev ya no está en el proyecto.");
	});
});

describe("a met deploy wait (#503)", () => {
	it("says the commit already runs, never that the deploy is still going", () => {
		const w = wait(1, { kind: "deploy", ref: "a1b2c3d4e5f6", state: "met", outcome: "success" });
		expect(waitOutcome(w)).toBe("ya corre");
	});
});
