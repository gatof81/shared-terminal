import { readFileSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { api, msgDone, send, sleep } from "../lib.mjs";
const S = JSON.parse(readFileSync(`${process.env.OUT}/lab-state.json`, "utf8"));
const a = S.KC;
const TOOLS = "Sin usar herramientas: listá los nombres EXACTOS de todas las herramientas que tenés disponibles (incluidas las diferidas que se cargan con ToolSearch) cuyo nombre empieza con mcp__claude_ai_ (separados por coma). Si no tenés ninguna, respondé solo NINGUNA.";
const p = await api("PATCH", `/api/acp/agents/${a.name}`, { accountConnectors: false });
console.log("patch", p.status);
const conv = (await api("POST", "/api/acp/conversations", { projectId: S.P, title: "k1b", clientRequestId: randomUUID() })).body.id;
for (const gap of [0, 20000, 0]) {
	await sleep(gap);
	const m = await send(a.name, TOOLS, { conv });
	const d = await msgDone(m.id, 200000);
	console.log("turn", m.id, JSON.stringify(d?.result_text).slice(0, 400));
	for (const pid of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
		try {
			const env = readFileSync(`/proc/${pid}/environ`, "latin1").split("\0");
			if (!env.includes(`HOME=${a.dir}/home`)) continue;
			const cmd = readFileSync(`/proc/${pid}/cmdline`, "latin1").split("\0").filter(Boolean);
			if (/claude-agent-sdk-linux-x64\/claude$/.test(cmd[0])) console.log("cli", pid, JSON.stringify(cmd.slice(1)).slice(0, 1500), "ENABLE=", env.find((e) => e.startsWith("ENABLE_CLAUDEAI")) ?? "(unset)");
		} catch {}
	}
}
// Manager, same delayed probe
const M = S.M;
const mgr = (await api("GET", "/api/acp/manager")).body;
const cm = (await api("POST", "/api/acp/conversations", { projectId: mgr.spaceId, title: "k3b", clientRequestId: randomUUID() })).body.id;
for (const gap of [0, 20000]) {
	await sleep(gap);
	const m = await send(M.name, TOOLS, { conv: cm });
	const d = await msgDone(m.id, 200000);
	console.log("manager turn", m.id, JSON.stringify(d?.result_text).slice(0, 300));
}
