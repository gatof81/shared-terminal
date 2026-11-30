// dbdiff.cjs <a> <b>: two CLOSED SQLite files, read-only and immutable. Per table: rows of
// each, and the rows that differ by rowid, with the columns that changed (names; values only
// with VALUES=1, lab data). Exit 0 when identical, 3 when not.
const { DatabaseSync } = require("node:sqlite");
const { pathToFileURL } = require("node:url");
const open = (f) => {
	const u = pathToFileURL(f);
	u.searchParams.set("mode", "ro");
	u.searchParams.set("immutable", "1");
	return new DatabaseSync(u);
};
const [a, b] = process.argv.slice(2, 4).map(open);
const tables = (d) => d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name").all().map((r) => r.name);
const schema = (d) => JSON.stringify(d.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all());
const seq = (d) => JSON.stringify(d.prepare("SELECT name, seq FROM sqlite_sequence ORDER BY name").all());
let differ = 0;
const say = (s) => {
	differ++;
	console.log(s);
};
if (schema(a) !== schema(b)) say("schema differs");
if (seq(a) !== seq(b)) say(`sqlite_sequence ${seq(a)} -> ${seq(b)}`);
const rowsOf = (d, t) => {
	const s = d.prepare(`SELECT rowid AS _rowid_, * FROM "${t}"`);
	s.setReadBigInts(true);
	return new Map(s.all().map((r) => [String(r._rowid_), r]));
};
const val = (x) => (typeof x === "bigint" ? String(x) : JSON.stringify(x instanceof Uint8Array ? [...x] : x));
for (const t of [...new Set([...tables(a), ...tables(b)])].sort()) {
	let A, B;
	try {
		A = rowsOf(a, t);
		B = rowsOf(b, t);
	} catch (err) {
		say(`${t}: ${err.message}`);
		continue;
	}
	const gone = [...A.keys()].filter((k) => !B.has(k)).length;
	const added = [...B.keys()].filter((k) => !A.has(k)).length;
	const cols = new Map();
	let changed = 0;
	for (const [k, r] of A) {
		const s = B.get(k);
		if (!s) continue;
		const c = Object.keys(r).filter((x) => val(r[x]) !== val(s[x]));
		if (c.length) changed++;
		for (const x of c) cols.set(x, (cols.get(x) ?? 0) + 1);
		if (process.env.VALUES === "1") for (const x of c) console.log(`    ${t}#${k}.${x}: ${val(r[x]).slice(0, 80)} -> ${val(s[x]).slice(0, 80)}`);
	}
	if (gone || added || changed) say(`${t}: ${A.size} -> ${B.size} rows; +${added} -${gone} changed ${changed}${changed ? ` (${[...cols].map(([c, n]) => `${c}×${n}`).join(", ")})` : ""}`);
}
console.log(differ ? `DIFFERENT (${differ} line(s))` : "IDENTICAL");
process.exit(differ ? 3 : 0);
