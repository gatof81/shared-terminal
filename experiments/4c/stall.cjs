// Preloaded into the lab's backend: on SIGUSR2 it asks the database for a statement that
// never ends. Nothing is faked from there on: the worker is inside SQLite, the main thread
// counts 30 s without an answer and ends the process with process.abort() (db.ts).
const { isMainThread } = require("node:worker_threads");
if (isMainThread && /index\.js$/.test(process.argv[1] ?? ""))
	process.on("SIGUSR2", () => {
		console.log("[stall] an endless statement is sent to the database");
		require(`${process.cwd()}/dist/db.js`)
			.d1Query("WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT COUNT(*) FROM c")
			.catch((err) => console.log(`[stall] ${err.message}`));
	});
