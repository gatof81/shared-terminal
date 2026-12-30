#!/usr/bin/env node
// #1711 lab only: a transparent ACP proxy in front of the real claude-agent-acp, so a
// compaction can be forced on a runner's session while it idles. Everything passes
// through unchanged; when `<ctl>/<sessionId>.compact` appears and no prompt of the
// runner is in flight, it sends that session a `/compact` prompt of its own (the
// adapter's slash command), forwards the session/update notifications it causes to
// the runner (what the adapter's own idle compaction looks like to it), swallows the
// answer and writes it to `<ctl>/<sessionId>.done`.
//   proxy.mjs <adapter dist/index.js> <ctl dir>
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [, , REAL, CTL] = process.argv;
mkdirSync(CTL, { recursive: true });
const log = (s) => appendFileSync(`${CTL}/proxy.log`, `${new Date().toISOString()} ${process.pid} ${s}\n`);
const child = spawn(process.execPath, [REAL], { stdio: ["pipe", "pipe", "inherit"] });
child.on("exit", (code, sig) => {
	log(`adapter exit ${code} ${sig}`);
	process.exit(code ?? 1);
});
process.stdin.on("end", () => child.stdin.end());
const asked = new Map(); // runner request id → {method, sessionId}
const known = new Set();
const inFlight = new Set();
let ours = null; // {id, sid}
let n = 0;
createInterface({ input: process.stdin }).on("line", (line) => {
	try {
		const m = JSON.parse(line);
		if (m.method && m.id !== undefined) {
			asked.set(m.id, { method: m.method, sid: m.params?.sessionId });
			if (m.method === "session/resume" && m.params?.sessionId) known.add(m.params.sessionId);
			// What the system prompt carries of the project instructions (lab evidence: it is in no transcript).
			if (m.method === "session/new" || m.method === "session/resume") {
				const sp = String(m.params?.systemPrompt?.content?.[0]?.text ?? "");
				const section = /\[st-proyecto\][^\n]*\n([\s\S]*?)\n\[fin de las instrucciones del proyecto\]/.exec(sp)?.[1] ?? null;
				appendFileSync(`${CTL}/system-prompts.ndjson`, `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, method: m.method, sessionId: m.params?.sessionId ?? null, cwd: m.params?.cwd, length: sp.length, manager: sp.includes("el asistente personal de la persona"), section })}\n`);
			}
			if (m.method === "session/prompt") inFlight.add(m.id);
		}
	} catch {}
	child.stdin.write(`${line}\n`);
});
createInterface({ input: child.stdout }).on("line", (line) => {
	try {
		const m = JSON.parse(line);
		if (ours && m.id === ours.id && !m.method) {
			writeFileSync(`${CTL}/${ours.sid}.done`, JSON.stringify({ at: new Date().toISOString(), result: m.result ?? null, error: m.error ?? null }));
			log(`compact ${ours.sid} answered ${JSON.stringify(m.result ?? m.error).slice(0, 200)}`);
			ours = null;
			return;
		}
		if (m.id !== undefined && !m.method && asked.has(m.id)) {
			const a = asked.get(m.id);
			asked.delete(m.id);
			inFlight.delete(m.id);
			if (a.method === "session/new" && m.result?.sessionId) known.add(m.result.sessionId);
			if (a.method === "session/close" && a.sid) known.delete(a.sid);
		}
		if (ours && m.method === "session/update") log(`compact ${ours.sid} update ${JSON.stringify(m.params?.update ?? {}).slice(0, 300)}`);
	} catch {}
	process.stdout.write(`${line}\n`);
});
setInterval(() => {
	if (ours || inFlight.size) return;
	for (const f of readdirSync(CTL)) {
		const sid = f.endsWith(".compact") ? f.slice(0, -8) : null;
		if (!sid || !known.has(sid)) continue;
		rmSync(`${CTL}/${f}`);
		ours = { id: `lab-compact-${++n}`, sid };
		log(`compact ${sid}: sending /compact`);
		child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ours.id, method: "session/prompt", params: { sessionId: sid, prompt: [{ type: "text", text: "/compact" }] } })}\n`);
		return;
	}
}, 500);
if (!existsSync(REAL)) log(`no adapter at ${REAL}`);
