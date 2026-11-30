import { mkdtempSync } from "node:fs";
import { check, start } from "./db.js";
const path = process.env.DBP ?? `${mkdtempSync("/tmp/4c-w-")}/x`;
void (async () => {
	console.log("execArgv", JSON.stringify(process.execArgv));
	console.log("self-contained worker:", await check(path).catch((e) => `FAIL ${e.message.split("\n")[0]}`));
	console.log("worker with ./dep.js import:", await start("dbWorkerImports").then((x) => { void x.w.terminate(); return x.ready; }, (e) => `FAIL ${e.message.split("\n")[0]}`));
	console.log("worker with ./dep.js import + execArgv tsx:", await start("dbWorkerImports", { execArgv: ["--import", "tsx"] }).then((x) => { void x.w.terminate(); return x.ready; }, (e) => `FAIL ${e.message.split("\n")[0]}`));
	console.log('worker with import "node:sqlite":', await start("dbWorkerImport", { workerData: { path: `${path}2` } }).then((x) => { void x.w.terminate(); return x.ready; }, (e) => `FAIL ${e.message.split("\n")[0]}`));
	if (process.env.STAY) {
		const { w } = await start("dbWorker", { workerData: { path } }); w.on("exit", () => console.log("worker exit"));
		process.on("SIGTERM", () => { console.log("SIGTERM"); process.exit(0); });
		setInterval(() => {}, 1e6); console.log("STAY pid", process.pid);
	}
})();
