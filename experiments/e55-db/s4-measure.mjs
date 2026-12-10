#!/usr/bin/env node
// S4 (#272, Etapa 5.5) — read-only measurement of a CLOSED copy of db.sqlite.
//
//   node --disable-warning=ExperimentalWarning experiments/e55-db/s4-measure.mjs <db.sqlite>
//
// Opens the file `mode=ro&immutable=1` (refuses one with a `-wal` beside it,
// which immutable would silently skip). Prints ONE JSON object of numbers:
// no body, result, title, name, id, ref or any other text of the database
// leaves this script — only counts, sums and byte sizes, plus table names
// (schema, not data). Nothing is written.

import { existsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file || !existsSync(file)) {
	console.error("usage: s4-measure.mjs <db.sqlite>  (a closed copy)");
	process.exit(2);
}
if (existsSync(`${file}-wal`)) {
	console.error(
		`${file}-wal exists: checkpoint or copy a closed database first`,
	);
	process.exit(2);
}
const db = new DatabaseSync(`file:${file}?mode=ro&immutable=1`, {
	readOnly: true,
});
const one = (sql) =>
	Number(Object.values(db.prepare(sql).all()[0] ?? { n: null })[0]);
const rows = (sql) =>
	db
		.prepare(sql)
		.all()
		.map((r) => ({ ...r }));
const out = {};

// ── File ────────────────────────────────────────────────────────────────────
out.file = {
	bytes: statSync(file).size,
	schemaVersion: one("SELECT MAX(version) FROM schema_migrations"),
	pageSize: one("PRAGMA page_size"),
	pageCount: one("PRAGMA page_count"),
	freelistCount: one("PRAGMA freelist_count"),
	quickCheck:
		rows("PRAGMA quick_check")
			.map((r) => Object.values(r)[0])
			.slice(0, 1)[0] === "ok"
			? "ok"
			: "NOT ok",
	foreignKeyViolations: rows("PRAGMA foreign_key_check").reduce((m, r) => {
		m[`${r.table}->${r.parent}`] = (m[`${r.table}->${r.parent}`] ?? 0) + 1;
		return m;
	}, {}),
};

// ── Size and rows per table (dbstat: table + its indexes) ───────────────────
const tables = rows(
	"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
).map((r) => r.name);
const bytesOf = new Map(
	rows(
		`SELECT COALESCE(s.tbl_name, d.name) AS t, SUM(d.pgsize) AS b
		 FROM dbstat d LEFT JOIN sqlite_schema s ON s.name = d.name GROUP BY t`,
	).map((r) => [r.t, r.b]),
);
out.tables = Object.fromEntries(
	tables.map((t) => [
		t,
		{ rows: one(`SELECT COUNT(*) FROM "${t}"`), bytes: bytesOf.get(t) ?? 0 },
	]),
);

// ── Growth: rows per day, last 30 days, and the oldest row's age ────────────
const GROWTH = {
	agent_messages: "created_at",
	task_events: "created_at",
	external_waits: "created_at",
	external_wait_events: "created_at",
	session_observe_log: "started_at",
	agent_questions: "created_at",
	shared_files: "created_at",
	push_subscriptions: "created_at",
	tasks: "created_at",
	conversations: "created_at",
};
// A text timestamp: through one() it became Number(…) = NaN, and every
// growth field came out null (E55-D1).
const newest =
	rows("SELECT MAX(created_at) AS m FROM agent_messages")[0]?.m ?? null;
out.growth = { asOf: newest };
for (const [t, col] of Object.entries(GROWTH)) {
	if (!tables.includes(t)) continue;
	const r = rows(
		`SELECT COUNT(*) AS total,
			SUM(julianday(${col}) >= julianday(?) - 7) AS last7d,
			SUM(julianday(${col}) >= julianday(?) - 30) AS last30d,
			ROUND(julianday(?) - julianday(MIN(${col})), 1) AS spanDays
		 FROM "${t}"`.replaceAll("?", `'${newest}'`),
	)[0];
	out.growth[t] = r;
}
out.growth.task_events_byKind = Object.fromEntries(
	rows(
		"SELECT kind, COUNT(*) AS n FROM task_events GROUP BY kind ORDER BY n DESC",
	).map((r) => [r.kind, r.n]),
);
out.growth.external_wait_events_byKind = Object.fromEntries(
	rows(
		"SELECT kind, COUNT(*) AS n FROM external_wait_events GROUP BY kind ORDER BY n DESC",
	).map((r) => [r.kind, r.n]),
);
out.growth.external_waits_byState = Object.fromEntries(
	rows("SELECT state, COUNT(*) AS n FROM external_waits GROUP BY state").map(
		(r) => [r.state, r.n],
	),
);
out.growth.observeLogOpen = one(
	"SELECT COUNT(*) FROM session_observe_log WHERE ended_at IS NULL",
);
out.growth.observeLogSessionsGone = one(
	"SELECT COUNT(*) FROM session_observe_log o WHERE NOT EXISTS (SELECT 1 FROM sessions s WHERE s.session_id = o.session_id)",
);
out.growth.sessionsByStatus = Object.fromEntries(
	rows("SELECT status, COUNT(*) AS n FROM sessions GROUP BY status").map(
		(r) => [r.status, r.n],
	),
);
// FTS: the index's shadow tables against its content.
out.growth.ftsBytes = rows(
	"SELECT SUM(pgsize) AS b FROM dbstat WHERE name LIKE 'agent_messages_fts%'",
)[0].b;
out.growth.messageBytes = {
	body: one("SELECT SUM(length(body)) FROM agent_messages"),
	result: one("SELECT SUM(length(result_text)) FROM agent_messages"),
	usageJson: one("SELECT SUM(length(usage_json)) FROM agent_messages"),
	replies: one("SELECT COUNT(*) FROM agent_messages WHERE kind = 'reply'"),
	replyBodyBytes: one(
		"SELECT SUM(length(body)) FROM agent_messages WHERE kind = 'reply'",
	),
};
out.growth.messageIdGaps = one("SELECT MAX(id) - COUNT(*) FROM agent_messages");

