// Point 1 of #15191, without the model: while the Manager runs the turn of a team's reply, send
// `st send --project <p> --again "<text>"` with the exact environment of the Manager's own processes.
import { readFileSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
const LAB = process.env.LAB ?? "/tmp/st-tmp/rev-mgr-qa/lab";
const [fromAfter, project, text] = process.argv.slice(2);
const st = JSON.parse(readFileSync(`${LAB}/rev-state.json`, "utf8"));
const c = Object.values(JSON.parse(readFileSync(`${LAB}/fk/c.json`, "utf8"))).find((x) => x.ws.includes(st.manager.sid));
const q = (sql, ...p) => { const db = new DatabaseSync(`${LAB}/db/n.sqlite`, { readOnly: true }); try { return db.prepare(sql).all(...p); } finally { db.close(); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 3000; i++) {
	const m = q("SELECT id FROM agent_messages WHERE to_id = 'manager' AND from_id != 'owner' AND state = 'running' AND id > ?", Number(fromAfter))[0];
	if (m) {
		for (const p of readdirSync("/proc").filter((x) => /^\d+$/.test(x))) {
			let env;
			try { env = readFileSync(`/proc/${p}/environ`, "utf8").split("\0"); } catch { continue; }
			if (!env.some((e) => e.startsWith(`HOME=${c.dir}/`)) || !env.some((e) => e.startsWith("ST_TOKEN=")) || !env.some((e) => e.startsWith("ST_PROFILE="))) continue;
			const E = Object.fromEntries(env.filter(Boolean).map((e) => [e.slice(0, e.indexOf("=")), e.slice(e.indexOf("=") + 1)]));
			let out;
			try { out = execFileSync("node", [`${LAB}/src/acp-runtime/bin/st`, "send", "--project", project, "--again", text], { env: E }).toString(); }
			catch (e) { out = `exit ${e.status}: ${e.stdout}${e.stderr}`; }
			console.log(`during reply turn #${m.id} (pid ${p}): ${out}`);
			process.exit(0);
		}
	}
	await sleep(200);
}
console.log("no reply turn seen");
