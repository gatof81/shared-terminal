#!/usr/bin/env node
// counts.mjs <db.sqlite> — numbers only (no text, title, name or value) about the
// state R-B + R-C's migrations (v33–v37) and the inbox rules touch. For the lab of
// the deploy of #896 (OPS-REQUEST RBC-1): run before and after migrating a COPY of
// production's last backup, and on the lab databases.
//
//   node --disable-warning=ExperimentalWarning counts.mjs /path/db.sqlite
//
// Opens the file read-only through node:sqlite (Node ≥ 22.13) and writes nothing.
// A live database in WAL mode needs its directory writable (SQLite's -shm), so
// mount a live lab's db dir without `:ro`; a backup copy (journal_mode=DELETE)
// reads from a read-only mount.
//
// Output: one `key=value` per line, sorted, so two runs diff line by line. Totals
// are over every owner. What each key counts:
//   ledger / ledger_rows          MAX(version) and rows of schema_migrations
//   projects_live / _archived
//   topics_total / topics_live    conversations / with archived_at NULL
//   topics_live_in_archived_projects   live topics whose project is archived
//                                 (v36 as approved: the trigger alone, so a
//                                 migration leaves this number AS IT WAS)
//   topics_live_muted             (0 before v33: no column)
//   results_unseen_old_rule       e54587e's /inbox: every live topic
//   results_unseen_inbox_rule     this build's /inbox: live topic, not muted,
//                                 of a live project (LIVE_PROJECT)
//   results_unseen_live_projects  the old rule restricted to live projects —
//                                 before migrating, it is what the new rule
//                                 must give after
//   questions_open, runs_uncertain_unreviewed (the inbox's other two lists)
//   messages_total / _pending / _running
//   has_* (1/0)                   the objects v33–v37 add
//   project_secrets_rows, shared_files_live / _deleted, message_attachments_rows
//   quick_check                   PRAGMA quick_check: `ok` or the number of lines
import { DatabaseSync } from "node:sqlite";

const file = process.argv[2];
if (!file) {
	console.error("uso: counts.mjs <db.sqlite>");
	process.exit(2);
}
const db = new DatabaseSync(file, { readOnly: true });
const one = (sql) => Number(Object.values(db.prepare(sql).all()[0] ?? { n: 0 })[0] ?? 0);
const has = (type, name) => one(`SELECT COUNT(*) FROM sqlite_master WHERE type = '${type}' AND name = '${name}'`) > 0;
const col = (table, column) => has("table", table) && db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);

const out = {};
out.ledger = has("table", "schema_migrations") ? one("SELECT COALESCE(MAX(version), 0) FROM schema_migrations") : 0;
out.ledger_rows = has("table", "schema_migrations") ? one("SELECT COUNT(*) FROM schema_migrations") : 0;

out.has_conversations_muted_at = col("conversations", "muted_at") ? 1 : 0;
out.has_project_secrets = has("table", "project_secrets") ? 1 : 0;
out.has_trg_project_secrets_archive = has("trigger", "trg_project_secrets_archive") ? 1 : 0;
out.has_shared_files = has("table", "shared_files") ? 1 : 0;
out.has_message_attachments = has("table", "message_attachments") ? 1 : 0;
out.has_trg_conversations_project_archive = has("trigger", "trg_conversations_project_archive") ? 1 : 0;
out.has_push_subscriptions_prefs = col("push_subscriptions", "prefs") ? 1 : 0;

out.projects_live = one("SELECT COUNT(*) FROM projects WHERE archived_at IS NULL");
out.projects_archived = one("SELECT COUNT(*) FROM projects WHERE archived_at IS NOT NULL");

// The same predicates as backend/src/acp/conversations.ts (LIVE_PROJECT, UNSEEN_RESULT).
const LIVE_PROJECT = `EXISTS (SELECT 1 FROM projects p WHERE p.project_id = c.project_id
	AND p.owner_user_id = c.owner_user_id AND p.archived_at IS NULL)`;
const UNSEEN_RESULT = `m.finished_at > COALESCE(c.read_at, '') AND m.from_id = 'owner' AND m.state = 'done' AND m.result_text IS NOT NULL`;
const RESULTS = `SELECT COUNT(*) FROM conversations c CROSS JOIN agent_messages m
	WHERE c.archived_at IS NULL AND m.owner_user_id = c.owner_user_id AND m.conversation_id = c.id AND ${UNSEEN_RESULT}`;
const conv = has("table", "conversations");
const muted = out.has_conversations_muted_at === 1;
out.topics_total = conv ? one("SELECT COUNT(*) FROM conversations") : 0;
out.topics_live = conv ? one("SELECT COUNT(*) FROM conversations WHERE archived_at IS NULL") : 0;
out.topics_live_in_archived_projects = conv
	? one(`SELECT COUNT(*) FROM conversations c WHERE c.archived_at IS NULL AND NOT ${LIVE_PROJECT}`)
	: 0;
out.topics_live_muted = conv && muted ? one("SELECT COUNT(*) FROM conversations WHERE archived_at IS NULL AND muted_at IS NOT NULL") : 0;
out.results_unseen_old_rule = conv ? one(RESULTS) : 0;
out.results_unseen_live_projects = conv ? one(`${RESULTS} AND ${LIVE_PROJECT}`) : 0;
out.results_unseen_inbox_rule = conv ? one(`${RESULTS} AND ${LIVE_PROJECT}${muted ? " AND c.muted_at IS NULL" : ""}`) : 0;

out.questions_open = has("table", "agent_questions") ? one("SELECT COUNT(*) FROM agent_questions WHERE state = 'open'") : 0;
out.runs_uncertain_unreviewed = one("SELECT COUNT(*) FROM agent_messages WHERE state = 'uncertain' AND reviewed_at IS NULL");
out.messages_total = one("SELECT COUNT(*) FROM agent_messages");
out.messages_pending = one("SELECT COUNT(*) FROM agent_messages WHERE state = 'pending'");
out.messages_running = one("SELECT COUNT(*) FROM agent_messages WHERE state = 'running'");

out.project_secrets_rows = out.has_project_secrets ? one("SELECT COUNT(*) FROM project_secrets") : 0;
out.shared_files_live = out.has_shared_files ? one("SELECT COUNT(*) FROM shared_files WHERE deleted_at IS NULL") : 0;
out.shared_files_deleted = out.has_shared_files ? one("SELECT COUNT(*) FROM shared_files WHERE deleted_at IS NOT NULL") : 0;
out.message_attachments_rows = out.has_message_attachments ? one("SELECT COUNT(*) FROM message_attachments") : 0;

const qc = db.prepare("PRAGMA quick_check").all().map((r) => Object.values(r)[0]);
out.quick_check = qc.length === 1 && qc[0] === "ok" ? "ok" : `${qc.length} lines`;
db.close();

for (const k of Object.keys(out).sort()) console.log(`${k}=${out[k]}`);
