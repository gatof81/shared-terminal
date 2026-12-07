#!/usr/bin/env node
// Fault proxy between the runners and the backend (Etapa 5A·A, task #200).
// The backend runs with ACP_BACKEND_URL pointing here, so every runner call
// (claim, result, release, questions…) crosses this proxy; the person's API
// calls go straight to the backend.
//
//   LISTEN=20011 UPSTREAM=http://127.0.0.1:20010 CONTROL=20012 node faultproxy.mjs
//
// Control (HTTP on CONTROL, 127.0.0.1 only):
//   POST /arm {method, path (regex), mode, status?}   one-shot fault for the next match:
//     hold      the request is read and NOT forwarded; it waits until /release
//               (forwarded then) or /drop (client socket destroyed: the runner
//               sees a network error and retries) — "the backend never got it"
//     lose      forwarded; the backend's answer (only if its status is `status`,
//               when given) is thrown away and the client socket destroyed —
//               "the backend did it, the runner never heard"
//   GET  /state        {armed, held: [{method, url, at}], fired: [{method, url, mode, status, at}]}
//   POST /release | /drop     the held requests
//   POST /reset        disarm, drop held, clear history
import { createServer, request } from "node:http";

const LISTEN = Number(process.env.LISTEN ?? 20011);
const CONTROL = Number(process.env.CONTROL ?? 20012);
const UP = new URL(process.env.UPSTREAM ?? "http://127.0.0.1:20010");

let armed = null;
let held = [];
let fired = [];
const now = () => new Date().toISOString();

function forward(req, body, onAnswer) {
	const up = request(
		{ host: UP.hostname, port: UP.port, method: req.method, path: req.url, headers: { ...req.headers, host: UP.host } },
		(res) => {
			const chunks = [];
			res.on("data", (c) => chunks.push(c));
			res.on("end", () => onAnswer(res, Buffer.concat(chunks)));
			res.on("error", () => onAnswer(null));
		},
	);
	up.on("error", () => onAnswer(null));
	up.end(body);
}

const proxy = createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const body = Buffer.concat(chunks);
	const matches = () => (armed && armed.method === req.method && new RegExp(armed.path).test(req.url) ? armed : null);
	const match = matches();
	if (match?.mode === "hold") {
		armed = null;
		fired.push({ method: req.method, url: req.url, mode: "hold", at: now() });
		held.push({ req, res, body, method: req.method, url: req.url, at: now() });
		return;
	}
	forward(req, body, (up, data) => {
		if (!up) {
			res.socket?.destroy();
			return;
		}
		// Judged when the answer comes back: a long-poll claim sent before /arm counts too.
		const lose = matches();
		if (lose?.mode === "lose" && (lose.status === undefined || lose.status === up.statusCode)) {
			armed = null;
			fired.push({ method: req.method, url: req.url, mode: "lose", status: up.statusCode, at: now() });
			res.socket?.destroy();
			return;
		}
		res.writeHead(up.statusCode, up.headers);
		res.end(data);
	});
});
proxy.listen(LISTEN, "127.0.0.1");

const json = (res, o) => {
	res.writeHead(200, { "content-type": "application/json" });
	res.end(JSON.stringify(o));
};
createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	const b = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
	if (req.url === "/arm") {
		armed = { method: b.method ?? "POST", path: b.path, mode: b.mode, status: b.status };
		return json(res, { armed });
	}
	if (req.url === "/release" || req.url === "/drop") {
		const list = held;
		held = [];
		for (const h of list) {
			if (req.url === "/drop") h.res.socket?.destroy();
			else
				forward(h.req, h.body, (up, data) => {
					if (!up) return h.res.socket?.destroy();
					h.res.writeHead(up.statusCode, up.headers);
					h.res.end(data);
				});
		}
		return json(res, { [req.url.slice(1)]: list.length });
	}
	if (req.url === "/reset") {
		for (const h of held) h.res.socket?.destroy();
		armed = null;
		held = [];
		fired = [];
		return json(res, { reset: true });
	}
	if (req.url === "/state")
		return json(res, { armed, held: held.map(({ method, url, at }) => ({ method, url, at })), fired });
	res.writeHead(404);
	res.end();
}).listen(CONTROL, "127.0.0.1");
console.log(`faultproxy ${LISTEN} → ${UP.href}, control ${CONTROL}`);
