/**
 * acpInvariants.sqlite.test.ts — the read-only invariants script (E5 #201)
 * against a migrated database: a consistent state reports nothing; each
 * broken one is reported under its code and class, with ids and no text;
 * the file is opened read-only; `--project` and `--counts` keep other
 * projects to counts.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	checkInvariants,
	formatReport,
	openReadOnly,
	parseArgs,
	type Report,
} from "./acpInvariants.js";
import { RefusedError } from "./dbSnapshot.js";
import { openTestDb, type TestDb } from "./sqliteDb.testutil.js";

const OWNER = "u-inv";
const NOW = "2026-12-07T12:00:00.000Z";
/** A time `min` minutes before NOW, as the ACP tables write it. */
const ago = (min: number) => new Date(Date.parse(NOW) - min * 60_000).toISOString();

let t: TestDb;
const run = (opts: Parameters<typeof checkInvariants>[1] = {}): Report => {
	const ro = openReadOnly(t.file);
	try {
		return checkInvariants(ro, { now: NOW, ...opts });
	} finally {
		ro.close();
	}
};
const codes = (r: Report) => r.checks.map((c) => `${c.class}:${c.code}:${c.count}`).sort();
const check = (r: Report, code: string) => r.checks.find((c) => c.code === code);

function agent(name: string, opts: { project?: string; status?: string; cap?: number } = {}) {
	const sid = `sess-${name}`;
	t.db
		.prepare(
			"INSERT INTO sessions (session_id, user_id, name, container_name, status) VALUES (?, ?, ?, ?, ?)",
		)
		.run(sid, OWNER, name, `st-${name}`, opts.status ?? "running");
	t.db
		.prepare(
			"INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, project_id, max_concurrency) VALUES (?, ?, ?, ?, 'rt', ?, ?)",
		)
		.run(`id-${name}`, sid, OWNER, name, opts.project ?? "p-a", opts.cap ?? 1);
}

function msg(m: Record<string, string | number | null>): number {
	const row = {
		from_id: "owner",
		kind: "request",
		body: "SECRETO-NO-SALE",
		state: "pending",
		created_at: ago(1),
		...m,
	};
	const cols = Object.keys(row);
	const r = t.db
		.prepare(
			`INSERT INTO agent_messages (owner_user_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")}) RETURNING id`,
		)
		.get(OWNER, ...Object.values(row)) as { id: number };
	return r.id;
}

beforeAll(async () => {
	t = await openTestDb();
});
afterAll(async () => {
	await t?.close();
});
beforeEach(() => {
	for (const table of [
		"task_events",
		"task_links",
		"tasks",
		"agent_questions",
		"agent_works",
		"agent_messages",
		"acp_agents",
		"sessions",
		"projects",
		"users",
	])
		t.db.prepare(`DELETE FROM ${table}`).run();
	t.db
		.prepare("INSERT INTO users (id, username, password_hash) VALUES (?, ?, 'x')")
		.run(OWNER, OWNER);
	for (const p of ["p-a", "p-b"])
		t.db
			.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash) VALUES (?, ?, ?, ?, 'h')",
			)
			.run(p, OWNER, p, `c-${p}`);
});

