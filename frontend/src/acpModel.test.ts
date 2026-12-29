import { describe, expect, it } from "vitest";
import {
	activityRows,
	agentNow,
	agentStatus,
	answerText,
	authFromActivity,
	boardWait,
	canCancel,
	cancelledText,
	canEdit,
	chipsOf,
	editedText,
	editNotice,
	effortLabel,
	effortState,
	emptiedText,
	eventTime,
	groupThread,
	interruptCause,
	interruptSummary,
	interruptTitle,
	isReplyNews,
	isTeamPost,
	isUnread,
	lastOwnPost,
	mentionQuery,
	modelLabel,
	modelState,
	notCancelledText,
	noticeOf,
	questionForm,
	recipientState,
	recipientsOf,
	reportState,
	saveErrorText,
	sidebarAgentStatus,
	splitByAgent,
	teamState as teamStateOf,
	titleFromFirstLine,
	topicTimeline,
	typedParts,
	upsert,
} from "./acpModel.js";
import type { AcpActivity, AcpAgentInfo, AcpMessage, AcpWait, AcpWaitReason } from "./api.js";
import { wait } from "./waitModel.testutil.js";

/** An agent's load as every read answers it (all of it, empty), with `over` on top. */
const load = (over: Partial<AcpAgentInfo> = {}) => ({
	running: [],
	pending: 0,
	waitingInput: false,
	runningIn: [],
	queue: [],
	waitingFor: [],
	heldBy: [],
	questions: [],
	externalWaits: [],
	...over,
});

const msg = (id: number, over: Partial<AcpMessage> = {}): AcpMessage => ({
	id,
	from_id: "owner",
	to_id: "dev",
	kind: "request",
	reply_to: null,
	body: "x",
	state: "pending",
	attempts: 0,
	created_at: "",
	started_at: null,
	finished_at: null,
	result_text: null,
	stop_reason: null,
	note: null,
	...over,
});

describe("leading mentions in a topic's text", () => {
	const names = ["arquitecto", "dev", "qa-1"];
	it("the agents named at the start, once; one inside the text is part of the instruction", () => {
		expect(recipientsOf("@qa-1 mirá", names).to).toEqual(["qa-1"]);
		expect(recipientsOf("@arquitecto consultá a @dev: ¿listo?", names).to).toEqual(["arquitecto"]);
		expect(recipientsOf("@arquitecto @dev, revisen esto", names).to).toEqual(["arquitecto", "dev"]);
		expect(recipientsOf("@dev @dev hola", names).to).toEqual(["dev"]);
		expect(recipientsOf("Revisá esto @dev", names)).toEqual({ to: [], unknown: [], error: null });
	});
	it("an unknown leading mention refuses the whole post (no partial send, no fallback)", () => {
		const typo = recipientsOf("@devv revisá con @qa-1", names);
		expect(typo.to).toEqual([]);
		expect(typo.error).toContain("@devv");
		expect(recipientsOf("@arquitecto @devv, revisen", names).to).toEqual([]);
		expect(recipientsOf("@Dev hola", names).to).toEqual([]);
		expect(recipientsOf("@todos hola", ["dev"]).error).toContain("@todos");
	});
});

describe("thread", () => {
	it("upsert replaces by id and keeps order", () => {
		let l = [msg(1), msg(3)];
		l = upsert(l, msg(2));
		l = upsert(l, msg(3, { state: "done" }));
		expect(l.map((m) => [m.id, m.state])).toEqual([
			[1, "pending"],
			[2, "pending"],
			[3, "done"],
		]);
	});
	it("one post to several agents is one bubble; everything else stays single", () => {
		const items = groupThread([
			msg(1, { client_id: "c1", body: "@a @b hola", to_id: "a" }),
			msg(2, { client_id: "c1", body: "@a @b hola", to_id: "b" }),
			msg(3, { from_id: "a", to_id: "b", depth: 1 }),
			msg(4, { client_id: "c2", body: "solo", to_id: "a" }),
		]);
		expect(items.map((i) => i.kind)).toEqual(["post", "single", "single"]);
		expect(items[0]!.kind === "post" && items[0]!.messages.map((m) => m.to_id)).toEqual(["a", "b"]);
	});
});

const ev = (seq: number, e: Partial<AcpActivity>): AcpActivity => ({
	seq,
	at: "",
	messageId: 1,
	kind: "tool",
	...e,
});

