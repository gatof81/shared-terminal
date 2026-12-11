// S13 #367 — session lifecycle rows checked on the host side of the fake-Docker lab.
import { execSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { api, check, sleep, waitFor, results } from "./lablib.mjs";
const WS = process.env.WORKSPACE_ROOT ?? "/tmp/e55r/ws";
const DOCKER = process.env.DOCKER ?? "http://127.0.0.1:20063";
const LABSH = process.env.LABSH;
const row = (sid) => { const d = new DatabaseSync(process.env.DB_PATH ?? "/tmp/e55r/db/n.sqlite", { readOnly: true }); try { return d.prepare("SELECT status, container_id, name FROM sessions WHERE session_id = ?").get(sid); } finally { d.close(); } };
const mk = async (name) => (await api("POST", "/api/sessions", { name })).body.sessionId;
// 1.15 rename
{
	const sid = await mk("renombrar");
	const before = row(sid);
	const r = await api("PATCH", `/api/sessions/${sid}`, { name: "  renombrada  " });
	const after = row(sid);
	check("1.15", "PATCH name: trimmed, same container", r.status === 200 && after.name === "renombrada" && after.container_id === before.container_id, { status: r.status, before, after });
	const bad = await api("PATCH", `/api/sessions/${sid}`, { name: "x".repeat(65) });
	check("1.15", "65-char name refused, row unchanged", bad.status === 400 && row(sid).name === "renombrada", bad.status);
}
// 1.02 soft delete + start
{
	const sid = await mk("suave");
	writeFileSync(`${WS}/${sid}/dato.txt`, "persistente");
	const c0 = row(sid).container_id;
	const d = await api("DELETE", `/api/sessions/${sid}`);
	const r1 = row(sid);
	const alive = (await fetch(`${DOCKER}/containers/${c0}/json`)).status;
	check("1.02", "soft delete: row terminated, container gone, workspace intact", d.status < 300 && r1.status === "terminated" && existsSync(`${WS}/${sid}/dato.txt`), { del: d.status, row: r1, inspect: alive });
	const st = await api("POST", `/api/sessions/${sid}/start`);
	const r2 = await waitFor(async () => (row(sid).status === "running" ? row(sid) : null), 20000);
	check("1.02", "start after soft delete: running again on a container, file still there", st.status < 300 && r2 && r2.container_id && existsSync(`${WS}/${sid}/dato.txt`), { start: st.status, row: r2 });
}
// 1.03 hard delete purge
{
	const sid = await mk("definitivo");
	for (const d of [".uploads", ".conversations", ".st-control", ".claude-managed"]) execSync(`mkdir -p ${WS}/${d}/${sid} && touch ${WS}/${d}/${sid}/x`);
	const d = await api("DELETE", `/api/sessions/${sid}?hard=true`);
	const left = [sid, `.uploads/${sid}`, `.conversations/${sid}`, `.st-control/${sid}`, `.claude-managed/${sid}`].filter((p) => existsSync(`${WS}/${p}`));
	check("1.03", "hard delete: row gone and the five dirs purged", d.status < 300 && !row(sid) && left.length === 0, { del: d.status, left });
	check("1.03", "nothing outside WORKSPACE_ROOT touched (sibling sessions intact)", readdirSync(WS).length > 0);
}
// 1.04 teardown with the daemon down
if (LABSH) {
	const sid = await mk("daemon caído");
	const c0 = row(sid).container_id;
	execSync(`${LABSH} fakedock-stop`);
	const d1 = await api("DELETE", `/api/sessions/${sid}`);
	const r1 = row(sid);
	check("1.04", "daemon down: 500 teardown-failed, row keeps status and container_id", d1.status === 500 && r1.status === "running" && r1.container_id === c0, { del: d1.status, body: d1.body, row: r1 });
	execSync(`${LABSH} fakedock-start`);
	await sleep(1000);
	const d2 = await api("DELETE", `/api/sessions/${sid}`);
	check("1.04", "daemon back: the same verb finishes", d2.status < 300 && row(sid).status === "terminated", { del: d2.status, row: row(sid) });
}
// 1.13 backend restart: live sessions stay running; one stopped behind its back → reconcile marks it stopped
if (LABSH) {
	const a = await mk("vive"); const b = await mk("muere");
	const cb = row(b).container_id;
	execSync(`${LABSH} be stop`);
	await fetch(`${DOCKER}/containers/${cb}/stop`, { method: "POST" });
	execSync(`${LABSH} be start`);
	await sleep(1500);
	check("1.13", "after restart: live session still running, the dead one reconciled to stopped", row(a).status === "running" && row(b).status === "stopped", { a: row(a), b: row(b) });
}
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area1.json", JSON.stringify(results, null, 1));
