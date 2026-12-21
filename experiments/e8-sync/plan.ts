// Run from backend/: npx tsx ../experiments/e8-sync/plan.ts (an empty migrated schema, no data).
const B = `${process.cwd()}/src`;
(async () => {
const { openDb, dbQuery, migrateDb, closeDb } = await import(`${B}/db.ts`);
const { mkdtempSync } = await import("node:fs");
const dir = mkdtempSync(`${(await import("node:os")).tmpdir()}/e8-plan-`);
await openDb({ path: `${dir}/db.sqlite`, create: true });
await migrateDb();
await dbQuery("ANALYZE");
const Q: Record<string, string> = {
  "T2b task_events por id, rango de rowid": `SELECT e.id FROM task_events e NOT INDEXED JOIN tasks t ON t.id = e.task_id AND t.owner_user_id = e.owner_user_id WHERE e.id > 100 AND e.id <= 200 AND e.owner_user_id = 'u' AND t.project_id = 'p'`,
  "K2b historial de conocimiento por id": `SELECT id FROM knowledge_events NOT INDEXED WHERE id > 100 AND owner_user_id = 'u' AND project_id = 'p'`,
  "T1 task_events por tiempo + proyecto": `SELECT e.id FROM task_events e JOIN tasks t ON t.id = e.task_id AND t.owner_user_id = e.owner_user_id WHERE e.owner_user_id = 'u' AND e.created_at > '2026-12-20' AND e.created_at <= '2026-12-21' AND t.project_id = 'p'`,
  "T2 task_events por id (cursor) + proyecto": `SELECT e.id FROM task_events e JOIN tasks t ON t.id = e.task_id AND t.owner_user_id = e.owner_user_id WHERE e.id > 100 AND e.id <= 200 AND e.owner_user_id = 'u' AND t.project_id = 'p'`,
  "T3 tareas del proyecto movidas desde T": `SELECT id FROM tasks WHERE owner_user_id = 'u' AND project_id = 'p' AND updated_at > '2026-12-20'`,
  "C1 temas del proyecto con actividad desde T": `SELECT id FROM conversations WHERE owner_user_id = 'u' AND project_id = 'p' AND last_activity_at > '2026-12-20'`,
  "C2 mensajes nuevos de un tema desde T": `SELECT id FROM agent_messages WHERE owner_user_id = 'u' AND conversation_id = 'c' AND created_at > '2026-12-20' AND created_at <= '2026-12-21'`,
  "C3 resultados de un tema desde T": `SELECT id FROM agent_messages WHERE owner_user_id = 'u' AND conversation_id = 'c' AND finished_at > '2026-12-20' AND finished_at <= '2026-12-21'`,
  "M1 mensajes del proyecto por id": `SELECT id FROM agent_messages WHERE owner_user_id = 'u' AND project_id = 'p' AND id > 100`,
  "M2 terminados del dueño desde T (todos los proyectos)": `SELECT id, project_id FROM agent_messages WHERE owner_user_id = 'u' AND finished_at > '2026-12-20' AND finished_at <= '2026-12-21'`,
  "W1 registro de Automatización por id": `SELECT id FROM external_wait_events WHERE owner_user_id = 'u' AND project_id = 'p' AND id > 100`,
  "W2 registro de Automatización por tiempo": `SELECT id FROM external_wait_events WHERE owner_user_id = 'u' AND project_id = 'p' AND created_at > '2026-12-20'`,
  "K1 conocimiento cambiado desde T": `SELECT id FROM knowledge WHERE owner_user_id = 'u' AND project_id = 'p' AND updated_at > '2026-12-20'`,
  "K2 historial de conocimiento por tiempo": `SELECT id FROM knowledge_events WHERE owner_user_id = 'u' AND project_id = 'p' AND created_at > '2026-12-20'`,
  "S1 compartidos por id": `SELECT id FROM shared_files WHERE owner_user_id = 'u' AND project_id = 'p' AND deleted_at IS NULL AND id > 100`,
  "Q1 preguntas abiertas": `SELECT id FROM agent_questions WHERE owner_user_id = 'u' AND state = 'open'`,
};
for (const [k, sql] of Object.entries(Q)) {
  const r = await dbQuery<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`);
  console.log(`${k}\n   ${r.results.map((x) => x.detail).join("\n   ")}`);
}
await closeDb();

})();
