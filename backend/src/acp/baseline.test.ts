// The baseline script (#204) on a fixture database: each figure against rows
// whose answer is known, against /metrics where both measure the same thing,
// and never a byte of content in its output.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type TestDb } from "../sqliteDb.testutil.js";
import { computeBaseline, formatBaseline, openCopy, parseArgs } from "./baseline.js";

const U = "u-base";
const SECRET = "CONTENIDO-PRIVADO";
const MIN = 60_000;
// Two hours ago: inside /metrics' 24 h window.
const T0 = Date.now() - 2 * 60 * MIN;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();
const usage = (input: number, output: number) =>
	JSON.stringify([
		{
			quota: {
				model_usage: [
					{ model: "claude-opus-5-5", token_count: { inputTokens: input, outputTokens: output } },
				],
			},
		},
	]);

let t: TestDb;
const ids: Record<string, number> = {};

beforeAll(async () => {
	t = await openTestDb();
	const { db } = t;
	db.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, 'base', 'x')").run(U);
	for (const [pid, name] of [
		["p1", `Proyecto ${SECRET}`],
		["p2", "Otro"],
	])
		db.prepare(
			"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
		).run(pid, U, name, `c-${pid}`);
	for (const [name, pid, cap] of [
		["alfa", "p1", 2],
		["beta", "p1", 1],
		["gama", "p2", 1],
	] as const) {
		const sid = `00000000-0000-4000-8000-00000000000${name.length + (name === "gama" ? 1 : 0)}${name[0] === "a" ? 1 : 2}`;
		db.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, 'running')",
		).run(sid, U, name, `st-${name}`);
		db.prepare(
			"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, max_concurrency, created_at) VALUES (?, ?, ?, ?, 'x', ?, ?, ?)",
		).run(`ag-${name}`, sid, U, name, pid, cap, at(-60));
	}
	const task = (title: string, parent: number | null, status: string) =>
		Number(
			db
				.prepare(
					"INSERT INTO tasks (owner_user_id, project_id, parent_id, title, status, created_by, updated_by, created_at) VALUES (?, 'p1', ?, ?, ?, 'alfa', 'alfa', ?)",
				)
				.run(U, parent, title, status, at(0)).lastInsertRowid,
		);
	ids.goal = task(SECRET, null, "doing");
	// 5E (v45) ranks the hierarchy: the parent must be of a greater type.
	if (db.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'type'").all().length)
		db.prepare("UPDATE tasks SET type = 'story' WHERE id = ?").run(ids.goal);
	ids.child = task(SECRET, ids.goal, "doing");
	db.prepare(
		"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by, created_at) VALUES (?, ?, 'pr', ?, 'beta', ?)",
	).run(U, ids.child, SECRET, at(5));

	const ins = db.prepare(
		`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, attempts, created_at,
			started_at, finished_at, cancelled_at, result_text, note, project_id, task_id, recovery_of, usage_json)
		 VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)`,
	);
	const msg = (m: {
		from: string;
		to: string;
		kind?: string;
		state: string;
		attempts?: number;
		c: number;
		s?: number;
		f?: number;
		cancelled?: number;
		result?: string;
		note?: string;
		project?: string | null;
		task?: number;
		recoveryOf?: number;
		usage?: string;
	}) =>
		Number(
			ins.run(
				U,
				m.from,
				m.to,
				m.kind ?? "request",
				`${SECRET} body`,
				m.state,
				m.attempts ?? 1,
				at(m.c),
				m.s === undefined ? null : at(m.s),
				m.f === undefined ? null : at(m.f),
				m.cancelled === undefined ? null : at(m.cancelled),
				m.result ?? null,
				m.note ?? null,
				m.project === undefined ? "p1" : m.project,
				m.task ?? null,
				m.recoveryOf ?? null,
				m.usage ?? null,
			).lastInsertRowid,
		);
	// The person asks alfa (goal): waits 1 min, runs 10.
	ids.m1 = msg({
		from: "owner",
		to: "alfa",
		state: "done",
		c: 0,
		s: 1,
		f: 11,
		result: `Hecho.\n${SECRET}`,
		task: ids.goal,
		usage: usage(100, 10),
	});
	// alfa asks beta (child task): waits 2, runs 2, answers with an acknowledgement.
	ids.m2 = msg({
		from: "alfa",
		to: "beta",
		state: "done",
		c: 2,
		s: 4,
		f: 6,
		result: "Recibido, gracias",
		task: ids.child,
		usage: usage(40, 5),
	});
	// The reply alfa runs: one line, an acknowledgement too.
	ids.m3 = msg({
		from: "beta",
		to: "alfa",
		kind: "reply",
		state: "done",
		c: 6,
		s: 7,
		f: 8,
		result: "ok",
		task: ids.child,
	});
	// The person resumes the linked task an hour after it went idle (8 → 68).
	ids.m9 = msg({
		from: "owner",
		to: "beta",
		state: "done",
		c: 68,
		s: 68,
		f: 70,
		result: SECRET,
		task: ids.child,
	});
	// beta's run interrupted (detected 59 min after it started), with its recovery report.
	ids.m4 = msg({ from: "owner", to: "beta", state: "uncertain", c: 20, s: 21, f: 80 });
	msg({
		from: "system",
		to: "beta",
		state: "done",
		c: 80,
		s: 80,
		f: 82,
		recoveryOf: ids.m4,
		result: SECRET,
	});
	// gama (p2, direct): interrupted, requeued, then done on its 2nd attempt.
	ids.m5 = msg({
		from: "owner",
		to: "gama",
		state: "done",
		attempts: 2,
		c: 0,
		s: 100,
		f: 105,
		project: null,
	});
	msg({
		from: "system",
		to: "gama",
		state: "done",
		c: 30,
		s: 30,
		f: 32,
		recoveryOf: ids.m5,
		project: null,
	});
	// Cancelled before running: in no figure.
	msg({ from: "owner", to: "alfa", state: "failed", c: 50, f: 51, cancelled: 51 });
	// beta asks the person: answered 10 min later.
	db.prepare(
		"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state, answer, created_at, answered_at) VALUES (?, 'beta', ?, ?, 'delivered', ?, ?, ?)",
	).run(U, ids.m4, SECRET, SECRET, at(30), at(40));
});