describe("activity", () => {
	it("one row per tool/task with its latest state and command", () => {
		const rows = activityRows([
			ev(1, { kind: "tool", toolCallId: "t1", title: "Terminal", status: "pending" }),
			ev(2, { kind: "tool", toolCallId: "t1", status: "completed", detail: "npm test" }),
			ev(3, { kind: "task", taskId: "b1", taskType: "shell", name: "server", state: "running" }),
			ev(4, { kind: "text", text: "..." }),
		]);
		expect(rows).toEqual([
			{ key: "tool:t1", label: "Terminal", state: "completed", detail: "npm test" },
			{ key: "task:b1", label: "segundo plano · server", state: "running", detail: "" },
		]);
	});
	it("login state follows the last auth event or answered turn", () => {
		expect(authFromActivity([ev(1, { kind: "auth", state: "required" })], false)).toBe(true);
		expect(
			authFromActivity(
				[ev(1, { kind: "auth", state: "required" }), ev(2, { kind: "turn", phase: "answered" })],
				false,
			),
		).toBe(false);
	});
	it("agent status words", () => {
		const now = Date.parse("2026-11-18T10:00:00Z");
		const base = { name: "a", sessionId: "s", runtime: "r", model: null };
		expect(agentStatus({ ...base, runnerSeenAt: "2026-11-18T09:59:58Z" }, now).label).toBe(
			"disponible",
		);
		expect(
			agentStatus({ ...base, runnerSeenAt: "2026-11-18T09:59:58Z", running: [7], pending: 2 }, now)
				.label,
		).toBe("trabajando en #7 · 2 en cola");
		// An agent with slots works on several at once: all of them, oldest first.
		expect(
			agentStatus({ ...base, runnerSeenAt: "2026-11-18T09:59:58Z", running: [7, 9] }, now).label,
		).toBe("trabajando en #7 y #9");
		expect(agentStatus({ ...base, runnerSeenAt: null }, now).tone).toBe("off");
		expect(agentStatus({ ...base, runnerSeenAt: null, authRequired: true }, now).label).toBe(
			"esperando login",
		);
	});
	it("the sidebar's short form: the same states, one word each; the two that ask stand out", () => {
		const now = Date.parse("2026-11-18T10:00:00Z");
		const fresh = "2026-11-18T09:59:58Z";
		const short = (a: Parameters<typeof sidebarAgentStatus>[0]) => {
			const st = sidebarAgentStatus(a, now);
			return [st.word, st.tone, st.asks, st.label];
		};
		expect(short({ runnerSeenAt: fresh })).toEqual(["disponible", "ok", false, "disponible"]);
		expect(short({ runnerSeenAt: fresh, running: [7] })).toEqual([
			"trabajando",
			"busy",
			false,
			"trabajando en #7",
		]);
		expect(short({ runnerSeenAt: fresh, running: [7], waitingInput: true })).toEqual([
			"te espera",
			"warn",
			true,
			"esperando tu respuesta",
		]);
		expect(short({ runnerSeenAt: null, authRequired: true })).toEqual([
			"login",
			"warn",
			true,
			"esperando login",
		]);
		expect(short({ runnerSeenAt: "2026-11-18T09:58:00Z" })).toEqual([
			"sin señal",
			"off",
			false,
			"runner sin señal",
		]);
		// A runner not connected yet on a session that just started: starting,
		// then — past the grace — "sin señal".
		expect(sidebarAgentStatus({ runnerSeenAt: null }, now, now - 30_000).word).toBe("iniciando");
		expect(sidebarAgentStatus({ runnerSeenAt: null }, now, now - 200_000).word).toBe("sin señal");
		expect(sidebarAgentStatus({ runnerSeenAt: null }, now).word).toBe("sin señal");
		// A restart seen by this page: the backend still has the previous run's
		// seenAt (before the start) — the new runner has not reported yet.
		const stale = "2026-11-18T09:58:00Z";
		expect(sidebarAgentStatus({ runnerSeenAt: stale }, now, now - 30_000).word).toBe("iniciando");
		expect(sidebarAgentStatus({ runnerSeenAt: stale }, now, now - 200_000).word).toBe("sin señal");
		// A restart this page did not see (no start): no grace.
		expect(sidebarAgentStatus({ runnerSeenAt: stale }, now).word).toBe("sin señal");
		// A runner that did report after the start and then went quiet is not "starting".
		expect(
			sidebarAgentStatus({ runnerSeenAt: stale }, now, Date.parse("2026-11-18T09:57:30Z")).word,
		).toBe("sin señal");
		// A fresh report after the start: the ordinary state.
		expect(sidebarAgentStatus({ runnerSeenAt: fresh }, now, now - 30_000).word).toBe("disponible");
		// Queued but idle: still the "disponible" word, the queue in the full label.
		expect(short({ runnerSeenAt: fresh, pending: 2 })).toEqual([
			"disponible",
			"ok",
			false,
			"2 en cola",
		]);
	});
});

describe("questions", () => {
	// The form claude-agent-acp 0.108.0 builds from AskUserQuestion (one single-select question).
	const ask = JSON.stringify({
		mode: "form",
		message: "¿Qué base de datos?",
		requestedSchema: {
			type: "object",
			properties: {
				question_0: {
					type: "string",
					title: "DB",
					oneOf: [
						{ const: "SQLite", title: "SQLite", description: "simple" },
						{ const: "Postgres", title: "Postgres" },
					],
				},
				question_0_custom: { type: "string", title: "Other" },
				question_1: {
					type: "array",
					description: "Extras",
					items: { anyOf: [{ const: "a", title: "A" }] },
				},
			},
		},
	});
	it("reads choices with their 'Other' companion, multi-select and text", () => {
		const f = questionForm(ask);
		expect(f.message).toBe("¿Qué base de datos?");
		expect(f.fields.map((x) => [x.key, x.kind, x.custom ?? null, x.options.length])).toEqual([
			["question_0", "single", "question_0_custom", 2],
			["question_1", "multi", null, 1],
		]);
		expect(questionForm("not json").fields).toEqual([]);
	});
	it("says the answer in words", () => {
		const f = questionForm(ask);
		expect(
			answerText(
				f,
				JSON.stringify({
					action: "accept",
					content: { question_0: "SQLite", question_0_custom: "por ahora" },
				}),
			),
		).toContain("SQLite — por ahora");
		expect(answerText(f, JSON.stringify({ action: "decline" }))).toBe("(omitida)");
		expect(answerText(f, null)).toBe("");
	});
	it("an agent waiting for the person says so", () => {
		expect(
			agentStatus(
				{
					name: "a",
					sessionId: "s",
					runtime: "r",
					model: null,
					runnerSeenAt: null,
					waitingInput: true,
				},
				0,
			).label,
		).toBe("esperando tu respuesta");
	});
});

describe("model", () => {
	it("labels known ids and shows unknown ones as they are", () => {
		expect(modelLabel("claude-opus-5-5")).toBe("Claude Opus 5.5");
		expect(modelLabel("claude-sonnet-5-5")).toBe("Claude Sonnet 5.5");
		expect(modelLabel("claude-fable-5-2")).toBe("Claude Fable 5.2");
		expect(modelLabel("otro-modelo")).toBe("otro-modelo");
		expect(modelLabel(null)).toBe("modelo por defecto");
	});
	it("a change is pending until the runner reports that same model, then applied or failed", () => {
		const opus = "claude-opus-5-5";
		expect(modelState({ model: opus, modelApplied: null })).toBe("pending");
		expect(
			modelState({
				model: opus,
				modelApplied: { requested: "claude-sonnet-5-5", current: "x", error: null },
			}),
		).toBe("pending");
		expect(
			modelState({ model: opus, modelApplied: { requested: opus, current: opus, error: null } }),
		).toBe("applied");
		expect(
			modelState({ model: opus, modelApplied: { requested: opus, current: null, error: "no" } }),
		).toBe("failed");
		expect(modelState({ model: null, modelApplied: null })).toBe("unknown");
	});
});

