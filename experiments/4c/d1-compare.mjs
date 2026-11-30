#!/usr/bin/env node
// 4C / T0 point 1 — the same probes against REAL D1 and against node:sqlite, side by side. Throwaway.
//
//   node d1-compare.mjs run         safe probes (none is expected to fail), then drops its tables
//   node d1-compare.mjs one <id>    one probe that MAY be refused by D1, alone in its process, then drops its tables
//   node d1-compare.mjs cleanup     drops the spike_ tables and checks none is left
//   node d1-compare.mjs spent <read> <written>   what OTHER scripts spent on that D1 today (absolute, no network)
//   node d1-compare.mjs list        ids of the `one` probes
//   … --local                       node:sqlite only: no network, no credentials
//
// Budget: meta.rows_read / rows_written of every answer are added to a per-UTC-day file (numbers only, never
// credentials), shared by all the invocations of the day. Before EVERY request the script refuses to go on at
// 200.000 read / 10.000 written, or at 450 requests. An answer with no usable meta stays charged 500 read + 100 written.
// Error 7500: D1 uses that code BOTH for the daily limit and for an ordinary SQL refusal. On any 7500 the process
// sends nothing else (no retry, no cleanup). Exit 0 only when the statement probed by `one` was refused: HTTP 400, code 7500, no mention
// of a limit, quota, "exceeded" or too many requests. Anything else exits 3 and the shell script stops.
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const LOCAL = args.includes("--local");
const [cmd, id, arg2] = args.filter((a) => a !== "--local");
const CAP = { read: 200_000, written: 10_000, calls: 450 };
const MARGIN = { read: 500, written: 100 };
const BUDGET = process.env.SPIKE_BUDGET_FILE ?? join(tmpdir(), "spike-4c-d1-budget.json");
const env = process.env;

// ── Budget ──────────────────────────────────────────────────────────────────
const day = () => new Date().toISOString().slice(0, 10);
const fresh = () => ({ day: day(), read: 0, written: 0, calls: 0, otherRead: 0, otherWritten: 0 });
function load() {
	if (!existsSync(BUDGET)) return fresh();
	const b = JSON.parse(readFileSync(BUDGET, "utf8")); // unreadable ⇒ throw: never run without a counter
	for (const k of ["read", "written", "calls"]) if (!Number.isFinite(b[k])) throw new Error("budget file unreadable");
	for (const k of ["otherRead", "otherWritten"]) if (b[k] !== undefined && !Number.isFinite(b[k])) throw new Error("budget file unreadable");
	return b.day === day() ? { ...fresh(), ...b } : fresh();
}
function save(b) {
	writeFileSync(`${BUDGET}.tmp`, JSON.stringify(b));
	renameSync(`${BUDGET}.tmp`, BUDGET);
}
class Stop extends Error {}

// ── D1 ──────────────────────────────────────────────────────────────────────
let stopped = false;
async function d1(sql, params) {
	if (stopped) throw new Stop("already stopped");
	const b = load();
	if (b.read + b.otherRead + MARGIN.read > CAP.read || b.written + b.otherWritten + MARGIN.written > CAP.written || b.calls >= CAP.calls) {
		stopped = true;
		throw new Stop(`cap reached: ${JSON.stringify(b)}`);
	}
	// Charged before sending, settled after: an answer that never comes stays charged.
	save({ ...b, read: b.read + MARGIN.read, written: b.written + MARGIN.written, calls: b.calls + 1 });
	let status, body;
	try {
		const res = await fetch(
			`https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/d1/database/${env.D1_DATABASE_ID}/query`,
			{
				method: "POST",
				headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
				body: JSON.stringify({ sql, params: params ?? [] }),
				signal: AbortSignal.timeout(10_000),
			},
		);
		status = res.status;
		body = await res.json();
	} catch (e) {
		stopped = true;
		throw new Stop(`no answer: ${e.name}`);
	}
	const metas = (body.result ?? []).map((r) => r.meta).filter(Boolean);
	const sum = (k) => metas.reduce((n, m) => n + (Number(m[k]) || 0), 0);
	if (metas.length > 0) save({ ...b, calls: b.calls + 1, read: b.read + sum("rows_read"), written: b.written + sum("rows_written") });
	if (body.success !== true || status !== 200) {
		const errors = (body.errors ?? []).map((e) => ({ code: e.code, message: String(e.message) }));
		const err = new Error("D1 refused");
		err.shown = { httpStatus: status, errors };
		err.is7500 = errors.some((e) => e.code === 7500);
		// A refusal of THAT statement: HTTP 400, only 7500s, none of them about a limit. Everything else (429, 5xx,
		// another code, a limit) stops the run. D1 words some refusals itself ("Wrong number of parameter bindings…").
		err.refusal = status === 400 && errors.length > 0 && errors.every((e) => e.code === 7500 && !/limit|quota|exceeded|too many requests/i.test(e.message));
		stopped = true;
		throw err;
	}
	const r = body.result.map(({ results, meta }) => ({
		results,
		meta: { changes: meta?.changes, last_row_id: meta?.last_row_id, changed_db: meta?.changed_db, rows_read: meta?.rows_read, rows_written: meta?.rows_written },
	}));
	return r.length === 1 ? r[0] : r;
}

