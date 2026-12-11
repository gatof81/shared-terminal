// S13 #369 — Library and media rows on the fake-Docker lab: st share for real (test agent).
import { randomUUID } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { api, check, results, waitFor, sleep } from "./lablib.mjs";
const WS = process.env.WORKSPACE_ROOT ?? "/tmp/e55r/ws";
const db = (sql, ...a) => { const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e55r/db/n.sqlite", { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `Lib ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const A = `la${tag}`;
const sa = (await api("POST", "/api/sessions", { name: `acp ${A}`, acpAgent: { name: A, runtime: "st-test-agent", projectId: pid } })).body.sessionId;
await waitFor(async () => (await api("GET", "/api/acp/agents")).body.find((a) => a.name === A)?.runnerSeenAt, 90000);
const conv = (await api("POST", "/api/acp/conversations", { projectId: pid, title: "lib", clientRequestId: randomUUID() })).body.id;
const ask = async (body) => {
	const m = (await api("POST", "/api/acp/messages", { to: A, body, conversationId: conv, clientId: randomUUID() })).body;
	return waitFor(async () => { const x = (await api("GET", `/api/acp/messages/${m.id}`)).body; return ["done", "failed", "uncertain"].includes(x.state) ? x : null; }, 60000);
};
// 13.01
const r1 = await ask("compartí informe.md: # Informe\nlínea de prueba " + tag);
const id1 = Number(r1.result_text.match(/shared:(\d+)/)?.[1]);
const row1 = db("SELECT * FROM shared_files WHERE id = ?", id1)[0];
check("13.01", "st share: reference in the answer, row with sha256, content at .shared/<sha256> before the row", !!row1 && existsSync(`${WS}/.shared/${row1.sha256}`) && row1.project_id === pid && row1.conversation_id === conv, { id: id1, row: row1 && { sha: row1.sha256?.slice(0, 12), size: row1.size, name: row1.name } , text: r1.result_text.slice(0, 160) });
const r1b = await ask("compartí programa.exe: MZ");
check("13.01", "a type outside the extension list is refused (st exits ≠ 0)", !/shared:\d+/.test(r1b.result_text) && /exit [1-9]/.test(r1b.result_text), r1b.result_text.slice(0, 200));
// 13.02
const secret = `valor-secreto-${tag}-XYZ`;
const ps = await api("POST", `/api/acp/projects/${pid}/secrets`, { name: "LAB_SECRET", value: secret });
const r2 = await ask(`compartí filtra.txt: la clave es ${secret}`);
check("13.02", "a text file holding a live project-secret value: refused contains-secret, no row", ps.status === 201 && /contains-secret/.test(r2.result_text) && db("SELECT COUNT(*) n FROM shared_files WHERE name = 'filtra.txt'")[0].n === 0, { secret: ps.status, text: r2.result_text.replace(secret, "<valor>").slice(0, 200) });
// more files for the library
const r3 = await ask("compartí datos.csv: a,b\n1,2");
const r4 = await ask("compartí notas.txt: hola");
const ids = [id1, ...[r3, r4].map((r) => Number(r.result_text.match(/shared:(\d+)/)?.[1]))];
// 13.05 filters
const lib = async (qs = "") => (await api("GET", `/api/acp/projects/${pid}/shared${qs}`)).body;
const names = (b) => JSON.stringify(b);
const fq = await lib("?q=datos"), ft = await lib("?type=text"), fa = await lib(`?author=${A}`), fc = await lib(`?topic=${conv}`);
check("13.05", "filters q / type / author / topic answer and narrow", names(fq).includes("datos.csv") && !names(fq).includes("informe.md") && names(fa).includes("notas.txt") && names(fc).includes("informe.md"), { q: names(fq).slice(0, 120), type: names(ft).slice(0, 80) });
// 13.06 space
const all = await lib();
const live = db("SELECT COALESCE(SUM(size),0) s FROM shared_files WHERE project_id = ? AND deleted_at IS NULL", pid)[0].s;
check("13.06", "usedBytes = sum of live rows", Number(all.usedBytes ?? all.space?.usedBytes) === Number(live), { api: all.usedBytes ?? all.space, db: live });
// 13.07 delete / restore
const del = await api("POST", `/api/acp/projects/${pid}/shared/delete`, { ids: [ids[1], ids[2], 999999] });
const afterDel = await lib(); const delList = await lib("?deleted=1");
const res = await api("POST", `/api/acp/projects/${pid}/shared/restore`, { ids: [ids[1]] });
const afterRes = await lib();
check("13.07", "batch delete (logical) → deleted list; restore brings it back; unknown id skipped", del.status === 200 && del.body.done?.length === 2 && del.body.skipped?.length === 1 && names(delList).includes("notas.txt") && !names(afterDel.items ?? afterDel.files ?? afterDel).includes("datos.csv") && res.status === 200 && names(afterRes).includes("datos.csv"), { del: del.body, res: res.body });
// 13.08 purge in the grace → too-recent; collect dry run
const pu = await api("POST", `/api/acp/projects/${pid}/shared/purge`, { ids: [ids[2]] });
const col = await api("GET", `/api/acp/projects/${pid}/shared/collect?dryRun=1`);
check("13.08", "purge of a deleted file younger than the grace → too-recent with retryAfter; collect dry run answers", pu.status === 200 && JSON.stringify(pu.body).includes("too-recent") && col.status === 200, { purge: pu.body, collect: col.body });
// 13.09 survives the agent
const hd = await api("DELETE", `/api/sessions/${sa}?hard=true`);
const rd = await api("GET", `/api/acp/shared/${id1}`);
check("13.09", "agent session hard-deleted: its shared file still read by the owner", hd.status < 300 && rd.status === 200 && String(rd.body).includes("línea de prueba"), { del: hd.status, read: rd.status });
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area13.json", JSON.stringify(results, null, 1));