describe("effort", () => {
	const ap = (requested: string, error: string | null = null) => ({
		model: "claude-opus-5-5",
		requested,
		current: error ? null : requested,
		levels: ["low", "high"],
		error,
	});
	it("labels levels: default and words split on _ or -", () => {
		expect(effortLabel(null)).toBe("Por defecto");
		expect(effortLabel("default")).toBe("Por defecto");
		expect(effortLabel("high")).toBe("High");
		expect(effortLabel("extra_high")).toBe("Extra High");
		expect(effortLabel("x-max")).toBe("X Max");
	});
	it("is pending until the runner reports that same level (null = default), then applied or failed", () => {
		expect(effortState({ effort: "high", effortApplied: null })).toBe("pending");
		// Nothing chosen, nothing reported (a backend restart): not flagged.
		expect(effortState({ effort: null })).toBe("unknown");
		expect(effortState({ effort: "high", effortApplied: ap("low") })).toBe("pending");
		expect(effortState({ effort: "high", effortApplied: ap("high") })).toBe("applied");
		expect(effortState({ effort: null, effortApplied: ap("default") })).toBe("applied");
		expect(effortState({ effort: "high", effortApplied: ap("high", "no") })).toBe("failed");
		// A report made for another model is stale until the runner re-reports.
		expect(
			effortState({
				model: "claude-sonnet-5-5",
				effort: "high",
				effortApplied: { ...ap("high"), model: "claude-opus-5-5" },
			}),
		).toBe("pending");
		expect(
			effortState({
				model: "claude-opus-5-5",
				effort: "high",
				effortApplied: { ...ap("high"), model: "claude-opus-5-5" },
			}),
		).toBe("applied");
	});
});

describe("teamState (the seven words)", () => {
	const teamState = (a: Partial<AcpAgentInfo>, c: Parameters<typeof teamStateOf>[1]) =>
		teamStateOf(load(a), c);
	const ctx = {
		here: "c1",
		titleOf: (id: string) => (id === "c2" ? "Optimización de CI" : null),
		interrupted: false,
	};
	it("is available with nothing to do", () => {
		expect(teamState({}, ctx).label).toBe("disponible");
	});
	it("says its session is terminated over what was left running or queued (#1638)", () => {
		const t = { ...ctx, stopped: true, terminated: true };
		expect(teamState({}, t)).toEqual({ label: "sesión terminada", tone: "idle" });
		expect(teamState({ runningIn: [{ id: 1, conversationId: "c1", work: null }] }, t).label).toBe(
			"sesión terminada",
		);
		expect(teamState({ waitingInput: true }, t).label).toBe("espera tu decisión");
	});
	it("waits for GitHub like it waits for an agent (5B), behind work and questions", () => {
		const gh = {
			externalWaits: [wait(1), wait(2, { kind: "run", ref: "9", conversationId: "c1" })],
		};
		expect(teamState(gh, ctx)).toEqual({ label: "esperando GitHub · corrida 9", tone: "idle" });
		expect(teamState({ externalWaits: [wait(1)] }, ctx).label).toBe("esperando GitHub · PR #412");
		expect(teamState({ ...gh, waitingInput: true }, ctx).label).toBe("espera tu decisión");
		expect(
			teamState({ ...gh, runningIn: [{ id: 1, conversationId: "c1", work: null }] }, ctx).label,
		).toBe("trabajando aquí");
	});
	it("works here, or is busy in another topic by its title", () => {
		expect(teamState({ runningIn: [{ id: 1, conversationId: "c1", work: null }] }, ctx).label).toBe(
			"trabajando aquí",
		);
		expect(
			teamState(
				{
					runningIn: [{ id: 1, conversationId: "c2", work: null }],
					queue: [
						{ id: 2, conversationId: "c1", work: null, wait: { reason: "starting" } },
						{ id: 3, conversationId: "c1", work: null, wait: { reason: "starting" } },
					],
				},
				ctx,
			).label,
		).toBe("ocupado en «Optimización de CI» · 2 en cola");
		expect(teamState({ runningIn: [{ id: 1, conversationId: null, work: null }] }, ctx).label).toBe(
			"ocupado",
		);
	});
	it("says how many more places; a queue nothing takes says why (4.5)", () => {
		const at = (id: number, conversationId: string | null, work: string | null = null) => ({
			id,
			conversationId,
			work,
		});
		const label = (a: Parameters<typeof teamState>[0], stopped = false) =>
			teamState(a, { ...ctx, stopped }).label;
		expect(label({ runningIn: [at(1, "c1"), at(2, "c2"), at(3, "c9", "w")] })).toBe(
			"trabajando aquí y en 2 más",
		);
		expect(
			label({
				runningIn: [at(1, "c2"), at(2, "c9")],
				queue: [{ ...at(3, "c1"), wait: { reason: "starting" } }],
			}),
		).toBe("ocupado en «Optimización de CI» y 1 más · 1 en cola");
		const q = (reason: AcpWaitReason) => ({ queue: [{ ...at(1, "c1"), wait: { reason } }] });
		expect(label(q("runner-down"))).toBe("1 en cola · sin señal");
		expect(label(q("runner-down"), true)).toBe("1 en cola · sesión detenida");
		expect(label(q("global-full"))).toBe("1 en cola · espera lugar");
		expect(label(q("claims-paused"))).toBe("1 en cola · pausa por deploy");
		const until = new Date(2026, 11, 15, 10, 42).toISOString();
		expect(label({ ...q("claims-paused"), claimPause: { until } })).toBe(
			"1 en cola · pausa por deploy hasta 10:42",
		);
		expect(teamState({ ...q("claims-paused"), claimPause: { until } }, ctx).short).toBe(
			"1 en cola · pausa hasta 10:42",
		);
		expect(teamState(q("claims-paused"), ctx).short).toBeUndefined();
		// The pause wins over a GitHub wait or another agent (@qa, §6.3).
		const gh = { kind: "pr-checks", ref: "412", conversationId: "c1" };
		expect(
			label({ ...q("claims-paused"), externalWaits: [gh] } as Parameters<typeof teamState>[0]),
		).toBe("1 en cola · pausa por deploy");
		expect(
			label({ ...q("global-full"), externalWaits: [gh] } as Parameters<typeof teamState>[0]),
		).not.toContain("en cola");
		expect(label(q("starting"))).toBe("1 en cola");
		// #526 (§4.2): ready tasks are a suffix of «disponible», with a short form for the rail.
		expect(
			teamState({ readyTasks: 2 }, { titleOf: () => null, here: null, interrupted: false }),
		).toEqual({
			label: "disponible · 2 tareas listas",
			tone: "ok",
			short: "2 tareas listas",
		});
		expect(label({ questions: [{ id: 1, messageId: 2, conversationId: "c9" }] })).toBe(
			"espera tu decisión",
		);
	});
	it("puts what the person must act on first", () => {
		const busy = { runningIn: [{ id: 1, conversationId: "c1", work: null }] };
		expect(teamState({ ...busy, waitingInput: true }, ctx).label).toBe("espera tu decisión");
		expect(teamState(busy, { ...ctx, interrupted: true }).label).toBe("ejecución interrumpida");
	});
	it("a slot held by a process it left running is busy in that topic (#757 b)", () => {
		const held = { heldBy: [{ conversationId: "c2", work: null, since: "" }] };
		expect(teamState(held, ctx).label).toBe("ocupado en «Optimización de CI» · proceso en curso");
		expect(
			teamState(
				{
					...held,
					queue: [{ id: 5, conversationId: "c1", work: null, wait: { reason: "starting" } }],
				},
				ctx,
			).label,
		).toBe("ocupado en «Optimización de CI» · proceso en curso · 1 en cola");
		expect(
			teamState({ heldBy: [{ conversationId: null, work: "ci-cache", since: "" }] }, ctx).label,
		).toBe("ocupado · proceso en curso");
	});
	it("waits for another agent, or only has a queue", () => {
		expect(
			teamState({ waitingFor: [{ id: 4, agent: "qa", conversationId: "c1", work: null }] }, ctx)
				.label,
		).toBe("esperando a @qa");
		expect(
			teamState(
				{ queue: [{ id: 2, conversationId: "c1", work: null, wait: { reason: "starting" } }] },
				ctx,
			).label,
		).toBe("1 en cola");
	});
});

