// cont.cjs — continuaciones entregadas y qué hizo el agente después (API de tareas; cualquier token del proyecto).
// uso: node cont.cjs tasks-full.json --desde=ISO
//   tasks-full.json: array de `GET /api/acp/tasks/<id>` (task, events, waits) de las tareas del proyecto (README).
// Por cada continuación ENTREGADA: los eventos del destinatario en el tablero (cualquier tarea) desde que se cumplió
// hasta la siguiente continuación entregada a ese agente o 5 min, lo que llegue antes.
//   «solo estado»  : sus únicos eventos son blocked / note / link dep / status→doing (dejó dicho por qué espera);
//   «sin efecto»   : ningún evento suyo;
//   «trabajo»      : cualquier otro (review→done, assigned, PR enlazado, etc.).
// Una E3 (pedido de revisión) se cuenta como trabajo si el revisor movió la tarea o dejó un evento.
const fs = require("fs");
const [file, ...rest] = process.argv.slice(2);
const arg = (rest.find((a) => a.startsWith("--desde=")) ?? "").slice(8);
if (!file || Number.isNaN(Date.parse(arg))) { console.error("uso: node cont.cjs tasks-full.json --desde=ISO"); process.exit(2); }
const desde = new Date(arg).toISOString(); // se compara como texto contra outcomeAt
const T = JSON.parse(fs.readFileSync(file, "utf8"));
const ev = []; for (const t of T) for (const e of t.events ?? []) ev.push({ ...e, task: t.task.id });
const conts = []; const seen = new Set();
for (const t of T) for (const w of t.waits ?? []) if (w.kind === "continuation" && w.delivery === "delivered" && !seen.has(w.id) && w.outcomeAt >= desde) { seen.add(w.id); conts.push({ id: w.id, agent: w.agent, at: w.outcomeAt, task: w.taskId, event: w.result?.event, msg: w.deliveredMessageId }); }
conts.sort((a, b) => (a.at < b.at ? -1 : 1));
const STATE = new Set(["blocked", "note"]);
console.log("hora\tagente\tevento\ttarea\tmensaje\tclase\teventos");
const sum = {};
for (const [i, c] of conts.entries()) {
  const next = conts.slice(i + 1).find((x) => x.agent === c.agent)?.at;
  const end = new Date(Math.min(Date.parse(c.at) + 300_000, next ? Date.parse(next) : Infinity)).toISOString();
  const mine = ev.filter((e) => e.actor === c.agent && e.at >= c.at && e.at < end && e.kind !== "continuation");
  const kinds = mine.map((e) => e.kind === "status" ? `status:${e.data?.status?.[1]}` : e.kind === "link" ? `link:${e.data?.kind}` : e.kind);
  let cls;
  if (c.event === "E3") {
    // Una revisión: ¿el revisor dejó algún evento en ESA tarea dentro de las 24 h?
    const lim = new Date(Date.parse(c.at) + 86_400_000).toISOString();
    cls = ev.some((e) => e.actor === c.agent && e.task === c.task && e.at >= c.at && e.at < lim && e.kind !== "continuation") ? "revisó (24 h)" : (Date.parse(c.at) + 86_400_000 > Date.now() ? "todavía dentro de las 24 h" : "sin revisión en 24 h");
  } else {
    const blockedOnly = mine.length && kinds.every((k) => k === "blocked" || k === "note" || k === "link:dep") && kinds.some((k) => k === "blocked" || k === "link:dep");
    cls = !mine.length ? "sin efecto visible (5 min)" : blockedOnly ? "solo bloqueó (falsa)" : "trabajo";
  }
  sum[`${c.agent} ${c.event} ${cls}`] = (sum[`${c.agent} ${c.event} ${cls}`] ?? 0) + 1;
  console.log([c.at.slice(0, 19), c.agent, c.event, c.task, c.msg ?? "", cls, kinds.join(",")].join("\t"));
}
console.log("\nresumen:", JSON.stringify(sum));
