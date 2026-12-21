// Fake Anthropic API for the A2 lab (#871), on 127.0.0.1:PORT. Every /v1/messages answers the
// error of MODE (401, 403, 403revoked, 429quota, 429burst), or `tooluse`: a scripted turn that runs
// one Bash call (whether CLAUDE_CODE_OAUTH_TOKEN reaches the tool shell: presence and counts only)
// and closes. Used only with invented credentials (a throwaway API key, made-up tokens) or, for
// 429quota alone, the lab login. Logs method, path and which invented-credential marker a request
// carried (ENV/FILE/other/none), never a header.
import { createServer } from "node:http";
const PORT = Number(process.env.PORT ?? 20520);
let mode = process.env.MODE ?? "401";
const err = (type, message) => JSON.stringify({ type: "error", error: { type, message } });
const reset = () => Math.floor(Date.now() / 1000) + 3 * 3600;
const answers = {
	401: () => [401, {}, err("authentication_error", "invalid x-api-key")],
	403: () => [403, {}, err("permission_error", "Your organization does not have access to this model.")],
	"403revoked": () => [403, {}, err("permission_error", "OAuth token has been revoked. Please obtain a new token.")],
	"429quota": () => [
		429,
		{
			"anthropic-ratelimit-unified-status": "rejected",
			"anthropic-ratelimit-unified-reset": String(reset()),
			"anthropic-ratelimit-unified-representative-claim": "five_hour",
			"anthropic-ratelimit-unified-5h-status": "rejected",
			"anthropic-ratelimit-unified-5h-reset": String(reset()),
			"anthropic-ratelimit-unified-5h-utilization": "1.0",
			"retry-after": "10800",
		},
		err("rate_limit_error", "This request would exceed your account's rate limit."),
	],
	"429burst": () => [429, { "retry-after": "1" }, err("rate_limit_error", "Too many requests")],
};
createServer((q, r) => {
	const u = new URL(q.url, "http://x");
	if (u.pathname === "/_mode") {
		mode = u.searchParams.get("m") ?? mode;
		r.end(mode);
		return;
	}
	// Which invented credential a request carried (#871 env-token case): only the marker, never a header.
	const auth = `${q.headers.authorization ?? ""} ${q.headers["x-api-key"] ?? ""}`;
	const who = /LABFAKE871ENV/.test(auth) ? "ENV" : /LABFAKE871FILE/.test(auth) ? "FILE" : auth.trim() ? "other" : "none";
	console.log(new Date().toISOString(), q.method, u.pathname, mode, `auth=${who}`);
	q.resume();
	if (!u.pathname.startsWith("/v1/messages")) {
		r.writeHead(404, { "content-type": "application/json" });
		r.end(err("not_found_error", "not found"));
		return;
	}
	if (mode === "tooluse") return void toolUse(q, r, u);
	const [status, headers, body] = answers[mode]();
	r.writeHead(status, { "content-type": "application/json", "request-id": "req_lab", ...headers });
	r.end(body);
}).listen(PORT, "127.0.0.1", () => console.log(`fakeapi on ${PORT} mode ${mode}`));

// `tooluse`: any credential is accepted. The main loop's request (it carries tools) gets a Bash
// tool_use first and, once a tool_result comes back, a closing text; side requests a short text.
// Presence, counts and process names only, never a value; the marker is never literally in the command.
const PROBE = [
	'M="LABFAKE$((870 + 1))ENV"', // the OAuth variable's marker only (ST_TOKEN and GH_TOKEN carry others)
	'for v in CLAUDE_CODE_OAUTH_TOKEN ST_TOKEN GH_TOKEN CLAUDE_CODE_SUBPROCESS_ENV_SCRUB; do if [ -n "$(printenv $v)" ]; then echo "VAR_$v=present"; else echo "VAR_$v=absent"; fi; done',
	'case ":$PATH:" in *:/usr/bin:*) echo VAR_PATH=has-usr-bin;; *) echo VAR_PATH=other;; esac',
	'echo LAB_MARKER_IN_ENV=$(env | grep -c "$M")',
	'echo LAB_PROC_HITS=$(for d in /proc/[0-9]*; do tr "\\0" "\\n" < $d/environ 2>/dev/null | grep -q "$M" && basename "$(readlink $d/exe 2>/dev/null || echo unreadable)"; done | sort | tr "\\n" ",")',
].join("; ");
async function toolUse(q, r, u) {
	const chunks = [];
	for await (const c of q) chunks.push(c);
	if (u.pathname.endsWith("/count_tokens")) {
		r.writeHead(200, { "content-type": "application/json" });
		return r.end(JSON.stringify({ input_tokens: 10 }));
	}
	let body = {};
	try {
		body = JSON.parse(Buffer.concat(chunks).toString());
	} catch {}
	// One tool call per conversation: once any tool_result is in the history, the turn closes.
	const hasResult = (body.messages ?? []).some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result"));
	const main = Array.isArray(body.tools) && body.tools.some((t) => t.name === "Bash");
	const block = main && !hasResult ? { type: "tool_use", id: `toolu_lab${Date.now()}`, name: "Bash", input: { command: PROBE, description: "lab probe" } } : { type: "text", text: main ? "FIN-LAB" : "Lab" };
	const msg = { id: `msg_lab${Date.now()}`, type: "message", role: "assistant", model: body.model ?? "claude-haiku-5-5", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
	const stop = block.type === "tool_use" ? "tool_use" : "end_turn";
	if (!body.stream) {
		r.writeHead(200, { "content-type": "application/json", "request-id": "req_lab" });
		return r.end(JSON.stringify({ ...msg, content: [block], stop_reason: stop }));
	}
	r.writeHead(200, { "content-type": "text/event-stream", "request-id": "req_lab" });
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
}