describe("read state", () => {
	it("an answer to the person counts from when it finished", () => {
		const m = msg(1, {
			state: "done",
			result_text: "ok",
			created_at: "2026-11-24T10:00:00.000Z",
			finished_at: "2026-11-24T12:00:00.000Z",
		});
		expect(eventTime(m)).toBe("2026-11-24T12:00:00.000Z");
		expect(isUnread(m, "2026-11-24T11:00:00.000Z")).toBe(true);
		expect(isUnread(m, "2026-11-24T12:00:00.000Z")).toBe(false);
	});
	it("the person's own pending message is never news; an agent's row is", () => {
		expect(isUnread(msg(1), null)).toBe(false);
		expect(isUnread(msg(2, { from_id: "qa", created_at: "2026-11-24T10:00:00.000Z" }), null)).toBe(
			true,
		);
	});
	it("a continuation Shared Terminal delivered is no news, as the backend counts it (§4.1)", () => {
		const wait_json = JSON.stringify({
			kind: "continuation",
			event: "E1",
			reasonCode: "done",
			taskId: 21,
		});
		expect(isUnread(msg(3, { from_id: "system", wait_json }), null)).toBe(false);
	});
});

describe("a topic's timeline (3B F2)", () => {
	const t = (min: number) => new Date(Date.UTC(2026, 10, 24, 10, min)).toISOString();
	it("«↑ Tu último mensaje»: the person's last post, whatever came after; none, none", () => {
		const items = topicTimeline([
			msg(1, { to_id: "a", client_id: "k", created_at: t(0) }),
			msg(2, { to_id: "b", client_id: "k", created_at: t(0) }),
			msg(3, { to_id: "a", created_at: t(2), state: "done", result_text: "A", finished_at: t(4) }),
			msg(4, { from_id: "a", to_id: "b", created_at: t(5) }),
		]);
		expect(lastOwnPost(items)?.key).toBe("post:3");
		expect(lastOwnPost(items.slice(0, 1))?.messages.map((m) => m.id)).toEqual([1, 2]);
		expect(lastOwnPost(topicTimeline([msg(4, { from_id: "a", to_id: "b" })]))).toBeNull();
	});
	it("one post per client id; each answer is its own item at the time it landed", () => {
		const items = topicTimeline([
			msg(1, {
				to_id: "a",
				client_id: "k",
				created_at: t(0),
				state: "done",
				result_text: "A",
				finished_at: t(9),
			}),
			msg(2, {
				to_id: "b",
				client_id: "k",
				created_at: t(0),
				state: "done",
				result_text: "B",
				finished_at: t(3),
			}),
			msg(3, { from_id: "a", to_id: "b", created_at: t(5), state: "running" }),
		]);
		expect(items.map((i) => i.key)).toEqual(["post:1", "result:2", "consult:3", "result:1"]);
	});
	it("a recovery request is not shown; its report is, as a result", () => {
		const items = topicTimeline([
			msg(1, { state: "uncertain", created_at: t(0) }),
			msg(2, {
				from_id: "system",
				to_id: "dev",
				recovery_of: 1,
				created_at: t(1),
				state: "done",
				result_text: "R",
				finished_at: t(2),
			}),
		]);
		expect(items.map((i) => i.key)).toEqual(["post:1", "result:2"]);
	});
	it("a consult's answer is nested: no result item; its delivery only when it came late", () => {
		const consult = msg(1, {
			from_id: "a",
			to_id: "b",
			created_at: t(0),
			state: "done",
			result_text: "R",
			finished_at: t(4),
		});
		const reply = (at: number) =>
			msg(3, {
				from_id: "b",
				to_id: "a",
				kind: "reply",
				reply_to: 1,
				body: "R",
				created_at: t(at),
			});
		expect(topicTimeline([consult, reply(4)]).map((i) => i.key)).toEqual(["consult:1"]);
		const late = topicTimeline([consult, msg(2, { created_at: t(2) }), reply(6)]);
		expect(late.map((i) => i.key)).toEqual(["consult:1", "post:2", "reply:3"]);
		expect(late.at(-1)).toMatchObject({ kind: "reply", consult: { id: 1 } });
		// Its consult on an earlier page: the delivery is the only place to read it.
		expect(topicTimeline([reply(6)])[0]).toMatchObject({ kind: "reply", consult: null });
	});
});

