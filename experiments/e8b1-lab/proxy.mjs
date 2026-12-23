#!/usr/bin/env node
// Logging proxy for the 8B.1 lab: forwards to api.anthropic.com and writes the
// BODY of each /v1/messages request (never its headers: they carry the
// credential) to <out dir>/req-<n>.json. Usage: proxy.mjs <port> <out dir>
import { mkdirSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";

const [port, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
let n = 0;
http
	.createServer((req, res) => {
		const chunks = [];
		req.on("data", (c) => chunks.push(c));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			if (req.url.includes("/v1/messages")) {
				try {
					writeFileSync(`${out}/req-${String(++n).padStart(3, "0")}.json`, JSON.stringify({ url: req.url, body: JSON.parse(body.toString("utf8")) }));
				} catch {}
			}
			const headers = { ...req.headers, host: "api.anthropic.com" };
			delete headers["content-length"];
			headers["content-length"] = String(body.length);
			const up = https.request({ host: "api.anthropic.com", path: req.url, method: req.method, headers }, (r) => {
				res.writeHead(r.statusCode, r.headers);
				r.pipe(res);
			});
			up.on("error", (e) => {
				res.writeHead(502);
				res.end(String(e.message));
			});
			up.end(body);
		});
	})
	.listen(Number(port), "127.0.0.1", () => console.log(`proxy on ${port}`));
