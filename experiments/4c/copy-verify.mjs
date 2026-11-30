// Verifying the copy without leaving -wal/-shm beside it.
import { DatabaseSync, backup } from "node:sqlite"; import * as fs from "node:fs"; import { createHash } from "node:crypto";
const dir = fs.mkdtempSync("/tmp/4c-cv-"); const s = new DatabaseSync(`${dir}/a`); s.exec("PRAGMA journal_mode=WAL; CREATE TABLE t(a); INSERT INTO t VALUES (1)");
const ro = new DatabaseSync(`${dir}/a`, { readOnly: true }); await backup(ro, `${dir}/b`, { rate: -1 });
const sha = () => createHash("sha256").update(fs.readFileSync(`${dir}/b`)).digest("hex").slice(0, 12); const ls = () => fs.readdirSync(dir).filter((x) => x.startsWith("b")).join(" ");
console.log("copy", ls(), sha(), "write/read version bytes", [...fs.readFileSync(`${dir}/b`).subarray(18, 20)]);
let c = new DatabaseSync(`${dir}/b`); console.log("to DELETE:", c.prepare("PRAGMA journal_mode=DELETE").get().journal_mode, c.prepare("PRAGMA integrity_check").get().integrity_check); c.close(); console.log("after", ls(), sha());
c = new DatabaseSync(`${dir}/b`, { readOnly: true }); console.log("read-only check:", c.prepare("PRAGMA integrity_check").get().integrity_check); c.close(); console.log("after", ls(), sha());
try { c = new DatabaseSync(`file:${dir}/a?mode=ro&immutable=1`, { readOnly: true }); console.log("URI immutable opens:", c.prepare("SELECT count(*) c FROM sqlite_master").get().c); } catch (e) { console.log("URI immutable:", e.message); }
try { c = new DatabaseSync(new URL(`file://${dir}/nope?mode=rw`)); console.log("URL mode=rw on a missing file: opened"); } catch (e) { console.log("URL mode=rw on a missing file:", e.errcode, e.message, "created:", fs.existsSync(`${dir}/nope`)); }