// ── node:sqlite, as it comes ("raw") and through a candidate normalisation ("norm") ─────────────────────
// norm = what OPS-RESULT 2 measured on D1: JSON round trip, numbers bound as they come (REAL), booleans as the TEXT
// 'true'/'false'; results: BigInts as numbers, blobs as arrays; `changes` = total_changes() delta (triggers and
// cascades included, 0 for a SELECT or DDL).
function openLocal() {
	const dir = mkdtempSync(join(tmpdir(), "spike-4c-"));
	const db = new DatabaseSync(join(dir, "x.sqlite"), {});
	db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
	return { db, dir };
}
const normIn = (v) => {
	const j = v === undefined ? null : JSON.parse(JSON.stringify(v));
	return typeof j === "boolean" ? String(j) : j;
};
const show = (v) => (typeof v === "bigint" ? Number(v) : v instanceof Uint8Array ? [...v] : v);
function local(db, sql, params, norm) {
	const a = norm ? (params ?? []).map(normIn) : (params ?? []);
	const total = () => db.prepare("SELECT total_changes() c").get().c;
	const before = total();
	const s = db.prepare(sql);
	if (norm) s.setReadBigInts(true);
	const rows = s.all(...a).map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, show(v)])));
	const c = db.prepare("SELECT changes() c, last_insert_rowid() l").get();
	return { results: rows, meta: { changes: norm ? total() - before : c.c, last_row_id: c.l } };
}

