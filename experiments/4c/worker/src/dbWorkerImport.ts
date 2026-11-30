import { parentPort, workerData } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
interface Req { id: number; sql: string; params: unknown[] }
const db = new DatabaseSync((workerData as { path: string }).path);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
parentPort!.on("message", (m: Req) => {
	try {
		parentPort!.postMessage({ id: m.id, rows: db.prepare(m.sql).all(...(m.params as never[])) });
	} catch (e) {
		const x = e as Error & { code?: string; errcode?: number };
		parentPort!.postMessage({ id: m.id, raw: e, plain: { message: x.message, code: x.code, errcode: x.errcode } });
	}
});
void db;
parentPort!.postMessage({ ready: process.versions.sqlite });