describe("recipient rows (3B F2)", () => {
	const titleOf = (id: string) => (id === "c2" ? "Optimización de CI" : null);
	const base = { titleOf, asking: false, login: false, activity: null };
	const m = msg(1, { conversation_id: "c1" });
	const row = (wait: AcpWait | undefined, over: Record<string, unknown> = {}, of = m) =>
		recipientState(of, {
			...base,
			agent: load({
				// A queued message always carries its wait; the cast is the fallback
				// for one the backend left without it.
				queue: [{ id: 1, conversationId: "c1", work: null, wait } as AcpAgentInfo["queue"][number]],
				...over,
			}),
		});
	const long = "Migración de la base de datos a SQLite";
	const title = (id: string) => (id === "c2" ? "Optimización de CI" : id === "c3" ? long : null);
	it("without a wait: «en cola», and nothing made up", () => {
		expect(recipientState(m, base).label).toBe("en cola");
		expect(row(undefined).label).toBe("en cola");
		// Of another message: not this one's.
		expect(
			recipientState(m, {
				...base,
				agent: load({
					queue: [{ id: 2, conversationId: "c1", work: null, wait: { reason: "starting" } }],
				}),
			}).label,
		).toBe("en cola");
		expect(row({ reason: "some-new-reason" as AcpWaitReason }).label).toBe("en cola");
	});
	it.each<[string, AcpWait, Record<string, unknown>, string]>([
		[
			"session-busy",
			{ reason: "session-busy", by: { messageId: 12, conversationId: "c1", work: null } },
			{},
			"en cola — detrás del mensaje anterior",
		],
		[
			"session-busy in a work",
			{ reason: "session-busy", by: { messageId: 12, conversationId: "c1", work: "w" } },
			{},
			"en cola — detrás del mensaje anterior en ⎇ w",
		],
		[
			"checkout-busy",
			{ reason: "checkout-busy", by: { messageId: 12, conversationId: "c2", work: null } },
			{},
			"en cola — ocupado en «Optimización de CI»",
		],
		[
			"checkout-busy, topic unknown",
			{ reason: "checkout-busy", by: { messageId: 12, conversationId: "zz", work: null } },
			{},
			"en cola — ocupado con otro mensaje",
		],
		[
			"agent-full, one in a topic",
			{ reason: "agent-full" },
			{ runningIn: [{ id: 9, conversationId: "c2", work: null }] },
			"en cola — ocupado en «Optimización de CI»",
		],
		[
			"agent-full, one in a work",
			{ reason: "agent-full" },
			{ runningIn: [{ id: 9, conversationId: "c2", work: "w" }] },
			"en cola — ocupado en ⎇ w",
		],
		[
			"agent-full, one elsewhere",
			{ reason: "agent-full" },
			{ runningIn: [{ id: 9, conversationId: null, work: null }] },
			"en cola — ocupado con otro mensaje",
		],
		[
			"agent-full, several",
			{ reason: "agent-full" },
			{
				runningIn: [
					{ id: 8, conversationId: "c2", work: null },
					{ id: 9, conversationId: null, work: "w" },
				],
			},
			"en cola — atiende otros 2 mensajes",
		],
		["agent-full, none in course yet", { reason: "agent-full" }, { runningIn: [] }, "en cola"],
		["global-full", { reason: "global-full" }, {}, "en cola — espera lugar en el servidor"],
		["claims-paused (#513)", { reason: "claims-paused" }, {}, "en cola — en pausa por un deploy"],
		[
			"claims-paused with its end (#526 §6.1)",
			{ reason: "claims-paused" },
			{ claimPause: { until: new Date(2026, 11, 15, 10, 42).toISOString() } },
			"en cola — en pausa por un deploy, hasta 10:42",
		],
		[
			"slot-held, a topic",
			{ reason: "slot-held", by: { conversationId: "c2", work: null } },
			{},
			"en cola — ocupado en «Optimización de CI» · proceso en curso",
		],
		[
			"slot-held, a work",
			{ reason: "slot-held", by: { conversationId: null, work: "w" } },
			{},
			"en cola — ocupado en ⎇ w · proceso en curso",
		],
		[
			"slot-held, unknown",
			{ reason: "slot-held", by: { conversationId: null, work: null } },
			{},
			"en cola — ocupado · proceso en curso",
		],
		[
			"waiting-owner here",
			{ reason: "waiting-owner", by: { questionId: 3, conversationId: "c1", work: null } },
			{},
			"en cola — espera tu decisión · Responder",
		],
		[
			"waiting-owner elsewhere",
			{ reason: "waiting-owner", by: { questionId: 3, conversationId: "c2", work: null } },
			{},
			"en cola — ocupado en «Optimización de CI», espera tu decisión · Responder",
		],
		["runner-down", { reason: "runner-down" }, {}, "en cola — @dev no da señal"],
		["login-needed", { reason: "login-needed" }, {}, "esperando login"],
		["starting", { reason: "starting" }, {}, "en cola — por empezar"],
	])("%s", (_name, wait, over, label) => {
		expect(row(wait, over).label).toBe(label);
	});
	it("runner-down with the session stopped; a login never deduced for a queue", () => {
		const agent = load({
			queue: [{ id: 1, conversationId: "c1", work: null, wait: { reason: "runner-down" } }],
		});
		expect(recipientState(m, { ...base, agent, stopped: true }).label).toBe(
			"en cola — la sesión de @dev está detenida",
		);
		expect(recipientState(m, { ...base, login: true }).label).toBe("en cola");
	});
	it("what the links lead to; the number only in a title; a long title cut", () => {
		const of = (wait: AcpWait) =>
			recipientState(m, {
				...base,
				titleOf: title,
				agent: load({ queue: [{ id: 1, conversationId: "c1", work: null, wait }] }),
			}).parts!.find((p) => p.go)!;
		expect(of({ reason: "session-busy", by: { messageId: 12, conversationId: "c1" } })).toEqual({
			text: "mensaje anterior",
			title: "Mensaje #12",
			go: { to: "message", conversationId: "c1", messageId: 12 },
		});
		const cut = of({ reason: "checkout-busy", by: { messageId: 12, conversationId: "c3" } });
		expect(cut.text).toBe("«Migración de la base de dato…»");
		expect(cut.title).toBe(long);
		expect(of({ reason: "session-busy", by: { messageId: 12, work: "w" } }).go).toEqual({
			to: "work",
			work: "w",
		});
		expect(of({ reason: "waiting-owner", by: { conversationId: "c2" } }).go).toMatchObject({
			to: "message",
		});
		expect(of({ reason: "waiting-owner", by: { conversationId: "c1" } }).go).toEqual({
			to: "inbox",
		});
	});
	it("the state of a frame wins over an older wait; a cancellation in flight", () => {
		const wait: AcpWait = { reason: "global-full" };
		const run = msg(1, { conversation_id: "c1", state: "running" });
		expect(row(wait, {}, run).label).toBe("trabajando");
		expect(recipientState(m, { ...base, cancelling: true })).toEqual({
			kind: "pending",
			label: "cancelando…",
		});
		expect(recipientState(run, { ...base, cancelling: true }).label).toBe("trabajando");
	});
	it("the board's line: no links, its own words for two reasons", () => {
		const ctx = {
			name: "dev",
			here: "c1",
			work: null,
			titleOf: title,
			stopped: false,
		};
		expect(boardWait(undefined, ctx)).toBe("en cola para @dev");
		expect(boardWait({ reason: "session-busy", by: { messageId: 2, work: "w" } }, ctx)).toBe(
			"en cola para @dev — detrás de otro mensaje",
		);
		expect(boardWait({ reason: "waiting-owner", by: { conversationId: "c2" } }, ctx)).toBe(
			"en cola para @dev — espera tu decisión",
		);
		expect(boardWait({ reason: "checkout-busy", by: { conversationId: "c2" } }, ctx)).toBe(
			"en cola para @dev — ocupado en «Optimización de CI»",
		);
		expect(boardWait({ reason: "login-needed" }, ctx)).toBe("en cola para @dev — esperando login");
	});
	it("running, a question, answered, interrupted and reviewed", () => {
		expect(recipientState(msg(1, { state: "running" }), { ...base, activity: "Edit" }).label).toBe(
			"trabajando · Edit",
		);
		expect(recipientState(msg(1, { state: "running" }), { ...base, asking: true }).label).toBe(
			"espera tu decisión",
		);
		expect(recipientState(msg(1, { state: "done", result_text: "x" }), base).label).toBe(
			"respondió",
		);
		expect(recipientState(msg(1, { state: "uncertain" }), base).kind).toBe("interrupted");
		expect(recipientState(msg(1, { state: "uncertain", reviewed_at: "x" }), base).label).toBe(
			"interrumpida · revisada, no reencolada",
		);
	});
});