// ── Probes ──────────────────────────────────────────────────────────────────
const TABLES = ["spike_child", "spike_log", "spike_parent", "spike_t", "spike_ai", "spike_w"];
const SETUP = [
	"CREATE TABLE spike_t (id TEXT PRIMARY KEY, n INTEGER, r REAL, t TEXT, x, u TEXT UNIQUE, c INTEGER CHECK (c IS NULL OR c < 10), nn TEXT NOT NULL DEFAULT 'd')",
	"CREATE TABLE spike_log (seq INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT)",
	"CREATE TABLE spike_parent (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT)",
	"CREATE TABLE spike_child (id INTEGER PRIMARY KEY, pid INTEGER REFERENCES spike_parent(id) ON DELETE CASCADE)",
	"CREATE TABLE spike_w (id TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID",
	"CREATE TRIGGER spike_ti AFTER INSERT ON spike_parent BEGIN INSERT INTO spike_log (what) VALUES ('ins1:' || NEW.name), ('ins2:' || NEW.name); END",
	"CREATE TRIGGER spike_tu AFTER UPDATE ON spike_parent BEGIN INSERT INTO spike_log (what) VALUES ('upd:' || NEW.name); END",
	"CREATE TRIGGER spike_td AFTER DELETE ON spike_parent BEGIN INSERT INTO spike_log (what) VALUES ('del:' || OLD.name); END",
];
const T = (name, v) => ["bind " + name, "SELECT typeof(?1) AS ty, quote(?1) AS q, ?1 AS v, 'x' || ?1 AS cat, json_object('k', ?1) AS j", [v]];
const SAFE = [
	T("integer 5", 5), T("integer -7", -7), T("zero", 0), T("-0", -0), T("float 5.5", 5.5), T("float 0.1", 0.1), T("2^31", 2 ** 31), T("Date.now-like", 1790000000123), T("2^53-1", Number.MAX_SAFE_INTEGER), T("2^53", 2 ** 53), T("1e21", 1e21),
	T("null", null), T("undefined", undefined), T("string", "ñ€😀"), T("empty string", ""), T("numeric string", "5"), T("NaN", NaN),
	["stored types, 5", "INSERT INTO spike_t (id,n,r,t,x) VALUES ('i',?1,?1,?1,?1) RETURNING typeof(n) n, typeof(r) r, typeof(t) t, quote(t) qt, typeof(x) x, quote(x) qx", [5]],
	["stored types, 5.5", "INSERT INTO spike_t (id,n,r,t,x) VALUES ('f',?1,?1,?1,?1) RETURNING typeof(n) n, typeof(r) r, typeof(t) t, quote(t) qt, typeof(x) x, quote(x) qx", [5.5]],
	["compare bound 5 with TEXT '5' (no affinity)", "SELECT ?1 = '5' AS eq, CAST(?1 AS TEXT) AS c", [5]],
	["integer division, bound", "SELECT 7 / ?1 AS d, 7 % ?1 AS m", [2]],
	["LIMIT ? OFFSET ?", "SELECT value FROM json_each('[1,2,3]') LIMIT ? OFFSET ?", [1, 1]],
	["datetime modifier built from a bound number", "SELECT datetime('2026-01-01', '-' || ? || ' seconds') AS d", [90]],
	["json_each(?) with numbers", "SELECT value, typeof(value) ty FROM json_each(?)", ["[1,1.5,\"a\",null,true]"]],
	["returned: int / real / real 5.0 / text / null / blob", "SELECT 5 i, 5.5 r, 5.0 r0, 'a' t, NULL n, x'0102ff' b"],
	["returned: 2^53-1, 2^53", "SELECT 9007199254740991 a, 9007199254740992 b"],
	["returned: 1=1 (boolean expr), count, sum, avg", "SELECT 1=1 b, count(*) c, sum(value) s, avg(value) a, total(value) t FROM json_each('[1,2]')"],
	["returned: 1e999 (Infinity)", "SELECT 1e999 AS inf"],
	["returned: duplicate column name", "SELECT 1 AS a, 2 AS a"],
	["returned: no rows", "SELECT 1 AS a WHERE 0"],
	["returned: big int 2^63-1 as TEXT", "SELECT CAST(9223372036854775807 AS TEXT) a"],
	["fewer/zero params, statement ends in ';'", "SELECT 1 AS a;"],
	["numbered params out of order, reused", "SELECT ?2 AS b, ?1 AS a, ?2 AS b2", ["uno", "dos"]],
	["INSERT without RETURNING (trigger writes 2 more rows)", "INSERT INTO spike_parent (name) VALUES (?)", ["p1"]],
	["INSERT … RETURNING (trigger writes 2 more rows)", "INSERT INTO spike_parent (name) VALUES (?) RETURNING id, name", ["p2"]],
	["INSERT 2 rows … RETURNING (trigger)", "INSERT INTO spike_parent (name) VALUES ('p3'),('p4') RETURNING id"],
	["UPDATE 1 row (trigger writes 1 more)", "UPDATE spike_parent SET name='p1b' WHERE id=1"],
	["UPDATE … RETURNING (trigger)", "UPDATE spike_parent SET name='p2b' WHERE id=2 RETURNING id"],
	["UPDATE 0 rows", "UPDATE spike_parent SET name='z' WHERE id=999"],
	["UPDATE 0 rows … RETURNING", "UPDATE spike_parent SET name='z' WHERE id=999 RETURNING id"],
	["UPDATE same value", "UPDATE spike_parent SET name=name WHERE id=3"],
	["SELECT after a write (stale changes?)", "SELECT 1 AS a"],
	["INSERT child ×2, no trigger", "INSERT INTO spike_child (id,pid) VALUES (1,1),(2,1)"],
	["DELETE parent: cascade 2 children + trigger 1", "DELETE FROM spike_parent WHERE id=1"],
	["DELETE … RETURNING (trigger)", "DELETE FROM spike_parent WHERE id=2 RETURNING id"],
	["DELETE 0 rows", "DELETE FROM spike_parent WHERE id=999"],
	["INSERT OR IGNORE, applied", "INSERT OR IGNORE INTO spike_t (id,u) VALUES ('ig','ig')"],
	["INSERT OR IGNORE, ignored", "INSERT OR IGNORE INTO spike_t (id,u) VALUES ('ig','ig')"],
	["upsert DO NOTHING RETURNING, ignored", "INSERT INTO spike_t (id) VALUES ('ig') ON CONFLICT DO NOTHING RETURNING id"],
	["upsert DO UPDATE", "INSERT INTO spike_t (id,t) VALUES ('ig','1') ON CONFLICT(id) DO UPDATE SET t='2'"],
	["INSERT OR REPLACE on a table with DELETE trigger (recursive_triggers decides)", "INSERT OR REPLACE INTO spike_parent (id,name) VALUES (3,'p3r')"],
	["trigger log", "SELECT what FROM spike_log ORDER BY seq"],
	["INSERT into WITHOUT ROWID", "INSERT INTO spike_w VALUES ('a', 1)"],
	["UPDATE … FROM (CTE)", "WITH s AS (SELECT 'a' k, 7 v) UPDATE spike_w SET v = s.v FROM s WHERE spike_w.id = s.k"],
	["CREATE TABLE IF NOT EXISTS, existing", "CREATE TABLE IF NOT EXISTS spike_w (id TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID"],
	["ALTER TABLE ADD COLUMN", "ALTER TABLE spike_w ADD COLUMN z TEXT"],
	["PRAGMA foreign_keys", "PRAGMA foreign_keys"],
	["sqlite_master (spike_ objects)", "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name LIKE 'spike_%' ORDER BY type, name"],
	["sqlite_master, objects per type (D1 has its own)", "SELECT type, count(*) n, sum(sql IS NULL) nosql FROM sqlite_master GROUP BY type ORDER BY type"],
	["sqlite_master, internal names", "SELECT name FROM sqlite_master WHERE (name LIKE 'sqlite\\_%' ESCAPE '\\' AND type='table') OR name LIKE '\\_cf%' ESCAPE '\\' OR name LIKE 'd1\\_%' ESCAPE '\\' ORDER BY name"],
	["strftime / unixepoch / julianday types", "SELECT typeof(strftime('%s','2026-01-01')) a, typeof(unixepoch('2026-01-01')) b, typeof(julianday('2026-01-01')) c"],
	["LIKE is case-insensitive / instr / length of emoji", "SELECT 'A' LIKE 'a' l, 'Ñ' LIKE 'ñ' l2, length('😀') n"],
];
const RISKY = {
	"bool-true": T("boolean true", true), "bool-false": T("boolean false", false),
	"bool-into-int": ["boolean stored in INTEGER", "INSERT INTO spike_t (id,n,x) VALUES ('b',?1,?1) RETURNING typeof(n) n, quote(n) qn, typeof(x) x, quote(x) qx", [true]],
	object: T("object", { a: 1 }), array: T("array", [1, 2]), nul: T("string with NUL", "a\u0000b"), surrogate: T("lone surrogate", "a\ud800b"),
	"big-literal": ["returned: 2^53+1 and 2^63-1", "SELECT 9007199254740993 a, 9223372036854775807 b"],
	"few-params": ["missing param", "SELECT ?1 AS a, ?2 AS b", ["x"]], "many-params": ["extra param", "SELECT ?1 AS a", ["x", "y"]],
	dqs: ["double-quoted string literal", 'SELECT "nocol" AS a'],
	"recursive-triggers": ["PRAGMA recursive_triggers", "PRAGMA recursive_triggers"],
	"sqlite-sequence": ["sqlite_sequence (spike_ rows)", "SELECT name, seq FROM sqlite_sequence WHERE name LIKE 'spike_%' ORDER BY name", undefined, [["INSERT INTO spike_parent (name) VALUES ('a'),('b')"]]],
	"two-stmts": ["two statements in one call", "SELECT 1 AS a; SELECT 2 AS b"],
	version: ["sqlite_version()", "SELECT sqlite_version() AS v"],
	"changes-fn": ["changes(), last_insert_rowid() as a later call", "SELECT changes() c, last_insert_rowid() l", undefined, [["INSERT INTO spike_parent (name) VALUES ('a')"]]],
	"table-xinfo": ["PRAGMA table_info", "PRAGMA table_info(spike_w)"], "index-list": ["PRAGMA index_list", "PRAGMA index_list(spike_t)"],
	"integrity": ["PRAGMA quick_check", "PRAGMA quick_check(1)"], "fk-check": ["PRAGMA foreign_key_check", "PRAGMA foreign_key_check(spike_child)"],
	"user-version": ["PRAGMA user_version", "PRAGMA user_version"], "schema-version": ["PRAGMA schema_version", "PRAGMA schema_version"], encoding: ["PRAGMA encoding", "PRAGMA encoding"], "table-list": ["PRAGMA table_list(spike_t)", "PRAGMA table_list(spike_t)"],
	"e-unique": ["UNIQUE", "INSERT INTO spike_t (id,u) VALUES ('2','dup')", undefined, [["INSERT INTO spike_t (id,u) VALUES ('1','dup')"]]],
	"e-pk": ["PRIMARY KEY", "INSERT INTO spike_t (id) VALUES ('1')", undefined, [["INSERT INTO spike_t (id) VALUES ('1')"]]],
	"e-check": ["CHECK", "INSERT INTO spike_t (id,c) VALUES ('1',11)"], "e-notnull": ["NOT NULL", "INSERT INTO spike_t (id,nn) VALUES ('1',NULL)"], "e-fk": ["FOREIGN KEY", "INSERT INTO spike_child (id,pid) VALUES (9,999)"],
	"e-raise": ["RAISE(ABORT)", "INSERT INTO spike_w VALUES ('x',1)", undefined, [["CREATE TRIGGER spike_tr BEFORE INSERT ON spike_w BEGIN SELECT RAISE(ABORT,'mine'); END"]]],
	"e-syntax": ["syntax", "SELEC 1"], "e-notable": ["no such table", "SELECT * FROM spike_nope"], "e-nocol": ["no such column", "SELECT nope FROM spike_t"], "e-dupcol": ["duplicate column", "ALTER TABLE spike_w ADD COLUMN v INTEGER"],
	"e-begin": ["BEGIN", "BEGIN"], "e-mismatch": ["rowid mismatch", "INSERT INTO spike_child (id) VALUES ('abc')"], "e-params": ["101 params", `SELECT ${Array(101).fill("?").join("+")} AS a`, Array(101).fill(1)],
};

