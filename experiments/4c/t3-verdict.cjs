// t3-verdict.cjs <imported.sqlite> <booted copy> <trace.jsonl>: what a boot nobody could talk to
// changed. Both files closed, opened read-only and immutable. No row's value is printed, only ids
// of sessions and containers. The last line is OK, REVIEW or NO-GO (exit 0 / 3 / 1).
const { readFileSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const open = (f) => {
	const u = pathToFileURL(f);
	u.searchParams.set("mode", "ro");
	u.searchParams.set("immutable", "1");
	return new DatabaseSync(u);
};
const [a, b] = process.argv.slice(2, 4).map(open);
const bad = [];
const review = [];
const all = (d, sql) => {
	const s = d.prepare(sql);
	s.setReadBigInts(true);
	return s.all();
};
const key = (r) => JSON.stringify(Object.entries(r).map(([k, v]) => [k, typeof v === "bigint" ? `i${v}` : v instanceof Uint8Array ? [...v] : v]));
for (const [what, sql] of [["schema", "SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name"], ["sqlite_sequence", "SELECT name, seq FROM sqlite_sequence ORDER BY name"]])
	if (all(a, sql).map(key).join() !== all(b, sql).map(key).join()) bad.push(`${what} changed`);
const tables = all(a, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").map((r) => r.name);
let total = 0;
for (const t of tables) {
	// Whole rows, without the rowid: a row deleted and written again equal is no change.
	const count = (rows) => {
		const m = new Map();
		for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
		return m;
	};
	const A = count(all(a, `SELECT * FROM "${t}"`));
	const B = count(all(b, `SELECT * FROM "${t}"`));
	total += [...A.values()].reduce((x, y) => x + y, 0);
	let gone = 0;
	let added = 0;
	for (const [k, n] of A) gone += Math.max(0, n - (B.get(k) ?? 0));
	for (const [k, n] of B) added += Math.max(0, n - (A.get(k) ?? 0));
	if (!gone && !added) continue;
	const line = `${t}: ${gone} row(s) of the import are not there as they were, ${added} new or changed`;
	if (t === "sessions") {
		const before = new Map(all(a, "SELECT * FROM sessions").map((r) => [r.session_id, r]));
		const after = all(b, "SELECT * FROM sessions");
		if (after.length !== before.size) bad.push(line);
		for (const r of after) {
			const o = before.get(r.session_id);
			const cols = o ? Object.keys(r).filter((c) => key({ v: r[c] }) !== key({ v: o[c] })) : ["(new)"];
			if (!cols.length) continue;
			if (cols.some((c) => !["status", "container_id"].includes(c)) || r.status !== "stopped" || o.status !== "running") bad.push(`session ${r.session_id}: ${cols.join(", ")}`);
			else {
				review.push(`session ${r.session_id}: running -> stopped`);
				if (o.container_id) console.log(`CONTAINER ${o.container_id}`);
			}
		}
	} else if (t === "sessions_port_mappings") review.push(line);
	else bad.push(line);
}
const ev = readFileSync(process.argv[4], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const listen = ev.find((e) => e.ev === "listening")?.t;
if (!listen || !ev.some((e) => e.ev === "pragma")) bad.push("the trace is not complete: it proves nothing");
for (const e of ev.filter((x) => x.ev === "write")) console.log(`write ${e.t < listen ? "before" : "after"} listening, ${e.rows} row(s)${e.schema ? ", SCHEMA" : ""}: ${e.sql}`);
if (ev.some((e) => e.ev === "write" && e.schema)) bad.push("a statement changed the schema");
// Compose's own healthcheck asks from inside the container.
const req = ev.filter((e) => e.ev === "request" && e.what !== "GET /health");
if (req.length) bad.push(`${req.length} request(s) reached it (${[...new Set(req.map((e) => e.what))].slice(0, 5).join(", ")}): it was not isolated`);
console.log(`${tables.length} tables, ${total} rows compared; ${ev.filter((e) => e.ev === "write").length} writing statement(s), ${req.length} request(s)`);
for (const r of review) console.log(`REVIEW: ${r}`);
for (const r of bad) console.log(`NO-GO: ${r}`);
console.log(bad.length ? "NO-GO" : review.length ? "REVIEW" : "OK");
process.exit(bad.length ? 1 : review.length ? 3 : 0);
