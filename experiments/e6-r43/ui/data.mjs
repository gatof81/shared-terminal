import { S, api } from "./lib.mjs";
import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync("/tmp/e6q/db/n.sqlite", { readOnly: true });
const msg = d.prepare("SELECT id FROM agent_messages WHERE project_id = ? AND from_id = 'owner' AND conversation_id = ? ORDER BY id LIMIT 1").all(S.PA, S.C.c1)[0].id;
const sys = d.prepare("SELECT id FROM agent_messages WHERE project_id = ? AND from_id = 'system' AND wait_id IS NOT NULL ORDER BY id LIMIT 1").all(S.PA)[0]?.id;
d.close();
const out = {};
for (const [k, body] of Object.entries({
	pr: { projectId: S.PA, distinct: true, title: "UI fuente PR doce", text: "del PR", category: "fact", source: { kind: "pr", ref: "12" } },
	file: { projectId: S.PA, distinct: true, title: "UI fuente archivo con espacio", text: "del archivo", category: "fact", source: { kind: "file", ref: "docs/A b.md" } },
	msg: { projectId: S.PA, distinct: true, title: "UI fuente mensaje de la persona", text: "de un mensaje", category: "fact", source: { kind: "message", ref: String(msg) } },
	sys: { projectId: S.PA, distinct: true, title: "UI fuente resultado de GitHub", text: "de GitHub", category: "fact", source: { kind: "message", ref: String(sys) } },
	url: { projectId: S.PA, distinct: true, title: "UI fuente URL externa", text: "de la web", category: "fact", source: { kind: "url", ref: "https://example.com/a/b" } },
})) { const r = await api("POST", "/api/acp/knowledge", body); out[k] = [r.status, r.body?.id, r.body?.external]; }
console.log(JSON.stringify(out));
for (const id of Object.values(out).map((x) => x[1]).concat([14, 15])) { const r = await api("GET", `/api/acp/knowledge/${id}`); console.log(id, JSON.stringify({ source: r.body?.source, sup: r.body?.supersededBy, ext: r.body?.external })); }
