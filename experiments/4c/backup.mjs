// 4C / T0 point 5 — backup() from a second, read-only connection while a worker writes without pause. Throwaway.
import { backup, DatabaseSync } from "node:sqlite";
import { execFileSync, fork, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
if (process.argv[2] === "writer") {
	const db = new DatabaseSync(process.argv[3]); db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON");
	const pause = Number(process.argv[4]); const ins = db.prepare("INSERT INTO m (body) VALUES (?)"), ev = db.prepare("INSERT INTO e (mid) VALUES (?)"); const pair = () => { db.exec("BEGIN"); const id = ins.run("y".repeat(1500)).lastInsertRowid; ev.run(id); db.exec("COMMIT"); };
	let n = 0, worst = 0, stop = false; process.on("message", () => { stop = true; });
	(function go() { if (stop) { process.send({ n, worst, wal: fs.statSync(`${process.argv[3]}-wal`).size }); return process.disconnect(); } const t = performance.now(); pair(); n++; worst = Math.max(worst, performance.now() - t); pause ? setTimeout(go, pause) : setImmediate(go); })();
} else {
	const dir = fs.mkdtempSync(process.argv[2] ?? "/tmp/4c-bk-"); const src = join(dir, "db.sqlite");
	const seed = new DatabaseSync(src); seed.exec("PRAGMA journal_mode=WAL; CREATE TABLE m (id INTEGER PRIMARY KEY, body TEXT); CREATE TABLE e (id INTEGER PRIMARY KEY, mid INTEGER NOT NULL REFERENCES m(id)); BEGIN");
	for (let i = 0; i < 12000; i++) { seed.prepare("INSERT INTO m (body) VALUES (?)").run("x".repeat(1500)); seed.prepare("INSERT INTO e (mid) VALUES (last_insert_rowid())").run(); } seed.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)"); seed.close();
	console.log(`node ${process.version} sqlite ${process.versions.sqlite}; source ${(fs.statSync(src).size / 1e6).toFixed(1)} MB on ${fs.statfsSync(dir).type.toString(16)}`);
	const VARIANTS = [["default rate (100 pages), writer flat out", 0, {}, false], ["default rate, writer every 20 ms", 20, {}, false], ["rate 1e9 (one step), writer flat out", 0, { rate: 1e9 }, false], ["rate -1, writer flat out", 0, { rate: -1 }, false], ["default rate + BEGIN held on the ro connection, writer flat out", 0, {}, true], ["VACUUM INTO (read-only connection), writer flat out", 0, "vacuum", false]];
	// One process per variant: an unfinished backup must not share its files with the next one.
	if (process.argv[3] === undefined) { fs.rmSync(dir, { recursive: true, force: true }); for (const i of VARIANTS.keys()) { const r = spawnSync(process.execPath, [new URL(import.meta.url).pathname, process.argv[2] ?? "/tmp/4c-bk-", String(i)], { encoding: "utf8" }); console.log(r.stdout + r.stderr); } process.exit(0); }
	for (const [name, pause, opts, snap] of [VARIANTS[Number(process.argv[3])]]) {
		const w = fork(new URL(import.meta.url).pathname, ["writer", src, String(pause)]); await new Promise((r) => setTimeout(r, 600));
		const ro = new DatabaseSync(src, { readOnly: true }); ro.exec("PRAGMA busy_timeout=5000");
		const before = ro.prepare("SELECT max(id) x FROM m").get().x; if (snap) { ro.exec("BEGIN"); ro.prepare("SELECT count(*) FROM m").get(); }
		const dst = join(dir, `copy.sqlite`); const t = performance.now(); let steps = 0, maxLag = 0, lastTick = performance.now(); const iv = setInterval(() => { maxLag = Math.max(maxLag, performance.now() - lastTick - 5); lastTick = performance.now(); }, 5); let r, timer;
		let maxCopied = 0, back = 0, prev = 1e9;
		try { r = opts === "vacuum" ? (ro.exec(`VACUUM INTO '${dst}'`), "ok") : await Promise.race([backup(ro, dst, { ...opts, progress: ({ totalPages, remainingPages }) => { steps++; if (remainingPages > prev) back++; prev = remainingPages; maxCopied = Math.max(maxCopied, totalPages - remainingPages); } }), new Promise((_, no) => { timer = setTimeout(() => no(new Error("NOT FINISHED after 10 s")), 10000); })]); } catch (e) { r = `${e.code ?? ""} ${e.message}`; }
		clearTimeout(timer); clearInterval(iv); maxLag = Math.max(maxLag, performance.now() - lastTick - 5); const ms = performance.now() - t;
		const got = new Promise((res) => w.once("message", res)); w.send("stop"); const writer = await got;
		console.log(`\n## ${name}\n   result ${r}; ${ms.toFixed(0)} ms; progress calls ${steps}, restarts seen ${back}; event loop blocked ≤ ${maxLag.toFixed(0)} ms; writer: ${writer.n} txns, worst ${writer.worst.toFixed(1)} ms, wal ${(writer.wal / 1e6).toFixed(1)} MB`);
		if (!String(r).includes("NOT FINISHED")) { const aside = fs.readdirSync(dir).filter((f) => f.startsWith("copy.sqlite")); const c = new DatabaseSync(dst, { readOnly: true }); console.log(`   copy: files ${aside}; integrity ${c.prepare("PRAGMA integrity_check").get().integrity_check}; fk violations ${c.prepare("PRAGMA foreign_key_check").all().length}; m=${c.prepare("SELECT count(*) c FROM m").get().c} e=${c.prepare("SELECT count(*) c FROM e").get().c} (source had ${before} at the start); journal_mode ${c.prepare("PRAGMA journal_mode").get().journal_mode}`); c.close(); console.log(`   files left after closing the copy: ${fs.readdirSync(dir).filter((f) => f.startsWith("copy.sqlite"))}`);
			const py = execFileSync("python3", ["-I", "-c", "import sqlite3,sys;c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro&immutable=1',uri=True);print(sqlite3.sqlite_version,c.execute('pragma integrity_check').fetchone()[0])", dst], { encoding: "utf8" }).trim(); console.log(`   host python: ${py}`);
			ro.close(); } else { console.log(`   copied at most ${maxCopied} pages`); process.exitCode = 0; console.log("   (pending backup abandoned with its connection)"); }
		await new Promise((r2) => setTimeout(r2, 200)); for (const f of fs.readdirSync(dir).filter((f) => f.startsWith("copy.sqlite"))) fs.rmSync(join(dir, f));
	}
	// read-only open with nobody else connected
	const x = new DatabaseSync(src, { readOnly: true }); console.log("\n## read-only connection alone, WAL base:", x.prepare("SELECT count(*) c FROM m").get().c > 0 ? "opens" : "?", fs.readdirSync(dir)); x.close(); console.log("   after close:", fs.readdirSync(dir));
	fs.rmSync(dir, { recursive: true, force: true }); process.exit(0);
}
