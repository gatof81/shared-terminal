// Shared helpers for the S13 lab scripts (fake-Docker lab of 5a-faults + vite).
import { createRequire } from "node:module";
const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
export const { chromium, webkit } = require("playwright");
export const ST = process.env.ST ?? "http://127.0.0.1:20070";
export const BASE = process.env.BASE ?? "http://localhost:20080";
export const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let cookie = "";
export let failures = 0;
export const results = [];
export function check(row, name, ok, ev) {
	if (!ok) failures++;
	results.push({ row, name, ok: !!ok, ev: ev ?? null });
	console.log(`${ok ? "PASS" : "FAIL"} ${row} ${name}${ev ? ` — ${String(typeof ev === "string" ? ev : JSON.stringify(ev)).replace(/\s+/g, " ").slice(0, 400)}` : ""}`);
	return ok;
}
export async function login() {
	if (cookie) return cookie;
	const body = JSON.stringify({ username: "labowner", password: "lab-password-1234" });
	for (const p of ["/api/auth/login", "/api/auth/register"]) {
		const r = await fetch(ST + p, { method: "POST", headers: { "content-type": "application/json" }, body });
		const s = r.headers.get("set-cookie");
		if (r.ok && s) return (cookie = s.split(";")[0]);
	}
	throw new Error("no login");
}
export async function api(method, path, body, headers = {}) {
	await login();
	for (let i = 0; ; i++)
		try {
			const r = await fetch(ST + path, { method, headers: { "content-type": "application/json", cookie, ...headers }, body: body === undefined ? undefined : typeof body === "string" || body instanceof FormData ? body : JSON.stringify(body) });
			const t = await r.text();
			let j;
			try { j = JSON.parse(t); } catch { j = t; }
			return { status: r.status, body: j, headers: r.headers };
		} catch (e) {
			if (i > 60) throw e;
			await sleep(1000);
		}
}
export async function waitFor(fn, ms = 60_000, every = 400) {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn().catch(() => null);
		if (v || Date.now() > end) return v;
		await sleep(every);
	}
}
export async function browserLogin(page) {
	await page.goto(`${BASE}/`);
	await page.fill("#auth-username", "labowner");
	await page.fill("#auth-password", "lab-password-1234");
	await page.keyboard.press("Enter");
	await page.waitForSelector("#auth-username", { state: "detached", timeout: 20_000 }).catch(() => {});
}
export const termText = (page) => page.evaluate(() => [...document.querySelectorAll(".xterm-rows > div")].map((d) => d.textContent).join("\n"));
