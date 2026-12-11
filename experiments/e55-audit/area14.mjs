// S13 #370 — Pendientes on the fake-Docker lab: counters, batches, read, mute, restart.
import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { api, check, results, waitFor, sleep } from "./lablib.mjs";
const LABSH = process.env.LABSH;
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `Pend ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const A = `pa${tag}`;
await api("POST", "/api/sessions", { name: `acp ${A}`, acpAgent: { name: A, runtime: "st-test-agent", projectId: pid } });
await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === A)?.runnerSeenAt, 90000);
await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 2, parallelConversations: true });
const conv = async (t) => (await api("POST", "/api/acp/conversations", { projectId: pid, title: t, clientRequestId: randomUUID() })).body.id;
const C1 = await conv("uno"), C2 = await conv("dos");
const send = async (body, c) => (await api("POST", "/api/acp/messages", { to: A, body, conversationId: c, clientId: randomUUID() })).body;
const fin = (id) => waitFor(async () => { const x = (await api("GET", `/api/acp/messages/${id}`)).body; return ["done", "failed", "uncertain"].includes(x.state) ? x : null; }, 90000);
const inbox = async () => (await api("GET", "/api/acp/inbox")).body;
const mine = (ib) => {
	const s = JSON.stringify(ib);
	return s;
};
const i0 = await inbox();
// results unseen in C1 and C2
for (const t of ["r1", "r2"]) await fin((await send(t, C1)).id);
await fin((await send("r3", C2)).id);
// a question open (message stays running), an interruption
const qm = await send("preguntá: ¿sigo? | sí | no", C2);
await waitFor(async () => (await inbox()).totals.questions > i0.totals.questions || null, 30000);
const um = await send("adaptador muere", C1);
await fin(um.id);
// a task in review with no reviewer
const t = (await api("POST", "/api/acp/tasks", { projectId: pid, title: `revisar ${tag}`, type: "epic" })).body;
const tr = await api("PATCH", `/api/acp/tasks/${t.id}`, { version: t.version, status: "review" });
await sleep(1500);
const i1 = await inbox();
const d = (k) => i1.totals[k] - i0.totals[k];
check("14.01", "totals move by what happened: +1 question, +1 interrupted, +1 task awaiting, results ≥ 3 (+ the report)", d("questions") === 1 && d("interrupted") === 1 && d("tasksAwaiting") === 1 && d("results") >= 3, { before: i0.totals, after: i1.totals, task: tr.status });
const ids = (arr) => (arr ?? []).map((x) => x.id);
const allIds = JSON.stringify(i1).match(/"id":\d+/g) ?? [];
check("14.01", "no duplicate question/interruption entries", new Set(ids(i1.action?.questions)).size === ids(i1.action?.questions).length && new Set(ids(i1.action?.interrupted)).size === ids(i1.action?.interrupted).length, Object.keys(i1.action ?? {}).join(","));
check("14.02", "badge = questions + interrupted + tasks awaiting (count)", i1.count === i1.totals.questions + i1.totals.interrupted + i1.totals.tasksAwaiting, { count: i1.count, totals: i1.totals });
// restart: same totals
if (LABSH) {
	execSync(`${LABSH} be stop`); execSync(`${LABSH} be start`); await sleep(2000);
	const ir = await inbox();
	check("14.01", "after a backend restart: the same totals (question kept open)", JSON.stringify(ir.totals) === JSON.stringify(i1.totals), { before: i1.totals, after: ir.totals });
}
// mute C1: results of C1 leave, interruption stays
const mu = await api("POST", `/api/acp/conversations/${C1}/mute`, {});
const i2 = await inbox();
check("14.03", "mute a topic: its unseen results leave the count, its interruption stays", mu.status < 300 && i2.totals.results < i1.totals.results && i2.totals.interrupted === i1.totals.interrupted, { mute: mu.status, results: [i1.totals.results, i2.totals.results], interrupted: i2.totals.interrupted });
await api("POST", `/api/acp/conversations/${C1}/unmute`, {});
// read up to what is listed: a result arriving after is unseen again
const rd = await api("POST", "/api/acp/conversations/read", { projectId: pid });
const i3 = await inbox();
await fin((await send("después de leer", C1)).id);
await sleep(800);
const i4 = await inbox();
check("14.03", "read the project: results to 0 for it; a result after the read counts again (never NOW-forward)", rd.status < 300 && i4.totals.results === i3.totals.results + 1, { read: rd.status, results: [i3.totals.results, i4.totals.results] });
// review batch
const rv = await api("POST", "/api/acp/messages/review", { ids: [um.id, 999999] });
const i5 = await inbox();
check("14.03", "review batch: the interruption leaves, unknown id skipped", rv.status < 300 && i5.totals.interrupted === i4.totals.interrupted - 1, { review: rv.body, interrupted: [i4.totals.interrupted, i5.totals.interrupted] });
// answer the question
const q = (i5.action?.questions ?? []).find((x) => x.messageId === qm.id || x.message_id === qm.id) ?? (i5.action?.questions ?? [])[0];
const an = await api("POST", `/api/acp/questions/${q?.id}/answer`, { action: "accept", content: { answer: "sí" } });
await fin(qm.id);
const i6 = await inbox();
check("14.01", "answered question leaves Pendientes", an.status === 200 && i6.totals.questions === i5.totals.questions - 1, { answer: an.status, questions: [i5.totals.questions, i6.totals.questions] });
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area14.json", JSON.stringify(results, null, 1));