// ── Side by side ────────────────────────────────────────────────────────────
const errOut = (e) => ({ error: e.shown ?? { code: e.code, errcode: e.errcode, message: e.message } });
const brief = (o) => {
	if (o === null) return "(not run)";
	if (Array.isArray(o)) return o.map(brief).join(" ;; ");
	if (o.error) return `ERROR ${JSON.stringify(o.error)}`;
	const m = o.meta;
	return `${JSON.stringify(o.results)} | changes=${m.changes} last=${m.last_row_id}${m.rows_read === undefined ? "" : ` read=${m.rows_read} wrote=${m.rows_written}`}`;
};
const resultOf = (o) => JSON.stringify(o?.error ? "error" : Array.isArray(o) ? o.map((x) => x.results) : o?.results);
const metaOf = (o) => JSON.stringify(o?.error || Array.isArray(o) ? null : [o?.meta.changes, o?.meta.last_row_id]);
async function compare([name, sql, params], raw, norm) {
	const side = (db, n) => { try { return local(db, sql, params, n); } catch (e) { return errOut(e); } };
	const l = side(raw.db, false), m = side(norm.db, true);
	let d = null, fatal = null;
	if (!LOCAL) try { d = await d1(sql, params); } catch (e) { if (e instanceof Stop) throw e; d = errOut(e); fatal = e; }
	const v = d === null ? "" : ` rows:${resultOf(d) === resultOf(m) ? "same" : "DIFF"} meta:${metaOf(d) === metaOf(m) ? "same" : "DIFF"}`;
	console.log(`\n## ${name}${v}\n   D1   ${brief(d)}\n   raw  ${brief(l)}\n   norm ${brief(m)}`);
	return fatal;
}
// `one` creates only the tables its own statements name (a child needs its parent).
function setupFor(probe) {
	if (!probe) return SETUP;
	const text = [probe[1], ...(probe[3] ?? []).map((x) => x[0])].join(" ");
	const need = TABLES.filter((t) => new RegExp(`\\b${t}\\b`).test(text));
	if (need.includes("spike_child")) need.push("spike_parent");
	if (need.includes("spike_parent")) need.push("spike_log");
	return SETUP.filter((s) => need.some((t) => s.startsWith(`CREATE TABLE ${t} `) || s.includes(` ON ${t} BEGIN`)));
}
async function setup(raw, norm, probe) {
	for (const [sql, p] of [...setupFor(probe).map((s) => [s]), ...(probe?.[3] ?? [])]) {
		local(raw.db, sql, p, false);
		local(norm.db, sql, p, true);
		if (!LOCAL) await d1(sql, p);
	}
}
/** Drops only the tables of this spike that exist; D1's own list is read first, so a clean base costs one call. */
async function dropAll() {
	const got = new Set((await d1("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'spike\\_%' ESCAPE '\\'")).results.map((r) => r.name));
	for (const t of TABLES) if (got.has(t)) await d1(`DROP TABLE ${t}`);
	return got.size;
}
async function cleanup() {
	if (LOCAL) return;
	if ((await dropAll()) === 0) return;
	const left = await d1("SELECT name FROM sqlite_master WHERE name LIKE 'spike\\_%' ESCAPE '\\'");
	console.log(`\ncleanup: spike_ objects left = ${left.results.length}`);
	if (left.results.length > 0) process.exitCode = 4;
}

