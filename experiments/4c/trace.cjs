// Preloaded into the backend (`node --require trace.cjs dist/index.js`, TRACE_FILE=<path>):
// one JSON line per statement that CHANGED the database (rows through total_changes(),
// schema through PRAGMA schema_version, never guessed from the SQL text), one when the HTTP
// server starts listening and one per request of the first minute. SQL text only, no
// parameters. The worker inherits --require, so this file runs in both threads.
const { appendFileSync } = require("node:fs");
const { isMainThread } = require("node:worker_threads");
const FILE = process.env.TRACE_FILE;
const put = (o) => {
	try {
		appendFileSync(FILE, `${JSON.stringify({ t: Date.now(), ...o })}\n`);
	} catch {}
};
if (FILE && isMainThread && /index\.js$/.test(process.argv[1] ?? "")) {
	put({ ev: "process", pid: process.pid });
	const { Server } = require("node:http");
	const on = Server.prototype.emit;
	let until = Number.POSITIVE_INFINITY;
	Server.prototype.emit = function (ev, ...a) {
		if (ev === "listening") {
			const port = this.address()?.port;
			if (port === Number(process.env.PORT ?? 3001)) {
				put({ ev: "listening" });
				until = Date.now() + 60_000;
			}
		} else if ((ev === "request" || ev === "upgrade") && Date.now() < until && this.address()?.port === Number(process.env.PORT ?? 3001))
			put({ ev: "request", what: `${a[0].method} ${String(a[0].url).split("?")[0]}` });
		return on.call(this, ev, ...a);
	};
} else if (FILE && !isMainThread) {
	const { DatabaseSync } = require("node:sqlite");
	const prepare = DatabaseSync.prototype.prepare;
	let n = 0;
	DatabaseSync.prototype.prepare = function (sql, ...rest) {
		const stmt = prepare.call(this, sql, ...rest);
		if (/total_changes\(\) AS total/.test(sql) || /^EXPLAIN /.test(sql)) return stmt;
		const state = () => [prepare.call(this, "SELECT total_changes() AS c").all()[0].c, prepare.call(this, "PRAGMA schema_version").all()[0].schema_version];
		for (const m of ["all", "run"]) {
			const f = stmt[m];
			stmt[m] = function (...a) {
				// The first statement of the connection must stay journal_mode (db.ts): nothing is read before it.
				const pragma = /^\s*PRAGMA/i.test(sql);
				const before = pragma ? null : state();
				const r = f.apply(stmt, a);
				n++;
				if (pragma) put({ ev: "pragma", n, sql });
				else {
					const after = state();
					if (after[0] !== before[0] || after[1] !== before[1])
						put({ ev: "write", n, rows: after[0] - before[0], schema: after[1] !== before[1], sql: sql.replace(/\s+/g, " ").trim().slice(0, 160) });
				}
				return r;
			};
		}
		return stmt;
	};
	put({ ev: "worker" });
}
