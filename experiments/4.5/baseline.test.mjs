// node --test experiments/4.5/baseline.test.mjs — baseline.mjs on a hand-made history whose answer is known
// (needs a built backend: the schema is its own). Times in seconds from t=0, one agent @a with 2 slots.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

const HERE = new URL(".", import.meta.url).pathname;
const BASE = Date.parse("2026-12-01T00:00:00.000Z");
const at = (s) => (s === null ? null : new Date(BASE + s * 1000).toISOString());

function report(messages, questions, flags) {
	const dir = mkdtempSync(join(tmpdir(), "e45-"));
	const file = join(dir, "db.sqlite");
	try {
		execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", "-e", "require('./dist/db.js').initDb().then(() => process.exit(0))"], { cwd: `${HERE}../../backend`, env: { ...process.env, DB_PATH: file }, stdio: "ignore", timeout: 30_000 });
		const db = new DatabaseSync(file);
		db.exec("PRAGMA journal_mode=DELETE; PRAGMA foreign_keys=OFF;");
		for (const [n, cap] of [["a", 2], ["b", 2]])
			db.prepare("INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, max_concurrency) VALUES (?, ?, 'u', ?, 'r', ?)").run(n, `s-${n}`, n, cap);
		for (const m of messages)
			db.prepare("INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, finished_at, slot, context, conversation_id) VALUES ('u', ?, ?, 'request', 'x', ?, ?, ?, ?, ?, ?, ?, ?)").run(
				m.from ?? "owner", m.to ?? "a", m.state ?? "done", m.attempts ?? 1, at(m.t[0]), at(m.t[1]), at(m.t[2]), m.slot ?? 1, m.ctx ?? null, m.conv ?? null);
		for (const q of questions ?? [])
			db.prepare("INSERT INTO agent_questions (owner_user_id, agent, message_id, request, state, created_at, answered_at) VALUES ('u', 'a', ?, '{}', 'delivered', ?, ?)").run(q.m, at(q.t[0]), at(q.t[1]));
		db.close();
		execFileSync(process.execPath, ["--disable-warning=ExperimentalWarning", `${HERE}baseline.mjs`, file, "--since", at(0), "--until", at(100), "--json", join(dir, "o.json"), ...flags], { stdio: "ignore" });
		return JSON.parse(readFileSync(join(dir, "o.json"), "utf8"));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

test("another conversation waits for the checkout; a second message of the same one is same-session", () => {
	const o = report(
		[
			{ conv: "A", t: [0, 0, 50] },
			{ conv: "B", t: [10, 50, 60] }, // 40 s: checkout
			{ conv: "B", t: [20, 60, 70] }, // 40 s: behind its own conversation
			{ conv: "A", t: [30, 70, 80] }, // 20 s same-session (A runs), then B, B ahead: 20 s checkout
		],
		[{ m: 1, t: [20, 30] }],
		["--max-running", "6"],
	);
	const a = o.agents.a;
	assert.equal(a.pendingMs.checkout, 60_000);
	assert.equal(a.pendingMs["same-session"], 60_000);
	assert.equal(a.avoidableMessages, 2);
	// Only one slot was free at any time: never more than one slot-second per second.
	assert.equal(a.recoverableSlotMs, 60_000);
	assert.equal(a.checkoutBlockerAskingMs, 10_000);
	assert.equal(a.slotUse, 0.4);
	assert.equal(a.peak, 1);
	assert.equal(a.wait.max, 40_000);
});

test("no capacity is nobody's fault: agent full, global cap (deleted agents' runs count for it)", () => {
	const o = report(
		[
			{ conv: "A", t: [0, 0, 20] },
			{ ctx: "w1", slot: 2, t: [0, 0, 20] },
			{ conv: "B", t: [10, 20, 30] }, // 10 s agent-full
			{ to: "gone", t: [40, 40, 60] },
			{ to: "b", conv: "X", t: [40, 40, 60] },
			{ to: "b", conv: "Y", t: [50, 60, 70] }, // 10 s: cap of 2 taken by @gone and @b
		],
		[],
		["--max-running", "2"],
	);
	assert.equal(o.agents.a.pendingMs["agent-full"], 10_000);
	assert.equal(o.agents.b.pendingMs["global-full"], 10_000);
	assert.equal(o.total.avoidableMs, 0);
	assert.equal(o.toDeletedAgents, 1);
	assert.equal(o.globalFullMs, 20_000 + 20_000 + 0);
});

test("a work waiting with slot 1 free is slot-kind; with nothing running it is other; retries are left out", () => {
	const o = report(
		[
			{ ctx: "w1", slot: 2, t: [0, 0, 30] },
			{ ctx: "w2", slot: 2, t: [10, 30, 40] }, // 20 s slot-kind
			{ conv: "A", t: [50, 55, 60] }, // 5 s other
			{ conv: "A", attempts: 2, t: [60, 90, 95] },
			{ from: "system", conv: "A", t: [96, 96, 97] },
		],
		[],
		["--max-running", "6"],
	);
	const a = o.agents.a;
	assert.equal(a.pendingMs["slot-kind"], 20_000);
	assert.equal(a.pendingMs.other, 5_000);
	assert.equal(a.avoidableMs, 20_000);
	assert.equal(o.retried, 1);
	// Distinct heads are never worth more than the slots that were free.
	const two = report(
		[{ conv: "A", t: [0, 0, 10] }, { conv: "B", t: [0, 10, 20] }, { conv: "C", t: [0, 20, 30] }],
		[],
		["--max-running", "6"],
	).agents.a;
	assert.equal(two.pendingMs.checkout, 30_000);
	assert.equal(two.recoverableSlotMs, 20_000);
});