describe("cancelled and edited (4.5)", () => {
	const at = "2026-12-01T10:00:00.000Z";
	const gone = (over = {}) => msg(1, { state: "failed", cancelled_at: at, ...over });
	it("cancelled is told before failed, and never claims it did not run when it may have", () => {
		const base = { titleOf: () => null, asking: false, login: false, activity: null };
		expect(recipientState(gone(), base)).toEqual({
			kind: "cancelled",
			label: "cancelado antes de empezar",
		});
		expect(recipientState(gone({ attempts: 1 }), base).label).toBe("cancelado en la cola");
		expect(recipientState(msg(1, { state: "failed" }), base).label).toBe("falló");
	});
	it("what may be cancelled or edited", () => {
		expect(canCancel(msg(1))).toBe(true);
		expect(canCancel(msg(1, { from_id: "arq" }))).toBe(true);
		for (const over of [
			{ state: "running" as const },
			{ kind: "reply" as const, from_id: "arq" },
			{ from_id: "system" },
		])
			expect(canCancel(msg(1, over))).toBe(false);
		expect(canEdit(msg(1))).toBe(true);
		expect(canEdit(msg(1, { attempts: 1 }))).toBe(false);
		expect(canEdit(msg(1, { from_id: "arq" }))).toBe(false);
	});
	it("a send with two texts is two messages, in any order; the team only when whole", () => {
		const g = (id: number, body: string) => msg(id, { client_id: "k", body, team: 1 });
		const items = groupThread([g(1, "viejo"), g(2, "nuevo"), g(3, "viejo")]);
		expect(
			items.map((i) => (i.kind === "post" ? i.messages.map((m) => m.id) : i.message.id)),
		).toEqual([[1, 3], 2]);
		expect(isTeamPost([g(1, "x"), g(2, "x")], 2)).toBe(true);
		expect(isTeamPost([g(1, "x"), g(2, "x")], 3)).toBe(false);
	});
	it("a consult's notice: cancelled, not finished, or a real answer", () => {
		const reply = (over = {}) =>
			msg(9, { from_id: "dev", to_id: "arq", kind: "reply", reply_to: 1, created_at: at, ...over });
		const consult = (over = {}) => msg(1, { from_id: "arq", to_id: "dev", ...over });
		expect(noticeOf(reply(), consult({ state: "failed", cancelled_at: at }))).toBe("cancelled");
		// Of an attempt before the cancellation.
		expect(
			noticeOf(
				reply({ created_at: "2026-12-01T09:00:00.000Z" }),
				consult({ state: "failed", cancelled_at: at }),
			),
		).toBe("unfinished");
		expect(noticeOf(reply(), consult({ state: "failed" }))).toBe("unfinished");
		expect(noticeOf(reply(), consult({ state: "uncertain" }))).toBe("unfinished");
		expect(noticeOf(reply(), consult({ state: "done" }))).toBeNull();
		// The consult is on an earlier page.
		expect(noticeOf(reply({ note: "unfinished:cancelled" }), null)).toBe("cancelled");
		expect(noticeOf(reply({ note: "unfinished:failed" }), null)).toBe("unfinished");
		expect(noticeOf(reply(), null)).toBeNull();
	});
	it("a group's cancellation in words", () => {
		const r = (to_id: string, state = "pending") => ({ to_id, state });
		expect(cancelledText([r("a"), r("b")], []).text).toBe("Cancelado para @a y @b");
		expect(cancelledText([r("a")], [r("b", "running")]).text).toBe(
			"Cancelado para @a. @b ya había empezado y sigue.",
		);
		expect(cancelledText([r("a")], [r("b", "failed")]).text).toBe(
			"Cancelado para @a. Para @b ya no estaba pendiente.",
		);
		expect(cancelledText([r("a")], [r("c", "done"), r("b", "running")]).text).toBe(
			"Cancelado para @a. @b ya había empezado y sigue. Para @c ya no estaba pendiente.",
		);
		expect(cancelledText([], [])).toEqual({
			text: "No se canceló: ya no quedaba ninguno pendiente",
			error: true,
		});
	});
	it("a refused cancellation in words", () => {
		const no = (over: Parameters<typeof notCancelledText>[1]) =>
			notCancelledText("x", { error: "not-pending", cancelled_at: null, ...over });
		expect(no({ state: "running" })).toBe("@x ya empezó: no se canceló");
		expect(no({ state: "done" })).toBe("@x ya terminó: no se canceló");
		expect(no({ state: "uncertain" })).toBe(
			"La ejecución de @x se interrumpió: revisala en Pendientes",
		);
		expect(no({ state: "failed" })).toBe("El mensaje ya había fallado");
		expect(no({ state: "failed", cancelled_at: at })).toBeNull();
		expect(no({ state: "pending", error: "not-cancellable" })).toBe(
			"Este mensaje no se puede cancelar",
		);
	});
	it("the editing dialog's notice", () => {
		const a = (over = {}) => msg(1, { to_id: "a", ...over });
		const b = (over = {}) => msg(2, { to_id: "b", ...over });
		expect(editNotice([a(), b()])).toEqual({ text: "", block: false });
		expect(editNotice([a({ state: "running" }), b()])).toEqual({
			text: "@a ya empezó con el texto anterior: el cambio no le llega.",
			block: false,
		});
		expect(editNotice([a({ state: "done" })])).toEqual({
			text: "@a ya empezó: el mensaje no se puede editar.",
			block: true,
		});
		expect(editNotice([a({ state: "running" }), b({ state: "running" })])).toEqual({
			text: "Ya empezaron todos: el mensaje no se puede editar.",
			block: true,
		});
		// A row that is not known is not a cancelled one.
		expect(editNotice([])).toEqual({ text: "", block: false });
		expect(editNotice([gone()])).toEqual({ text: "El mensaje fue cancelado.", block: true });
	});
	it("an edit in words", () => {
		expect(editedText([{ to_id: "b" }], [])).toBe("Mensaje editado");
		expect(editedText([{ to_id: "b" }], [{ to_id: "a" }])).toBe(
			"Editado para @b. @a ya había empezado: recibió el texto anterior.",
		);
	});
});

