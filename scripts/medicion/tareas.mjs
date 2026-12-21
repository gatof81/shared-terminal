// tareas.mjs — exporta las tareas del proyecto, enteras (`GET /api/acp/tasks/<id>`: task, events, waits…), para
// cont.cjs y rondas.mjs. uso: ST_URL=… ST_TOKEN=… node tareas.mjs > /tmp/…/tasks-full.json
// La salida TIENE TEXTO (títulos, notas, eventos): queda en /tmp y no se publica; solo se publica lo que imprimen los
// guiones que la leen.
const { ST_URL, ST_TOKEN } = process.env;
if (!ST_URL || !ST_TOKEN) { console.error("faltan ST_URL o ST_TOKEN"); process.exit(2); }
const get = async (path) => {
  const r = await fetch(`${ST_URL}/api/acp${path}`, { headers: { authorization: `Bearer ${ST_TOKEN}` } });
  if (r.status === 404 || r.status === 403) return null;
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
};
// El tablero no lista lo archivado ni lo viejo, y los ids son globales (los de otros proyectos dan 404 con este
// token): se barre por id desde #1 hasta el mayor que muestra el tablero, más un margen por las recién archivadas.
const board = await get("/tasks");
const ids = [...(board.open ?? []), ...(board.done ?? [])].map((t) => t.id);
const top = Math.max(0, ...ids) + 50;
const out = [];
for (let id = 1; id <= top; id++) {
  const t = await get(`/tasks/${id}`);
  if (t) out.push(t);
}
console.error(`${out.length} tareas (ids 1–${top})`);
console.log(JSON.stringify(out));
