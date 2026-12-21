// rondas.mjs — método único de rondas de corrección (E7-DATOS v2). Lee GitHub, no la base.
// uso: node rondas.mjs prs.json [tasks-full.json] [--timeline=N,M,…]
//   prs.json: lo exporta prs.sh (array de `gh pr view <n> --json number,title,body,…,reviews,additions,deletions`).
//   tasks-full.json (opcional): lo exporta tareas.mjs; da la tarea de cada PR (enlace kind=pr) y sus bugs hijos.
//   --timeline: la línea de tiempo de esos PRs, por stderr, para el juicio a mano.
//
// Definición (una sola):
//   revisión  = comentario o review del PR firmado «— `@x`» con x un agente (architect|developer|qa|designer) distinto del autor.
//               El bot (`@reviewer`, login claude) se cuenta aparte y nunca abre una ronda.
//   hallazgo  = encabezado `[BLOCKER]` o `[SHOULD-FIX]` (plantilla de CLAUDE.md) o veredicto `**BLOCKER**`/`**SHOULD-FIX**`.
//               `[NIT]` se cuenta aparte.
//   ronda     = una revisión con ≥ 1 hallazgo, seguida de ≥ 1 commit del PR con fecha de AUTORÍA posterior a la revisión y
//               anterior al VEREDICTO siguiente del mismo revisor (o al merge si no hay otro), o cuyo veredicto siguiente es
//               una review de GitHub sobre otro SHA (la rama se reescribió después: el commit ya no figura). Un rebase conserva la
//               fecha de autoría, así que no cuenta; un commit «Merge branch …» no cuenta; un commit sin hallazgo previo
//               (arreglo de CI, rebase sobre main) no cuenta.
//   fuera     = las revisiones hechas por mensaje (no quedan en GitHub) y los hallazgos sin commit (se discutieron o se
//               aceptaron como límite): se informan como «hallazgo sin commit».
import fs from "node:fs";
const [prsFile, tasksFile, ...rest] = process.argv.slice(2);
const timeline = (rest.find((a) => a.startsWith("--timeline=")) ?? "").slice(11).split(",").filter(Boolean).map(Number);
const AG = new Set(["architect", "developer", "qa", "designer"]);
const NAMES = { Developer: "developer", Qa: "qa", qa: "qa", Designer: "designer", Architect: "architect" };
const sig = (b) => { const m = [...(b ?? "").matchAll(/—\s*`@([a-z]+)`/g)]; return m.length ? m.at(-1)[1] : null; };
// Revisión de diseño (`@designer`): no usa la plantilla; sus marcas fijas de «hay que cambiar» cuentan como hallazgo.
const DESIGN_FIX = /⚠️ Cambios pedidos|⏳ Falta|\*\*Antes de mergear/;
const verdict = (b) => DESIGN_FIX.test(b) || /✅|^Aprobado|\baprobad[oa]s?\b|\[(BLOCKER|SHOULD-FIX|NIT)\]|\*\*(LGTM|BLOCKER|SHOULD-FIX|NIT)\*\*|^LGTM|\bLGTM sobre\b/m.test(b);
const finds = (b) => ({
  blocker: (b.match(/\[BLOCKER\]/g) ?? []).length + (/\*\*BLOCKER\*\*/.test(b) && !/\[BLOCKER\]/.test(b) ? 1 : 0),
  should: (b.match(/\[SHOULD-FIX\]/g) ?? []).length + (/\*\*SHOULD-FIX\*\*/.test(b) && !/\[SHOULD-FIX\]/.test(b) ? 1 : 0),
  nit: (b.match(/\[NIT\]/g) ?? []).length,
  design: DESIGN_FIX.test(b) ? 1 : 0,
});
const P = JSON.parse(fs.readFileSync(prsFile, "utf8"));
const T = tasksFile && fs.existsSync(tasksFile) ? JSON.parse(fs.readFileSync(tasksFile, "utf8")) : [];
const taskOfPr = new Map();
for (const t of T) for (const e of t.events ?? []) if (e.kind === "link" && e.data?.kind === "pr") taskOfPr.set(Number(e.data.ref), t.task);
const bugsUnder = (id) => T.filter((t) => t.task.parentId === id && t.task.type === "bug").length;

