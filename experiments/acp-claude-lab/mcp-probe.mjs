// Minimal stdio MCP server for the A2 lab: one tool, `ping`, that answers PONG-<pid>.
import { createInterface } from "node:readline";
const send = (m) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
createInterface({ input: process.stdin }).on("line", (line) => {
	let m;
	try {
		m = JSON.parse(line);
	} catch {
		return;
	}
	if (m.id === undefined) return;
	if (m.method === "initialize")
		return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1.0.0" } } });
	if (m.method === "tools/list")
		return send({ id: m.id, result: { tools: [{ name: "ping", description: "Devuelve PONG con un número", inputSchema: { type: "object", properties: {} } }] } });
	if (m.method === "tools/call") return send({ id: m.id, result: { content: [{ type: "text", text: `PONG-${process.pid}` }] } });
	send({ id: m.id, error: { code: -32601, message: "unsupported" } });
});
