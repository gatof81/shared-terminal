import { parentPort, workerData } from "node:worker_threads";
// Neither require (undefined when Node itself strips this .ts: it runs as ESM) nor a typed import (@types/node 20 has no node:sqlite).
interface Sqlite { DatabaseSync: new (p: string) => { exec(s: string): void; prepare(s: string): { all(...p: unknown[]): unknown[] } } }
const { DatabaseSync } = (process as unknown as { getBuiltinModule(n: string): Sqlite }).getBuiltinModule("node:sqlite");
interface Req { id: number; sql: string; params: unknown[] }
const db = new DatabaseSync((workerData as { path: string }).path);
db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000");
parentPort!.on("message", (m: Req) => {
	try {
		parentPort!.postMessage({ id: m.id, rows: db.prepare(m.sql).all(...m.params) });
	} catch (e) {
		const x = e as Error & { code?: string; errcode?: number };
		parentPort!.postMessage({ id: m.id, raw: e, plain: { message: x.message, code: x.code, errcode: x.errcode } });
	}
});
parentPort!.postMessage({ ready: process.versions.sqlite });
