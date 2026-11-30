// 4C / T0 point 3 — errors node:sqlite really gives, and whether the statement was in fact applied. Throwaway.
//   errors.sh runs it (builds iofault.so, tmpfs in /dev/shm).
// For every failure: what the failing call reports; what the SAME connection sees next; and what a fresh process
// sees after this one is SIGKILLed with no close (the crash that follows, WAL recovered from disk).
import { DatabaseSync } from "node:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
const self = new URL(import.meta.url).pathname;
const open = (p) => { const d = new DatabaseSync(p); d.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=200"); return d; };
const E = (f) => { try { const r = f(); return { ok: true, r }; } catch (e) { return { name: e.constructor.name, code: e.code, errcode: e.errcode, errstr: e.errstr, message: e.message }; } };
const schema = "CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY, n INTEGER CHECK (n<10), u TEXT UNIQUE, nn TEXT NOT NULL DEFAULT 'x', pad BLOB); CREATE TABLE IF NOT EXISTS c (id INTEGER PRIMARY KEY, t TEXT REFERENCES t(id), td TEXT REFERENCES t(id) DEFERRABLE INITIALLY DEFERRED)";
const has = (db, id) => { const r = E(() => db.prepare("SELECT count(*) c FROM t WHERE id=?").get(id).c); return r.ok ? (r.r === 1 ? "applied" : "absent") : `read error ${r.errcode ?? r.code}`; };
const arm = (s) => (s ? fs.writeFileSync(process.env.IOFAULT_ARM, s) : fs.rmSync(process.env.IOFAULT_ARM, { force: true }));

const [, , scenario, dir] = process.argv;
const path = dir && join(dir, "db.sqlite");
const out = (o) => fs.writeSync(1, `${JSON.stringify(o)}\n`);
const fill = (leave) => { // real ENOSPC: fill the tmpfs, leaving `leave` bytes
	const f = fs.openSync("/dev/shm/4c-filler", "w"); const b = Buffer.alloc(65536);
	try { for (;;) if (fs.writeSync(f, b) < b.length) break; } catch (e) { if (e.code !== "ENOSPC") throw e; }
	for (const small of [4096]) try { for (;;) if (fs.writeSync(f, b, 0, small) < small) break; } catch {}
	if (leave) fs.ftruncateSync(f, Math.max(0, fs.fstatSync(f).size - leave));
	fs.closeSync(f);
};
const unfill = () => fs.rmSync("/dev/shm/4c-filler", { force: true });

// Each: prepares, makes the failing call, returns {call, sameConn}. id 'X' is the row whose fate we ask about.
const ins = (db, n = 10) => E(() => db.prepare("INSERT INTO t (id,pad) VALUES ('X', zeroblob(?))").run(n).changes);
const io = (armStr, n, kind = "run") => (db) => { arm(armStr); const call = kind === "get" ? E(() => db.prepare("INSERT INTO t (id,pad) VALUES ('X', zeroblob(?)) RETURNING id").get(n)) : kind === "all" ? E(() => db.prepare("INSERT INTO t (id,pad) VALUES ('X', zeroblob(?)) RETURNING id").all(n)) : ins(db, n); arm(); return call; };
const S = {
	"constraint-unique": (db) => { db.exec("INSERT INTO t (id,u) VALUES ('a','a')"); return E(() => db.prepare("INSERT INTO t (id,u) VALUES ('X','a')").run()); },
	"constraint-fk-deferred-in-autocommit": (db) => E(() => db.prepare("INSERT INTO c (td) VALUES ('nope')").run()),
	"constraint-fk-deferred-at-COMMIT": (db) => { db.exec("BEGIN; INSERT INTO t (id) VALUES ('X'); INSERT INTO c (td) VALUES ('nope')"); const r = E(() => db.exec("COMMIT")); out({ note: "isTransaction after failed COMMIT", v: db.isTransaction }); return r; },
	"multi-row-second-fails": (db) => E(() => db.prepare("INSERT INTO t (id,n) VALUES ('X',1),('Y',99)").run()),
	"multi-row-OR-FAIL": (db) => E(() => db.prepare("INSERT OR FAIL INTO t (id,n) VALUES ('X',1),('Y',99)").run()),
	"bind-boolean": (db) => E(() => db.prepare("INSERT INTO t (id,n) VALUES ('X',?)").run(true)),
	"toobig": (db) => E(() => db.prepare("INSERT INTO t (id,pad) VALUES ('X',zeroblob(2000000000))").run()),
	"RETURNING-int-too-big(.all)": (db) => E(() => db.prepare("INSERT INTO t (id) VALUES ('X') RETURNING 9007199254740993 AS v").all()),
	"RETURNING-int-too-big(.get)": (db) => E(() => db.prepare("INSERT INTO t (id) VALUES ('X') RETURNING 9007199254740993 AS v").get()),
	"RETURNING-.iterate-first-only": (db) => E(() => { const it = db.prepare("INSERT INTO t (id) VALUES ('X') RETURNING id").iterate(); return it.next().value.id; }),
	"run()-with-RETURNING": (db) => E(() => db.prepare("INSERT INTO t (id) VALUES ('X') RETURNING id").run().changes),
	"busy-other-writer": (db) => { const o = open(path); o.exec("BEGIN IMMEDIATE"); const r = ins(db); o.exec("ROLLBACK"); o.close(); return r; },
	"busy-snapshot(read txn upgraded)": (db) => { const o = open(path); db.exec("BEGIN"); db.prepare("SELECT count(*) FROM t").get(); o.exec("INSERT INTO t (id) VALUES ('o')"); o.close(); const r = ins(db); db.exec("ROLLBACK"); return r; },
	"readonly-connection": () => { const o = new DatabaseSync(path, { readOnly: true }); const r = ins(o); o.close(); return r; },
	"closed-connection": () => { const o = open(path); o.close(); return ins(o); },
	"full-max_page_count": (db) => { db.exec("PRAGMA max_page_count=8"); return ins(db, 200000); },
	"ENOSPC-tmpfs-nothing-left": (db) => { fill(0); const r = ins(db, 300000); out({ statfs_free: fs.statfsSync("/dev/shm").bavail * 4096 }); unfill(); return r; },
	"ENOSPC-tmpfs-partial-64K-left": (db) => { fill(65536); const r = ins(db, 300000); unfill(); return r; },
	"ENOSPC-tmpfs-in-explicit-COMMIT": (db) => { db.exec("BEGIN"); db.prepare("INSERT INTO t (id,pad) VALUES ('X',zeroblob(300000))").run(); fill(0); const r = E(() => db.exec("COMMIT")); out({ note: "isTransaction after failed COMMIT", v: db.isTransaction }); unfill(); return r; },
	"ENOSPC-tmpfs-only-at-autocheckpoint": (db) => { // the WAL already has its space (an earlier checkpoint left it long); the db file must grow during the checkpoint the commit triggers
		db.exec("PRAGMA wal_autocheckpoint=0"); for (let i = 0; i < 5; i++) db.prepare("INSERT INTO t (id,pad) VALUES (?, zeroblob(1000000))").run(`p${i}`); db.exec("DELETE FROM t"); db.exec("PRAGMA wal_checkpoint(PASSIVE)"); db.exec("VACUUM"); db.exec("PRAGMA wal_checkpoint(RESTART)"); db.exec("PRAGMA wal_autocheckpoint=1");
		const before = { db: fs.statSync(path).size, wal: fs.statSync(`${path}-wal`).size }; fill(0); const r = ins(db, 2000000); const cp = E(() => db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get()); out({ before, after: { db: fs.statSync(path).size, wal: fs.statSync(`${path}-wal`).size }, checkpointAsked: cp }); unfill(); return r; },
	"EIO-write-wal-first-frame": io("write 5 0 -wal", 10),
	"EIO-write-wal-mid (3 frames pass)": io("write 5 6 -wal", 300000),
	"EIO-fsync-wal-at-commit .run": io("sync 5 0 -wal", 10),
	"EIO-fsync-wal-at-commit .all RETURNING": io("sync 5 0 -wal", 10, "all"),
	"EIO-fsync-wal-at-commit .get RETURNING": io("sync 5 0 -wal", 10, "get"),
	"ENOSPC-fsync-wal-at-commit (delayed allocation)": io("sync 28 0 -wal", 10),
	"EIO-fsync-wal, then next write on same connection": (db) => { const r = io("sync 5 0 -wal", 10)(db); out({ nextWrite: E(() => db.prepare("INSERT INTO t (id) VALUES ('Z')").run().changes), Z: has(db, "Z"), X: has(db, "X") }); return r; },
	"EIO-read-db": (db) => { const big = "x".repeat(10); for (let i = 0; i < 50; i++) db.prepare("INSERT INTO t (id,pad) VALUES (?, zeroblob(4000))").run(big + i); db.exec("PRAGMA wal_checkpoint(TRUNCATE); PRAGMA shrink_memory"); const o = new DatabaseSync(path); o.prepare("SELECT 1").get(); arm("read 5 0 db.sqlite"); const r = E(() => o.prepare("SELECT count(*), sum(length(pad)) FROM t").get()); arm(); o.close(); return r; },
	"EIO-fsync-db-at-checkpoint (autocheckpoint=1)": (db) => { db.exec("PRAGMA wal_autocheckpoint=1"); arm("sync 5 0 db.sqlite"); const r = ins(db, 10); const cp = E(() => db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()); arm(); out({ checkpointAsked: cp }); return r; },
	"EROFS/readonly file (dir 0555, file 0444, new process)": () => { const d2 = join(dir, "ro"); fs.mkdirSync(d2); fs.copyFileSync(path, join(d2, "db.sqlite")); fs.chmodSync(join(d2, "db.sqlite"), 0o444); fs.chmodSync(d2, 0o555); const r = E(() => { const o = new DatabaseSync(join(d2, "db.sqlite")); return o.prepare("INSERT INTO t (id) VALUES ('X')").run().changes; }); fs.chmodSync(d2, 0o755); return r; },
	"cantopen (no dir)": () => E(() => new DatabaseSync(join(dir, "no/such/db"))),
	"open a missing file (default options)": () => { const p = join(dir, "missing.sqlite"); const r = E(() => { new DatabaseSync(p).close(); return 0; }); return { ...r, createdOnDisk: fs.existsSync(p) }; },
	"notadb": () => { const p = join(dir, "bad.sqlite"); fs.writeFileSync(p, "not a database at all ".repeat(400)); return E(() => new DatabaseSync(p).prepare("SELECT * FROM sqlite_master").all()); },
	"corrupt page": (db) => { for (let i = 0; i < 50; i++) db.prepare("INSERT INTO t (id,pad) VALUES (?, zeroblob(3000))").run(`k${i}`); db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); db.close(); const f = fs.openSync(path, "r+"); fs.writeSync(f, Buffer.alloc(4096, 0xab), 0, 4096, 4096); fs.closeSync(f); const o = new DatabaseSync(path); return { ...ins(o), read: E(() => o.prepare("SELECT count(*) FROM t").get()) }; },
	"interrupted (not exposed)": () => ({ interruptMethod: typeof DatabaseSync.prototype.interrupt }),
};

