// Fake Anthropic API for the A2 lab: every /v1/messages answers the error of MODE
// (401, 403, 403revoked, 429quota, 429burst). Used only with a throwaway API key
// (ANTHROPIC_API_KEY=sk-lab-fake) and a home without any login. Logs method and
// path only (never headers). Listens on 127.0.0.1:PORT.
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
	console.log(new Date().toISOString(), q.method, u.pathname, mode);
	q.resume();
	if (!u.pathname.startsWith("/v1/messages")) {
		r.writeHead(404, { "content-type": "application/json" });
		r.end(err("not_found_error", "not found"));
		return;
	}
	const [status, headers, body] = answers[mode]();
	r.writeHead(status, { "content-type": "application/json", "request-id": "req_lab", ...headers });
	r.end(body);
}).listen(PORT, "127.0.0.1", () => console.log(`fakeapi on ${PORT} mode ${mode}`));
