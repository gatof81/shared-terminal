import { readFileSync } from "node:fs";
const load = (f) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const agg = (files) => { const by = {}; for (const f of files) { const seen = {}; for (const r of load(f)) { if (!r.msgs || !r.S) continue; const s = (seen[r.S] ??= { ada: 0, team: 0, tools: 0 }); for (const m of r.msgs) { if (m.to === "manager" && !m.draft) { s.ada += m.tokens.total; s.tools += (m.tools ?? []).length; } else if (m.to !== "manager") s.team += m.tokens.total; } } for (const [k, v] of Object.entries(seen)) (by[k] ??= []).push(v); } return by; };
const [a, b] = [process.argv[2].split(","), process.argv[3].split(",")];
const A = agg(a), Bb = agg(b);
const mean = (xs, k) => Math.round(xs.reduce((n, x) => n + x[k], 0) / xs.length / 1000);
for (const S of Object.keys(A)) { const x = A[S], y = Bb[S]; console.log(`${S}: nuevo Ada ${mean(x, "ada")} k (${x.map((v) => Math.round(v.ada / 1000)).join("/")}), equipos ${mean(x, "team")} k, herr ${mean(x, "tools") * 1000 / 1000} | base ${y ? `Ada ${mean(y, "ada")} k, equipos ${mean(y, "team")} k` : "—"}`); }
