// Lab seed for the frontend profile (S5 #273): topics + tasks by the API, messages by SQL.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
const B = "http://127.0.0.1:20410/api";
const cookie = readFileSync("/tmp/e55perf-lab/cj", "utf8").split("\n").filter((l) => l.includes("st_token")).map((l) => l.split("\t").slice(5, 7).join("="))[0];
const H = { cookie, origin: "http://localhost:20420", "content-type": "application/json" };
const call = async (m, p, b) => { const r = await fetch(B + p, { method: m, headers: H, body: b && JSON.stringify(b) }); const t = await r.text(); if (r.status >= 300) throw new Error(`${m} ${p} ${r.status} ${t}`); return t ? JSON.parse(t) : null; };
const P = process.argv[2];
const uuid = () => crypto.randomUUID();
const topics = [];
for (const t of ["Etapa 5", "Etapa 4", "Bugs", "UX", "Infra", "Ideas"]) topics.push((await call("POST", "/acp/conversations", { projectId: P, title: t, clientRequestId: uuid() })).id);
const agents = ["architect", "developer", "qa", "designer"];
let n = 0;
for (let e = 0; e < 3; e++) {
	const epic = await call("POST", "/acp/tasks", { projectId: P, type: "epic", title: `Épica ${e + 1} — consolidación y validación de la etapa`, coordinator: "architect" });
	for (let s = 0; s < 5; s++) {
		const story = await call("POST", "/acp/tasks", { type: "story", parentId: epic.id, title: `Historia ${e + 1}.${s + 1} · rendimiento, procesos y disco`, assignee: agents[s % 4], reviewer: "qa" });
		for (let k = 0; k < 20; k++) {
			const task = await call("POST", "/acp/tasks", { type: "task", parentId: story.id, title: `Tarea ${++n}: revisar el comportamiento de la vista con datos reales y dejar evidencia`, assignee: agents[k % 4], reviewer: agents[(k + 1) % 4], description: "Descripción larga ".repeat(20) });
			if (k % 3 === 0) await call("POST", "/acp/tasks", { type: "bug", parentId: task.id, title: `Bug de la tarea ${n}: el estado no coincide`, assignee: agents[(k + 2) % 4] });
		}
	}
}
const db = new DatabaseSync("/tmp/e55perf-lab/db/n.sqlite");
db.exec("PRAGMA busy_timeout=5000");
const owner = db.prepare("SELECT id FROM users LIMIT 1").get().id;
// Statuses: leaves (bugs) half done, tasks spread over doing/review.
db.exec("UPDATE tasks SET status = 'doing' WHERE type = 'task' AND id % 3 = 1");
db.exec("UPDATE tasks SET status = 'review' WHERE type = 'task' AND id % 3 = 2");
db.exec("UPDATE tasks SET status = 'done', resolution = 'done', done_at = datetime('now') WHERE type = 'bug' AND id % 2 = 0");
const ins = db.prepare(`INSERT INTO agent_messages (owner_user_id, from_id, to_id, kind, reply_to, body, state, attempts, created_at, started_at, finished_at, result_text, project_id, conversation_id, client_id, task_id)
 VALUES (?, ?, ?, ?, ?, ?, 'done', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?), strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?), ?, ?, ?, ?, ?)`);
const tasks = db.prepare("SELECT id FROM tasks WHERE type = 'task'").all().map((r) => r.id);
const para = "Este es un párrafo de una respuesta realista con `código`, **negritas**, una lista:\n\n- uno\n- dos\n- tres\n\nY una tabla:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n";
db.exec("BEGIN");
const TOTAL = Number(process.argv[3] ?? 3000);
for (let i = 0; i < TOTAL; i++) {
	const conv = i % 10 < 7 ? topics[0] : topics[1 + (i % 5)];
	const ago = `-${Math.round(((TOTAL - i) * 600) / 60)} minutes`;
	const to = agents[i % 4];
	ins.run(owner, "owner", to, "request", null, `Mensaje ${i}: ${"pedido con detalle ".repeat(8)}`, ago, ago, ago, `${para.repeat(1 + (i % 3))}`, P, conv, `c-${i}`, i % 5 === 0 ? tasks[i % tasks.length] : null);
	if (i % 4 === 0) {
		ins.run(owner, to, agents[(i + 1) % 4], "request", null, `Consulta de @${to}: ${"detalle ".repeat(10)}`, ago, ago, ago, para, P, conv, null, null);
	}
}
db.exec("COMMIT");
console.log(JSON.stringify({ topics, tasks: db.prepare("SELECT COUNT(*) n FROM tasks").get().n, messages: db.prepare("SELECT COUNT(*) n FROM agent_messages").get().n }));
