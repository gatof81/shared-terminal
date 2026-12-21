// gaps.cjs — huecos por agente: tramos de 30 min o más sin ningún mensaje en ejecución (unión de started_at–finished_at),
// detallando los de 2 h o más; y mensajes de la persona por agente. Origen: 7A·2 (shared:1027); lo usa E-5.
// uso: node gaps.cjs <desde> <hasta> msgs-*.json
//   msgs-*.json: exportes de GET /api/acp/messages (cada agente, con su token; ver README). Tienen texto: no se publican.
//   Pertenencia por created_at en [desde, hasta). Los agentes salen de los destinatarios de los mensajes.
const fs = require("fs");
const [desde, hasta, ...files] = process.argv.slice(2);
const s0 = Date.parse(desde ?? ""), s1 = Date.parse(hasta ?? "");
if (Number.isNaN(s0) || Number.isNaN(s1) || s0 >= s1 || !files.length) { console.error("uso: node gaps.cjs <desde> <hasta> msgs-*.json"); process.exit(2); }
// Se compara como texto contra created_at: las dos fechas, normalizadas a toISOString().
const A = new Date(s0).toISOString(), B = new Date(s1).toISOString();
const by = new Map(); for (const f of files) for (const m of JSON.parse(fs.readFileSync(f, "utf8"))) by.set(m.id, m);
const all = [...by.values()].filter((m) => m.created_at >= A && m.created_at < B);
const owner = {}; for (const m of all) if (m.from_id === "owner") owner[m.to_id] = (owner[m.to_id] || 0) + 1;
console.log("persona→", owner);
const AG = [...new Set(all.map((m) => m.to_id))].sort();
for (const ag of AG) {
  // Intervalos por solapamiento con el tramo, no por created_at: un mensaje creado antes de <desde> que sigue corriendo
  // después ocupa el principio del tramo y no es un hueco.
  const iv = [...by.values()].filter((m) => m.to_id === ag && m.started_at && m.finished_at && Date.parse(m.started_at) < s1 && Date.parse(m.finished_at) > s0).map((m) => [Date.parse(m.started_at), Date.parse(m.finished_at)]).sort((a, b) => a[0] - b[0]);
  const gaps = []; let cur = s0; for (const [a, b] of iv) { if (a - cur >= 30 * 60e3) gaps.push([cur, a]); cur = Math.max(cur, b); } if (s1 - cur >= 30 * 60e3) gaps.push([cur, s1]);
  const tot = gaps.reduce((s, [a, b]) => s + b - a, 0);
  console.log(ag, "huecos ≥30 min", (tot / 3600e3).toFixed(1), "h de", ((s1 - s0) / 3600e3).toFixed(1), "| ≥2 h:", gaps.filter(([a, b]) => b - a >= 2 * 3600e3).map(([a, b]) => `${new Date(a).toISOString().slice(5, 16)}→${new Date(b).toISOString().slice(5, 16)} (${((b - a) / 3600e3).toFixed(1)})`).join(", "));
}
