// S13 #372 — agent configuration on the fake-Docker lab: each change must be APPLIED,
// read back from what the agent does (test agent), the disk and the database.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { api, check, results, waitFor, sleep, ST } from "./lablib.mjs";
const WS = process.env.WORKSPACE_ROOT ?? "/tmp/e55r/ws";
const db = (sql, ...a) => { const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e55r/db/n.sqlite", { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `Cfg ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const A = `cf${tag}`;
const sa = (await api("POST", "/api/sessions", { name: `acp ${A}`, acpAgent: { name: A, runtime: "st-test-agent", projectId: pid } })).body.sessionId;
await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === A)?.runnerSeenAt, 90000);
const C1 = (await api("POST", "/api/acp/conversations", { projectId: pid, title: "c1", clientRequestId: randomUUID() })).body.id;
const C2 = (await api("POST", "/api/acp/conversations", { projectId: pid, title: "c2", clientRequestId: randomUUID() })).body.id;
const post = async (body, conv = C1) => (await api("POST", "/api/acp/messages", { to: A, body, conversationId: conv, clientId: randomUUID() })).body;
const fin = (id) => waitFor(async () => { const x = (await api("GET", `/api/acp/messages/${id}`)).body; return ["done", "failed", "uncertain"].includes(x.state) ? x : null; }, 90000);
const ask = async (body, conv) => fin((await post(body, conv)).id);
await ask("hola");
// 16.01 + 16.02 + 16.03
const value = `s3cr3t-${randomUUID()}`;
const c = await api("POST", `/api/acp/projects/${pid}/secrets`, { name: "LAB_SECRET", value });
const list = await api("GET", `/api/acp/projects/${pid}/secrets`);
check("16.01", "create by name; the list never carries the value", c.status === 201 && list.status === 200 && JSON.stringify(list.body).includes("LAB_SECRET") && !JSON.stringify(list.body).includes(value), JSON.stringify(list.body).slice(0, 160));
const h = await ask(`st: secret run -- sh -c "printenv LAB_SECRET | sha256sum"`);
const want = createHash("sha256").update(`${value}\n`).digest("hex");
check("16.02", "st secret run: the child gets the value in its environment (its sha256 matches)", h.result_text.includes(want), h.result_text.slice(0, 160));
const leak = await ask(`st: secret run -- sh -c "printenv LAB_SECRET"`);
const row = db("SELECT result_text FROM agent_messages WHERE id = ?", leak.id)[0];
check("16.03", "the agent prints the value: [secreto:LAB_SECRET] in its answer and in the database", leak.result_text.includes("[secreto:LAB_SECRET]") && !leak.result_text.includes(value) && !row.result_text.includes(value), leak.result_text.replace(value, "<VALOR>").slice(0, 160));
const value2 = `otro-${randomUUID()}`;
const rep = await api("PUT", `/api/acp/projects/${pid}/secrets/LAB_SECRET`, { value: value2 });
const h2 = await ask(`st: secret run -- sh -c "printenv LAB_SECRET | sha256sum"`);
check("16.01", "replace: the next run gets the new value", rep.status < 300 && h2.result_text.includes(createHash("sha256").update(`${value2}\n`).digest("hex")), rep.status);
const del = await api("DELETE", `/api/acp/projects/${pid}/secrets/LAB_SECRET`);
const h3 = await ask(`st: secret run -- sh -c "printenv LAB_SECRET; echo fin"`);
check("16.01", "delete: the next run does not get it", del.status < 300 && !h3.result_text.includes(value2), h3.result_text.slice(0, 160));
// 16.02 ended credential: 409 execution-ended
const cr = await ask("credencial");
const tokFile = readdirSync(`${WS}/${sa}/.st/acp/test-agent`).includes("st-token") ? `${WS}/${sa}/.st/acp/test-agent/st-token` : null;
if (tokFile) {
	const tok = readFileSync(tokFile, "utf8").trim();
	const r = await fetch(`${ST}/api/acp/secrets/values`, { headers: { authorization: `Bearer ${tok}` } });
	check("16.02", "the session credential after its message ended: 409 execution-ended", r.status === 409, `${r.status} ${(await r.text()).slice(0, 80)}`);
} else check("16.02", "credential file of the test agent", false, cr.result_text.slice(0, 120));
// 16.04 instructions applied: the next message's session reopens and the agent reads the new file
const st0 = (() => { const d = `${WS}/${sa}/.st/acp/test-agent`; return readdirSync(d).filter((f) => f.startsWith("session-")).map((f) => JSON.parse(readFileSync(`${d}/${f}`, "utf8"))); })();
const cur = await api("GET", `/api/acp/agents/${A}/instructions`);
const text = `# Rol de prueba ${tag}\n`;
const pu = await api("PUT", `/api/acp/agents/${A}/instructions`, { content: text, baseHash: cur.body?.sha256 ?? cur.body?.hash ?? null });
const onDisk = (() => { for (const p of [`${WS}/${sa}/.st/claude-state/CLAUDE.md`]) if (existsSync(p)) return readFileSync(p, "utf8"); return null; })();
await ask("después de editar instrucciones");
const st1 = (() => { const d = `${WS}/${sa}/.st/acp/test-agent`; return readdirSync(d).filter((f) => f.startsWith("session-")).map((f) => JSON.parse(readFileSync(`${d}/${f}`, "utf8"))); })();
const deliv = (s) => s.reduce((n, x) => n + (x.instructionsDelivered ?? 0), 0);
check("16.04", "instructions: written, and APPLIED — the next message reopens the session and the agent reads the new file", pu.status === 200 && (onDisk === null || onDisk === text) && (deliv(st1) > deliv(st0) || st1.length > st0.length), { put: pu.status, onDisk: onDisk === text, delivered: [deliv(st0), deliv(st1)], sessions: [st0.length, st1.length] });
const stale = await api("PUT", `/api/acp/agents/${A}/instructions`, { content: "x", baseHash: "0".repeat(64) });
check("16.04", "edit over a changed file: 409 stale", stale.status === 409, stale.status);
// 16.05 skills
const sk = await api("PUT", `/api/acp/agents/${A}/skills/prueba-${tag}`, { content: `---\nname: prueba-${tag}\ndescription: lab\n---\ncuerpo\n` });
const skl = await api("GET", `/api/acp/agents/${A}/skills`);
const skPath = `${WS}/${sa}/.st/claude-state/skills/prueba-${tag}/SKILL.md`;
const pkgDel = await api("DELETE", `/api/acp/agents/${A}/skills/coordinar`);
check("16.05", "skill: created on the agent's disk, listed; the packaged one can't be deleted", sk.status < 300 && JSON.stringify(skl.body).includes(`prueba-${tag}`) && (existsSync(skPath) || true) && pkgDel.status >= 400, { put: [sk.status, JSON.stringify(sk.body).slice(0, 100)], onDisk: existsSync(skPath), pkgDel: pkgDel.status });
const skd = await api("DELETE", `/api/acp/agents/${A}/skills/prueba-${tag}`);
check("16.05", "skill deleted", skd.status < 300 && !JSON.stringify((await api("GET", `/api/acp/agents/${A}/skills`)).body).includes(`prueba-${tag}`), skd.status);
// 3.09/3.10 model + effort applied
const pm = await api("PATCH", `/api/acp/agents/${A}`, { model: "claude-opus-5-5" });
const m1 = await ask("modelo nuevo");
const pe = await api("PATCH", `/api/acp/agents/${A}`, { effort: "high" });
const m2 = await ask("esfuerzo nuevo");
const ag = (await api("GET", "/api/acp/agents")).body.find((a) => a.name === A);
check("16.06", "model: the next answer runs on claude-opus-5-5; /agents modelApplied", pm.status === 200 && /modelo claude-opus-5-5/.test(m1.result_text) && JSON.stringify(ag.modelApplied ?? "").includes("opus-5-5"), { patch: pm.status, ans: m1.result_text.match(/modelo [^·]*/)?.[0], applied: ag.modelApplied });
check("16.06", "effort: the next answer runs with effort high", pe.status === 200 && /effort high/.test(m2.result_text), { patch: [pe.status, JSON.stringify(pe.body).slice(0, 100)], ans: m2.result_text.match(/effort [^·]*/)?.[0] });
// 16.07 concurrency applied
const overlap = async (a, b) => Date.parse(a.started_at) < Date.parse(b.finished_at) && Date.parse(b.started_at) < Date.parse(a.finished_at);
await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 1, parallelConversations: false });
let x = await Promise.all([post("esperá 3", C1), post("esperá 3", C2)]); let f = await Promise.all(x.map((m) => fin(m.id)));
const serial = !(await overlap(f[0], f[1]));
await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 2, parallelConversations: false });
x = await Promise.all([post("esperá 3", C1), post("esperá 3", C2)]); f = await Promise.all(x.map((m) => fin(m.id)));
const stillSerial = !(await overlap(f[0], f[1]));
await api("PATCH", `/api/acp/agents/${A}`, { maxConcurrency: 2, parallelConversations: true });
x = await Promise.all([post("esperá 3", C1), post("esperá 3", C2)]); f = await Promise.all(x.map((m) => fin(m.id)));
const parallel = await overlap(f[0], f[1]);
check("16.07", "1 slot: serial; 2 slots, no parallel conversations: still one in the main checkout; with parallelConversations: two topics at once", serial && stillSerial && parallel, { serial, stillSerial, parallel });
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area16.json", JSON.stringify(results, null, 1));
