// CU1-F1 3.3 (#983): relayScript (backend/src/browser/tunnel.ts) against an app that ignores the client's half-close.
// Run from backend/: npx tsx ../experiments/cu1-f1/relay-halfclose.mjs "$(git rev-parse --show-toplevel)"
// Ports 21271-21272 (QA's range). Expected once fixed: the relay exits in both cases.
import { spawn } from "node:child_process";
import net from "node:net";

const SRC = process.argv[2];
const { relayScript } = await import(`${SRC}/backend/src/browser/tunnel.ts`);

async function trial(ignoreEnd, port) {
	const srv = net.createServer({ allowHalfOpen: true }, (s) => {
		s.on("data", () => {});
		s.on("end", () => {
			if (!ignoreEnd) s.end();
		});
	});
	await new Promise((ok) => srv.listen(port, "127.0.0.1", ok));
	const [cmd, ...args] = relayScript(port, "localhost");
	const k = spawn(cmd, args, { stdio: ["pipe", "pipe", "ignore"] });
	k.stdout.resume();
	await new Promise((ok) => setTimeout(ok, 500));
	k.stdin.write("GET / HTTP/1.1\r\n\r\n");
	// What the backend does when it lets go of a stream: stdin EOF.
	k.stdin.end();
	k.stdin.destroy();
	const t0 = Date.now();
	const exited = await Promise.race([
		new Promise((ok) => k.on("exit", () => ok(Date.now() - t0))),
		new Promise((ok) => setTimeout(() => ok(null), 15000)),
	]);
	console.log(
		`app ${ignoreEnd ? "ignores" : "honours"} the half-close: relay ${exited === null ? "STILL ALIVE after 15 s" : `exited after ${exited} ms`}`,
	);
	if (exited === null) k.kill("SIGKILL");
	srv.close();
	return exited !== null;
}

const ok = (await trial(false, 21271)) & (await trial(true, 21272));
process.exit(ok ? 0 : 1);