if (!scenario) {
	const rows = [];
	for (const s of Object.keys(S)) {
		const d = fs.mkdtempSync("/dev/shm/4c-");
		const r = spawnSync(process.execPath, ["--disable-warning=ExperimentalWarning", self, s, d], { encoding: "utf8", env: { ...process.env, LD_PRELOAD: process.env.IOFAULT_SO, IOFAULT_MATCH: d, IOFAULT_ARM: "/tmp/4c-arm" } });
		fs.rmSync("/dev/shm/4c-filler", { force: true });
		console.log(`\n## ${s}`);
		for (const l of r.stdout.trim().split("\n")) console.log(`   ${l}`);
		if (r.signal !== "SIGKILL") console.log(`   !! process ended ${r.status} ${r.stderr.slice(0, 400)}`);
		const post = (() => { try { const db = new DatabaseSync(join(d, "db.sqlite")); return { X: has(db, "X"), integrity: E(() => db.prepare("PRAGMA integrity_check(2)").all().map((x) => x.integrity_check).join("; ").slice(0, 90)).r }; } catch (e) { return { openError: e.message }; } })();
		console.log(`   after SIGKILL + new process: ${JSON.stringify(post)}`);
		fs.rmSync(d, { recursive: true, force: true });
	}
} else {
	let db = open(path); db.exec(schema); db.exec("INSERT INTO t (id) VALUES ('seed')");
	out({ call: S[scenario](db) });
	out({ sameConnection: E(() => has(db, "X")).r, integrity: E(() => db.prepare("PRAGMA quick_check(1)").get().quick_check).r });
	process.kill(process.pid, "SIGKILL");
}
