/**
 * probe-mock.ts — which backend routes the e2e mock does not know. On
 * demand, not in CI: run it after adding a backend route or a call in
 * api.ts, from frontend/ (the backend's tsx, after `npm ci` in backend/):
 *
 *   ../backend/node_modules/.bin/tsx e2e/tools/probe-mock.ts
 *
 * It reads every `router.<verb>("…")` of backend/src/routes.ts and
 * backend/src/routes/*.ts, feeds each template — with ids the seed has —
 * straight to MockBackend (no browser) as admin and as alice, with every
 * `enable*()` on, and lists the ones that only ever got 501 `not-mocked`.
 * Routes of the runner, the `st` CLI or agents show up too: the frontend
 * does not call them; cross the list with api.ts (E9·Q4, task #1464).
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Route } from "@playwright/test";
import { CONV_IDS, MockBackend, PROJECT_IDS, SESSION_IDS, USERS } from "../mockBackend.js";

const BACKEND = fileURLToPath(new URL("../../../backend/src/", import.meta.url));

function backendRoutes(): Array<{ method: string; tpl: string; where: string }> {
	const files = [
		"routes.ts",
		...readdirSync(path.join(BACKEND, "routes"))
			.filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
			.map((f) => `routes/${f}`),
	].sort();
	const rx = /\brouter\.(get|post|put|patch|delete)\(\s*(["'`])([^"'`]+)\2/g;
	const out: Array<{ method: string; tpl: string; where: string }> = [];
	for (const f of files) {
		const src = readFileSync(path.join(BACKEND, f), "utf8");
		// The ACP router is mounted under /acp (routes.ts).
		const prefix = f === "routes/acp.ts" ? "/acp" : "";
		for (const m of src.matchAll(rx)) {
			const line = src.slice(0, m.index).split("\n").length;
			out.push({ method: m[1]!.toUpperCase(), tpl: prefix + m[3]!, where: `${f}:${line}` });
		}
	}
	return out;
}

const IDS: Record<string, string[]> = {
	id: [SESSION_IDS.running, "1", CONV_IDS.ci, PROJECT_IDS.web, "arq", "m1"],
	pid: [PROJECT_IDS.web],
	name: ["arq", "dev"],
	tabId: ["t1"],
	execId: ["e1"],
	skill: ["s1"],
	file: ["f"],
	to: ["dev"],
	userId: ["u-bob"],
	hash: ["abc1234def5678"],
};

function concretes(tpl: string): string[] {
	let out = [tpl];
	for (const [, p] of tpl.matchAll(/:(\w+)/g)) {
		const vals = IDS[p!] ?? ["x"];
		out = out.flatMap((t) => vals.map((v) => t.replace(`:${p}`, encodeURIComponent(v))));
	}
	return out.slice(0, 12);
}

function fresh(user: string): MockBackend {
	const m = new MockBackend();
	const self = m as unknown as Record<string, () => void>;
	for (const k of Object.getOwnPropertyNames(Object.getPrototypeOf(m))) {
		if (!k.startsWith("enable")) continue;
		try {
			self[k]!();
		} catch {
			/* a fixture that conflicts with another: skip it */
		}
	}
	m.current = USERS[user]!;
	return m;
}

/**
 * The mock's answer to one request, as "status error" ("-1" when a handler
 * threw, "0" when nothing answered).
 */
async function answer(m: MockBackend, method: string, p: string): Promise<string> {
	let got = "0";
	const route = {
		request: () => ({
			method: () => method,
			url: () => `http://localhost:5173/api${p}`,
			postData: () => "{}",
			postDataBuffer: () => Buffer.from("{}"),
			postDataJSON: () => ({}),
			headers: () => ({ "content-type": "application/json" }),
			headerValue: async () => null,
		}),
		fulfill: async (o: { status?: number; body?: unknown }) => {
			let error = "";
			try {
				error = String(JSON.parse(String(o.body)).error ?? "");
			} catch {
				/* not JSON */
			}
			got = `${o.status ?? 200} ${error}`.trim();
		},
		continue: async () => {},
		abort: async () => {},
		fallback: async () => {},
	} as unknown as Route;
	const handle = (m as unknown as { handle(r: Route): Promise<void> }).handle.bind(m);
	try {
		await Promise.race([handle(route), new Promise((r) => setTimeout(r, 3000))]);
	} catch {
		/* a handler that choked on the probe's empty body: it is mocked */
		return "-1";
	}
	return got;
}

const routes = backendRoutes();
const unknown: string[] = [];
for (const r of routes) {
	const seen = new Set<string>();
	for (const user of ["admin", "alice"]) {
		for (const c of concretes(r.tpl)) seen.add(await answer(fresh(user), r.method, c));
	}
	// Unknown: no request got past the generic answers into a handler. The
	// generic ones are 501 itself, alice's 403 on /admin/* and the 404 of a
	// session id the seed lacks (the probe tries several ids per parameter).
	const generic = new Set(["0", "501 not-mocked", "403 Forbidden", "404 Session not found"]);
	if (seen.has("501 not-mocked") && [...seen].every((a) => generic.has(a))) {
		unknown.push(`${r.method} ${r.tpl}\t${r.where}\t${[...seen].join(" | ")}`);
	}
}
console.log(unknown.join("\n"));
console.log(`backend routes ${routes.length}, unknown to the mock ${unknown.length}`);
process.exit(0);