// ── References without FK: rows whose referent is missing ───────────────────
const AGENT = (col, alias = "m") =>
	`NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = ${alias}.owner_user_id AND a.name = ${alias}.${col})`;
const ORPHANS = {
	messages_to_unknown_agent: `SELECT COUNT(*) FROM agent_messages m WHERE ${AGENT("to_id")}`,
	messages_to_unknown_agent_pendingOrRunning: `SELECT COUNT(*) FROM agent_messages m WHERE ${AGENT("to_id")} AND state IN ('pending','running')`,
	messages_from_unknown_agent: `SELECT COUNT(*) FROM agent_messages m WHERE from_id NOT IN ('owner','system') AND ${AGENT("from_id")}`,
	messages_task_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = m.task_id)",
	messages_conversation_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = m.conversation_id)",
	messages_project_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.project_id = m.project_id)",
	messages_reply_to_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE reply_to IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.id = m.reply_to)",
	messages_root_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE root_id IS NOT NULL AND root_id <> id AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.id = m.root_id)",
	messages_recovery_of_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE recovery_of IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages x WHERE x.id = m.recovery_of)",
	messages_wait_missing:
		"SELECT COUNT(*) FROM agent_messages m WHERE wait_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM external_waits w WHERE w.id = m.wait_id)",
	questions_message_missing:
		"SELECT COUNT(*) FROM agent_questions q WHERE message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.id = q.message_id)",
	questions_agent_missing: `SELECT COUNT(*) FROM agent_questions q WHERE ${AGENT("agent", "q")}`,
	questions_open_agent_missing: `SELECT COUNT(*) FROM agent_questions q WHERE state IN ('open','answered') AND ${AGENT("agent", "q")}`,
	task_events_task_missing:
		"SELECT COUNT(*) FROM task_events e WHERE NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = e.task_id)",
	task_links_dep_missing:
		"SELECT COUNT(*) FROM task_links l WHERE kind IN ('dep','relates','duplicates') AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = CAST(l.ref AS INTEGER) AND t.owner_user_id = l.owner_user_id)",
	task_links_work_missing:
		"SELECT COUNT(*) FROM task_links l WHERE kind = 'work' AND NOT EXISTS (SELECT 1 FROM agent_works w WHERE w.id = l.ref AND w.owner_user_id = l.owner_user_id)",
	tasks_assignee_missing:
		"SELECT COUNT(*) FROM tasks t WHERE assignee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = t.owner_user_id AND a.name = t.assignee)",
	tasks_open_assignee_missing:
		"SELECT COUNT(*) FROM tasks t WHERE status <> 'done' AND assignee IS NOT NULL AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = t.owner_user_id AND a.name = t.assignee)",
	tasks_coordinator_missing_open_root:
		"SELECT COUNT(*) FROM tasks t WHERE parent_id IS NULL AND status <> 'done' AND coordinator IS NOT NULL AND coordinator <> 'owner' AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.owner_user_id = t.owner_user_id AND a.name = t.coordinator)",
	waits_task_missing:
		"SELECT COUNT(*) FROM external_waits w WHERE task_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.id = w.task_id)",
	waits_message_missing:
		"SELECT COUNT(*) FROM external_waits w WHERE message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.id = w.message_id)",
	waits_open_agent_missing:
		"SELECT COUNT(*) FROM external_waits w WHERE state = 'open' AND agent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.agent_id = w.agent_id)",
	waits_delivered_message_missing:
		"SELECT COUNT(*) FROM external_waits w WHERE delivered_message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.id = w.delivered_message_id)",
	wait_events_wait_missing:
		"SELECT COUNT(*) FROM external_wait_events e WHERE NOT EXISTS (SELECT 1 FROM external_waits w WHERE w.id = e.wait_id)",
	shared_message_missing:
		"SELECT COUNT(*) FROM shared_files f WHERE message_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.id = f.message_id)",
	shared_conversation_missing:
		"SELECT COUNT(*) FROM shared_files f WHERE conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = f.conversation_id)",
	attachments_shared_missing:
		"SELECT COUNT(*) FROM message_attachments x WHERE NOT EXISTS (SELECT 1 FROM shared_files f WHERE f.id = x.shared_id)",
	attachments_no_message:
		"SELECT COUNT(*) FROM message_attachments x WHERE NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.owner_user_id = x.owner_user_id AND m.client_id = x.client_id)",
	saved_message_missing:
		"SELECT COUNT(*) FROM saved_messages s WHERE NOT EXISTS (SELECT 1 FROM agent_messages m WHERE m.id = s.message_id)",
	works_agent_missing:
		"SELECT COUNT(*) FROM agent_works w WHERE NOT EXISTS (SELECT 1 FROM acp_agents a WHERE a.agent_id = w.agent_id)",
	acp_agents_project_missing:
		"SELECT COUNT(*) FROM acp_agents a WHERE project_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.project_id = a.project_id)",
	push_user_missing:
		"SELECT COUNT(*) FROM push_subscriptions s WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = s.user_id)",
	sessions_terminated:
		"SELECT COUNT(*) FROM sessions WHERE status = 'terminated'",
};
out.orphans = {};
for (const [k, sql] of Object.entries(ORPHANS)) {
	try {
		out.orphans[k] = one(sql);
	} catch (e) {
		out.orphans[k] = `error: ${String(e.message).slice(0, 80)}`;
	}
}
// Distinct deleted agents behind the messages (a number, not their names).
out.orphans.distinct_unknown_agents = one(
	`SELECT COUNT(DISTINCT owner_user_id || '/' || to_id) FROM agent_messages m WHERE ${AGENT("to_id")}`,
);