if (cmd === "list") { console.log(Object.keys(RISKY).join("\n")); process.exit(0); }
if (cmd === "spent") {
	const [r, w] = [id, arg2].map(Number);
	if (![r, w].every((n) => Number.isSafeInteger(n) && n >= 0) || id === undefined || arg2 === undefined) { console.error("usage: spent <read> <written>"); process.exit(2); }
	save({ ...load(), otherRead: r, otherWritten: w });
	console.log(`budget today: ${JSON.stringify(load())}`);
	process.exit(0);
}
if (!["run", "one", "cleanup"].includes(cmd) || (cmd === "one" && !RISKY[id])) { console.error("usage: run | one <id> | cleanup | spent <read> <written> | list  [--local]"); process.exit(2); }
if (!LOCAL) for (const k of ["CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "D1_DATABASE_ID"]) if (!env[k]) { console.error(`missing ${k}`); process.exit(2); }

const raw = openLocal(), norm = openLocal();
if (cmd === "run") console.log(`node ${process.version} sqlite ${process.versions.sqlite} ${LOCAL ? "(local only)" : ""}`);
let code = 0;
try {
	// Never over leftovers of a previous process (one that met a refusal stops without cleaning).
	if (!LOCAL) await dropAll();
	if (cmd === "cleanup" && !LOCAL) {
		const left = await d1("SELECT count(*) n FROM sqlite_master WHERE name LIKE 'spike\\_%' ESCAPE '\\'");
		console.log(`cleanup: spike_ objects left = ${left.results[0].n}`);
		if (left.results[0].n > 0) code = 4;
	}
	else if (cmd !== "cleanup") {
		await setup(raw, norm, cmd === "one" ? RISKY[id] : undefined);
		let fatal = null;
		for (const p of cmd === "run" ? SAFE : [RISKY[id]]) {
			fatal = await compare(p, raw, norm);
			if (fatal) break;
		}
		if (fatal || stopped) {
			console.log(`\nstopped on a refusal (7500=${fatal?.is7500 === true}); nothing else was sent, spike_ tables left in place`);
			code = cmd === "one" && fatal?.refusal ? 0 : 3;
		} else await cleanup();
	}
} catch (e) {
	console.log(`\nSTOP: ${e.shown ? JSON.stringify(e.shown) : e.message}`);
	code = 3;
} finally {
	if (!LOCAL) console.log(`budget today: ${JSON.stringify(load())}`);
	for (const x of [raw, norm]) { x.db.close(); rmSync(x.dir, { recursive: true, force: true }); }
}
process.exit(code || process.exitCode || 0);
