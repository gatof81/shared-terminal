import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker, type WorkerOptions } from "node:worker_threads";
export function file(name: string): string {
	const js = join(__dirname, `${name}.js`);
	return existsSync(js) ? js : join(__dirname, `${name}.ts`); // dist has the .js, src only the .ts
}
export function start(name: string, opts: WorkerOptions = {}): Promise<{ w: Worker; ready: string }> {
	return new Promise((res, rej) => {
		const w = new Worker(file(name), opts);
		w.once("message", (m: { ready: string }) => res({ w, ready: m.ready }));
		w.once("error", rej);
	});
}
export async function check(path: string): Promise<string> {
	const { w, ready } = await start("dbWorker", { workerData: { path } });
	const ask = (sql: string, params: unknown[] = []) => new Promise<any>((r) => { w.once("message", r); w.postMessage({ id: 1, sql, params }); });
	await ask("CREATE TABLE IF NOT EXISTS t (a UNIQUE)");
	const ins = await ask("INSERT INTO t VALUES (?) RETURNING a", [BigInt(7)]).catch(String);
	const dup = await ask("INSERT INTO t VALUES (?)", [BigInt(7)]);
	await w.terminate();
	return JSON.stringify({ sqlite: ready, file: file("dbWorker").split("/").slice(-2).join("/"), row: ins.rows, proto: ins.rows && Object.getPrototypeOf(ins.rows[0]) === Object.prototype, errAcrossThread: { isError: dup.raw instanceof Error, code: dup.raw?.code, errcode: dup.raw?.errcode }, plain: dup.plain }, (_, v) => (typeof v === "bigint" ? Number(v) : v));
}