afterAll(async () => {
	await t.close();
});

describe("Etapa 5 baseline (#204)", () => {
	it("queue and run per origin; the uncertain run apart; retried and cancelled out of the wait", () => {
		const r = computeBaseline(t.db);
		const a = r.aggregate.runs;
		expect(a.byOrigin).toEqual({ person: 4, agent: 1, reply: 1, system: 2 });
		expect(a.cancelled).toBe(1);
		expect(a.waitExcludedRetried).toBe(1);
		expect(a.waitMs.value.person).toMatchObject({ n: 3, p50: MIN, max: MIN });
		expect(a.waitMs.value.agent).toMatchObject({ n: 1, p50: 2 * MIN });
		expect(a.runMs.value.all).toMatchObject({ n: 7, max: 10 * MIN });
		expect(a.uncertainRunMs).toMatchObject({ quality: "estimate", value: { n: 1, max: 59 * MIN } });
		expect(r.range.snapshotNow).toBe(at(105));
	});

	it("agrees with /metrics where both measure the same rows", async () => {
		const { AcpMetrics } = await import("./metrics.js");
		const m = await new AcpMetrics().forOwner(U, "24h", {}, T0 + 106 * MIN);
		const gama = m.agents.find((x) => x.agent === "gama");
		const p2 = computeBaseline(t.db).projects.p2.runs;
		// gama is p2's only agent and had no uncertain run left: same samples.
		expect(gama?.durationMs).toEqual({
			n: p2.runMs.value.all.n,
			p50: p2.runMs.value.all.p50,
			max: p2.runMs.value.all.max,
		});
		expect(gama?.waitMs).toEqual({
			n: p2.waitMs.value.all.n,
			p50: p2.waitMs.value.all.p50,
			max: p2.waitMs.value.all.max,
		});
		// beta: neither counts the uncertain run's 59 min (to its detection) as work;
		// /metrics counts it as an interruption, the baseline as uncertainRunMs.
		const beta = m.agents.find((x) => x.agent === "beta");
		expect(beta?.durationMs.max).toBe(2 * MIN);
		expect(beta?.busyMs).toBe((2 + 2 + 2) * MIN);
		expect(beta?.uncertain).toBe(1);
		// Tokens: the same source (model_usage), summed by goal instead of by agent.
		const goal = computeBaseline(t.db).aggregate.tokens.perGoal.value;
		const sumAgents = m.agents.reduce((s, x) => s + (x.tokens.input?.sum ?? 0), 0);
		expect(goal.input.sum).toBe(sumAgents);
		expect(goal.output.sum).toBe(15);
	});

	it("agent requests per task and goal match the budget counters", () => {
		const r = computeBaseline(t.db);
		expect(r.aggregate.agentRequests.total.value).toBe(1);
		expect(r.aggregate.agentRequests.perGoal.value).toMatchObject({ n: 1, max: 1 });
		expect(r.aggregate.agentRequests.runsPerGoal.value).toMatchObject({ n: 1, max: 4 });
		expect(r.consistency.requestsUsedMismatch.value).toEqual({ tasks: 0, checked: 2 });
		expect(r.consistency.budgetUsedMismatch.value).toEqual({ goals: 0, checked: 1 });
		t.db.prepare("UPDATE tasks SET requests_used = requests_used + 1 WHERE id = ?").run(ids.child);
		try {
			expect(computeBaseline(t.db).consistency.requestsUsedMismatch.value.tasks).toBe(1);
		} finally {
			t.db
				.prepare("UPDATE tasks SET requests_used = requests_used - 1 WHERE id = ?")
				.run(ids.child);
		}
	});

	it("one-line results and acknowledgements (estimate), interruptions and requeues, questions", () => {
		const r = computeBaseline(t.db).aggregate;
		expect(r.results.quality).toBe("estimate");
		expect(r.results.value.agent).toEqual({ results: 1, oneLine: 1, ack: 1, ackOutputTokens: 5 });
		expect(r.results.value.reply).toMatchObject({ results: 1, oneLine: 1, ack: 1 });
		expect(r.results.value.person).toMatchObject({ results: 2, oneLine: 1, ack: 0 });
		expect(r.interruptions.uncertainNow.value).toBe(1);
		expect(r.interruptions.recoveryReports.value).toBe(2);
		expect(r.interruptions.requeuedKnown).toMatchObject({ quality: "estimate", value: 1 });
		expect(r.interruptions.retried.value).toBe(1);
		expect(r.questions.byState.value).toEqual({ delivered: 1 });
		expect(r.questions.answerMs.value).toMatchObject({ n: 1, p50: 10 * MIN });
	});

	it("dead time of a linked task: the idle stretch and who resumed it, and the open one", () => {
		const g = computeBaseline(t.db).projects.p1.externalGaps;
		expect(g.tasksWithLink.value).toBe(1);
		expect(g.gapMs.value).toMatchObject({ n: 1, p50: 60 * MIN });
		expect(g.byResumer.value.person).toMatchObject({ n: 1, p50: 60 * MIN });
		expect(g.byStatusAtStart.value).toHaveProperty("doing");
		expect(g.openGapMs.value).toMatchObject({ n: 1, p50: 35 * MIN });
	});

	it("slot use: busy over capacity, the uncertain run apart, the peak", () => {
		const s = computeBaseline(t.db, { since: at(0), until: at(100) }).slots;
		const alfa = s.find((x) => x.maxConcurrency === 2);
		// alfa: 10 + 1 min busy over 100 min × 2 slots.
		expect(alfa?.busyMs).toBe(11 * MIN);
		expect(alfa?.utilisation.value).toBeCloseTo(11 / 200);
		const beta = s.filter((x) => x.uncertainBusyMs > 0);
		expect(beta).toHaveLength(1);
		expect(beta[0].uncertainBusyMs).toBe(59 * MIN);
	});

	it("a range narrows by creation time", () => {
		const r = computeBaseline(t.db, { since: at(60), until: at(200) });
		expect(r.aggregate.runs.byOrigin).toEqual({ person: 1, agent: 0, reply: 0, system: 1 });
	});

	it("outputs no content: no body, result, question, title, link or project name", () => {
		const r = computeBaseline(t.db);
		if (process.env.BASELINE_DUMP) console.log(formatBaseline(r));
		expect(JSON.stringify(r)).not.toContain(SECRET);
		expect(formatBaseline(r)).not.toContain(SECRET);
		expect(JSON.stringify(computeBaseline(t.db, { names: true }))).toContain(SECRET);
	});

	it("refuses a live file, a missing one and bad arguments", () => {
		expect(() =>
			openCopy("/x/db.sqlite", (p) => p === "/x/db.sqlite" || p === "/x/db.sqlite-wal"),
		).toThrow(/-wal/);
		expect(() => openCopy("/x/db.sqlite", () => false)).toThrow(/not found/);
		expect(() => parseArgs([])).toThrow(/usage/);
		expect(() => parseArgs(["f", "--since", "nope"])).toThrow(/ISO/);
		expect(parseArgs(["f", "--json", "--since", "2026-12-01"])).toMatchObject({
			file: "f",
			json: true,
			since: "2026-12-01T00:00:00.000Z",
		});
	});
});

