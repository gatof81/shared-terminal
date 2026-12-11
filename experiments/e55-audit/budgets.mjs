// S9 #366 — budgets without double counting, on the fake-Docker lab: agent requests in a
// task, then reparent, type change, cancel and requeue; after each step the API counters
// are compared with a recount of the rows and with `npm run acp:invariants`.
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { api, check, waitFor, sleep } from "./lablib.mjs";
const DB = process.env.DB_PATH ?? "/tmp/e55r/db/n.sqlite";
const DIST = process.env.DIST ?? "/tmp/e55r/src/backend/dist";
const db = (sql, ...a) => { const d = new DatabaseSync(DB, { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `Pres ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const A = `ba${tag}`, B = `bb${tag}`;
for (const n of [A, B]) await api("POST", "/api/sessions", { name: `acp ${n}`, acpAgent: { name: n, runtime: "st-test-agent", projectId: pid } });
for (const n of [A, B]) await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === n)?.runnerSeenAt, 90000);
const mk = async (b) => { const r = await api("POST", "/api/acp/tasks", b); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body.task ?? r.body; };
const show = async (id) => { const r = (await api("GET", `/api/acp/tasks/${id}`)).body; return r.task ?? r; };
const G1 = await mk({ projectId: pid, title: `G1 ${tag}`, type: "epic", budgetLimit: 50 });
const G2 = await mk({ projectId: pid, title: `G2 ${tag}`, type: "epic", budgetLimit: 50 });
const T = await mk({ parentId: G1.id, title: "T", type: "story", assignee: A });
const fin = (id) => waitFor(async () => { const x = (await api("GET", `/api/acp/messages/${id}`)).body; return ["done", "failed", "uncertain"].includes(x.state) ? x : null; }, 90000);
const ask = async (body) => fin((await api("POST", "/api/acp/messages", { to: A, body, clientId: randomUUID() })).body.id);
// recount: requests from agents carrying the task, under each root
const recount = (taskId) => db("SELECT COUNT(*) n FROM agent_messages WHERE task_id = ? AND kind = 'request' AND from_id NOT IN ('owner','system')", taskId)[0].n;
const state = async (label) => {
	const t = await show(T.id), g1 = await show(G1.id), g2 = await show(G2.id);
	return { label, T: t.requestsUsed, G1: g1.budget?.used, G2: g2.budget?.used, rowsT: recount(T.id) };
};
const inv = () => {
	try { execFileSync("node", ["--disable-warning=ExperimentalWarning", `${DIST}/acpInvariants.js`, DB, "--json"], { encoding: "utf8" }); return { violations: 0 }; }
	catch (e) { const out = String(e.stdout ?? ""); let j = null; try { j = JSON.parse(out); } catch {} return { violations: "exit 1", detail: (j?.checks ?? j ?? out).toString().slice(0, 300) }; }
};
const log = [];
for (let i = 0; i < 3; i++) await ask(`st: send --task ${T.id} @${B} pedido ${i}`);
await sleep(1500);
log.push(await state("3 pedidos"));
check("9.8", "3 agent requests in T: T=3, root G1=3, rows=3", log[0].T === 3 && log[0].G1 === 3 && log[0].rowsT === 3, log[0]);
// reparent T to G2: consumption moves with it
const t1 = await show(T.id);
const rp = await api("POST", `/api/acp/tasks/${T.id}/parent`, { version: t1.version, parentId: G2.id });
log.push(await state("reparent a G2"));
check("9.8", "reparent T under G2: G1 back to 0, G2=3, T unchanged", rp.status === 200 && log[1].G1 === 0 && log[1].G2 === 3 && log[1].T === 3, { rp: rp.status, ...log[1] });
// type change story → task (no children)
const t2 = await show(T.id);
const ty = await api("PATCH", `/api/acp/tasks/${T.id}`, { version: t2.version, type: "task" });
log.push(await state("tipo story→task"));
check("9.8", "type change: counters unchanged", ty.status === 200 && log[2].G2 === 3 && log[2].T === 3, { ty: ty.status, ...log[2] });
// cancel a pending request (B busy): what happens to the budget
await api("POST", "/api/acp/messages", { to: B, body: "esperá 6", clientId: randomUUID() });
await sleep(1500);
const pend = await ask(`st: send --task ${T.id} @${B} quedará pendiente`);
const sent = Number(pend.result_text.match(/mensaje #(\d+)/)?.[1]);
const cn = await api("POST", `/api/acp/messages/${sent}/cancel`, {});
await sleep(1000);
log.push(await state("cancelado"));
check("9.8", "a cancelled request: counted once (it was sent), never twice; rows = counter", cn.status === 200 && log[3].T === 4 && log[3].G2 === 4 && log[3].rowsT === 4, { cancel: cn.status, ...log[3] });
// requeue an interrupted request in the task
const ur = await ask(`st: send --task ${T.id} @${B} adaptador muere`);
const uid = Number(ur.result_text.match(/mensaje #(\d+)/)?.[1]);
await fin(uid);
const before = await state("interrumpido");
const rq = await api("POST", `/api/acp/messages/${uid}/requeue`, {});
await fin(uid);
await sleep(1500);
const after = await state("reencolado");
check("9.8", "requeue of an interrupted request: no second charge (same row)", rq.status === 200 && after.T === before.T && after.G2 === before.G2 && after.rowsT === before.rowsT, { before, after, requeue: rq.status });
const iv = inv();
check("9.8", "acp:invariants over the lab database: no violation", iv.violations === 0, iv);
console.log(JSON.stringify(log.concat([before, after])));