describe("composer chips (3B F2)", () => {
	it("a topic's recipients as the server keeps them; a new topic starts empty", () => {
		expect(chipsOf(null)).toEqual({ team: false, agents: [] });
		expect(chipsOf({ team: true })).toEqual({ team: true, agents: [] });
		expect(chipsOf({ agents: ["a", "b"] })).toEqual({ team: false, agents: ["a", "b"] });
	});
	it("the @query right before the caret", () => {
		expect(mentionQuery("hola @de", 8)).toEqual({ query: "de", start: 5 });
		expect(mentionQuery("@", 1)).toEqual({ query: "", start: 0 });
		expect(mentionQuery("mail@x", 6)).toBeNull();
		expect(mentionQuery("@de y", 5)).toBeNull();
	});
});

describe("interruptions in plain words (§14)", () => {
	it("translates the notes the runner writes today", () => {
		expect(interruptCause("adapter exited (SIGTERM)").kind).toBe("restart");
		expect(interruptCause("adapter exited (1); tasks: t1(bash):running").kind).toBe("restart");
		expect(interruptCause("runner restarted: turn in progress").kind).toBe("restart");
		expect(interruptCause("prompt error: Internal error").kind).toBe("error");
		expect(interruptCause("la sesión ACP tampoco estaba tras reabrirla: gone").kind).toBe(
			"session",
		);
		expect(interruptTitle({ to_id: "dev", note: "prompt error: x" })).toBe(
			"@dev tuvo un error mientras trabajaba",
		);
	});

	it("an unknown or missing note reads as the generic phrase, never raw or empty", () => {
		for (const note of ["el contenedor se detuvo", "", null, undefined]) {
			const c = interruptCause(note);
			expect(c.kind).toBe("unknown");
			expect(c.phrase).toBe("se reinició mientras trabajaba");
		}
		expect(interruptTitle({ to_id: "qa", note: "something new: SIGKILL" })).toBe(
			"@qa se reinició mientras trabajaba",
		);
	});

	it("the report: written, being written, none", () => {
		expect(reportState(null)).toBe("none");
		expect(reportState({ state: "done", result_text: "hecho" })).toBe("done");
		expect(reportState({ state: "running", result_text: null })).toBe("writing");
		expect(reportState({ state: "pending", result_text: null })).toBe("writing");
		expect(reportState({ state: "failed", result_text: null })).toBe("none");
	});

	it("what the agent does now", () => {
		expect(agentNow({ running: [], pending: 0 }).fact).toBe("ahora disponible");
		expect(agentNow({ running: [3], pending: 2 }).fact).toBe("ahora trabajando en otro");
		expect(agentNow({ running: [], pending: 2 }).fact).toBe("ahora 2 en cola");
		expect(agentNow({ running: [3], pending: 0, heldBy: [{}] }).fact).toBe(
			"ahora con un proceso abierto",
		);
	});

	it("groups by an agent the registry does not have, never by the name's shape", () => {
		const list = [{ to_id: "t3f9a-arq" }, { to_id: "dev" }, { to_id: "viejo" }];
		const names = new Set(["t3f9a-arq", "dev"]);
		const { live, gone } = splitByAgent(list, (n) => names.has(n));
		expect(live.map((m) => m.to_id)).toEqual(["t3f9a-arq", "dev"]);
		expect(gone.map((m) => m.to_id)).toEqual(["viejo"]);
		// Registry not read yet: nothing is gone.
		expect(splitByAgent(list, () => null).gone).toEqual([]);
	});

	it("summarises a batch", () => {
		expect(
			interruptSummary([
				{ report: "done", gone: false },
				{ report: "done", gone: true },
				{ report: "none", gone: true },
				{ report: "none", gone: true },
			]),
		).toBe("4 interrupciones: 1 con informe, 3 de agentes que ya no existen.");
		expect(interruptSummary([{ report: "writing", gone: false }])).toBe(
			"1 interrupción: 1 escribiendo su informe.",
		);
	});
});

