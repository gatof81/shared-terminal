// 4C / T0 point 6 — can the restore tell that somebody has the base open? Throwaway.
// Holder = another process (or thread) in each state; guard = the proposed check, in its own process.
import { DatabaseSync } from "node:sqlite";
import { fork, spawnSync } from "node:child_process";
import { Worker, isMainThread, workerData } from "node:worker_threads";
import * as fs from "node:fs";
import { join } from "node:path";
const self = new URL(import.meta.url).pathname;
const PR = "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000";
const E = (f) => { try { return f(); } catch (e) { return { errcode: e.errcode ?? e.code, message: e.message }; } };
const holders = {
	"nobody": null,
	"idle writer (pragmas + one write done)": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (1)"); return d; },
	"opened, pragmas that do not read, no statement": (p) => { const d = new DatabaseSync(p); d.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000"); return d; },
	"opened, no statement at all": (p) => new DatabaseSync(p),
	"opened + journal_mode=WAL only (PR1's pragmas)": (p) => { const d = new DatabaseSync(p); d.exec(PR); return d; },
	"read-only, one read done": (p) => { const d = new DatabaseSync(p, { readOnly: true }); d.prepare("SELECT count(*) FROM t").get(); return d; },
	"read transaction open": (p) => { const d = new DatabaseSync(p); d.exec("BEGIN"); d.prepare("SELECT count(*) FROM t").get(); return d; },
	"write transaction open": (p) => { const d = new DatabaseSync(p); d.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES (2)"); return d; },
	"idle writer whose process then read the file with fs (sha256, copy…)": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (3)"); fs.readFileSync(p); return d; },
	"idle writer in a Worker; the main thread read the file with fs": "worker-fs",
	"idle writer in a Worker": "worker",
	"idle writer that had a SECOND connection of its own and closed it": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (4)"); const b = new DatabaseSync(p, { readOnly: true }); b.prepare("SELECT 1 FROM t").get(); b.close(); return d; },
	"idle writer whose process then read db, -wal AND -shm with fs": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (8)"); for (const x of ["", "-wal", "-shm"]) fs.readFileSync(p + x); return d; },
	"SIGSTOPped writer": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (5)"); return d; },
	"killed (-9) writer: only its -wal/-shm remain": (p) => { const d = new DatabaseSync(p); d.exec(PR); d.exec("INSERT INTO t VALUES (6)"); return d; },
};
if (!isMainThread) { const d = new DatabaseSync(workerData); d.exec(PR); d.exec("INSERT INTO t VALUES (7)"); globalThis.keep = d; setInterval(() => {}, 1e6); (await import("node:worker_threads")).parentPort.postMessage("ready"); }
else if (process.argv[2] === "hold") {
	const [, , , name, p] = process.argv; const h = holders[name];
	if (typeof h === "string") { const w = new Worker(self, { workerData: p }); w.once("message", () => { if (h === "worker-fs") fs.readFileSync(p); process.send("ready"); }); }
	else { globalThis.keep = h(p); setInterval(() => {}, 1e6); process.send("ready"); }
} else if (process.argv[2] === "guard") {
	const p = process.argv[3], d = new DatabaseSync(p); d.exec("PRAGMA busy_timeout=300");
	const ck = E(() => d.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get()); const jm = E(() => d.prepare("PRAGMA journal_mode=DELETE").get()); const ex = E(() => { d.exec("BEGIN EXCLUSIVE"); return "got it"; });
	const verdict = jm.journal_mode === "delete" && ex === "got it" ? "FREE" : "IN USE";
	console.log(JSON.stringify({ checkpoint: ck, journal_mode: jm, beginExclusive: ex, verdict }));
	process.exit(0);
} else if (process.argv[2] === "late") { // somebody arrives while the guard holds BEGIN EXCLUSIVE
	const p = process.argv[3]; const d = new DatabaseSync(p); d.exec("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE"); const r = spawnSync(process.execPath, ["-e", `const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync(${JSON.stringify(p)});try{d.exec("PRAGMA busy_timeout=300;PRAGMA journal_mode=WAL");console.log('ENTERED')}catch(e){console.log('refused',e.errcode,e.message)}try{console.log(d.prepare('SELECT count(*) c FROM t').get())}catch(e){console.log('read refused',e.errcode)}`], { encoding: "utf8" }); console.log(r.stdout.trim().replace(/\n/g, "; "));
	fs.copyFileSync(p, `${p}.new`); fs.rmSync(`${p}-wal`, { force: true }); fs.rmSync(`${p}-shm`, { force: true }); fs.renameSync(`${p}.new`, p); const o = new DatabaseSync(p); o.exec(PR); console.log("after the rename a new connection opens the NEW file:", o.prepare("SELECT count(*) c FROM t").get().c >= 0); process.exit(0);
} else {
	console.log(`node ${process.version} sqlite ${process.versions.sqlite}`);
	for (const name of Object.keys(holders)) {
		const dir = fs.mkdtempSync("/tmp/4c-rg-"), p = join(dir, "db.sqlite"); const s = new DatabaseSync(p); s.exec(`${PR}; CREATE TABLE t (a)`); s.close();
		let k; if (holders[name]) { k = fork(self, ["hold", name, p]); await new Promise((r) => k.once("message", r)); if (name.startsWith("SIGSTOP")) k.kill("SIGSTOP"); if (name.startsWith("killed")) { k.kill("SIGKILL"); await new Promise((r) => k.once("exit", r)); } }
		const files = fs.readdirSync(dir).join(" "); const g = spawnSync(process.execPath, [self, "guard", p], { encoding: "utf8" });
		const locks = k ? fs.readFileSync("/proc/locks", "utf8").split("\n").filter((l) => l.includes(` ${k.pid} `)).map((l) => { const ino = Number(l.split(":").at(-1).split(" ")[0]); const f = fs.readdirSync(dir).find((x) => fs.statSync(join(dir, x)).ino === ino); return f && `${f} ${l.split(/\s+/).slice(1, 4).join(" ")} ${l.split(":").at(-1)}`; }).filter(Boolean) : [];
		const lsof = k && k.exitCode === null && k.signalCode === null ? fs.readdirSync(`/proc/${k.pid}/fd`).some((f) => E(() => fs.readlinkSync(`/proc/${k.pid}/fd/${f}`)) === p) : false;
		console.log(`\n## ${name}\n   files: ${files}\n   ${g.stdout.trim() || g.stderr}\n   /proc/locks of the holder after the guard: ${JSON.stringify(locks)}\n   /proc fd scan sees the file open: ${lsof}`);
		k?.kill("SIGKILL"); fs.rmSync(dir, { recursive: true, force: true });
	}
	const dir = fs.mkdtempSync("/tmp/4c-rg-"), p = join(dir, "db.sqlite"); const s = new DatabaseSync(p); s.exec(`${PR}; CREATE TABLE t (a)`); s.close();
	console.log(`\n## late arrival while the guard keeps BEGIN EXCLUSIVE\n   ${spawnSync(process.execPath, [self, "late", p], { encoding: "utf8" }).stdout.trim().replace(/\n/g, "\n   ")}`);
	fs.writeFileSync(p, "garbage ".repeat(2000)); fs.rmSync(`${p}-wal`, { force: true }); console.log(`\n## the installed base is not a database\n   ${spawnSync(process.execPath, [self, "guard", p], { encoding: "utf8" }).stdout.trim()}`);
	process.exit(0);
}
