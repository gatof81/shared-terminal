import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
const require = createRequire("/home/developer/workspace/.st/ctx/e6-r42/frontend/package.json");
export const { chromium } = require("playwright");
export const S = JSON.parse(readFileSync("/tmp/e6q/r43-state.json", "utf8"));
export const BASE = "http://localhost:20220";
export async function login(b, vp = { width: 1366, height: 900 }) {
	const page = await b.newPage({ viewport: vp });
	await page.goto(`${BASE}/`);
	await page.fill("#auth-username", "labowner");
	await page.fill("#auth-password", "lab-password-1234");
	await page.keyboard.press("Enter");
	await page.waitForTimeout(2500);
	return page;
}
export async function api(method, path, body) {
	const r = await fetch("http://127.0.0.1:20210/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: "lab-password-1234" }) });
	const cookie = r.headers.get("set-cookie").split(";")[0];
	const x = await fetch("http://127.0.0.1:20210" + path, { method, headers: { cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) });
	return { status: x.status, body: await x.json().catch(() => null) };
}
