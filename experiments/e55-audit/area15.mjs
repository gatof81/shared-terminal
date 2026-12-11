// S13 #371 — Previews through the REAL dispatcher on the fake-Docker lab. The backend
// runs with PORT_PROXY_BASE_DOMAIN=lab.test and a lab DNS shim (st-<sid12> → 127.0.0.1);
// an echo server on this host plays the app in the container.
import http from "node:http";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { api, check, results, login, sleep } from "./lablib.mjs";
const require = createRequire(new URL("../../backend/package.json", import.meta.url));
const { WebSocketServer, WebSocket } = require("ws");
const BE = Number(process.env.BE_PORT ?? 20070);
const UP = Number(process.env.UP_PORT ?? 20090); // the "container" app
const DEAD = UP + 1; // nothing listens there
const cookie = await login();
const sid = (await api("POST", "/api/sessions", { name: "preview" })).body.sessionId;
// Echo app: returns the headers it got.
let seen = [];
const app = http.createServer((q, r) => { seen.push(q.headers); r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ url: q.url, headers: q.headers })); });
const wss = new WebSocketServer({ server: app });
wss.on("connection", (s, q) => { seen.push(q.headers); s.on("message", (m) => s.send(`eco:${m}`)); });
await new Promise((ok) => app.listen(UP, "127.0.0.1", ok));
const host = (port) => `p${port}-${sid}.lab.test`;
const req = (port, { path = "/", headers = {}, method = "GET" } = {}) => new Promise((ok) => {
	const r = http.request({ host: "127.0.0.1", port: BE, path, method, headers: { host: host(port), ...headers } }, (res) => { let b = ""; res.on("data", (d) => (b += d)); res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: b })); });
	r.on("error", (e) => ok({ status: 0, body: e.message })); r.end();
});
// 15.01
const p1 = await api("PATCH", `/api/sessions/${sid}/ports`, { ports: [{ container: UP, public: false }, { container: DEAD, public: false }] });
const g1 = await api("GET", `/api/sessions/${sid}/ports`);
check("15.01", "PATCH ports live (no Docker call), GET lists them with url", p1.status === 200 && JSON.stringify(g1.body).includes(`p${UP}-`), { patch: p1.status, get: JSON.stringify(g1.body).slice(0, 200) });
// 15.02 private
const noCookie = await req(UP);
const withCookie = await req(UP, { headers: { cookie: `${cookie}; other=keep` } });
check("15.02", "private: no cookie 401; with the owner's cookie proxied 200", noCookie.status === 401 && withCookie.status === 200, { no: noCookie.status, yes: withCookie.status });
// 15.05 / R38: st_token never reaches the app
const got = withCookie.status === 200 ? JSON.parse(withCookie.body).headers : {};
check("15.05", "R38: the app gets no st_token (other cookies kept)", !String(got.cookie ?? "").includes("st_token") && String(got.cookie ?? "").includes("other=keep"), { cookieAtApp: got.cookie ?? null });
// 15.04 cross-site
const xs = await req(UP, { headers: { cookie, "sec-fetch-site": "cross-site" } });
const xo = await req(UP, { headers: { cookie, origin: "https://evil.example" } });
check("15.04", "private: Sec-Fetch-Site cross-site and a foreign Origin refused", xs.status >= 400 && xo.status >= 400, { secFetch: xs.status, origin: xo.status });
// 15.03 public
await api("PATCH", `/api/sessions/${sid}/ports`, { ports: [{ container: UP, public: true }, { container: DEAD, public: false }] });
await sleep(300);
const pub = await req(UP);
const pubXs = await req(UP, { headers: { "sec-fetch-site": "cross-site" } });
check("15.03", "public: no auth, cross-site allowed (webhook shape)", pub.status === 200 && pubXs.status === 200, { pub: pub.status, xs: pubXs.status });
await api("PATCH", `/api/sessions/${sid}/ports`, { ports: [{ container: UP, public: false }, { container: DEAD, public: false }] });
await sleep(300);
// 15.06 nothing listens
const nav = await req(DEAD, { headers: { cookie, accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } });
const api502 = await req(DEAD, { headers: { cookie, accept: "application/json" } });
check("15.06", "nothing listens: navigation gets «Nada escucha en el puerto N» (CSP none, no-store); other requests 502", /Nada escucha en el puerto/.test(nav.body) && /default-src 'none'/.test(nav.headers["content-security-policy"] ?? "") && /no-store/.test(nav.headers["cache-control"] ?? "") && api502.status === 502, { nav: [nav.status, nav.body.slice(0, 80)], other: api502.status });
// service goes down while exposed
app.closeAllConnections?.(); await new Promise((ok) => app.close(ok)); for (const c of wss.clients) c.terminate();
const down = await req(UP, { headers: { cookie, accept: "application/json" } });
check("15.06", "the service dies while exposed: 502, backend fine", down.status === 502 && (await api("GET", "/api/auth/status")).status === 200, { down: down.status });
await new Promise((ok) => app.listen(UP, "127.0.0.1", ok));
// 15.07 WS through the dispatcher
const ws = await new Promise((ok) => {
	const s = new WebSocket(`ws://127.0.0.1:${BE}/`, { headers: { host: host(UP), cookie, origin: `http://${host(UP)}` } });
	const t = setTimeout(() => ok({ err: "timeout" }), 5000);
	s.on("open", () => s.send("hola"));
	s.on("message", (m) => { clearTimeout(t); s.close(); ok({ msg: String(m) }); });
	s.on("unexpected-response", (_q, r) => { clearTimeout(t); ok({ status: r.statusCode }); });
	s.on("error", (e) => { clearTimeout(t); ok({ err: e.message }); });
});
const wsNo = await new Promise((ok) => { const s = new WebSocket(`ws://127.0.0.1:${BE}/`, { headers: { host: host(UP) } }); s.on("unexpected-response", (_q, r) => ok(r.statusCode)); s.on("open", () => { s.close(); ok("open"); }); s.on("error", () => ok("error")); });
const wsHeaders = seen.at(-1) ?? {};
check("15.07", "WS upgrade proxied with the cookie (echo back), refused without; no st_token at the app", ws.msg === "eco:hola" && wsNo !== "open" && !String(wsHeaders.cookie ?? "").includes("st_token"), { ws, wsNo, cookieAtApp: wsHeaders.cookie ?? null });
// another user's session port: a foreign cookie (none here) — the owner's cookie on a stopped session
await api("POST", `/api/sessions/${sid}/stop`); await sleep(800);
const stopped = await req(UP, { headers: { cookie } });
check("15.02", "stopped session: the dispatcher no longer proxies (mappings cleared)", stopped.status >= 400 && stopped.status !== 200, { stopped: stopped.status });
app.close(); wss.close();
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area15.json", JSON.stringify(results, null, 1));
process.exit(0);
