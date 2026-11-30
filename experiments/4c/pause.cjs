// Preloaded into a RESTORE to hold it inside a window no test can hit by chance. Nothing of
// the restore is replaced: the step waits, then runs.
//   PAUSE_AT=exclusive   between `journal_mode = DELETE` and `BEGIN EXCLUSIVE`
//   PAUSE_AT=rename      with the exclusive lock held, right before the rename
// It writes <PAUSE_DIR>/waiting and goes on when <PAUSE_DIR>/go exists (or after 120 s).
// It never opens the database.
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const dir = process.env.PAUSE_DIR;
const hold = () => {
	fs.writeFileSync(`${dir}/waiting`, "");
	const cell = new Int32Array(new SharedArrayBuffer(4));
	for (let i = 0; i < 1200 && !fs.existsSync(`${dir}/go`); i++) Atomics.wait(cell, 0, 0, 100);
};
if (dir && process.env.PAUSE_AT === "exclusive") {
	const exec = DatabaseSync.prototype.exec;
	DatabaseSync.prototype.exec = function (sql) {
		if (/BEGIN EXCLUSIVE/i.test(sql)) hold();
		return exec.call(this, sql);
	};
}
if (dir && process.env.PAUSE_AT === "rename") {
	const rename = fs.promises.rename;
	fs.promises.rename = (a, b) => {
		if (String(a).endsWith(".restoring")) hold();
		return rename(a, b);
	};
}
