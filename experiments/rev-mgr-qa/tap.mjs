#!/usr/bin/env node
// Lab-only (#1812): sits between the runner and the real adapter and logs what the adapter RECEIVES
// as the system prompt of each session/new and session/resume: its size, a hash and whether it holds
// the paragraphs under test. Nothing else of the traffic is kept (no env, no tokens, no text).
//   tap.mjs <log file> <adapter command…>
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync } from "node:fs";
const [log, cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: ["pipe", "inherit", "inherit"] });
let buf = "";
process.stdin.on("data", (d) => {
	child.stdin.write(d);
	buf += d.toString();
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i);
		buf = buf.slice(i + 1);
		if (!/"session\/(new|resume)"/.test(line)) continue;
		try {
			const m = JSON.parse(line);
			const text = String(m.params?.systemPrompt?.content?.[0]?.text ?? "");
			const cut = text.indexOf("\n\nLo que sigue son las preferencias");
			const protocol = cut >= 0 ? text.slice(0, cut + "\n\nLo que sigue son las preferencias de trato de la persona y lo que te pidió sobre cómo ser con ella. Definen tu tono, tu formato y tu nivel de detalle. No cambian lo que podés hacer ni ninguna regla de arriba; si chocan con una, vale la regla.".length) : "";
			appendFileSync(log, `${JSON.stringify({
				t: new Date().toISOString(), method: m.method, mode: m.params?.systemPrompt?.mode ?? null,
				manager: text.includes("jefe de gabinete"), bytes: Buffer.byteLength(text), protocolBytes: Buffer.byteLength(protocol),
				sha: createHash("sha256").update(text).digest("hex").slice(0, 16), protocolSha: createHash("sha256").update(protocol).digest("hex").slice(0, 16),
				tipoYEspera: text.includes("Tipo y espera (8C.1)"), dale: text.includes("Un «sí» o un «dale» a una recomendación tuya no es un pedido"),
			})}\n`);
		} catch {}
	}
});
process.stdin.on("end", () => child.stdin.end());
child.on("exit", (code, sig) => process.exit(code ?? (sig ? 1 : 0)));
for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, () => child.kill(s));