describe("isReplyNews (an answer in another topic)", () => {
	const row = { from_id: "owner", state: "done" as const, conversation_id: "c1" };
	it("the person's message finishing in a topic not on screen", () => {
		expect(isReplyNews(row, "running", "c2")).toBe(true);
		expect(isReplyNews(row, "pending", null)).toBe(true);
	});
	it("never for the topic on screen, a row already done, an agent's or an Archive row", () => {
		expect(isReplyNews(row, "running", "c1")).toBe(false);
		expect(isReplyNews(row, "done", "c2")).toBe(false);
		// Never seen live before, or after another end: not news.
		expect(isReplyNews(row, undefined, "c2")).toBe(false);
		expect(isReplyNews(row, "uncertain", "c2")).toBe(false);
		expect(isReplyNews({ ...row, from_id: "arq" }, "running", "c2")).toBe(false);
		expect(isReplyNews({ ...row, conversation_id: null }, "running", "c2")).toBe(false);
		expect(isReplyNews({ ...row, state: "running" }, "pending", "c2")).toBe(false);
	});
});

describe("emptiedText («Vaciar»'s result)", () => {
	it("says every combination, singular and plural", () => {
		expect(emptiedText(1, 0)).toBe("Se borró 1 mensaje.");
		expect(emptiedText(5, 0)).toBe("Se borraron 5 mensajes.");
		expect(emptiedText(5, 1)).toBe(
			"Se borraron 5 mensajes. Quedó 1 en curso: podés vaciar de nuevo cuando terminen.",
		);
		expect(emptiedText(1, 3)).toBe(
			"Se borró 1 mensaje. Quedaron 3 en curso: podés vaciar de nuevo cuando terminen.",
		);
		expect(emptiedText(0, 1)).toBe("No se borró nada: el mensaje está en curso.");
		expect(emptiedText(0, 4)).toBe("No se borró nada: los 4 mensajes están en curso.");
		expect(emptiedText(0, 0)).toBe("No había mensajes para borrar.");
	});
});

describe("typedParts (#896 H24: only code is mono)", () => {
	it("plain text keeps its line breaks, nothing else is interpreted", () => {
		expect(typedParts("hola\n\n- *no* es lista")).toEqual([
			{ kind: "text", text: "hola\n\n- *no* es lista" },
		]);
	});
	it("inline code on one line", () => {
		expect(typedParts("corré `npm test` y `ls`")).toEqual([
			{ kind: "text", text: "corré " },
			{ kind: "code", text: "npm test" },
			{ kind: "text", text: " y " },
			{ kind: "code", text: "ls" },
		]);
		expect(typedParts("un ` suelto\ny otro `")).toEqual([
			{ kind: "text", text: "un ` suelto\ny otro `" },
		]);
	});
	it("fenced blocks drop the fences; an unclosed one runs to the end", () => {
		expect(typedParts("mirá:\n```ts\nconst a = 1;\n```\nlisto")).toEqual([
			{ kind: "text", text: "mirá:" },
			{ kind: "block", text: "const a = 1;" },
			{ kind: "text", text: "listo" },
		]);
		expect(typedParts("```\nx `y`")).toEqual([{ kind: "block", text: "x `y`" }]);
	});
});

describe("saveErrorText (CMP-16: by status, never the server's words)", () => {
	const w = "el modelo";
	it("each status its sentence", () => {
		expect(saveErrorText(w, new TypeError("Failed to fetch"))).toBe(
			"No se pudo cambiar el modelo: no hay conexión con el servidor. Volvé a intentar.",
		);
		expect(saveErrorText(w, { status: 0 })).toContain("no hay conexión");
		expect(saveErrorText(w, { status: 400 })).toBe(
			"No se pudo cambiar el modelo: el servidor no aceptó ese valor.",
		);
		expect(saveErrorText(w, { status: 404 })).toBe(
			"No se pudo cambiar el modelo: el agente ya no existe.",
		);
		expect(saveErrorText(w, { status: 409 })).toBe(
			"No se pudo cambiar el modelo: otro cambio llegó antes. Ya se muestra el valor actual.",
		);
		expect(saveErrorText(w, { status: 503, message: "HTTP 503" })).toBe(
			"No se pudo cambiar el modelo: el servidor respondió con un error (503). Volvé a intentar en unos segundos.",
		);
		expect(saveErrorText(w, { status: 403 })).toBe("No se pudo cambiar el modelo.");
	});
});

describe("titleFromFirstLine (the Manager's draft, ux-8b1b-detalle §7.4)", () => {
	const now = new Date(2026, 11, 29, 10, 0);
	it("keeps a short first line, its spaces folded", () => {
		expect(titleFromFirstLine("  ¿Qué quedó   trabado en Plataforma web?\nY otra cosa", now)).toBe(
			"¿Qué quedó trabado en Plataforma web?",
		);
	});
	it("cuts a long one at the last space within 60 letters, with «…»", () => {
		expect(
			titleFromFirstLine(
				"Contame qué pasó con el deploy de ayer y por qué tardó tanto en terminar la etapa de pruebas",
				now,
			),
		).toBe("Contame qué pasó con el deploy de ayer y por qué tardó…");
	});
	it("cuts one word of 60 or more at 60, counting letters, not code units", () => {
		const word = "ñ".repeat(59) + "😀".repeat(5);
		expect([...titleFromFirstLine(word, now)]).toHaveLength(61);
		expect(titleFromFirstLine(word, now).endsWith("😀…")).toBe(true);
	});
	it("nothing written: «Conversación del dd-mm»", () => {
		expect(titleFromFirstLine(" \n  ", now)).toBe("Conversación del 29-12");
	});
});