describe("ACP invariants", () => {
	it("a consistent, busy state reports nothing", () => {
		agent("ana", { cap: 2 });
		msg({ to_id: "ana", state: "running", slot: 1, attempts: 1, started_at: ago(5) });
		msg({ to_id: "ana", state: "pending" });
		const done = msg({ to_id: "ana", state: "done", from_id: "beto", finished_at: ago(2) });
		agent("beto");
		msg({ to_id: "beto", kind: "reply", from_id: "ana", reply_to: done, state: "pending" });
		const r = run();
		expect(codes(r)).toEqual([]);
		expect(r.violations).toBe(0);
		expect(r.totals).toEqual({ running: 1, pending: 2, agents: 2 });
		expect(formatReport(r)).toMatch(/PASS: no violation$/);
	});

	it("messages: lost, doubled, unanswered and stuck runs, each with its class", () => {
		agent("ana", { cap: 2 });
		agent("off", { status: "stopped" });
		agent("gone", { status: "terminated" });
		agent("lento");
		agent("quieto");
		// Addressed to nobody: never claimed. A request waits; a reply nobody waits for.
		msg({ to_id: "nadie", state: "pending" });
		msg({ to_id: "nadie", state: "pending", kind: "reply", from_id: "ana" });
		// Cancelled by its own sending session: no notice by design (info, not a violation).
		msg({
			to_id: "lento",
			from_id: "ana",
			state: "failed",
			cancelled_at: ago(7),
			finished_at: ago(7),
		});
		// Two in one slot, and the same key twice (both conversation-less, main checkout).
		msg({ to_id: "ana", state: "running", slot: 1, attempts: 1, started_at: ago(3) });
		msg({ to_id: "ana", state: "running", slot: 1, attempts: 1, started_at: ago(2) });
		// Past a lowered cap.
		msg({
			to_id: "ana",
			state: "running",
			slot: 3,
			attempts: 1,
			started_at: ago(4),
			context: "w1",
		});
		// A request of an agent that ended with no reply.
		msg({ to_id: "lento", from_id: "ana", state: "failed", finished_at: ago(9) });
		// Running / pending while the session is down: stopped waits, terminated is blocked.
		msg({ to_id: "off", state: "running", slot: 1, attempts: 1, started_at: ago(60) });
		msg({ to_id: "gone", state: "pending" });
		// Running long, and a queue that does not drain (its agent runs nothing).
		msg({ to_id: "lento", state: "running", slot: 1, attempts: 1, started_at: ago(8 * 60) });
		msg({ to_id: "quieto", state: "pending", created_at: ago(45) });
		msg({ to_id: "quieto", state: "uncertain", finished_at: ago(30) });
		const r = run();
		expect(codes(r)).toEqual([
			"blocked:pending-session-down:1",
			"blocked:queue-stalled:1",
			"blocked:running-slot-over-cap:1",
			"info:cancelled-request-unanswered:1",
			"info:message-to-no-agent:1",
			"info:running-long:1",
			"violation:checkout-doubled:1",
			"violation:key-doubled:1",
			"violation:message-in-unknown-work:1",
			"violation:message-to-no-agent:1",
			"violation:request-unanswered:1",
			"violation:slot-doubled:1",
			"waiting:running-session-down:1",
			"waiting:uncertain-unreviewed:1",
		]);
		expect(r.violations).toBe(6);
		expect(check(r, "queue-stalled")?.findings[0]).toMatchObject({
			ref: "a:quieto",
			facts: { pending: 1, age_min: 45 },
		});
		// Facts only: no body ever reaches the report.
		expect(JSON.stringify(r)).not.toContain("SECRETO");
	});

	it("a notice done with no reply is by design; a request done with no reply, or a notice unfinished, is not", () => {
		agent("ana");
		agent("lento");
		msg({ to_id: "lento", from_id: "ana", state: "done", notice: 1, finished_at: ago(3) });
		expect(check(run(), "request-unanswered")).toBeUndefined();
		const plain = msg({ to_id: "lento", from_id: "ana", state: "done", finished_at: ago(2) });
		const failed = msg({
			to_id: "lento",
			from_id: "ana",
			state: "failed",
			notice: 1,
			finished_at: ago(1),
		});
		expect(
			check(run(), "request-unanswered")
				?.findings.map((f) => f.ref)
				.sort(),
		).toEqual([`m:${plain}`, `m:${failed}`].sort());
	});

	it("the global cap explains a queue that waits: not stalled", () => {
		agent("quieto");
		msg({ to_id: "quieto", state: "pending", created_at: ago(45) });
		expect(check(run({ thresholds: { maxRunning: 0 } }), "queue-stalled")).toBeUndefined();
	});

	it("questions: one nobody waits for, one tied to nothing, one answered and not delivered", () => {
		agent("ana");
		const settled = msg({
			to_id: "ana",
			state: "uncertain",
			finished_at: ago(5),
			reviewed_at: ago(1),
		});
		const live = msg({ to_id: "ana", state: "running", slot: 1, attempts: 1, started_at: ago(20) });
		const q = t.db.prepare(
			"INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state, created_at, answered_at) VALUES (?, 'ana', ?, '{}', ?, ?, ?)",
		);
		q.run(OWNER, settled, "open", ago(10), null);
		q.run(OWNER, null, "open", ago(60), null);
		q.run(OWNER, live, "answered", ago(15), ago(10));
		expect(codes(run())).toEqual([
			"blocked:question-undelivered:1",
			"blocked:question-unlinked:1",
			"violation:question-message-not-running:1",
		]);
	});

	it("works: stale creating, cleanup pending, messages in a closed work, an orphaned work, a slot holding a closed one", () => {
		agent("ana", { cap: 2 });
		agent("gone", { status: "terminated" });
		const w = t.db.prepare(
			"INSERT INTO agent_works (owner_user_id, id, agent_id, project_id, branch, port_base, state, created_by, created_at, closed_at) VALUES (?, ?, ?, 'p-a', ?, ?, ?, 'owner', ?, ?)",
		);
		w.run(OWNER, "nace", "id-ana", "work/nace", 20000, "creating", ago(30), null);
		w.run(OWNER, "duda", "id-ana", "work/duda", 20100, "cleanup-pending", ago(3000), ago(2000));
		w.run(OWNER, "duda2", "id-ana", "work/duda2", 20200, "cleanup-pending", ago(120), ago(60));
		w.run(OWNER, "cerrado", "id-ana", "work/cerrado", 20300, "closed", ago(100), ago(50));
		w.run(OWNER, "huerfano", "id-gone", "work/huerfano", 20000, "active", ago(100), null);
		// The reply that came back after the close (fixed by #201: close now waits for it).
		msg({ to_id: "ana", kind: "reply", from_id: "beto", state: "pending", context: "cerrado" });
		// Slot 2's latest run was in the closed work.
		msg({
			to_id: "ana",
			state: "done",
			slot: 2,
			attempts: 1,
			started_at: ago(60),
			finished_at: ago(55),
			context: "cerrado",
		});
		expect(codes(run())).toEqual([
			"blocked:work-agent-gone:1",
			"blocked:work-cleanup-pending:1",
			"blocked:work-creating-stale:1",
			"info:affinity-closed-work:1",
			"violation:work-not-active-with-messages:1",
			"waiting:work-cleanup-pending:1",
		]);
	});

	it("tasks: doing with nothing alive, blocked by done dependencies, a done task still busy, counters behind their rows", () => {
		agent("ana");
		const task = t.db.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, parent_id, title, assignee, status, blocked_reason, requests_used, budget_used, created_by, updated_by, updated_at) VALUES (?, 'p-a', ?, 'T', 'ana', ?, ?, ?, ?, 'owner', 'owner', ?) RETURNING id",
		);
		const id = (...a: unknown[]) =>
			(task.get(OWNER, ...(a as Array<string | number | null>)) as { id: number }).id;
		// 5E (v45) ranks the hierarchy: a parent is of a greater type than its
		// children. Before v45 there is no type and any parent will do.
		const typed = t.db
			.prepare("SELECT 1 FROM pragma_table_info('tasks') WHERE name = 'type'")
			.all().length;
		const as = (tid: number, type: "epic" | "story") => {
			if (typed) t.db.prepare("UPDATE tasks SET type = ? WHERE id = ?").run(type, tid);
			return tid;
		};
		// A goal 'doing' whose child has a live message: alive (no finding).
		const goal = as(id(null, "doing", null, 0, 0, ago(600)), "story");
		const child = id(goal, "todo", null, 0, 0, ago(600));
		msg({ to_id: "ana", from_id: "beto", state: "pending", task_id: child });
		// 'doing' with nothing behind it.
		const idle = id(null, "doing", null, 0, 0, ago(300));
		// Blocked by a dependency that is done.
		const dep = id(null, "done", null, 0, 0, ago(300));
		const waits = id(null, "todo", "espera a la otra", 0, 0, ago(300));
		t.db
			.prepare(
				"INSERT INTO task_links (owner_user_id, task_id, kind, ref, created_by) VALUES (?, ?, 'dep', ?, 'owner')",
			)
			.run(OWNER, waits, String(dep));
		// A done task with a queued message.
		const busy = id(null, "done", null, 0, 0, ago(10));
		msg({ to_id: "ana", state: "pending", task_id: busy });
		// Several levels (5E): a grandchild's live message keeps its root alive.
		const deep = as(id(null, "doing", null, 0, 0, ago(600)), "epic");
		const mid = as(id(deep, "todo", null, 0, 0, ago(600)), "story");
		const leaf = id(mid, "todo", null, 0, 0, ago(600));
		msg({ to_id: "ana", state: "pending", task_id: leaf });
		// A root whose budget_used is not its subtree's requests_used (written by hand).
		const skewed = id(null, "todo", null, 0, 0, ago(10));
		t.db.prepare("UPDATE tasks SET budget_used = 7 WHERE id = ?").run(skewed);
		// Counters: the INSERT trigger counts every agent request; zero them behind its back.
		const counted = id(null, "todo", null, 0, 0, ago(10));
		msg({ to_id: "ana", from_id: "beto", state: "done", task_id: counted, finished_at: ago(5) });
		t.db.prepare("UPDATE tasks SET requests_used = 0, budget_used = 0 WHERE id = ?").run(counted);
		// A wait's result delivered from `system` (v47) is counted by the same
		// trigger: the checks count it too, or it reads as an overcount.
		const waited = id(null, "todo", null, 0, 0, ago(10));
		msg({
			to_id: "ana",
			from_id: "system",
			state: "done",
			task_id: waited,
			wait_id: 1,
			finished_at: ago(5),
		});
		// v58 (#1094): a request cancelled before any attempt gave its budget
		// back in the cancel; it is no longer a row the counters hold.
		const refunded = id(null, "todo", null, 0, 0, ago(10));
		const cancelled = msg({ to_id: "ana", from_id: "beto", state: "pending", task_id: refunded });
		t.db
			.prepare(
				"UPDATE agent_messages SET state = 'failed', cancelled_at = datetime('now'), finished_at = datetime('now') WHERE id = ?",
			)
			.run(cancelled);
		expect(
			t.db.prepare("SELECT requests_used, budget_used FROM tasks WHERE id = ?").get(refunded),
		).toEqual({ requests_used: 0, budget_used: 0 });
		const r = run();
		expect(codes(r)).toEqual([
			"blocked:task-blocked-deps-done:1",
			"blocked:task-doing-idle:1",
			"blocked:task-done-contradiction:1",
			"violation:goal-budget-undercounted:1",
			"violation:goal-budget-vs-tree:1",
			"violation:task-requests-undercounted:1",
		]);
		expect(check(r, "goal-budget-vs-tree")?.findings[0]).toMatchObject({
			ref: `t:${skewed}`,
			facts: { counter: 7, tree: 0 },
		});
		expect(check(r, "task-doing-idle")?.findings[0].ref).toBe(`t:${idle}`);
	});

	it("an open root whose coordinator agent was deleted is told (info), with the root and the name", () => {
		agent("ana");
		const root = t.db.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, coordinator, created_by, updated_by) VALUES (?, 'p-a', NULL, 'epic', 'T', ?, ?, 'owner', 'owner') RETURNING id",
		);
		const id = (status: string, coordinator: string | null) =>
			(root.get(OWNER, status, coordinator) as { id: number }).id;
		const gone = id("doing", "borrado");
		id("todo", "ana"); // alive
		id("doing", null); // the person's: nobody to lose
		id("done", "borrado"); // closed: nothing to coordinate
		// Archived — by hand, open, which the API never leaves — : nobody inherits it.
		t.db
			.prepare("UPDATE tasks SET archived_at = ? WHERE id = ?")
			.run(ago(1), id("doing", "borrado"));
		// A root of an archived project: neither.
		t.db
			.prepare(
				"INSERT INTO projects (project_id, owner_user_id, name, client_request_id, request_hash, archived_at) VALUES ('p-arch', ?, 'A', 'c-arch', 'h', ?)",
			)
			.run(OWNER, ago(1));
		t.db
			.prepare(
				"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, coordinator, created_by, updated_by) VALUES (?, 'p-arch', NULL, 'epic', 'T', 'doing', 'borrado', 'owner', 'owner')",
			)
			.run(OWNER);
		const r = run();
		expect(codes(r)).toEqual(["info:root-coordinator-gone:1"]);
		expect(check(r, "root-coordinator-gone")?.findings[0]).toMatchObject({
			ref: `t:${gone}`,
			facts: { coordinator: "borrado" },
		});
	});

	it("task-rank: a parent not of a greater rank, or a root_id that is not the top ancestor, is a violation", () => {
		const ins = t.db.prepare(
			"INSERT INTO tasks (owner_user_id, project_id, parent_id, type, title, status, created_by, updated_by) VALUES (?, 'p-a', ?, ?, 'T', 'todo', 'owner', 'owner') RETURNING id",
		);
		const mk = (parent: number | null, type: string) =>
			(ins.get(OWNER, parent, type) as { id: number }).id;
		const epic = mk(null, "epic");
		const story = mk(epic, "story");
		const task = mk(story, "task");
		mk(task, "bug");
		const other = mk(null, "epic");
		// A root with root_id NULL (read as its own id) and one with root_id = id: both valid.
		t.db.prepare("UPDATE tasks SET root_id = NULL WHERE id = ?").run(other);
		expect(
			(t.db.prepare("SELECT root_id FROM tasks WHERE id = ?").get(epic) as { root_id: number })
				.root_id,
		).toBe(epic);
		expect(codes(run()).filter((c) => c.includes("task-rank"))).toEqual([]);
		// What the rank triggers refuse, written with them out of the way (and back after).
		const triggers = t.db
			.prepare(
				"SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_task_rank_%'",
			)
			.all() as Array<{ name: string; sql: string }>;
		expect(triggers.length).toBeGreaterThan(0);
		for (const tr of triggers) t.db.exec(`DROP TRIGGER ${tr.name}`);
		try {
			t.db.prepare("UPDATE tasks SET type = 'bug' WHERE id = ?").run(story); // under an epic, above a task
		} finally {
			for (const tr of triggers) t.db.exec(tr.sql);
		}
		t.db.prepare("UPDATE tasks SET root_id = ? WHERE id = ?").run(other, task); // not its top
		const r = run();
		expect(codes(r).filter((c) => c.includes("task-rank"))).toEqual(["violation:task-rank:2"]);
		const found = check(r, "task-rank")?.findings.map((f) => [f.ref, f.facts.problem]);
		expect(found).toEqual(
			expect.arrayContaining([
				[`t:${task}`, "rank"], // a task under a bug
				[`t:${task}`, "root"],
			]),
		);
	});

	it("--project details one project and counts the rest; --counts details none", () => {
		agent("ana", { project: "p-a" });
		agent("beto", { project: "p-b" });
		msg({ to_id: "ana", state: "running", attempts: 1 });
		msg({ to_id: "beto", state: "running", attempts: 1 });
		const one = check(run({ project: "p-a" }), "running-malformed");
		expect(one).toMatchObject({ count: 2, undetailed: 1 });
		expect(one?.findings.map((f) => f.facts.agent)).toEqual(["ana"]);
		expect(check(run({ counts: true }), "running-malformed")).toMatchObject({
			count: 2,
			undetailed: 2,
			findings: [],
		});
	});

	it("opens the file read-only, refuses a missing file or a non-ACP database, and parses its arguments", () => {
		const ro = openReadOnly(t.file);
		try {
			expect(() => ro.prepare("DELETE FROM users").run()).toThrow(/readonly/i);
		} finally {
			ro.close();
		}
		expect(() => openReadOnly(`${t.file}.nope`)).toThrow(RefusedError);
		const notAcp = { prepare: () => ({ all: () => [{ name: "users" }] }) };
		expect(() => checkInvariants(notAcp as never)).toThrow(/not an ACP database/);
		expect(parseArgs(["db.sqlite", "--snapshot", "--project", "p-a", "--now", NOW])).toEqual({
			file: "db.sqlite",
			snapshot: true,
			json: false,
			counts: false,
			project: "p-a",
			now: NOW,
		});
		for (const bad of [[], ["a", "b"], ["--bogus", "a"], ["a", "--project"], ["a", "--now", "x"]])
			expect(() => parseArgs(bad)).toThrow(RefusedError);
	});
});
