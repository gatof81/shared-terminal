// Fake Anthropic API for the CX·E0·2 memory lab (#1687), on 127.0.0.1:PORT. It answers every
// /v1/messages with a short text and SAVES THE WHOLE REQUEST BODY (system prompt, messages, tool
// list) to $CAP/<n>.json: that body is exactly what the model would have received, so a marker
// found in it is in the model's automatic context, and one absent from it is not.
// Used only with an invented API key: no login, no real model, no traffic to Anthropic.
// Never logs a header.
//
// `POST /_bash` with a shell command as body: the NEXT main-loop request (the one carrying the
// Bash tool) gets that command as a Bash tool_use; its tool_result comes back in the following
// request and is captured like everything else. Used to show what a session CAN reach.
import { createServer } from "node:http";
import { mkdirSync, writeFileSync } from "node:fs";

const PORT = Number(process.env.PORT ?? 21510);
const CAP = process.env.CAP ?? "/tmp/st-tmp/cx-e0-lab/cap";
mkdirSync(CAP, { recursive: true });
let n = 0;
let nextBash = null;

const read = async (q) => {
	const c = [];
	for await (const x of q) c.push(x);
	return Buffer.concat(c).toString();
};

createServer(async (q, r) => {
	const u = new URL(q.url, "http://x");
	const raw = await read(q);
	if (u.pathname === "/_bash") {
		nextBash = raw;
		return r.end("ok");
	}
	if (u.pathname === "/_count") return r.end(String(n));
	if (!u.pathname.startsWith("/v1/messages")) {
		r.writeHead(404, { "content-type": "application/json" });
		return r.end(JSON.stringify({ type: "error", error: { type: "not_found_error", message: "not found" } }));
	}
	if (u.pathname.endsWith("/count_tokens")) {
		r.writeHead(200, { "content-type": "application/json" });
		return r.end(JSON.stringify({ input_tokens: 10 }));
	}
	let body = {};
	try {
		body = JSON.parse(raw);
	} catch {}
	const main = Array.isArray(body.tools) && body.tools.some((t) => t.name === "Bash");
	const id = String(++n).padStart(4, "0");
	writeFileSync(`${CAP}/${id}.json`, JSON.stringify({ main, path: u.pathname, body }));
	const last = body.messages?.at(-1);
	const answeringTool = Array.isArray(last?.content) && last.content.some((b) => b.type === "tool_result");
	let block = { type: "text", text: main ? "OK-LAB" : "Lab" };
	if (main && nextBash && !answeringTool) {
		block = { type: "tool_use", id: `toolu_lab${id}`, name: "Bash", input: { command: nextBash, description: "lab probe" } };
		nextBash = null;
	}
	const msg = { id: `msg_lab${id}`, type: "message", role: "assistant", model: body.model ?? "claude-haiku-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
	const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
	if (!body.stream) {
		r.writeHead(200, { "content-type": "application/json", "request-id": `req_lab${id}` });
		return r.end(JSON.stringify({ ...msg, content: [block], stop_reason: stop }));
	}
	r.writeHead(200, { "content-type": "text/event-stream", "request-id": `req_lab${id}` });
	const ev = (type, data) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
	ev("message_start", { message: { ...msg, content: [], stop_reason: null } });
	if (block.type === "tool_use") {
		ev("content_block_start", { index: 0, content_block: { ...block, input: {} } });
		ev("content_block_delta", { index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
	} else {
		ev("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
		ev("content_block_delta", { index: 0, delta: { type: "text_delta", text: block.text } });
	}
	ev("content_block_stop", { index: 0 });
	ev("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
	ev("message_stop", {});
	r.end();
}).listen(PORT, "127.0.0.1", () => console.log(`capapi on ${PORT}, capturing to ${CAP}`));
