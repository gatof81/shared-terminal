// Run from backend/: npx tsx ../experiments/e8-seguimientos/plan.ts
// An empty migrated schema, no data: the query plans of 8D·prep (#933). Same recipe as ../e8-sync/plan.ts.
// The last block adds, in this throwaway database only, the index 8A·2 §2.1 (b) proposes, to see what it changes.
const B = `${process.cwd()}/src`;
(async () => {
const { openDb, dbQuery, migrateDb, closeDb } = await import(`${B}/db.ts`);
const { mkdtempSync } = await import("node:fs");
const dir = mkdtempSync(`${(await import("node:os")).tmpdir()}/e8-seg-plan-`);
await openDb({ path: `${dir}/db.sqlite`, create: true });
await migrateDb();
await dbQuery("ANALYZE");
const S = "'2026-12-14'", E = "'2026-12-21'";
const Q: Record<string, string> = {
  // ── Seguimientos: lo que haría el trigger o la entrega ──
  "F1 cerrar los seguimientos de una tarea (en el trigger de tasks)": `SELECT id FROM external_waits WHERE owner_user_id = 'u' AND state = 'open' AND kind = 'task-done' AND ref = '42'`,
  "F2 revocar un proyecto: seguimientos abiertos que observan sus tareas": `SELECT w.id FROM external_waits w WHERE w.owner_user_id = 'u' AND w.state = 'open' AND w.kind IN ('task-done', 'task-review', 'task-person') AND CAST(w.ref AS INTEGER) IN (SELECT t.id FROM tasks t WHERE t.owner_user_id = 'u' AND t.project_id = 'p')`,
  "F2b ídem, por fila abierta y clave primaria de tasks": `SELECT w.id FROM external_waits w WHERE w.owner_user_id = 'u' AND w.state = 'open' AND w.kind IN ('task-done', 'task-review', 'task-person') AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = CAST(w.ref AS INTEGER) AND t.owner_user_id = 'u' AND t.project_id = 'p')`,
  "F3 tope diario: entregas al Manager en 24 h": `SELECT COUNT(*) FROM external_waits INDEXED BY idx_external_waits_agent WHERE owner_user_id = 'u' AND agent_id = 'm' AND kind IN ('at', 'task-done', 'task-review', 'task-person') AND delivery = 'delivered' AND closed_at >= '2026-12-20'`,
  "F4 «qué seguimientos tengo»: abiertos del Manager": `SELECT id FROM external_waits WHERE owner_user_id = 'u' AND agent_id = 'm' AND state = 'open'`,
  "F5 pregunta abierta → tarea del mensaje (para task-person)": `SELECT m.task_id FROM agent_messages m WHERE m.owner_user_id = 'u' AND m.id = 7`,
  // ── Actividad de la persona en un período ──
  "P1 mensajes de la persona en un período": `SELECT id, project_id, conversation_id FROM agent_messages WHERE owner_user_id = 'u' AND from_id = 'owner' AND created_at >= ${S} AND created_at < ${E}`,
  "P1b ídem acotado por id (cota tomada de otra consulta)": `SELECT id FROM agent_messages WHERE owner_user_id = 'u' AND from_id = 'owner' AND id > 1000 AND id <= 2000`,
  "P2 preguntas que respondió en un período": `SELECT id, agent, message_id FROM agent_questions WHERE owner_user_id = 'u' AND state IN ('answered', 'delivered') AND answered_at >= ${S} AND answered_at < ${E}`,
  "P3 eventos de tablero hechos por la persona en un período": `SELECT e.id, e.task_id, e.kind FROM task_events e WHERE e.owner_user_id = 'u' AND e.actor = 'owner' AND e.created_at >= ${S} AND e.created_at < ${E}`,
  "P4 alcances aprobados en un período (cualquier actor)": `SELECT e.id, e.task_id, e.actor FROM task_events e WHERE e.owner_user_id = 'u' AND e.kind = 'scope-approved' AND e.created_at >= ${S} AND e.created_at < ${E}`,
  "P5 tareas que cerró la persona en un período (todos los proyectos)": `SELECT id, project_id FROM tasks WHERE owner_user_id = 'u' AND status = 'done' AND done_by = 'owner' AND done_at >= ${S} AND done_at < ${E}`,
  "P5b ídem en un proyecto": `SELECT id FROM tasks WHERE owner_user_id = 'u' AND project_id = 'p' AND status = 'done' AND done_by = 'owner' AND done_at >= ${S} AND done_at < ${E}`,
  "P6 conocimiento que escribió o verificó la persona": `SELECT id, knowledge_id, kind FROM knowledge_events WHERE owner_user_id = 'u' AND actor = 'owner' AND created_at >= ${S} AND created_at < ${E}`,
  "P7 esperas que canceló la persona (registro de un proyecto)": `SELECT id FROM external_wait_events WHERE owner_user_id = 'u' AND project_id = 'p' AND kind = 'cancelled' AND id > 100`,
};
const run = async (title: string) => {
  console.log(`\n## ${title}`);
  for (const [k, sql] of Object.entries(Q)) {
    const r = await dbQuery<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`);
    console.log(`${k}\n   ${r.results.map((x) => x.detail).join("\n   ")}`);
  }
};
await run("Esquema actual");
await dbQuery("CREATE INDEX lab_task_events_time ON task_events(owner_user_id, created_at)");
await dbQuery("ANALYZE");
for (const k of Object.keys(Q)) if (!/^P[34]/.test(k)) delete Q[k];
await run("Con el índice task_events(owner_user_id, created_at) de 8A·2 §2.1 (b)");
await closeDb();
})();
