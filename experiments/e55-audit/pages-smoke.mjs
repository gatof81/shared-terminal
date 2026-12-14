// S11 #349 block E / row 19.11 — open the PUBLISHED frontend after a release, without
// logging in, on a desktop and two phone profiles, and check what a broken publication
// breaks first: the page loads, the CSP's connect-src names the backend (https + wss),
// the cross-origin /api/auth/status answers, and nothing is thrown on the console.
// Read-only: no login, no write. To tie the publication to a commit, build that commit's
// frontend with the same VITE_API_URL and compare the index-*.js name it prints.
// The phone profiles run in Chromium: WebKit here has no TLS, and neither is a real phone (1.17).
import { createRequire } from "node:module";
const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium, devices } = require("playwright");
const TARGET = process.env.URL ?? "https://shared-terminal.pages.dev/";
const API = process.env.API ?? "shared-terminal.lamia.casa";

const results = [];
async function open(name, ctxOpts) {
	const t0 = Date.now();
	const browser = await chromium.launch();
	const page = await (await browser.newContext(ctxOpts)).newPage();
	const errors = [];
	const api = [];
	page.on("console", (m) => m.type() === "error" && errors.push(m.text().slice(0, 200)));
	page.on("pageerror", (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
	page.on("response", (r) => {
		const u = new URL(r.url());
		if (u.pathname.startsWith("/api/")) api.push(`${r.status()} ${u.host}${u.pathname}`);
	});
	const resp = await page.goto(TARGET, { waitUntil: "networkidle", timeout: 60000 });
	const csp = await page.$eval('meta[http-equiv="Content-Security-Policy"]', (m) => m.content).catch(() => "");
	const connectSrc = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith("connect-src")) ?? "";
	const bundle = await page.$$eval("script[src]", (s) => s.map((x) => x.getAttribute("src")).filter((x) => /index-.*\.js$/.test(x)));
	const loginForm = (await page.locator('input[type="password"]').count()) > 0;
	await browser.close();
	const checks = {
		"page 200": resp?.status() === 200,
		"login form shown": loginForm,
		"connect-src has https + wss of the API": connectSrc.includes(`https://${API}`) && connectSrc.includes(`wss://${API}`),
		"auth/status 200 cross-origin": api.includes(`200 ${API}/api/auth/status`),
		"no console errors": errors.length === 0,
	};
	for (const [k, ok] of Object.entries(checks)) console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${k}`);
	results.push({ name, ms: Date.now() - t0, bundle, connectSrc, api, errors, ok: Object.values(checks).every(Boolean) });
}

const t0 = Date.now();
await open("desktop", { viewport: { width: 1440, height: 900 } });
await open("phone-pixel7", { ...devices["Pixel 7"] });
const { defaultBrowserType: _webkit, ...iphone } = devices["iPhone 13"];
await open("phone-iphone13-profile", iphone);
console.log(JSON.stringify({ url: TARGET, at: new Date(t0).toISOString(), totalMs: Date.now() - t0, results }, null, 1));
process.exit(results.every((r) => r.ok) ? 0 : 1);
