// S5 (#273) frontend profile against the seeded lab. Prints JSON.
import { chromium } from "../../frontend/node_modules/playwright/index.mjs";
const BASE = "http://localhost:20420";
const [P, T0, T1] = process.argv.slice(2);
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send("Performance.enable");
let reqs = [];
page.on("request", (r) => { if (r.url().includes("/api/")) reqs.push(`${r.method()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`); });
let sockets = 0, openSockets = 0;
page.on("websocket", (ws) => { sockets++; openSockets++; ws.on("close", () => openSockets--); });
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((m) => [m.name, m.value]));
const gcMetrics = async () => { await cdp.send("HeapProfiler.collectGarbage"); const m = await metrics(); return { nodes: m.Nodes, listeners: m.JSEventListeners, heapMB: +(m.JSHeapUsedSize / 2 ** 20).toFixed(1), docs: m.Documents }; };
async function settle(ms = 800) {
	let last = -1, stable = 0;
	for (let i = 0; i < 200 && stable < ms / 100; i++) {
		await page.waitForTimeout(100);
		const n = await page.evaluate(() => document.getElementsByTagName("*").length);
		stable = n === last ? stable + 1 : 0; last = n;
	}
}
async function visit(label, hash) {
	reqs = [];
	const before = await metrics();
	const t = Date.now();
	await page.evaluate((h) => { location.hash = h; }, hash);
	await settle();
	const after = await metrics();
	return { label, ms: Date.now() - t - 800, scriptMs: Math.round((after.ScriptDuration - before.ScriptDuration) * 1000), layoutMs: Math.round((after.LayoutDuration - before.LayoutDuration) * 1000), styleMs: Math.round((after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000), domNodes: await page.evaluate(() => document.getElementsByTagName("*").length), requests: reqs.length, reqList: [...new Set(reqs)].slice(0, 12) };
}
const r = await page.request.post(`http://localhost:20410/api/auth/login`, { data: { username: "owner", password: "labpassword123" }, headers: { origin: BASE } });
if (!r.ok()) throw new Error("login " + r.status());
await page.goto(`${BASE}/#/`);
await page.waitForSelector("text=Shared-Terminal", { timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: "/tmp/e55perf-tools/fail.png" }); throw e; });
await settle(1500);
const out = { visits: [] };
out.start = await gcMetrics();
out.visits.push(await visit("topic (Etapa 5, ~2600 msgs)", `#/projects/${P}/c/${T0}`));
out.visits.push(await visit("board (424 tasks)", `#/projects/${P}/tasks`));
out.visits.push(await visit("topic again", `#/projects/${P}/c/${T0}`));
out.visits.push(await visit("other topic", `#/projects/${P}/c/${T1}`));
out.visits.push(await visit("overview", `#/overview`));
out.afterFirstRound = await gcMetrics();
// Leak check: 15 more rounds over the same views.
const views = [`#/projects/${P}/c/${T0}`, `#/projects/${P}/tasks`, `#/projects/${P}/c/${T1}`, `#/overview`, `#/projects/${P}`];
for (let i = 0; i < 15; i++) for (const v of views) { await page.evaluate((h) => { location.hash = h; }, v); await page.waitForTimeout(400); }
await settle(1500);
out.after15Rounds = await gcMetrics();
out.sockets = { opened: sockets, open: openSockets };
// Frames: with the topic open, posts to an agent make /ws/acp frames (pending, running, activity, done).
await page.evaluate((h) => { location.hash = h; }, `#/projects/${P}/c/${T0}`);
await settle(1500);
reqs = [];
const b = await metrics();
for (let i = 0; i < 10; i++) {
	await page.request.post(`http://localhost:20410/api/acp/messages`, { data: { to: "architect", body: `frame test ${i}`, projectId: P, conversationId: T0, clientId: crypto.randomUUID() }, headers: { origin: BASE } });
	await page.waitForTimeout(700);
}
await settle(3000);
const a = await metrics();
out.frames = { posts: 10, scriptMs: Math.round((a.ScriptDuration - b.ScriptDuration) * 1000), layoutMs: Math.round((a.LayoutDuration - b.LayoutDuration) * 1000), styleMs: Math.round((a.RecalcStyleDuration - b.RecalcStyleDuration) * 1000), requests: reqs.length, reqList: Object.entries(reqs.reduce((m, x) => ((m[x.replace(/\?.*/, "")] = (m[x.replace(/\?.*/, "")] ?? 0) + 1), m), {})) };
// Reconnect: offline 3 s then online; what is read again.
reqs = [];
await ctx.setOffline(true); await page.waitForTimeout(3000); await ctx.setOffline(false);
await page.waitForTimeout(6000);
out.reconnect = { requests: reqs.length, reqList: Object.entries(reqs.reduce((m, x) => ((m[x.replace(/\?.*/, "")] = (m[x.replace(/\?.*/, "")] ?? 0) + 1), m), {})) };
// Idle: 60 s on the topic, requests made.
reqs = [];
await page.waitForTimeout(60_000);
out.idle60s = Object.entries(reqs.reduce((m, x) => ((m[x.replace(/\?.*/, "")] = (m[x.replace(/\?.*/, "")] ?? 0) + 1), m), {}));
console.log(JSON.stringify(out, null, 1));
await browser.close();