const rows = [];
const seenBody = new Map();
P.sort((a, b) => a.number - b.number);
for (const p of P) {
  const names = new Set((p.commits ?? []).flatMap((c) => c.authors.map((a) => NAMES[a.name])).filter(Boolean));
  const author = sig(p.body) ?? (names.size === 1 ? [...names][0] : null);
  const notes = [
    ...(p.comments ?? []).map((c) => ({ at: c.createdAt, body: c.body ?? "", login: c.author?.login })),
    ...(p.reviews ?? []).map((r) => ({ at: r.submittedAt, body: r.body ?? "", login: r.author?.login, sha: r.commit?.oid ?? null })),
  ].filter((n) => n.at).sort((a, b) => (a.at < b.at ? -1 : 1));
  const reviews = notes.map((n) => ({ ...n, who: n.login === "claude" ? "bot" : sig(n.body), f: finds(n.body) }))
    .filter((n) => n.who === "bot" || (n.who && AG.has(n.who) && n.who !== author));
  const commits = (p.commits ?? []).filter((c) => !/^Merge (branch|remote-tracking)/.test(c.messageHeadline ?? ""))
    .map((c) => ({ at: c.authoredDate, h: c.messageHeadline })).sort((a, b) => (a.at < b.at ? -1 : 1));
  const end = p.mergedAt ?? "9999";
  let rounds = 0, roundsBot = 0, findNoCommit = 0, blockers = 0, shoulds = 0, nits = 0, designs = 0, humanReviews = 0;
  const human = reviews.filter((r) => r.who !== "bot");
  for (const r of reviews) {
    if (r.who !== "bot") { humanReviews++; blockers += r.f.blocker; shoulds += r.f.should; nits += r.f.nit; designs += r.f.design; }
    if (!(r.f.blocker + r.f.should + r.f.design)) continue;
    // La misma revisión publicada en varios PR de una pila (mismo revisor, mismo texto) cuenta una vez: en el PR más bajo.
    const key = r.who + "\u0000" + r.body.trim();
    if (seenBody.has(key) && seenBody.get(key) !== p.number) continue;
    seenBody.set(key, p.number);
    // El veredicto siguiente del MISMO revisor (un comentario sin veredicto no corta la ronda).
    const nextR = reviews.find((x) => x.who === r.who && x.at > r.at && verdict(x.body));
    const next = nextR?.at ?? end;
    // (a) un commit con fecha de autoría entre los dos, o (b) el veredicto siguiente es una review sobre otro SHA
    // (hubo un push aunque después la rama se reescribiera: squash o rebase borran el commit de la lista del PR).
    const fixed = commits.some((c) => c.at > r.at && c.at <= next) || (r.sha && nextR?.sha && nextR.sha !== r.sha);
    if (r.who === "bot") { if (fixed) roundsBot++; continue; }
    if (fixed) rounds++; else findNoCommit++;
  }
  const task = taskOfPr.get(p.number);
  rows.push({ pr: p.number, autor: author ?? "(sin firma)", estado: p.mergedAt ? "merged" : p.state.toLowerCase(), lineas: (p.additions ?? 0) + (p.deletions ?? 0), commits: commits.length, revisiones: humanReviews, blocker: blockers, should_fix: shoulds, diseno: designs, nit: nits, rondas: rounds, hallazgo_sin_commit: findNoCommit, rondas_bot: roundsBot, tarea: task?.id ?? "", bugs_hijos: task ? bugsUnder(task.id) : "" });
  if (timeline.includes(p.number)) {
    console.error(`\n#${p.number} autor=${author} merged=${p.mergedAt}`);
    for (const e of [...reviews.map((r) => ({ at: r.at, s: `REV ${r.who} B${r.f.blocker} S${r.f.should} N${r.f.nit}` })), ...commits.map((c) => ({ at: c.at, s: `COM ${c.h.slice(0, 90)}` }))].sort((a, b) => (a.at < b.at ? -1 : 1))) console.error(`  ${e.at} ${e.s}`);
  }
}
const cols = ["pr", "autor", "estado", "lineas", "commits", "revisiones", "blocker", "should_fix", "diseno", "nit", "rondas", "hallazgo_sin_commit", "rondas_bot", "tarea", "bugs_hijos"];
console.log(cols.join("\t"));
for (const r of rows.sort((a, b) => a.pr - b.pr)) console.log(cols.map((c) => r[c]).join("\t"));
