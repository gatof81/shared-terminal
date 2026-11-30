import { DatabaseSync } from "node:sqlite";
const d = new DatabaseSync(":memory:"); d.exec("CREATE TABLE t (a TEXT)");
d.prepare("INSERT INTO t VALUES (?)").run("a\u0000b");
console.log(process.version, "sqlite", process.versions.sqlite, d.prepare("SELECT a, length(a) len, length(CAST(a AS BLOB)) bytes, hex(a) hex, json_quote(a) jq, CAST(a AS BLOB) b FROM t").all());
