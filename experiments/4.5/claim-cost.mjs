#!/usr/bin/env node
// Cost of one claim by the agent's history (#841): the backend's own AcpAgents.claim on a throwaway database.
//   node --disable-warning=ExperimentalWarning claim-cost.mjs <backend dir, built> [messages=10000]
// One agent, 4 slots, 20 conversations, bodies of 3 kB. Threshold (README): p99 < 5 ms at 10,000 messages.
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = resolve(process.argv[2] ?? "../../backend");
const N = Number(process.argv[3] ?? 10_000);
const dir = mkdtempSync(join(tmpdir(), "claim-"));
process.env.DB_PATH = join(dir, "db.sqlite");
process.env.SECRETS_ENCRYPTION_KEY ??= Buffer.alloc(32, 1).toString("base64");
process.env.LOG_LEVEL ??= "silent";
const require = createRequire(import.meta.url);
const db = require(join(root, "dist/db.js"));
const { AcpAgents } = require(join(root, "dist/acp/agents.js"));
await db.initDb();
await db.closeDb?.();

const iso = (i) => new Date(1.79e12 + i * 1000).toISOString();
const d = new DatabaseSync(process.env.DB_PATH);
d.exec("PRAGMA foreign_keys=OFF; BEGIN");
d.exec("INSERT INTO acp_agents (agent_id, session_id, owner_user_id, name, runtime, max_concurrency) VALUES ('id', 's', 'u', 'a', 'r', 4)");
if (d.prepare("SELECT 1 FROM pragma_table_info('acp_agents') WHERE name = 'parallel_conversations'").get()) d.exec("UPDATE acp_agents SET parallel_conversations = 1");
const ins = d.prepare("INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, attempts, created_at, started_at, finished_at, slot, conversation_id) VALUES ('u', 'owner', 'a', 'request', ?, ?, ?, ?, ?, ?, ?, ?)");
const body = "x".repeat(3000);
for (let i = 0; i < N; i++) ins.run(body, "done", 1, iso(i), iso(i), iso(i), 1 + (i % 4), `c${i % 20}`);
// The four slots' last keys: c(N-4)…c(N-1); slot 2 asks, so any other slot's key is out of its reach.
const keyOfSlot = (s) => `c${[1, 2, 3, 4].map((k) => N - k).find((i) => 1 + (i % 4) === s) % 20}`;
d.exec("COMMIT");
d.close();

const agent = { agent_id: "id", session_id: "s", owner_user_id: "u", name: "a", max_concurrency: 4, parallel_conversations: 1 };
const pend = (n, key) => db.dbBatch(Array.from({ length: n }, () => `INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, body, state, conversation_id) VALUES ('u', 'owner', 'a', 'request', 'x', 'pending', '${key}')`));
const clear = () => db.dbQuery("DELETE FROM agent_messages WHERE state = 'pending' OR id > ?", [N]);
await db.openDb?.();
const acp = new AcpAgents({ maxRunning: 6 }, {});
const measure = async (name, want, after) => {
	const t = [];
	for (let i = 0; i < 300; i++) {
		const s = performance.now();
		const r = await acp.claim(agent, 2);
		t.push(performance.now() - s);
		if (Boolean(r) !== want) throw new Error(`${name}: ${r ? `claimed #${r.id}` : "nothing claimed"}`);
		if (after) await after(r);
	}
	t.splice(0, 20); // warm-up
	t.sort((a, b) => a - b);
	const p99 = t[Math.ceil(0.99 * t.length) - 1];
	console.log(`${p99 < 5 ? "PASS" : "FAIL"} ${N} mensajes, ${name}: p50 ${t[t.length >> 1].toFixed(2)} ms, p99 ${p99.toFixed(2)} ms, máx ${t.at(-1).toFixed(2)} ms`);
};
try {
	await measure("sin pendientes", false);
	await pend(1, keyOfSlot(3));
	await measure("1 pendiente atado a otro slot", false);
	await pend(49, keyOfSlot(3));
	await measure("50 pendientes atados a otro slot", false);
	await clear();
	await pend(1, keyOfSlot(2));
	await measure("reclamado", true, (r) => db.dbQuery("UPDATE agent_messages SET state = 'pending', slot = NULL, started_at = NULL WHERE id = ?", [r.id]));
} finally {
	rmSync(dir, { recursive: true, force: true });
}
process.exit(0);