// The budget counters as trg_task_request_counted keeps them: an agent's
// request and a wait's result (v47) count; a grandchild's go to its root.
// Inside a transaction rolled back, so the fixture above stays as it is.
describe("consistency against the trigger (#289)", () => {
	it("counts what the trigger counts, at the root of any depth", () => {
		const { db } = t;
		const before = computeBaseline(db).consistency;
		db.exec("BEGIN");
		try {
			const task = (type: string, parent: number | null) =>
				Number(
					db
						.prepare(
							"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, created_by, updated_by) VALUES (?, 'p2', ?, ?, 't', 'doing', 'gama', 'gama')",
						)
						.run(U, parent, type).lastInsertRowid,
				);
			const epic = task("epic", null);
			const story = task("story", epic);
			const leaf = task("task", story);
			const ins = db.prepare(
				"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, task_id, wait_id) VALUES (?, ?, 'gama', 'request', 'b', 'done', 'p2', ?, ?)",
			);
			ins.run(U, "gama", leaf, null);
			ins.run(U, "system", leaf, 7);
			ins.run(U, "owner", leaf, null);
			// v58 (#1094): one cancelled with no attempt gives its count back, and
			// the rows no longer hold it either.
			const unrun = Number(
				db
					.prepare(
						"INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, project_id, task_id) VALUES (?, 'gama', 'gama', 'request', 'b', 'pending', 'p2', ?)",
					)
					.run(U, leaf).lastInsertRowid,
			);
			db.prepare(
				"UPDATE agent_messages SET state = 'failed', cancelled_at = datetime('now'), finished_at = datetime('now') WHERE id = ?",
			).run(unrun);
			const counter = db.prepare(
				"SELECT requests_used AS r, budget_used AS b FROM tasks WHERE id = ?",
			);
			expect([epic, story, leaf].map((id) => counter.get(id))).toEqual([
				{ r: 0, b: 2 },
				{ r: 0, b: 0 },
				{ r: 2, b: 0 },
			]);
			const r = computeBaseline(db).consistency;
			expect(r.requestsUsedMismatch.value).toEqual({
				tasks: before.requestsUsedMismatch.value.tasks,
				checked: before.requestsUsedMismatch.value.checked + 3,
			});
			expect(r.budgetUsedMismatch.value).toEqual({
				goals: before.budgetUsedMismatch.value.goals,
				checked: before.budgetUsedMismatch.value.checked + 1,
			});
		} finally {
			db.exec("ROLLBACK");
		}
	});
});
