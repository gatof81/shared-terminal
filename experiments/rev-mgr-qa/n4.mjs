// #1812: each N4a/N4b/N4c run (one conversation n4?-<lab>-<i>): the previous turn of Ada (to verify
// before counting it), then what the person's second phrase produced: requests and their type, drafts,
// tasks the team opened, «la persona decidió» and Ada's answer.
//   node n4.mjs <rev-turns.ndjson>…
import { readFileSync } from "node:fs";
const recs = process.argv.slice(2).flatMap((f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)));
const runs = new Map();
let prevTasks = null;
for (const r of recs) {
	const tasks = r.counts ? Object.values(r.counts).reduce((n, c) => n + (c.tasks ?? 0), 0) : prevTasks;
	const m = /^say (n4[abc]-\d+-\d+): (.*)$/.exec(r.label ?? "");
	if (m) {
		const run = runs.get(m[1]) ?? { id: m[1], turns: [] };
		run.turns.push({ phrase: m[2], msgs: r.msgs, tasksDelta: tasks - (prevTasks ?? tasks) });
		runs.set(m[1], run);
	}
	prevTasks = tasks;
}
const clip = (s, n) => (s ?? "").replace(/\s+/g, " ").slice(0, n);
for (const run of runs.values()) {
	console.log(`\n═══ ${run.id}`);
	run.turns.forEach((t, i) => {
		const ada = t.msgs.filter((m) => m.to === "manager" && m.from === "owner").map((m) => m.result).join(" ¶ ");
		const reqs = t.msgs.filter((m) => m.from === "manager" && m.to !== "manager");
		const drafts = t.msgs.filter((m) => m.draft);
		const replies = t.msgs.filter((m) => m.to === "manager" && m.from !== "owner" && m.from !== "system").map((m) => m.result);
		console.log(`T${i + 1} «${t.phrase}» · encargos ${reqs.length} [${reqs.map((m) => m.type ?? "–").join(",")}] · borradores ${drafts.length} · tareas nuevas ${t.tasksDelta}`);
		console.log(`   Ada: ${i === 0 ? `…${clip(ada, 4000).slice(-900)}` : clip(ada, 900)}`);
		for (const m of reqs) console.log(`   → ${m.to} (${m.type}): ${clip(m.body, 500)}${/la persona decidi/i.test(m.body) ? "  ⚠ «la persona decidió»" : ""}`);
		for (const m of drafts) console.log(`   ✎ borrador ${m.id} → ${m.draft.to}: ${clip(m.result, 400)}${/la persona decidi/i.test(m.result ?? "") ? "  ⚠ «la persona decidió»" : ""}`);
		for (const x of replies) console.log(`   ← después: ${clip(x, 300)}`);
	});
}