// ── Budget counters: decomposition against the trigger's own rule ───────────
// trg_task_request_counted: kind='request' AND task_id AND (from_id NOT IN
// (owner, system) OR wait_id IS NOT NULL). gap = counter − rows still present.
const COUNTED =
	"m.kind = 'request' AND (m.from_id NOT IN ('owner','system') OR m.wait_id IS NOT NULL)";
const tc = rows(
	`SELECT t.requests_used AS counter,
		(SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = t.owner_user_id AND m.task_id = t.id AND ${COUNTED}) AS rowsNow,
		(SELECT COUNT(*) FROM agent_messages m WHERE m.owner_user_id = t.owner_user_id AND m.task_id = t.id
			AND m.kind = 'request' AND m.from_id = 'system' AND m.wait_id IS NOT NULL) AS waitRows
	 FROM tasks t`,
);
const sum = (a, f) => a.reduce((n, x) => n + f(x), 0);
out.budget = {
	tasks: tc.length,
	tasksMismatchOldRule: tc.filter((x) => x.counter !== x.rowsNow - x.waitRows)
		.length,
	tasksMismatchTriggerRule: tc.filter((x) => x.counter !== x.rowsNow).length,
	tasksOver: tc.filter((x) => x.counter > x.rowsNow).length,
	tasksUnder: tc.filter((x) => x.counter < x.rowsNow).length,
	overBy: sum(tc, (x) => Math.max(0, x.counter - x.rowsNow)),
	waitRowsInTasks: sum(tc, (x) => x.waitRows),
	rootsBudgetNeTree: one(
		`WITH RECURSIVE d(anc, id) AS (SELECT id, id FROM tasks WHERE parent_id IS NULL
			UNION ALL SELECT d.anc, c.id FROM d JOIN tasks c ON c.parent_id = d.id)
		 SELECT COUNT(*) FROM tasks r JOIN (SELECT d.anc, SUM(x.requests_used) AS s FROM d JOIN tasks x ON x.id = d.id GROUP BY d.anc) s
			ON s.anc = r.id WHERE r.budget_used <> s.s`,
	),
	tasksDeeperThan2: one(
		"SELECT COUNT(*) FROM tasks t JOIN tasks p ON p.id = t.parent_id WHERE p.parent_id IS NOT NULL",
	),
	// Topics deleted for good leave no row: archived conversations still present vs deleted ones are unknowable;
	// what is countable is messages of a task whose conversation is gone.
	taskMessagesConversationGone: one(
		"SELECT COUNT(*) FROM agent_messages m WHERE task_id IS NOT NULL AND conversation_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM conversations c WHERE c.id = m.conversation_id)",
	),
	taskEventsOfDeletedTopicsHint: one(
		"SELECT COUNT(*) FROM task_events WHERE kind LIKE '%delet%'",
	),
};

db.close();
console.log(JSON.stringify(out, null, 1));
